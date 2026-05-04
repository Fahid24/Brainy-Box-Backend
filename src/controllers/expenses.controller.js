import { asyncHandler } from '../middleware/asyncHandler.js';
import { Expense } from '../models/expense.model.js';
import { fetchInvoiceStats } from '../services/pathao.service.js';
import { logger } from '../utils/logger.js';

function parseDateRange(req) {
  const q = {};
  const { fromDate, toDate } = req.query;
  if (fromDate || toDate) {
    q.expenseDate = {};
    if (fromDate) q.expenseDate.$gte = new Date(fromDate);
    if (toDate) {
      const end = new Date(toDate);
      end.setUTCHours(23, 59, 59, 999);
      q.expenseDate.$lte = end;
    }
  }
  if (req.query.category && req.query.category !== 'all') {
    q.category = req.query.category;
  }
  return q;
}

export const listExpenses = asyncHandler(async (req, res) => {
  const q = parseDateRange(req);
  const items = await Expense.find(q).sort({ expenseDate: -1, createdAt: -1 });
  res.json({ count: items.length, items });
});

export const getSummary = asyncHandler(async (req, res) => {
  const q = parseDateRange(req);
  const items = await Expense.find(q);

  // Fetch live Pathao delivery fee for the same date range. We always treat
  // this as the authoritative Pathao expense — any stored 'pathao' rows are
  // record-keeping artifacts from the cron import and would double-count.
  let pathaoLiveFee = null;
  try {
    const invoice = await fetchInvoiceStats({
      type: 'all',
      fromDate: req.query.fromDate,
      toDate: req.query.toDate,
    });
    pathaoLiveFee =
      invoice && typeof invoice.total_fee === 'number'
        ? +invoice.total_fee.toFixed(2)
        : 0;
  } catch (e) {
    logger.warn(`[expenses] live pathao fee fetch failed: ${e.message}`);
  }

  const byCategory = {};
  let nonPathaoTotal = 0;
  let storedPathao = 0;
  for (const e of items) {
    byCategory[e.category] = (byCategory[e.category] || 0) + e.amount;
    if (e.category === 'pathao') storedPathao += e.amount;
    else nonPathaoTotal += e.amount;
  }

  // If live fetch worked, override; otherwise fall back to stored entries.
  const pathaoFee = pathaoLiveFee != null ? pathaoLiveFee : storedPathao;
  byCategory.pathao = pathaoFee;
  const total = +(nonPathaoTotal + pathaoFee).toFixed(2);

  res.json({
    total,
    count: items.length,
    byCategory,
    pathaoLiveFee, // null if Pathao unreachable; client uses this to decide UX
    pathaoStoredFee: storedPathao,
    range: { fromDate: req.query.fromDate || null, toDate: req.query.toDate || null },
  });
});

export const createExpense = asyncHandler(async (req, res) => {
  const { title, amount, category, notes, expenseDate, isRecurring } = req.body;
  if (!title || amount == null) {
    return res.status(400).json({ error: 'title and amount are required' });
  }
  const created = await Expense.create({
    title: title.trim(),
    amount: Number(amount),
    category: category || 'other',
    notes: notes || '',
    expenseDate: expenseDate ? new Date(expenseDate) : new Date(),
    isRecurring: !!isRecurring,
    createdBy: req.user?.sub || null,
  });
  res.status(201).json(created);
});

export const updateExpense = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const updates = {};
  for (const k of [
    'title',
    'amount',
    'category',
    'notes',
    'expenseDate',
    'isRecurring',
  ]) {
    if (req.body[k] !== undefined) updates[k] = req.body[k];
  }
  if (updates.expenseDate) updates.expenseDate = new Date(updates.expenseDate);
  if (updates.amount != null) updates.amount = Number(updates.amount);
  const updated = await Expense.findByIdAndUpdate(id, updates, { new: true });
  if (!updated) return res.status(404).json({ error: 'Not found' });
  res.json(updated);
});

export const deleteExpense = asyncHandler(async (req, res) => {
  const out = await Expense.findByIdAndDelete(req.params.id);
  if (!out) return res.status(404).json({ error: 'Not found' });
  res.json({ ok: true });
});

export const getCategories = asyncHandler(async (req, res) => {
  res.json([
    { id: 'pathao', label: 'Pathao Delivery', auto: true },
    { id: 'marketing', label: 'Marketing & Ads' },
    { id: 'salary', label: 'Salaries' },
    { id: 'inventory', label: 'Inventory / COGS' },
    { id: 'utilities', label: 'Utilities' },
    { id: 'rent', label: 'Rent' },
    { id: 'tax', label: 'Tax' },
    { id: 'other', label: 'Other' },
  ]);
});
