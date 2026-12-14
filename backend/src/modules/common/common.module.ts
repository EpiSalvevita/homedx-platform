import { Global, Module } from '@nestjs/common';
import { AuditLogService } from '../../services/audit-log.service';
import { FileUploadService } from '../../services/file-upload.service';
import { PendingFileDeletionService } from '../../services/pending-file-deletion.service';
import { MobileUserHelper } from '../../controllers/mobile-user.helper';

@Global()
@Module({
  providers: [AuditLogService, FileUploadService, PendingFileDeletionService, MobileUserHelper],
  exports: [AuditLogService, FileUploadService, PendingFileDeletionService, MobileUserHelper],
})
export class CommonModule {}
