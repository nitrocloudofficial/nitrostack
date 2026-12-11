import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import type { NitroStackServer as NitroStackServerType } from '../server';
import { z } from 'zod';

// Mock dependencies, mirroring server.extended.test.ts so the tool-call handler
// can be reached without a transport.
jest.unstable_mockModule('@modelcontextprotocol/sdk/server/index.js', () => ({
    Server: jest.fn().mockImplementation(() => ({
        connect: jest.fn(),
        close: jest.fn().mockResolvedValue(undefined as never),
        addTool: jest.fn(),
        addResource: jest.fn(),
        addPrompt: jest.fn(),
        setRequestHandler: jest.fn(),
        onerror: jest.fn()
    }))
}));
jest.unstable_mockModule('@modelcontextprotocol/sdk/server/stdio.js', () => ({
    SSEServerTransport: jest.fn(),
    StdioServerTransport: jest.fn()
}));
jest.unstable_mockModule('../logger', () => ({
    createLogger: () => ({
        info: jest.fn(),
        error: jest.fn(),
        warn: jest.fn(),
        debug: jest.fn()
    })
}));
jest.unstable_mockModule('../transports/streamable-http.js', () => ({
    StreamableHttpTransport: jest.fn().mockImplementation(() => ({
        start: jest.fn(),
        close: jest.fn(),
        setToolsCallback: jest.fn(),
        setServerConfig: jest.fn(),
        setMcpServerFactory: jest.fn(),
        name: 'test',
        version: '1.0.0'
    }))
}));
jest.unstable_mockModule('../di/container.js', () => ({
    DIContainer: {
        getInstance: jest.fn().mockReturnValue({
            resolve: jest.fn(),
            register: jest.fn(),
            registerValue: jest.fn(),
            getInstances: jest.fn().mockReturnValue([]),
            instantiateAll: jest.fn()
        })
    }
}));
jest.unstable_mockModule('../builders.js', () => ({
    buildController: jest.fn().mockReturnValue({
        tools: [],
        resources: [],
        prompts: []
    })
}));
jest.unstable_mockModule('../module.js', () => ({
    Module: jest.fn((meta: any) => (target: any) => {
        Reflect.defineMetadata('nitro:module', meta, target);
        return target;
    }),
    isModule: jest.fn().mockReturnValue(true),
    getModuleMetadata: jest.fn().mockImplementation((m: any) => Reflect.getMetadata('nitro:module', m))
}));

const { Server: McpServer } = await import('@modelcontextprotocol/sdk/server/index.js');
const { NitroStackServer } = await import('../server');
const { CallToolRequestSchema } = await import('@modelcontextprotocol/sdk/types.js');

/** The tools/call handler the server registered on the MCP server. */
async function callToolHandler(server: NitroStackServerType) {
    await server.start();
    const mcpInstance = (McpServer as any).mock.results[0].value;
    const handler = mcpInstance.setRequestHandler.mock.calls.find(
        (c: any) => c[0] === CallToolRequestSchema
    )?.[1];
    if (!handler) {
        throw new Error('no tools/call handler was registered');
    }
    return handler;
}

describe('tool results that advertise an output schema', () => {
    const originalEnv = process.env.NITRO_MCP_PROTOCOL_VERSION;

    beforeEach(() => {
        jest.clearAllMocks();
        process.env.NITRO_MCP_PROTOCOL_VERSION = '2025-06-18';
    });

    afterAll(() => {
        if (originalEnv === undefined) {
            delete process.env.NITRO_MCP_PROTOCOL_VERSION;
        } else {
            process.env.NITRO_MCP_PROTOCOL_VERSION = originalEnv;
        }
    });

    it('sets structuredContent for a tool with an output schema and no component', async () => {
        const server = new NitroStackServer({ name: 'test', version: '1.0.0' });
        const tool = {
            name: 'report',
            outputSchema: z.object({ count: z.number() }),
            execute: jest.fn().mockImplementation(async () => ({ count: 2 })),
            hasComponent: () => false,
            getComponent: () => undefined,
            toMcpTool: () => ({ name: 'report' } as any)
        };
        server.tool(tool as any);
        const callTool = await callToolHandler(server);

        const result = await callTool({ params: { name: 'report', arguments: {} } });

        // MCP validates a result against the output schema a tool advertises,
        // so the object the tool returned has to be there as structured content.
        expect(result.structuredContent).toEqual({ count: 2 });
        expect(result.content).toEqual([{ type: 'text', text: JSON.stringify({ count: 2 }, null, 2) }]);
    });

    it('leaves a tool without an output schema and no component alone', async () => {
        const server = new NitroStackServer({ name: 'test', version: '1.0.0' });
        const tool = {
            name: 'plain',
            execute: jest.fn().mockImplementation(async () => ({ anything: true })),
            hasComponent: () => false,
            getComponent: () => undefined,
            toMcpTool: () => ({ name: 'plain' } as any)
        };
        server.tool(tool as any);
        const callTool = await callToolHandler(server);

        const result = await callTool({ params: { name: 'plain', arguments: {} } });

        expect(result.structuredContent).toBeUndefined();
    });

    it('keeps the component transform as the structured content when a component is attached', async () => {
        const server = new NitroStackServer({ name: 'test', version: '1.0.0' });
        const component = {
            id: 'c1',
            transformData: jest.fn().mockImplementation(async (data: any) => ({ transformed: data })),
            getWidgetMeta: jest.fn().mockImplementation(async () => ({ meta: 1 })),
            compile: jest.fn(async () => { }),
            getResourceUri: () => 'component://c1',
            getBundle: () => '<html></html>'
        };
        const tool = {
            name: 'widget',
            outputSchema: z.object({ val: z.number() }),
            execute: jest.fn().mockImplementation(async () => ({ val: 1 })),
            hasComponent: () => true,
            getComponent: () => component,
            toMcpTool: () => ({ name: 'widget' } as any)
        };
        server.tool(tool as any);
        const callTool = await callToolHandler(server);

        const result = await callTool({ params: { name: 'widget', arguments: {} } });

        expect(result.structuredContent).toEqual({ transformed: { val: 1 } });
    });
});
