import { Module } from "@nestjs/common";
import { ChatFilesService } from "./chat-files.service";
import { FilesController } from "./files.controller";

@Module({
  providers: [ChatFilesService],
  exports: [ChatFilesService],
  controllers: [FilesController],
})
export class FilesModule {}
