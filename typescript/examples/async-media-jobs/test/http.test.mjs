/**
 * Copyright 2025 Nitrostack Inc
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

test(
  'HTTP calls validate signed tokens, separate scopes, and poll owned jobs',
  { timeout: 20000 },
  async (t) => {
    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test', alg: 'RS256', use: 'sig' };
    const issuer = createServer((_request, response) => {
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ keys: [jwk] }));
    });
    await new Promise((resolve) => issuer.listen(0, '127.0.0.1', resolve));
    t.after(
      () =>
        new Promise((resolve) => {
          issuer.closeAllConnections();
          issuer.close(resolve);
        })
    );
    const authUrl = `http://127.0.0.1:${issuer.address().port}`;

    const portProbe = createServer();
    await new Promise((resolve) => portProbe.listen(0, '127.0.0.1', resolve));
    const port = portProbe.address().port;
    await new Promise((resolve) => portProbe.close(resolve));
    const resource = `http://127.0.0.1:${port}/mcp`;
    const child = spawn(
      process.execPath,
      [fileURLToPath(new URL('../dist/index.js', import.meta.url))],
      {
        env: {
          ...process.env,
          RESOURCE_URI: resource,
          PORT: String(port),
          AUTH_SERVER_URL: authUrl,
          TOKEN_ISSUER: authUrl,
          JWKS_URI: `${authUrl}/jwks`,
          // Exercise ordinary sessionful tool calls with the v1 SDK client.
          NITRO_MCP_PROTOCOL_VERSION: '2025-06-18',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );
    let logs = '';
    for (const stream of [child.stdout, child.stderr]) {
      stream.on('data', (data) => {
        logs = (logs + data).slice(-12000);
      });
    }
    t.after(async () => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL');
        await once(child, 'exit');
      }
    });
    for (let attempt = 0; ; attempt++) {
      try {
        await fetch(resource);
        break;
      } catch {
        if (attempt >= 100 || child.exitCode !== null) assert.fail(`Server did not start: ${logs}`);
        await delay(50);
      }
    }

    function token(subject, scope, audience = resource) {
      const encode = (data) => Buffer.from(JSON.stringify(data)).toString('base64url');
      const payload = `${encode({ alg: 'RS256', kid: 'test', typ: 'JWT' })}.${encode({
        sub: subject,
        scope,
        iss: authUrl,
        aud: audience,
        exp: Math.floor(Date.now() / 1000) + 60,
      })}`;
      return `${payload}.${sign('RSA-SHA256', Buffer.from(payload), privateKey).toString('base64url')}`;
    }

    const unauthenticated = await fetch(resource, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(unauthenticated.status, 401);
    for (const badToken of [
      'invalid',
      token('alice', 'generation.create', 'https://wrong-audience.example'),
    ]) {
      const denied = await fetch(resource, {
        method: 'POST',
        headers: { Authorization: `Bearer ${badToken}`, 'Content-Type': 'application/json' },
        body: '{}',
      });
      assert.equal(denied.status, 401);
    }

    async function client(subject, scope) {
      const instance = new Client({ name: 'media-example-test', version: '1.0.0' });
      t.after(() => instance.close());
      await instance.connect(
        new StreamableHTTPClientTransport(new URL(resource), {
          requestInit: { headers: { Authorization: `Bearer ${token(subject, scope)}` } },
        })
      );
      return instance;
    }
    const writer = await client('alice', 'generation.create');
    const reader = await client('alice', 'generation.read');
    const otherReader = await client('bob', 'generation.read');
    const parse = (result) => {
      assert.notEqual(result.isError, true, JSON.stringify(result));
      return JSON.parse(result.content[0].text);
    };

    assert.equal(
      (await reader.callTool({ name: 'text_to_video', arguments: { prompt: 'Denied' } })).isError,
      true
    );
    const accepted = parse(
      await writer.callTool({ name: 'text_to_video', arguments: { prompt: 'A bicycle' } })
    );
    assert.equal(accepted.status, 'submitted');
    const poll = { name: 'query_tasks', arguments: { generationIds: [accepted.generationId] } };
    assert.equal((await writer.callTool(poll)).isError, true);
    assert.equal((await otherReader.callTool(poll)).isError, true);
    let job;
    for (let attempt = 0; attempt < 40; attempt++) {
      job = parse(await reader.callTool(poll)).tasks[0];
      if (job.status === 'succeed') break;
      await delay(50);
    }
    assert.equal(job.status, 'succeed');
    assert.equal(job.works[0].url, 'https://example.com/demo-video.mp4');
  }
);
