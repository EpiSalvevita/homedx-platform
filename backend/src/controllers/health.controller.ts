import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { Public } from '../auth/public.decorator';
import { PrismaService } from '../services/prisma.service';

/**
 * Infrastructure health probes (container healthcheck, load balancer, uptime
 * monitor). Deliberate exception to "every endpoint is POST": plain GET,
 * unauthenticated, outside the mobile API prefix, returns no data.
 */
@Controller('health')
export class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  /** Liveness: process is up. Does not touch the database. */
  @Public()
  @SkipThrottle()
  @Get()
  live() {
    return { status: 'ok' };
  }

  /** Readiness: database reachable (SELECT 1). */
  @Public()
  @SkipThrottle()
  @Get('ready')
  async ready() {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
    } catch {
      throw new ServiceUnavailableException({ status: 'unavailable' });
    }
    return { status: 'ok' };
  }
}
