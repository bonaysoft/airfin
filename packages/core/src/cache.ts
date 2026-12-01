// Small key/value cache the core uses for TMDB responses and plugin lookups. A host backs it
// with whatever it has, such as Workers KV.
export interface CacheStore {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { ttlSeconds?: number }): Promise<void>;
}

export class MemoryCache implements CacheStore {
  private readonly store = new Map<string, string>();

  async get(key: string): Promise<string | null> {
    return this.store.get(key) ?? null;
  }

  async put(key: string, value: string): Promise<void> {
    this.store.set(key, value);
  }
}
