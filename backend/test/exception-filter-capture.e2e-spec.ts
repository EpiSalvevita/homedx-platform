import { ArgumentsHost, InternalServerErrorException } from '@nestjs/common';

const captureException = jest.fn(() => {
  throw new Error('sdk exploded');
});
jest.mock('@sentry/node', () => ({
  init: jest.fn(),
  httpIntegration: jest.fn(() => ({ name: 'Http' })),
  captureException: (...a: unknown[]) => (captureException as (...x: unknown[]) => unknown)(...a),
  close: jest.fn(),
}));

import { MobileExceptionFilter } from '../src/filters/mobile-exception.filter';
import { initSentry } from '../src/observability/sentry';

function host(url: string) {
  const res = {
    statusCode: 0,
    body: undefined as unknown,
    status(s: number) {
      this.statusCode = s;
      return this;
    },
    json(b: unknown) {
      this.body = b;
      return this;
    },
  };
  const h = {
    switchToHttp: () => ({ getResponse: () => res, getRequest: () => ({ url }) }),
  } as unknown as ArgumentsHost;
  return { h, res };
}

describe('MobileExceptionFilter with error tracking enabled', () => {
  beforeAll(() => {
    process.env.SENTRY_DSN = 'https://key@127.0.0.1:1/1';
    initSentry();
  });
  afterAll(() => {
    delete process.env.SENTRY_DSN;
  });
  beforeEach(() => captureException.mockClear());

  it('still responds when the SDK throws while capturing', () => {
    const { h, res } = host('/gg-homedx-json/gg-api/v1/get-user-data');
    new MobileExceptionFilter().catch(new Error('boom'), h);
    expect(captureException).toHaveBeenCalledTimes(1);
    expect(res.statusCode).toBe(201); // mobile API contract: sanitized error body with 201
    expect(res.body).toBeDefined();
  });

  it('does not capture health-probe failures', () => {
    const { h, res } = host('/health/ready');
    new MobileExceptionFilter().catch(new InternalServerErrorException(), h);
    expect(captureException).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(500);
  });
});
