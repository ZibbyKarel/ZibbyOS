import { Global, Module } from "@nestjs/common";
import { InstanceAuthController } from "./instance-auth.controller";
import { InstanceTokenService } from "./instance-token.service";

@Global()
@Module({
  controllers: [InstanceAuthController],
  providers: [InstanceTokenService],
  exports: [InstanceTokenService],
})
export class InstanceAuthModule {}
