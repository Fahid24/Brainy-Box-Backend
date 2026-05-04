import { User } from '../models/user.model.js';
import { config } from './env.js';
import { logger } from '../utils/logger.js';

export async function seedAdmin() {
  const email = config.auth.seedAdminEmail;
  const password = config.auth.seedAdminPassword;
  if (!password) {
    logger.warn('[seed] SEED_ADMIN_PASSWORD not set — skipping admin seed');
    return;
  }
  const existing = await User.findOne({ email: email.toLowerCase().trim() });
  if (existing) {
    logger.info(`[seed] admin ${email} already exists`);
    return;
  }
  const passwordHash = await User.hashPassword(password);
  await User.create({
    email: email.toLowerCase().trim(),
    passwordHash,
    name: config.auth.seedAdminName,
    role: 'admin',
  });
  logger.info(`[seed] created admin ${email}`);
}
