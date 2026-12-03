import { BadRequestException, Controller, type MessageEvent, Query, Sse } from "@nestjs/common";
import { BrowserLiveQuerySchema } from "@zibby/contracts";
import { type Observable, map } from "rxjs";
import { BrowserLiveService } from "./browser-live.service";

/**
 * `GET /api/browser/live/stream?profile=` — SSE twin of `/api/chat/stream` for the side panel's
 * browser view (raw `@Sse`, ts-rest doesn't model event streams). Same global auth as every route.
 */
@Controller()
export class BrowserLiveController {
  constructor(private readonly live: BrowserLiveService) {}

  @Sse("api/browser/live/stream")
  stream(@Query() query: Record<string, string>): Observable<MessageEvent> {
    const parsed = BrowserLiveQuerySchema.safeParse(query);
    if (!parsed.success) throw new BadRequestException("Invalid browser profile");
    return this.live
      .stream(parsed.data.profile)
      .pipe(map((event): MessageEvent => ({ data: JSON.stringify(event) })));
  }
}
