import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express, { Express, NextFunction, Request, Response } from 'express';
import { ApiInsightClient, createErrorMiddleware, createMiddleware } from '../src';
import type { ApiInsightConfig, LogPayload } from '../src';

export const listen = (handler: http.RequestListener): Promise<{ url: string; close: () => Promise<void> }> =>
  new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () =>
          new Promise((done) => {
            server.closeAllConnections();
            server.close(() => done());
          }),
      });
    });
  });

/**
 * Runs a customer's Express app with the SDK mounted, plus a stand-in for the
 * API Insight backend that records exactly what leaves the customer's server.
 */
export async function startCustomerApp(
  routes: (app: Express) => void,
  config: Partial<ApiInsightConfig> = {}
) {
  const raw: string[] = [];
  const collector = await listen((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      raw.push(body);
      res.writeHead(201).end('{}');
    });
  });

  const client = new ApiInsightClient({ apiKey: 'test', host: collector.url, ...config });
  const app = express();
  app.use(createMiddleware(client));
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
  app.use(express.text());
  app.use(express.raw());
  routes(app);
  app.use(createErrorMiddleware(client));
  app.use((err: Error & { statusCode?: number }, _req: Request, res: Response, _next: NextFunction) => {
    res.status(err.statusCode || 500).send('failed');
  });
  const server = await listen(app);

  return {
    url: server.url,
    client,
    raw,
    post: (path: string, body: unknown, headers: Record<string, string> = {}) =>
      fetch(server.url + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: typeof body === 'string' ? body : JSON.stringify(body),
      }),
    /** Waits for `count` logs to arrive and returns the last one. */
    async lastLog(count = 1): Promise<LogPayload> {
      for (let i = 0; i < 200 && raw.length < count; i++) await new Promise((r) => setTimeout(r, 10));
      if (raw.length < count) throw new Error(`expected ${count} logs, got ${raw.length}`);
      return JSON.parse(raw[raw.length - 1]);
    },
    close: () => Promise.all([server.close(), collector.close()]),
  };
}
