import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { PrismaService } from './prisma.service';
import { LegalPageType } from '@prisma/client';
import { getCurrentLegalVersions } from '../config/env.config';

export type LegalVersionMismatch = {
  type: 'TERMS_CONDITIONS' | 'PRIVACY_POLICY';
  language: string | null;
  expected: string;
  actual: string | null;
};

@Injectable()
export class LegalPageService implements OnApplicationBootstrap {
  private readonly logger = new Logger(LegalPageService.name);

  constructor(private prisma: PrismaService) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      const mismatches = await this.checkLegalVersionsConsistency();
      for (const m of mismatches) {
        this.logger.warn(
          m.actual === null
            ? `No active ${m.type} page found; signup requires version ${m.expected}. Publish the legally reviewed text before enabling signup.`
            : `${m.type} (${m.language}) page version ${m.actual} differs from the version signup requires (${m.expected}). Users would consent to a version whose text is not shown.`,
        );
      }
    } catch (error) {
      this.logger.warn(`Legal version check skipped: ${(error as Error)?.name ?? 'error'}`);
    }
  }

  /**
   * Compares TERMS_VERSION / PRIVACY_VERSION with the `version` of the active
   * TERMS_CONDITIONS / PRIVACY_POLICY pages (every language). Returns the
   * mismatches; an empty list means consistent.
   */
  async checkLegalVersionsConsistency(): Promise<LegalVersionMismatch[]> {
    const current = getCurrentLegalVersions();
    const expected = { TERMS_CONDITIONS: current.terms, PRIVACY_POLICY: current.privacy } as const;
    const pages = await this.prisma.legalPage.findMany({
      where: { isActive: true, type: { in: ['TERMS_CONDITIONS', 'PRIVACY_POLICY'] } },
      select: { type: true, language: true, version: true },
    });
    const mismatches: LegalVersionMismatch[] = [];
    for (const type of ['TERMS_CONDITIONS', 'PRIVACY_POLICY'] as const) {
      const ofType = pages.filter((p) => p.type === type);
      if (ofType.length === 0) {
        mismatches.push({ type, language: null, expected: expected[type], actual: null });
        continue;
      }
      for (const page of ofType) {
        if (page.version !== expected[type]) {
          mismatches.push({ type, language: page.language, expected: expected[type], actual: page.version });
        }
      }
    }
    return mismatches;
  }

  async getLegalPage(type: LegalPageType, language: string = 'de') {
    return this.prisma.legalPage.findFirst({
      where: {
        type,
        language,
        isActive: true,
      },
      orderBy: {
        updatedAt: 'desc',
      },
    });
  }

  async getLegalPages(
    types?: LegalPageType[],
    language: string = 'de',
    activeOnly: boolean = true,
  ) {
    const where: any = {
      language,
    };

    if (types && types.length > 0) {
      where.type = {
        in: types,
      };
    }

    if (activeOnly) {
      where.isActive = true;
    }

    const pages = await this.prisma.legalPage.findMany({
      where,
      orderBy: [
        { type: 'asc' },
        { updatedAt: 'desc' },
      ],
    });

    const total = await this.prisma.legalPage.count({ where });

    return {
      pages,
      total,
    };
  }

  async getAllLegalPageTypes(language: string = 'de') {
    const pages = await this.prisma.legalPage.findMany({
      where: {
        language,
        isActive: true,
      },
      select: {
        type: true,
        title: true,
      },
      distinct: ['type'],
      orderBy: {
        type: 'asc',
      },
    });

    return pages;
  }
} 