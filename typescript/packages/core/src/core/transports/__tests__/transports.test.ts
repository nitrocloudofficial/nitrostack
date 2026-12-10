import { jest, describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { EventEmitter } from 'events';

const mockGet = jest.fn();
const mockPost = jest.fn();
const mockUse = jest.fn();
const mockListen = jest.fn();
const mockSet = jest.fn();
const mockOptions = jest.fn();
const mockDelete = jest.fn();
const mockApp = {
    get: mockGet,
    post: mockPost,
    use: mockUse,
    listen: mockListen,
    set: mockSet,
    options: mockOptions,
    delete: mockDelete,
};
const mockExpress = jest.fn(() => mockApp);
(mockExpress as any).json = jest.fn();

jest.unstable_mockModule('express', () => ({
    default: mockExpress,
}));

// Mock http
const mockCreateServer = jest.fn();
class MockHttpServer {}
jest.unstable_mockModule('http', () => ({
    default: {
        createServer: mockCreateServer,
        Server: MockHttpServer,
    },
    createServer: mockCreateServer,
    Server: MockHttpServer,
}));

// Mock uuid
jest.unstable_mockModule('uuid', () => ({
    v4: jest.fn(() => 'test-uuid-1234'),
}));

// Mock fs
const mockReadFileSync = jest.fn(() => Buffer.from('fake-logo'));
jest.unstable_mockModule('fs', () => ({
    readFileSync: mockReadFileSync,
}));


const { StreamableHttpTransport } = await import('../streamable-http.js');
const { HttpServerTransport } = await import('../http-server.js');
const { DiscoveryHttpServer } = await import('../discovery-http-server.js');

describe('Transports', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    describe('StreamableHttpTransport', () => {
        it('should instantiate with default options', () => {
            const transport = new StreamableHttpTransport();
            expect(transport).toBeDefined();
            expect(mockSet).toHaveBeenCalledWith('x-powered-by', false);
            expect(mockSet).toHaveBeenCalledWith('trust proxy', true);
        });

        it('should instantiate with custom options', () => {
            const transport = new StreamableHttpTransport({
                port: 4000,
                host: '127.0.0.1',
                endpoint: '/api/mcp',
                enableSessions: true,
                enableCors: true,
            });
            expect(transport).toBeDefined();
        });

        it('should setup routes for POST, GET, DELETE', async () => {
            const transport = new StreamableHttpTransport({ endpoint: '/mcp' });
            const mockServer = {
                once: jest.fn((event: string, cb: any) => {
                    if (event === 'listening') cb();
                }),
                on: jest.fn(),
                removeListener: jest.fn(),
                close: jest.fn((cb: any) => cb()),
            };
            (mockListen as any).mockReturnValue(mockServer);
            await transport.start();

            // The /mcp endpoint is delegated to the official SDK transport for
            // all three verbs; only the health route lives alongside it.
            expect(mockPost).toHaveBeenCalledWith('/mcp', expect.any(Function));
            expect(mockGet).toHaveBeenCalledWith('/mcp', expect.any(Function));
            expect(mockGet).toHaveBeenCalledWith('/mcp/health', expect.any(Function));
            expect(mockDelete).toHaveBeenCalledWith('/mcp', expect.any(Function));
        });

        it('should setup CORS OPTIONS handler when enabled', async () => {
            const transport = new StreamableHttpTransport({ enableCors: true, endpoint: '/mcp' });
            const mockServer = {
                once: jest.fn((event: string, cb: any) => {
                    if (event === 'listening') cb();
                }),
                on: jest.fn(),
                removeListener: jest.fn(),
                close: jest.fn((cb: any) => cb()),
            };
            (mockListen as any).mockReturnValue(mockServer);
            await transport.start();

            expect(mockOptions).toHaveBeenCalledWith('/mcp', expect.any(Function));
        });

        it('should start HTTP server', async () => {
            const transport = new StreamableHttpTransport();
            const mockServer = {
                once: jest.fn((event: string, cb: any) => {
                    if (event === 'listening') cb();
                }),
                on: jest.fn(),
                removeListener: jest.fn(),
                close: jest.fn((cb: any) => cb()),
            };
            (mockListen as any).mockReturnValue(mockServer);

            await transport.start();
            expect(mockListen).toHaveBeenCalled();
        });

        it('should close server properly', async () => {
            const transport = new StreamableHttpTransport();
            const mockServer = {
                once: jest.fn((event: string, cb: any) => {
                    if (event === 'listening') cb();
                }),
                on: jest.fn(),
                removeListener: jest.fn(),
                close: jest.fn((cb: any) => cb()),
                listening: true,
            };
            (mockListen as any).mockReturnValue(mockServer);

            await transport.start();
            await transport.close();

            expect(mockServer.close).toHaveBeenCalled();
        });

        it('should accept an MCP server factory', () => {
            const transport = new StreamableHttpTransport();
            const factory = jest.fn();

            transport.setMcpServerFactory(factory as any);
            expect(transport).toBeDefined();
        });

        it('should register additional HTTP routes via on()', () => {
            const transport = new StreamableHttpTransport();
            const handler = jest.fn();

            transport.on('/custom-route', handler as any);
            expect(mockGet).toHaveBeenCalledWith('/custom-route', handler);
        });

        it('should load logo from NitroStack logo.png paths without referencing nitrocloud.png', () => {
            mockReadFileSync.mockImplementation(() => {
                throw new Error('ENOENT');
            });

            const transport = new StreamableHttpTransport();
            const attemptedPaths = mockReadFileSync.mock.calls.map((call: unknown[]) => String(call[0]));

            expect(attemptedPaths.length).toBeGreaterThan(0);
            expect(attemptedPaths.every((p) => p.endsWith('logo.png'))).toBe(true);
            expect(attemptedPaths.some((p) => p.includes('nitrocloud'))).toBe(false);
            expect(attemptedPaths.some((p) => p.includes('@nitrostack/core'))).toBe(true);

            // Falls back to embedded default logo in docs HTML with NitroStack alt text
            const html: string = (transport as any).generateDocumentationPage([], 'http://localhost:3000/mcp');
            expect(html).toMatch(/<img src="data:image\/png;base64,[^"]+" alt="NitroStack Logo" class="logo">/);

            mockReadFileSync.mockImplementation(() => Buffer.from('fake-logo'));
        });

        it('should align documentation page CSS variables and colors with NitroStack branding', () => {
            const transport = new StreamableHttpTransport();
            transport.setServerConfig({ name: 'Test MCP', version: '1.0.0', description: 'Docs branding test' });

            const html: string = (transport as any).generateDocumentationPage([], 'http://localhost:3000/mcp');

            // Dark theme (:root) brand tokens aligned with CLI branding.ts
            expect(html).toContain('--nitrostack-primary: #187cf4;');
            expect(html).toContain('--nitrostack-primary-rgb: 24, 124, 244;');
            expect(html).toContain('--nitrostack-accent: #05a3fd;');
            expect(html).toContain('--nitrostack-success: #2ab5a5;');
            expect(html).toContain('--primary: var(--nitrostack-primary);');
            expect(html).toContain('--accent: var(--nitrostack-accent);');
            expect(html).toContain('--success: var(--nitrostack-success);');

            // Light theme (.light) brand token overrides
            expect(html).toContain('--nitrostack-primary: #1468d6;');
            expect(html).toContain('--nitrostack-accent: #0284c7;');
            expect(html).toContain('--nitrostack-success: #1f9285;');

            // Copy feedback uses NitroStack success token rather than hardcoded emerald
            expect(html).toContain("btn.style.borderColor = 'var(--nitrostack-success)';");

            // Logo alt & zero legacy NitroCloud branding
            expect(html).toContain('alt="NitroStack Logo"');
            expect(html).toContain('https://nitrostack.ai');
            expect(html.toLowerCase()).not.toContain('nitrocloud');
        });
    });

    describe('HttpServerTransport', () => {
        beforeEach(() => {
            jest.clearAllMocks();
        });

        it('should setup routes on instantiation', () => {
            new HttpServerTransport({ port: 3000 });
            expect(mockUse).toHaveBeenCalled(); // CORS, JSON
            expect(mockGet).toHaveBeenCalledWith('/mcp/sse', expect.any(Function));
            expect(mockPost).toHaveBeenCalledWith('/mcp/message', expect.any(Function));
        });

        it('should setup OAuth routes if configured', () => {
            new HttpServerTransport({
                oauth: {
                    resourceUri: 'u',
                    authorizationServers: ['s']
                }
            });
            expect(mockGet).toHaveBeenCalledWith('/.well-known/oauth-protected-resource', expect.any(Function));
        });

        it('should start server', async () => {
            const transport = new HttpServerTransport();
            const mockServer = {
                once: jest.fn((event: string, cb: any) => {
                    if (event === 'listening') cb();
                }),
                on: jest.fn(),
                removeListener: jest.fn(),
            };
            (mockListen as any).mockReturnValue(mockServer);

            await transport.start();
            expect(mockListen).toHaveBeenCalled();
        });

        it('should close server properly', async () => {
            const transport = new HttpServerTransport();
            const mockServer = {
                once: jest.fn((event: string, cb: any) => {
                    if (event === 'listening') cb();
                }),
                on: jest.fn(),
                removeListener: jest.fn(),
                close: jest.fn((cb: any) => cb()),
                listening: true,
            };
            (mockListen as any).mockReturnValue(mockServer);

            await transport.start();
            await transport.close();

            expect(mockServer.close).toHaveBeenCalled();
        });

        it('should send messages to SSE clients', async () => {
            const transport = new HttpServerTransport();
            const mockServer = {
                once: jest.fn((event: string, cb: any) => {
                    if (event === 'listening') cb();
                }),
                on: jest.fn(),
                removeListener: jest.fn(),
            };
            (mockListen as any).mockReturnValue(mockServer);

            await transport.start();

            // send() won't throw even with no clients
            await expect(transport.send({
                jsonrpc: '2.0',
                method: 'test',
            })).resolves.toBeUndefined();
        });
    });

    describe('DiscoveryHttpServer', () => {
        it('should instantiate and start', async () => {
            const mockServer = {
                listen: jest.fn((port: number, cb: any) => cb()),
                on: jest.fn(),
                close: jest.fn((cb: any) => cb()),
                listening: true
            };
            (mockCreateServer as any).mockReturnValue(mockServer);

            const server = new DiscoveryHttpServer(3000, console);
            await server.start();

            expect(mockServer.listen).toHaveBeenCalledWith(3000, expect.any(Function));

            await server.stop();
            expect(mockServer.close).toHaveBeenCalled();
        });

        it('should handle start when already running', async () => {
            const mockServer = {
                listen: jest.fn((port: number, cb: any) => cb()),
                on: jest.fn(),
                close: jest.fn((cb: any) => cb()),
                listening: true
            };
            (mockCreateServer as any).mockReturnValue(mockServer);

            const server = new DiscoveryHttpServer(3000, console);
            await server.start();

            // Starting again should not throw
            await expect(server.start()).resolves.toBeUndefined();
        });

        it('should handle stop when not running', async () => {
            const mockServer = {
                listen: jest.fn((port: number, cb: any) => cb()),
                on: jest.fn(),
                close: jest.fn((cb: any) => cb()),
                listening: false
            };
            (mockCreateServer as any).mockReturnValue(mockServer);

            const server = new DiscoveryHttpServer(3000, console);

            // Stopping without starting should not throw
            await expect(server.stop()).resolves.toBeUndefined();
        });
    });
});
