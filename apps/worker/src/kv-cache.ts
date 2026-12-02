import type { CacheStore } from '@tftt/airfin-core';

export function kvCache(kv: KVNamespace): CacheStore {
  return {
    get: (key) => kv.get(key),
    put: (key, value, options) =>
      kv.put(key, value, options?.ttlSeconds ? { expirationTtl: options.ttlSeconds } : undefined),
  };
}
