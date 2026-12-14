import { ForbiddenException } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';

type Tx = Prisma.TransactionClient;

/**
 * Locks the given User rows FOR SHARE (in a deterministic id order) and fails
 * if one of them is deleted or not ACTIVE.
 *
 * Lock strengths (Postgres row-level locks): account deletion claims the user
 * row with an UPDATE of non-key columns, which takes FOR NO KEY UPDATE. That
 * conflicts with FOR SHARE (taken here) but NOT with FOR KEY SHARE, the lock
 * a plain foreign-key check takes, which is why writers must lock explicitly.
 * - A writer holding FOR SHARE makes the deletion's claim wait until the
 *   writer commits; the deletion then sees the new row/file and removes it.
 * - A writer arriving after the claim waits for the deletion to commit (READ
 *   COMMITTED re-reads the row) and is refused because deletedAt is set.
 * - Several writers may hold FOR SHARE at once.
 * Callers must not UPDATE the same User row inside the callback: upgrading
 * from FOR SHARE while a deletion waits would deadlock (Postgres aborts one
 * side with 40P01; the deletion retries once).
 */
export async function lockActiveUsers(tx: Tx, userIds: string[]): Promise<void> {
  const ids = [...new Set(userIds.filter(Boolean))].sort();
  for (const id of ids) {
    const rows = await tx.$queryRaw<Array<{ deletedAt: Date | null; status: string }>>`
      SELECT "deletedAt", "status"::text AS "status" FROM "User" WHERE "id" = ${id} FOR SHARE`;
    if (rows.length !== 1 || rows[0].deletedAt || rows[0].status !== 'ACTIVE') {
      throw new ForbiddenException('User account is not active');
    }
  }
}

/** Runs fn in a transaction that holds lockActiveUsers() for userIds. */
export function withActiveUsers<T>(
  prisma: Pick<PrismaClient, '$transaction'>,
  userIds: string | string[],
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  const ids = Array.isArray(userIds) ? userIds : [userIds];
  return prisma.$transaction(
    async (tx) => {
      await lockActiveUsers(tx, ids);
      return fn(tx);
    },
    { timeout: 20_000, maxWait: 10_000 },
  );
}

/** True for a Postgres deadlock / serialization failure surfaced by Prisma. */
export function isRetryableTxError(error: unknown): boolean {
  const e = error as { code?: string; message?: string; meta?: { code?: string } };
  return (
    e?.code === 'P2034' ||
    e?.meta?.code === '40P01' ||
    /40P01|deadlock detected|could not serialize/i.test(e?.message ?? '')
  );
}
