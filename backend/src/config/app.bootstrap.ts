import { INestApplication, ValidationPipe } from '@nestjs/common';
import * as cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { MobileExceptionFilter } from '../filters/mobile-exception.filter';
import { getCorsOrigins, getTrustProxySetting } from './env.config';

export function configureApp(app: INestApplication): void {
  // Behind nginx every request comes from the proxy; without this the
  // throttler would count all clients as one IP. Off unless TRUST_PROXY is set.
  const trustProxy = getTrustProxySetting();
  if (trustProxy !== undefined) {
    app.getHttpAdapter().getInstance().set('trust proxy', trustProxy);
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
