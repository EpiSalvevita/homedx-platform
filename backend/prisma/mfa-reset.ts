/**
 * Admin MFA reset (operator procedure, see docs/ENV_SETUP.md "Resetting a
 * user's second factor"). Verify the person's identity out of band first.
 *
 *   npm run mfa:reset -- --email person@example.test --operator "Jane Admin" --reference TICKET-123
 *
 * Removes the TOTP factor and recovery codes, ends every session
 * (tokenVersion bump + all refresh token families revoked), writes an
 * MFA_RESET audit row with operator and reference, and emails the user.
 * Prints only the user id. Roles in MFA_REQUIRED_ROLES must enrol again at
 * their next login.
 */
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { validateEnvironment } from '../src/config/env.config';
import { MfaService } from '../src/services/mfa.service';
import { PrismaService } from '../src/services/prisma.service';
import { findUserByEmailInsensitive } from '../src/utils/email-normalization';

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1]?.trim() : undefined;
}

async function main(): Promise<void> {
  const email = arg('email');
  const operator = arg('operator');
  const reference = arg('reference');
  if (!email || !operator || !reference) {
    console.error('Usage: npm run mfa:reset -- --email <email> --operator "<name>" --reference <ticket>');
    process.exit(2);
  }
  validateEnvironment();
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  try {
    const prisma = app.get(PrismaService);
    const user = await findUserByEmailInsensitive(prisma, email);
    if (!user) {
      console.error('No account with this email.');
      process.exitCode = 1;
      return;
    }
    await app.get(MfaService).adminReset(user.id, operator, reference);
    console.log(`MFA reset done for userId=${user.id}`);
  } finally {
    // Let the background security notice go out before closing.
    await new Promise((resolve) => setTimeout(resolve, 2000));
    await app.close();
  }
}

main().catch((error: unknown) => {
  console.error(`MFA reset failed (${(error as Error)?.name ?? 'unknown'})`);
  process.exit(1);
});
