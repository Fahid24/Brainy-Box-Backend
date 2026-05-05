import { asyncHandler } from '../middleware/asyncHandler.js';
import { invalidate } from '../utils/cache.js';
import { CostLot } from '../models/costLot.model.js';
import {
  fetchAllProducts,
  fetchProduct,
  fetchAllOrders,
  fetchProductVariations,
  readProductCost,
  updateProduct,
} from '../services/woo.service.js';
import { logger } from '../utils/logger.js';

// Only `completed` orders count toward the baseline — these are units that
// truly left inventory and reached the customer.
const CONSUMING_STATUSES = new Set(['completed']);

async function computeConsumedQuantities() {
  const orders = await fetchAllOrders({});
  const consumed = new Map();
  for (const o of orders) {
    if (!CONSUMING_STATUSES.has(o.status)) continue;
    for (const item of o.line_items || []) {
      if (!item.product_id) continue;
      const qty = Number(item.quantity) || 0;
      consumed.set(item.product_id, (consumed.get(item.product_id) || 0) + qty);
    }
  }
  return consumed;
}

const invalidateAnalytics = () =>
  Promise.all([invalidate('dashboard:'), invalidate('orders:')]);

function sanitizeShipping(value) {
  const allowed = ['air', 'ship', 'land', 'other'];
  if (!value) return null;
  return allowed.includes(value) ? value : null;
}

export const listCostLots = asyncHandler(async (req, res) => {
  const q = {};
  if (req.query.productId) q.productId = Number(req.query.productId);
  if (req.query.variationId) q.variationId = Number(req.query.variationId);
  const items = await CostLot.find(q).sort({ receivedAt: -1, createdAt: -1 });
  res.json({ count: items.length, items });
});

export const createCostLot = asyncHandler(async (req, res) => {
  const { productId, variationId, cost, quantity, shippingMethod, notes, receivedAt } =
    req.body || {};
  if (productId == null || cost == null) {
    return res.status(400).json({ error: 'productId and cost are required' });
  }
  const numCost = Number(cost);
  if (!Number.isFinite(numCost) || numCost < 0) {
    return res.status(400).json({ error: 'cost must be a non-negative number' });
  }
  const lotQty = quantity != null ? Math.max(0, Number(quantity)) : 0;

  const created = await CostLot.create({
    productId: Number(productId),
    variationId: variationId ? Number(variationId) : null,
    cost: numCost,
    quantity: lotQty,
    shippingMethod: sanitizeShipping(shippingMethod),
    notes: notes || '',
    receivedAt: receivedAt ? new Date(receivedAt) : new Date(),
    createdBy: req.user?.sub || null,
  });

  // Auto-bump WordPress stock by the lot's quantity. Only for product-level
  // (variation lots would need the variations API). Failure is non-fatal —
  // the lot is saved either way and we surface a warning.
  let stockUpdate = null;
  let stockUpdateError = null;
  if (lotQty > 0 && !created.variationId) {
    try {
      const product = await fetchProduct(created.productId);
      const previousStock =
        typeof product?.stock_quantity === 'number' ? product.stock_quantity : 0;
      const newStock = previousStock + lotQty;
      await updateProduct(created.productId, {
        manage_stock: true,
        stock_quantity: newStock,
        stock_status: newStock > 0 ? 'instock' : 'outofstock',
      });
      stockUpdate = { from: previousStock, to: newStock, added: lotQty };
      // Bust the products cache so the next fetch shows the new stock.
      await invalidate('products:');
    } catch (e) {
      logger.warn(`[cost-lot] stock auto-bump failed: ${e.message}`);
      stockUpdateError = e.message;
    }
  }

  await invalidateAnalytics();
  const out = created.toJSON();
  out.stockUpdate = stockUpdate;
  out.stockUpdateError = stockUpdateError;
  res.status(201).json(out);
});

export const updateCostLot = asyncHandler(async (req, res) => {
  const updates = {};
  for (const k of [
    'cost',
    'quantity',
    'shippingMethod',
    'notes',
    'receivedAt',
    'variationId',
  ]) {
    if (req.body[k] !== undefined) updates[k] = req.body[k];
  }
  if (updates.cost != null) {
    const n = Number(updates.cost);
    if (!Number.isFinite(n) || n < 0)
      return res.status(400).json({ error: 'cost must be a non-negative number' });
    updates.cost = n;
  }
  if (updates.quantity != null) updates.quantity = Math.max(0, Number(updates.quantity));
  if (updates.receivedAt) updates.receivedAt = new Date(updates.receivedAt);
  if (updates.shippingMethod !== undefined)
    updates.shippingMethod = sanitizeShipping(updates.shippingMethod);
  if (updates.variationId !== undefined)
    updates.variationId = updates.variationId ? Number(updates.variationId) : null;

  const updated = await CostLot.findByIdAndUpdate(req.params.id, updates, {
    new: true,
  });
  if (!updated) return res.status(404).json({ error: 'Not found' });
  await invalidateAnalytics();
  res.json(updated);
});

export const deleteCostLot = asyncHandler(async (req, res) => {
  const lot = await CostLot.findById(req.params.id);
  if (!lot) return res.status(404).json({ error: 'Not found' });
  if (lot.isMigrated) {
    return res.status(400).json({
      error:
        'Baseline lots cannot be deleted — they represent the historical inventory record. You can edit them instead.',
    });
  }
  await lot.deleteOne();
  await invalidateAnalytics();
  res.json({ ok: true });
});

/**
 * Idempotent baseline import. For every product not already covered by an
 * `isMigrated: true` lot, create one CostLot whose quantity reflects the
 * total inventory that ever existed for that product:
 *
 *   baseline_qty = current_stock + units_completed_orders_have_consumed
 *
 * The baseline lot does NOT trigger a stock update (the stock + sold values
 * already represent reality). It is editable but cannot be deleted —
 * deleteCostLot rejects rows with isMigrated: true.
 *
 * Exported so the bootstrap can call it directly at backend boot.
 */
export async function runBaselineMigration({ createdBy = null } = {}) {
  const products = await fetchAllProducts();

  const alreadyMigrated = await CostLot.distinct('productId', {
    isMigrated: true,
  });
  const skipSet = new Set(alreadyMigrated.map(Number));

  let consumed = new Map();
  try {
    consumed = await computeConsumedQuantities();
  } catch (e) {
    logger.warn(`[migrate] consumed-qty calc failed: ${e.message}`);
  }

  const ops = [];
  let imported = 0;
  let skipped = 0;
  for (const p of products) {
    if (skipSet.has(p.id)) {
      skipped += 1;
      continue;
    }
    // Cost defaults to whatever's on the product meta (typically 0 since
    // most stores don't have Cost of Goods set). Merchant edits each
    // baseline lot's per-unit cost manually after migration.
    const cost = readProductCost(p) || 0;
    const currentStock =
      typeof p.stock_quantity === 'number' ? p.stock_quantity : 0;
    const sold = consumed.get(p.id) || 0;
    const baselineQty = currentStock + sold;

    ops.push({
      insertOne: {
        document: {
          productId: p.id,
          variationId: null,
          cost,
          quantity: baselineQty,
          shippingMethod: null,
          notes:
            cost > 0
              ? `Baseline · ${currentStock} in stock + ${sold} sold = ${baselineQty} units total`
              : `Baseline · ${currentStock} in stock + ${sold} sold = ${baselineQty} units · edit cost to set per-unit price`,
          receivedAt: p.date_created ? new Date(p.date_created) : new Date(),
          isMigrated: true,
          createdBy,
        },
      },
    });
    imported += 1;
  }

  if (ops.length) {
    await CostLot.bulkWrite(ops, { ordered: false });
    await invalidateAnalytics();
  }
  return { imported, skipped };
}

export const migrateCostLots = asyncHandler(async (req, res) => {
  const result = await runBaselineMigration({ createdBy: req.user?.sub || null });
  res.json(result);
});

/**
 * Lightweight passthrough so the frontend can populate the Variation picker
 * without going through the products controller (which is cached).
 */
export const listVariations = asyncHandler(async (req, res) => {
  const data = await fetchProductVariations(req.params.productId);
  res.json(data);
});
