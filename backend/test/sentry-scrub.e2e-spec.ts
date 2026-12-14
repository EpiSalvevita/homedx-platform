import { REDACTED, scrubBreadcrumb, scrubEvent, scrubValue, stripQuery } from '../src/observability/scrub';

// Synthetic data only.
describe('Sentry/GlitchTip PHI scrubber', () => {
  it('redacts sensitive keys recursively, case-insensitively, inside arrays', () => {
    const out: any = scrubValue({
      ok: 'keep',
      Result: 'POSITIVE',
      nested: { patientId: 'p1', deep: [{ cubeClass: 2, safe: 1 }, { Email: 'a@b.c' }] },
      authToken: 't',
      phoneNumber: '1',
      dateOfBirth: 'x',
      certificateUrl: 'u',
      password: 'pw',
      firstName: 'A',
      measuredValue: 5,
    });
    expect(out.ok).toBe('keep');
    expect(out.nested.deep[0].safe).toBe(1);
    for (const v of [out.Result, out.nested.patientId, out.nested.deep[0].cubeClass, out.nested.deep[1].Email,
      out.authToken, out.phoneNumber, out.dateOfBirth, out.certificateUrl, out.password, out.firstName, out.measuredValue]) {
      expect(v).toBe(REDACTED);
    }
  });

  it('does not mutate its input and bounds depth', () => {
    const input = { a: { password: 'x' } };
    scrubValue(input);
    expect(input.a.password).toBe('x');
    let deep: any = { leaf: 1 };
    for (let i = 0; i < 20; i++) deep = { n: deep };
    expect(JSON.stringify(scrubValue(deep))).toContain(REDACTED);
  });

  it('strips request body, cookies, headers, query strings, user, message and exception text', () => {
    const event: any = {
      message: 'result POSITIVE for patient 1',
      server_name: 'host',
      request: {
        method: 'POST',
        url: 'https://x.test/gg-homedx-json/gg-api/v1/submit-cube-data?token=abc',
        query_string: 'token=abc',
        data: { result: 'POSITIVE' },
        cookies: { auth: 'jwt' },
        headers: { authorization: 'Bearer abc', 'x-auth-token': 'abc' },
      },
      user: { id: '1', email: 'a@b.c', username: 'n', ip_address: '1.2.3.4' },
      exception: { values: [{ type: 'Error', value: 'bad value for jane@x.de', stacktrace: { frames: [{ filename: 'a.ts', function: 'f' }] } }] },
      extra: { class: 3, note: { email: 'e' }, fine: 'ok' },
      tags: { patient: 'p', env: 'prod' },
      breadcrumbs: [{ category: 'http', data: { url: 'https://x.test/a?b=1', body: '{}', status_code: 200 } }],
    };
    const out: any = scrubEvent(event);
    expect(out.request).toEqual({ method: 'POST', url: 'https://x.test/gg-homedx-json/gg-api/v1/submit-cube-data' });
    expect(out.user).toBeUndefined();
    expect(out.server_name).toBeUndefined();
    expect(out.message).toBe(REDACTED);
    expect(out.exception.values[0].value).toBe(REDACTED);
    expect(out.exception.values[0].type).toBe('Error');
    expect(out.exception.values[0].stacktrace.frames[0].filename).toBe('a.ts');
    expect(out.extra.class).toBe(REDACTED);
    expect(out.extra.note.email).toBe(REDACTED);
    expect(out.extra.fine).toBe('ok');
    expect(out.tags.patient).toBe(REDACTED);
    expect(out.tags.env).toBe('prod');
    expect(out.breadcrumbs[0].data).toEqual({ url: 'https://x.test/a', status_code: 200 });
    const json = JSON.stringify(out);
    for (const needle of ['POSITIVE', 'jane@x.de', 'a@b.c', 'Bearer', '1.2.3.4', 'token=abc', 'jwt']) {
      expect(json).not.toContain(needle);
    }
  });

  it('scrubs breadcrumbs and handles null / console crumbs', () => {
    expect(scrubBreadcrumb(null)).toBeNull();
    expect((scrubBreadcrumb({ category: 'console', message: 'payload {..}' }) as any).message).toBe(REDACTED);
    expect(stripQuery('/a?b=1#c')).toBe('/a');
  });
});
