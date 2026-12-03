import { Module } from "@nestjs/common";
import { BrowserLiveController } from "./browser-live.controller";
import { BrowserLiveService } from "./browser-live.service";

@Module({ controllers: [BrowserLiveController], providers: [BrowserLiveService] })
export class BrowserLiveModule {}
