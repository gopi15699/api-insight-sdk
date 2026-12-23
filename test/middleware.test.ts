import express, { Express } from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { startCustomerApp } from './helpers';

let current: Awaited<ReturnType<typeof startCustomerApp>> | undefined;
const start = async (routes: (app: Express) => void, config = {}) =>
  (current = await startCustomerApp(routes, config));
afterEach(async () => {
  await current?.close();
  current = undefined;
});

const SECRET = 'hunter2-Zx9!';

describe('secrets never leave the customer server', () => {
  it('hides the password of a failed login', async () => {
    const app = await start((a) => a.post('/login', (_q, s) => void s.status(401).json({ message: 'Wrong password' })));
    await app.post('/login', { email: 'a@b.co', password: SECRET });
    const log = await app.lastLog();
    expect(app.raw.join()).not.toContain(SECRET);
    expect(log.requestBody).toEqual({ email: 'a@b.co', password: '[hidden]' });
  });

  it('hides nested, differently spelled and list values', async () => {
    const app = await start((a) => a.post('/x', (_q, s) => void s.status(400).json({ message: 'no' })));
    await app.post('/x', {
      user: { newPassword: SECRET, 'api-key': SECRET, ACCESS_TOKEN: SECRET },
      cards: [{ cvv: '987', number: '4111 1111 1111 1111' }],
      loginOtp: 445566,
    });
    const log = await app.lastLog();
    const text = JSON.stringify(log);
    for (const leaked of [SECRET, '987', '4111', '445566']) expect(text).not.toContain(leaked);
  });

  it('hides secrets in the response body', async () => {
    const app = await start((a) =>
      a.post('/x', (_q, s) => void s.status(500).json({ message: 'failed', session: { refreshToken: SECRET } }))
    );
    await app.post('/x', { a: 1 });
    await app.lastLog();
    expect(app.raw.join()).not.toContain(SECRET);
  });

  it('hides the submitted value a validator echoes back', async () => {
    const app = await start((a) =>
      a.post('/x', (q, s) =>
        void s.status(400).json({ errors: [{ type: 'field', value: q.body.password, msg: 'Too short', path: 'password' }] })
      )
    );
    await app.post('/x', { password: SECRET });
    await app.lastLog();
    expect(app.raw.join()).not.toContain(SECRET);
  });

  it('hides secrets in error messages and stack traces', async () => {
    const app = await start((a) =>
      a.post('/x', (q) => {
        throw new Error(`login failed for ${q.body.password}, db mongodb://root:dbpass77@db.internal/app`);
      })
    );
    await app.post('/x', { password: SECRET });
    const log = await app.lastLog();
    expect(log.stackTrace).toContain('at ');
    expect(app.raw.join()).not.toContain(SECRET);
    expect(app.raw.join()).not.toContain('dbpass77');
    expect(log.errorMessage).toContain('db.internal');
  });

  it('hides the authorization header and cookies if the app echoes them', async () => {
    const app = await start((a) =>
      a.post('/x', (q, s) =>
        void s.status(401).json({ message: `bad credential ${q.headers.authorization} / ${q.headers.cookie}` })
      )
    );
    await app.post('/x', { a: 1 }, { authorization: 'Bearer abc123def456ghi', cookie: 'sid=cookieval99' });
    await app.lastLog();
    expect(app.raw.join()).not.toContain('abc123def456ghi');
    expect(app.raw.join()).not.toContain('cookieval99');
  });

  it('hides a token in the address', async () => {
    const app = await start((a) =>
      a.post('/reset/:token', (_q, s) => void s.status(410).json({ message: 'Link expired' }))
    );
    await app.post(`/reset/tok-9f8e7d6c`, {});
    const log = await app.lastLog();
    expect(log.endpoint).toBe('/reset/[hidden]');
  });

  it('hides secrets in form, text and binary bodies', async () => {
    const app = await start((a) => a.post('/x', (_q, s) => void s.status(400).json({ message: 'no' })));
    await app.post('/x', `email=a&password=${SECRET}`, { 'content-type': 'application/x-www-form-urlencoded' });
    await app.post('/x', `{"password":"${SECRET}"}`, { 'content-type': 'application/x-www-form-urlencoded' });
    await app.post('/x', `{"password":"${SECRET}"}`, { 'content-type': 'text/plain' });
    await app.post('/x', `{"password":"${SECRET}"}`, { 'content-type': 'application/octet-stream' });
    await app.lastLog(4);
    expect(app.raw.join()).not.toContain(SECRET);
    // A Buffer would otherwise be sent as a list of byte values.
    expect(app.raw.join()).not.toContain([...Buffer.from(SECRET)].join());
  });

  it('hides extra field names the customer lists', async () => {
    const app = await start((a) => a.post('/x', (_q, s) => void s.status(400).json({ message: 'no' })), {
      hideFields: ['patient_name'],
    });
    await app.post('/x', { patientName: 'Asha Rao', visit: 3 });
    const log = await app.lastLog();
    expect(log.requestBody).toEqual({ patientName: '[hidden]', visit: 3 });
  });

  it('sends no bodies at all when asked', async () => {
    const app = await start((a) => a.post('/x', (_q, s) => void s.status(400).json({ message: 'no', detail: 1 })), {
      sendBodies: false,
    });
    await app.post('/x', { visit: 3 });
    const log = await app.lastLog();
    expect(log.requestBody).toBeUndefined();
    expect(log.responseBody).toBeUndefined();
    expect(log.errorMessage).toBe('no');
  });

  it('hides secrets in logs sent by hand', async () => {
    const app = await start(() => undefined);
    app.client.sendLog({ endpoint: '/job', method: 'POST', statusCode: 500, requestBody: { password: SECRET } });
    await app.lastLog();
    await app.client.sendLogAsync({ endpoint: '/job', method: 'POST', statusCode: 500, errorMessage: `password=${SECRET}` });
    await app.lastLog(2);
    expect(app.raw.join()).not.toContain(SECRET);
  });

  it('does not change what the customer app itself sees or returns', async () => {
    let seen: unknown;
    const app = await start((a) =>
      a.post('/x', (q, s) => {
        seen = q.body;
        s.status(400).json({ message: 'no', token: 'returned-token' });
      })
    );
    const res = await app.post('/x', { password: SECRET });
    await app.lastLog();
    expect(seen).toEqual({ password: SECRET });
    expect(await res.json()).toEqual({ message: 'no', token: 'returned-token' });
  });
});

describe('what is recorded', () => {
  it('keeps the full address of a route inside a Router', async () => {
    const app = await start((a) => {
      const users = express.Router();
      users.get('/:id', (_q, s) => void s.status(404).json({ message: 'User not found' }));
      users.get('/:id/crash', () => {
        throw new Error('boom');
      });
      a.use('/api/users', users);
    });
    await fetch(app.url + '/api/users/7?tab=1');
    expect((await app.lastLog()).endpoint).toBe('/api/users/7');
    await fetch(app.url + '/api/users/7/crash');
    expect((await app.lastLog(2)).endpoint).toBe('/api/users/7/crash');
  });

  it('sends list, text and empty error bodies', async () => {
    const app = await start((a) => {
      a.get('/list', (_q, s) => void s.status(400).json([{ message: 'name is required' }]));
      a.get('/text', (_q, s) => void s.status(400).json('nope'));
      a.get('/null', (_q, s) => void s.status(400).json(null));
    });
    await fetch(app.url + '/list');
    expect((await app.lastLog()).responseBody).toEqual([{ message: 'name is required' }]);
    await fetch(app.url + '/text');
    expect((await app.lastLog(2)).responseBody).toBe('nope');
    await fetch(app.url + '/null');
    expect((await app.lastLog(3)).statusCode).toBe(400);
  });

  it('turns a list of messages into text', async () => {
    const app = await start((a) =>
      a.get('/x', (_q, s) => void s.status(400).json({ message: ['name is required', 'age is required'] }))
    );
    await fetch(app.url + '/x');
    expect((await app.lastLog()).errorMessage).toBe('name is required, age is required');
  });

  it('logs a thrown error once, and a success without bodies', async () => {
    const app = await start((a) => {
      a.get('/crash', () => {
        throw new Error('boom');
      });
      a.post('/ok', (_q, s) => void s.json({ secret: 1 }));
    });
    await fetch(app.url + '/crash');
    await app.lastLog();
    await app.post('/ok', { password: SECRET });
    const ok = await app.lastLog(2);
    await new Promise((r) => setTimeout(r, 50));
    expect(app.raw).toHaveLength(2);
    expect(ok.requestBody).toBeUndefined();
    expect(ok.responseBody).toBeUndefined();
  });
});
