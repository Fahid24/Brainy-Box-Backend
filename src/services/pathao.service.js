import axios from 'axios';
import axiosRetry from 'axios-retry';
import pLimit from 'p-limit';
import { config } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { mock } from './mocks.js';

const useMock = () => config.mock.pathao;

const http = axios.create({
  baseURL: config.pathao.baseUrl,
  timeout: 30000,
});

// Pathao's merchant-panel API (separate host from Aladdin, but accepts the
// same Bearer token issued by /aladdin/api/v1/issue-token).
const merchantHttp = axios.create({
  baseURL: 'https://merchant.pathao.com',
  timeout: 30000,
});

const retryCfg = {
  retries: 3,
  retryDelay: axiosRetry.exponentialDelay,
  retryCondition: (err) =>
    axiosRetry.isNetworkOrIdempotentRequestError(err) ||
    [429, 502, 503, 504].includes(err.response?.status),
};
axiosRetry(http, retryCfg);
axiosRetry(merchantHttp, retryCfg);

let tokenCache = { accessToken: null, refreshToken: null, expiresAt: 0 };

async function issueToken() {
  const { data } = await http.post('/aladdin/api/v1/issue-token', {
    client_id: config.pathao.clientId,
    client_secret: config.pathao.clientSecret,
    username: config.pathao.username,
    password: config.pathao.password,
    grant_type: 'password',
  });
  tokenCache = {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt: Date.now() + (data.expires_in - 60) * 1000,
  };
  logger.info('[pathao] issued new access token');
  return tokenCache.accessToken;
}

async function refreshToken() {
  if (!tokenCache.refreshToken) return issueToken();
  try {
    const { data } = await http.post('/aladdin/api/v1/issue-token', {
      client_id: config.pathao.clientId,
      client_secret: config.pathao.clientSecret,
      refresh_token: tokenCache.refreshToken,
      grant_type: 'refresh_token',
    });
    tokenCache = {
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresAt: Date.now() + (data.expires_in - 60) * 1000,
    };
    return tokenCache.accessToken;
  } catch {
    return issueToken();
  }
}

async function getAccessToken() {
  if (tokenCache.accessToken && Date.now() < tokenCache.expiresAt) {
    return tokenCache.accessToken;
  }
  return tokenCache.refreshToken ? refreshToken() : issueToken();
}

async function bearerRequest(client, method, url, { params, body, responseType } = {}) {
  const token = await getAccessToken();
  try {
    const res = await client.request({
      method,
      url,
      params,
      data: body,
      responseType,
      headers: { Authorization: `Bearer ${token}` },
    });
    return res;
  } catch (err) {
    if (err.response?.status === 401) {
      tokenCache = { accessToken: null, refreshToken: null, expiresAt: 0 };
      const fresh = await getAccessToken();
      const res = await client.request({
        method,
        url,
        params,
        data: body,
        responseType,
        headers: { Authorization: `Bearer ${fresh}` },
      });
      return res;
    }
    throw err;
  }
}

async function authedRequest(method, url, opts = {}) {
  const res = await bearerRequest(http, method, url, opts);
  return res.data;
}

async function merchantAuthedRequest(method, url, opts = {}) {
  const res = await bearerRequest(merchantHttp, method, url, opts);
  return res.data;
}

async function merchantAuthedRequestRaw(method, url, opts = {}) {
  return bearerRequest(merchantHttp, method, url, opts);
}

/**
 * Health check. Returns true if we can issue a token.
 */
export async function pingPathao() {
  if (useMock()) return true;
  try {
    await getAccessToken();
    return true;
  } catch (err) {
    logger.warn(`[pathao] ping failed: ${err.message}`);
    return false;
  }
}

/**
 * GET /aladdin/api/v1/stores
 * Returns the list of merchant stores (we usually want the first / default).
 */
export async function fetchStores() {
  if (useMock()) {
    return [
      {
        store_id: 275216,
        store_name: 'Brainy Box (mock)',
        store_address: 'Demo address',
        is_active: 1,
        city_id: 1,
        zone_id: 300,
        hub_id: 280,
      },
    ];
  }
  const res = await authedRequest('GET', '/aladdin/api/v1/stores');
  return res?.data?.data ?? [];
}

/**
 * GET /aladdin/api/v1/orders/{consignment_id}/info
 * Pathao does NOT expose a list endpoint, so we look up consignments one by one.
 */
export async function fetchConsignmentInfo(consignmentId) {
  if (useMock()) {
    return mock.consignments().find((c) => c.consignment_id === consignmentId);
  }
  const res = await authedRequest(
    'GET',
    `/aladdin/api/v1/orders/${consignmentId}/info`,
  );
  return res?.data ?? null;
}

/**
 * Look up many consignments in parallel by their IDs.
 * Skips lookups that fail (e.g. 404) and returns only the successful hits.
 */
export async function fetchConsignmentsByIds(ids = []) {
  if (!ids.length) return [];
  if (useMock()) {
    const list = mock.consignments();
    return ids
      .map((id) => list.find((c) => c.consignment_id === id))
      .filter(Boolean);
  }
  const limit = pLimit(5);
  const results = await Promise.all(
    ids.map((id) =>
      limit(async () => {
        try {
          return await fetchConsignmentInfo(id);
        } catch (err) {
          logger.warn(`[pathao] lookup ${id} failed: ${err.message}`);
          return null;
        }
      }),
    ),
  );
  return results.filter(Boolean);
}

/**
 * GET /aladdin/api/v1/city-list  (plus zone/area helpers for shipment creation)
 */
export async function fetchCityList() {
  if (useMock()) {
    return [
      { city_id: 1, city_name: 'Dhaka' },
      { city_id: 2, city_name: 'Chittagong' },
      { city_id: 4, city_name: 'Rajshahi' },
    ];
  }
  const res = await authedRequest('GET', '/aladdin/api/v1/city-list');
  return res?.data?.data ?? [];
}

export async function fetchZoneList(cityId) {
  if (useMock()) {
    return [
      { zone_id: 298, zone_name: '60 feet' },
      { zone_id: 1070, zone_name: 'Abdullahpur Uttara' },
    ];
  }
  const res = await authedRequest(
    'GET',
    `/aladdin/api/v1/cities/${cityId}/zone-list`,
  );
  return res?.data?.data ?? [];
}

export async function fetchAreaList(zoneId) {
  if (useMock()) {
    return [
      { area_id: 37, area_name: 'Bonolota', home_delivery_available: true, pickup_available: true },
      { area_id: 3, area_name: 'Road 03', home_delivery_available: true, pickup_available: true },
    ];
  }
  const res = await authedRequest(
    'GET',
    `/aladdin/api/v1/zones/${zoneId}/area-list`,
  );
  return res?.data?.data ?? [];
}

/**
 * POST /aladdin/api/v1/merchant/price-plan
 * Estimate the delivery fee for a given store + recipient + weight.
 */
export async function calculatePrice({
  storeId,
  itemType = 2,
  deliveryType = 48,
  itemWeight = 0.5,
  recipientCity,
  recipientZone,
}) {
  if (useMock()) {
    return { price: 80, discount: 0, final_price: 80 };
  }
  const res = await authedRequest('POST', '/aladdin/api/v1/merchant/price-plan', {
    body: {
      store_id: String(storeId),
      item_type: itemType,
      delivery_type: deliveryType,
      item_weight: itemWeight,
      recipient_city: recipientCity,
      recipient_zone: recipientZone,
    },
  });
  return res?.data ?? null;
}

/**
 * POST /aladdin/api/v1/orders — create a shipment for a Woo order.
 */
export async function createConsignment(payload) {
  if (useMock()) {
    return {
      consignment_id: `MOCK${Date.now()}`,
      merchant_order_id: payload.merchant_order_id,
      order_status: 'Pending',
      delivery_fee: 80,
    };
  }
  const res = await authedRequest('POST', '/aladdin/api/v1/orders', { body: payload });
  return res?.data ?? null;
}

// Back-compat shim — analytics layer still imports this, but it now requires
// caller to pass discovered consignment IDs. Returning [] is correct when
// nothing is discoverable.
export async function fetchAllConsignments() {
  return [];
}

// ────────────────────────────────────────────────────────────────────────
// Pathao Merchant Panel API (invoices, monetary stats)
// Hosted on merchant.pathao.com, but accepts the same Bearer token.
// ────────────────────────────────────────────────────────────────────────

export async function fetchInvoiceStats({ type = 'all', fromDate, toDate } = {}) {
  if (useMock()) {
    return {
      total_collected: 425000,
      total_fee: 28500,
      total_received: 380000,
      total_receivable: 16500,
    };
  }
  const params = { type };
  if (fromDate) params.from_date = fromDate;
  if (toDate) params.to_date = toDate;
  const res = await merchantAuthedRequest(
    'GET',
    `/api/v1/monetary/stats/invoice`,
    { params },
  );
  return res?.data ?? null;
}

export async function fetchInvoiceList({
  page = 1,
  limit = 20,
  type = 'all',
  fromDate,
  toDate,
} = {}) {
  if (useMock()) {
    return {
      data: [],
      current_page: 1,
      per_page: limit,
      total: 0,
      last_page: 1,
    };
  }
  const params = { type, page, limit };
  if (fromDate) params.from_date = fromDate;
  if (toDate) params.to_date = toDate;
  const res = await merchantAuthedRequest(
    'GET',
    '/api/v1/monetary/invoices/receivable',
    { params },
  );
  return res?.data ?? null;
}

/**
 * Fetch every page of invoices in the given range. Lets the frontend search
 * across the full dataset without per-page round trips.
 */
export async function fetchAllInvoices({ fromDate, toDate, type = 'all' } = {}) {
  if (useMock()) return { data: [], total: 0 };
  const all = [];
  let page = 1;
  while (true) {
    const data = await fetchInvoiceList({
      page,
      limit: 100,
      type,
      fromDate,
      toDate,
    });
    const items = data?.data ?? [];
    all.push(...items);
    const lastPage = data?.last_page ?? data?.total_page ?? page;
    if (page >= lastPage || items.length === 0) break;
    page += 1;
    // Safety stop — Pathao reports total_page so this should never hit.
    if (page > 50) break;
  }
  return { data: all, total: all.length };
}

export async function fetchInvoiceDetail(invoiceId) {
  if (useMock()) return null;
  const res = await merchantAuthedRequest(
    'GET',
    `/api/v1/monetary/invoices/${invoiceId}`,
  );
  return res?.data ?? null;
}

// ────────────────────────────────────────────────────────────────────────
// Pathao Merchant Panel — Orders / Deliveries
// ────────────────────────────────────────────────────────────────────────

export async function fetchOrderStats({ type = 'active' } = {}) {
  if (useMock()) return null;
  const res = await merchantAuthedRequest('GET', '/api/v1/stats/order', {
    params: { type },
  });
  return res?.data ?? null;
}

/**
 * Date-aware order stats. Pathao's /stats/order endpoint doesn't accept a
 * date range, so we walk /orders/all in the requested range and aggregate.
 */
export async function computeOrderStatsByDate({ fromDate, toDate } = {}) {
  const { data: orders } = await fetchAllMerchantOrders({ fromDate, toDate });
  const stats = {
    total_orders: orders.length,
    total_orders_amount: 0,
    total_collectable_amount: 0,
    total_pending_orders: 0,
    total_pending_orders_amount: 0,
    pending: 0,
    at_sorting: 0,
    in_transit: 0,
    at_delivery_hub: 0,
    assigned_for_delivery: 0,
    delivery_on_hold: 0,
    delivered: 0,
    partial_delivery: 0,
    returned: 0,
    paid_return: 0,
    exchange: 0,
    cancelled: 0,
    total_delivery_fee: 0,
    total_cod_fee: 0,
    total_pathao_fee: 0,
    total_discount: 0,
  };

  const PENDING = new Set(['Pending', 'Pickup Requested', 'Pickup On Hold']);
  const DELIVERED = new Set(['Delivered', 'Delivery']);
  const RETURNED = new Set([
    'Returned',
    'Returned To Inventory',
    'Returned To Merchant',
    'Return To Merchant',
    'Return In Transit',
    'Return At Sorting',
  ]);

  for (const o of orders) {
    const amount = Number(o.order_amount) || 0;
    const fee = Number(o.total_fee) || 0;
    const dFee = Number(o.delivery_fee) || 0;
    const cFee = Number(o.cod_fee) || 0;
    const disc = Number(o.discount) || 0;

    stats.total_orders_amount += amount;
    stats.total_pathao_fee += fee;
    stats.total_delivery_fee += dFee;
    stats.total_cod_fee += cFee;
    stats.total_discount += disc;

    const s = o.order_status;

    if (PENDING.has(s)) {
      stats.pending += 1;
      stats.total_pending_orders += 1;
      stats.total_pending_orders_amount += amount;
    } else if (s === 'At Sorting' || s === 'At Sorting Hub') stats.at_sorting += 1;
    else if (s === 'In Transit') stats.in_transit += 1;
    else if (s === 'At Delivery Hub') stats.at_delivery_hub += 1;
    else if (s === 'Assigned for Delivery' || s === 'Out For Delivery')
      stats.assigned_for_delivery += 1;
    else if (s === 'On Hold') stats.delivery_on_hold += 1;
    else if (DELIVERED.has(s)) {
      stats.delivered += 1;
      stats.total_collectable_amount += amount;
    } else if (s === 'Partial Delivery') stats.partial_delivery += 1;
    else if (RETURNED.has(s)) stats.returned += 1;
    else if (s === 'Paid Return') stats.paid_return += 1;
    else if (s === 'Exchange') stats.exchange += 1;
    else if (s === 'Pickup Cancel') stats.cancelled += 1;
  }

  return stats;
}

export async function fetchMerchantOrderList({
  page = 1,
  limit = 50,
  fromDate,
  toDate,
} = {}) {
  if (useMock()) {
    return { data: [], total: 0, current_page: 1, last_page: 1 };
  }
  const params = { page, limit };
  if (fromDate) params.from_date = fromDate;
  if (toDate) params.to_date = toDate;
  const res = await merchantAuthedRequest(
    'GET',
    '/api/v1/orders/all',
    { params },
  );
  return res?.data ?? null;
}

/**
 * Fetch every page in the date range. Lets the UI tab/search/filter without
 * round trips. Pathao reports total_page, so this terminates predictably.
 */
export async function fetchAllMerchantOrders({ fromDate, toDate } = {}) {
  if (useMock()) return { data: [], total: 0 };
  const all = [];
  let page = 1;
  while (true) {
    const data = await fetchMerchantOrderList({
      page,
      limit: 100,
      fromDate,
      toDate,
    });
    const items = data?.data ?? [];
    all.push(...items);
    const lastPage = data?.last_page ?? page;
    if (page >= lastPage || items.length === 0) break;
    page += 1;
    if (page > 50) break; // safety
  }
  return { data: all, total: all.length };
}

export async function fetchMerchantOrderDetail(consignmentId) {
  if (useMock()) return null;
  const res = await merchantAuthedRequest(
    'GET',
    `/api/v1/orders/${consignmentId}`,
  );
  return res?.data ?? null;
}

export async function downloadMerchantOrderPod(consignmentId) {
  if (useMock()) {
    return { buffer: Buffer.from('%PDF-1.4 mock'), contentType: 'application/pdf' };
  }
  const res = await merchantAuthedRequestRaw(
    'GET',
    `/api/v1/orders/${consignmentId}/pod`,
    { responseType: 'arraybuffer' },
  );
  return {
    buffer: Buffer.from(res.data),
    contentType: 'application/pdf',
  };
}

/**
 * Returns { buffer, contentType } for the invoice PDF. Pathao mislabels the
 * content-type as application/json but the body is genuine PDF bytes.
 */
export async function downloadInvoicePdf(invoiceId) {
  if (useMock()) {
    return { buffer: Buffer.from('%PDF-1.4 mock'), contentType: 'application/pdf' };
  }
  const res = await merchantAuthedRequestRaw(
    'GET',
    `/api/v1/monetary/invoices/${invoiceId}/download`,
    { responseType: 'arraybuffer' },
  );
  return {
    buffer: Buffer.from(res.data),
    contentType: 'application/pdf',
  };
}
