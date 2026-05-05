import { Router } from 'express';
import { config } from '../config/env.js';
import { pingWoo } from '../services/woo.service.js';
import { pingPathao } from '../services/pathao.service.js';
import { requireAuth } from '../middleware/requireAuth.js';
import authRoutes from './auth.routes.js';
import dashboardRoutes from './dashboard.routes.js';
import productsRoutes from './products.routes.js';
import ordersRoutes from './orders.routes.js';
import deliveriesRoutes from './deliveries.routes.js';
import pathaoRoutes from './pathao.routes.js';
import expensesRoutes from './expenses.routes.js';
import costLotsRoutes from './costLots.routes.js';
import notificationsRoutes from './notifications.routes.js';

const router = Router();

router.get('/health', (req, res) => res.json({ ok: true, ts: Date.now() }));

router.get('/meta', async (req, res) => {
  const [wooOk, pathaoOk] = await Promise.all([pingWoo(), pingPathao()]);
  const sourceStatus = (mockFlag, ok) => {
    if (mockFlag) return 'mock';
    return ok ? 'live' : 'down';
  };
  res.json({
    mockMode: config.mockMode,
    nodeEnv: config.nodeEnv,
    sources: {
      woo: sourceStatus(config.mock.woo, wooOk),
      pathao: sourceStatus(config.mock.pathao, pathaoOk),
    },
    ts: Date.now(),
  });
});

router.use('/auth', authRoutes);

// Everything below requires a valid JWT.
router.use(requireAuth);

router.use('/dashboard', dashboardRoutes);
router.use('/products', productsRoutes);
router.use('/orders', ordersRoutes);
router.use('/deliveries', deliveriesRoutes);
router.use('/pathao', pathaoRoutes);
router.use('/expenses', expensesRoutes);
router.use('/cost-lots', costLotsRoutes);
router.use('/notifications', notificationsRoutes);

export default router;
