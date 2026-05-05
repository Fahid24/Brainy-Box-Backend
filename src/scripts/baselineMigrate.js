#!/usr/bin/env node
/**
 * One-shot CLI for the cost-lot baseline import.
 *
 * Usage (from project root):
 *   npm run migrate:baseline
 *
 * Or directly:
 *   node backend/src/scripts/baselineMigrate.js
 *
 * Idempotent — products that already have an `isMigrated: true` lot are
 * skipped, so re-running is safe and will pick up any newly-added products.
 */
import 'dotenv/config';
import mongoose from 'mongoose';
import { connectMongo } from '../config/mongo.js';
import { runBaselineMigration } from '../controllers/costLots.controller.js';
import { logger } from '../utils/logger.js';

async function main() {
  const start = Date.now();
  try {
    await connectMongo();
    logger.info('[migrate] starting baseline cost-lot import…');
    const { imported, skipped } = await runBaselineMigration();
    const ms = Date.now() - start;
    logger.info(
      `[migrate] done in ${ms}ms — imported ${imported}, skipped ${skipped}`,
    );
    process.exitCode = 0;
  } catch (e) {
    logger.error(`[migrate] failed: ${e.message}`);
    if (e.stack) logger.error(e.stack);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect().catch(() => {});
  }
}

main();
