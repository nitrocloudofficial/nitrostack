import { describe, it, expect } from '@jest/globals';
import { z } from 'zod';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { NitroStackServer } from '../server.js';
import { Tool } from '../tool.js';
import { ModernProtocolAdapter } from '../protocol/modern-v2.adapter.js';
import type { ExecutionContext } from '../types.js';

describe('Client cancellation abortSignal propagation (#376)', () => {
  it('propagates client abort signal to tool handler on legacy CallToolRequestSchema path', async () => {
    const server = new NitroStackServer({
      name: 'abort-test',
      version: '1.0.0',
      logging: { level: 'error' },
    });

    let receivedSignal: AbortSignal | undefined;
    let sawAborted = false;
    let resolveStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      resolveStarted = resolve;
    });
    let resolveAborted!: () => void;
    const aborted = new Promise<void>((resolve) => {
      resolveAborted = resolve;
    });

    server.tool(
      new Tool({
        name: 'slow_tool',
        description: 'Waits for abort',
        inputSchema: z.object({}),
        handler: async (_input, context: ExecutionContext) => {
          receivedSignal = context.abortSignal;
          if (context.abortSignal) {
            context.abortSignal.addEventListener('abort', () => {
              sawAborted = true;
              resolveAborted();
            }, { once: true });
          }
          resolveStarted();
          let fallbackTimer: ReturnType<typeof setTimeout> | undefined;
          await Promise.race([
            aborted,
            new Promise<void>((resolve) => {
              fallbackTimer = setTimeout(resolve, 2000);
            }),
          ]);
          if (fallbackTimer) clearTimeout(fallbackTimer);
          return { aborted: sawAborted };
        },
      }),
    );

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const mcp = (server as any).mcpServer;
    await mcp.connect(serverTransport);

    const client = new Client({ name: 'test-client', version: '1.0.0' });
    await client.connect(clientTransport);

    const controller = new AbortController();
    const callPromise = client
      .callTool({ name: 'slow_tool', arguments: {} }, undefined, { signal: controller.signal })
      .catch((err) => err);

    await started;
    expect(receivedSignal).toBeDefined();
    expect(receivedSignal?.aborted).toBe(false);

    controller.abort();
    await aborted;
    await callPromise;

    expect(sawAborted).toBe(true);
    expect(receivedSignal?.aborted).toBe(true);

    await client.close();
    await mcp.close();
    (server as any).taskManager.destroy();
  });

  it('does not attach request abortSignal on task-augmented calls in legacy path', async () => {
    const server = new NitroStackServer({
      name: 'task-abort-test',
      version: '1.0.0',
      logging: { level: 'error' },
    });

    let receivedContextAbort: AbortSignal | undefined;
    let receivedTaskId: string | undefined;
    let resolveRan!: () => void;
    const ran = new Promise<void>((resolve) => {
      resolveRan = resolve;
    });

    server.tool(
      new Tool({
        name: 'async_task_tool',
        description: 'Task-augmented tool',
        taskSupport: 'optional',
        inputSchema: z.object({}),
        handler: async (_input, context: ExecutionContext) => {
          receivedContextAbort = context.abortSignal;
          receivedTaskId = context.task?.taskId;
          resolveRan();
          return { ok: true };
        },
      }),
    );

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const mcp = (server as any).mcpServer;
    await mcp.connect(serverTransport);

    const client = new Client({ name: 'test-client', version: '1.0.0' });
    await client.connect(clientTransport);

    await client.request(
      { method: 'tools/call', params: { name: 'async_task_tool', arguments: {}, task: {} } } as any,
      z.object({ task: z.any() }),
    );
    await ran;

    expect(receivedContextAbort).toBeUndefined();
    expect(receivedTaskId).toBeDefined();

    await client.close();
    await mcp.close();
    (server as any).taskManager.destroy();
  });

  it('forwards mcpReq.signal in ModernProtocolAdapter.buildContext and skips task-augmented calls', () => {
    const server = new NitroStackServer({
      name: 'modern-abort-test',
      version: '1.0.0',
      logging: { level: 'error' },
    });
    const adapter = new ModernProtocolAdapter(server as any);
    (adapter as any).stdioSessionId = 'stdio-test-session';

    const controller = new AbortController();
    const normalCtx = (adapter as any).buildContext(
      { mcpReq: { signal: controller.signal } },
      { toolName: 'demo' },
    ) as ExecutionContext;
    expect(normalCtx.abortSignal).toBe(controller.signal);

    const taskCtx = (adapter as any).buildContext(
      { mcpReq: { signal: controller.signal, params: { task: {} } } },
      { toolName: 'demo' },
    ) as ExecutionContext;
    expect(taskCtx.abortSignal).toBeUndefined();

    const taskFieldCtx = (adapter as any).buildContext(
      { task: { taskId: 't1' }, mcpReq: { signal: controller.signal } },
      { toolName: 'demo' },
    ) as ExecutionContext;
    expect(taskFieldCtx.abortSignal).toBeUndefined();

    (server as any).taskManager.destroy();
  });
});
