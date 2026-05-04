import axios from 'axios';
import { asyncHandler } from '../middleware/asyncHandler.js';
import { cacheable, invalidate } from '../utils/cache.js';
import { fetchAllOrders } from '../services/woo.service.js';
import { syncStatusesForRange } from '../services/statusSync.service.js';
import { config } from '../config/env.js';

const wcAuth = () => ({
  username: config.woo.consumerKey,
  password: config.woo.consumerSecret,
});
const wcUrl = (path) =>
  `${config.woo.url.replace(/\/$/, '')}/wp-json/${config.woo.version}/${path}`;

export const listOrders = asyncHandler(async (req, res) => {
  const { startDate, endDate, status } = req.query;
  if (req.query.refresh === '1') await invalidate('orders:');
  const key = `orders:${startDate || 'all'}:${endDate || 'all'}:${status || 'any'}`;
  const data = await cacheable(key, undefined, () =>
    fetchAllOrders({ startDate, endDate, status }),
  );
  res.json({ count: data.length, items: data });
});

export const getOrder = asyncHandler(async (req, res) => {
  const { data } = await axios.get(wcUrl(`orders/${req.params.id}`), {
    auth: wcAuth(),
    timeout: 30000,
  });
  res.json(data);
});

export const patchOrder = asyncHandler(async (req, res) => {
  const { data } = await axios.put(wcUrl(`orders/${req.params.id}`), req.body, {
    auth: wcAuth(),
    timeout: 30000,
  });
  await Promise.all([invalidate('orders:'), invalidate('dashboard:')]);
  res.json(data);
});

export const addOrderNote = asyncHandler(async (req, res) => {
  const { data } = await axios.post(
    wcUrl(`orders/${req.params.id}/notes`),
    {
      note: req.body.note,
      customer_note: !!req.body.customer_note,
    },
    { auth: wcAuth(), timeout: 30000 },
  );
  res.json(data);
});

export const listOrderNotes = asyncHandler(async (req, res) => {
  const { data } = await axios.get(wcUrl(`orders/${req.params.id}/notes`), {
    auth: wcAuth(),
    timeout: 30000,
  });
  res.json(data);
});

export const syncPathaoStatuses = asyncHandler(async (req, res) => {
  const out = await syncStatusesForRange({
    fromDate: req.query.fromDate,
    toDate: req.query.toDate,
  });
  if (out.succeeded > 0) {
    await Promise.all([invalidate('orders:'), invalidate('dashboard:')]);
  }
  res.json(out);
});
