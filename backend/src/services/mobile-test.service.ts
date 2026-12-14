import { ForbiddenException, Injectable } from '@nestjs/common';
import { PrismaService } from './prisma.service';
import { PendingFileDeletionService } from './pending-file-deletion.service';
import { withActiveUsers } from '../utils/user-lock';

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
  constructor(
    private readonly prisma: PrismaService,
    private readonly pendingFileDeletion: PendingFileDeletionService,
  ) {}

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
    // Under the user lock: no new test row for an account being deleted.
    const rapidTest = await withActiveUsers(this.prisma, userId, (tx) => tx.rapidTest.create({
      data: {
        userId,
        testKitId: testKit.id,
        testTypeId,
        testDate: new Date(),
        status: 'PENDING',
        source: 'mobile',
        agreementGiven: false,
      },
    }));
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

  /**
   * Stores a media reference on the caller's own test. When an existing file is
   * replaced, its path is queued in PendingFileDeletion in the same
   * transaction; the caller processes the returned id after commit.
   *
   * - Runs under the caller's User row lock (withActiveUsers, FOR SHARE), the
   *   lock account deletion conflicts with: an attach either commits before the
   *   deletion collects media paths (and is then deleted with the account) or
   *   waits and is refused because the account is deleted.
   * - Replacing an existing file is refused once the test is COMPLETED or has a
   *   certificate; this is also part of the UPDATE condition.
   * - The replace is atomic: the update applies only if the column still holds
   *   the value read before.
   * A refused attach throws; the controller then deletes the new file.
   */
  private async attachMedia(
    userId: string,
    rapidTestId: string,
    column: 'photoUrl' | 'videoUrl' | 'identityCard1Url' | 'identityCard2Url',
    newPath: string,
  ): Promise<{ previous: string | null; pendingDeletionIds: string[] }> {
    return withActiveUsers(this.prisma, userId, async (tx) => {
      const test = await tx.rapidTest.findUnique({
        where: { id: rapidTestId },
        select: {
          userId: true,
          status: true,
          photoUrl: true,
          videoUrl: true,
          identityCard1Url: true,
          identityCard2Url: true,
          _count: { select: { certificates: true } },
        },
      });
      if (!test || test.userId !== userId) {
        throw new ForbiddenException('Rapid test not found');
      }
      const previous = test[column];
      if (previous && (test.status === 'COMPLETED' || test._count.certificates > 0)) {
        throw new ForbiddenException('Rapid test media cannot be replaced');
      }
      const updated = await tx.rapidTest.updateMany({
        where: {
          id: rapidTestId,
          userId,
          user: { is: { deletedAt: null } },
          [column]: previous,
          ...(previous ? { status: { not: 'COMPLETED' as const }, certificates: { none: {} } } : {}),
        },
        data: { [column]: newPath },
      });
      if (updated.count !== 1) {
        throw new ForbiddenException('Rapid test not found');
      }
      const pendingDeletionIds =
        previous && previous !== newPath
          ? await this.pendingFileDeletion.enqueue(tx, [previous], 'MEDIA_REPLACED')
          : [];
      return { previous, pendingDeletionIds };
    });
  }

  async attachPhoto(userId: string, rapidTestId: string, objectName: string) {
    return this.attachMedia(userId, rapidTestId, 'photoUrl', this.mediaPath('photos', objectName));
  }

  async attachVideo(userId: string, rapidTestId: string, objectName: string) {
    return this.attachMedia(userId, rapidTestId, 'videoUrl', this.mediaPath('videos', objectName));
  }

  async attachIdentificationPhoto(
    userId: string,
    rapidTestId: string,
    objectName: string,
    type: string,
  ) {
    const isBack = type === 'back' || type === 'identityCard2';
    return this.attachMedia(
      userId,
      rapidTestId,
      isBack ? 'identityCard2Url' : 'identityCard1Url',
      this.mediaPath('identification', objectName),
    );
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

    // Under the user's lock, conditional on owner and a non-deleted account.
    // The status transition itself is unchanged (PENDING -> COMPLETED).
    const updated = await withActiveUsers(this.prisma, userId, async (tx) => {
      const current = await tx.rapidTest.findUnique({
        where: { id: rapidTestId },
        select: { userId: true, status: true, completedAt: true },
      });
      if (!current || current.userId !== userId) {
        throw new ForbiddenException('Rapid test not found');
      }
      const result = await tx.rapidTest.updateMany({
        where: { id: rapidTestId, userId, user: { is: { deletedAt: null, status: 'ACTIVE' } } },
        data: {
          agreementGiven: true,
          status: current.status === 'PENDING' ? 'COMPLETED' : current.status,
          completedAt: current.completedAt ?? test.completedAt ?? new Date(),
        },
      });
      if (result.count !== 1) {
        throw new ForbiddenException('Rapid test not found');
      }
      return tx.rapidTest.findUniqueOrThrow({ where: { id: rapidTestId } });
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
