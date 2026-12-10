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
const mockJsonMiddleware = jest.fn();
(mockExpress as any).json = jest.fn(() => mockJsonMiddleware);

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
jest.unstable_mockModule('fs', () => ({
    readFileSync: jest.fn(() => Buffer.from('fake-logo')),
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

        describe('CORS on vs off (Origin validation path)', () => {
            type ExpressMiddleware = (req: any, res: any, next: () => void) => void;

            const createMockReq = (method: string, headers: Record<string, string> = {}) => {
                const normalized = Object.fromEntries(
                    Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])
                );
                return {
                    method,
                    headers: normalized,
                    get: jest.fn((name: string) => normalized[name.toLowerCase()]),
                };
            };

            const createMockRes = () => {
                const headers: Record<string, string> = {};
                const res: any = {
                    headers,
                    statusCode: undefined as number | undefined,
                    jsonBody: undefined as unknown,
                    ended: false,
                    sentStatus: undefined as number | undefined,
                    setHeader: jest.fn((name: string, value: string) => {
                        headers[name] = value;
                        return res;
                    }),
                    status: jest.fn((code: number) => {
                        res.statusCode = code;
                        return res;
                    }),
                    json: jest.fn((body: unknown) => {
                        res.jsonBody = body;
                        return res;
                    }),
                    end: jest.fn(() => {
                        res.ended = true;
                        return res;
                    }),
                    sendStatus: jest.fn((code: number) => {
                        res.sentStatus = code;
                        return res;
                    }),
                };
                return res;
            };

            const getCustomMiddlewares = (): ExpressMiddleware[] =>
                mockUse.mock.calls
                    .map((call) => call[0])
                    .filter((fn): fn is ExpressMiddleware => typeof fn === 'function' && fn !== mockJsonMiddleware);

            const runMiddlewares = (middlewares: ExpressMiddleware[], req: any, res: any): boolean => {
                let index = 0;
                let completed = false;
                const next = () => {
                    if (index < middlewares.length) {
                        const mw = middlewares[index++];
                        mw(req, res, next);
                    } else {
                        completed = true;
                    }
                };
                next();
                return completed;
            };

            it('registers CORS middleware before JSON parser and answers OPTIONS preflight with 200 and headers when enableCors is true', async () => {
                const transport = new StreamableHttpTransport({ enableCors: true, endpoint: '/mcp' });
                const middlewares = getCustomMiddlewares();

                expect(middlewares).toHaveLength(1);
                expect(mockUse.mock.calls[0][0]).toBe(middlewares[0]);
                expect(mockUse.mock.calls[1][0]).toBe(mockJsonMiddleware);

                const req = createMockReq('OPTIONS', {
                    Origin: 'https://client.example.com',
                    Host: 'api.example.com',
                });
                const res = createMockRes();

                const nextCalled = runMiddlewares(middlewares, req, res);

                expect(nextCalled).toBe(false);
                expect(res.status).toHaveBeenCalledWith(200);
                expect(res.end).toHaveBeenCalled();
                expect(res.headers['Access-Control-Allow-Origin']).toBe('*');
                expect(res.headers['Access-Control-Allow-Methods']).toBe('GET, POST, DELETE, OPTIONS');
                expect(res.headers['Access-Control-Allow-Headers']).toContain('Mcp-Session-Id');
                expect(res.headers['Access-Control-Allow-Headers']).toContain('Authorization');
                expect(res.headers['Access-Control-Expose-Headers']).toContain('Mcp-Session-Id');

                // Route-level OPTIONS handler is also registered on start()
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

                const optionsCall = mockOptions.mock.calls.find((call) => call[0] === '/mcp');
                expect(optionsCall).toBeDefined();
                const routeRes = createMockRes();
                (optionsCall![1] as (req: any, res: any) => void)(req, routeRes);
                expect(routeRes.sendStatus).toHaveBeenCalledWith(200);

                await transport.close();
            });

            it('sets CORS headers and allows cross-origin POST requests through when enableCors is true (default)', () => {
                new StreamableHttpTransport();
                const middlewares = getCustomMiddlewares();
                expect(middlewares).toHaveLength(1);

                const req = createMockReq('POST', {
                    Origin: 'https://cross-origin.example.com',
                    Host: 'api.example.com',
                });
                const res = createMockRes();

                const nextCalled = runMiddlewares(middlewares, req, res);

                expect(nextCalled).toBe(true);
                expect(res.status).not.toHaveBeenCalledWith(403);
                expect(res.headers['Access-Control-Allow-Origin']).toBe('*');
                expect(res.headers['Access-Control-Allow-Methods']).toBe('GET, POST, DELETE, OPTIONS');
                expect(res.headers['Access-Control-Allow-Headers']).toContain('Content-Type');
                expect(res.headers['Access-Control-Expose-Headers']).toContain('MCP-Protocol-Version');
            });

            it('rejects mismatched Origin vs Host with 403 and sets no CORS headers when enableCors is false', async () => {
                const transport = new StreamableHttpTransport({ enableCors: false, endpoint: '/mcp' });
                const middlewares = getCustomMiddlewares();

                expect(middlewares).toHaveLength(1);
                expect(mockUse.mock.calls[0][0]).toBe(middlewares[0]);
                expect(mockUse.mock.calls[1][0]).toBe(mockJsonMiddleware);

                const req = createMockReq('POST', {
                    Origin: 'https://evil.example.com',
                    Host: 'api.example.com',
                });
                const res = createMockRes();

                const nextCalled = runMiddlewares(middlewares, req, res);

                expect(nextCalled).toBe(false);
                expect(res.status).toHaveBeenCalledWith(403);
                expect(res.json).toHaveBeenCalledWith({ error: 'Invalid Origin header' });
                expect(res.headers['Access-Control-Allow-Origin']).toBeUndefined();

                // Also verify port mismatch on non-localhost origin is rejected
                const portMismatchReq = createMockReq('POST', {
                    Origin: 'https://api.example.com:9000',
                    Host: 'api.example.com:3000',
                });
                const portMismatchRes = createMockRes();
                expect(runMiddlewares(middlewares, portMismatchReq, portMismatchRes)).toBe(false);
                expect(portMismatchRes.status).toHaveBeenCalledWith(403);
                expect(portMismatchRes.json).toHaveBeenCalledWith({ error: 'Invalid Origin header' });

                // Does not register CORS OPTIONS route when CORS is disabled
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
                expect(mockOptions).not.toHaveBeenCalledWith('/mcp', expect.any(Function));

                await transport.close();
            });

            it('allows matching Origin vs Host without setting CORS headers when enableCors is false', () => {
                new StreamableHttpTransport({ enableCors: false });
                const middlewares = getCustomMiddlewares();

                const req = createMockReq('POST', {
                    Origin: 'https://api.example.com:8443',
                    Host: 'api.example.com:8443',
                });
                const res = createMockRes();

                const nextCalled = runMiddlewares(middlewares, req, res);

                expect(nextCalled).toBe(true);
                expect(res.status).not.toHaveBeenCalled();
                expect(res.headers['Access-Control-Allow-Origin']).toBeUndefined();
            });

            it.each([
                'http://localhost:5173',
                'http://127.0.0.1:5173',
                'http://[::1]:5173',
            ])('allows localhost Origin (%s) when enableCors is false', (origin) => {
                new StreamableHttpTransport({ enableCors: false });
                const middlewares = getCustomMiddlewares();

                const req = createMockReq('POST', {
                    Origin: origin,
                    Host: 'api.example.com:3000',
                });
                const res = createMockRes();

                const nextCalled = runMiddlewares(middlewares, req, res);

                expect(nextCalled).toBe(true);
                expect(res.status).not.toHaveBeenCalled();
                expect(res.headers['Access-Control-Allow-Origin']).toBeUndefined();
            });

            it('allows requests missing Origin or Host header when enableCors is false', () => {
                new StreamableHttpTransport({ enableCors: false });
                const middlewares = getCustomMiddlewares();

                const noOriginRes = createMockRes();
                expect(
                    runMiddlewares(middlewares, createMockReq('POST', { Host: 'api.example.com' }), noOriginRes)
                ).toBe(true);
                expect(noOriginRes.status).not.toHaveBeenCalled();

                const noHostRes = createMockRes();
                expect(
                    runMiddlewares(middlewares, createMockReq('POST', { Origin: 'https://evil.example.com' }), noHostRes)
                ).toBe(true);
                expect(noHostRes.status).not.toHaveBeenCalled();
            });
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
