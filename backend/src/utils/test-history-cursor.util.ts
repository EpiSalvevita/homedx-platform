import { BadRequestException } from '@nestjs/common';

/**
 * Opaque keyset cursor for `get-test-history`: the effective date
 * (COALESCE(testDate, createdAt)) and id of the last row on the previous page,
 * base64url-encoded JSON. It carries no PHI (only a timestamp and the row's
 * own id) and is never trusted for authorization: the query always filters by
 * the caller's user id.
 */
export interface TestHistoryCursor {
  effectiveDate: Date;
  id: string;
}

const CURSOR_VERSION = 2;
const MAX_ID_LENGTH = 64;
const ID_PATTERN = /^[A-Za-z0-9_-]+$/;
/** Plain four-digit-year ISO timestamps only (years 0001-9999). */
const ISO_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

export function encodeTestHistoryCursor(cursor: TestHistoryCursor): string {
  const payload = JSON.stringify({
    v: CURSOR_VERSION,
    d: cursor.effectiveDate.toISOString(),
    i: cursor.id,
  });
  return Buffer.from(payload, 'utf8').toString('base64url');
}

/** Throws BadRequestException('Invalid cursor') for anything malformed. */
export function decodeTestHistoryCursor(raw: string): TestHistoryCursor {
  const invalid = () => new BadRequestException('Invalid cursor');
  if (!/^[A-Za-z0-9_-]+$/.test(raw)) throw invalid();
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    throw invalid();
  }
  if (typeof parsed !== 'object' || parsed === null) throw invalid();
  const { v, d, i } = parsed as { v?: unknown; d?: unknown; i?: unknown };
  if (v !== CURSOR_VERSION) throw invalid();
  if (typeof d !== 'string' || typeof i !== 'string') throw invalid();
  if (i.length === 0 || i.length > MAX_ID_LENGTH || !ID_PATTERN.test(i)) throw invalid();
  if (!ISO_PATTERN.test(d) || d.startsWith('0000')) throw invalid();
  const effectiveDate = new Date(d);
  if (Number.isNaN(effectiveDate.getTime()) || effectiveDate.toISOString() !== d) {
    throw invalid();
  }
  return { effectiveDate, id: i };
}
