#!/usr/bin/env node
/**
 * Wipes every auto-generated baseline cost lot (isMigrated: true).
 * Use this if the auto-imported quantities are wrong and you want to
 * re-run `npm run migrate:baseline` from a clean slate.
 *
 * Usage (from project root):
 *   npm run migrate:reset
 *
 * SAFETY:
 *   - Only deletes rows where isMigrated === true. Manually-added lots
 *     (those you created via "+ Add lot" in the dashboard) are untouched.
 *   - Touches MongoDB only — WordPress products, stock, and orders are
 *     not modified in any way.
 *
 * Idempotent: running it twice is fine, the second run just deletes 0.
 */
import 'dotenv/config';
import mongoose from 'mongoose';
import { connectMongo } from '../config/mongo.js';
import { CostLot } from '../models/costLot.model.js';
import { logger } from '../utils/logger.js';

async function main() {
  const start = Date.now();
  try {
    await connectMongo();
    const before = await CostLot.countDocuments({ isMigrated: true });
    const total = await CostLot.countDocuments({});
    const manual = total - before;

    if (before === 0) {
      logger.info('[reset] no baseline lots to delete (0 found)');
      logger.info(`[reset] manual lots in collection: ${manual} (untouched)`);
      return;
    }

    logger.info(
      `[reset] deleting ${before} baseline lot${before === 1 ? '' : 's'} ` +
        `· keeping ${manual} manual lot${manual === 1 ? '' : 's'}…`,
    );
    const result = await CostLot.deleteMany({ isMigrated: true });
    const ms = Date.now() - start;
    logger.info(`[reset] done in ${ms}ms — deleted ${result.deletedCount}`);
    logger.info(
      '[reset] tip: click "Refresh" on the dashboard (or restart the dev server) to bust the analytics cache.',
    );
    process.exitCode = 0;
  } catch (e) {
    logger.error(`[reset] failed: ${e.message}`);
    if (e.stack) logger.error(e.stack);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect().catch(() => {});
  }
}

main();
