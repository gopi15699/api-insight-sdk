import { describe, expect, it } from 'vitest';
import { createRedactor, HIDDEN } from '../src/redact';

const text = (input: string) => createRedactor().text(input);
const value = (input: unknown) => createRedactor().value(input);

// Put together at run time so secret scanners do not mistake them for real keys.
const key = (...parts: string[]) => parts.join('');

describe('text: hides', () => {
  it.each([
    ['json', '{"password":"hunter2"}', 'hunter2'],
    ['json with spaces and quotes', '{"password": "hun \\"ter2 x"}', 'ter2'],
    ['json inside json', '{"body":"{\\"password\\":\\"hunter2 abc\\"}"}', 'hunter2'],
    ['secret inside a harmless value', 'url=/cb?token=hunter2', 'hunter2'],
    ['secret right after a label', 'error:password=hunter2', 'hunter2'],
    ['two secrets', 'password=hunter2 token=hunter2', 'hunter2'],
    ['unfinished json', 'Unexpected end: {"password":"hunter2', 'hunter2'],
    ['query string', '/cb?user=1&access_token=hunter2&x=1', 'hunter2'],
    ['encoded form', 'user%5Bpassword%5D=hunter2&x=1', 'hunter2'],
    ['encoded json', '%7B%22password%22%3A%22hunter2%22%7D', 'hunter2'],
    ['inspected object', "{ user: 'a', password: 'hunter2' }", 'hunter2'],
    ['env style', 'DB_PASSWORD=hunter2 missing', 'hunter2'],
    ['upper case', 'PASSWORD: hunter2', 'hunter2'],
    ['bearer', 'got Authorization: Bearer hunter2abc', 'hunter2abc'],
    ['basic', 'Basic aHVudGVyMjpodW50ZXIy', 'aHVud'],
    ['cookie', 'Cookie: a=hunter2; b=hunter2', 'hunter2'],
    ['database address', 'mongodb+srv://root:hunter2@db.host/x', 'hunter2'],
    ['address with @ in the password', 'postgres://root:p@hunter2@db.host/x', 'hunter2'],
    ['web token', `bad ${key('eyJ', 'hbGciOiJI.eyJzdWIiOiIx.c2lnbmF0dXJl')}`, 'c2lnbm'],
    ['stripe', key('No such key: sk_', 'live_abcdefghijklmnop123'), 'abcdefghijk'],
    ['anthropic', key('sk-', 'ant-api03-abcdefghijklmnop'), 'abcdefghijk'],
    ['github', key('gh', 'p_abcdefghijklmnopqrstuvwxyz0123'), 'abcdefghijk'],
    ['aws', key('AK', 'IAIOSFODNN7EXAMPLE'), 'IOSFODNN7'],
    ['private key', key('-----BEGIN RSA ', 'PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----'), 'MIIabc'],
    ['cut private key', key('-----BEGIN ', 'PRIVATE KEY-----\nMIIabc'), 'MIIabc'],
    ['card', 'card 4111-1111-1111-1111 declined', '4111'],
    ['card without spaces', 'card 5555555555554444 declined', '5555'],
  ])('%s', (_name, input, secret) => {
    expect(text(input)).not.toContain(secret);
    expect(text(input)).toContain(HIDDEN);
  });
});

describe('text: keeps what a developer needs', () => {
  it.each([
    'TokenExpiredError: jwt expired\n    at verify (/app/src/auth/token.js:12:5)\n    at /app/src/password.service.ts:40:11',
    'JsonWebTokenError: invalid signature',
    "Cannot read properties of null (reading 'email')",
    "Cannot read properties of undefined (reading 'token')",
    'Invalid Bearer authentication',
    'Wrong password',
    'password is required',
    'connect ECONNREFUSED 127.0.0.1:5432',
    'E11000 duplicate key error collection: shop.users index: email_1',
    'Order 1767225600000 not found',
    'Order 4111111111111112 not found', // fails the card check
    'https://api.shop.test:8443/v1/orders?page=2',
    'token: null',
    "Unexpected token '}', ...\"a\":1}\" is not valid JSON",
    'at Object.<anonymous> (file:///app/node_modules/@scope/secret-lib/index.js:3:14)',
  ])('%s', (input) => expect(text(input)).toBe(input));
});

describe('values', () => {
  it('keeps empty, yes/no and count values', () => {
    const input = { password: '', token: null, hasPassword: false, max_tokens: 100, usage: { total_tokens: 5 }, author: 'x', passenger: 'y', spinning: 1 };
    expect(value(input)).toEqual(input);
  });

  it('hides a number sent as a token', () => {
    expect(value({ token: 445566, otp: 123456, pin: 1234 })).toEqual({ token: HIDDEN, otp: HIDDEN, pin: HIDDEN });
  });

  it.each([
    { path: 'password', value: 'hunter2' },
    { path: ['user', 'password'], input: 'hunter2' },
    { instancePath: '/user/password', data: 'hunter2' },
    { property: 'password', value: 'hunter2', target: { password: 'hunter2' } },
    { name: 'Authorization', value: 'hunter2' },
    { headers: { 'Set-Cookie': ['a=hunter2'] } },
    { '{"password":"hunter2"}': '' },
  ])('hides a value labelled as secret: %j', (input) => {
    expect(JSON.stringify(value(input))).not.toContain('hunter2');
  });

  it('hides cards, also when sent as a number', () => {
    expect(value({ number: 4111111111111111, id: 42 })).toEqual({ number: HIDDEN, id: 42 });
  });

  it('survives loops, deep nesting, dates and odd objects', () => {
    const loop: Record<string, unknown> = { a: 1, when: new Date(0) };
    loop.self = loop;
    expect(value(loop)).toEqual({ a: 1, when: '1970-01-01T00:00:00.000Z', self: '[circular]' });
    let deep: unknown = 'hunter2';
    for (let i = 0; i < 5000; i++) deep = { password: deep, n: deep };
    expect(JSON.stringify(value({ x: deep }))).not.toContain('hunter2');
    expect(value(JSON.parse('{"__proto__":{"x":1},"a":1}'))).toEqual({ a: 1 });
    expect(value({ same: [loop.when, loop.when] })).toEqual({ same: Array(2).fill('1970-01-01T00:00:00.000Z') });
  });

  it('does not change its input', () => {
    const input = { user: { password: 'hunter2' } };
    value(input);
    expect(input).toEqual({ user: { password: 'hunter2' } });
  });

  it('gives the same answer when run twice, as the backend does', () => {
    const once = value({ password: 'hunter2', url: 'mongodb://a:b@c/d', note: 'password=hunter2', h: 'Bearer abc123abc123' });
    expect(value(once)).toEqual(once);
  });
});

describe('repeated secrets', () => {
  it('hides them elsewhere, short ones only as whole words', () => {
    const redactor = createRedactor();
    redactor.remember({ password: 'c++(x)$1', pin: 'test' });
    expect(redactor.text('c++(x)$1 and test in latest')).toBe(`${HIDDEN} and ${HIDDEN} in latest`);
  });

  it('a validation message in the response does not blank out the error', () => {
    const redactor = createRedactor();
    redactor.remember({ password: 'x1y2z3' });
    expect(redactor.value({ message: 'Password is required' })).toEqual({ message: 'Password is required' });
  });
});

describe('paths', () => {
  const path = (input: string) => createRedactor().path(input);
  it.each(['/password/reset', '/auth/login', '/token/refresh', '/users/42', '/users/507f1f77bcf86cd799439011', '/o/3f2b8c1e-1111-4222-8333-444455556666', '/posts/my-long-article-title-2024'])(
    'keeps %s',
    (input) => expect(path(input)).toBe(input)
  );
  it.each(['/reset/Xk39dkGh20fkeLs02kdQ', '/reset-password/abc123', '/invite/0123456789abcdef0123456789abcdef'])('hides the end of %s', (input) =>
    expect(path(input)).toMatch(/^\/[a-z-]+\/\[hidden\]$/)
  );
});

describe('limits', () => {
  it('cuts very long text without leaving half a secret at the edge', () => {
    const out = text('a '.repeat(15_950) + ' password=' + 'h'.repeat(200));
    expect(out).not.toContain('hh');
    expect(out).toMatch(/\[cut\]$/);
  });

  it('keeps a huge log below what the backend accepts', () => {
    const out = value({ errorMessage: 'boom', responseBody: Array.from({ length: 50_000 }, (_, i) => ({ id: i, note: 'some text here' })) });
    expect(JSON.stringify(out).length).toBeLessThan(256 * 1024);
    expect(out).toHaveProperty('errorMessage', 'boom');
  });

  it.each([
    ['letters', 'a'.repeat(100_000)],
    ['backslashes', '\\'.repeat(100_000)],
    ['secret pairs', 'token:"'.repeat(14_000)],
    ['quotes', 'a:"'.repeat(40_000)],
    ['escaped quotes', 'a:\\"'.repeat(30_000)],
    ['digits', '4'.repeat(100_000)],
    ['spaced digits', '4 '.repeat(50_000)],
    ['spaces', 'password' + ' '.repeat(100_000)],
    ['address starts', 'a://'.repeat(30_000)],
    ['key starts', '-----BEGIN PRIVATE KEY-----'.repeat(4_000)],
    ['percent codes', 'password' + '%22'.repeat(33_000)],
    ['token starts', 'eyJaaaaaa.aaaaaa'.repeat(7_000)],
    ['unfinished tokens', '-eyJaaaaa'.repeat(11_000)],
    ['percent codes alone', '%22'.repeat(33_000)],
    ['closing percent codes', 'a%5D%22'.repeat(14_000)],
  ])('is not slowed down by hostile text: %s', (_name, input) => {
    const start = performance.now();
    text(input);
    expect(performance.now() - start).toBeLessThan(250);
  });

  it('is not slowed down by thousands of secret fields', () => {
    const body = Object.fromEntries(Array.from({ length: 5_000 }, (_, i) => [`password${i}`, `value-${i}-x`]));
    const start = performance.now();
    const redactor = createRedactor();
    redactor.remember(body);
    redactor.value({ ...body, note: 'x'.repeat(30_000) });
    expect(performance.now() - start).toBeLessThan(500);
  });
});
