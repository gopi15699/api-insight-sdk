# Changelog

All notable changes to `api-insight-sdk` will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.3.1] - 2026-12-24

### Security

- **Long, specially made text can no longer slow your server down.** Hiding secrets
  in such text took far longer than it should, and your API waited for it.

## [1.3.0] - 2026-12-23

### Upgrading from 1.0.0

- **Every request is now recorded, not only errors.** 1.1.0 and 1.2.0 were never
  published, so this is new if you come from 1.0.0. Successful requests send the
  path, method, status, duration, IP address and user agent, without bodies.
  To keep the old behaviour: `createMiddleware(insight, { errorsOnly: true })`.
- **Update your API Insight backend too.** Older backends accept only 300 requests
  per 15 minutes from one address, so they drop logs once every request is recorded.

### Security

- **Secrets are hidden before a log leaves your server.** Values of fields such as
  passwords, tokens, API keys, cookies, card numbers and one-time codes are
  replaced with `[hidden]` in bodies, error messages, stack traces and paths,
  wherever they appear. This also covers logs sent by hand with `sendLog()`.
  Earlier versions sent failed requests with the whole request body.
- New options: `hideFields` for your own field names, and `sendBodies: false` to
  send no bodies at all.

### Fixed

- **Routes inside an `express.Router()` keep their full address.** A failed
  `/api/users/7` was recorded as `/7`, so unrelated errors could be grouped.
- Error bodies that are a list, plain text or `null` are sent as they are, and a
  `message` that is a list becomes text. Both used to be refused by the backend.
- Very large logs are shortened, and binary bodies are replaced by their size.
- The README now says that `host` must be set. Without it, logs go to
  `http://localhost:5000`.
- The lowest accepted `axios` version no longer has known security problems.

## [1.2.0] - 2026-10-08

### Fixed

- **No more double-logging of thrown errors.** When both `createMiddleware` and
  `createErrorMiddleware` are mounted, a thrown error was captured twice (once by
  the error middleware with its stack trace, and again by the response-finish
  handler). The error middleware now marks the response so the finish handler
  skips it — each failed request produces exactly one log.

## [1.1.0] - 2026-09-29

### Added

- **Full-traffic capture** — `createMiddleware` now records **every** request
  (success + failure) by default, so the dashboard can report total calls,
  success/failure counts, success rate, and unique IPs.
- **`MiddlewareOptions`** — `createMiddleware(client, options)`:
  - `errorsOnly` (default `false`) — restore the previous errors-only behaviour.
  - `ignorePaths` — skip paths like `['/health', '/metrics']`.

### Changed

- On the happy path, only lightweight fields are sent (endpoint, method, status,
  duration, IP, user agent). Request/response bodies and error messages are
  captured for failures (4xx/5xx) only — keeps success logs small and avoids
  capturing sensitive payloads.

## [1.0.0] - 2026-03-19

### Added

- **`ApiInsightClient`** — Core client with `sendLog()` (fire-and-forget) and `sendLogAsync()` (awaitable)
- **`createMiddleware()`** — Express middleware that automatically captures all 4xx/5xx responses
- **`createErrorMiddleware()`** — Express error middleware that captures unhandled thrown errors with stack traces
- **TypeScript types** — Full type definitions for `LogPayload` and `ApiInsightConfig`
- **Configurable options** — `apiKey`, `host`, `timeout`, `debug`
- **Zero overhead on happy paths** — Only activates on error responses (status >= 400)
- **Fire-and-forget design** — `sendLog()` never throws, never blocks the response path
- **Framework recipes** — Documentation for Express, Fastify, NestJS, and Next.js
