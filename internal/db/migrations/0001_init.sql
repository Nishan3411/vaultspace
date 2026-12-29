-- Columns named wrapped_*, enc_*, sealed_*, state, identity, payload (links) and
-- owner_blob hold client-side ciphertext. The server cannot open any of them.

CREATE TABLE users (
  id             TEXT PRIMARY KEY,
  email          TEXT NOT NULL UNIQUE,
  created_at     TEXT NOT NULL,
  kdf_salt       TEXT NOT NULL,
  kdf_ops        INTEGER NOT NULL,
  kdf_mem        INTEGER NOT NULL,
  auth_hash      TEXT NOT NULL,          -- argon2id of the client-derived auth secret
  wrapped_pw     TEXT NOT NULL,          -- account key under the password KEK
  recovery_hash  TEXT NOT NULL,          -- argon2id of the recovery auth secret
  wrapped_rec    TEXT NOT NULL,          -- account key under the recovery KEK
  identity       TEXT NOT NULL,          -- Ed25519 + X25519 secrets under the account key
  sign_public    TEXT NOT NULL,
  box_public     TEXT NOT NULL,
  root_id        TEXT NOT NULL,
  state          TEXT NOT NULL DEFAULT '',  -- contact pins, encrypted
  state_version  INTEGER NOT NULL DEFAULT 0,
  totp_secret    BLOB,                   -- under the server key: TOTP needs it in clear to verify
  totp_enabled   INTEGER NOT NULL DEFAULT 0,
  totp_last_step INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE sessions (
  id         TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf       TEXT NOT NULL,
  user_agent TEXT NOT NULL,
  ip         TEXT NOT NULL,
  method     TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_seen  TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);

CREATE TABLE recovery_codes (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  hash    TEXT NOT NULL,
  used_at TEXT,
  PRIMARY KEY (user_id, hash)
);

CREATE TABLE passkeys (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  credential TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_used  TEXT
);
CREATE INDEX passkeys_user ON passkeys(user_id);

CREATE TABLE nodes (
  id           TEXT PRIMARY KEY,
  owner_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parent_id    TEXT REFERENCES nodes(id) ON DELETE CASCADE,  -- NULL only for an account root
  kind         TEXT NOT NULL CHECK (kind IN ('folder','file')),
  enc_name     TEXT NOT NULL,
  wrapped_key  TEXT NOT NULL,
  key_gen      INTEGER NOT NULL DEFAULT 1,
  rotation_due INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  trashed_at   TEXT
);
CREATE INDEX nodes_parent ON nodes(parent_id);
CREATE INDEX nodes_trash ON nodes(owner_id, trashed_at) WHERE trashed_at IS NOT NULL;

CREATE TABLE contents (
  id           TEXT PRIMARY KEY,
  node_id      TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  wrapped_key  TEXT NOT NULL,
  enc_meta     TEXT NOT NULL,
  chunk_size   INTEGER NOT NULL,
  chunk_count  INTEGER NOT NULL,
  cipher_bytes INTEGER NOT NULL,
  created_at   TEXT NOT NULL
);
CREATE INDEX contents_node ON contents(node_id);

-- Shared by finished contents and open uploads, keyed by content id.
CREATE TABLE chunks (
  content_id TEXT NOT NULL,
  idx        INTEGER NOT NULL,
  sha256     TEXT NOT NULL,
  size       INTEGER NOT NULL,
  PRIMARY KEY (content_id, idx)
) WITHOUT ROWID;

CREATE TABLE versions (
  node_id    TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  number     INTEGER NOT NULL,
  content_id TEXT NOT NULL REFERENCES contents(id) ON DELETE CASCADE,
  manifest   TEXT NOT NULL,
  signature  TEXT NOT NULL,
  author_id  TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  PRIMARY KEY (node_id, number)
);

CREATE TABLE uploads (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  owner_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  node_id      TEXT NOT NULL,
  parent_id    TEXT NOT NULL DEFAULT '',   -- set for a new file, empty for a new version
  content_id   TEXT NOT NULL UNIQUE,
  chunk_size   INTEGER NOT NULL,
  chunk_count  INTEGER NOT NULL,
  cipher_bytes INTEGER NOT NULL,
  resume_state TEXT NOT NULL,              -- content key and file name, encrypted for the uploader
  created_at   TEXT NOT NULL,
  expires_at   TEXT NOT NULL
);
CREATE INDEX uploads_user ON uploads(user_id);

CREATE TABLE grants (
  node_id    TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role       TEXT NOT NULL CHECK (role IN ('viewer','editor')),
  key_gen    INTEGER NOT NULL,
  sealed_key TEXT NOT NULL,
  signature  TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (node_id, user_id)
);
CREATE INDEX grants_user ON grants(user_id);

CREATE TABLE links (
  id            TEXT PRIMARY KEY,
  owner_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  node_id       TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  content_id    TEXT NOT NULL REFERENCES contents(id) ON DELETE CASCADE,
  auth_hash     TEXT NOT NULL,
  payload       TEXT NOT NULL,
  owner_blob    TEXT NOT NULL,             -- the link secret under the owner's account key
  pw_salt       TEXT NOT NULL DEFAULT '',  -- empty when the link has no password
  kdf_ops       INTEGER NOT NULL DEFAULT 0,
  kdf_mem       INTEGER NOT NULL DEFAULT 0,
  max_downloads INTEGER NOT NULL DEFAULT 0, -- 0 = no limit
  downloads     INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL,
  expires_at    TEXT NOT NULL,
  revoked_at    TEXT
);
CREATE INDEX links_owner ON links(owner_id);
CREATE INDEX links_node ON links(node_id);

CREATE TABLE link_tickets (
  token_hash TEXT PRIMARY KEY,
  link_id    TEXT NOT NULL REFERENCES links(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
);

CREATE TABLE audit_events (
  user_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  seq       INTEGER NOT NULL,
  payload   TEXT NOT NULL,
  prev_hash TEXT NOT NULL,
  hash      TEXT NOT NULL,
  PRIMARY KEY (user_id, seq)
) WITHOUT ROWID;
-- The application never updates or deletes events; make accidents loud.
CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit_events BEGIN SELECT RAISE(ABORT, 'audit events are append-only'); END;
