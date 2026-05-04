import { asyncHandler } from '../middleware/asyncHandler.js';
import { cacheable, invalidate } from '../utils/cache.js';
import { buildDashboard } from '../services/analytics.service.js';

export const getDashboard = asyncHandler(async (req, res) => {
  const { startDate, endDate } = req.query;
  if (req.query.refresh === '1') await invalidate('dashboard:');
  const key = `dashboard:${startDate || 'all'}:${endDate || 'all'}`;
  const data = await cacheable(key, undefined, () =>
    buildDashboard({ startDate, endDate }),
  );
  res.json(data);
});
