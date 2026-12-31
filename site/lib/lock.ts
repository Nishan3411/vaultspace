/** The bench on the front page. Every step is a call into the client library of the app; only the upload is missing. */
import { CHUNK_SIZE, ChunkCipher, chunkCount, newContentKey, wrapContentKey } from "@/lib/crypto/content";
import { DEFAULT_KDF, encryptName, newSalt, passwordKeys, unwrapAccountKey, wrapAccountKey, wrapNodeKey } from "@/lib/crypto/keys";
import { newId, own, randomBytes, ready, type Bytes } from "@/lib/crypto/primitives";

export const MOST = 32 * 1024 * 1024;
export interface Sealed { name: string; lockedKeys: { account: string; file: string; content: string }; chunks: Bytes[]; ms: number; bytes: number }

export async function bench() {
  await ready();
  const user = newId(), file = newId(), content = newId(), top = newId(), salt = newSalt();
  const accountKey = randomBytes(32), fileKey = randomBytes(32), contentKey = newContentKey();
  let locked = "";
  return {
    /** Stretches a password and locks the account key with it. Returns how long the stretching took. */
    setPassword(password: string): number {
      const t = performance.now(), { kek } = passwordKeys(password, salt, DEFAULT_KDF), ms = performance.now() - t;
      locked = wrapAccountKey(kek, accountKey, "password", user);
      return ms;
    },
    seal(name: string, plain: Uint8Array): Sealed {
      const count = chunkCount(plain.length), cipher = new ChunkCipher(contentKey, file, content, count), t = performance.now();
      const chunks = Array.from({ length: count }, (_, i) => cipher.encrypt(i, plain.subarray(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE)));
      return {
        name: encryptName(fileKey, name, file, "file"), chunks, ms: performance.now() - t, bytes: chunks.reduce((n, c) => n + c.length, 0),
        lockedKeys: { account: locked, file: wrapNodeKey(accountKey, fileKey, file, top), content: wrapContentKey(fileKey, contentKey, file, content) },
      };
    },
    /** Opens everything again, starting from the password. Throws the message the app would show. */
    open(password: string, chunks: Uint8Array[]): Uint8Array[] {
      const { kek } = passwordKeys(password, salt, DEFAULT_KDF);
      try { unwrapAccountKey(kek, locked, "password", user); } catch { throw new Error("This password does not open the account key."); }
      return this.check(chunks);
    },
    check(chunks: Uint8Array[]): Uint8Array[] {
      const cipher = new ChunkCipher(contentKey, file, content, chunks.length);
      return chunks.map((c, i) => cipher.decrypt(i, own(c)));
    },
  };
}
export type Bench = Awaited<ReturnType<typeof bench>>;
