# Async media jobs example

A NitroStack HTTP MCP server demonstrating `text_to_video` submission, `query_tasks` polling, and separate OAuth scopes. It uses a one-second simulated renderer, in-memory state, and a placeholder result URL. No media provider account or credits are needed. Running the server does require an OAuth authorization server configured to issue signed access tokens for your resource.

Read the [async media jobs guide](../../../docs/guides/async-media-jobs.md) for the contract, permissions, native MCP Tasks alternative, and production considerations.

## Build

From the repository root, with Node.js 22 or newer:

```bash
cd typescript/packages/core
npm install
npm run build
cd ../../examples/async-media-jobs
npm install
npm run build
```

The example links to this checkout's `@nitrostack/core`, so build that package first.

## Test without a provider account

From this directory:

```bash
npm test
```

The tests create temporary RSA keys and a local JWKS endpoint, then start the example HTTP server with authentication enforced. A real MCP client verifies token audience validation, read/create scope separation, ownership, and successful polling. Other tests cover failure responses, input validation, expiry, and capacity. No external authorization or generation service is called. Local TCP listeners must be allowed.

The test command uses Node's `--test-force-exit` because the core package's public entry point installs a rate-limit cleanup interval. This exits after tests finish; it does not suppress test failures.

## Run with your authorization server

```bash
cp .env.example .env
# Replace the placeholder URLs with your authorization server configuration.
npm start
```

Configure your authorization server with the resource audience `http://localhost:3002/mcp` for this local example, and grant `generation.create` and `generation.read` independently. The example requires a JWKS endpoint, issuer, resource URI, and authorization-server URL. OAuth enforcement is always enabled here. Use HTTPS URLs for deployed services.

Connect an authenticated MCP client to `http://localhost:3002/mcp`. To test ordinary sessionful calls with a legacy client, set `NITRO_MCP_PROTOCOL_VERSION=2025-06-18` in `.env`. The default framework protocol selection is otherwise unchanged.

Try these calls:

1. With only `generation.read`, call `text_to_video`: access is denied.
2. With `generation.create`, call `text_to_video` with `{"prompt":"A bicycle in a park"}`: receive a `generationId` and `submitted` state.
3. With `generation.read` for the **same subject**, call `query_tasks` with `{"generationIds":["<returned UUID>"]}`: receive `processing`, then `succeed` with `works[].url`.
4. With a different subject, query the same ID: receive `Job not found`.
5. Submit with `{"prompt":"Failure example","simulateFailure":true}`: poll to a terminal `failed` state.

A token with both scopes can submit and poll. `generation.create` alone does not grant reads. Sending a tool call through an authenticated HTTP transport is required; passing a token as an ordinary tool argument is not the authentication mechanism.

## Files

- `src/index.ts`: HTTP server and enforced OAuth/JWKS configuration.
- `src/media.tools.ts`: validated tool inputs and existing NitroStack scope guards.
- `src/media-jobs.ts`: owner-bound job storage and simulated asynchronous rendering.
- `test/`: service/tool tests and an HTTP integration test using signed tokens.

This is application-level polling, not native MCP `tasks/get`. The server does not charge credits, persist jobs, host media, or guarantee a submission latency. For real workloads, replace the in-process callback and map with a durable queue, worker, and shared storage before deployment.
