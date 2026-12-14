import { INestApplication, ValidationPipe } from '@nestjs/common';
import * as cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { MobileExceptionFilter } from '../filters/mobile-exception.filter';
import { getCorsOrigins } from './env.config';

export function configureApp(app: INestApplication): void {
  // Behind a reverse proxy (deploy/prod): trust N proxy hops so req.ip (rate limiting) is the client IP.
  const trustProxy = process.env.TRUST_PROXY_HOPS?.trim();
  if (trustProxy) {
    const hops = Number.parseInt(trustProxy, 10);
    (app.getHttpAdapter().getInstance() as { set: (k: string, v: unknown) => void }).set(
      'trust proxy',
      Number.isFinite(hops) ? hops : false,
    );
  }
  app.use(helmet());
  app.use(cookieParser());
  app.useGlobalFilters(new MobileExceptionFilter());

  app.enableCors({
    origin: getCorsOrigins(),
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'x-auth-token', 'Accept'],
  });

  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    }),
  );
}
