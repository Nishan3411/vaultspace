/**
 * What this device remembers between visits. None of it is secret; all of it is
 * evidence against a server that lies about the past:
 *   - the last audit head seen,
 *   - the highest version of each file seen and the hash of its manifest,
 *   - the newest version of the encrypted contact list seen.
 */
export interface DeviceMemory {
  get(key: string): string | null;
  set(key: string, value: string): void;
}

export class BrowserMemory implements DeviceMemory {
  get(key: string): string | null {
    return localStorage.getItem(`vaultspace:${key}`);
  }
  set(key: string, value: string): void {
    try {
      localStorage.setItem(`vaultspace:${key}`, value);
    } catch {
      /* storage full or blocked: rollback detection is weaker, nothing else changes */
    }
  }
}

export class MapMemory implements DeviceMemory {
  private readonly m = new Map<string, string>();
  get(key: string): string | null {
    return this.m.get(key) ?? null;
  }
  set(key: string, value: string): void {
    this.m.set(key, value);
  }
}

/** Holds ciphertext chunks of an interrupted download so it can continue later. */
export interface ChunkCache {
  get(content: string, index: number): Promise<Uint8Array<ArrayBuffer> | null>;
  put(content: string, index: number, chunk: Uint8Array<ArrayBuffer>): Promise<void>;
  drop(content: string): Promise<void>;
}

export class NoCache implements ChunkCache {
  async get() {
    return null;
  }
  async put() {}
  async drop() {}
}

/** IndexedDB-backed cache. Only ciphertext is written, exactly as the server sent it. */
export class IdbChunkCache implements ChunkCache {
  private db: Promise<IDBDatabase> | null = null;

  private open(): Promise<IDBDatabase> {
    this.db ??= new Promise((resolve, reject) => {
      const req = indexedDB.open("vaultspace-downloads", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("chunks");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return this.db;
  }

  private async run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | null> {
    try {
      const store = (await this.open()).transaction("chunks", mode).objectStore("chunks");
      return await new Promise<T>((resolve, reject) => {
        const req = fn(store);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    } catch {
      return null; // the cache is an optimisation; private windows may refuse it
    }
  }

  async get(content: string, index: number) {
    return ((await this.run("readonly", (s) => s.get([content, index]))) as Uint8Array<ArrayBuffer> | undefined | null) ?? null;
  }
  async put(content: string, index: number, chunk: Uint8Array<ArrayBuffer>) {
    await this.run("readwrite", (s) => s.put(chunk, [content, index]));
  }
  async drop(content: string) {
    await this.run("readwrite", (s) => s.delete(IDBKeyRange.bound([content, 0], [content, Infinity])));
  }
}
