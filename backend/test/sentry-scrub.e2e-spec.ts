import { scrubBreadcrumb, scrubEvent, scrubPath, scrubTransactionName, scrubUrl } from '../src/observability/scrub';
import { safeErrorInfo } from '../src/utils/safe-error-info';

// Synthetic data only.
const UUID = '123e4567-e89b-12d3-a456-426614174000';
const CUID = 'cjld2cjxh0000qzrmn831i7rn';

describe('Sentry/GlitchTip PHI scrubber (allowlist)', () => {
  it('replaces ID-like file path segments and strips query/fragment/userinfo from URLs', () => {
    expect(scrubPath(`/a/${UUID}/b/${CUID}/c/12345/d/123`)).toBe('/a/:id/b/:id/c/:id/d/123');
    expect(scrubUrl(`https://u:p@x.test/v1/tests/9876543/photo?token=abc#frag`)).toBe('https://x.test/v1/tests/:x/:x');
    expect(scrubUrl('/login?email=a@b.c')).toBe('/login');
    expect(scrubUrl(42)).toBeUndefined();
  });

  it('URL paths keep only known route words', () => {
    expect(scrubUrl('https://x.test/gg-homedx-json/gg-api/v1/get-certificate/Max-Mustermann?x=1')).toBe(
      'https://x.test/gg-homedx-json/gg-api/v1/get-certificate/:x',
    );
    expect(scrubUrl('/reset-password/abc123')).toBe('/reset-password/:x');
    expect(scrubUrl('certificate-DE-2026-000123')).toBe(':x');
    expect(scrubUrl('tel:+4915112345678')).toBe(':x');
    expect(scrubUrl('POSITIVE/detail')).toBe(':x/detail');
    expect(scrubUrl('https://jane doe.example/login')).toBe('https://[Filtered]/login');
    expect(scrubUrl('jane.doe.example/login')).toBe(':x/login');
  });

  it('exception values are redacted by default; only known static messages pass; types must look like class names', () => {
    const mk = (type: string, value: string) =>
      (scrubEvent({ exception: { values: [{ type, value }] } }) as any).exception.values[0];
    for (const v of [
      "Unique constraint failed on the fields: (`email`) 'jane@x.de'",
      'Invalid `prisma.rapidTest.create()` invocation: { data: { result: "POSITIVE", dob: "1980-01-02" } }',
      'Versichertennr A123456789 Max Mustermann',
      'short abc',
      'AggregateError: inner: patient Jane failed',
    ]) {
      expect(mk('Error', v)).toEqual({ type: 'Error', value: '[Filtered]' });
    }
    expect(mk('ThrottlerException', 'ThrottlerException: Too Many Requests').value).toBe('ThrottlerException: Too Many Requests');
    expect(mk('ThrottlerException', 'ThrottlerException: Too Many Requests for jane').value).toBe('[Filtered]');
    expect(mk('Error: Jane Mustermann 1980', 'x').type).toBe('[Filtered]');
    expect(mk('Jane Doe', 'x').type).toBe('[Filtered]');
    // linked errors (cause / AggregateError members) are separate values and are redacted the same way
    const chained: any = scrubEvent({ exception: { values: [{ type: 'Error', value: 'outer' }, { type: 'Error', value: 'cause: Jane 1980-01-02' }] } });
    expect(JSON.stringify(chained)).not.toContain('Jane');
  });

  it('rebuilds events from an allowlist: unknown keys, extra, user, request data/headers/cookies/query are gone', () => {
    const event: any = {
      event_id: 'e1',
      level: 'error',
      server_name: 'host',
      fingerprint: ['jane@x.de'],
      modules: { a: '1' },
      extra: { class: 3, __serialized__: { body: 'POSITIVE' }, nested: [[{ patient: 'p' }]] },
      user: { id: '1', email: 'a@b.c', username: 'n', ip_address: '1.2.3.4' },
      request: {
        method: 'POST',
        url: `https://x.test/gg/${UUID}?token=abc`,
        query_string: 'token=abc',
        data: { result: 'POSITIVE' },
        cookies: { auth: 'jwt' },
        headers: { authorization: 'Bearer abc' },
        env: { REMOTE_ADDR: '1.2.3.4' },
      },
      transaction: `POST /api/tests/${CUID}/12345`,
      contexts: {
        runtime: { name: 'node', version: 'v20', secret: 'x' },
        os: { name: 'Linux', version: '6', kernel_version: 'k' },
        device: { model: 'Pixel', family: 'Android', name: 'Jane iPhone', device_unique_identifier: 'u' },
        flutter_error_details: { library: 'widgets', context: 'building Text("POSITIVE")' },
        trace: { trace_id: 't' },
        response: { body: 'x' },
      },
      tags: { environment: 'prod', patient: 'p', 'runtime.name': 'node', email: 'a@b.c' },
      exception: {
        values: [
          {
            type: 'PrismaClientKnownRequestError',
            value: "Unique constraint failed on 'jane@x.de' for user 123456",
            mechanism: { type: 'generic', handled: false, data: { raw: 'POSITIVE' } },
            stacktrace: { frames: [{ filename: '/app/dist/a.js', function: 'f', lineno: 1, vars: { result: 'POSITIVE' }, context_line: 'secret()', pre_context: ['x'] }] },
          },
        ],
      },
      breadcrumbs: [
        { category: 'console', message: 'payload', data: { arguments: [{ body: 'POSITIVE', raw: 'x', headers: { authorization: 'Bearer abc' } }] } },
        { category: 'http', message: 'GET x', data: { url: `https://x.test/a/12345?b=1`, method: 'GET', status_code: 200, 'http.query': 'token=abc', 'http.fragment': 'f', body: 'x' } },
        { category: 'navigation', data: { from: '/a/55555', to: `/b/${UUID}?x=1` } },
        { category: 'ui.click', message: 'Button "Jane"' },
      ],
    };
    const out: any = scrubEvent(event);
    expect(Object.keys(out).sort()).toEqual(
      ['breadcrumbs', 'contexts', 'event_id', 'exception', 'level', 'request', 'tags', 'transaction'].sort(),
    );
    expect(out.request).toEqual({ method: 'POST', url: 'https://x.test/:x/:x' });
    expect(out.transaction).toBe('POST /api/tests/:x/:x');
    expect(out.contexts).toEqual({
      runtime: { name: 'node', version: 'v20' },
      os: { name: 'Linux', version: '6' },
      device: { model: 'Pixel', family: 'Android' },
    });
    expect(out.tags).toEqual({ environment: 'prod', 'runtime.name': 'node' });
    expect(out.exception.values[0].mechanism).toEqual({ type: 'generic', handled: false });
    expect(out.exception.values[0].stacktrace.frames[0]).toEqual({ filename: '/app/dist/a.js', function: 'f', lineno: 1 });
    expect(out.breadcrumbs).toEqual([
      { category: 'http', data: { method: 'GET', status_code: 200, url: 'https://x.test/:x/:x' } },
      { category: 'navigation', data: { from: '/:x/:x', to: '/:x/:x' } },
    ]);
    const json = JSON.stringify(out);
    for (const needle of ['POSITIVE', 'jane@x.de', 'a@b.c', 'Bearer', '1.2.3.4', 'token=abc', 'jwt', '123456', UUID, CUID, 'secret()', 'Jane']) {
      expect(json).not.toContain(needle);
    }
  });

  it('validates allowlisted string values (tags, release, environment, frame function/module)', () => {
    const out: any = scrubEvent({
      release: 'jane@x.de result POSITIVE!',
      environment: 'production',
      tags: { environment: 'prod', release: '1980-01-02 Jane\nDoe' },
      exception: { values: [{ type: 'Error', stacktrace: { frames: [{ filename: 'a.js', function: 'Jane Doe: POSITIVE!', module: 'ok.mod' }] } }] },
    });
    expect(out.release).toBeUndefined();
    expect(out.environment).toBe('production');
    expect(out.tags).toEqual({ environment: 'prod' });
    expect(out.exception.values[0].stacktrace.frames[0]).toEqual({ filename: 'a.js', module: 'ok.mod' });
  });

  it('drops console breadcrumbs (incl. provider error objects) and non-allowlisted categories', () => {
    expect(scrubBreadcrumb({ category: 'console', message: 'x', data: { arguments: [{ body: 'x', raw: 'y', headers: {} }] } })).toBeNull();
    expect(scrubBreadcrumb({ category: 'fetch' })).toBeNull();
    expect(scrubBreadcrumb(null)).toBeNull();
    expect(scrubBreadcrumb({ message: 'no category' } as any)).toBeNull();
  });

  it('scrubs transaction names containing IDs', () => {
    expect(scrubTransactionName(`GET /api/tests/${UUID}/x`)).toBe('GET /api/tests/:x/:x');
    expect(scrubTransactionName(undefined)).toBeUndefined();
  });

  it('safeErrorInfo logs class and code only', () => {
    class StripeCardError extends Error {
      code = 'card_declined';
      raw = { body: 'POSITIVE' };
      headers = { authorization: 'Bearer abc' };
    }
    const s = safeErrorInfo(new StripeCardError('4242 4242 jane@x.de'));
    expect(s).toBe('StripeCardError (card_declined)');
    expect(safeErrorInfo('str')).toBe('string');
    expect(safeErrorInfo(new Error('x'))).toBe('Error');
  });
});
