import { base32Decode, base32Encode, hotp, otpauthUri, totp, verifyTotp } from '../src/auth/totp';
import { decryptSecret, encryptSecret } from '../src/auth/secret-box';
import { getRefreshCookieOptions } from '../src/config/auth-cookie.config';
import { readCliArgs } from '../src/utils/cli-args';
import { cookieSecurityWarning } from '../src/config/env.config';
import {
  getLegacySessionsUntil,
  getMfaEncryptionKeys,
  getMfaRequiredRoles,
  legacySessionsAllowed,
} from '../src/config/env.config';

/** RFC 4226 Appendix D and RFC 6238 Appendix B test vectors. */
describe('TOTP (RFC 6238) and secret encryption', () => {
  const SHA1 = Buffer.from('12345678901234567890', 'ascii');
  const SHA256 = Buffer.from('12345678901234567890123456789012', 'ascii');
  const SHA512 = Buffer.from(
    '1234567890123456789012345678901234567890123456789012345678901234',
    'ascii',
  );

  it('HOTP matches RFC 4226 Appendix D', () => {
    const expected = ['755224', '287082', '359152', '969429', '338314', '254676', '287922', '162583', '399871', '520489'];
    expected.forEach((code, counter) => expect(hotp(SHA1, counter)).toBe(code));
  });

  it.each([
    [59, '94287082', '46119246', '90693936'],
    [1111111109, '07081804', '68084774', '25091201'],
    [1111111111, '14050471', '67062674', '99943326'],
    [1234567890, '89005924', '91819424', '93441116'],
    [2000000000, '69279037', '90698825', '38618901'],
    [20000000000, '65353130', '77737706', '47863826'],
  ])('TOTP at T=%i matches RFC 6238 Appendix B', (t, sha1, sha256, sha512) => {
    expect(totp(SHA1, t * 1000, 8, 'sha1')).toBe(sha1);
    expect(totp(SHA256, t * 1000, 8, 'sha256')).toBe(sha256);
    expect(totp(SHA512, t * 1000, 8, 'sha512')).toBe(sha512);
  });

  it('accepts +-1 step and rejects +-2 steps, returning the matched step', () => {
    const now = 1_700_000_000_000;
    const step = Math.floor(now / 30000);
    expect(verifyTotp(SHA1, totp(SHA1, now), now)).toBe(step);
    expect(verifyTotp(SHA1, totp(SHA1, now - 30000), now)).toBe(step - 1);
    expect(verifyTotp(SHA1, totp(SHA1, now + 30000), now)).toBe(step + 1);
    expect(verifyTotp(SHA1, totp(SHA1, now - 60000), now)).toBeNull();
    expect(verifyTotp(SHA1, totp(SHA1, now + 60000), now)).toBeNull();
    expect(verifyTotp(SHA1, 'abcdef', now)).toBeNull();
    expect(verifyTotp(SHA1, '12345', now)).toBeNull();
  });

  it('base32 round-trips (RFC 4648 vector) and builds an otpauth URI', () => {
    expect(base32Encode(Buffer.from('foobar'))).toBe('MZXW6YTBOI');
    expect(base32Decode('MZXW6YTBOI').toString()).toBe('foobar');
    const uri = otpauthUri('MZXW6YTBOI', 'synthetic@example.test');
    expect(uri).toBe(
      'otpauth://totp/homeDX%3Asynthetic%40example.test?secret=MZXW6YTBOI&issuer=homeDX&algorithm=SHA1&digits=6&period=30',
    );
  });

  describe('AES-256-GCM secret box and env', () => {
    const saved = { ...process.env };
    afterEach(() => {
      process.env = { ...saved };
    });

    it('encrypts with a random IV, decrypts, and detects tampering', () => {
      process.env.MFA_ENCRYPTION_KEY = 'a'.repeat(64);
      const a = encryptSecret(SHA1, 'user-a');
      const b = encryptSecret(SHA1, 'user-a');
      expect(a).not.toBe(b);
      expect(a).not.toContain(SHA1.toString('base64url'));
      expect(decryptSecret(a, 'user-a').plaintext.equals(SHA1)).toBe(true);
      const parts = a.split(':');
      parts[4] = Buffer.from('tampered-ciphertext').toString('base64url');
      expect(() => decryptSecret(parts.join(':'), 'user-a')).toThrow();
    });

    it('binds the ciphertext to its owner (AAD) and pins a 16-byte tag', () => {
      process.env.MFA_ENCRYPTION_KEY = 'a'.repeat(64);
      const a = encryptSecret(SHA1, 'user-a');
      expect(() => decryptSecret(a, 'user-b')).toThrow();
      const parts = a.split(':');
      expect(Buffer.from(parts[3], 'base64url').length).toBe(16);
      parts[3] = Buffer.from(parts[3], 'base64url').subarray(0, 12).toString('base64url');
      expect(() => decryptSecret(parts.join(':'), 'user-a')).toThrow(/tag length/);
    });

    it('rotates keys: previous key still decrypts and asks for re-encryption', () => {
      process.env.MFA_ENCRYPTION_KEY = 'a'.repeat(64);
      const old = encryptSecret(SHA1, 'user-a');
      process.env.MFA_ENCRYPTION_KEY = 'b'.repeat(64);
      expect(() => decryptSecret(old, 'user-a')).toThrow(/key id unknown/);
      process.env.MFA_ENCRYPTION_KEY_PREVIOUS = 'a'.repeat(64);
      const result = decryptSecret(old, 'user-a');
      expect(result.plaintext.equals(SHA1)).toBe(true);
      expect(result.needsReencrypt).toBe(true);
      expect(decryptSecret(encryptSecret(SHA1, 'user-a'), 'user-a').needsReencrypt).toBe(false);
    });

    it('requires an explicit key outside development/test and validates its format', () => {
      delete process.env.MFA_ENCRYPTION_KEY;
      for (const env of ['production', 'staging', '']) {
        process.env.NODE_ENV = env;
        expect(() => getMfaEncryptionKeys()).toThrow(/MFA_ENCRYPTION_KEY is required/);
      }
      process.env.NODE_ENV = 'development';
      expect(getMfaEncryptionKeys().current.key.length).toBe(32);
      process.env.NODE_ENV = 'production';
      process.env.MFA_ENCRYPTION_KEY = 'too-short';
      expect(() => getMfaEncryptionKeys()).toThrow(/32 random bytes/);
      process.env.MFA_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
      expect(getMfaEncryptionKeys().current.key.length).toBe(32);
    });

    it('legacy sessions end at LEGACY_SESSIONS_UNTIL (default 2027-03-31, "off")', () => {
      delete process.env.LEGACY_SESSIONS_UNTIL;
      expect(legacySessionsAllowed(new Date('2027-03-30T23:59:59Z'))).toBe(true);
      expect(legacySessionsAllowed(new Date('2027-03-31T00:00:00Z'))).toBe(false);
      process.env.LEGACY_SESSIONS_UNTIL = 'off';
      expect(legacySessionsAllowed(new Date('2026-01-01T00:00:00Z'))).toBe(false);
      process.env.LEGACY_SESSIONS_UNTIL = '31.03.2027';
      expect(() => getLegacySessionsUntil()).toThrow(/LEGACY_SESSIONS_UNTIL/);
    });

    it('parses MFA_REQUIRED_ROLES (default ADMIN, none, invalid role)', () => {
      delete process.env.MFA_REQUIRED_ROLES;
      expect(getMfaRequiredRoles()).toEqual(['ADMIN']);
      process.env.MFA_REQUIRED_ROLES = 'admin, DOCTOR';
      expect(getMfaRequiredRoles()).toEqual(['ADMIN', 'DOCTOR']);
      process.env.MFA_REQUIRED_ROLES = 'none';
      expect(getMfaRequiredRoles()).toEqual([]);
      process.env.MFA_REQUIRED_ROLES = 'USER';
      expect(() => getMfaRequiredRoles()).toThrow(/MFA_REQUIRED_ROLES/);
    });
  });
});

describe('Cookie flags and operator CLI arguments', () => {
  const saved = { NODE_ENV: process.env.NODE_ENV, COOKIE_SECURE: process.env.COOKIE_SECURE };
  afterEach(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('auth cookies are Secure + SameSite=Strict unless development/test or COOKIE_SECURE=false', () => {
    delete process.env.COOKIE_SECURE;
    for (const env of ['production', 'staging', '']) {
      process.env.NODE_ENV = env;
      expect(getRefreshCookieOptions()).toMatchObject({ secure: true, sameSite: 'strict', httpOnly: true });
    }
    process.env.NODE_ENV = 'test';
    expect(getRefreshCookieOptions()).toMatchObject({ secure: false, sameSite: 'lax' });
    process.env.COOKIE_SECURE = 'true';
    expect(getRefreshCookieOptions()).toMatchObject({ secure: true, sameSite: 'strict' });
    process.env.NODE_ENV = 'production';
    process.env.COOKIE_SECURE = 'false';
    expect(getRefreshCookieOptions()).toMatchObject({ secure: false, sameSite: 'lax' });
    process.env.COOKIE_SECURE = 'yes';
    expect(() => getRefreshCookieOptions()).toThrow(/COOKIE_SECURE/);
  });

  it('warns at startup when COOKIE_SECURE=false in production', () => {
    process.env.NODE_ENV = 'production';
    process.env.COOKIE_SECURE = 'false';
    expect(cookieSecurityWarning()).toMatch(/COOKIE_SECURE=false with NODE_ENV=production/);
    process.env.COOKIE_SECURE = 'true';
    expect(cookieSecurityWarning()).toBeNull();
    process.env.NODE_ENV = 'test';
    process.env.COOKIE_SECURE = 'false';
    expect(cookieSecurityWarning()).toBeNull();
  });

  it('cookies never outlive the session family', () => {
    process.env.NODE_ENV = 'test';
    delete process.env.COOKIE_SECURE;
    const inTwoHours = new Date(Date.now() + 2 * 3600_000);
    const maxAge = getRefreshCookieOptions(inTwoHours).maxAge as number;
    expect(maxAge).toBeLessThanOrEqual(2 * 3600_000);
    expect(maxAge).toBeGreaterThan(2 * 3600_000 - 60_000);
    expect(getRefreshCookieOptions(new Date(Date.now() - 1000)).maxAge).toBe(0);
  });

  it('mfa:reset arguments: every flag needs a value', () => {
    const names = ['email', 'operator', 'reference'] as const;
    expect(readCliArgs(['node', 's', '--email', 'a@example.test', '--operator', 'Op', '--reference', 'T-1'], names)).toEqual({
      email: 'a@example.test',
      operator: 'Op',
      reference: 'T-1',
    });
    expect(() => readCliArgs(['--email', '--operator', 'Op', '--reference', 'T-1'], names)).toThrow(/value for --email/);
    expect(() => readCliArgs(['--email', 'a@example.test', '--operator', 'Op', '--reference'], names)).toThrow(/value for --reference/);
    expect(() => readCliArgs(['--email', 'a@example.test', '--reference', 'T-1'], names)).toThrow(/Missing --operator/);
  });
});
