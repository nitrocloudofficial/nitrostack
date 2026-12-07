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
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { Injectable } from '@nitrostack/core';

export type GenerationInput = { prompt: string; simulateFailure?: boolean };
export type Work = { url: string };
export type Generation = {
  generationId: string;
  status: 'submitted' | 'processing' | 'succeed' | 'failed';
  works?: Work[];
  error?: string;
};
type StoredGeneration = Generation & { owner: string; expiresAt: number };

@Injectable()
export class DemoRenderer {
  async render(input: GenerationInput): Promise<Work[]> {
    await delay(1000);
    if (input.simulateFailure) throw new Error('Simulated provider failure');
    // A placeholder only: this example does not generate or host a real video.
    return [{ url: 'https://example.com/demo-video.mp4' }];
  }
}

@Injectable({ deps: [DemoRenderer] })
export class MediaJobsService {
  private readonly jobs = new Map<string, StoredGeneration>();
  private readonly ttlMs = 15 * 60 * 1000;

  constructor(
    private readonly renderer: DemoRenderer,
    private readonly now: () => number = Date.now
  ) {}

  submit(owner: string, input: GenerationInput): Generation {
    this.removeExpired();
    if (this.jobs.size >= 100) throw new Error('Job capacity reached; try again later');
    const job: StoredGeneration = {
      generationId: randomUUID(),
      status: 'submitted',
      owner,
      expiresAt: this.now() + this.ttlMs,
    };
    this.jobs.set(job.generationId, job);
    // Return acceptance before starting work. An in-process callback is only
    // suitable for this demo; use a durable queue and worker in production.
    setImmediate(() => void this.run(job, input));
    return this.snapshot(job);
  }

  query(owner: string, generationIds: string[]): Generation[] {
    this.removeExpired();
    return generationIds.map((id) => {
      const job = this.jobs.get(id);
      // Do not reveal whether another user's identifier exists.
      if (!job || job.owner !== owner) throw new Error('Job not found');
      return this.snapshot(job);
    });
  }

  private async run(job: StoredGeneration, input: GenerationInput): Promise<void> {
    job.status = 'processing';
    try {
      job.works = await this.renderer.render(input);
      job.status = 'succeed';
    } catch {
      // Provider errors can contain credentials or private input. Do not expose them.
      job.error = 'Generation failed';
      job.status = 'failed';
    }
  }

  private snapshot(job: StoredGeneration): Generation {
    return {
      generationId: job.generationId,
      status: job.status,
      ...(job.works && { works: job.works.map((work) => ({ ...work })) }),
      ...(job.error && { error: job.error }),
    };
  }

  private removeExpired(): void {
    for (const [id, job] of this.jobs) {
      if (job.expiresAt <= this.now()) this.jobs.delete(id);
    }
  }
}
