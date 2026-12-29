/**
 * Account key hierarchy.
 *
 *   password --Argon2id--> master --kdf--> authSecret (sent to the server, hashed again there)
 *                                  \-kdf--> passwordKEK ---wraps---> account key (random)
 *   recovery key (random, shown once) --kdf--> recoveryAuth / recoveryKEK ---wraps---> account key
 *   account key ---wraps---> identity secrets (Ed25519 + X25519), root folder key, private state
 */
import {
  aad, b64, concat, IntegrityError, own, openString, randomBytes, sealString, sodium,
  subkey, unb64, utf8, type Bytes,
} from "./primitives";

export interface KdfParams {
  alg: "argon2id13";
  ops: number;
  memKiB: number;
}

export const DEFAULT_KDF: KdfParams = { alg: "argon2id13", ops: 3, memKiB: 64 * 1024 };

/**
 * The server stores the KDF parameters, so a malicious server could try to hand
 * back trivially weak ones and brute-force the resulting auth secret. The client
 * refuses anything below this floor (and absurdly high values that would hang the tab).
 */
export const KDF_FLOOR = { ops: 2, memKiB: 19 * 1024 };
export const KDF_CEILING = { ops: 10, memKiB: 1024 * 1024 };

export interface DerivedKeys {
  authSecret: string;
  kek: Bytes;
}

export function assertKdf(p: KdfParams): void {
  if (
    p.alg !== "argon2id13" ||
    !(p.ops >= KDF_FLOOR.ops && p.ops <= KDF_CEILING.ops) ||
    !(p.memKiB >= KDF_FLOOR.memKiB && p.memKiB <= KDF_CEILING.memKiB)
  ) {
    throw new IntegrityError("The server offered unsafe password-hashing parameters; refusing to continue.");
  }
}

export function stretch(password: string, salt: Uint8Array, params: KdfParams): Bytes {
  assertKdf(params);
  if (salt.length !== sodium.crypto_pwhash_SALTBYTES) throw new IntegrityError("bad password salt");
  return own(
    sodium.crypto_pwhash(
      32,
      utf8(password.normalize("NFKC")),
      salt,
      params.ops,
      params.memKiB * 1024,
      sodium.crypto_pwhash_ALG_ARGON2ID13,
    ),
  );
}

export function newSalt(): string {
  return b64(randomBytes(sodium.crypto_pwhash_SALTBYTES));
}

export function passwordKeys(password: string, salt: string, params: KdfParams): DerivedKeys {
  const master = stretch(password, unb64(salt), params);
  const out = { authSecret: b64(subkey(master, 1, "vs-login")), kek: subkey(master, 2, "vs-login") };
  sodium.memzero(master);
  return out;
}

// ---------------------------------------------------------------- recovery key

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"; // Crockford base32: no I, L, O, U
const RECOVERY_BYTES = 20; // 160 bits
const CHECK_CHARS = 4;

function base32(bytes: Uint8Array): string {
  let bits = 0, value = 0, out = "";
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
    value &= (1 << bits) - 1;
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

function unbase32(s: string): Bytes {
  const out: number[] = [];
  let bits = 0, value = 0;
  for (const c of s) {
    const v = ALPHABET.indexOf(c);
    if (v < 0) throw new Error(`"${c}" is not used in recovery keys.`);
    value = (value << 5) | v;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
    value &= (1 << bits) - 1;
  }
  return new Uint8Array(out);
}

function recoveryCheck(secret: Uint8Array): string {
  return base32(sodium.crypto_generichash(16, concat(utf8("vaultspace/recovery-check/v1"), secret), null)).slice(0, CHECK_CHARS);
}

export function newRecoverySecret(): Bytes {
  return randomBytes(RECOVERY_BYTES);
}

export function formatRecoveryKey(secret: Uint8Array): string {
  return (base32(secret) + recoveryCheck(secret)).match(/.{4}/g)!.join("-");
}

export function parseRecoveryKey(text: string): Bytes {
  const s = text.toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  const want = Math.ceil((RECOVERY_BYTES * 8) / 5) + CHECK_CHARS;
  if (s.length !== want) throw new Error(`A recovery key has ${want} characters; this one has ${s.length}.`);
  const secret = unbase32(s.slice(0, -CHECK_CHARS));
  if (recoveryCheck(secret) !== s.slice(-CHECK_CHARS)) {
    throw new Error("That recovery key has a typo: its check characters do not match.");
  }
  return secret;
}

export function recoveryKeys(secret: Uint8Array): DerivedKeys {
  const master = own(sodium.crypto_generichash(32, concat(utf8("vaultspace/recovery/v1"), secret), null));
  return { authSecret: b64(subkey(master, 1, "vs-recov")), kek: subkey(master, 2, "vs-recov") };
}

// ---------------------------------------------------------------- account key and identity

export function wrapAccountKey(kek: Uint8Array, accountKey: Uint8Array, via: "password" | "recovery", userId: string): string {
  return sealString(kek, accountKey, aad("account-key", via, userId));
}

export function unwrapAccountKey(kek: Uint8Array, boxed: string, via: "password" | "recovery", userId: string): Bytes {
  return openString(kek, boxed, aad("account-key", via, userId), "account key");
}

export interface Identity {
  signSecret: Bytes;
  signPublic: Bytes;
  boxSecret: Bytes;
  boxPublic: Bytes;
}

export interface PublicIdentity {
  id: string;
  email: string;
  signPublic: string;
  boxPublic: string;
}

function identityFromSeeds(signSeed: Uint8Array, boxSecret: Uint8Array): Identity {
  const sign = sodium.crypto_sign_seed_keypair(signSeed);
  return {
    signSecret: own(sign.privateKey),
    signPublic: own(sign.publicKey),
    boxSecret: own(boxSecret),
    boxPublic: own(sodium.crypto_scalarmult_base(boxSecret)),
  };
}

export function createIdentity(accountKey: Uint8Array, userId: string): { identity: Identity; wrapped: string } {
  const signSeed = randomBytes(32);
  const boxSecret = randomBytes(32);
  const wrapped = sealString(accountKey, concat(signSeed, boxSecret), aad("identity", userId));
  return { identity: identityFromSeeds(signSeed, boxSecret), wrapped };
}

/** Public keys are recomputed from the secrets, never taken from the server. */
export function openIdentity(accountKey: Uint8Array, wrapped: string, userId: string): Identity {
  const raw = openString(accountKey, wrapped, aad("identity", userId), "identity keys");
  if (raw.length !== 64) throw new IntegrityError("identity keys: unexpected length");
  return identityFromSeeds(raw.subarray(0, 32), raw.subarray(32));
}

/**
 * 60 decimal digits (about 199 bits) over both public keys, the user id and the
 * email address, so two people can compare it by phone.
 */
export function fingerprint(p: PublicIdentity): string {
  const digest = sodium.crypto_generichash(
    60,
    aad("fingerprint", p.id, p.email.trim().toLowerCase(), p.signPublic, p.boxPublic),
    null,
  );
  const groups: string[] = [];
  for (let i = 0; i < 12; i++) {
    let n = 0;
    for (let j = 0; j < 5; j++) n = n * 256 + digest[i * 5 + j];
    groups.push(String(n % 100000).padStart(5, "0"));
  }
  return groups.join(" ");
}

// ---------------------------------------------------------------- node keys

const NAME_PAD = 32;

/** Node keys are bound to their parent, so the server cannot silently re-hang a node elsewhere. */
export function wrapNodeKey(parentKey: Uint8Array, nodeKey: Uint8Array, nodeId: string, parentId: string): string {
  return sealString(parentKey, nodeKey, aad("node-key", nodeId, parentId));
}

export function unwrapNodeKey(parentKey: Uint8Array, boxed: string, nodeId: string, parentId: string): Bytes {
  return openString(parentKey, boxed, aad("node-key", nodeId, parentId), "folder or file key");
}

/** Names are padded to 32-byte steps so their exact length does not leak. */
export function encryptName(nodeKey: Uint8Array, name: string, nodeId: string, kind: string): string {
  return sealString(nodeKey, sodium.pad(utf8(name), NAME_PAD), aad("name", nodeId, kind));
}

export function decryptName(nodeKey: Uint8Array, boxed: string, nodeId: string, kind: string): string {
  const padded = openString(nodeKey, boxed, aad("name", nodeId, kind), "name");
  return new TextDecoder("utf-8", { fatal: true }).decode(sodium.unpad(padded, NAME_PAD));
}

// ---------------------------------------------------------------- grants (user-to-user sharing)

export type Role = "viewer" | "editor";

export interface GrantBody {
  nodeId: string;
  keyGen: number;
  ownerId: string;
  granteeId: string;
  role: Role;
  sealedKey: string;
}

function grantMessage(g: GrantBody): Bytes {
  return aad("grant", g.nodeId, g.keyGen, g.ownerId, g.granteeId, g.role, g.sealedKey);
}

/**
 * The node key goes into an anonymous sealed box for the recipient. The owner's
 * signature is what stops the server (which knows every public key) from
 * fabricating a grant around a key it chose itself.
 */
export function createGrant(owner: Identity, recipientBoxPublic: string, nodeKey: Uint8Array, g: Omit<GrantBody, "sealedKey">) {
  const body: GrantBody = { ...g, sealedKey: b64(sodium.crypto_box_seal(nodeKey, unb64(recipientBoxPublic))) };
  return { sealedKey: body.sealedKey, signature: b64(sodium.crypto_sign_detached(grantMessage(body), owner.signSecret)) };
}

export function openGrant(me: Identity, ownerSignPublic: string, g: GrantBody, signature: string): Bytes {
  if (!verifySignature(grantMessage(g), signature, ownerSignPublic)) {
    throw new IntegrityError("This share is not signed by the person it claims to come from.");
  }
  try {
    return own(sodium.crypto_box_seal_open(unb64(g.sealedKey), me.boxPublic, me.boxSecret));
  } catch {
    throw new IntegrityError("The shared key could not be opened with your identity.");
  }
}

export function verifySignature(message: Uint8Array, signature: string, signPublic: string): boolean {
  try {
    return sodium.crypto_sign_verify_detached(unb64(signature), message, unb64(signPublic));
  } catch {
    return false;
  }
}
