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
import { readCliArgs } from '../src/utils/cli-args';

async function main(): Promise<void> {
  let args: Record<string, string>;
  try {
    args = readCliArgs(process.argv, ['email', 'operator', 'reference']);
  } catch (error) {
    console.error((error as Error).message);
    console.error('Usage: npm run mfa:reset -- --email <email> --operator "<name>" --reference <ticket>');
    process.exit(2);
  }
  const { email, operator, reference } = args;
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
    const { mailSent } = await app.get(MfaService).adminReset(user.id, operator, reference, { mailTimeoutMs: 20000 });
    console.log(`MFA reset done for userId=${user.id}`);
    if (!mailSent) {
      console.error('Warning: the notification email was not sent (SMTP not configured or failed). Inform the user directly.');
    }
  } finally {
    await app.close();
  }
}

main().catch((error: unknown) => {
  console.error(`MFA reset failed (${(error as Error)?.name ?? 'unknown'})`);
  process.exit(1);
});
