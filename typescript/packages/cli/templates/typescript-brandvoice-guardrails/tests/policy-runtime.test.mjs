/**
 * Copyright 2025 Nitrostack Inc
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *     http://www.apache.org/licenses/LICENSE-2.0
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { startControlPlane } from '../dist/control-plane/server.js';
import { LocalPolicyStore } from '../dist/runtime/store/local.js';
import { PolicyService } from '../dist/modules/brandvoice/guardrails/policy-service.js';
import { runGuardedOperation } from '../dist/modules/brandvoice/guardrails/guarded-operation.js';
import { readTeamState, updateTeamState } from '../dist/modules/brandvoice/state/team-state.js';
import { street } from './mcp-fixture.mjs';

const team = 'social';
const config = {
  profile: 'demo', store: 'file', host: '127.0.0.1', adminPort: 0,
  cache: { ttlMs: 30000, maxStaleMs: 300000, pollMs: 2000 },
  webhook: { mode: 'activate', secrets: ['test-secret'] },
};
const by = { actor: 'owner', source: 'api' };

async function start(t) {
  const directory = await mkdtemp(join(tmpdir(), 'guardian-audit-'));
  const store = new LocalPolicyStore('file', directory);
  const service = await PolicyService.start(store, config, () => {});
  t.after(async () => {
    await service.close();
    await rm(directory, { recursive: true, force: true });
  });
  return { service, store, directory };
}

test('activation and its audit survive restart together, including a failed head write', async (t) => {
  const { service, directory } = await start(t);
  const { head, record } = await service.active(team);
  const draft = await service.createDraft(team, record.policy, by);
  const path = join(directory, 'policies.json');
  await rename(path, path + '.saved');
  await mkdir(path); // A directory cannot be replaced by the store's atomic file rename.
  await assert.rejects(service.activateVersion(team, draft.version, head.revision, by), error => ['EISDIR', 'EPERM', 'EACCES', 'ENOTEMPTY'].includes(error.code));
  assert.equal((await service.active(team)).head.revision, head.revision);
  await rm(path, { recursive: true });
  await rename(path + '.saved', path);
  const activated = await service.activateVersion(team, draft.version, head.revision, by);
  await service.close();

  const reopened = await PolicyService.start(new LocalPolicyStore('file', directory), config, () => {});
  try {
    await reopened.patchSettings(team, {}, activated.revision, by);
    const updates = await readTeamState(team, (state) => state.history.filter(e => e.event === 'UPDATED'));
    assert.deepEqual(updates.map(e => e.version), [activated.revision, activated.revision + 1]);
    assert.equal(updates[0].details.version, draft.version);
  } finally {
    await reopened.close();
  }
});

test('a failed webhook delivery can be retried and concurrent retries activate once', async (t) => {
  const { service, store } = await start(t);
  const server = startControlPlane(config, () => {});
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const body = JSON.stringify({ type: 'policy.activate', tenantId: team, expectedRevision: 1, settings: {} });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const send = () => fetch('http://127.0.0.1:' + server.address().port + '/guardrails/webhook', {
    method: 'POST', body, headers: {
      'x-nitro-delivery': 'delivery-1', 'x-nitro-timestamp': timestamp,
      'x-nitro-signature': createHmac('sha256', 'test-secret').update(timestamp + '.' + body).digest('hex'),
    },
  });
  const failure = t.mock.method(store, 'writeTeam', async () => { throw new Error('write failed'); });
  assert.equal((await send()).status, 500);
  assert.equal((await service.active(team)).head.revision, 1);
  failure.mock.restore();
  const responses = await Promise.all([send(), send()]);
  assert.deepEqual(responses.map(r => r.status), [200, 200]);
  const results = await Promise.all(responses.map(r => r.json()));
  assert.equal(results.filter(r => r.duplicate).length, 1);
  assert.equal((await service.active(team)).head.revision, 2);
});

test('mutation audit records the revision that evaluated the request', async (t) => {
  const { service } = await start(t);
  const { head } = await service.active(team);
  const cached = await service.provider.getActive(team, head.policyId);
  await service.patchSettings(team, {}, head.revision, by);
  t.mock.method(service.provider, 'getActive', async () => cached);
  const identity = { tenantId: team, principalId: team + '-agent', scopes: ['agent'], source: 'demo' };
  await updateTeamState(team, async state => {
    const result = await runGuardedOperation(state, identity, { tool: 'send_reply', args: { ...street, text: 'Thanks for asking.' } }, { requestId: 'replica-test' });
    assert.ok(result.executed);
    const events = state.history.filter(e => e.attempt === result.attempt);
    assert.deepEqual(events.map(e => [e.event, e.version]), [['ALLOW', head.revision], ['EXECUTED', head.revision]]);
  });
});
