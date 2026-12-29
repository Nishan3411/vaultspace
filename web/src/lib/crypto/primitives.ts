/**
 * Thin, typed layer over a pinned libsodium build. Every other module goes
 * through these helpers, so there is exactly one AEAD, one KDF and one way to
 * build associated data in the whole client.
 */
import sodium from "libsodium-wrappers-sumo";

export const KEY_BYTES = 32;
export const NONCE_BYTES = 24;
export const TAG_BYTES = 16;

export type Bytes = Uint8Array<ArrayBuffer>;

export class IntegrityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IntegrityError";
  }
}

export async function ready(): Promise<void> {
  await sodium.ready;
}

export { sodium };

/** Copies into a plain ArrayBuffer-backed view, which fetch/Blob/WebCrypto accept. */
export function own(b: Uint8Array): Bytes {
  const out = new Uint8Array(b.length);
  out.set(b);
  return out;
}

export function randomBytes(n: number): Bytes {
  return own(sodium.randombytes_buf(n));
}

export function utf8(s: string): Bytes {
  return own(new TextEncoder().encode(s));
}

export function fromUtf8(b: Uint8Array): string {
  return new TextDecoder("utf-8", { fatal: true }).decode(b);
}

export function b64(b: Uint8Array): string {
  return sodium.to_base64(b, sodium.base64_variants.URLSAFE_NO_PADDING);
}

export function unb64(s: string): Bytes {
  try {
    return own(sodium.from_base64(s, sodium.base64_variants.URLSAFE_NO_PADDING));
  } catch {
    throw new IntegrityError("malformed base64 value");
  }
}

export function hex(b: Uint8Array): string {
  return sodium.to_hex(b);
}

export function concat(...parts: Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

export function u32(n: number): Bytes {
  if (!Number.isInteger(n) || n < 0 || n > 0xffffffff) throw new RangeError("u32 out of range");
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, n, false);
  return out;
}

/**
 * Unambiguous associated data: every field is length-prefixed, so
 * ("ab","c") and ("a","bc") can never authenticate as each other.
 */
export function aad(context: string, ...fields: (string | number)[]): Bytes {
  const parts: Uint8Array[] = [];
  for (const f of [`vaultspace/${context}/v1`, ...fields]) {
    const body = typeof f === "number" ? u32(f) : utf8(f);
    parts.push(u32(body.length), body);
  }
  return concat(...parts);
}

export function encryptWithNonce(key: Uint8Array, nonce: Uint8Array, plain: Uint8Array, ad: Uint8Array): Bytes {
  const ct = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(plain, ad, null, nonce, key);
  return concat(nonce, ct);
}

export function encrypt(key: Uint8Array, plain: Uint8Array, ad: Uint8Array): Bytes {
  return encryptWithNonce(key, randomBytes(NONCE_BYTES), plain, ad);
}

export function decrypt(key: Uint8Array, box: Uint8Array, ad: Uint8Array, what: string): Bytes {
  if (box.length < NONCE_BYTES + TAG_BYTES) throw new IntegrityError(`${what}: ciphertext is too short`);
  try {
    return own(
      sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(
        null,
        box.subarray(NONCE_BYTES),
        ad,
        box.subarray(0, NONCE_BYTES),
        key,
      ),
    );
  } catch {
    throw new IntegrityError(`${what}: authentication failed, the data was altered or the key is wrong`);
  }
}

/** String-in/string-out variants for values that travel inside JSON. */
export function sealString(key: Uint8Array, plain: Uint8Array, ad: Uint8Array): string {
  return b64(encrypt(key, plain, ad));
}

export function openString(key: Uint8Array, boxed: string, ad: Uint8Array, what: string): Bytes {
  return decrypt(key, unb64(boxed), ad, what);
}

/** Derives independent subkeys from one key (BLAKE2b based crypto_kdf). */
export function subkey(key: Uint8Array, id: number, context: string): Bytes {
  if (context.length !== 8) throw new Error("kdf context must be 8 characters");
  return own(sodium.crypto_kdf_derive_from_key(KEY_BYTES, id, context, key));
}

export async function sha256(data: Bytes): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", data));
}

export async function sha256hex(data: Bytes): Promise<string> {
  return hex(await sha256(data));
}

export function newId(): string {
  return crypto.randomUUID();
}

export function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && sodium.memcmp(a, b);
}
