import { config } from '../config/env.js';

const store = new Map();

function isExpired(entry) {
  return entry.expiresAt !== 0 && entry.expiresAt <= Date.now();
}

export async function cacheable(key, ttl, producer) {
  const hit = store.get(key);
  if (hit && !isExpired(hit)) return hit.value;
  if (hit) store.delete(key);

  const value = await producer();
  const ttlSeconds = ttl ?? config.cache.ttl;
  store.set(key, {
    value,
    expiresAt: ttlSeconds > 0 ? Date.now() + ttlSeconds * 1000 : 0,
  });
  return value;
}

export async function invalidate(prefix) {
  for (const key of store.keys()) {
    if (key.startsWith(prefix)) store.delete(key);
  }
}

setInterval(() => {
  for (const [key, entry] of store) {
    if (isExpired(entry)) store.delete(key);
  }
}, 60_000).unref();
