/**
 * Unit-style coverage for MobileCertificateService.issueForRapidTest —
 * previously untested (see docs/regulatory/gap-assessment.md §3). Named
 * `.e2e-spec.ts` to match this repo's `test:e2e` jest config (see
 * jest-e2e.json), consistent with the "CubeService metadata parsing"
 * block in submit-cube-data.e2e-spec.ts.
 *
 * `pdfkit` and `fs` are mocked because this test instantiates the service
 * directly (outside Nest's runtime/module resolution), and `pdfkit`'s
 * default export does not interop cleanly with ts-jest in that context —
 * the same reason `MobileCertificateService` is always fully mocked via
 * `useValue` in the other e2e specs rather than exercised for real.
 *
 * ts-jest does not hoist `jest.mock()` above imports (that's a Babel-only
 * behavior), so these calls must appear before the import they affect.
 */
jest.mock('fs', () => ({
  mkdirSync: jest.fn(),
  writeFileSync: jest.fn(),
  existsSync: jest.fn(() => false),
  readFileSync: jest.fn(),
}));

jest.mock('pdfkit', () => {
  const MockPdf = jest.fn().mockImplementation(() => {
    const handlers: Record<string, (arg?: unknown) => void> = {};
    const doc = {
      on: jest.fn((event: string, cb: (arg?: unknown) => void) => {
        handlers[event] = cb;
        return doc;
      }),
      fontSize: jest.fn(() => doc),
      text: jest.fn(() => doc),
      moveDown: jest.fn(() => doc),
      end: jest.fn(() => {
        handlers['data']?.(Buffer.from('fake-pdf'));
        handlers['end']?.();
      }),
    };
    return doc;
  });
  return { __esModule: true, default: MockPdf };
});

import { MobileCertificateService } from '../src/services/mobile-certificate.service';

function createPrismaMock(rapidTest: Record<string, unknown> | null) {
  const certificates: Record<string, unknown>[] = [];
  return {
    rapidTest: {
      findUnique: jest.fn(async () => rapidTest),
    },
    certificate: {
      findFirst: jest.fn(async () => certificates[0] ?? null),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const cert = { id: `cert-${certificates.length + 1}`, ...data };
        certificates.push(cert);
        return cert;
      }),
      update: jest.fn(
        async ({
          where,
          data,
        }: {
          where: { id: string };
          data: Record<string, unknown>;
        }) => {
          const idx = certificates.findIndex((c) => c.id === where.id);
          certificates[idx] = { ...certificates[idx], ...data };
          return certificates[idx];
        },
      ),
    },
    _certificates: certificates,
  };
}

function baseRapidTest(overrides: Record<string, unknown> = {}) {
  return {
    id: 'rt-1',
    userId: 'user-1',
    status: 'COMPLETED',
    testTypeId: 'rheumacheck',
    result: 'POSITIVE',
    user: { firstName: 'Test', lastName: 'User' },
    ...overrides,
  };
}

describe('MobileCertificateService.issueForRapidTest — result gate', () => {
  it('issues a certificate for a POSITIVE result', async () => {
    const prisma = createPrismaMock(baseRapidTest({ result: 'POSITIVE' }));
    const auditLogService = { create: jest.fn(async () => ({})) };
    const service = new MobileCertificateService(prisma as never, auditLogService as never);

    const cert = await service.issueForRapidTest('rt-1');

    expect(cert).not.toBeNull();
    expect(prisma.certificate.create).toHaveBeenCalledTimes(1);
    expect(auditLogService.create).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'CREATE', entityType: 'CERTIFICATE' }),
    );
  });

  it('issues a certificate for a NEGATIVE result', async () => {
    const prisma = createPrismaMock(baseRapidTest({ result: 'NEGATIVE' }));
    const auditLogService = { create: jest.fn(async () => ({})) };
    const service = new MobileCertificateService(prisma as never, auditLogService as never);

    const cert = await service.issueForRapidTest('rt-1');

    expect(cert).not.toBeNull();
    expect(prisma.certificate.create).toHaveBeenCalledTimes(1);
  });

  it('does NOT issue a certificate for an INVALID result', async () => {
    const prisma = createPrismaMock(baseRapidTest({ result: 'INVALID' }));
    const auditLogService = { create: jest.fn(async () => ({})) };
    const service = new MobileCertificateService(prisma as never, auditLogService as never);

    const cert = await service.issueForRapidTest('rt-1');

    expect(cert).toBeNull();
    expect(prisma.certificate.create).not.toHaveBeenCalled();
    expect(auditLogService.create).not.toHaveBeenCalled();
  });

  it('does NOT issue a certificate for an INCONCLUSIVE result', async () => {
    const prisma = createPrismaMock(baseRapidTest({ result: 'INCONCLUSIVE' }));
    const auditLogService = { create: jest.fn(async () => ({})) };
    const service = new MobileCertificateService(prisma as never, auditLogService as never);

    const cert = await service.issueForRapidTest('rt-1');

    expect(cert).toBeNull();
    expect(prisma.certificate.create).not.toHaveBeenCalled();
  });

  it('does NOT issue a certificate when result is unset', async () => {
    const prisma = createPrismaMock(baseRapidTest({ result: null }));
    const auditLogService = { create: jest.fn(async () => ({})) };
    const service = new MobileCertificateService(prisma as never, auditLogService as never);

    const cert = await service.issueForRapidTest('rt-1');

    expect(cert).toBeNull();
    expect(prisma.certificate.create).not.toHaveBeenCalled();
  });

  it('does NOT issue a certificate when the RapidTest is not COMPLETED', async () => {
    const prisma = createPrismaMock(baseRapidTest({ status: 'IN_PROGRESS' }));
    const auditLogService = { create: jest.fn(async () => ({})) };
    const service = new MobileCertificateService(prisma as never, auditLogService as never);

    const cert = await service.issueForRapidTest('rt-1');

    expect(cert).toBeNull();
    expect(prisma.certificate.create).not.toHaveBeenCalled();
  });

  it('is idempotent: does not create a second certificate if one already exists', async () => {
    const prisma = createPrismaMock(baseRapidTest({ result: 'POSITIVE' }));
    const auditLogService = { create: jest.fn(async () => ({})) };
    const service = new MobileCertificateService(prisma as never, auditLogService as never);

    await service.issueForRapidTest('rt-1');
    await service.issueForRapidTest('rt-1');

    expect(prisma.certificate.create).toHaveBeenCalledTimes(1);
  });

  it('audit logging failure does not prevent certificate issuance', async () => {
    const prisma = createPrismaMock(baseRapidTest({ result: 'POSITIVE' }));
    const auditLogService = {
      create: jest.fn(async () => {
        throw new Error('audit db unavailable');
      }),
    };
    const service = new MobileCertificateService(prisma as never, auditLogService as never);

    const cert = await service.issueForRapidTest('rt-1');

    expect(cert).not.toBeNull();
  });
});

/**
 * Certificate PDF wording (IEC 62366-1, see CHANGELOG "regulated result UX").
 * The stored validUntil is not enforced anywhere, so the PDF must not print a
 * validity line that could be read as clinical validity of the result. Both
 * the issue path and the regeneration path (getPdfBufferForUser, used when no
 * cached file exists) go through buildPdfBuffer; both are covered.
 */
describe('MobileCertificateService PDF content', () => {
  function lastPdfTextLines(): string[] {
    const MockPdf = (jest.requireMock('pdfkit') as { default: jest.Mock }).default;
    const doc = MockPdf.mock.results[MockPdf.mock.results.length - 1].value as {
      text: jest.Mock;
    };
    return doc.text.mock.calls.map((call: unknown[]) => String(call[0]));
  }

  function expectNoValidityLine(lines: string[], validUntil: Date) {
    const untilDate = validUntil.toISOString().slice(0, 10);
    expect(lines.some((l) => l.startsWith('Issued: '))).toBe(true);
    expect(lines.some((l) => l.startsWith('Result: '))).toBe(true);
    for (const line of lines) {
      expect(line.startsWith('Valid until')).toBe(false);
      expect(line.startsWith('Gültig bis')).toBe(false);
      expect(line).not.toContain(untilDate);
    }
  }

  it('issue path: prints the issue date and no validity line', async () => {
    const prisma = createPrismaMock(baseRapidTest({ result: 'NEGATIVE' }));
    const auditLogService = { create: jest.fn(async () => ({})) };
    const service = new MobileCertificateService(prisma as never, auditLogService as never);

    await service.issueForRapidTest('rt-1');

    const created = prisma.certificate.create.mock.calls[0][0] as { data: { validUntil: Date } };
    expectNoValidityLine(lastPdfTextLines(), created.data.validUntil);
  });

  it('regeneration path (getPdfBufferForUser, no cached file): no validity line', async () => {
    const certificate = {
      id: 'cert-9',
      userId: 'user-1',
      certificateNumber: 'HDX-TEST-9',
      issuedAt: new Date('2026-01-15T10:00:00.000Z'),
      validUntil: new Date('2026-07-14T10:00:00.000Z'),
      pdfUrl: 'certificates/cert-9.pdf', // fs.existsSync is mocked to false
      user: { firstName: 'Test', lastName: 'User' },
      rapidTest: { testTypeId: 'rheumacheck', result: 'POSITIVE', user: undefined },
    };
    const prisma = { certificate: { findUnique: jest.fn(async () => certificate) } };
    const service = new MobileCertificateService(prisma as never, { create: jest.fn() } as never);

    const buffer = await service.getPdfBufferForUser('user-1', 'cert-9');

    expect(Buffer.isBuffer(buffer)).toBe(true);
    expectNoValidityLine(lastPdfTextLines(), certificate.validUntil);
  });
});
