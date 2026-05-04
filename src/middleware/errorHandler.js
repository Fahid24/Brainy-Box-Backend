import { logger } from '../utils/logger.js';

export function notFound(req, res, next) {
  res.status(404).json({ error: 'Not Found', path: req.originalUrl });
}

// eslint-disable-next-line no-unused-vars
export function errorHandler(err, req, res, next) {
  const status = err.status || err.response?.status || 500;
  const message = err.message || 'Internal Server Error';
  logger.error(`[${status}] ${req.method} ${req.originalUrl} - ${message}`);
  if (err.response?.data) logger.debug('upstream:', err.response.data);
  res.status(status).json({
    error: message,
    ...(process.env.NODE_ENV !== 'production' && { stack: err.stack }),
  });
}
