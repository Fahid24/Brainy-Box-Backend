import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import morgan from 'morgan';

import { config } from './config/env.js';
import { logger } from './utils/logger.js';
import { connectMongo } from './config/mongo.js';
import { seedAdmin } from './config/seed.js';
import { startMonthlyExpenseCron } from './jobs/monthlyExpenses.js';
import router from './routes/index.js';
import { errorHandler, notFound } from './middleware/errorHandler.js';

const app = express();

app.use(helmet());
app.use(cors({ origin: config.corsOrigin, credentials: true }));
app.use(compression());
app.use(express.json({ limit: '1mb' }));
app.use(morgan(config.nodeEnv === 'production' ? 'combined' : 'dev'));

app.use('/api', router);

app.use(notFound);
app.use(errorHandler);

async function bootstrap() {
  try {
    await connectMongo();
    await seedAdmin();
    startMonthlyExpenseCron();
  } catch (err) {
    logger.error(`[bootstrap] failed: ${err.message}`);
    process.exit(1);
  }
  app.listen(config.port, () => {
    logger.info(`BrainyBox API listening on http://localhost:${config.port}`);
  });
}

bootstrap();
