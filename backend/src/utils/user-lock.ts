import { ForbiddenException } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';

type Tx = Prisma.TransactionClient;

/**
 * Locks the given User rows FOR SHARE (in a deterministic id order) and fails
 * if one of them is deleted or not ACTIVE.
 *
 * Why FOR SHARE: account deletion claims the user row with an UPDATE (FOR NO
 * KEY UPDATE lock), which conflicts with FOR SHARE. So a writer holding this
 * lock makes the deletion wait until the writer has committed (the deletion
 * then sees the new row/file and removes it), and a writer that arrives after
 * the claim waits and then sees deletedAt and is refused. Foreign-key checks
 * of the writer's own inserts (FOR KEY SHARE) are compatible with FOR SHARE,
 * so writes inside the callback cannot deadlock on this lock.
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
