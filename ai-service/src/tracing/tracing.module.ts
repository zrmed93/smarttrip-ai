import { Global, Injectable, Module, type OnApplicationShutdown } from '@nestjs/common';
import { shutdownTracing } from './spans.js';

/** Flushes buffered spans when Nest shuts down (after consumers and connections are closed). */
@Injectable()
export class TracingLifecycle implements OnApplicationShutdown {
  async onApplicationShutdown(): Promise<void> {
    await shutdownTracing();
  }
}

@Global()
@Module({ providers: [TracingLifecycle] })
export class TracingModule {}
