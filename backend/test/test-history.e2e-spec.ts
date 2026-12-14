import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/services/prisma.service';
import { encodeTestHistoryCursor } from '../src/utils/test-history-cursor.util';
import { bootstrapTestApp } from './test-app';

const TEST_JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-for-e2e';
const API = '/gg-homedx-json/gg-api/v1';
const ENDPOINT = `${API}/get-test-history`;

// Synthetic users and results only.
const OWNER_ID = 'history-e2e-owner';
const OTHER_ID = 'history-e2e-other';
const EMPTY_ID = 'history-e2e-empty';
const KIT_SERIAL = 'HISTORY-E2E-KIT';

const ITEM_KEYS = ['id', 'result', 'resultData', 'status', 'testDate', 'testTypeId'];

describe('POST /get-test-history (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let ownerToken: string;
  let otherToken: string;
  let emptyToken: string;
  /** Owner's test ids in the expected order (testDate desc, id desc). */
  let expectedOrder: string[];

  const post = (token: string, body: Record<string, unknown>) =>
    request(app.getHttpServer())
      .post(ENDPOINT)
      .set('Authorization', `Bearer ${token}`)
      .send(body);

  async function cleanup() {
    await prisma.rapidTest.deleteMany({
      where: { userId: { in: [OWNER_ID, OTHER_ID, EMPTY_ID] } },
    });
    await prisma.testKit.deleteMany({ where: { serialNumber: KIT_SERIAL } });
    await prisma.user.deleteMany({ where: { id: { in: [OWNER_ID, OTHER_ID, EMPTY_ID] } } });
  }

  beforeAll(async () => {
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication({ rawBody: true });
    bootstrapTestApp(app);
    await app.init();

    prisma = moduleFixture.get(PrismaService);
    await cleanup();
    for (const id of [OWNER_ID, OTHER_ID, EMPTY_ID]) {
      await prisma.user.create({
        data: {
          id,
          email: `${id}@homedx.local`,
          password: 'not-a-real-hash',
          firstName: 'History',
          lastName: 'Tester',
        },
      });
    }
    const kit = await prisma.testKit.create({
      data: {
        serialNumber: KIT_SERIAL,
        type: 'COVID_19',
        manufacturer: 'HomeDX',
        model: 'E2E',
        batchNumber: 'E2E',
        expirationDate: new Date('2030-01-01T00:00:00.000Z'),
        // Not AVAILABLE: other suites running in parallel pick any AVAILABLE
        // kit for new tests, which would block deleting this one.
        status: 'USED',
      },
    });

    // Owner tests. Effective date = COALESCE(testDate, createdAt); testDate
    // deliberately differs from createdAt on most rows so that ordering by
    // createdAt would give a different (wrong) order.
    // Non-zero milliseconds: ties at .123 with neighbours 1 ms either side.
    const tie = new Date('2026-06-01T10:00:00.123Z');
    const d = (iso: string) => new Date(iso);
    const owner = [
      // Four rows share one effective date but have different createdAt:
      // page boundaries inside this group must break ties by id only.
      { id: 'hist-t-a', createdAt: d('2026-05-01T00:00:00.000Z'), testDate: tie, status: 'COMPLETED', result: 'POSITIVE' },
      { id: 'hist-t-b', createdAt: d('2026-08-15T00:00:00.000Z'), testDate: tie, status: 'COMPLETED', result: 'NEGATIVE' },
      { id: 'hist-t-c', createdAt: d('2026-03-01T00:00:00.000Z'), testDate: tie, status: 'COMPLETED', result: 'INVALID' },
      { id: 'hist-t-d', createdAt: tie, testDate: tie, status: 'COMPLETED', result: 'INCONCLUSIVE' },
      { id: 'hist-ms-next', createdAt: d('2026-04-01T00:00:00.000Z'), testDate: d('2026-06-01T10:00:00.124Z'), status: 'COMPLETED', result: 'NEGATIVE' },
      { id: 'hist-ms-prev', createdAt: d('2026-08-01T00:00:00.999Z'), testDate: d('2026-06-01T10:00:00.122Z'), status: 'COMPLETED', result: 'NEGATIVE' },
      // Newest createdAt of all, but measured long ago: belongs near the end.
      { id: 'hist-old', createdAt: d('2026-08-20T00:00:00.000Z'), testDate: d('2026-02-01T08:00:00.000Z'), status: 'COMPLETED', result: 'NEGATIVE' },
      // testDate == createdAt (what the COALESCE fallback would yield).
      { id: 'hist-new1', createdAt: d('2026-07-01T09:00:00.000Z'), testDate: d('2026-07-01T09:00:00.000Z'), status: 'IN_PROGRESS', result: null },
      { id: 'hist-new2', createdAt: d('2026-07-02T09:00:00.000Z'), testDate: d('2026-07-03T09:00:00.000Z'), status: 'COMPLETED', result: null },
      // Pending test created first; a later Cube measurement gives it a newer testDate.
      { id: 'hist-p-late', createdAt: d('2026-01-01T08:00:00.000Z'), testDate: d('2026-01-01T08:00:00.000Z'), status: 'PENDING', result: null },
    ] as const;
    for (const t of owner) {
      await prisma.rapidTest.create({
        data: {
          id: t.id,
          userId: OWNER_ID,
          testKitId: kit.id,
          testTypeId: 'crp',
          testDate: t.testDate,
          createdAt: t.createdAt,
          status: t.status,
          result: t.result,
          cubeResultData: [{ name: 'CRP', value: '1', unit: 'mg/L', class: 'NEGATIVE' }],
          photoUrl: 'photos/synthetic.jpeg',
          identityCard1Url: 'identification/synthetic.jpeg',
          deviceSerial: 'SN-SYNTHETIC',
          cubeRawData: [1, 2, 3],
        },
      });
    }
    // Other user's tests interleave in time with the owner's.
    for (const [i, createdAt] of [tie, new Date('2026-07-01T12:00:00.000Z')].entries()) {
      await prisma.rapidTest.create({
        data: {
          id: `hist-other-${i}`,
          userId: OTHER_ID,
          testKitId: kit.id,
          testTypeId: 'vitamind',
          testDate: createdAt,
          createdAt,
          status: 'COMPLETED',
          result: 'POSITIVE',
        },
      });
    }
    expectedOrder = [
      'hist-new2',
      'hist-new1',
      'hist-ms-next',
      'hist-t-d',
      'hist-t-c',
      'hist-t-b',
      'hist-t-a',
      'hist-ms-prev',
      'hist-old',
      'hist-p-late',
    ];

    const jwt = moduleFixture.get(JwtService);
    ownerToken = jwt.sign({ sub: OWNER_ID, email: `${OWNER_ID}@homedx.local` });
    otherToken = jwt.sign({ sub: OTHER_ID, email: `${OTHER_ID}@homedx.local` });
    emptyToken = jwt.sign({ sub: EMPTY_ID, email: `${EMPTY_ID}@homedx.local` });
  });

  afterAll(async () => {
    if (prisma) await cleanup();
    await app?.close();
  });

  async function collectAll(token: string, limit: number) {
    const ids: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 20; page++) {
      const res = await post(token, { limit, ...(cursor ? { cursor } : {}) });
      expect(res.body.success).toBe(true);
      expect(res.body.tests.length).toBeLessThanOrEqual(limit);
      ids.push(...res.body.tests.map((t: { id: string }) => t.id));
      if (!res.body.nextCursor) return ids;
      cursor = res.body.nextCursor;
    }
    throw new Error('pagination did not terminate');
  }

  it('requires authentication', async () => {
    await request(app.getHttpServer()).post(ENDPOINT).send({}).expect(401);
  });

  it('returns newest first by (COALESCE(testDate, createdAt), id), not by createdAt', async () => {
    const res = await post(ownerToken, {});
    expect(res.body.success).toBe(true);
    expect(res.body.tests.map((t: { id: string }) => t.id)).toEqual(expectedOrder);
    expect(res.body.nextCursor).toBeNull();
    const byCreatedAt = await prisma.rapidTest.findMany({
      where: { userId: OWNER_ID },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { id: true },
    });
    expect(byCreatedAt.map((r) => r.id)).not.toEqual(expectedOrder);
  });

  it('testDate is NOT NULL in the schema, so the COALESCE fallback cannot be hit by inserted rows', async () => {
    const cols = await prisma.$queryRaw<{ is_nullable: string }[]>`
      SELECT is_nullable FROM information_schema.columns
       WHERE table_name = 'RapidTest' AND column_name = 'testDate'`;
    expect(cols).toEqual([{ is_nullable: 'NO' }]);
  });

  it('first page matches get-last-test order (item 0 and the date sequence)', async () => {
    const last = await request(app.getHttpServer())
      .post(`${API}/get-last-test`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({});
    const history = await post(ownerToken, { limit: 50 });
    expect(history.body.tests[0]).toEqual(last.body.lastTests[0]);
    // get-last-test now orders ties by id desc too, so the full order matches.
    expect(history.body.tests.map((t: { id: string }) => t.id)).toEqual(
      last.body.lastTests.map((t: { id: string }) => t.id),
    );
    expect(history.body.tests.map((t: { testDate: number }) => t.testDate)).toEqual(
      last.body.lastTests.map((t: { testDate: number }) => t.testDate),
    );
  });

  it('a pending test that later gets a newer testDate moves to the top, as in get-last-test', async () => {
    const before = await post(ownerToken, { limit: 50 });
    expect(before.body.tests.at(-1).id).toBe('hist-p-late');
    await prisma.rapidTest.update({
      where: { id: 'hist-p-late' },
      data: { testDate: new Date('2026-09-01T12:00:00.000Z'), status: 'COMPLETED', result: 'NEGATIVE' },
    });
    try {
      const after = await post(ownerToken, { limit: 2 });
      expect(after.body.tests[0].id).toBe('hist-p-late');
      expect(after.body.tests[0].testDate).toBe(new Date('2026-09-01T12:00:00.000Z').getTime());
      const last = await request(app.getHttpServer())
        .post(`${API}/get-last-test`)
        .set('Authorization', `Bearer ${ownerToken}`)
        .send({});
      expect(last.body.lastTests[0].id).toBe('hist-p-late');
      const all = await collectAll(ownerToken, 3);
      expect(all).toEqual(['hist-p-late', ...expectedOrder.filter((id) => id !== 'hist-p-late')]);
    } finally {
      await prisma.rapidTest.update({
        where: { id: 'hist-p-late' },
        data: { testDate: new Date('2026-01-01T08:00:00.000Z'), status: 'PENDING', result: null },
      });
    }
  });

  it('returns the get-last-test item shape and no extra fields (no media, ID or raw data)', async () => {
    const res = await post(ownerToken, { limit: 50 });
    for (const item of res.body.tests) {
      expect(Object.keys(item).sort()).toEqual(ITEM_KEYS);
    }
    const body = JSON.stringify(res.body);
    expect(body).not.toContain('synthetic.jpeg');
    expect(body).not.toContain('SN-SYNTHETIC');
    expect(body).not.toContain(OWNER_ID);
  });

  it('returns the same item values as get-last-test', async () => {
    const last = await request(app.getHttpServer())
      .post(`${API}/get-last-test`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({});
    const history = await post(ownerToken, { limit: 50 });
    const byId = (items: { id: string }[]) =>
      Object.fromEntries(items.map((i) => [i.id, i]));
    expect(byId(history.body.tests)).toEqual(byId(last.body.lastTests));
    const tA = history.body.tests.find((t: { id: string }) => t.id === 'hist-t-a');
    expect(tA).toEqual({
      id: 'hist-t-a',
      testTypeId: 'crp',
      result: 'POSITIVE',
      status: 'COMPLETED',
      testDate: new Date('2026-06-01T10:00:00.123Z').getTime(),
      resultData: [{ name: 'CRP', value: '1', unit: 'mg/L', class: 'NEGATIVE' }],
    });
    const pending = history.body.tests.find((t: { id: string }) => t.id === 'hist-p-late');
    expect(pending.result).toBeNull();
    expect(pending.status).toBe('PENDING');
  });

  it.each([1, 2, 3, 4, 5, 7])('cursor pages of %i cover every test exactly once in order', async (limit) => {
    const ids = await collectAll(ownerToken, limit);
    expect(ids).toEqual(expectedOrder);
  });

  it('continues correctly when page boundaries fall inside equal effective dates', async () => {
    const ids = (res: { body: { tests: { id: string }[] } }) => res.body.tests.map((t) => t.id);
    const first = await post(ownerToken, { limit: 3 });
    expect(ids(first)).toEqual(['hist-new2', 'hist-new1', 'hist-ms-next']);
    // Boundary after the first .123 row, then inside the .123 group.
    const second = await post(ownerToken, { limit: 2, cursor: first.body.nextCursor });
    expect(ids(second)).toEqual(['hist-t-d', 'hist-t-c']);
    const third = await post(ownerToken, { limit: 2, cursor: second.body.nextCursor });
    expect(ids(third)).toEqual(['hist-t-b', 'hist-t-a']);
    const fourth = await post(ownerToken, { limit: 2, cursor: third.body.nextCursor });
    expect(ids(fourth)).toEqual(['hist-ms-prev', 'hist-old']);
  });

  it('is stable when a newer test is inserted between page requests', async () => {
    const first = await post(ownerToken, { limit: 2 });
    await prisma.rapidTest.create({
      data: {
        id: 'hist-inserted',
        userId: OWNER_ID,
        testKitId: (await prisma.testKit.findUniqueOrThrow({ where: { serialNumber: KIT_SERIAL } })).id,
        testTypeId: 'crp',
        testDate: new Date('2026-08-01T00:00:00.000Z'),
        createdAt: new Date('2026-08-01T00:00:00.000Z'),
        status: 'PENDING',
      },
    });
    try {
        const second = await post(ownerToken, { limit: 2, cursor: first.body.nextCursor });
      expect(second.body.tests.map((t: { id: string }) => t.id)).toEqual(['hist-ms-next', 'hist-t-d']);
    } finally {
      await prisma.rapidTest.delete({ where: { id: 'hist-inserted' } });
    }
  });

  it('never returns other users tests', async () => {
    const ownerIds = await collectAll(ownerToken, 2);
    expect(ownerIds.some((id) => id.startsWith('hist-other'))).toBe(false);
    const otherIds = await collectAll(otherToken, 1);
    expect(otherIds).toEqual(['hist-other-1', 'hist-other-0']);
  });

  it('a cursor taken from another user does not expose that user\'s tests', async () => {
    const ownerPage = await post(ownerToken, { limit: 2 });
    const res = await post(otherToken, { limit: 50, cursor: ownerPage.body.nextCursor });
    expect(res.body.success).toBe(true);
    for (const t of res.body.tests) expect(t.id.startsWith('hist-other')).toBe(true);
  });

  it('returns an empty page for a user without tests', async () => {
    const res = await post(emptyToken, {});
    expect(res.body).toEqual({ success: true, tests: [], nextCursor: null });
  });

  it('accepts limit bounds 1 and 50', async () => {
    const one = await post(ownerToken, { limit: 1 });
    expect(one.body.success).toBe(true);
    expect(one.body.tests).toHaveLength(1);
    expect(typeof one.body.nextCursor).toBe('string');
    const fifty = await post(ownerToken, { limit: 50 });
    expect(fifty.body.success).toBe(true);
    expect(fifty.body.tests).toHaveLength(expectedOrder.length);
  });

  it.each([0, -1, 51, 1000, 2.5, '10', true])('rejects limit %p', async (limit) => {
    const res = await post(ownerToken, { limit });
    expect(res.body.success).toBe(false);
    expect(res.body.error).toBe('Invalid request');
    expect(res.body.tests).toBeUndefined();
  });

  it('rejects unknown body fields', async () => {
    const res = await post(ownerToken, { userId: OTHER_ID });
    expect(res.body.success).toBe(false);
    expect(res.body.tests).toBeUndefined();
  });

  it.each([
    ['not base64url', 'abc$%'],
    ['empty', ''],
    ['not JSON', Buffer.from('hello').toString('base64url')],
    ['old createdAt cursor (v1)', Buffer.from(JSON.stringify({ v: 1, c: '2026-06-01T10:00:00.000Z', i: 'x' })).toString('base64url')],
    ['bad date', Buffer.from(JSON.stringify({ v: 2, d: 'yesterday', i: 'x' })).toString('base64url')],
    ['missing id', Buffer.from(JSON.stringify({ v: 2, d: '2026-06-01T10:00:00.000Z' })).toString('base64url')],
    ['non-string id', Buffer.from(JSON.stringify({ v: 2, d: '2026-06-01T10:00:00.000Z', i: 5 })).toString('base64url')],
    ['too long', 'a'.repeat(300)],
    ['year 10000', Buffer.from(JSON.stringify({ v: 2, d: '+010000-01-01T00:00:00.000Z', i: 'x' })).toString('base64url')],
    ['year 0000', Buffer.from(JSON.stringify({ v: 2, d: '0000-01-01T00:00:00.000Z', i: 'x' })).toString('base64url')],
    ['negative year', Buffer.from(JSON.stringify({ v: 2, d: '-000001-01-01T00:00:00.000Z', i: 'x' })).toString('base64url')],
    ['id with quote', Buffer.from(JSON.stringify({ v: 2, d: '2026-06-01T10:00:00.000Z', i: "x' OR '1'='1" })).toString('base64url')],
    ['id with space', Buffer.from(JSON.stringify({ v: 2, d: '2026-06-01T10:00:00.000Z', i: 'a b' })).toString('base64url')],
  ])('rejects an invalid cursor (%s)', async (_label, cursor) => {
    const res = await post(ownerToken, { cursor });
    expect(res.body.success).toBe(false);
    expect(res.body.error).toBe('Invalid request');
    expect(res.body.tests).toBeUndefined();
  });

  it('accepts boundary years 0001 and 9999', async () => {
    for (const d of ['0001-01-01T00:00:00.000Z', '9999-12-31T23:59:59.999Z']) {
      const cursor = Buffer.from(JSON.stringify({ v: 2, d, i: 'zzz' })).toString('base64url');
      const res = await post(ownerToken, { limit: 50, cursor });
      expect(res.body.success).toBe(true);
    }
  });

  it('accepts a well-formed cursor it issued itself', async () => {
    const cursor = encodeTestHistoryCursor({
      effectiveDate: new Date('2026-06-01T10:00:00.123Z'),
      id: 'hist-t-b',
    });
    const res = await post(ownerToken, { cursor });
    expect(res.body.tests.map((t: { id: string }) => t.id)).toEqual([
      'hist-t-a',
      'hist-ms-prev',
      'hist-old',
      'hist-p-late',
    ]);
  });

  describe('POST /get-test-media-status', () => {
    const MEDIA = `${API}/get-test-media-status`;
    const media = (token: string, body: Record<string, unknown>) =>
      request(app.getHttpServer()).post(MEDIA).set('Authorization', `Bearer ${token}`).send(body);

    it('requires authentication', async () => {
      await request(app.getHttpServer()).post(MEDIA).send({ rapidTestId: 'hist-t-a' }).expect(401);
    });

    it('returns object names (no folders) for the owner', async () => {
      const res = await media(ownerToken, { rapidTestId: 'hist-t-a' });
      expect(res.body).toEqual({
        success: true,
        media: { photo: 'synthetic.jpeg', video: null, idFront: 'synthetic.jpeg', idBack: null },
      });
    });

    it("does not reveal another user's test", async () => {
      const res = await media(otherToken, { rapidTestId: 'hist-t-a' });
      expect(res.body).toEqual({ success: false, error: 'Rapid test not found' });
    });

    it('rejects a missing rapidTestId', async () => {
      const res = await media(ownerToken, {});
      expect(res.body.success).toBe(false);
      expect(res.body.error).toBe('Invalid request');
    });
  });
});
