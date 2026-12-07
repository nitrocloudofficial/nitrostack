# Async media jobs with OAuth scope guards

A video render can take longer than an MCP client's tool-call timeout. Instead of keeping a `tools/call` request open until rendering finishes, submit a job, return its identifier, and expose a separate tool for checking progress.

This guide implements the application-level contract discussed in [issue #379](https://github.com/nitrocloudofficial/nitrostack/issues/379). The [runnable example](../../typescript/examples/async-media-jobs/README.md) uses a simulated renderer and does not contact Kling AI or charge credits.

## Choose the asynchronous contract

NitroStack also supports [native MCP Tasks](../sdk/typescript/20-mcp-tasks-guide.md). Prefer those when your client and server support task augmentation and the protocol's task lifecycle fits your application.

The pattern here works with ordinary tool calls, including clients without native task support:

```text
Client                       MCP server                    Worker
  | text_to_video(prompt)        |                            |
  |---------------------------->| validate identity + scope  |
  |                             | accept job                 |
  |<----------------------------| generationId, submitted    |
  |                             |--------------------------->| render
  | query_tasks(generationIds)   |                            |
  |---------------------------->| read owned job state       |
  |<----------------------------| processing                 |
  |                             |<---------------------------| store result
  | query_tasks(generationIds)   |                            |
  |---------------------------->|                            |
  |<----------------------------| succeed + works[].url      |
```

`generationId` is an application job identifier. `query_tasks` is a normal tool name; it is not the MCP `tasks/get` method. No `task` parameter or task capability negotiation is needed for this contract. Returning acceptance does not mean the media is ready.

## Separate read and create permissions

Use distinct scopes for each operation:

| Scope | Operation | Side effect |
| --- | --- | --- |
| `generation.read` | Check progress and retrieve owned results | No new generation |
| `generation.create` | Submit a new job | May consume credits with a real provider |
| `account.credit.read` | Optional account/credit lookup | Read only |

The example implements the first two scopes. A token with only `generation.create` cannot poll; request both scopes if the same client needs to submit and read. The read/create distinction is an application policy, not a pricing rule imposed by OAuth or MCP. Credit checks and billing still belong in the submission service.

Configure the authorization server to issue the scopes, and advertise supported scopes through `OAuthModule`:

```typescript
OAuthModule.forRoot({
  required: true,
  resourceUri: process.env.RESOURCE_URI!,
  audience: process.env.RESOURCE_URI!,
  authorizationServers: [process.env.AUTH_SERVER_URL!],
  issuer: process.env.TOKEN_ISSUER!,
  jwksUri: process.env.JWKS_URI!,
  scopesSupported: ['generation.read', 'generation.create'],
  allowInsecureTokenDecode: false,
});
```

The executable example validates that these environment values are present before starting. Use your own MCP server's public HTTPS resource URI in production, and issue tokens for that audience. RFC 9728 defines protected-resource metadata; advertising a scope there does not grant it. Token validation and tool-level guards enforce access. See the [OAuth guide](../sdk/typescript/11-oauth-authentication.md) for provider setup, metadata, and opaque-token introspection as an alternative to JWKS verification.

Apply authentication **before** the scope guard:

```typescript
@Tool({
  name: 'text_to_video',
  description: 'Submit a video job',
  inputSchema: z.object({ prompt: z.string().trim().min(1).max(2000) }),
})
@UseGuards(OAuthGuard, createScopeGuard(['generation.create']))
async submit(input: { prompt: string }, context: ExecutionContext) {
  if (!context.auth?.subject) throw new Error('Authenticated subject required');
  return this.jobs.submit(context.auth.subject, input);
}
```

The polling tool uses `@UseGuards(OAuthGuard, createScopeGuard(['generation.read']))`. These are NitroStack's existing guards, not new framework APIs. Serve this example through its configured HTTP transport with OAuth enforcement enabled. Never manufacture `context.auth` from unverified client input. Tool annotations such as `readOnlyHint` describe behavior; they do not enforce authorization.

## Submission and polling responses

The example exposes the following tool argument/result bodies. These are not complete JSON-RPC envelopes.

Submit with `text_to_video`:

```json
{ "prompt": "A bicycle moving through a park" }
```

Acceptance:

```json
{
  "generationId": "e625cf06-5815-42f3-b99a-152e5d2a23c0",
  "status": "submitted"
}
```

Poll with `query_tasks`:

```json
{ "generationIds": ["e625cf06-5815-42f3-b99a-152e5d2a23c0"] }
```

Completed result:

```json
{
  "tasks": [{
    "generationId": "e625cf06-5815-42f3-b99a-152e5d2a23c0",
    "status": "succeed",
    "works": [{ "url": "https://example.com/demo-video.mp4" }]
  }]
}
```

Jobs transition from `submitted` to `processing`, then `succeed` or `failed`. The spelling `succeed` matches the reference contract in the issue. In this example, `simulateFailure: true` on submission produces a terminal `failed` result with a generic error. The success URL is a placeholder, not generated media.

Use a bounded polling loop: wait between reads, back off when instructed by the provider, and stop on either terminal status or a client deadline. Never resubmit a paid generation merely because it is still processing. An expired token requires reauthentication, not a new generation request.

## Check ownership as well as scopes

A valid `generation.read` scope does not authorize reading every job. Store the validated token subject with the job and check it on every lookup. Bind to a tenant as well if your application is multi-tenant. The example returns the same `Job not found` error for unknown, expired, and foreign IDs, and rejects a batch containing any inaccessible ID without returning partial data.

Polling reads a snapshot; it does not start work or advance job state. Provider completion updates the state independently. Responses omit internal ownership fields and do not expose raw provider exceptions.

## Move the example to production

The example uses a bounded in-memory map and an in-process callback so you can inspect the entire flow. Its jobs expire after 15 minutes and disappear on restart. It is not a durable worker or a real provider integration.

For deployment:

- Persist the owner, state, provider ID, timestamps, and results in shared storage. Commit acceptance to a durable queue before returning an identifier; a serverless process may stop after the response.
- Use a separate worker or verified provider webhooks. Set provider timeouts and terminal failure states so jobs cannot remain `processing` forever.
- Add per-user quotas, concurrency limits, and billing checks. Use an idempotency key bound to the authenticated principal and request payload to avoid duplicate charges on submission retries.
- Expire results deliberately, support cancellation if the provider allows it, and use authorized or short-lived result URLs. Deleting a job record does not cancel an upstream render.
- Rate-limit polling and bound batch size. The demo accepts 1–20 UUIDs per query and at most 100 stored jobs; those limits are illustrative.

If consuming an external media MCP server, use that server's documented schemas, authorization server, resource audience, and granted scopes. Do not forward an access token issued for your NitroStack server to another provider. The issue links a third-party reference; this example deliberately has no dependency on that service or its availability.
