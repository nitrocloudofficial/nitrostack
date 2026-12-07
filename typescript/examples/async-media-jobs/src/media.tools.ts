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
import {
  Injectable,
  OAuthGuard,
  ToolDecorator as Tool,
  UseGuards,
  createScopeGuard,
  z,
  type ExecutionContext,
} from '@nitrostack/core';
import { MediaJobsService, type GenerationInput } from './media-jobs.js';

export const generationSchema = z.object({
  prompt: z.string().trim().min(1).max(2000),
  simulateFailure: z.boolean().optional().describe('Demo only: simulate a failed render'),
});
export const querySchema = z.object({
  generationIds: z.array(z.string().uuid()).min(1).max(20),
});

function subject(context: ExecutionContext): string {
  if (!context.auth?.subject) throw new Error('Authenticated subject required');
  return context.auth.subject;
}

@Injectable({ deps: [MediaJobsService] })
export class MediaTools {
  constructor(private readonly jobs: MediaJobsService) {}

  @Tool({
    name: 'text_to_video',
    description: 'Submit a simulated video job and return immediately. No credits are charged.',
    inputSchema: generationSchema,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  })
  @UseGuards(OAuthGuard, createScopeGuard(['generation.create']))
  async submit(input: GenerationInput, context: ExecutionContext) {
    return this.jobs.submit(subject(context), generationSchema.parse(input));
  }

  @Tool({
    name: 'query_tasks',
    description:
      'Read your own video job statuses and results. Does not create jobs or charge credits.',
    inputSchema: querySchema,
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  })
  @UseGuards(OAuthGuard, createScopeGuard(['generation.read']))
  async query(input: { generationIds: string[] }, context: ExecutionContext) {
    const { generationIds } = querySchema.parse(input);
    return { tasks: this.jobs.query(subject(context), generationIds) };
  }
}
