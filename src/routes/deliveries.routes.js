import { Router } from 'express';
import {
  listDeliveries,
  getDelivery,
} from '../controllers/deliveries.controller.js';

const router = Router();

router.get('/', listDeliveries);
router.get('/:id', getDelivery);

export default router;
