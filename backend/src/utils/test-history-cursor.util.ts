import { BadRequestException } from '@nestjs/common';

/**
 * Opaque keyset cursor for `get-test-history`: the (createdAt, id) of the last
 * row on the previous page, base64url-encoded JSON. It carries no PHI (only a
 * timestamp and the row's own id) and is never trusted for authorization: the
 * query always filters by the caller's user id.
 */
export interface TestHistoryCursor {
  createdAt: Date;
  id: string;
}

const CURSOR_VERSION = 1;
const MAX_ID_LENGTH = 64;

export function encodeTestHistoryCursor(cursor: TestHistoryCursor): string {
  const payload = JSON.stringify({
    v: CURSOR_VERSION,
    c: cursor.createdAt.toISOString(),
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
  const { v, c, i } = parsed as { v?: unknown; c?: unknown; i?: unknown };
  if (v !== CURSOR_VERSION) throw invalid();
  if (typeof c !== 'string' || typeof i !== 'string') throw invalid();
  if (i.length === 0 || i.length > MAX_ID_LENGTH) throw invalid();
  const createdAt = new Date(c);
  if (Number.isNaN(createdAt.getTime()) || createdAt.toISOString() !== c) {
    throw invalid();
  }
  return { createdAt, id: i };
}
