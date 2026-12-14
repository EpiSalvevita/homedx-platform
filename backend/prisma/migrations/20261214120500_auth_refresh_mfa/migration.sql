-- AlterEnum: audit actions for MFA and refresh token reuse detection
ALTER TYPE "AuditAction" ADD VALUE 'MFA_ENROLLED';
ALTER TYPE "AuditAction" ADD VALUE 'MFA_LOCKED';
ALTER TYPE "AuditAction" ADD VALUE 'SESSION_REUSE_DETECTED';
ALTER TYPE "AuditAction" ADD VALUE 'MFA_RESET';
ALTER TYPE "AuditAction" ADD VALUE 'MFA_RECOVERY_CODE_USED';
ALTER TYPE "AuditAction" ADD VALUE 'MFA_RECOVERY_CODES_REGENERATED';
ALTER TYPE "AuditAction" ADD VALUE 'SESSION_REFRESH_GRACE';

-- AlterTable: TOTP second factor (secret encrypted at rest, see MFA_ENCRYPTION_KEY)
ALTER TABLE "User" ADD COLUMN "mfaEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "User" ADD COLUMN "mfaEnabledAt" TIMESTAMP(3);
ALTER TABLE "User" ADD COLUMN "mfaSecretEnc" TEXT;
ALTER TABLE "User" ADD COLUMN "mfaPendingSecretEnc" TEXT;
ALTER TABLE "User" ADD COLUMN "mfaPendingCreatedAt" TIMESTAMP(3);
ALTER TABLE "User" ADD COLUMN "mfaLastUsedStep" INTEGER;
ALTER TABLE "User" ADD COLUMN "mfaFailedAttempts" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "User" ADD COLUMN "mfaLockedUntil" TIMESTAMP(3);
ALTER TABLE "User" ADD COLUMN "mfaLockCount" INTEGER NOT NULL DEFAULT 0;

-- CreateTable: rotating refresh tokens (hash only, no IP address)
CREATE TABLE "RefreshToken" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "familyId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "revokedReason" TEXT,
    "replacedById" TEXT,
    "tokenVersion" INTEGER NOT NULL DEFAULT 0,
    "familyExpiresAt" TIMESTAMP(3) NOT NULL,
    "userAgentHash" TEXT,

    CONSTRAINT "RefreshToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable: one-time MFA recovery codes (hash only)
CREATE TABLE "MfaRecoveryCode" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "usedAt" TIMESTAMP(3),

    CONSTRAINT "MfaRecoveryCode_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "RefreshToken_tokenHash_key" ON "RefreshToken"("tokenHash");
CREATE INDEX "RefreshToken_userId_idx" ON "RefreshToken"("userId");
CREATE INDEX "RefreshToken_familyId_idx" ON "RefreshToken"("familyId");
CREATE INDEX "RefreshToken_expiresAt_idx" ON "RefreshToken"("expiresAt");
-- The unique index also serves lookups by userId (leading column).
CREATE UNIQUE INDEX "MfaRecoveryCode_userId_codeHash_key" ON "MfaRecoveryCode"("userId", "codeHash");

ALTER TABLE "RefreshToken" ADD CONSTRAINT "RefreshToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MfaRecoveryCode" ADD CONSTRAINT "MfaRecoveryCode_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
