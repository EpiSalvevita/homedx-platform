import { Transform } from 'class-transformer';
import type { PrismaClient, User } from '@prisma/client';

/** Canonical form for comparing and storing emails: trimmed, lower-case. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** class-transformer: trim + lower-case a string body field before validation. */
export function NormalizeEmail(): PropertyDecorator {
  return Transform(({ value }) => (typeof value === 'string' ? normalizeEmail(value) : value));
}

/**
 * Case-insensitive user lookup. Accounts created before normalisation may be
 * stored in mixed case, so an exact match is not enough. Uses lower(email) =
 * lower(input) through a parameterised raw query rather than Prisma's
 * `mode: 'insensitive'` (ILIKE), so `_` and `%` in an address cannot act as
 * wildcards. If two legacy accounts differ only in case, the oldest wins
 * (ties broken by id; see the collision query in CHANGELOG.md). Backed by the
 * index "User_email_lower_idx" on lower("email").
 */
export async function findUserByEmailInsensitive(
  prisma: Pick<PrismaClient, '$queryRaw' | 'user'>,
  email: string,
): Promise<User | null> {
  const normalized = normalizeEmail(email);
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "User" WHERE lower("email") = ${normalized} ORDER BY "createdAt" ASC, "id" ASC LIMIT 1`;
  if (rows.length === 0) return null;
  return prisma.user.findUnique({ where: { id: rows[0].id } });
}
