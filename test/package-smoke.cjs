/**
 * Checks the package as a customer gets it: installed from the packed file, on
 * whichever Node and Express are present. Run from a folder that has both:
 *   node package-smoke.cjs <folder with node_modules>
 * Plain CommonJS and http, because it also runs on Node 16.
 */
const assert = require('assert');
const http = require('http');
const path = require('path');

const folder = path.resolve(process.argv[2] || '.');
const load = (name) => require(require.resolve(name, { paths: [folder] }));
const express = load('express');
const { ApiInsightClient, createMiddleware, createErrorMiddleware } = load('api-insight-sdk');

const SECRET = 'Hunter2-very-secret';
const listen = (handler) =>
  new Promise((resolve) => {
    const server = http.createServer(handler).listen(0, '127.0.0.1', () => resolve(server));
  });

const call = (port, method, url, body) =>
  new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: url, headers: { 'content-type': 'application/json' } }, (res) => {
      res.resume().on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.end(body && JSON.stringify(body));
  });

(async () => {
  const logs = [];
  const backend = await listen((req, res) => {
    let text = '';
    req.on('data', (chunk) => (text += chunk)).on('end', () => {
      logs.push(JSON.parse(text));
      res.end('{}');
    });
  });

  const insight = new ApiInsightClient({ apiKey: 'aik_test', host: `http://127.0.0.1:${backend.address().port}` });
  const app = express();
  app.use(express.json());
  app.use(createMiddleware(insight));
  const api = express.Router();
  api.get('/ok', (_req, res) => res.json({ ok: true }));
  api.post('/login', (req, res) => res.status(401).json({ message: `Bad password ${req.body.password}` }));
  api.post('/boom', (req) => {
    throw new Error(`failed for ${req.body.password}`);
  });
  app.use('/api', api);
  app.use(createErrorMiddleware(insight));
  app.use((_err, _req, res, _next) => res.status(500).json({ message: 'oops' }));
  const server = await listen(app);
  const { port } = server.address();

  const body = { user: 'asha', password: SECRET };
  assert.strictEqual(await call(port, 'GET', `/api/ok?token=${SECRET}`), 200);
  assert.strictEqual(await call(port, 'POST', '/api/login', body), 401);
  assert.strictEqual(await call(port, 'POST', '/api/boom', body), 500);

  for (let i = 0; i < 100 && logs.length < 3; i++) await new Promise((r) => setTimeout(r, 50));
  assert.deepStrictEqual(logs.map((l) => `${l.endpoint} ${l.statusCode}`).sort(), ['/api/boom 500', '/api/login 401', '/api/ok 200']);
  assert.ok(!JSON.stringify(logs).includes(SECRET), 'the password was sent');

  const version = load('express/package.json').version;
  console.log(`ok: Node ${process.version}, Express ${version}, 3 logs, password hidden`);
  process.exit(0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
