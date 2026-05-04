import { asyncHandler } from '../middleware/asyncHandler.js';
import { invalidate } from '../utils/cache.js';
import {
  fetchStores,
  fetchCityList,
  fetchZoneList,
  fetchAreaList,
  calculatePrice,
  createConsignment,
  fetchConsignmentInfo,
  fetchInvoiceStats,
  fetchInvoiceList,
  fetchAllInvoices,
  fetchInvoiceDetail,
  downloadInvoicePdf,
  fetchMerchantOrderList,
  fetchAllMerchantOrders,
  fetchMerchantOrderDetail,
  downloadMerchantOrderPod,
  fetchOrderStats,
  computeOrderStatsByDate,
} from '../services/pathao.service.js';
import {
  fetchProduct,
  updateProduct,
  pingWoo,
} from '../services/woo.service.js';
import { config } from '../config/env.js';
import { logger } from '../utils/logger.js';
import axios from 'axios';

// Direct WooCommerce REST helper for orders (read + update meta)
async function wcGet(path) {
  const url = `${config.woo.url.replace(/\/$/, '')}/wp-json/${config.woo.version}/${path}`;
  const { data } = await axios.get(url, {
    auth: {
      username: config.woo.consumerKey,
      password: config.woo.consumerSecret,
    },
    timeout: 30000,
  });
  return data;
}
async function wcPut(path, body) {
  const url = `${config.woo.url.replace(/\/$/, '')}/wp-json/${config.woo.version}/${path}`;
  const { data } = await axios.put(url, body, {
    auth: {
      username: config.woo.consumerKey,
      password: config.woo.consumerSecret,
    },
    timeout: 30000,
  });
  return data;
}

export const listStores = asyncHandler(async (req, res) => {
  res.json(await fetchStores());
});

export const listCities = asyncHandler(async (req, res) => {
  res.json(await fetchCityList());
});

export const listZones = asyncHandler(async (req, res) => {
  res.json(await fetchZoneList(req.params.cityId));
});

export const listAreas = asyncHandler(async (req, res) => {
  res.json(await fetchAreaList(req.params.zoneId));
});

export const calcPrice = asyncHandler(async (req, res) => {
  const data = await calculatePrice({
    storeId: req.body.storeId || config.pathao.storeId,
    itemType: req.body.itemType,
    deliveryType: req.body.deliveryType,
    itemWeight: req.body.itemWeight,
    recipientCity: req.body.recipientCity,
    recipientZone: req.body.recipientZone,
  });
  res.json(data);
});

/**
 * POST /api/pathao/ship/:orderId
 * 1. Fetch the Woo order
 * 2. Build a Pathao consignment payload from order details + body overrides
 * 3. Create the consignment
 * 4. Save consignment_id back to Woo order meta_data so future joins work
 */
export const shipOrder = asyncHandler(async (req, res) => {
  const orderId = req.params.orderId;
  const order = await wcGet(`orders/${orderId}`);
  if (!order?.id) return res.status(404).json({ error: 'Order not found' });

  const billing = order.billing || {};
  const shipping = order.shipping || {};
  const itemQuantity = (order.line_items || []).reduce(
    (sum, li) => sum + (li.quantity || 0),
    0,
  );
  const description = (order.line_items || [])
    .map((li) => `${li.name} × ${li.quantity}`)
    .join(', ');

  const payload = {
    store_id: req.body.storeId || config.pathao.storeId,
    merchant_order_id: String(order.id),
    recipient_name:
      req.body.recipientName ||
      `${billing.first_name || ''} ${billing.last_name || ''}`.trim() ||
      'Customer',
    recipient_phone: req.body.recipientPhone || billing.phone || '',
    recipient_address:
      req.body.recipientAddress ||
      [
        shipping.address_1 || billing.address_1,
        shipping.address_2 || billing.address_2,
        shipping.city || billing.city,
        shipping.state || billing.state,
        shipping.postcode || billing.postcode,
      ]
        .filter(Boolean)
        .join(', '),
    recipient_city: req.body.recipientCity,
    recipient_zone: req.body.recipientZone,
    recipient_area: req.body.recipientArea,
    delivery_type: req.body.deliveryType || 48,
    item_type: req.body.itemType || 2,
    item_quantity: itemQuantity || 1,
    item_weight: req.body.itemWeight || 0.5,
    item_description: req.body.itemDescription || description.slice(0, 250),
    amount_to_collect: req.body.amountToCollect ?? Math.round(parseFloat(order.total) || 0),
    special_instruction: req.body.specialInstruction || '',
  };

  const consignment = await createConsignment(payload);
  if (!consignment?.consignment_id) {
    logger.error('[pathao] shipment creation returned no consignment_id', consignment);
    return res.status(502).json({ error: 'Pathao did not return a consignment_id', raw: consignment });
  }

  // Save consignment_id on the Woo order so the deliveries page + analytics
  // can join on it. We add to existing meta_data, not replace.
  const metaKey = config.woo.pathaoConsignmentMetaKey;
  const existingMeta = (order.meta_data || []).filter((m) => m.key !== metaKey);
  const updated = await wcPut(`orders/${order.id}`, {
    meta_data: [
      ...existingMeta,
      { key: metaKey, value: consignment.consignment_id },
      { key: '_pathao_status', value: consignment.order_status || 'Pending' },
      { key: '_pathao_delivery_fee', value: String(consignment.delivery_fee || 0) },
    ],
  });

  await Promise.all([invalidate('orders:'), invalidate('dashboard:'), invalidate('deliveries:')]);

  res.json({
    consignment,
    woo: { id: updated.id, meta_saved: metaKey },
  });
});

/**
 * GET /api/pathao/track/:consignmentId — refresh status from Pathao
 */
export const trackConsignment = asyncHandler(async (req, res) => {
  const data = await fetchConsignmentInfo(req.params.consignmentId);
  res.json(data);
});

export const invoiceStats = asyncHandler(async (req, res) => {
  const data = await fetchInvoiceStats({
    type: req.query.type || 'all',
    fromDate: req.query.fromDate,
    toDate: req.query.toDate,
  });
  res.json(data);
});

export const invoiceList = asyncHandler(async (req, res) => {
  const data = await fetchInvoiceList({
    page: parseInt(req.query.page || '1', 10),
    limit: Math.min(parseInt(req.query.limit || '20', 10), 100),
    fromDate: req.query.fromDate,
    toDate: req.query.toDate,
    type: req.query.type || 'all',
  });
  res.json(data);
});

export const invoiceAll = asyncHandler(async (req, res) => {
  const data = await fetchAllInvoices({
    fromDate: req.query.fromDate,
    toDate: req.query.toDate,
    type: req.query.type || 'all',
  });
  res.json(data);
});

export const invoiceDetail = asyncHandler(async (req, res) => {
  const data = await fetchInvoiceDetail(req.params.id);
  res.json(data);
});

export const merchantOrderStats = asyncHandler(async (req, res) => {
  const data = await fetchOrderStats({ type: req.query.type || 'active' });
  res.json(data);
});

export const merchantOrderStatsByDate = asyncHandler(async (req, res) => {
  const data = await computeOrderStatsByDate({
    fromDate: req.query.fromDate,
    toDate: req.query.toDate,
  });
  res.json(data);
});

export const merchantOrderList = asyncHandler(async (req, res) => {
  const data = await fetchMerchantOrderList({
    page: parseInt(req.query.page || '1', 10),
    limit: Math.min(parseInt(req.query.limit || '50', 10), 100),
    fromDate: req.query.fromDate,
    toDate: req.query.toDate,
  });
  res.json(data);
});

export const merchantOrderAll = asyncHandler(async (req, res) => {
  const data = await fetchAllMerchantOrders({
    fromDate: req.query.fromDate,
    toDate: req.query.toDate,
  });
  res.json(data);
});

export const merchantOrderDetail = asyncHandler(async (req, res) => {
  const data = await fetchMerchantOrderDetail(req.params.id);
  res.json(data);
});

export const merchantOrderPod = asyncHandler(async (req, res) => {
  const { buffer, contentType } = await downloadMerchantOrderPod(req.params.id);
  res.setHeader('Content-Type', contentType);
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="POD-${req.params.id}.pdf"`,
  );
  res.send(buffer);
});

export const invoicePdf = asyncHandler(async (req, res) => {
  const { buffer, contentType } = await downloadInvoicePdf(req.params.id);
  res.setHeader('Content-Type', contentType);
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="${req.params.id}.pdf"`,
  );
  res.send(buffer);
});

/**
 * GET /api/pathao/diagnostic — aggregated health and config snapshot
 */
export const diagnostic = asyncHandler(async (req, res) => {
  const [stores, wooOk] = await Promise.all([
    fetchStores().catch((e) => ({ error: e.message })),
    pingWoo(),
  ]);
  res.json({
    pathao: {
      baseUrl: config.pathao.baseUrl,
      defaultStoreId: config.pathao.storeId,
      stores,
    },
    woo: { url: config.woo.url, reachable: wooOk },
    metaKeys: {
      productCost: config.woo.costMetaKey,
      pathaoConsignment: config.woo.pathaoConsignmentMetaKey,
    },
  });
});
