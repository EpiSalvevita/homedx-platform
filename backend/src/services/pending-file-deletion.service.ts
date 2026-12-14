import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import * as os from 'os';
import { PrismaService } from './prisma.service';
import { FileUploadService } from './file-upload.service';

/**
 * Upload folders each reason may delete from. Account deletion never touches
 * photos/ (the test-device photo is retained); a replaced media file may be
 * any attachable folder.
 */
export const DELETION_FOLDERS_BY_REASON: Record<string, string[]> = {
  ACCOUNT_DELETED: ['identification', 'videos', 'certificates'],
  MEDIA_REPLACED: ['identification', 'videos', 'photos'],
  UPLOAD_REJECTED: ['identification', 'videos', 'photos'],
  CERTIFICATE_ORPHAN: ['certificates'],
};

export const PENDING_MAX_ATTEMPTS = 10;
const BASE_BACKOFF_MS = 60_000;
const MAX_BACKOFF_MS = 24 * 60 * 60 * 1000;
const SWEEP_INTERVAL_MS = 15 * 60 * 1000;
const SWEEP_BATCH = 100;

type Tx = Prisma.TransactionClient;

interface PendingRow {
  id: string;
  objectPath: string;
  reason: string;
  instanceId: string;
  attempts: number;
}

export interface PendingProcessResult {
  deleted: number;
  missing: number;
  failed: number;
  parked: number;
  /** Object paths still pending or parked (random UUID file names, no PII). */
  remaining: string[];
}

export function backoffMs(attempts: number): number {
  return Math.min(BASE_BACKOFF_MS * 2 ** Math.max(0, attempts - 1), MAX_BACKOFF_MS);
}

/**
 * Durable file deletion. Callers enqueue object paths INSIDE the transaction
 * that removes the database reference, then call process() after commit.
 *
 * - A row is removed only when the file is gone (unlinked, or ENOENT on an
 *   instance that can see the file: the queuing instance, or any instance when
 *   UPLOADS_SHARED=true).
 * - Failures are retried with exponential backoff (nextAttemptAt); after
 *   PENDING_MAX_ATTEMPTS the row is PARKED with an error log. Invalid paths are
 *   PARKED at once. PARKED rows are never retried automatically.
 * - Rows are claimed with FOR UPDATE SKIP LOCKED, so concurrent sweeps (several
 *   instances or a sweep plus a request) never process the same row twice.
 *
 * Deployment: with more than one backend instance either mount one shared
 * uploads volume and set UPLOADS_SHARED=true, or give every instance a stable
 * HOMEDX_INSTANCE_ID (rows are then processed only by the instance that queued
 * them). See docs/ENV_SETUP.md.
 */
@Injectable()
export class PendingFileDeletionService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PendingFileDeletionService.name);
  private timer: ReturnType<typeof setInterval> | null = null;
  private startupTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly fileUploadService: FileUploadService,
  ) {}

  get instanceId(): string {
    return (process.env.HOMEDX_INSTANCE_ID?.trim() || os.hostname()).slice(0, 120);
  }

  private get sharedUploads(): boolean {
    const v = process.env.UPLOADS_SHARED?.trim().toLowerCase();
    return v === 'true' || v === '1';
  }

  private sweepEnabled(): boolean {
    const flag = process.env.HOMEDX_FILE_DELETION_SWEEP?.trim().toLowerCase();
    if (flag === 'false' || flag === '0') return false;
    if (flag === 'true' || flag === '1') return true;
    // Off in tests: parallel test processes share one database but not one cwd.
    return process.env.NODE_ENV !== 'test' && process.env.JEST_WORKER_ID === undefined;
  }

  onModuleInit(): void {
    if (!this.sweepEnabled()) return;
    this.startupTimer = setTimeout(() => void this.sweep(), 5_000);
    this.startupTimer.unref?.();
    this.timer = setInterval(() => void this.sweep(), SWEEP_INTERVAL_MS);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.startupTimer) clearTimeout(this.startupTimer);
  }

  /** Queue object paths inside the caller's transaction. Returns the row ids. */
  async enqueue(tx: Tx, objectPaths: string[], reason: keyof typeof DELETION_FOLDERS_BY_REASON | string): Promise<string[]> {
    const unique = [...new Set(objectPaths.filter((p) => typeof p === 'string' && p.length > 0))];
    if (unique.length === 0) return [];
    const instanceId = this.instanceId;
    const rows = await tx.pendingFileDeletion.createManyAndReturn({
      data: unique.map((objectPath) => ({ objectPath, reason, instanceId })),
      select: { id: true },
    });
    return rows.map((r) => r.id);
  }

  /** Queue outside a transaction (no DB reference exists) and process at once. */
  async enqueueAndProcess(objectPaths: string[], reason: string): Promise<PendingProcessResult> {
    const ids = await this.enqueue(this.prisma, objectPaths, reason);
    return this.process(ids);
  }

  /**
   * Process the given rows (right after enqueue, ignoring backoff) or, without
   * ids, the due rows ordered by fewest attempts, then oldest update.
   */
  async process(ids?: string[], opts: { limit?: number } = {}): Promise<PendingProcessResult> {
    const result: PendingProcessResult = { deleted: 0, missing: 0, failed: 0, parked: 0, remaining: [] };
    if (ids && ids.length === 0) return result;
    const me = this.instanceId;
    const shared = this.sharedUploads;
    const limit = Math.max(1, Math.min(opts.limit ?? SWEEP_BATCH, 1000));

    await this.prisma.$transaction(
      async (tx) => {
        const rows = ids
          ? await tx.$queryRaw<PendingRow[]>`
              SELECT "id", "objectPath", "reason", "instanceId", "attempts" FROM "PendingFileDeletion"
              WHERE "status" = 'PENDING' AND "id" = ANY(${ids}::text[])
                AND (${shared} OR "instanceId" = ${me})
              ORDER BY "attempts" ASC, "updatedAt" ASC
              FOR UPDATE SKIP LOCKED`
          : await tx.$queryRaw<PendingRow[]>`
              SELECT "id", "objectPath", "reason", "instanceId", "attempts" FROM "PendingFileDeletion"
              WHERE "status" = 'PENDING' AND "nextAttemptAt" <= NOW()
                AND (${shared} OR "instanceId" = ${me} OR "createdAt" < NOW() - INTERVAL '24 hours')
              ORDER BY "attempts" ASC, "updatedAt" ASC
              LIMIT ${limit}
              FOR UPDATE SKIP LOCKED`;

        if (!ids && !shared) {
          // Rows of another instance (e.g. a host name that changed on
          // redeploy) older than 24 h: ALERT once per sweep, count only. They
          // are also claimed above; a file that exists here is deleted
          // (unlink is idempotent), ENOENT leaves them PENDING.
          const [{ count }] = await tx.$queryRaw<Array<{ count: number }>>`
            SELECT COUNT(*)::int AS "count" FROM "PendingFileDeletion"
            WHERE "status" = 'PENDING' AND "instanceId" <> ${me} AND "createdAt" < NOW() - INTERVAL '24 hours'`;
          if (count > 0) {
            this.logger.error(
              `ALERT ${count} pending file deletion(s) of other instances older than 24 h; set UPLOADS_SHARED=true with one shared volume or a stable HOMEDX_INSTANCE_ID (docs/ENV_SETUP.md)`,
            );
          }
        }

        for (const row of rows) {
          try {
            await this.processRow(tx, row, shared, me, result);
          } catch (error) {
            // P2025 (row vanished) or any per-row error must not abort the batch.
            const code = (error as { code?: string })?.code ?? 'UNKNOWN';
            if (code !== 'P2025') {
              this.logger.warn(`Pending file deletion row ${row.id} skipped: ${code}`);
            }
          }
        }
      },
      { timeout: 60_000, maxWait: 10_000 },
    );

    if (result.failed > 0 || result.parked > 0) {
      this.logger.warn(
        `Pending file deletion: failed=${result.failed} parked=${result.parked} objects=${result.remaining.join(',')}`,
      );
    }
    return result;
  }

  private async processRow(
    tx: Tx,
    row: PendingRow,
    shared: boolean,
    me: string,
    result: PendingProcessResult,
  ): Promise<void> {
    const folders = DELETION_FOLDERS_BY_REASON[row.reason] ?? [];
    const { outcome, code } = await this.fileUploadService.unlinkStoredPath(row.objectPath, folders);
    const safePath = FileUploadService.safeObjectPath(row.objectPath);

    if (outcome === 'deleted' || (outcome === 'missing' && (shared || row.instanceId === me))) {
      await tx.pendingFileDeletion.deleteMany({ where: { id: row.id } });
      result[outcome]++;
      return;
    }
    if (outcome === 'invalid') {
      await tx.pendingFileDeletion.update({
        where: { id: row.id },
        data: { status: 'PARKED', lastError: code ?? 'INVALID_PATH', attempts: { increment: 1 } },
      });
      result.parked++;
      result.remaining.push(safePath);
      this.logger.error(`Pending file deletion PARKED (invalid path) id=${row.id} object=${safePath}; manual review needed`);
      return;
    }
    if (outcome === 'missing') {
      // Foreign row without a shared volume: "missing" may mean "not on my
      // disk". Stay PENDING (no attempt counted), look again in 24 h.
      await tx.pendingFileDeletion.update({
        where: { id: row.id },
        data: { lastError: 'NOT_VISIBLE', nextAttemptAt: new Date(Date.now() + MAX_BACKOFF_MS) },
      });
      result.failed++;
      result.remaining.push(safePath);
      return;
    }
    // failed
    const attempts = row.attempts + 1;
    if (attempts >= PENDING_MAX_ATTEMPTS) {
      await tx.pendingFileDeletion.update({
        where: { id: row.id },
        data: { status: 'PARKED', attempts, lastError: code ?? 'NOT_VISIBLE' },
      });
      result.parked++;
      result.remaining.push(safePath);
      this.logger.error(
        `ALERT pending file deletion PARKED after ${attempts} attempts id=${row.id} object=${safePath} lastError=${code ?? 'NOT_VISIBLE'}; manual deletion needed`,
      );
      return;
    }
    await tx.pendingFileDeletion.update({
      where: { id: row.id },
      data: {
        attempts,
        lastError: code ?? 'NOT_VISIBLE',
        nextAttemptAt: new Date(Date.now() + backoffMs(attempts)),
      },
    });
    result.failed++;
    result.remaining.push(safePath);
  }

  async sweep(): Promise<void> {
    try {
      await this.process();
    } catch (error) {
      const e = error as { code?: string; name?: string };
      this.logger.error(`Pending file deletion sweep failed: ${e?.code ?? e?.name ?? 'unknown'}`);
    }
  }
}
