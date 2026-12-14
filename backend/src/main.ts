import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import {
  describeEmailVerificationGate,
  getCurrentLegalVersions,
  validateEnvironment,
} from './config/env.config';
import { configureApp } from './config/app.bootstrap';

async function bootstrap() {
  validateEnvironment();

  const logger = new Logger('Bootstrap');
  logger.log(describeEmailVerificationGate());
  const legal = getCurrentLegalVersions();
  logger.log(`Signup requires terms version ${legal.terms} and privacy version ${legal.privacy}`);

  const app = await NestFactory.create(AppModule, { rawBody: true });
  configureApp(app);

  const port = parseInt(process.env.PORT || '4000', 10);
  await app.listen(port, '0.0.0.0');
}

bootstrap();
