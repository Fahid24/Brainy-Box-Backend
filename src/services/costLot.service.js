import { CostLot } from '../models/costLot.model.js';

/**
 * Fetch every CostLot for the given Woo product IDs and group them into a
 * lookup map keyed by `${productId}|${variationId ?? ''}`. Each value is an
 * array of lots pre-sorted by receivedAt desc (then createdAt desc to make
 * same-day ties deterministic — newest-created wins).
 *
 * Used once per dashboard build so the per-line-item cost lookup is O(lots
 * for this product) without N+1 round-trips.
 */
export async function buildLotIndex(productIds) {
  if (!productIds || productIds.length === 0) return new Map();
  const lots = await CostLot.find({ productId: { $in: productIds } })
    .sort({ receivedAt: -1, createdAt: -1 })
    .lean();
  const byKey = new Map();
  for (const lot of lots) {
    const key = `${lot.productId}|${lot.variationId ?? ''}`;
    let bucket = byKey.get(key);
    if (!bucket) {
      bucket = [];
      byKey.set(key, bucket);
    }
    bucket.push(lot);
  }
  return byKey;
}

/**
 * Resolve the unit cost for a sale at orderDate. Cascade:
 *   1) variation-specific lot at-or-before orderDate
 *   2) product-level lot (variationId = null) at-or-before orderDate
 *   3) null  (caller falls back to _wc_cog_cost meta via readProductCost)
 */
export function resolveLotCost(index, productId, variationId, orderDate) {
  const od = new Date(orderDate);
  const keys = [];
  if (variationId) keys.push(`${productId}|${variationId}`);
  keys.push(`${productId}|`);
  for (const key of keys) {
    const lots = index.get(key);
    if (!lots) continue;
    // Bucket is sorted desc; first hit wins.
    const hit = lots.find((l) => new Date(l.receivedAt) <= od);
    if (hit) return Number(hit.cost) || 0;
  }
  return null;
}
