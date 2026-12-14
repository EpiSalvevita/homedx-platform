import { EmailService } from '../src/services/email.service';

// Real nodemailer message building (v10) with jsonTransport instead of SMTP:
// no network. Every sent message is recorded for assertions.
const sent: Array<Record<string, any>> = [];
jest.mock('nodemailer', () => {
  const real = jest.requireActual('nodemailer');
  return {
    ...real,
    createTransport: () => {
      const transport = real.createTransport({ jsonTransport: true });
      const original = transport.sendMail.bind(transport);
      transport.sendMail = async (mail: unknown) => {
        const info = await original(mail);
        sent.push(JSON.parse(info.message));
        return info;
      };
      return transport;
    },
  };
});

describe('EmailService (nodemailer, jsonTransport)', () => {
  const OLD_ENV = process.env;

  beforeEach(() => {
    sent.length = 0;
    process.env = {
      ...OLD_ENV,
      NODE_ENV: 'test',
      SMTP_HOST: 'smtp.invalid',
      SMTP_USER: 'user',
      SMTP_PASS: 'pass',
      SMTP_FROM: 'noreply@example.test',
      FRONTEND_URL: 'https://app.example.test',
    };
  });

  afterAll(() => {
    process.env = OLD_ENV;
  });

  const token = 'a+b/c=d&e';
  const encoded = encodeURIComponent(token);

  it('is not configured without SMTP settings and sends nothing', async () => {
    delete process.env.SMTP_HOST;
    const service = new EmailService();
    expect(service.isConfigured()).toBe(false);
    const ok = await service.sendVerificationEmail({
      to: 'x@example.test',
      firstName: 'Test',
      token,
    });
    expect(ok).toBe(false);
    expect(sent).toHaveLength(0);
  });

  it('builds the verification mail with recipient, subject and encoded link', async () => {
    const service = new EmailService();
    const ok = await service.sendVerificationEmail({
      to: 'a@example.test',
      firstName: 'Test',
      token,
      lang: 'en',
    });
    expect(ok).toBe(true);
    expect(sent).toHaveLength(1);
    const mail = sent[0];
    expect(mail.to).toEqual([{ address: 'a@example.test', name: '' }]);
    expect(mail.from).toEqual({ address: 'noreply@example.test', name: '' });
    expect(mail.subject).toBe('Confirm your homeDX account');
    const link = `https://app.example.test/verify-email?token=${encoded}`;
    expect(mail.text).toContain(link);
    expect(mail.html).toContain(link.replace(/&/g, '&amp;'));
    expect(mail.text).not.toContain(token);
  });

  it('builds the password reset mail (German) with encoded link', async () => {
    const service = new EmailService();
    const ok = await service.sendPasswordResetEmail({
      to: 'b@example.test',
      firstName: 'Test',
      token,
      lang: 'de',
    });
    expect(ok).toBe(true);
    const mail = sent[0];
    expect(mail.to).toEqual([{ address: 'b@example.test', name: '' }]);
    expect(mail.subject).toBe('homeDX-Passwort zurücksetzen');
    const link = `https://app.example.test/reset-password?token=${encoded}`;
    expect(mail.text).toContain(link);
    expect(mail.html).toContain(link.replace(/&/g, '&amp;'));
  });

  it('escapes HTML in firstName in the html part (no injection)', async () => {
    const service = new EmailService();
    const evil = '<script>alert(1)</script><img src=x onerror=y>';
    await service.sendVerificationEmail({
      to: 'a@example.test',
      firstName: evil,
      token: 't',
    });
    await service.sendPasswordResetEmail({
      to: 'a@example.test',
      firstName: evil,
      token: 't',
    });
    expect(sent).toHaveLength(2);
    for (const mail of sent) {
      expect(mail.html).not.toContain('<script>');
      expect(mail.html).not.toContain('<img src=x');
      expect(mail.html).toContain('&lt;script&gt;');
    }
  });

  it('returns false when the transport fails', async () => {
    const nodemailer = jest.requireMock('nodemailer');
    const spy = jest
      .spyOn(nodemailer, 'createTransport')
      .mockReturnValueOnce({ sendMail: async () => { throw new Error('smtp down'); } });
    const service = new EmailService();
    const ok = await service.sendPasswordResetEmail({
      to: 'a@example.test',
      firstName: 'Test',
      token: 't',
    });
    expect(ok).toBe(false);
    spy.mockRestore();
  });
});
