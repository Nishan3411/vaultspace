/** Typed HTTP client. It knows nothing about keys; callers pass ciphertext. */
import type { KdfParams, PublicIdentity, Role } from "./crypto/keys";
import type { AuditRow } from "./crypto/audit";
import type { Bytes } from "./crypto/primitives";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly retryAfter = 0,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** The request never got an answer: offline, server restarting, connection dropped. */
export class NetworkError extends Error {
  constructor() {
    super("The server cannot be reached. Check your connection and try again.");
    this.name = "NetworkError";
  }
}

export interface PasswordPack { salt: string; kdf: KdfParams; authSecret: string; wrappedKey: string }
export interface RecoveryPack { authSecret: string; wrappedKey: string }

export interface SessionInfo {
  userId: string; email: string; sessionId: string; csrf: string; salt: string; kdf: KdfParams; wrappedKey: string;
  identity: string; signPublic: string; boxPublic: string; rootId: string; state: string; stateVersion: number;
  usedBytes: number; quotaBytes: number;
}

export interface VersionInfo {
  number: number; manifest: string; signature: string; author: PublicIdentity; createdAt: string;
  content: { id: string; wrappedKey: string; encMeta: string; chunkCount: number; cipherBytes: number };
}

export interface NodeInfo {
  id: string; ownerId: string; parentId: string; kind: "folder" | "file"; encName: string; wrappedKey: string; keyGen: number;
  rotationDue: boolean; createdAt: string; updatedAt: string; trashedAt: string | null; role: Role | "owner";
  grantCount: number; linkCount: number; current: VersionInfo | null;
}

export interface GrantInfo {
  nodeId: string; user: PublicIdentity; owner: PublicIdentity; role: Role; keyGen: number; sealedKey: string; signature: string;
  createdAt: string;
}

export interface NodeAnswer { node: NodeInfo; path: NodeInfo[]; trashed: boolean; grant?: GrantInfo }

export interface UploadInfo {
  id: string; nodeId: string; parentId: string; contentId: string; chunkSize: number; chunkCount: number; cipherBytes: number;
  resumeState: string; createdAt: string; expiresAt: string; received: Record<string, string>;
}

export interface LinkInfo {
  id: string; nodeId: string; contentId: string; ownerBlob: string; hasPassword: boolean; maxDownloads: number; downloads: number;
  createdAt: string; expiresAt: string; revokedAt: string | null;
}

export interface DeviceInfo {
  id: string; userAgent: string; ip: string; method: string; createdAt: string; lastSeen: string; current: boolean;
}

export interface MfaStatus {
  totp: boolean;
  passkeys: { id: string; name: string; createdAt: string; lastUsed: string | null }[];
  recoveryCodesLeft: number;
}

export type MfaMethod = "passkey" | "totp" | "recovery-code";
export type LoginAnswer = { status: "ok" } | { status: "mfa"; mfaToken: string; methods: MfaMethod[] };

export interface Placement { parentId: string; parentKeyGen: number; wrappedKey: string }

export interface SubtreeNode extends NodeInfo {
  contents: { id: string; wrappedKey: string }[];
  grants: GrantInfo[];
}

export interface IndexNode extends NodeInfo { grants: GrantInfo[]; versions: number; storedBytes: number }

export interface RotatedNode {
  id: string; encName: string; wrappedKey: string;
  contents: { id: string; wrappedKey: string }[];
  grants: { userId: string; sealedKey: string; signature: string }[];
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

const seg = encodeURIComponent;

export class Api {
  csrf = "";
  /** Called when the server says the session is gone (expired, or revoked from another device). */
  onSignedOut: (() => void) | null = null;

  constructor(
    private readonly base = "",
    private readonly doFetch: Fetch = (u, i) => fetch(u, i),
  ) {}

  private async raw(method: string, path: string, init: { json?: unknown; body?: BodyInit; headers?: Record<string, string>; signal?: AbortSignal; keepalive?: boolean } = {}): Promise<Response> {
    const headers: Record<string, string> = { ...init.headers };
    if (method !== "GET" && this.csrf) headers["X-CSRF-Token"] = this.csrf;
    let body = init.body;
    if (init.json !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(init.json);
    }
    let res: Response;
    try {
      res = await this.doFetch(this.base + path, { method, headers, body, signal: init.signal, credentials: "same-origin", cache: "no-store", keepalive: init.keepalive });
    } catch (e) {
      if (init.signal?.aborted) throw e;
      throw new NetworkError();
    }
    if (res.ok) return res;
    const err = ((await res.json().catch(() => null)) as { error?: { code: string; message: string; retryAfter?: number } } | null)?.error;
    if (res.status === 401 && err?.code === "unauthenticated") this.onSignedOut?.();
    throw new ApiError(res.status, err?.code ?? "http", err?.message ?? `The server answered ${res.status}.`, err?.retryAfter ?? 0);
  }

  private async get<T>(path: string): Promise<T> {
    return (await (await this.raw("GET", path)).json()) as T;
  }
  private async post<T>(path: string, json: unknown = {}): Promise<T> {
    const res = await this.raw("POST", path, { json });
    return (res.status === 204 ? undefined : await res.json()) as T;
  }
  private async bytes(path: string, headers?: Record<string, string>, signal?: AbortSignal): Promise<Bytes> {
    const res = await this.raw("GET", path, { headers, signal });
    try {
      return new Uint8Array(await res.arrayBuffer());
    } catch (e) {
      if (signal?.aborted) throw e;
      throw new NetworkError();
    }
  }

  // sign-in
  authParams = (email: string) => this.post<{ salt: string; kdf: KdfParams }>("/api/auth/params", { email });
  register = (body: {
    userId: string; email: string; password: PasswordPack; recovery: RecoveryPack; identity: string; signPublic: string;
    boxPublic: string; root: { id: string; encName: string; wrappedKey: string };
  }) => this.post<LoginAnswer>("/api/auth/register", body);
  login = (email: string, authSecret: string) => this.post<LoginAnswer>("/api/auth/login", { email, authSecret });
  mfaTotp = (mfaToken: string, code: string) => this.post<LoginAnswer>("/api/auth/mfa/totp", { mfaToken, code });
  mfaRecoveryCode = (mfaToken: string, code: string) => this.post<LoginAnswer>("/api/auth/mfa/recovery-code", { mfaToken, code });
  mfaPasskeyBegin = (mfaToken: string) => this.post<{ publicKey: PublicKeyCredentialRequestOptionsJSON }>("/api/auth/mfa/passkey/begin", { mfaToken });
  mfaPasskeyFinish = (mfaToken: string, credential: unknown) => this.post<LoginAnswer>("/api/auth/mfa/passkey/finish", { mfaToken, credential });
  recoverStart = (email: string, authSecret: string) =>
    this.post<{ recoveryToken: string; userId: string; wrappedKey: string }>("/api/auth/recover/start", { email, authSecret });
  recoverFinish = (recoveryToken: string, password: PasswordPack, recovery: RecoveryPack) =>
    this.post<void>("/api/auth/recover/finish", { recoveryToken, password, recovery });
  /** Outlives the page, so closing the tab right after signing out still ends the session. */
  logout = async (): Promise<void> => void (await this.raw("POST", "/api/auth/logout", { json: {}, keepalive: true }));
  async session(): Promise<SessionInfo> {
    const s = await this.get<SessionInfo>("/api/session");
    this.csrf = s.csrf;
    return s;
  }

  // account
  changePassword = (current: string, password: PasswordPack) => this.post<void>("/api/account/password", { current, password });
  changeRecoveryKey = (current: string, recovery: RecoveryPack) => this.post<void>("/api/account/recovery-key", { current, recovery });
  async putState(state: string, baseVersion: number): Promise<number> {
    const res = await this.raw("PUT", "/api/account/state", { json: { state, baseVersion } });
    return ((await res.json()) as { stateVersion: number }).stateVersion;
  }
  mfa = () => this.get<MfaStatus>("/api/account/mfa");
  totpBegin = (current: string) => this.post<{ secret: string; uri: string }>("/api/account/mfa/totp/begin", { current });
  totpConfirm = (code: string) => this.post<{ recoveryCodes: string[] | null }>("/api/account/mfa/totp/confirm", { code });
  totpDisable = (current: string) => this.post<void>("/api/account/mfa/totp/disable", { current });
  newRecoveryCodes = (current: string) => this.post<{ recoveryCodes: string[] }>("/api/account/mfa/recovery-codes", { current });
  passkeyBegin = (current: string) => this.post<{ publicKey: PublicKeyCredentialCreationOptionsJSON }>("/api/account/mfa/passkeys/begin", { current });
  passkeyFinish = (name: string, credential: unknown) =>
    this.post<{ recoveryCodes: string[] | null }>("/api/account/mfa/passkeys/finish", { name, credential });
  passkeyRemove = (id: string, current: string) => this.post<void>(`/api/account/mfa/passkeys/${seg(id)}/remove`, { current });
  devices = async () => (await this.get<{ devices: DeviceInfo[] }>("/api/devices")).devices;
  revokeDevice = async (id: string) => void (await this.raw("DELETE", `/api/devices/${seg(id)}`));
  revokeOtherDevices = () => this.post<{ revoked: number }>("/api/devices/revoke-others");
  async audit(): Promise<AuditRow[]> {
    const out: AuditRow[] = [];
    for (;;) {
      const page = await this.get<{ events: AuditRow[]; more: boolean }>(`/api/audit?after=${out.at(-1)?.seq ?? 0}`);
      out.push(...page.events);
      if (!page.more || page.events.length === 0) return out;
    }
  }

  // nodes
  createFolder = (b: { id: string; parentId: string; parentKeyGen: number; encName: string; wrappedKey: string }) => this.post<void>("/api/folders", b);
  node = (id: string) => this.get<NodeAnswer>(`/api/nodes/${seg(id)}`);
  children = async (id: string) => (await this.get<{ children: NodeInfo[] }>(`/api/nodes/${seg(id)}/children`)).children;
  rename = (id: string, encName: string, keyGen: number) => this.post<void>(`/api/nodes/${seg(id)}/rename`, { encName, keyGen });
  move = (id: string, to: Placement) => this.post<void>(`/api/nodes/${seg(id)}/move`, to);
  trash = (id: string) => this.post<void>(`/api/nodes/${seg(id)}/trash`);
  restore = (id: string, to?: Placement) => this.post<void>(`/api/nodes/${seg(id)}/restore`, { to: to ?? null });
  purge = async (id: string) => void (await this.raw("DELETE", `/api/nodes/${seg(id)}`));
  listTrash = async () => (await this.get<{ items: NodeInfo[] }>("/api/trash")).items;
  index = async () => (await this.get<{ nodes: IndexNode[] }>("/api/index")).nodes;
  subtree = async (id: string) => (await this.get<{ nodes: SubtreeNode[] }>(`/api/nodes/${seg(id)}/subtree`)).nodes;
  rotate = (id: string, body: { keyGens: Record<string, number>; nodes: RotatedNode[] }) => this.post<void>(`/api/nodes/${seg(id)}/rotate`, body);

  // files
  versions = async (id: string) => (await this.get<{ versions: VersionInfo[] }>(`/api/files/${seg(id)}/versions`)).versions;
  restoreVersion = (id: string, b: { contentId: string; manifest: string; signature: string }) => this.post<void>(`/api/files/${seg(id)}/versions/restore`, b);
  chunk = (id: string, content: string, index: number, signal?: AbortSignal) =>
    this.bytes(`/api/files/${seg(id)}/contents/${seg(content)}/chunks/${index}`, undefined, signal);
  uploads = async () => (await this.get<{ uploads: UploadInfo[] }>("/api/uploads")).uploads;
  upload = (id: string) => this.get<UploadInfo>(`/api/uploads/${seg(id)}`);
  createUpload = async (b: Omit<UploadInfo, "id" | "createdAt" | "expiresAt" | "received">) => (await this.post<{ id: string }>("/api/uploads", b)).id;
  putChunk = async (id: string, index: number, body: Bytes, sha256: string, signal?: AbortSignal) =>
    void (await this.raw("PUT", `/api/uploads/${seg(id)}/chunks/${index}`, {
      body, signal, headers: { "Content-Type": "application/octet-stream", "X-Chunk-SHA256": sha256 },
    }));
  completeUpload = (id: string, b: {
    manifest: string; signature: string; wrappedContentKey: string; encMeta: string; keyGen: number; encName: string; wrappedNodeKey: string;
  }) => this.post<{ nodeId: string }>(`/api/uploads/${seg(id)}/complete`, b);
  abortUpload = async (id: string) => void (await this.raw("DELETE", `/api/uploads/${seg(id)}`));

  // sharing
  lookup = (email: string) => this.get<PublicIdentity>(`/api/users/lookup?email=${seg(email)}`);
  shared = async () => (await this.get<{ items: { node: NodeInfo; grant: GrantInfo }[] }>("/api/shared")).items;
  grants = async (id: string) => (await this.get<{ grants: GrantInfo[] }>(`/api/nodes/${seg(id)}/grants`)).grants;
  putGrant = async (id: string, user: string, b: { role: Role; keyGen: number; sealedKey: string; signature: string }) =>
    void (await this.raw("PUT", `/api/nodes/${seg(id)}/grants/${seg(user)}`, { json: b }));
  deleteGrant = async (id: string, user: string) => void (await this.raw("DELETE", `/api/nodes/${seg(id)}/grants/${seg(user)}`));

  // links
  links = async () => (await this.get<{ links: LinkInfo[] }>("/api/links")).links;
  createLink = (nodeId: string, b: {
    id: string; contentId: string; authSecret: string; payload: string; ownerBlob: string; passwordSalt: string; kdf: KdfParams | null;
    maxDownloads: number; expiresAt: string;
  }) => this.post<void>(`/api/nodes/${seg(nodeId)}/links`, b);
  revokeLink = async (id: string) => void (await this.raw("DELETE", `/api/links/${seg(id)}`));
  linkInfo = (id: string) => this.get<{ hasPassword: boolean; passwordSalt?: string; kdf?: KdfParams }>(`/api/public/links/${seg(id)}`);
  linkOpen = (id: string, authSecret: string) => this.post<{ payload: string; downloadsLeft?: number }>(`/api/public/links/${seg(id)}/open`, { authSecret });
  linkDownload = (id: string, authSecret: string) => this.post<{ ticket: string }>(`/api/public/links/${seg(id)}/download`, { authSecret });
  linkChunk = (id: string, index: number, ticket: string, signal?: AbortSignal) =>
    this.bytes(`/api/public/links/${seg(id)}/chunks/${index}`, { "X-Link-Ticket": ticket }, signal);
}
