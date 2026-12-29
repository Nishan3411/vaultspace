/**
 * Chunked file encryption.
 *
 * Each uploaded content gets its own random content key. A chunk is
 *     nonce(24) || XChaCha20-Poly1305(chunk)
 * with associated data (file id, content id, chunk index, final flag), so a chunk
 * only decrypts in the exact place it was made for. Reordering, duplicating,
 * truncating, extending, or swapping chunks between files or versions fails.
 *
 * The nonce is synthetic: a keyed hash of the plaintext and position. Encrypting
 * the same chunk again gives the same bytes, which lets a resumed upload prove
 * that the chunks already on the server belong to the file the user re-selected,
 * and means an RNG failure cannot cause nonce reuse on different data.
 *
 * On top sits a signed manifest that fixes the chunk count, the digest of every
 * ciphertext chunk, the version number and the hash of the previous manifest.
 */
import {
  aad, b64, concat, decrypt, encryptWithNonce, fromUtf8, hex, IntegrityError, NONCE_BYTES, openString, randomBytes,
  sealString, sha256, sodium, subkey, TAG_BYTES, u32, utf8, type Bytes,
} from "./primitives";
import { verifySignature, type Identity } from "./keys";

export const CHUNK_SIZE = 1024 * 1024;
export const CHUNK_OVERHEAD = NONCE_BYTES + TAG_BYTES;

export function chunkCount(size: number, chunkSize = CHUNK_SIZE): number {
  return Math.max(1, Math.ceil(size / chunkSize));
}

export function cipherBytes(size: number, chunkSize = CHUNK_SIZE): number {
  return size + chunkCount(size, chunkSize) * CHUNK_OVERHEAD;
}

export function newContentKey(): Bytes {
  return randomBytes(32);
}

export class ChunkCipher {
  private readonly dataKey: Bytes;
  private readonly nonceKey: Bytes;

  constructor(
    contentKey: Uint8Array,
    private readonly fileId: string,
    private readonly contentId: string,
    private readonly count: number,
  ) {
    this.dataKey = subkey(contentKey, 1, "vs-chunk");
    this.nonceKey = subkey(contentKey, 2, "vs-chunk");
  }

  private ad(index: number): Bytes {
    return aad("chunk", this.fileId, this.contentId, index, index === this.count - 1 ? 1 : 0);
  }

  encrypt(index: number, plain: Uint8Array): Bytes {
    if (index < 0 || index >= this.count) throw new RangeError("chunk index out of range");
    const ad = this.ad(index);
    const nonce = sodium.crypto_generichash(NONCE_BYTES, concat(u32(ad.length), ad, plain), this.nonceKey);
    return encryptWithNonce(this.dataKey, nonce, plain, ad);
  }

  decrypt(index: number, box: Uint8Array): Bytes {
    return decrypt(this.dataKey, box, this.ad(index), `chunk ${index + 1} of ${this.count}`);
  }
}

// ---------------------------------------------------------------- private metadata

export interface ContentMeta {
  size: number;
  mime: string;
  mtime: number;
  /** BLAKE2b-256 of the plaintext. Kept encrypted: a visible hash would let the server confirm guesses. */
  hash: string;
}

export function encryptMeta(contentKey: Uint8Array, meta: ContentMeta, fileId: string, contentId: string): string {
  return sealString(subkey(contentKey, 3, "vs-chunk"), utf8(JSON.stringify(meta)), aad("content-meta", fileId, contentId));
}

export function decryptMeta(contentKey: Uint8Array, boxed: string, fileId: string, contentId: string): ContentMeta {
  return JSON.parse(
    fromUtf8(openString(subkey(contentKey, 3, "vs-chunk"), boxed, aad("content-meta", fileId, contentId), "file details")),
  ) as ContentMeta;
}

export function wrapContentKey(nodeKey: Uint8Array, contentKey: Uint8Array, fileId: string, contentId: string): string {
  return sealString(nodeKey, contentKey, aad("content-key", fileId, contentId));
}

export function unwrapContentKey(nodeKey: Uint8Array, boxed: string, fileId: string, contentId: string): Bytes {
  return openString(nodeKey, boxed, aad("content-key", fileId, contentId), "content key");
}

export class PlainHasher {
  private state = sodium.crypto_generichash_init(null, 32);
  update(b: Uint8Array): void {
    sodium.crypto_generichash_update(this.state, b);
  }
  digest(): string {
    return hex(sodium.crypto_generichash_final(this.state, 32));
  }
}

// ---------------------------------------------------------------- manifest

export interface Manifest {
  t: "vaultspace/manifest/v1";
  file: string;
  number: number;
  content: string;
  chunkSize: number;
  chunkCount: number;
  cipherBytes: number;
  /** SHA-256 over the concatenated SHA-256 of every ciphertext chunk. */
  digest: string;
  /** SHA-256 of the encrypted metadata string. */
  metaHash: string;
  /** SHA-256 of the previous version's manifest text, or "" for version 1. */
  prev: string;
  author: string;
  at: string;
}

/** Collects ciphertext chunk hashes in index order and produces the manifest digest. */
export class CipherDigest {
  private readonly hashes: Bytes[];
  constructor(private readonly count: number) {
    this.hashes = new Array<Bytes>(count);
  }
  async add(index: number, chunk: Bytes): Promise<string> {
    const h = await sha256(chunk);
    this.hashes[index] = h;
    return hex(h);
  }
  async digest(): Promise<string> {
    for (let i = 0; i < this.count; i++) if (!this.hashes[i]) throw new IntegrityError(`chunk ${i + 1} is missing`);
    return hex(await sha256(concat(...this.hashes)));
  }
}

export async function textHash(text: string): Promise<string> {
  return hex(await sha256(utf8(text)));
}

const manifestMessage = (text: string): Bytes => aad("manifest-signature", text);

/** The exact JSON text is signed, stored and verified, so there is no canonicalisation step to get wrong. */
export function signManifest(m: Manifest, author: Identity): { manifest: string; signature: string } {
  const text = JSON.stringify(m);
  return { manifest: text, signature: b64(sodium.crypto_sign_detached(manifestMessage(text), author.signSecret)) };
}

export function parseManifest(text: string): Manifest {
  let m: Manifest;
  try {
    m = JSON.parse(text) as Manifest;
  } catch {
    throw new IntegrityError("version manifest is not readable");
  }
  if (m?.t !== "vaultspace/manifest/v1" || !Number.isInteger(m.number) || m.number < 1 || !Number.isInteger(m.chunkCount) || m.chunkCount < 1) {
    throw new IntegrityError("version manifest has an unknown format");
  }
  return m;
}

export function verifyManifest(text: string, signature: string, authorSignPublic: string, expect: { file: string; author: string }): Manifest {
  if (!verifySignature(manifestMessage(text), signature, authorSignPublic)) {
    throw new IntegrityError("The version manifest signature is not valid.");
  }
  const m = parseManifest(text);
  if (m.file !== expect.file) throw new IntegrityError("This manifest belongs to a different file.");
  if (m.author !== expect.author) throw new IntegrityError("This manifest names a different author.");
  return m;
}

export interface SignedVersion {
  manifest: string;
  signature: string;
  author: { id: string; signPublic: string };
}

/**
 * Checks a full history, oldest first: signatures, numbering, and that each
 * manifest commits to the one before it.
 */
export async function verifyHistory(fileId: string, versions: SignedVersion[]): Promise<Manifest[]> {
  const out: Manifest[] = [];
  let prev = "";
  for (let i = 0; i < versions.length; i++) {
    const v = versions[i];
    const m = verifyManifest(v.manifest, v.signature, v.author.signPublic, { file: fileId, author: v.author.id });
    if (m.number !== i + 1) throw new IntegrityError(`Version history is out of order at version ${i + 1}.`);
    if (m.prev !== prev) throw new IntegrityError(`Version ${m.number} does not follow from the version before it.`);
    prev = await textHash(v.manifest);
    out.push(m);
  }
  return out;
}

/** Decrypts a sequence of chunks and refuses to finish unless everything matches the manifest. */
export class ContentVerifier {
  private readonly cipher: ChunkCipher;
  private readonly digest: CipherDigest;
  private readonly plain = new PlainHasher();
  private next = 0;
  private bytes = 0;

  constructor(
    private readonly m: Manifest,
    contentKey: Uint8Array,
    private readonly meta: ContentMeta,
  ) {
    this.cipher = new ChunkCipher(contentKey, m.file, m.content, m.chunkCount);
    this.digest = new CipherDigest(m.chunkCount);
  }

  async push(chunk: Bytes): Promise<Bytes> {
    if (this.next >= this.m.chunkCount) throw new IntegrityError("The server sent more chunks than the manifest allows.");
    const plain = this.cipher.decrypt(this.next, chunk);
    await this.digest.add(this.next, chunk);
    this.plain.update(plain);
    this.bytes += plain.length;
    this.next++;
    return plain;
  }

  async finish(): Promise<void> {
    if (this.next !== this.m.chunkCount) {
      throw new IntegrityError(`The file is truncated: ${this.next} of ${this.m.chunkCount} chunks arrived.`);
    }
    if ((await this.digest.digest()) !== this.m.digest) throw new IntegrityError("The chunks do not match the signed manifest.");
    if (this.bytes !== this.meta.size || this.plain.digest() !== this.meta.hash) {
      throw new IntegrityError("The decrypted file does not match its recorded hash.");
    }
  }
}
