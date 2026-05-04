import { Router } from 'express';
import {
  listStores,
  listCities,
  listZones,
  listAreas,
  calcPrice,
  shipOrder,
  trackConsignment,
  diagnostic,
  invoiceStats,
  invoiceList,
  invoiceAll,
  invoiceDetail,
  invoicePdf,
  merchantOrderList,
  merchantOrderAll,
  merchantOrderDetail,
  merchantOrderPod,
  merchantOrderStats,
  merchantOrderStatsByDate,
} from '../controllers/pathao.controller.js';

const router = Router();

router.get('/diagnostic', diagnostic);
router.get('/stores', listStores);
router.get('/cities', listCities);
router.get('/cities/:cityId/zones', listZones);
router.get('/zones/:zoneId/areas', listAreas);
router.post('/price', calcPrice);
router.post('/ship/:orderId', shipOrder);
router.get('/track/:consignmentId', trackConsignment);

// Invoices (Pathao merchant panel API)
router.get('/invoices/stats', invoiceStats);
router.get('/invoices/all', invoiceAll);
router.get('/invoices/:id/pdf', invoicePdf);
router.get('/invoices/:id', invoiceDetail);
router.get('/invoices', invoiceList);

// Pathao orders / deliveries (merchant panel API). Order matters: literal
// segments before /:id so they're not swallowed.
router.get('/orders/all', merchantOrderAll);
router.get('/orders/stats', merchantOrderStats);
router.get('/orders/stats-by-date', merchantOrderStatsByDate);
router.get('/orders/:id/pod', merchantOrderPod);
router.get('/orders/:id', merchantOrderDetail);
router.get('/orders', merchantOrderList);

export default router;
