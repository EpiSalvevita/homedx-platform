-- Supports the case-insensitive email lookup (lower("email") = $1).
-- Not UNIQUE yet: legacy accounts may differ only in case. Make it UNIQUE in a
-- follow-up once the collision query in CHANGELOG.md returns zero rows.
CREATE INDEX "User_email_lower_idx" ON "User" (lower("email"));
