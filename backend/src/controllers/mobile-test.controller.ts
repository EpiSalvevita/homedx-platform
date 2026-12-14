import {
  Body,
  Controller,
  Logger,
  Post,
  Request,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { IMAGE_UPLOAD_OPTIONS, VIDEO_UPLOAD_OPTIONS } from '../config/media-upload.config';
import { TempUploadCleanupInterceptor } from '../interceptors/temp-upload-cleanup.interceptor';
import { RapidTestService } from '../services/rapid-test.service';
import { FileUploadService, MediaKind } from '../services/file-upload.service';
import { CubeService } from '../services/cube.service';
import { MobileTestService } from '../services/mobile-test.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Public } from '../auth/public.decorator';
import {
  AddTestDto,
  FinalizeTestDto,
  GetTestHistoryDto,
  GetTestMediaStatusDto,
  IdentificationPhotoUploadDto,
  RapidTestMediaUploadDto,
  SubmitCubeDataDto,
  TEST_HISTORY_DEFAULT_LIMIT,
} from '../dto/mobile/test.dto';
import { sanitizeMobileError } from '../utils/mobile-error.util';
import {
  AddTestResponse,
  FinalizeTestResponse,
  MediaResponse,
  MOBILE_API_PATH,
  SubmitCubeDataResponse,
  TestHistoryResponse,
  TestMediaStatusResponse,
  TestListResponse,
  TestResultResponse,
} from './mobile.types';

@Controller(MOBILE_API_PATH)
export class MobileTestController {
  private readonly logger = new Logger(MobileTestController.name);

  constructor(
    private readonly rapidTestService: RapidTestService,
    private readonly fileUploadService: FileUploadService,
    private readonly cubeService: CubeService,
    private readonly mobileTestService: MobileTestService,
  ) {}

  @Public()
  @Post('get-test-type-list')
  async getTestTypeList(): Promise<TestListResponse> {
    try {
      const testTypes = [
        { name: 'RheumaCheck', id: 'rheumacheck', description: 'Rheumatoid arthritis screening test', icon: 'healing', color: 'FF0000' },
        { name: 'CRP (C-reaktives Protein)', id: 'crp', description: 'Schnelltest für C-reaktives Protein (Entzündungsmarker)', icon: 'monitor_heart', color: 'E91E63' },
        { name: 'Vitamin D', id: 'vitamind', description: 'Vitamin D deficiency screening test', icon: 'wb_sunny', color: 'FF9800' },
        { name: 'COVID-19 Rapid Test', id: 'covid-rapid', description: 'Rapid antigen test for COVID-19', icon: 'coronavirus', color: '2196F3' },
        { name: 'Antigen Test', id: 'antigen', description: 'General antigen test', icon: 'science', color: '4CAF50' },
        { name: 'PCR Test', id: 'pcr', description: 'Polymerase Chain Reaction test', icon: 'biotech', color: '9C27B0' },
      ];
      return { success: true, testTypes };
    } catch (error) {
      return sanitizeMobileError(error, 'Failed to get test types');
    }
  }

  @Post('add-test')
  @UseGuards(JwtAuthGuard)
  async addTest(
    @Request() req: { user?: { sub: string } },
    @Body() body: AddTestDto,
  ): Promise<AddTestResponse> {
    try {
      const userId = req.user?.sub;
      if (!userId) {
        return { success: false, error: 'Invalid token' };
      }
      const rapidTestId = await this.mobileTestService.createPendingTest(userId, body.testTypeId);
      return { success: true, rapidTestId };
    } catch (error) {
      return sanitizeMobileError(error, 'Failed to add test');
    }
  }

  @Post('submit-cube-data')
  @UseGuards(JwtAuthGuard)
  async submitCubeData(
    @Request() req: { user?: { sub: string } },
    @Body() body: SubmitCubeDataDto,
  ): Promise<SubmitCubeDataResponse> {
    try {
      const userId = req.user?.sub;
      if (!userId) {
        this.logger.warn('submit-cube-data rejected: no user on JWT payload');
        return { success: false, error: 'Invalid token' };
      }
      return await this.cubeService.submitCubeData(userId, body as Parameters<CubeService['submitCubeData']>[1]);
    } catch (error) {
      this.logger.error(`submit-cube-data exception: ${error instanceof Error ? error.message : error}`);
      return sanitizeMobileError(error, 'Failed to submit Cube data');
    }
  }

  @Post('get-last-test')
  @UseGuards(JwtAuthGuard)
  async getLastTest(@Request() req: { user: { sub: string } }): Promise<TestResultResponse> {
    try {
      const tests = await this.rapidTestService.findByUserId(req.user.sub);
      const sorted = [...tests].sort((a, b) => {
        const aTime = (a.testDate ?? a.createdAt).getTime();
        const bTime = (b.testDate ?? b.createdAt).getTime();
        return bTime - aTime;
      });
      const lastTests = sorted.map((test) => this.toResultItem(test));
      return { success: true, lastTests };
    } catch (error) {
      return sanitizeMobileError(error, 'Failed to get test results');
    }
  }

  /**
   * Paginated history of the caller's own tests, newest first by
   * (COALESCE(testDate, createdAt), id), the get-last-test order. Items have
   * exactly the get-last-test shape.
   */
  @Post('get-test-history')
  @UseGuards(JwtAuthGuard)
  async getTestHistory(
    @Request() req: { user?: { sub: string } },
    @Body() body: GetTestHistoryDto,
  ): Promise<TestHistoryResponse> {
    try {
      const userId = req.user?.sub;
      if (!userId) {
        return { success: false, error: 'Invalid token' };
      }
      const { rows, nextCursor } = await this.mobileTestService.getTestHistoryPage(
        userId,
        body.limit ?? TEST_HISTORY_DEFAULT_LIMIT,
        body.cursor,
      );
      return {
        success: true,
        tests: rows.map((test) => this.toResultItem(test)),
        nextCursor,
      };
    } catch (error) {
      return sanitizeMobileError(error, 'Failed to get test results');
    }
  }

  /**
   * Which media the server holds for one of the caller's tests (object names
   * only). The app re-reads this after an upload ended ambiguously (late
   * cancel, timeout, network error) so it shows the server's actual state.
   */
  @Post('get-test-media-status')
  @UseGuards(JwtAuthGuard)
  async getTestMediaStatus(
    @Request() req: { user?: { sub: string } },
    @Body() body: GetTestMediaStatusDto,
  ): Promise<TestMediaStatusResponse> {
    try {
      const userId = req.user?.sub;
      if (!userId) {
        return { success: false, error: 'Invalid token' };
      }
      const media = await this.mobileTestService.getMediaStatus(userId, body.rapidTestId);
      return { success: true, media };
    } catch (error) {
      return sanitizeMobileError(error, 'Failed to get media status');
    }
  }

  /** Result item shared by get-last-test and get-test-history. */
  private toResultItem(test: {
    id: string;
    testTypeId?: string | null;
    notes?: string | null;
    cubeResultData?: unknown;
    result?: string | null;
    status: string;
    testDate: Date | null;
    createdAt: Date;
  }) {
    const { testTypeId, resultData } = this.cubeService.parseCubeMetadata(test);
    return {
      id: test.id,
      testTypeId,
      result: test.result ?? null,
      status: test.status,
      testDate: (test.testDate ?? test.createdAt).getTime(),
      resultData,
    };
  }

  @Post('add-rapid-test-photo')
  @UseGuards(JwtAuthGuard)
  @UseInterceptors(FileInterceptor('media', IMAGE_UPLOAD_OPTIONS))
  async addRapidTestPhoto(
    @Request() req: { user?: { sub: string } },
    @UploadedFile() file: unknown,
    @Body() body: RapidTestMediaUploadDto,
  ): Promise<MediaResponse> {
    return this.uploadMedia(req, file, body, 'photos', 'image', (uid, rtId, name) =>
      this.mobileTestService.attachPhoto(uid, rtId, name),
    );
  }

  @Post('add-rapid-test-video')
  @UseGuards(JwtAuthGuard)
  @UseInterceptors(
    FileInterceptor('media', VIDEO_UPLOAD_OPTIONS),
    TempUploadCleanupInterceptor,
  )
  async addRapidTestVideo(
    @Request() req: { user?: { sub: string } },
    @UploadedFile() file: unknown,
    @Body() body: RapidTestMediaUploadDto,
  ): Promise<MediaResponse> {
    return this.uploadMedia(req, file, body, 'videos', 'video', (uid, rtId, name) =>
      this.mobileTestService.attachVideo(uid, rtId, name),
    );
  }

  @Post('add-identification-photo')
  @UseGuards(JwtAuthGuard)
  @UseInterceptors(FileInterceptor('media', IMAGE_UPLOAD_OPTIONS))
  async addIdentificationPhoto(
    @Request() req: { user?: { sub: string } },
    @UploadedFile() file: unknown,
    @Body() body: IdentificationPhotoUploadDto,
  ): Promise<MediaResponse> {
    return this.uploadMedia(req, file, body, 'identification', 'image', (uid, rtId, name) =>
      this.mobileTestService.attachIdentificationPhoto(uid, rtId, name, body.type),
    );
  }

  @Post('finalize-test-submission')
  @UseGuards(JwtAuthGuard)
  async finalizeTestSubmission(
    @Request() req: { user?: { sub: string } },
    @Body() body: FinalizeTestDto,
  ): Promise<FinalizeTestResponse> {
    try {
      const userId = req.user?.sub;
      if (!userId) {
        return { success: false, error: 'Invalid token' };
      }
      const rapidTest = await this.mobileTestService.finalizeSubmission(
        userId,
        body.rapidTestId,
        body.agreementGiven,
      );
      return { success: true, rapidTest };
    } catch (error) {
      return sanitizeMobileError(error, 'Failed to finalize test submission');
    }
  }

  private async uploadMedia(
    req: { user?: { sub: string } },
    file: unknown,
    body: RapidTestMediaUploadDto,
    folder: string,
    kind: MediaKind,
    attach: (userId: string, rapidTestId: string, objectName: string) => Promise<unknown>,
  ): Promise<MediaResponse> {
    try {
      const userId = req.user?.sub;
      if (!userId) {
        return { success: false, error: 'Invalid token' };
      }
      if (!body.rapidTestId) {
        return { success: false, error: 'Invalid request' };
      }
      // Ownership is checked BEFORE anything is written to uploads/.
      await this.mobileTestService.assertTestOwner(body.rapidTestId, userId);
      const uploadResult = await this.fileUploadService.uploadFile(
        file as Parameters<FileUploadService['uploadFile']>[0],
        folder,
        kind,
      );
      if (!uploadResult.success || !uploadResult.objectName) {
        return {
          success: false,
          error: uploadResult.validation || 'Failed to upload file',
        };
      }
      try {
        await attach(userId, body.rapidTestId, uploadResult.objectName);
      } catch (attachError) {
        await this.fileUploadService.deleteStored(folder, uploadResult.objectName);
        throw attachError;
      }
      return { success: true, objectName: uploadResult.objectName };
    } catch (error) {
      return sanitizeMobileError(error, 'Failed to upload file');
    }
  }
}
