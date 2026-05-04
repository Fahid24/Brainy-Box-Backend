import { asyncHandler } from '../middleware/asyncHandler.js';
import { cacheable, invalidate } from '../utils/cache.js';
import {
  fetchConsignmentInfo,
  fetchConsignmentsByIds,
} from '../services/pathao.service.js';
import {
  fetchAllOrders,
  readPathaoConsignmentId,
} from '../services/woo.service.js';

/**
 * Pathao has no list-orders endpoint. To list deliveries we walk WooCommerce
 * orders, read each one's stored Pathao consignment id, and look those up.
 */
export const listDeliveries = asyncHandler(async (req, res) => {
  const { startDate, endDate } = req.query;
  if (req.query.refresh === '1') await invalidate('deliveries:');
  const key = `deliveries:${startDate || 'all'}:${endDate || 'all'}`;
  const data = await cacheable(key, undefined, async () => {
    let orders = [];
    try {
      orders = await fetchAllOrders({ startDate, endDate });
    } catch {
      return { items: [], reason: 'woo_unavailable' };
    }
    const ids = orders.map(readPathaoConsignmentId).filter(Boolean);
    if (!ids.length) return { items: [], reason: 'no_consignment_ids' };
    const items = await fetchConsignmentsByIds(ids);
    return { items, reason: null };
  });
  res.json({ count: data.items.length, ...data });
});

export const getDelivery = asyncHandler(async (req, res) => {
  const data = await fetchConsignmentInfo(req.params.id);
  res.json(data);
});
