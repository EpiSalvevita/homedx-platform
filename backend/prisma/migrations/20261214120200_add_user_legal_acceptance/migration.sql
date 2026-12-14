-- AlterEnum
ALTER TYPE "AuditAction" ADD VALUE 'LOGIN_REFUSED';

-- AlterTable: terms / privacy acceptance recorded at signup (nullable for existing users)
ALTER TABLE "User" ADD COLUMN "termsAcceptedVersion" TEXT;
ALTER TABLE "User" ADD COLUMN "termsAcceptedAt" TIMESTAMP(3);
ALTER TABLE "User" ADD COLUMN "privacyAcceptedVersion" TEXT;
ALTER TABLE "User" ADD COLUMN "privacyAcceptedAt" TIMESTAMP(3);

-- AlterTable: per-account resend throttle for verification emails
ALTER TABLE "User" ADD COLUMN "emailVerificationLastSentAt" TIMESTAMP(3);
ALTER TABLE "User" ADD COLUMN "emailVerificationSendWindowStart" TIMESTAMP(3);
ALTER TABLE "User" ADD COLUMN "emailVerificationSendCount" INTEGER NOT NULL DEFAULT 0;

-- AlterTable: per-account throttle for password reset emails
ALTER TABLE "User" ADD COLUMN "passwordResetLastSentAt" TIMESTAMP(3);
ALTER TABLE "User" ADD COLUMN "passwordResetSendWindowStart" TIMESTAMP(3);
ALTER TABLE "User" ADD COLUMN "passwordResetSendCount" INTEGER NOT NULL DEFAULT 0;
