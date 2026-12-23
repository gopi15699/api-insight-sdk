import axios, { AxiosInstance } from 'axios';
import { createRedactor } from './redact';

export interface LogPayload {
  endpoint: string;
  method: string;
  statusCode: number;
  errorMessage?: string;
  stackTrace?: string;
  /** Usually an object, but any JSON value is accepted. */
  requestBody?: unknown;
  /** Usually an object, but any JSON value is accepted. */
  responseBody?: unknown;
  requestHeaders?: Record<string, string>;
  duration?: number;
  userAgent?: string;
  ip?: string;
  timestamp?: string;
}

export interface ApiInsightConfig {
  apiKey: string;
  host?: string;       // defaults to http://localhost:5000
  timeout?: number;    // ms, defaults to 3000
  debug?: boolean;
  /**
   * Extra field names whose values must never be sent, on top of the built-in
   * list (passwords, tokens, cookies, cards…). Case, `_` and `-` are ignored.
   * Example: ['email', 'date_of_birth'].
   */
  hideFields?: string[];
  /** Set to false to never send request or response bodies. Defaults to true. */
  sendBodies?: boolean;
}

export class ApiInsightClient {
  private http: AxiosInstance;
  private debug: boolean;
  private hideFields: string[];
  private sendBodies: boolean;

  constructor(config: ApiInsightConfig) {
    const host = config.host || 'http://localhost:5000';

    this.debug = config.debug || false;
    this.hideFields = config.hideFields || [];
    this.sendBodies = config.sendBodies !== false;
    this.http = axios.create({
      baseURL: `${host}/api`,
      timeout: config.timeout || 3000,
      headers: {
        'X-API-Key': config.apiKey,
        'Content-Type': 'application/json',
      },
    });
  }

  /**
   * Send a log entry to API Insight.
   * Fire-and-forget — errors are silently swallowed so the SDK never crashes your app.
   *
   * @param requestData Other parts of the request (headers, params…). Never sent:
   *   secrets found in them are hidden wherever the log repeats them.
   */
  sendLog(payload: LogPayload, requestData?: unknown): void {
    this.http
      .post('/logs', this.clean(payload, requestData))
      .then(() => {
        if (this.debug) console.log('[API Insight] Log sent:', payload.endpoint, payload.statusCode);
      })
      .catch((err) => {
        if (this.debug) console.error('[API Insight] Failed to send log:', err.message);
      });
  }

  /**
   * Async version — useful when you need to await the result.
   */
  async sendLogAsync(payload: LogPayload, requestData?: unknown): Promise<void> {
    await this.http.post('/logs', this.clean(payload, requestData));
  }

  /** The only way out of this class: every log passes through here. */
  private clean(payload: LogPayload, requestData?: unknown): LogPayload {
    try {
      const redactor = createRedactor(this.hideFields);
      // Not the response: `{ errors: { password: 'Too short' } }` would hide "Too short" everywhere.
      redactor.remember([requestData, payload.requestBody, payload.requestHeaders]);
      const { requestBody, responseBody, ...others } = payload;
      const rest = { ...others, endpoint: redactor.path(String(payload.endpoint)) };
      return redactor.value(this.sendBodies ? { ...rest, requestBody, responseBody } : rest) as LogPayload;
    } catch {
      // Something in the log could not be read. Send only what cannot hold a secret.
      return {
        endpoint: '[unreadable]',
        method: payload.method,
        statusCode: payload.statusCode,
        errorMessage: 'API Insight could not read this error',
        timestamp: payload.timestamp,
      };
    }
  }
}
