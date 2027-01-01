/**
 * The unlocked account. This class ties the crypto core to the API and is the
 * only place that holds keys. It has no UI and no browser globals, so the same
 * code runs in the integration tests against a real server.
 */
import { Api, ApiError, NetworkError, type GrantInfo, type IndexNode, type LinkInfo, type NodeInfo, type PasswordPack, type RecoveryPack, type RotatedNode, type SessionInfo, type UploadInfo, type VersionInfo } from "./api";
import { verifyAudit, type AuditAnchor, type AuditRow } from "./crypto/audit";
import {
  CHUNK_SIZE, ChunkCipher, CipherDigest, chunkCount, cipherBytes, ContentVerifier, decryptMeta, encryptMeta, newContentKey, PlainHasher,
  signManifest, textHash, unwrapContentKey, verifyHistory, wrapContentKey, type ContentMeta, type Manifest,
} from "./crypto/content";
import {
  createGrant, createIdentity, decryptName, DEFAULT_KDF, encryptName, fingerprint, formatRecoveryKey, newRecoverySecret, newSalt, openGrant,
  openIdentity, parseRecoveryKey, passwordKeys, recoveryKeys, unwrapAccountKey, unwrapNodeKey, wrapAccountKey, wrapNodeKey,
  type Identity, type KdfParams, type PublicIdentity, type Role,
} from "./crypto/keys";
import { linkKeys, linkUrl, newLinkSecret, openLink, parseLinkFragment, sealLink, type LinkPayload } from "./crypto/links";
import { aad, b64, fromUtf8, IntegrityError, newId, openString, randomBytes, ready, sealString, sodium, unb64, utf8, type Bytes } from "./crypto/primitives";
import { NoCache, type ChunkCache, type DeviceMemory } from "./memory";

// ---------------------------------------------------------------- shapes the UI works with

export interface Item {
  id: string;
  parentId: string;
  kind: "folder" | "file";
  name: string;
  /** Set when the name or details could not be decrypted; the item is shown but cannot be opened. */
  problem?: string;
  role: Role | "owner";
  size: number;
  mime: string;
  version: number;
  updatedAt: string;
  trashedAt: string | null;
  grantCount: number;
  linkCount: number;
  rotationDue: boolean;
  sharedBy?: string;
  /** What the server holds in place of the name and the content. */
  sealed: { name: string; bytes: number; chunks: number };
}

/** An item of your own drive as the overview pages see it: with its place, its readers and what it costs. */
export interface IndexedItem extends Item {
  createdAt: string;
  /** Folders above it, from the top folder down, without the item itself. */
  path: { id: string; name: string }[];
  /** In the trash itself, or inside a folder that is. */
  trashed: boolean;
  versions: number;
  /** Ciphertext of all versions, as counted against the storage limit. */
  storedBytes: number;
  grants: { user: PublicIdentity; role: Role; createdAt: string; known: Known }[];
  /** Everybody who can open it, with the strongest right they have. `via` is the shared folder it comes from, if it is not shared itself. */
  readers: { user: PublicIdentity; role: Role; via: { id: string; name: string } | null }[];
}

/** How far the public key the server shows for a person can be trusted. */
export type Known = "compared" | "seen" | "new" | "changed";

export interface SavedView { name: string; query: string }

export interface VersionView {
  number: number;
  createdAt: string;
  author: string;
  contentId: string;
  size: number;
  mtime: number;
  restoredFrom: number | null;
}

export interface Contact {
  id: string;
  email: string;
  signPublic: string;
  boxPublic: string;
  verified: boolean;
  firstSeen: string;
}

export interface GrantView {
  user: PublicIdentity;
  role: Role;
  fingerprint: string;
  verified: boolean;
  createdAt: string;
}

export interface PendingUpload {
  id: string;
  nodeId: string;
  parentId: string;
  name: string;
  size: number;
  done: number;
  total: number;
  createdAt: string;
}

export interface LinkView extends LinkInfo {
  name: string;
  url: string;
  state: "active" | "expired" | "revoked" | "used up";
}

export interface FileSource {
  name: string;
  size: number;
  type: string;
  lastModified: number;
  slice(start: number, end: number): Blob;
}

/**
 * done counts chunks that are finished: on the server for an upload, checked and
 * decrypted for a download. For uploads, `sealed` counts chunks that are already
 * encrypted, and "signing" means that only the signed manifest is left.
 */
export type Progress = (done: number, total: number, more?: { sealed?: number; signing?: boolean }) => void;

export interface IntegrityReport {
  versions: number;
  chunks: number;
  bytes: number;
  authors: { email: string; verified: boolean }[];
}

interface ResumeState { contentKey: string; name: string; size: number }
/** Encrypted with the account key. Older clients keep fields they do not know. */
interface PrivateState { contacts: Record<string, Contact>; pins?: string[]; views?: SavedView[] }

export class ContactChangedError extends IntegrityError {
  constructor(readonly email: string) {
    super(`The security fingerprint of ${email} is not the one you know. This can mean a new account, or a server that is trying to read what you share.`);
    this.name = "ContactChangedError";
  }
}

// ---------------------------------------------------------------- registration, sign-in, recovery

function passwordPack(password: string, accountKey: Uint8Array, userId: string, kdf: KdfParams): PasswordPack {
  const salt = newSalt();
  const k = passwordKeys(password, salt, kdf);
  return { salt, kdf, authSecret: k.authSecret, wrappedKey: wrapAccountKey(k.kek, accountKey, "password", userId) };
}

function recoveryPack(accountKey: Uint8Array, userId: string): { pack: RecoveryPack; recoveryKey: string } {
  const secret = newRecoverySecret();
  const k = recoveryKeys(secret);
  return {
    pack: { authSecret: k.authSecret, wrappedKey: wrapAccountKey(k.kek, accountKey, "recovery", userId) },
    recoveryKey: formatRecoveryKey(secret),
  };
}

export interface VaultOptions {
  memory: DeviceMemory;
  cache?: ChunkCache;
  kdf?: KdfParams;
}

export async function registerAccount(api: Api, email: string, password: string, o: VaultOptions): Promise<{ vault: Vault; recoveryKey: string }> {
  await ready();
  email = email.trim().toLowerCase();
  const userId = newId();
  const accountKey = randomBytes(32);
  const { identity, wrapped } = createIdentity(accountKey, userId);
  const rec = recoveryPack(accountKey, userId);
  const rootId = newId();
  const rootKey = randomBytes(32);
  await api.register({
    userId, email,
    password: passwordPack(password, accountKey, userId, o.kdf ?? DEFAULT_KDF),
    recovery: rec.pack,
    identity: wrapped, signPublic: b64(identity.signPublic), boxPublic: b64(identity.boxPublic),
    root: { id: rootId, encName: encryptName(rootKey, "My files", rootId, "folder"), wrappedKey: wrapNodeKey(accountKey, rootKey, rootId, userId) },
  });
  return { vault: Vault.open(api, await api.session(), accountKey, o), recoveryKey: rec.recoveryKey };
}

/** First login step. The password never leaves this function; only the derived auth secret does. */
export async function signIn(api: Api, email: string, password: string) {
  await ready();
  const p = await api.authParams(email);
  return api.login(email, passwordKeys(password, p.salt, p.kdf).authSecret);
}

/** Opens the account key locally. Used after sign-in and on the lock screen. */
export async function unlock(api: Api, password: string, o: VaultOptions): Promise<Vault> {
  await ready();
  const s = await api.session();
  const k = passwordKeys(password, s.salt, s.kdf);
  let accountKey: Bytes;
  try {
    accountKey = unwrapAccountKey(k.kek, s.wrappedKey, "password", s.userId);
  } catch {
    throw new Error("That password does not unlock this account.");
  }
  return Vault.open(api, s, accountKey, o);
}

export async function recoverAccount(api: Api, email: string, recoveryKey: string, newPassword: string, kdf = DEFAULT_KDF): Promise<{ recoveryKey: string }> {
  await ready();
  const k = recoveryKeys(parseRecoveryKey(recoveryKey));
  const start = await api.recoverStart(email, k.authSecret);
  const accountKey = unwrapAccountKey(k.kek, start.wrappedKey, "recovery", start.userId);
  const rec = recoveryPack(accountKey, start.userId);
  await api.recoverFinish(start.recoveryToken, passwordPack(newPassword, accountKey, start.userId, kdf), rec.pack);
  return { recoveryKey: rec.recoveryKey };
}

// ---------------------------------------------------------------- transfer helpers

const PARALLEL = 3;

const pause = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => { clearTimeout(t); reject(signal.reason as Error); }, { once: true });
  });

/** Retries dropped connections and 5xx answers with growing pauses. Refusals are final. */
export async function withRetry<T>(fn: () => Promise<T>, signal?: AbortSignal, tries = 5): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    signal?.throwIfAborted();
    try {
      return await fn();
    } catch (e) {
      const transient = e instanceof NetworkError || (e instanceof ApiError && (e.status >= 500 && e.status !== 507));
      if (!transient || attempt >= tries) throw e;
      await pause(250 * 2 ** attempt * (0.75 + Math.random() / 2), signal);
    }
  }
}

/**
 * Fetches chunks a few at a time but yields them strictly in order, so
 * verification stays sequential while the network does not.
 */
async function* orderedChunks(count: number, fetchChunk: (i: number) => Promise<Bytes>): AsyncGenerator<Bytes> {
  const ahead: Promise<Bytes>[] = [];
  let next = 0;
  try {
    for (let i = 0; i < count; i++) {
      while (next < count && ahead.length < PARALLEL) {
        const p = fetchChunk(next++);
        p.catch(() => undefined); // reported when its turn comes
        ahead.push(p);
      }
      yield await ahead.shift()!;
    }
  } finally {
    await Promise.allSettled(ahead);
  }
}

/** Decrypts everything, checks everything, and only then hands over the plaintext. */
async function readVerified(m: Manifest, contentKey: Uint8Array, meta: ContentMeta, fetchChunk: (i: number) => Promise<Bytes>, progress?: Progress): Promise<Blob> {
  const v = new ContentVerifier(m, contentKey, meta);
  const parts: Bytes[] = [];
  let done = 0;
  for await (const chunk of orderedChunks(m.chunkCount, fetchChunk)) {
    parts.push(await v.push(chunk));
    progress?.(++done, m.chunkCount);
  }
  await v.finish();
  return new Blob(parts, { type: "application/octet-stream" });
}

export function checkName(name: string): string {
  const n = name.trim().normalize("NFC");
  if (!n) throw new Error("Enter a name.");
  if (utf8(n).length > 1000) throw new Error("That name is too long.");
  // eslint-disable-next-line no-control-regex
  if (/[/\\\u0000-\u001f]/.test(n) || n === "." || n === "..") throw new Error("Names cannot contain slashes or control characters.");
  return n;
}

// ---------------------------------------------------------------- the vault

export class Vault {
  private readonly nodeKeys = new Map<string, Bytes>();
  private readonly nodes = new Map<string, NodeInfo>();
  private readonly names = new Map<string, string>();
  private state: PrivateState = { contacts: {} };
  private stateVersion = 0;

  private constructor(
    readonly api: Api,
    readonly me: PublicIdentity,
    readonly rootId: string,
    private accountKey: Bytes,
    private readonly identity: Identity,
    private readonly o: VaultOptions,
  ) {}

  static open(api: Api, s: SessionInfo, accountKey: Bytes, o: VaultOptions): Vault {
    const identity = openIdentity(accountKey, s.identity, s.userId);
    const me = { id: s.userId, email: s.email, signPublic: b64(identity.signPublic), boxPublic: b64(identity.boxPublic) };
    if (me.signPublic !== s.signPublic || me.boxPublic !== s.boxPublic) {
      throw new IntegrityError("The server is publishing public keys that are not yours. Do not share anything through it.");
    }
    const v = new Vault(api, me, s.rootId, accountKey, identity, o);
    v.loadState(s.state, s.stateVersion);
    return v;
  }

  /** Overwrites keys in memory. JavaScript may have made copies we cannot reach. */
  lock(): void {
    for (const k of this.nodeKeys.values()) sodium.memzero(k);
    this.nodeKeys.clear();
    this.names.clear();
    this.nodes.clear();
    sodium.memzero(this.accountKey);
    sodium.memzero(this.identity.signSecret);
    sodium.memzero(this.identity.boxSecret);
  }

  get fingerprint(): string {
    return fingerprint(this.me);
  }

  // -------------------------------------------------------------- private state: known contacts

  private loadState(boxed: string, version: number): void {
    const seen = Number(this.o.memory.get(`${this.me.id}:state`) ?? 0);
    if (version < seen) throw new IntegrityError("The server returned an older copy of your contact list than this device has already seen.");
    if (version > 0) {
      this.state = JSON.parse(fromUtf8(openString(this.accountKey, boxed, aad("state", this.me.id, version), "contact list"))) as PrivateState;
    }
    this.stateVersion = version;
    this.o.memory.set(`${this.me.id}:state`, String(version));
  }

  private async updateState(change: (s: PrivateState) => void): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      const next = structuredClone(this.state);
      change(next);
      try {
        const version = await this.api.putState(sealString(this.accountKey, utf8(JSON.stringify(next)), aad("state", this.me.id, this.stateVersion + 1)), this.stateVersion);
        this.state = next;
        this.stateVersion = version;
        this.o.memory.set(`${this.me.id}:state`, String(version));
        return;
      } catch (e) {
        if (!(e instanceof ApiError && e.code === "stale") || attempt >= 3) throw e;
        const s = await this.api.session();
        this.loadState(s.state, s.stateVersion);
      }
    }
  }

  contacts(): Contact[] {
    return Object.values(this.state.contacts).sort((a, b) => a.email.localeCompare(b.email));
  }

  /**
   * Trust on first use, then never silently again: the first keys seen for a
   * person are pinned in the encrypted state, and any later change is an error.
   */
  async trust(p: PublicIdentity): Promise<Contact> {
    if (p.id === this.me.id) {
      if (p.signPublic !== this.me.signPublic || p.boxPublic !== this.me.boxPublic) throw new ContactChangedError(p.email);
      return { ...p, verified: true, firstSeen: "" };
    }
    const known = this.state.contacts[p.id] ?? this.contacts().find((c) => c.email === p.email);
    if (known) {
      if (known.id !== p.id || known.email !== p.email || known.signPublic !== p.signPublic || known.boxPublic !== p.boxPublic) {
        throw new ContactChangedError(p.email);
      }
      return known;
    }
    const contact: Contact = { ...p, verified: false, firstSeen: new Date().toISOString() };
    await this.updateState((s) => void (s.contacts[p.id] = contact));
    return contact;
  }

  async markVerified(id: string, verified: boolean): Promise<void> {
    await this.updateState((s) => {
      if (s.contacts[id]) s.contacts[id].verified = verified;
    });
  }

  /** Compares a key with the pinned one without pinning anything. */
  known(p: PublicIdentity): Known {
    const c = this.state.contacts[p.id] ?? this.contacts().find((x) => x.email === p.email);
    if (!c) return "new";
    if (c.id !== p.id || c.email !== p.email || c.signPublic !== p.signPublic || c.boxPublic !== p.boxPublic) return "changed";
    return c.verified ? "compared" : "seen";
  }

  // Pinned items and saved filters say something about their owner, so they live
  // in the same encrypted state as the contacts.

  pins(): string[] {
    return this.state.pins ?? [];
  }

  async setPin(id: string, on: boolean): Promise<void> {
    await this.updateState((s) => void (s.pins = [...(s.pins ?? []).filter((x) => x !== id), ...(on ? [id] : [])].slice(-50)));
  }

  views(): SavedView[] {
    return this.state.views ?? [];
  }

  async saveView(v: SavedView): Promise<void> {
    await this.updateState((s) => void (s.views = [...(s.views ?? []).filter((x) => x.name !== v.name), v].slice(-20)));
  }

  async dropView(name: string): Promise<void> {
    await this.updateState((s) => void (s.views = (s.views ?? []).filter((x) => x.name !== name)));
  }

  /** Forgets a pinned key, after the person confirmed by other means that it really changed. */
  async forgetContact(email: string): Promise<void> {
    await this.updateState((s) => {
      for (const [id, c] of Object.entries(s.contacts)) if (c.email === email) delete s.contacts[id];
    });
  }

  // -------------------------------------------------------------- opening nodes

  private remember(n: NodeInfo, key: Bytes): Bytes {
    this.nodeKeys.set(n.id, key);
    this.nodes.set(n.id, n);
    return key;
  }

  private async openGrantFor(g: GrantInfo): Promise<Bytes> {
    const owner = await this.trust(g.owner);
    return openGrant(this.identity, owner.signPublic, { nodeId: g.nodeId, keyGen: g.keyGen, ownerId: g.owner.id, granteeId: this.me.id, role: g.role, sealedKey: g.sealedKey }, g.signature);
  }

  /** Fetches a node and derives its key by walking the wrapped keys from the top. */
  async load(id: string): Promise<{ item: Item; path: { id: string; name: string }[]; node: NodeInfo }> {
    const a = await this.api.node(id);
    const path: { id: string; name: string }[] = [];
    let parentKey: Bytes | null = null;
    let sharedBy: string | undefined;
    for (const n of a.path) {
      let key: Bytes;
      if (parentKey) key = unwrapNodeKey(parentKey, n.wrappedKey, n.id, n.parentId);
      else if (a.grant) {
        if (a.grant.nodeId !== n.id) throw new IntegrityError("The share does not match the item.");
        key = await this.openGrantFor(a.grant);
        sharedBy = a.grant.owner.email;
      } else if (n.id === this.rootId) key = unwrapNodeKey(this.accountKey, n.wrappedKey, n.id, this.me.id);
      else throw new IntegrityError("The folder path does not start at your own top folder.");
      this.remember(n, key);
      path.push({ id: n.id, name: this.nameOf(n, key) });
      parentKey = key;
    }
    if (a.path.at(-1)?.id !== id) throw new IntegrityError("The server answered with a different item.");
    this.nodes.set(id, a.node);
    return { item: { ...this.view(a.node), sharedBy }, path, node: a.node };
  }

  private async keyOf(id: string): Promise<Bytes> {
    const k = this.nodeKeys.get(id);
    if (k) return k;
    await this.load(id);
    return this.nodeKeys.get(id)!;
  }

  private nameOf(n: NodeInfo, key: Uint8Array): string {
    const name = decryptName(key, n.encName, n.id, n.kind);
    this.names.set(n.id, name);
    return name;
  }

  private view(n: NodeInfo): Item {
    const base = {
      id: n.id, parentId: n.parentId, kind: n.kind, role: n.role, version: n.current?.number ?? 0, updatedAt: n.updatedAt,
      trashedAt: n.trashedAt, grantCount: n.grantCount, linkCount: n.linkCount, rotationDue: n.rotationDue, size: 0, mime: "",
      sealed: { name: n.encName, bytes: n.current?.content.cipherBytes ?? 0, chunks: n.current?.content.chunkCount ?? 0 },
    };
    try {
      const key = this.nodeKeys.get(n.id);
      if (!key) throw new IntegrityError("no key");
      const name = this.nameOf(n, key);
      if (!n.current) return { ...base, name };
      const c = n.current.content;
      const meta = decryptMeta(unwrapContentKey(key, c.wrappedKey, n.id, c.id), c.encMeta, n.id, c.id);
      return { ...base, name, size: meta.size, mime: meta.mime };
    } catch {
      return { ...base, name: this.names.get(n.id) ?? "Unreadable item", problem: "This item could not be decrypted. It may have been altered on the server." };
    }
  }

  async list(folderId: string): Promise<Item[]> {
    const parentKey = await this.keyOf(folderId);
    const out: Item[] = [];
    for (const n of await this.api.children(folderId)) {
      if (n.parentId !== folderId) throw new IntegrityError("The server listed an item from another folder.");
      try {
        this.remember(n, unwrapNodeKey(parentKey, n.wrappedKey, n.id, folderId));
      } catch {
        this.nodeKeys.delete(n.id);
      }
      out.push(this.view(n));
    }
    return out.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name, undefined, { numeric: true }) : a.kind === "folder" ? -1 : 1));
  }

  /**
   * The whole drive, decrypted here. Searching and adding up happen on this
   * list, so the server never sees a search.
   */
  async index(): Promise<IndexedItem[]> {
    const nodes = await this.api.index();
    const at = new Map(nodes.map((n) => [n.id, n]));
    const done = new Map<string, IndexedItem | null>();
    const place = (n: IndexNode): IndexedItem | null => {
      const have = done.get(n.id);
      if (have !== undefined) return have;
      done.set(n.id, null); // a parent loop would be a lying server; it ends here
      const up = n.id === this.rootId ? undefined : at.get(n.parentId);
      const above = up && place(up);
      if (n.id !== this.rootId && !above) return null;
      try {
        const wrapper = up ? this.nodeKeys.get(up.id) : this.accountKey;
        if (!wrapper) throw new IntegrityError("no key");
        this.remember(n, unwrapNodeKey(wrapper, n.wrappedKey, n.id, up ? up.id : this.me.id));
      } catch {
        this.nodeKeys.delete(n.id);
      }
      const grants = n.grants.map((g) => ({ user: g.user, role: g.role, createdAt: g.createdAt, known: this.known(g.user) }));
      const readers = new Map<string, IndexedItem["readers"][number]>((above?.readers ?? []).map((r) => [r.user.id, { ...r, via: r.via ?? { id: above!.id, name: above!.name } }]));
      for (const g of grants) if (readers.get(g.user.id)?.role !== "editor") readers.set(g.user.id, { user: g.user, role: g.role, via: null });
      const item: IndexedItem = {
        ...this.view(n), createdAt: n.createdAt, versions: n.versions, storedBytes: n.storedBytes,
        path: above ? [...above.path, { id: above.id, name: above.name }] : [],
        trashed: n.trashedAt !== null || !!above?.trashed,
        grants, readers: [...readers.values()],
      };
      done.set(n.id, item);
      return item;
    };
    return nodes.map(place).filter((i): i is IndexedItem => i !== null && i.id !== this.rootId);
  }

  async shared(): Promise<Item[]> {
    const out: Item[] = [];
    for (const { node, grant } of await this.api.shared()) {
      try {
        this.remember(node, await this.openGrantFor(grant));
        out.push({ ...this.view(node), sharedBy: grant.owner.email });
      } catch (e) {
        this.nodeKeys.delete(node.id);
        out.push({ ...this.view(node), sharedBy: grant.owner.email, problem: (e as Error).message });
      }
    }
    return out;
  }

  async trashList(): Promise<Item[]> {
    const out: Item[] = [];
    for (const n of await this.api.listTrash()) {
      try {
        out.push((await this.load(n.id)).item);
      } catch {
        out.push(this.view(n));
      }
    }
    return out;
  }

  /** Decrypted name of a node if this session has seen it; used to label audit events. */
  knownName(id: string): string | undefined {
    return this.names.get(id);
  }

  async resolveName(id: string): Promise<string | undefined> {
    if (!this.names.has(id)) await this.load(id).catch(() => undefined);
    return this.names.get(id);
  }

  // -------------------------------------------------------------- organising

  /** Runs fn and, if the keys were rotated under us, refreshes them once and runs it again. */
  private async fresh<T>(id: string, fn: (key: Bytes, node: NodeInfo) => Promise<T>): Promise<T> {
    if (!this.nodes.has(id)) await this.load(id);
    try {
      return await fn(await this.keyOf(id), this.nodes.get(id)!);
    } catch (e) {
      if (!(e instanceof ApiError && e.code === "key_rotated")) throw e;
      await this.load(id);
      return fn(this.nodeKeys.get(id)!, this.nodes.get(id)!);
    }
  }

  async createFolder(parentId: string, rawName: string): Promise<string> {
    const name = checkName(rawName);
    return this.fresh(parentId, async (parentKey, parent) => {
      const id = newId();
      const key = randomBytes(32);
      await this.api.createFolder({ id, parentId, parentKeyGen: parent.keyGen, encName: encryptName(key, name, id, "folder"), wrappedKey: wrapNodeKey(parentKey, key, id, parentId) });
      this.names.set(id, name);
      return id;
    });
  }

  async rename(id: string, rawName: string): Promise<void> {
    const name = checkName(rawName);
    await this.fresh(id, (key, n) => this.api.rename(id, encryptName(key, name, id, n.kind), n.keyGen));
    this.names.set(id, name);
  }

  private async placement(id: string, parentId: string) {
    const key = await this.keyOf(id);
    return this.fresh(parentId, async (parentKey, parent) => ({ parentId, parentKeyGen: parent.keyGen, wrappedKey: wrapNodeKey(parentKey, key, id, parentId) }));
  }

  async move(id: string, parentId: string): Promise<void> {
    await this.load(parentId); // current key generation
    await this.api.move(id, await this.placement(id, parentId));
    // Leaving a shared folder: people who saw it there still know its key, so change it.
    const { node } = await this.load(id);
    if (node.rotationDue && node.role === "owner") await this.rotate(id);
  }

  trash = (id: string) => this.api.trash(id);
  purge = (id: string) => this.api.purge(id);

  /** Restores in place, or to the top folder when the original folder is gone too. */
  async restore(id: string): Promise<"in place" | "top folder"> {
    try {
      await this.api.restore(id);
      return "in place";
    } catch (e) {
      if (!(e instanceof ApiError && e.code === "parent_trashed")) throw e;
      await this.load(id);
      await this.load(this.rootId);
      await this.api.restore(id, await this.placement(id, this.rootId));
      return "top folder";
    }
  }

  // -------------------------------------------------------------- upload

  private resumeAad(contentId: string) {
    return aad("resume", this.me.id, contentId);
  }

  /** Uploads a new file into a folder. */
  async uploadNew(parentId: string, file: FileSource, progress?: Progress, signal?: AbortSignal): Promise<string> {
    checkName(file.name);
    return this.startUpload({ nodeId: newId(), parentId }, file, progress, signal);
  }

  /** Uploads a new version of an existing file. */
  async uploadVersion(fileId: string, file: FileSource, progress?: Progress, signal?: AbortSignal): Promise<string> {
    return this.startUpload({ nodeId: fileId, parentId: "" }, file, progress, signal);
  }

  private async startUpload(at: { nodeId: string; parentId: string }, file: FileSource, progress?: Progress, signal?: AbortSignal): Promise<string> {
    const contentId = newId();
    const contentKey = newContentKey();
    const state: ResumeState = { contentKey: b64(contentKey), name: file.name, size: file.size };
    const meta = { ...at, contentId, chunkSize: CHUNK_SIZE, chunkCount: chunkCount(file.size), cipherBytes: cipherBytes(file.size) };
    const id = await this.api.createUpload({ ...meta, resumeState: sealString(this.accountKey, utf8(JSON.stringify(state)), this.resumeAad(contentId)) });
    return this.transfer({ ...meta, id, resumeState: "", createdAt: "", expiresAt: "", received: {} }, contentKey, file, progress, signal);
  }

  async pendingUploads(): Promise<PendingUpload[]> {
    const out: PendingUpload[] = [];
    for (const u of await this.api.uploads()) {
      try {
        const s = this.openResume(u);
        out.push({ id: u.id, nodeId: u.nodeId, parentId: u.parentId, name: s.name, size: s.size, done: Object.keys(u.received).length, total: u.chunkCount, createdAt: u.createdAt });
      } catch {
        /* not readable with this account key: leave it to expire */
      }
    }
    return out;
  }

  private openResume(u: UploadInfo): ResumeState {
    return JSON.parse(fromUtf8(openString(this.accountKey, u.resumeState, this.resumeAad(u.contentId), "unfinished upload"))) as ResumeState;
  }

  /**
   * Continues an upload, on this or another device. The person picks the file
   * again; every chunk is re-encrypted deterministically and compared with the
   * hash of what the server has, so only missing or different chunks are sent.
   */
  async resumeUpload(id: string, file: FileSource, progress?: Progress, signal?: AbortSignal): Promise<string> {
    const u = await this.api.upload(id);
    const s = this.openResume(u);
    if (s.size !== file.size) throw new Error(`This is not the same file: "${s.name}" had a different size.`);
    return this.transfer(u, unb64(s.contentKey), { ...pick(file), name: s.name }, progress, signal);
  }

  discardUpload = (id: string) => this.api.abortUpload(id);

  private async transfer(u: UploadInfo, contentKey: Bytes, file: FileSource, progress?: Progress, signal?: AbortSignal): Promise<string> {
    const cipher = new ChunkCipher(contentKey, u.nodeId, u.contentId, u.chunkCount);
    const digest = new CipherDigest(u.chunkCount);
    const plain = new PlainHasher();
    const inflight = new Set<Promise<void>>();
    let failed: unknown = null;
    let done = 0, sealed = 0;
    progress?.(0, u.chunkCount, { sealed: 0 });
    for (let i = 0; i < u.chunkCount && !failed; i++) {
      signal?.throwIfAborted();
      const data = new Uint8Array(await file.slice(i * u.chunkSize, Math.min(file.size, (i + 1) * u.chunkSize)).arrayBuffer());
      plain.update(data);
      const chunk = cipher.encrypt(i, data);
      const hash = await digest.add(i, chunk);
      if (u.received[i] === hash) {
        progress?.(++done, u.chunkCount, { sealed: i + 1 });
        continue;
      }
      sealed = i + 1;
      progress?.(done, u.chunkCount, { sealed });
      const p: Promise<void> = withRetry(() => this.api.putChunk(u.id, i, chunk, hash, signal), signal)
        .then(() => progress?.(++done, u.chunkCount, { sealed }), (e: unknown) => { failed ??= e; })
        .finally(() => inflight.delete(p));
      inflight.add(p);
      if (inflight.size >= PARALLEL) await Promise.race(inflight);
    }
    await Promise.all(inflight);
    if (failed) throw failed;
    signal?.throwIfAborted();
    progress?.(done, u.chunkCount, { sealed: u.chunkCount, signing: true });
    const meta: ContentMeta = { size: file.size, mime: file.type || "application/octet-stream", mtime: file.lastModified, hash: plain.digest() };
    const encMeta = encryptMeta(contentKey, meta, u.nodeId, u.contentId);
    const base = {
      content: u.contentId, chunkSize: u.chunkSize, chunkCount: u.chunkCount, cipherBytes: u.cipherBytes,
      digest: await digest.digest(), metaHash: await textHash(encMeta),
    };
    if (u.parentId) {
      return this.fresh(u.parentId, async (parentKey, parent) => {
        const key = randomBytes(32);
        const signed = this.sign(u.nodeId, base, null);
        await withRetry(() => this.api.completeUpload(u.id, {
          ...signed, encMeta, keyGen: parent.keyGen, wrappedContentKey: wrapContentKey(key, contentKey, u.nodeId, u.contentId),
          encName: encryptName(key, checkName(file.name), u.nodeId, "file"), wrappedNodeKey: wrapNodeKey(parentKey, key, u.nodeId, u.parentId),
        }), signal);
        this.names.set(u.nodeId, file.name);
        await this.sawVersion(u.nodeId, signed.manifest);
        return u.nodeId;
      });
    }
    await this.append(u.nodeId, base, (signed, key, n) => this.api.completeUpload(u.id, {
      ...signed, encMeta, keyGen: n.keyGen, wrappedContentKey: wrapContentKey(key, contentKey, u.nodeId, u.contentId), encName: "", wrappedNodeKey: "",
    }));
    return u.nodeId;
  }

  private sign(file: string, base: Pick<Manifest, "content" | "chunkSize" | "chunkCount" | "cipherBytes" | "digest" | "metaHash">, prev: { number: number; hash: string } | null) {
    return signManifest({
      t: "vaultspace/manifest/v1", file, number: (prev?.number ?? 0) + 1, ...base, prev: prev?.hash ?? "", author: this.me.id, at: new Date().toISOString(),
    }, this.identity);
  }

  /**
   * Signs a manifest on top of the current history and submits it. If someone
   * else saved a version in between, it re-reads the history and signs again;
   * the uploaded chunks stay valid because they are bound to the content id.
   */
  private async append(fileId: string, base: Parameters<Vault["sign"]>[1], submit: (s: { manifest: string; signature: string }, key: Bytes, n: NodeInfo) => Promise<unknown>): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      const { node } = await this.load(fileId);
      const history = await this.history(fileId);
      const last = history.at(-1)!;
      const signed = this.sign(fileId, base, { number: last.manifest.number, hash: await textHash(last.info.manifest) });
      try {
        await submit(signed, this.nodeKeys.get(fileId)!, node);
        await this.sawVersion(fileId, signed.manifest);
        return;
      } catch (e) {
        const again = e instanceof ApiError && (e.code === "version_conflict" || e.code === "key_rotated");
        if (!again || attempt >= 4) throw e;
      }
    }
  }

  // -------------------------------------------------------------- versions and download

  private async sawVersion(fileId: string, manifestText: string): Promise<void> {
    const n = (JSON.parse(manifestText) as Manifest).number;
    this.o.memory.set(`${this.me.id}:file:${fileId}`, `${n}:${await textHash(manifestText)}`);
  }

  /** The verified history. Also catches a server that hides or replaces versions this device saw before. */
  private async history(fileId: string): Promise<{ info: VersionInfo; manifest: Manifest }[]> {
    const infos = await this.api.versions(fileId);
    if (infos.length === 0) throw new IntegrityError("The server returned no versions for this file.");
    for (const author of new Map(infos.map((v) => [v.author.id, v.author])).values()) await this.trust(author);
    const manifests = await verifyHistory(fileId, infos);
    const seen = this.o.memory.get(`${this.me.id}:file:${fileId}`);
    if (seen) {
      const [num, hash] = seen.split(":");
      const at = infos[Number(num) - 1];
      if (!at || (await textHash(at.manifest)) !== hash) {
        throw new IntegrityError(`The server is hiding or replacing version ${num} of this file, which this device has already seen.`);
      }
    }
    await this.sawVersion(fileId, infos.at(-1)!.manifest);
    return infos.map((info, i) => ({ info, manifest: manifests[i] }));
  }

  private async openContent(fileId: string, v: { info: VersionInfo; manifest: Manifest }): Promise<{ contentKey: Bytes; meta: ContentMeta }> {
    const c = v.info.content;
    if (c.id !== v.manifest.content || c.chunkCount !== v.manifest.chunkCount || (await textHash(c.encMeta)) !== v.manifest.metaHash) {
      throw new IntegrityError("The server swapped the contents of this version.");
    }
    const contentKey = unwrapContentKey(await this.keyOf(fileId), c.wrappedKey, fileId, c.id);
    return { contentKey, meta: decryptMeta(contentKey, c.encMeta, fileId, c.id) };
  }

  async versions(fileId: string): Promise<VersionView[]> {
    await this.load(fileId);
    const out: VersionView[] = [];
    const first = new Map<string, number>();
    for (const v of await this.history(fileId)) {
      const { meta } = await this.openContent(fileId, v);
      const c = v.manifest.content;
      out.push({ number: v.manifest.number, createdAt: v.info.createdAt, author: v.info.author.email, contentId: c, size: meta.size, mtime: meta.mtime, restoredFrom: first.get(c) ?? null });
      if (!first.has(c)) first.set(c, v.manifest.number);
    }
    return out.reverse();
  }

  async restoreVersion(fileId: string, number: number): Promise<void> {
    await this.load(fileId);
    const old = (await this.history(fileId)).find((v) => v.manifest.number === number);
    if (!old) throw new Error(`There is no version ${number}.`);
    const { content, chunkSize, chunkCount: count, cipherBytes: bytes, digest, metaHash } = old.manifest;
    await this.append(fileId, { content, chunkSize, chunkCount: count, cipherBytes: bytes, digest, metaHash }, (s) => this.api.restoreVersion(fileId, { contentId: content, ...s }));
  }

  private fetcher(content: string, get: (i: number) => Promise<Bytes>, signal?: AbortSignal) {
    const cache = this.o.cache ?? new NoCache();
    return {
      fetch: async (i: number): Promise<Bytes> => {
        const hit = await cache.get(content, i);
        if (hit) return hit;
        const chunk = await withRetry(() => get(i), signal);
        await cache.put(content, i, chunk);
        return chunk;
      },
      drop: () => cache.drop(content),
    };
  }

  /** Downloads and fully verifies a file; nothing is returned unless every check passes. */
  async download(fileId: string, number?: number, progress?: Progress, signal?: AbortSignal): Promise<{ name: string; mime: string; blob: Blob }> {
    const { item } = await this.load(fileId);
    const history = await this.history(fileId);
    const v = number === undefined ? history.at(-1)! : history.find((h) => h.manifest.number === number);
    if (!v) throw new Error(`There is no version ${number}.`);
    const { contentKey, meta } = await this.openContent(fileId, v);
    const src = this.fetcher(v.manifest.content, (i) => this.api.chunk(fileId, v.manifest.content, i, signal), signal);
    try {
      const blob = await readVerified(v.manifest, contentKey, meta, src.fetch, progress);
      await src.drop();
      return { name: item.name, mime: meta.mime, blob };
    } catch (e) {
      if (e instanceof IntegrityError) await src.drop(); // do not keep serving a bad cached chunk
      throw e;
    }
  }

  /** Re-reads every version from the server and checks it end to end. */
  async verifyFile(fileId: string, progress?: Progress, signal?: AbortSignal): Promise<IntegrityReport> {
    await this.load(fileId);
    const history = await this.history(fileId);
    const unique = [...new Map(history.map((v) => [v.manifest.content, v])).values()];
    const total = unique.reduce((n, v) => n + v.manifest.chunkCount, 0);
    let done = 0, bytes = 0;
    for (const v of history) await this.openContent(fileId, v);
    for (const v of unique) {
      const { contentKey, meta } = await this.openContent(fileId, v);
      const check = new ContentVerifier(v.manifest, contentKey, meta);
      for await (const c of orderedChunks(v.manifest.chunkCount, (i) => withRetry(() => this.api.chunk(fileId, v.manifest.content, i, signal), signal))) {
        await check.push(c);
        progress?.(++done, total);
      }
      await check.finish();
      bytes += meta.size;
    }
    const authors = [];
    for (const a of new Map(history.map((v) => [v.info.author.id, v.info.author])).values()) authors.push({ email: a.email, verified: (await this.trust(a)).verified });
    return { versions: history.length, chunks: total, bytes, authors };
  }

  // -------------------------------------------------------------- sharing with people

  /** Looks a person up and pins their keys, or fails if a pinned key changed. */
  async findPerson(email: string): Promise<{ person: Contact; fingerprint: string }> {
    const p = await this.api.lookup(email.trim().toLowerCase());
    if (p.email !== email.trim().toLowerCase()) throw new IntegrityError("The server answered with a different person.");
    if (p.id === this.me.id) throw new Error("That is your own address.");
    return { person: await this.trust(p), fingerprint: fingerprint(p) };
  }

  async share(nodeId: string, person: PublicIdentity, role: Role): Promise<void> {
    const c = await this.trust(person);
    await this.fresh(nodeId, (key, n) => {
      const g = createGrant(this.identity, c.boxPublic, key, { nodeId, keyGen: n.keyGen, ownerId: this.me.id, granteeId: c.id, role });
      return this.api.putGrant(nodeId, c.id, { role, keyGen: n.keyGen, ...g });
    });
  }

  async grants(nodeId: string): Promise<GrantView[]> {
    const out: GrantView[] = [];
    for (const g of await this.api.grants(nodeId)) {
      const c = await this.trust(g.user);
      out.push({ user: g.user, role: g.role, fingerprint: fingerprint(g.user), verified: c.verified, createdAt: g.createdAt });
    }
    return out;
  }

  /**
   * Ends someone's access. The server stops serving them immediately; then the
   * keys of everything in the item are replaced, so the key they may have kept
   * does not open anything added or renamed from now on.
   */
  async revoke(nodeId: string, userId: string): Promise<void> {
    await this.api.deleteGrant(nodeId, userId);
    await this.rotate(nodeId);
  }

  leave = (nodeId: string) => this.api.deleteGrant(nodeId, this.me.id);

  /** Gives a node and everything under it new keys, and re-seals them for the people who keep access. */
  async rotate(nodeId: string): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      const { node: top } = await this.load(nodeId);
      const parentKey = await this.keyOf(top.parentId);
      const nodes = await this.api.subtree(nodeId);
      const fresh = new Map<string, Bytes>(nodes.map((n) => [n.id, randomBytes(32)]));
      const root = nodes.find((n) => n.id === nodeId);
      if (!root) throw new IntegrityError("The folder listing is inconsistent.");
      const old = new Map<string, Bytes>([[nodeId, unwrapNodeKey(parentKey, root.wrappedKey, nodeId, root.parentId)]]);
      const pending = nodes.filter((n) => n.id !== nodeId);
      while (pending.length) {
        const at = pending.findIndex((n) => old.has(n.parentId));
        if (at < 0) throw new IntegrityError("The folder listing is inconsistent.");
        const [n] = pending.splice(at, 1);
        old.set(n.id, unwrapNodeKey(old.get(n.parentId)!, n.wrappedKey, n.id, n.parentId));
      }
      const out: RotatedNode[] = [];
      for (const n of nodes) {
        const was = old.get(n.id)!, key = fresh.get(n.id)!, keyGen = n.keyGen + 1;
        const grants = [];
        for (const g of n.grants) {
          const c = await this.trust(g.user);
          grants.push({ userId: c.id, ...createGrant(this.identity, c.boxPublic, key, { nodeId: n.id, keyGen, ownerId: this.me.id, granteeId: c.id, role: g.role }) });
        }
        out.push({
          id: n.id,
          encName: encryptName(key, decryptName(was, n.encName, n.id, n.kind), n.id, n.kind),
          wrappedKey: wrapNodeKey(n.id === nodeId ? parentKey : fresh.get(n.parentId)!, key, n.id, n.parentId),
          contents: n.contents.map((c) => ({ id: c.id, wrappedKey: wrapContentKey(key, unwrapContentKey(was, c.wrappedKey, n.id, c.id), n.id, c.id) })),
          grants,
        });
      }
      try {
        await this.api.rotate(nodeId, { keyGens: Object.fromEntries(nodes.map((n) => [n.id, n.keyGen])), nodes: out });
        for (const n of nodes) {
          this.nodeKeys.delete(n.id);
          this.nodes.delete(n.id);
        }
        return;
      } catch (e) {
        if (!(e instanceof ApiError && e.code === "stale") || attempt >= 4) throw e;
      }
    }
  }

  // -------------------------------------------------------------- share links

  async createLink(fileId: string, origin: string, o: { days: number; password?: string; maxDownloads?: number; kdf?: KdfParams }): Promise<string> {
    const { item } = await this.load(fileId);
    const v = (await this.history(fileId)).at(-1)!;
    const { contentKey, meta } = await this.openContent(fileId, v);
    const id = newId();
    const secret = newLinkSecret();
    const pw = o.password ? { text: o.password, salt: newSalt(), kdf: o.kdf ?? this.o.kdf ?? DEFAULT_KDF } : undefined;
    const keys = linkKeys(secret, id, pw);
    await this.api.createLink(fileId, {
      id, contentId: v.manifest.content, authSecret: keys.authSecret,
      payload: sealLink(keys.kek, id, { name: item.name, contentKey: b64(contentKey), meta, manifest: v.info.manifest, sharedBy: this.me.email }),
      ownerBlob: sealString(this.accountKey, secret, aad("link-secret", this.me.id, id)),
      passwordSalt: pw?.salt ?? "", kdf: pw?.kdf ?? null, maxDownloads: o.maxDownloads ?? 0,
      expiresAt: new Date(Date.now() + o.days * 86_400_000).toISOString(),
    });
    return linkUrl(origin, id, secret);
  }

  async links(origin: string): Promise<LinkView[]> {
    const out: LinkView[] = [];
    for (const l of await this.api.links()) {
      const state = l.revokedAt ? "revoked" : l.expiresAt <= new Date().toISOString() ? "expired" : l.maxDownloads > 0 && l.downloads >= l.maxDownloads ? "used up" : "active";
      let url = "";
      try {
        url = linkUrl(origin, l.id, openString(this.accountKey, l.ownerBlob, aad("link-secret", this.me.id, l.id), "link"));
      } catch {
        /* shown without an address */
      }
      out.push({ ...l, name: (await this.resolveName(l.nodeId)) ?? "Deleted file", url, state });
    }
    return out;
  }

  // -------------------------------------------------------------- account

  private async currentSecret(password: string): Promise<string> {
    const s = await this.api.session();
    return passwordKeys(password, s.salt, s.kdf).authSecret;
  }

  /** Re-wraps the same account key, so no file has to be touched. Signs out other devices. */
  async changePassword(current: string, next: string): Promise<void> {
    await this.api.changePassword(await this.currentSecret(current), passwordPack(next, this.accountKey, this.me.id, this.o.kdf ?? DEFAULT_KDF));
  }

  async replaceRecoveryKey(current: string): Promise<string> {
    const r = recoveryPack(this.accountKey, this.me.id);
    await this.api.changeRecoveryKey(await this.currentSecret(current), r.pack);
    return r.recoveryKey;
  }

  /**
   * Proves that a recovery key opens this account, without using it up. The
   * server hands out the locked account key, and the comparison happens here.
   */
  async checkRecoveryKey(typed: string): Promise<void> {
    const k = recoveryKeys(parseRecoveryKey(typed));
    const start = await this.api.recoverStart(this.me.email, k.authSecret);
    const key = unwrapAccountKey(k.kek, start.wrappedKey, "recovery", this.me.id);
    const same = sodium.memcmp(key, this.accountKey);
    sodium.memzero(key);
    if (!same) throw new IntegrityError("This key opens a different account key than the one in use.");
  }

  /** For MFA changes, which the server guards with the current password. */
  confirm = (password: string) => this.currentSecret(password);

  /** Loads the audit log and verifies its hash chain against what this device saw last time. */
  async audit(): Promise<{ rows: AuditRow[]; head: AuditAnchor; previous: AuditAnchor | null }> {
    const key = `${this.me.id}:audit`;
    const saved = this.o.memory.get(key);
    const previous = saved ? (JSON.parse(saved) as AuditAnchor) : null;
    const rows = await this.api.audit();
    const head = await verifyAudit(rows, previous);
    this.o.memory.set(key, JSON.stringify(head));
    return { rows, head, previous };
  }
}

const pick = (f: FileSource): FileSource => ({ name: f.name, size: f.size, type: f.type, lastModified: f.lastModified, slice: (a, b) => f.slice(a, b) });

// ---------------------------------------------------------------- receiving a link (no account needed)

export class ReceivedLink {
  private constructor(
    private readonly api: Api,
    private readonly id: string,
    private readonly authSecret: string,
    readonly payload: LinkPayload,
    readonly manifest: Manifest,
    readonly downloadsLeft: number | null,
  ) {}

  static async info(api: Api, fragment: string): Promise<{ needsPassword: boolean }> {
    await ready();
    return { needsPassword: (await api.linkInfo(parseLinkFragment(fragment).linkId)).hasPassword };
  }

  static async open(api: Api, fragment: string, password?: string): Promise<ReceivedLink> {
    await ready();
    const { linkId, secret } = parseLinkFragment(fragment);
    const info = await api.linkInfo(linkId);
    const keys = linkKeys(secret, linkId, info.hasPassword ? { text: password ?? "", salt: info.passwordSalt!, kdf: info.kdf! } : undefined);
    const res = await api.linkOpen(linkId, keys.authSecret);
    const payload = openLink(keys.kek, linkId, res.payload);
    return new ReceivedLink(api, linkId, keys.authSecret, payload, JSON.parse(payload.manifest) as Manifest, res.downloadsLeft ?? null);
  }

  async download(progress?: Progress, signal?: AbortSignal): Promise<Blob> {
    const { ticket } = await this.api.linkDownload(this.id, this.authSecret);
    return readVerified(this.manifest, unb64(this.payload.contentKey), this.payload.meta, (i) => withRetry(() => this.api.linkChunk(this.id, i, ticket, signal), signal), progress);
  }
}

