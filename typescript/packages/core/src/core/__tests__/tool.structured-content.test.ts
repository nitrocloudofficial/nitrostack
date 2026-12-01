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

/**
 * A tool with an `outputSchema` must return `structuredContent`, with or
 * without a widget component (issue #375).
 */

import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { NitroStackServer } from '../server.js';
import { Tool } from '../tool.js';

const doc = { url: 'https://example.com/doc' };
const outputSchema = z.object({ url: z.string() });

function createTools(): Tool[] {
  const base = { inputSchema: z.object({}) };
  return [
    new Tool({ ...base, name: 'typed', description: 'plain return', outputSchema, handler: async () => doc }),
    new Tool({
      ...base,
      name: 'typed_task',
      description: 'plain return, run as a task',
      outputSchema,
      taskSupport: 'optional',
      handler: async () => doc,
    }),
    new Tool({ ...base, name: 'untyped', description: 'no output schema', handler: async () => doc }),
    new Tool({
      ...base,
      name: 'typed_manual',
      description: 'builds its own result',
      outputSchema,
      handler: async () => ({
        content: [{ type: 'text', text: 'hand built' }],
        structuredContent: { url: 'https://example.com/manual' },
      }),
    }),
    new Tool({ ...base, name: 'typed_text', description: 'returns a string', outputSchema, handler: async () => 'text' }),
  ];
}

describe('structuredContent for tools with an outputSchema', () => {
  describe('legacy (2025) call path', () => {
    let server: NitroStackServer;
    let client: Client;

    beforeAll(async () => {
      server = new NitroStackServer({ name: 'structured-legacy', version: '1.0.0', protocolVersion: '2025-06-18' });
      for (const tool of createTools()) server.tool(tool);

      const widgetTool = new Tool({
        name: 'typed_widget',
        description: 'has a widget component',
        inputSchema: z.object({}),
        outputSchema,
        handler: async () => doc,
      });
      server.tool(widgetTool);
      // Attached after registration so no widget bundle is compiled.
      widgetTool.setComponent({
        transformData: async () => ({ url: 'https://example.com/from-widget' }),
        getWidgetMeta: async () => ({}),
        getResourceUri: () => 'ui://widget/typed',
        getResourceMetadata: () => ({}),
      } as never);

      const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
      await (server as unknown as { mcpServer: { connect: (t: unknown) => Promise<void> } }).mcpServer.connect(
        serverSide,
      );
      client = new Client({ name: 'jest-client', version: '1.0.0' });
      await client.connect(clientSide);
      // Listing makes the client enforce each advertised output schema.
      await client.listTools();
    });

    afterAll(async () => {
      await client.close();
      await server.stop().catch(() => undefined);
    });

    it('returns a plain object as structuredContent', async () => {
      const result = await client.callTool({ name: 'typed', arguments: {} });

      expect(result.structuredContent).toEqual(doc);
      expect(result.content).toEqual([{ type: 'text', text: JSON.stringify(doc, null, 2) }]);
    });

    it('adds no structuredContent without an outputSchema', async () => {
      const result = await client.callTool({ name: 'untyped', arguments: {} });

      expect(result.structuredContent).toBeUndefined();
    });

    it('keeps a result the handler built itself', async () => {
      const result = await client.callTool({ name: 'typed_manual', arguments: {} });

      expect(result.structuredContent).toEqual({ url: 'https://example.com/manual' });
      expect(result.content).toEqual([{ type: 'text', text: 'hand built' }]);
    });

    it('lets a widget component decide structuredContent', async () => {
      const result = await client.callTool({ name: 'typed_widget', arguments: {} });

      expect(result.structuredContent).toEqual({ url: 'https://example.com/from-widget' });
    });

    it('does not put a non-object result in structuredContent', async () => {
      // Raw request: callTool() would reject this on the client side.
      const result = await client.request(
        { method: 'tools/call', params: { name: 'typed_text', arguments: {} } },
        CallToolResultSchema,
      );

      expect(result.structuredContent).toBeUndefined();
      expect(result.content).toEqual([{ type: 'text', text: 'text' }]);
    });

    it('returns structuredContent from a task result', async () => {
      const anyResult = z.object({}).passthrough();
      const created = (await client.request(
        { method: 'tools/call', params: { name: 'typed_task', arguments: {}, task: { ttl: 60000 } } },
        anyResult,
      )) as { task: { taskId: string } };

      const result = (await client.request(
        { method: 'tasks/result', params: { taskId: created.task.taskId } },
        anyResult,
      )) as { structuredContent?: unknown };

      expect(result.structuredContent).toEqual(doc);
    });
  });

  describe('modern (2026-07-28) call path', () => {
    const MODERN = '2026-07-28';
    let server: NitroStackServer;
    let handler: { fetch: (req: Request) => Promise<Response>; close: () => Promise<void> };

    async function callTool(name: string): Promise<{ structuredContent?: unknown; isError?: boolean }> {
      const response = await handler.fetch(
        new Request('http://localhost/mcp', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            'MCP-Protocol-Version': MODERN,
            'Mcp-Method': 'tools/call',
            'Mcp-Name': name,
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: {
              name,
              arguments: {},
              _meta: {
                'io.modelcontextprotocol/protocolVersion': MODERN,
                'io.modelcontextprotocol/clientCapabilities': {},
                'io.modelcontextprotocol/clientInfo': { name: 'jest-client', version: '1.0.0' },
              },
            },
          }),
        }),
      );
      const text = await response.text();
      const json = response.headers.get('content-type')?.includes('text/event-stream')
        ? text
            .split('\n')
            .filter((line) => line.startsWith('data:'))
            .map((line) => line.slice('data:'.length))
            .pop()!
        : text;
      return JSON.parse(json).result;
    }

    beforeAll(async () => {
      server = new NitroStackServer({ name: 'structured-modern', version: '1.0.0', protocolVersion: MODERN });
      for (const tool of createTools()) server.tool(tool);
      const adapter = await (server as unknown as { getModernAdapter: () => Promise<any> }).getModernAdapter();
      handler = await adapter.getHttpHandler();
    });

    afterAll(async () => {
      await handler.close();
      await server.stop().catch(() => undefined);
    });

    it('returns a plain object as structuredContent', async () => {
      const result = await callTool('typed');

      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toEqual(doc);
    });

    it('adds no structuredContent without an outputSchema', async () => {
      const result = await callTool('untyped');

      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toBeUndefined();
    });

    it('keeps a result the handler built itself', async () => {
      const result = await callTool('typed_manual');

      expect(result.structuredContent).toEqual({ url: 'https://example.com/manual' });
    });
  });
});
