import { ForbiddenException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from './prisma.service';
import {
  decodeTestHistoryCursor,
  encodeTestHistoryCursor,
} from '../utils/test-history-cursor.util';

/** Columns needed to build a result item; no media, ID or raw Cube data. */
export interface TestHistoryRow {
  id: string;
  createdAt: Date;
  testDate: Date | null;
  effectiveDate: Date;
  testTypeId: string | null;
  status: string;
  result: string | null;
  notes: string | null;
  cubeResultData: unknown;
}

export interface MobileRapidTestSummary {
  id: string;
  testTypeId: string | null;
  status: string;
  result: string | null;
  agreementGiven: boolean;
  photoUrl: string | null;
  videoUrl: string | null;
  identityCard1Url: string | null;
  identityCard2Url: string | null;
  testDate: string;
}

@Injectable()
export class MobileTestService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * One page of the caller's own rapid tests, newest first by
   * (COALESCE(testDate, createdAt), id): the same order as get-last-test
   * (testDate ?? createdAt desc), with id as a deterministic tie-breaker.
   * Keyset pagination: stable under inserts and with equal dates.
   * Parameterised tagged-template SQL only (no $queryRawUnsafe).
   */
  async getTestHistoryPage(userId: string, limit: number, cursor?: string) {
    const after = cursor ? decodeTestHistoryCursor(cursor) : null;
    // Columns are timestamp(3) without time zone holding UTC (Prisma
    // convention); pass the cursor date as a UTC wall-clock string so the
    // comparison does not depend on the session time zone.
    const keyset = after
      ? Prisma.sql`AND (
          COALESCE("testDate", "createdAt") < ${toUtcTimestamp(after.effectiveDate)}::timestamp(3)
          OR (
            COALESCE("testDate", "createdAt") = ${toUtcTimestamp(after.effectiveDate)}::timestamp(3)
            AND "id" < ${after.id}
          )
        )`
      : Prisma.empty;
    const rows = await this.prisma.$queryRaw<TestHistoryRow[]>`
      SELECT "id",
             "createdAt",
             "testDate",
             COALESCE("testDate", "createdAt") AS "effectiveDate",
             "testTypeId",
             "status"::text AS "status",
             "result"::text AS "result",
             "notes",
             "cubeResultData"
        FROM "RapidTest"
       WHERE "userId" = ${userId}
       ${keyset}
       ORDER BY COALESCE("testDate", "createdAt") DESC, "id" DESC
       LIMIT ${limit + 1}::int`;
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];
    const nextCursor =
      hasMore && last
        ? encodeTestHistoryCursor({ effectiveDate: last.effectiveDate, id: last.id })
        : null;
    return { rows: page, nextCursor };
  }

  /** Object names of the media attached to the caller's own test. */
  async getMediaStatus(userId: string, rapidTestId: string) {
    const test = await this.assertTestOwner(rapidTestId, userId);
    const objectName = (stored: string | null) =>
      stored ? stored.slice(stored.lastIndexOf('/') + 1) : null;
    return {
      photo: objectName(test.photoUrl),
      video: objectName(test.videoUrl),
      idFront: objectName(test.identityCard1Url),
      idBack: objectName(test.identityCard2Url),
    };
  }

  async resolveAvailableTestKit() {
    let testKit = await this.prisma.testKit.findFirst({
      where: { status: 'AVAILABLE' },
    });
    if (!testKit) {
      testKit = await this.prisma.testKit.create({
        data: {
          serialNumber: `MOBILE-${Date.now()}`,
          type: 'COVID_19',
          manufacturer: 'HomeDX',
          model: 'Mobile',
          batchNumber: `BATCH-${Date.now()}`,
          expirationDate: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
          status: 'AVAILABLE',
        },
      });
    }
    return testKit;
  }

  async createPendingTest(userId: string, testTypeId: string): Promise<string> {
    const testKit = await this.resolveAvailableTestKit();
    const rapidTest = await this.prisma.rapidTest.create({
      data: {
        userId,
        testKitId: testKit.id,
        testTypeId,
        testDate: new Date(),
        status: 'PENDING',
        source: 'mobile',
        agreementGiven: false,
      },
    });
    return rapidTest.id;
  }

  async assertTestOwner(rapidTestId: string, userId: string) {
    const test = await this.prisma.rapidTest.findUnique({
      where: { id: rapidTestId },
    });
    if (!test || test.userId !== userId) {
      throw new ForbiddenException('Rapid test not found');
    }
    return test;
  }

  private mediaPath(subdirectory: string, objectName: string): string {
    return `${subdirectory}/${objectName}`;
  }

  async attachPhoto(userId: string, rapidTestId: string, objectName: string) {
    await this.assertTestOwner(rapidTestId, userId);
    return this.prisma.rapidTest.update({
      where: { id: rapidTestId },
      data: { photoUrl: this.mediaPath('photos', objectName) },
    });
  }

  async attachVideo(userId: string, rapidTestId: string, objectName: string) {
    await this.assertTestOwner(rapidTestId, userId);
    return this.prisma.rapidTest.update({
      where: { id: rapidTestId },
      data: { videoUrl: this.mediaPath('videos', objectName) },
    });
  }

  async attachIdentificationPhoto(
    userId: string,
    rapidTestId: string,
    objectName: string,
    type: string,
  ) {
    await this.assertTestOwner(rapidTestId, userId);
    const path = this.mediaPath('identification', objectName);
    const data =
      type === 'back' || type === 'identityCard2'
        ? { identityCard2Url: path }
        : { identityCard1Url: path };
    return this.prisma.rapidTest.update({
      where: { id: rapidTestId },
      data,
    });
  }

  async finalizeSubmission(
    userId: string,
    rapidTestId: string,
    agreementGiven: boolean,
  ): Promise<MobileRapidTestSummary> {
    const test = await this.assertTestOwner(rapidTestId, userId);
    if (!agreementGiven) {
      throw new ForbiddenException('Agreement must be accepted');
    }

    const updated = await this.prisma.rapidTest.update({
      where: { id: rapidTestId },
      data: {
        agreementGiven: true,
        status: test.status === 'PENDING' ? 'COMPLETED' : test.status,
        completedAt: test.completedAt ?? new Date(),
      },
    });

    return this.toSummary(updated);
  }

  toSummary(test: {
    id: string;
    testTypeId: string | null;
    status: string;
    result: string | null;
    agreementGiven: boolean;
    photoUrl: string | null;
    videoUrl: string | null;
    identityCard1Url: string | null;
    identityCard2Url: string | null;
    testDate: Date;
  }): MobileRapidTestSummary {
    return {
      id: test.id,
      testTypeId: test.testTypeId,
      status: test.status,
      result: test.result,
      agreementGiven: test.agreementGiven,
      photoUrl: test.photoUrl,
      videoUrl: test.videoUrl,
      identityCard1Url: test.identityCard1Url,
      identityCard2Url: test.identityCard2Url,
      testDate: test.testDate.toISOString(),
    };
  }
}

/** 'YYYY-MM-DD HH:MM:SS.mmm' in UTC, for timestamp(3) columns that store UTC. */
function toUtcTimestamp(date: Date): string {
  return date.toISOString().replace('T', ' ').replace('Z', '');
}
