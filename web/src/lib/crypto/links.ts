/**
 * Share links. The URL is  https://host/s#<linkId>.<secret>
 * Browsers never send the part after "#", so the server sees neither value until
 * the page asks for the link by id, and never sees the secret at all.
 *
 * A link carries the content key of one specific version, not the file's node
 * key, so it cannot be used to read later (or earlier) versions.
 */
import {
  aad, b64, concat, fromUtf8, IntegrityError, openString, own, randomBytes, sealString, sodium, subkey, unb64, utf8,
  type Bytes,
} from "./primitives";
import { stretch, type DerivedKeys, type KdfParams } from "./keys";
import type { ContentMeta } from "./content";

export interface LinkPayload {
  name: string;
  contentKey: string;
  meta: ContentMeta;
  /** The full manifest text: authenticated here, so no signature lookup is needed. */
  manifest: string;
  sharedBy: string;
}

export function newLinkSecret(): Bytes {
  return randomBytes(32);
}

/** With a password, both the URL and the password are needed to derive either key. */
export function linkKeys(
  secret: Uint8Array,
  linkId: string,
  password?: { text: string; salt: string; kdf: KdfParams },
): DerivedKeys {
  if (secret.length !== 32) throw new IntegrityError("This link is incomplete.");
  const stretched = password ? stretch(password.text, unb64(password.salt), password.kdf) : new Uint8Array(0);
  const root = own(sodium.crypto_generichash(32, concat(aad("link", linkId, password ? 1 : 0), stretched), secret));
  return { authSecret: b64(subkey(root, 1, "vs-link-")), kek: subkey(root, 2, "vs-link-") };
}

export function sealLink(kek: Uint8Array, linkId: string, p: LinkPayload): string {
  return sealString(kek, utf8(JSON.stringify(p)), aad("link-payload", linkId));
}

export function openLink(kek: Uint8Array, linkId: string, boxed: string): LinkPayload {
  return JSON.parse(fromUtf8(openString(kek, boxed, aad("link-payload", linkId), "link"))) as LinkPayload;
}

export function linkUrl(origin: string, linkId: string, secret: Uint8Array): string {
  return `${origin}/s#${linkId}.${b64(secret)}`;
}

export function parseLinkFragment(fragment: string): { linkId: string; secret: Bytes } {
  const m = /^#?([0-9a-f-]{36})\.([A-Za-z0-9_-]{43})$/.exec(fragment);
  if (!m) throw new IntegrityError("This link is incomplete. Ask the sender to copy the whole address again.");
  return { linkId: m[1], secret: unb64(m[2]) };
}
