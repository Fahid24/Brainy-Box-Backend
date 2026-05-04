import { Router } from 'express';
import {
  listOrders,
  getOrder,
  patchOrder,
  addOrderNote,
  listOrderNotes,
  syncPathaoStatuses,
} from '../controllers/orders.controller.js';

const router = Router();

router.get('/', listOrders);
router.post('/sync-pathao', syncPathaoStatuses);
router.get('/:id', getOrder);
router.put('/:id', patchOrder);
router.get('/:id/notes', listOrderNotes);
router.post('/:id/notes', addOrderNote);

export default router;
