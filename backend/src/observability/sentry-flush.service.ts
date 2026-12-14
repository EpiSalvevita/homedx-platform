import { Injectable, OnApplicationShutdown } from '@nestjs/common';
import { flushSentry } from './sentry';

@Injectable()
export class SentryFlushService implements OnApplicationShutdown {
  async onApplicationShutdown(): Promise<void> {
    await flushSentry();
  }
}
