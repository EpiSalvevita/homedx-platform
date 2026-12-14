import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from './prisma.service';
import { FileUploadService } from './file-upload.service';

/** Folders whose files may be deleted through the pending-deletion queue. */
export const DELETABLE_MEDIA_FOLDERS = ['identification', 'videos', 'certificates', 'photos'];

const SWEEP_INTERVAL_MS = 15 * 60 * 1000;
const SWEEP_BATCH = 200;

type Tx = Prisma.TransactionClient;

export interface PendingProcessResult {
  deleted: number;
  missing: number;
  failed: number;
  /** Object paths still pending (random UUID file names, no PII). */
  remaining: string[];
}

/**
 * Durable file deletion. Callers enqueue object paths INSIDE the transaction
 * that removes the database reference, then call process() after commit. A row
 * is removed only when the file is gone (deleted or already missing); failures
 * stay queued with attempts/lastError and are retried on startup and every
 * 15 minutes.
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
  async enqueue(tx: Tx, objectPaths: string[], reason: string): Promise<string[]> {
    const unique = [...new Set(objectPaths.filter((p) => typeof p === 'string' && p.length > 0))];
    if (unique.length === 0) return [];
    const rows = await tx.pendingFileDeletion.createManyAndReturn({
      data: unique.map((objectPath) => ({ objectPath, reason })),
      select: { id: true },
    });
    return rows.map((r) => r.id);
  }

  /** Process the given rows (or the oldest batch when ids is omitted). */
  async process(ids?: string[]): Promise<PendingProcessResult> {
    const rows = await this.prisma.pendingFileDeletion.findMany({
      where: ids ? { id: { in: ids } } : undefined,
      orderBy: { createdAt: 'asc' },
      take: ids ? undefined : SWEEP_BATCH,
    });
    const result: PendingProcessResult = { deleted: 0, missing: 0, failed: 0, remaining: [] };
    for (const row of rows) {
      const { outcome, code } = await this.fileUploadService.unlinkStoredPath(
        row.objectPath,
        DELETABLE_MEDIA_FOLDERS,
      );
      if (outcome === 'deleted' || outcome === 'missing') {
        await this.prisma.pendingFileDeletion.deleteMany({ where: { id: row.id } });
        result[outcome]++;
      } else {
        await this.prisma.pendingFileDeletion.update({
          where: { id: row.id },
          data: { attempts: { increment: 1 }, lastError: code ?? 'UNKNOWN' },
        });
        result.failed++;
        result.remaining.push(FileUploadService.safeObjectPath(row.objectPath));
      }
    }
    if (result.failed > 0) {
      this.logger.warn(
        `Pending file deletion: ${result.failed} file(s) not deleted yet, will retry. objects=${result.remaining.join(',')}`,
      );
    }
    return result;
  }

  async sweep(): Promise<void> {
    try {
      await this.process();
    } catch (error) {
      this.logger.error(`Pending file deletion sweep failed: ${(error as { code?: string; name?: string })?.code ?? (error as Error)?.name ?? 'unknown'}`);
    }
  }
}
