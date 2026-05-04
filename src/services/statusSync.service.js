import pLimit from 'p-limit';
import { fetchAllOrders, updateOrder } from './woo.service.js';
import { fetchAllMerchantOrders } from './pathao.service.js';
import { logger } from '../utils/logger.js';

// Pathao `order_status` → WooCommerce status. Only mappings that move the
// order to a different state are listed; everything else leaves WC alone
// (orders default to `processing` and stay there until they reach a terminal
// Pathao state).
export const PATHAO_TO_WC_STATUS = {
  Delivered: 'completed',
  Delivery: 'completed',
  'Partial Delivery': 'completed',
  'Pickup Cancel': 'cancelled',
  Returned: 'cancelled',
  'Returned To Merchant': 'cancelled',
  'Return To Merchant': 'cancelled',
  'Returned To Inventory': 'cancelled',
  'Paid Return': 'refunded',
  'Pickup On Hold': 'on-hold',
  'On Hold': 'on-hold',
  'Reattempt Requested': 'on-hold',
};

/**
 * Sync WooCommerce order statuses to match their Pathao counterparts.
 * Skips orders where the Woo status is already correct — no PUT.
 */
export async function syncStatusesForRange({ fromDate, toDate } = {}) {
  const [orders, pathao] = await Promise.all([
    fetchAllOrders({ startDate: fromDate, endDate: toDate }).catch((e) => {
      logger.warn(`[sync] woo orders fetch failed: ${e.message}`);
      return [];
    }),
    fetchAllMerchantOrders({ fromDate, toDate }).catch((e) => {
      logger.warn(`[sync] pathao orders fetch failed: ${e.message}`);
      return { data: [] };
    }),
  ]);

  const pathaoMap = new Map();
  for (const p of pathao?.data || []) {
    if (p.merchant_order_id)
      pathaoMap.set(String(p.merchant_order_id), p);
  }

  const updates = [];
  let alreadyMatched = 0;
  for (const o of orders) {
    const p = pathaoMap.get(String(o.id));
    if (!p) continue;
    const desired = PATHAO_TO_WC_STATUS[p.order_status];
    if (!desired) continue; // no mapping → don't touch WC
    if (desired === o.status) {
      alreadyMatched += 1;
      continue;
    }
    updates.push({
      orderId: o.id,
      from: o.status,
      to: desired,
      pathaoStatus: p.order_status,
      consignmentId: p.order_consignment_id,
    });
  }

  // Be polite to WC — small concurrency.
  const limit = pLimit(3);
  const results = await Promise.all(
    updates.map((u) =>
      limit(() =>
        updateOrder(u.orderId, { status: u.to })
          .then(() => ({ ...u, ok: true }))
          .catch((e) => ({ ...u, ok: false, error: e.message })),
      ),
    ),
  );

  const succeeded = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok).length;
  if (succeeded || failed) {
    logger.info(
      `[sync] ${succeeded} updated, ${failed} failed, ${alreadyMatched} already matched`,
    );
  }
  return {
    total: orders.length,
    matchedToPathao: pathaoMap.size,
    alreadyMatched,
    updateAttempts: updates.length,
    succeeded,
    failed,
    details: results,
  };
}
