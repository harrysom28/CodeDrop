/**
 * Splits long values across several entries. Phone keychains only reliably hold about 2 KB each,
 * and a sign-in session is longer than that.
 */
export interface KeyValueStore {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

/** At most 3 bytes per character, so this stays under 2,048 bytes. */
const CHUNK = 600;

export function chunkedStorage(store: KeyValueStore): KeyValueStore {
  // The main entry says which set of pieces is current ("a:3"), so a write that is cut off
  // half-way leaves the previous value readable instead of a mix of both.
  async function head(key: string) {
    const [set, count] = ((await store.getItem(key)) ?? '').split(':');
    return set && count ? { set, count: Number(count) } : null;
  }
  async function clear(key: string, set: string, count: number) {
    for (let i = 0; i < count; i++) await store.removeItem(`${key}.${set}.${i}`);
  }

  return {
    async getItem(key) {
      const h = await head(key);
      if (!h) return null;
      const parts: string[] = [];
      for (let i = 0; i < h.count; i++) {
        const part = await store.getItem(`${key}.${h.set}.${i}`);
        if (part === null) return null;
        parts.push(part);
      }
      return parts.join('');
    },
    async setItem(key, value) {
      const old = await head(key);
      const set = old?.set === 'a' ? 'b' : 'a';
      const count = Math.max(1, Math.ceil(value.length / CHUNK));
      for (let i = 0; i < count; i++) {
        await store.setItem(`${key}.${set}.${i}`, value.slice(i * CHUNK, (i + 1) * CHUNK));
      }
      await store.setItem(key, `${set}:${count}`);
      if (old) await clear(key, old.set, old.count);
    },
    async removeItem(key) {
      const old = await head(key);
      await store.removeItem(key);
      if (old) await clear(key, old.set, old.count);
    },
  };
}
