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
} from './pathao.service.js';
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

  // Pathao consignment lookups are driven by Woo orders. Without orders or IDs
  // we have nothing to look up — Pathao publishes no list-orders endpoint.
  let consignments = [];
  if (orders.length && sourceCtx.pathao !== 'down') {
    const ids = orders.map(readPathaoConsignmentId).filter(Boolean);
    if (ids.length) {
      const consignmentsRes = await trySource('pathao:consignments', () =>
        fetchConsignmentsByIds(ids),
      );
      consignments = consignmentsRes.data || [];
      if (consignmentsRes.status === 'down') sourceCtx.pathao = 'down';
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

    let orderCost = 0;
    for (const item of o.line_items || []) {
      const unit = productCtx.costMap.get(item.product_id) ?? 0;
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
    productCost += orderCost;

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

    const orderProfit = total - orderCost - fee;
    const key = bucketFn(o.date_created || o.date_created_gmt || Date.now());
    const bucket = series.get(key) || { period: key, revenue: 0, orders: 0, profit: 0 };
    bucket.revenue += total;
    bucket.profit += orderProfit;
    bucket.orders += 1;
    series.set(key, bucket);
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

  const productCtx = {
    productById: new Map(products.map((p) => [p.id, p])),
    costMap: buildCostMap(products),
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
    recentOrders,
    generatedAt: new Date().toISOString(),
  };
}
