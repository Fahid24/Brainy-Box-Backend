import mongoose from 'mongoose';
import { config } from './env.js';
import { logger } from '../utils/logger.js';

let connected = false;

export async function connectMongo() {
  if (connected) return mongoose.connection;
  mongoose.set('strictQuery', true);
  await mongoose.connect(config.auth.mongoUri, {
    serverSelectionTimeoutMS: 10000,
  });
  connected = true;
  logger.info('[mongo] connected');
  return mongoose.connection;
}
