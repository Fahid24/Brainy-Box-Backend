import { config } from '../config/env.js';
import {
  fetchAllOrders,
  fetchAllProducts,
  readProductCost,
  readPathaoConsignmentId,
} from './woo.service.js';
import {
  fetchConsignmentsByIds,
  fetchStores,
  fetchAllMerchantOrders,
} from './pathao.service.js';
import { buildLotIndex, resolveLotCost } from './costLot.service.js';
import { Expense } from '../models/expense.model.js';
import { logger } from '../utils/logger.js';

function buildCostMap(products) {
  const map = new Map();
  for (const p of products) map.set(p.id, readProductCost(p));
  return map;
}

function buildDeliveryMap(consignments) {
  const map = new Map();
  for (const c of consignments) {
    const key = String(c.merchant_order_id ?? c.merchant_invoice_no ?? '');
    if (!key) continue;
    map.set(key, c);
  }
  return map;
}

const DELIVERED_STATUSES = new Set(['Delivered', 'Partial_Delivery', 'Partial Delivery']);
const FAILED_STATUSES = new Set(['Cancelled', 'Returned', 'Return', 'Delivery_Failed', 'Hold']);

function monthKey(date) {
  const d = new Date(date);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}
function dayKey(date) {
  return new Date(date).toISOString().slice(0, 10);
}

function pickGranularity(startDate, endDate) {
  if (!startDate && !endDate) return 'month';
  const s = startDate ? new Date(startDate) : new Date(0);
  const e = endDate ? new Date(endDate) : new Date();
  const days = Math.max(1, Math.ceil((e - s) / 86400000));
  return days <= 90 ? 'day' : 'month';
}

function shiftRange(startDate, endDate) {
  if (!startDate || !endDate) return null;
  const s = new Date(startDate).getTime();
  const e = new Date(endDate).getTime();
  const span = e - s;
  return {
    startDate: new Date(s - span - 86400000).toISOString().slice(0, 10),
    endDate: new Date(s - 86400000).toISOString().slice(0, 10),
  };
}

function pctChange(current, previous) {
  if (previous === 0) return current === 0 ? 0 : 100;
  return +(((current - previous) / previous) * 100).toFixed(1);
}

async function trySource(name, fn) {
  try {
    const data = await fn();
    return { status: config.mock[name.split(':')[0]] ? 'mock' : 'live', data };
  } catch (err) {
    logger.error(`[${name}] failed: ${err.message}`);
    return { status: 'down', data: null, error: err.message };
  }
}

async function buildPeriod({ startDate, endDate }, productCtx, sourceCtx) {
  const ordersRes = await trySource('woo:orders', () =>
    fetchAllOrders({ startDate, endDate }),
  );
  const orders = ordersRes.data || [];
  sourceCtx.woo = sourceCtx.woo === 'down' ? ordersRes.status : sourceCtx.woo;

  // Pathao consignment lookups via Pathao's merchant-panel /orders/all
  // endpoint — this works for stores that don't write _pathao_consignment_id
  // back to WooCommerce meta (which is most installs of Pathao plugins).
  // We join consignments to Woo orders by `merchant_order_id` ↔ `o.id`.
  let consignments = [];
  if (sourceCtx.pathao !== 'down') {
    const consignmentsRes = await trySource('pathao:consignments', async () => {
      const out = await fetchAllMerchantOrders({
        fromDate: startDate,
        toDate: endDate,
      });
      return out?.data || [];
    });
    consignments = consignmentsRes.data || [];
    if (consignmentsRes.status === 'down') sourceCtx.pathao = 'down';
    // Fallback: if /orders/all returned nothing, try the legacy meta-key path
    // (covers stores that do save _pathao_consignment_id).
    if (consignments.length === 0 && orders.length) {
      const ids = orders.map(readPathaoConsignmentId).filter(Boolean);
      if (ids.length) {
        const fallback = await trySource('pathao:consignments-by-id', () =>
          fetchConsignmentsByIds(ids),
        );
        consignments = fallback.data || [];
      }
    }
  }

  const deliveryMap = buildDeliveryMap(consignments);
  const granularity = pickGranularity(startDate, endDate);
  const bucketFn = granularity === 'day' ? dayKey : monthKey;

  let revenue = 0,
    productCost = 0,
    deliveryCost = 0,
    deliveredOrders = 0,
    failedOrders = 0,
    matchedOrders = 0;
  const series = new Map();
  const statusCounts = {};
  const productSales = new Map();

  for (const o of orders) {
    const total = parseFloat(o.total) || 0;
    revenue += total;
    const isCompleted = o.status === 'completed';

    let orderCost = 0;
    for (const item of o.line_items || []) {
      // Cascade: variation lot → product lot → _wc_cog_cost meta (via costMap).
      const lotCost = productCtx.lotIndex
        ? resolveLotCost(
            productCtx.lotIndex,
            item.product_id,
            item.variation_id || null,
            o.date_created || o.date_created_gmt || new Date(),
          )
        : null;
      const unit = lotCost != null
        ? lotCost
        : productCtx.costMap.get(item.product_id) ?? 0;
      const qty = item.quantity || 0;
      orderCost += unit * qty;
      const ps = productSales.get(item.product_id) || {
        productId: item.product_id,
        name: item.name,
        quantity: 0,
        revenue: 0,
      };
      ps.quantity += qty;
      ps.revenue += parseFloat(item.total) || unit * qty;
      productSales.set(item.product_id, ps);
    }
    // Product cost only counts for orders that actually went out (completed).
    // Pending/processing/cancelled orders don't consume real inventory in
    // accounting terms.
    const realizedCost = isCompleted ? orderCost : 0;
    productCost += realizedCost;

    const consignment = deliveryMap.get(String(o.id));
    let fee = 0;
    if (consignment) {
      matchedOrders += 1;
      fee = parseFloat(
        consignment.delivery_fee ?? consignment.total_fee ?? consignment.price ?? 0,
      ) || 0;
      deliveryCost += fee;
      const status = consignment.order_status || consignment.status;
      if (DELIVERED_STATUSES.has(status)) deliveredOrders += 1;
      else if (FAILED_STATUSES.has(status)) failedOrders += 1;
    }

    statusCounts[o.status] = (statusCounts[o.status] || 0) + 1;

    const key = bucketFn(o.date_created || o.date_created_gmt || Date.now());
    const bucket =
      series.get(key) ||
      {
        period: key,
        revenue: 0,
        orders: 0,
        productCost: 0,
        deliveryCost: 0,
        manualExpense: 0,
        expense: 0,
        profit: 0,
      };
    bucket.revenue += total;
    bucket.productCost += realizedCost;
    bucket.deliveryCost += fee;
    bucket.orders += 1;
    series.set(key, bucket);
  }

  // Bucket manual operational expenses (rent, salaries, marketing, etc.) by
  // their expenseDate. Skip `pathao` category — Pathao costs are already in
  // the per-order deliveryCost above; we'd double-count if we added the
  // monthly cron-imported Pathao expense too.
  try {
    const q = { category: { $ne: 'pathao' } };
    if (startDate || endDate) {
      q.expenseDate = {};
      if (startDate) q.expenseDate.$gte = new Date(startDate);
      if (endDate) {
        const end = new Date(endDate);
        end.setUTCHours(23, 59, 59, 999);
        q.expenseDate.$lte = end;
      }
    }
    const expenses = await Expense.find(q).lean();
    for (const e of expenses) {
      const key = bucketFn(e.expenseDate);
      const bucket =
        series.get(key) ||
        {
          period: key,
          revenue: 0,
          orders: 0,
          productCost: 0,
          deliveryCost: 0,
          manualExpense: 0,
          expense: 0,
          profit: 0,
        };
      bucket.manualExpense += Number(e.amount) || 0;
      series.set(key, bucket);
    }
  } catch (e) {
    logger.warn(`[analytics] expense bucketing failed: ${e.message}`);
  }

  // Final per-bucket totals: Expense = cost + delivery + manual; Profit = rev - exp.
  for (const b of series.values()) {
    b.expense = +(b.productCost + b.deliveryCost + b.manualExpense).toFixed(2);
    b.profit = +(b.revenue - b.expense).toFixed(2);
  }

  return {
    orders,
    consignments,
    revenue,
    productCost,
    deliveryCost,
    deliveredOrders,
    failedOrders,
    matchedOrders,
    series: Array.from(series.values()).sort((a, b) => a.period.localeCompare(b.period)),
    statusCounts,
    productSales,
    granularity,
  };
}

export async function buildDashboard({ startDate, endDate } = {}) {
  const sources = { woo: 'unknown', pathao: 'unknown' };

  // Always probe Pathao via /stores (the one endpoint that reliably works) so
  // we know if connectivity is fine even when there are no orders to enrich.
  const storeRes = await trySource('pathao:store', () => fetchStores());
  sources.pathao = storeRes.status;
  const stores = storeRes.data || [];

  const productsRes = await trySource('woo:products', () => fetchAllProducts());
  const products = productsRes.data || [];
  sources.woo = productsRes.status;

  // Build the CostLot index once and thread it through both periods. Failures
  // (e.g. Mongo unreachable) just leave lotIndex empty so we fall back to the
  // legacy `_wc_cog_cost` meta and analytics keep working.
  let lotIndex = null;
  try {
    lotIndex = await buildLotIndex(products.map((p) => p.id));
  } catch (e) {
    logger.warn(`[analytics] buildLotIndex failed: ${e.message}`);
  }

  const productCtx = {
    productById: new Map(products.map((p) => [p.id, p])),
    costMap: buildCostMap(products),
    lotIndex,
  };

  const current = await buildPeriod({ startDate, endDate }, productCtx, sources);

  const prevRange = shiftRange(startDate, endDate);
  const previous =
    prevRange && sources.woo !== 'down'
      ? await buildPeriod(prevRange, productCtx, { ...sources })
      : null;

  const profit = current.revenue - current.productCost - current.deliveryCost;
  const prevProfit = previous
    ? previous.revenue - previous.productCost - previous.deliveryCost
    : 0;

  const successRate =
    current.matchedOrders > 0
      ? +((current.deliveredOrders / current.matchedOrders) * 100).toFixed(2)
      : 0;
  const prevSuccessRate =
    previous && previous.matchedOrders > 0
      ? +((previous.deliveredOrders / previous.matchedOrders) * 100).toFixed(2)
      : 0;

  const lowStockProducts = products
    .filter(
      (p) =>
        p.manage_stock &&
        typeof p.stock_quantity === 'number' &&
        p.stock_quantity <= config.inventory.lowStockThreshold,
    )
    .map((p) => ({
      id: p.id,
      name: p.name,
      sku: p.sku,
      stock: p.stock_quantity,
      price: parseFloat(p.price) || 0,
      image: p.images?.[0]?.src || null,
    }))
    .sort((a, b) => a.stock - b.stock);

  // Inventory aggregates surfaced on the dashboard so the merchant sees
  // stock health at a glance without leaving the home screen.
  const lowThreshold = config.inventory.lowStockThreshold;
  let totalStock = 0;
  let outOfStock = 0;
  let lowStock = 0;
  for (const p of products) {
    if (p.manage_stock && typeof p.stock_quantity === 'number') {
      totalStock += p.stock_quantity;
      if (p.stock_quantity === 0 || p.stock_status === 'outofstock') {
        outOfStock += 1;
      } else if (p.stock_quantity <= lowThreshold) {
        lowStock += 1;
      }
    } else if (p.stock_status === 'outofstock') {
      outOfStock += 1;
    }
  }
  const inventory = {
    totalProducts: products.length,
    totalStock,
    outOfStock,
    lowStock,
    threshold: lowThreshold,
  };

  const topProducts = Array.from(current.productSales.values())
    .sort((a, b) => b.quantity - a.quantity)
    .slice(0, 5)
    .map((p) => {
      const meta = productCtx.productById.get(p.productId);
      return {
        ...p,
        sku: meta?.sku || null,
        image: meta?.images?.[0]?.src || null,
        revenue: +p.revenue.toFixed(2),
      };
    });

  const ordersByStatus = Object.entries(current.statusCounts)
    .map(([status, count]) => ({ status, count }))
    .sort((a, b) => b.count - a.count);

  // Stock forecast: project run-out date and reorder qty per product.
  // Velocity = units sold in the selected range / days in that range.
  // If no range is given, default to a 30-day window for the math (the
  // dashboard's default filter is also "last 30 days", so this lines up).
  const FORECAST_HORIZON_DAYS = 30;
  const rangeDays = (() => {
    if (startDate && endDate) {
      const s = new Date(startDate).getTime();
      const e = new Date(endDate).getTime();
      return Math.max(1, Math.ceil((e - s) / 86400000) + 1);
    }
    return 30;
  })();
  const now = Date.now();
  const stockForecast = products
    .filter((p) => typeof p.stock_quantity === 'number')
    .map((p) => {
      const sold = current.productSales.get(p.id)?.quantity || 0;
      const dailyRate = sold / rangeDays;
      const stock = p.stock_quantity;
      const daysLeft = dailyRate > 0 ? stock / dailyRate : null;
      const stockoutDate =
        daysLeft != null
          ? new Date(now + daysLeft * 86400000).toISOString().slice(0, 10)
          : null;
      const projectedNeed = Math.ceil(dailyRate * FORECAST_HORIZON_DAYS);
      const reorderQty = Math.max(0, projectedNeed - stock);
      return {
        id: p.id,
        name: p.name,
        sku: p.sku || null,
        image: p.images?.[0]?.src || null,
        stock,
        sold,
        dailyRate: +dailyRate.toFixed(2),
        daysLeft: daysLeft != null ? +daysLeft.toFixed(1) : null,
        stockoutDate,
        projectedNeed,
        reorderQty,
      };
    })
    // Urgent first (lowest daysLeft); products with no sales sink to bottom.
    .sort((a, b) => {
      if (a.daysLeft == null && b.daysLeft == null) return b.stock - a.stock;
      if (a.daysLeft == null) return 1;
      if (b.daysLeft == null) return -1;
      return a.daysLeft - b.daysLeft;
    });

  const recentOrders = current.orders.slice(0, 10).map((o) => ({
    id: o.id,
    number: o.number,
    status: o.status,
    total: parseFloat(o.total) || 0,
    customer: `${o.billing?.first_name || ''} ${o.billing?.last_name || ''}`.trim(),
    city: o.billing?.city || null,
    date: o.date_created,
  }));

  return {
    range: { startDate: startDate || null, endDate: endDate || null },
    granularity: current.granularity,
    sources,
    store: stores[0] || null,
    totals: {
      orders: current.orders.length,
      revenue: +current.revenue.toFixed(2),
      productCost: +current.productCost.toFixed(2),
      deliveryCost: +current.deliveryCost.toFixed(2),
      profit: +profit.toFixed(2),
      successRate,
      matchedOrders: current.matchedOrders,
      deliveredOrders: current.deliveredOrders,
      failedOrders: current.failedOrders,
    },
    deltas: previous
      ? {
          orders: pctChange(current.orders.length, previous.orders.length),
          revenue: pctChange(current.revenue, previous.revenue),
          profit: pctChange(profit, prevProfit),
          successRate: +(successRate - prevSuccessRate).toFixed(1),
        }
      : null,
    series: current.series,
    ordersByStatus,
    topProducts,
    lowStockProducts,
    inventory,
    stockForecast,
    forecast: {
      lookbackDays: rangeDays,
      horizonDays: FORECAST_HORIZON_DAYS,
    },
    recentOrders,
    generatedAt: new Date().toISOString(),
  };
}
