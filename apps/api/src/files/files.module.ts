import { Module } from "@nestjs/common";
import { ChatFilesService } from "./chat-files.service";
import { FilesController, FoldersController } from "./files.controller";

@Module({
  providers: [ChatFilesService],
  exports: [ChatFilesService],
  controllers: [FilesController, FoldersController],
})
export class FilesModule {}
