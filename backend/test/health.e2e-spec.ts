import { INestApplication } from '@nestjs/common';
import { APP_GUARD, Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import * as request from 'supertest';
import { JwtAuthGuard } from '../src/auth/jwt-auth.guard';
import { HealthController } from '../src/controllers/health.controller';
import { PrismaService } from '../src/services/prisma.service';
import { bootstrapTestApp } from './test-app';

describe('Health probes', () => {
  async function appWith(queryRaw: jest.Mock) {
    const mod = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([{ name: 'default', ttl: 60000, limit: 1 }])],
      controllers: [HealthController],
      providers: [
        JwtService,
        Reflector,
        { provide: PrismaService, useValue: { $queryRaw: queryRaw } },
        { provide: APP_GUARD, useClass: JwtAuthGuard },
        { provide: APP_GUARD, useClass: ThrottlerGuard },
      ],
    }).compile();
    const app: INestApplication = mod.createNestApplication();
    bootstrapTestApp(app);
    await app.init();
    return app;
  }

  it('GET /health and /health/ready are public, unthrottled and return no data', async () => {
    const q = jest.fn().mockResolvedValue([{ '?column?': 1 }]);
    const app = await appWith(q);
    for (let i = 0; i < 3; i++) {
      await request(app.getHttpServer()).get('/health').expect(200, { status: 'ok' });
      await request(app.getHttpServer()).get('/health/ready').expect(200, { status: 'ok' });
    }
    expect(q).toHaveBeenCalledTimes(3);
    await app.close();
  });

  it('GET /health/ready returns 503 when the database is unreachable (liveness stays 200)', async () => {
    const app = await appWith(jest.fn().mockRejectedValue(new Error('connection refused to db.internal')));
    const res = await request(app.getHttpServer()).get('/health/ready').expect(503);
    expect(JSON.stringify(res.body)).not.toContain('db.internal');
    await request(app.getHttpServer()).get('/health').expect(200);
    await app.close();
  });
});
