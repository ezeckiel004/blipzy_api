import { Module } from '@nestjs/common';
import { FilesController } from './files.controller.js';
import { FilesService } from './files.service.js';
import { R2StorageService } from './storage/r2-storage.service.js';

@Module({
  controllers: [FilesController],
  providers: [FilesService, R2StorageService],
  exports: [FilesService, R2StorageService],
})
export class FilesModule {}
