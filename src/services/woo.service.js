import WooCommerceRestApi from '@woocommerce/woocommerce-rest-api';
import pLimit from 'p-limit';
import axios from 'axios';
import { config } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { mock } from './mocks.js';

const useMock = () => config.mock.woo;

export async function pingWoo() {
  if (useMock()) return true;
  try {
    await api.get('products', { per_page: 1 });
    return true;
  } catch (err) {
    logger.warn(`[woo] ping failed: ${err.message}`);
    return false;
  }
}

export function readPathaoConsignmentId(order) {
  const key = config.woo.pathaoConsignmentMetaKey;
  const meta = order?.meta_data?.find((m) => m.key === key);
  return meta?.value || null;
}

const api = new WooCommerceRestApi.default({
  url: config.woo.url,
  consumerKey: config.woo.consumerKey,
  consumerSecret: config.woo.consumerSecret,
  version: config.woo.version,
  queryStringAuth: true, // safer over HTTPS, required by some hosts
  timeout: 30000,
});

/**
 * Fetch every page of a WooCommerce list endpoint in parallel (after the
 * first request reveals X-WP-TotalPages). Returns the flat array.
 */
async function fetchAllPaginated(endpoint, params = {}) {
  const perPage = config.woo.pageSize;
  const first = await api.get(endpoint, { ...params, per_page: perPage, page: 1 });
  const totalPages = parseInt(first.headers['x-wp-totalpages'] || '1', 10);
  if (totalPages <= 1) return first.data;

  const limit = pLimit(4); // be polite to the upstream
  const rest = await Promise.all(
    Array.from({ length: totalPages - 1 }, (_, i) =>
      limit(() =>
        api
          .get(endpoint, { ...params, per_page: perPage, page: i + 2 })
          .then((r) => r.data)
          .catch((err) => {
            logger.warn(`[woo] page ${i + 2} failed: ${err.message}`);
            return [];
          }),
      ),
    ),
  );

  return first.data.concat(...rest);
}

export async function fetchAllOrders({ startDate, endDate, status } = {}) {
  if (useMock()) return mock.orders({ startDate, endDate, status });
  const params = {};
  if (startDate) params.after = new Date(startDate).toISOString();
  if (endDate) params.before = new Date(endDate).toISOString();
  if (status) params.status = status;
  return fetchAllPaginated('orders', params);
}

export async function fetchAllProducts() {
  if (useMock()) return mock.products();
  return fetchAllPaginated('products', {});
}

export async function updateOrder(id, payload) {
  if (useMock()) return { id, ...payload };
  const { data } = await api.put(`orders/${id}`, payload);
  return data;
}

export async function fetchProduct(id) {
  if (useMock()) return mock.product(id);
  const { data } = await api.get(`products/${id}`);
  return data;
}

export async function fetchProductVariations(productId) {
  if (useMock()) return [];
  return fetchAllPaginated(`products/${productId}/variations`, {});
}

export async function updateProduct(id, payload) {
  if (useMock()) return mock.updateProduct(id, payload);
  const { data } = await api.put(`products/${id}`, payload);
  return data;
}

export async function createProduct(payload) {
  if (useMock()) {
    const list = mock.products();
    const next = {
      id: 9000 + list.length,
      name: payload.name || 'New Product',
      sku: payload.sku || `BB-${9000 + list.length}`,
      price: String(payload.regular_price || '0'),
      regular_price: String(payload.regular_price || '0'),
      stock_quantity: Number(payload.stock_quantity || 0),
      manage_stock: true,
      stock_status: Number(payload.stock_quantity || 0) > 0 ? 'instock' : 'outofstock',
      images: payload.images || [],
      categories: [],
      meta_data: [],
      date_created: new Date().toISOString(),
    };
    list.push(next);
    return next;
  }
  const { data } = await api.post('products', payload);
  return data;
}

export async function deleteProduct(id, { force = true } = {}) {
  if (useMock()) {
    return { id, deleted: true };
  }
  const { data } = await api.delete(`products/${id}`, { force });
  return data;
}

/**
 * Upload an image to the WordPress Media Library and return its URL.
 * Uses /wp-json/wp/v2/media — this endpoint requires a real WordPress user
 * authenticated via Application Password. Woo consumer keys are NOT accepted
 * here.
 */
export async function uploadMedia({ buffer, filename, mimetype }) {
  if (useMock()) {
    return {
      id: Date.now(),
      source_url: `https://picsum.photos/seed/${Date.now()}/600/600`,
    };
  }

  if (!config.wp.username || !config.wp.appPassword) {
    throw new Error(
      'Image upload requires WP_USERNAME and WP_APP_PASSWORD in backend/.env. ' +
        'Create an Application Password at WP Admin → Users → your user → Application Passwords.',
    );
  }

  const url = `${config.woo.url.replace(/\/$/, '')}/wp-json/wp/v2/media`;
  const auth = Buffer.from(
    `${config.wp.username}:${config.wp.appPassword}`,
  ).toString('base64');
  const { data } = await axios.post(url, buffer, {
    headers: {
      Authorization: `Basic ${auth}`,
      'Content-Type': mimetype,
      'Content-Disposition': `attachment; filename="${filename}"`,
    },
    maxBodyLength: 25 * 1024 * 1024,
    maxContentLength: 25 * 1024 * 1024,
    timeout: 60000,
  });
  return data;
}

// Categories
export async function fetchAllCategories() {
  if (useMock()) {
    return [
      { id: 1, name: 'Toys', slug: 'toys', count: 5 },
      { id: 2, name: 'STEM', slug: 'stem', count: 3 },
      { id: 3, name: 'Books', slug: 'books', count: 2 },
    ];
  }
  return fetchAllPaginated('products/categories', {});
}
export async function createCategory(payload) {
  if (useMock()) return { id: Date.now(), ...payload };
  const { data } = await api.post('products/categories', payload);
  return data;
}

// Tags
export async function fetchAllTags() {
  if (useMock()) {
    return [
      { id: 11, name: 'Bestseller', slug: 'bestseller', count: 4 },
      { id: 12, name: 'New Arrival', slug: 'new-arrival', count: 7 },
    ];
  }
  return fetchAllPaginated('products/tags', {});
}
export async function createTag(payload) {
  if (useMock()) return { id: Date.now(), ...payload };
  const { data } = await api.post('products/tags', payload);
  return data;
}

/**
 * Read product cost from configured meta key (Cost of Goods plugin etc.)
 */
export function readProductCost(product) {
  const meta = product?.meta_data?.find((m) => m.key === config.woo.costMetaKey);
  const n = parseFloat(meta?.value);
  return Number.isFinite(n) ? n : 0;
}
