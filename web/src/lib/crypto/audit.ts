/** Client-side verification of the per-account audit hash chain. */
import { IntegrityError, sha256hex, utf8 } from "./primitives";

export interface AuditRow {
  seq: number;
  payload: string;
  prevHash: string;
  hash: string;
}

export interface AuditAnchor {
  seq: number;
  hash: string;
}

export const GENESIS = "0".repeat(64);

export async function auditHash(prevHash: string, payload: string): Promise<string> {
  return sha256hex(utf8(`${prevHash}\n${payload}`));
}

/**
 * Recomputes the chain from the first event. A server that rewrites the whole
 * chain consistently would still pass that check, so the caller also supplies
 * the last head this device saw: history up to that point must be unchanged.
 */
export async function verifyAudit(rows: AuditRow[], anchor: AuditAnchor | null): Promise<AuditAnchor> {
  let prev = GENESIS;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (r.seq !== i + 1) throw new IntegrityError(`Event ${i + 1} is missing from the log.`);
    if (r.prevHash !== prev || (await auditHash(prev, r.payload)) !== r.hash) {
      throw new IntegrityError(`Event ${r.seq} was altered after it was recorded.`);
    }
    if ((JSON.parse(r.payload) as { seq?: number }).seq !== r.seq) {
      throw new IntegrityError(`Event ${r.seq} is numbered inconsistently.`);
    }
    if (anchor && anchor.seq === r.seq && anchor.hash !== r.hash) {
      throw new IntegrityError(`The log was rewritten: event ${r.seq} differs from what this device saw before.`);
    }
    prev = r.hash;
  }
  if (anchor && anchor.seq > rows.length) {
    throw new IntegrityError(
      `The log is shorter than before: this device has seen ${anchor.seq} events, the server returned ${rows.length}.`,
    );
  }
  return { seq: rows.length, hash: prev };
}
