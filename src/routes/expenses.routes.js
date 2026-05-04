import { Router } from 'express';
import {
  listExpenses,
  getSummary,
  createExpense,
  updateExpense,
  deleteExpense,
  getCategories,
} from '../controllers/expenses.controller.js';

const router = Router();

router.get('/categories', getCategories);
router.get('/summary', getSummary);
router.get('/', listExpenses);
router.post('/', createExpense);
router.put('/:id', updateExpense);
router.delete('/:id', deleteExpense);

export default router;
