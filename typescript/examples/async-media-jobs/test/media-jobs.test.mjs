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
import { setImmediate as nextTurn } from 'node:timers/promises';
import { test } from 'node:test';
import { buildTools, OAuthModule } from '@nitrostack/core';
import { MediaJobsService } from '../dist/media-jobs.js';
import { MediaTools } from '../dist/media.tools.js';

const logger = { debug() {}, info() {}, warn() {}, error() {} };
const context = (scopes, subject = 'alice') => ({
  requestId: 'test',
  logger,
  auth: { authenticated: true, subject, scopes },
});

function fixture() {
  let complete;
  let fail;
  let clock = 0;
  const pending = new Promise((resolve, reject) => {
    complete = resolve;
    fail = reject;
  });
  const jobs = new MediaJobsService({ render: () => pending }, () => clock);
  const tools = new Map(buildTools(new MediaTools(jobs)).map((tool) => [tool.name, tool]));
  return {
    jobs,
    tools,
    complete,
    fail,
    advance: (ms) => {
      clock += ms;
    },
  };
}

test('submission returns before rendering; reads do not advance the job', async () => {
  const { jobs, complete } = fixture();
  const accepted = jobs.submit('alice', { prompt: 'A bicycle' });
  assert.equal(accepted.status, 'submitted');
  assert.deepEqual(jobs.query('alice', [accepted.generationId]), [accepted]);
  await nextTurn();
  assert.equal(jobs.query('alice', [accepted.generationId])[0].status, 'processing');
  complete([{ url: 'https://example.com/result.mp4' }]);
  await nextTurn();
  const result = jobs.query('alice', [accepted.generationId])[0];
  assert.equal(result.status, 'succeed');
  assert.equal(result.works[0].url, 'https://example.com/result.mp4');
  assert.equal('owner' in result, false);
  result.works[0].url = 'changed';
  assert.equal(
    jobs.query('alice', [accepted.generationId])[0].works[0].url,
    'https://example.com/result.mp4'
  );
});

test('provider failures become terminal results without exposing upstream error details', async () => {
  const { jobs, fail } = fixture();
  const accepted = jobs.submit('alice', { prompt: 'A bicycle' });
  await nextTurn();
  fail(new Error('Private upstream token and prompt'));
  await nextTurn();
  assert.deepEqual(jobs.query('alice', [accepted.generationId])[0], {
    generationId: accepted.generationId,
    status: 'failed',
    error: 'Generation failed',
  });
});

test("polling enforces ownership and expiry; a batch cannot expose another user's job", async () => {
  const { jobs, complete, advance } = fixture();
  const alice = jobs.submit('alice', { prompt: 'Alice' });
  const bob = jobs.submit('bob', { prompt: 'Bob' });
  assert.throws(() => jobs.query('bob', [alice.generationId]), /Job not found/);
  assert.throws(() => jobs.query('alice', [alice.generationId, bob.generationId]), /Job not found/);
  advance(15 * 60 * 1000);
  assert.throws(() => jobs.query('alice', [alice.generationId]), /Job not found/);
  complete([]);
  await nextTurn();
});

test('built NitroStack tools enforce independent read and create scopes before side effects', async () => {
  const { jobs, tools, complete } = fixture();
  const submit = tools.get('text_to_video');
  const query = tools.get('query_tasks');
  await assert.rejects(
    submit.execute({ prompt: 'Not allowed' }, context(['generation.read'])),
    /Insufficient scope/
  );
  const accepted = await submit.execute({ prompt: 'Allowed' }, context(['generation.create']));
  await assert.rejects(
    query.execute({ generationIds: [accepted.generationId] }, context(['generation.create'])),
    /Insufficient scope/
  );
  const result = await query.execute(
    { generationIds: [accepted.generationId] },
    context(['generation.read'])
  );
  assert.equal(result.tasks.length, 1);
  await assert.rejects(
    query.execute({ generationIds: [accepted.generationId] }, context(['generation.read'], 'bob')),
    /Job not found/
  );
  assert.equal(jobs.query('alice', [accepted.generationId]).length, 1);
  complete([]);
  await nextTurn();
});

test('missing authentication and malformed inputs are rejected', async () => {
  OAuthModule.forRoot({
    required: true,
    resourceUri: 'http://localhost/mcp',
    authorizationServers: ['https://auth.example'],
  });
  const { tools } = fixture();
  await assert.rejects(
    tools.get('text_to_video').execute({ prompt: 'No token' }, { requestId: 'test', logger }),
    /OAuth token required/
  );
  await assert.rejects(
    tools.get('text_to_video').execute({ prompt: '   ' }, context(['generation.create']))
  );
  await assert.rejects(
    tools.get('query_tasks').execute({ generationIds: [] }, context(['generation.read']))
  );
  await assert.rejects(
    tools
      .get('query_tasks')
      .execute({ generationIds: ['invalid-id'] }, context(['generation.read']))
  );
});

test('the demo bounds stored jobs and reclaims expired capacity', async () => {
  const { jobs, complete, advance } = fixture();
  for (let i = 0; i < 100; i++) jobs.submit('alice', { prompt: 'Example' });
  assert.throws(() => jobs.submit('alice', { prompt: 'Overflow' }), /capacity/);
  advance(15 * 60 * 1000);
  assert.equal(jobs.submit('alice', { prompt: 'After expiry' }).status, 'submitted');
  complete([]);
  await nextTurn();
});
