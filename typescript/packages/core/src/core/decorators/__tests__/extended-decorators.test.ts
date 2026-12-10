import { jest, describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import 'reflect-metadata';

// Cache Decorator Tests
import {
    Cache,
    getCacheMetadata,
    clearCache,
    InMemoryCacheStorage
} from '../cache.decorator.js';

describe('Cache Decorator', () => {
    beforeEach(async () => {
        await clearCache();
    });

    it('should register cache metadata', () => {
        class TestClass {
            @Cache({ ttl: 60 })
            method() { }
        }
        const instance = new TestClass();
        const metadata = getCacheMetadata(instance, 'method');
        expect(metadata).toEqual(expect.objectContaining({ ttl: 60 }));
    });

    it('should cache method results', async () => {
        const mockMethod = jest.fn((x: number) => x * 2);

        class TestClass {
            @Cache({ ttl: 100 })
            method(x: number) {
                return mockMethod(x);
            }
        }

        const instance = new TestClass();

        // First call
        const result1 = await instance.method(2);
        expect(result1).toBe(4);
        expect(mockMethod).toHaveBeenCalledTimes(1);

        // Second call - should be cached
        const result2 = await instance.method(2);
        expect(result2).toBe(4);
        expect(mockMethod).toHaveBeenCalledTimes(1);

        // Different arg - should call method
        const result3 = await instance.method(3);
        expect(result3).toBe(6);
        expect(mockMethod).toHaveBeenCalledTimes(2);
    });

    it('should respect TTL', async () => {
        const mockMethod = jest.fn(() => 'value');

        // Mock Date.now
        const realNow = Date.now;
        let currentTime = 1000;
        Date.now = jest.fn(() => currentTime);

        class TestClass {
            @Cache({ ttl: 1 }) // 1 second TTL
            method() { return mockMethod(); }
        }

        const instance = new TestClass();

        await instance.method();
        expect(mockMethod).toHaveBeenCalledTimes(1);

        // Advance time past TTL
        currentTime += 2000;

        await instance.method();
        expect(mockMethod).toHaveBeenCalledTimes(2);

        // Cleanup
        Date.now = realNow;
    });

    it('should generate keys using custom generator', async () => {
        const mockMethod = jest.fn(() => 'k');
        class TestClass {
            @Cache({ ttl: 10, key: (i: any) => `key:${i}` })
            method(i: number) { return mockMethod(); }
        }
        const instance = new TestClass();
        await instance.method(1);
        await instance.method(1);
        expect(mockMethod).toHaveBeenCalledTimes(1);
    });
});

// RateLimit Decorator Tests
import {
    RateLimit,
    getRateLimitMetadata,
    resetRateLimit,
    resetMethodRateLimit,
    InMemoryRateLimitStorage,
    RateLimitStorage,
} from '../rate-limit.decorator.js';
import { RateLimitError } from '../../errors.js';

describe('RateLimit Decorator', () => {
    beforeEach(() => {
        // Reset storage manually if needed, but we used different types mostly
        // The implementation uses a defaultStorage that is exported indirectly via resetRateLimit
    });

    it('should register rate limit metadata', () => {
        class TestClass {
            @RateLimit({ requests: 5, window: '1m' })
            method() { }
        }
        const instance = new TestClass();
        const metadata = getRateLimitMetadata(instance, 'method');
        expect(metadata).toEqual(expect.objectContaining({ requests: 5, window: '1m' }));
    });

    it('should enforce limits', async () => {
        class TestClass {
            @RateLimit({ requests: 2, window: '1m' })
            method() { return 'ok'; }
        }
        const instance = new TestClass();

        // Reset purely for test isolation in case of shared state
        await resetRateLimit('TestClass:method:anonymous');

        await expect(instance.method()).resolves.toBe('ok');
        await expect(instance.method()).resolves.toBe('ok');
        await expect(instance.method()).rejects.toThrow(/Rate limit exceeded/);
    });

    it('should parse window strings', () => {
        // Indirectly testing via success
        class TestClass {
            @RateLimit({ requests: 1, window: '1s' })
            method() { return 'ok'; }
        }
        expect(getRateLimitMetadata(new TestClass(), 'method')!.window).toBe('1s');
    });

    it('should expose resetAt and retryAfterSeconds when storage returns RateLimitResult', async () => {
        const storage = new InMemoryRateLimitStorage();
        const first = storage.increment('probe', 30_000);
        expect(first.count).toBe(1);
        expect(first.resetAt).toBeGreaterThan(Date.now());

        class TestClass {
            @RateLimit({ requests: 1, window: '1m', storage })
            async method() { return 'ok'; }
        }
        const instance = new TestClass();
        await expect(instance.method()).resolves.toBe('ok');

        let caught: unknown;
        try {
            await instance.method();
        } catch (err) {
            caught = err;
        }
        expect(caught).toBeInstanceOf(RateLimitError);
        const rlErr = caught as RateLimitError;
        expect(rlErr.message).toMatch(/Rate limit exceeded.*Try again in \d+s/);
        expect(rlErr.details).toEqual(
            expect.objectContaining({
                limit: 1,
                count: 2,
                window: '1m',
                resetAt: expect.any(Number),
                retryAfterSeconds: expect.any(Number),
            })
        );
    });

    it('should remain backwards-compatible with custom storage returning a plain number', async () => {
        const counts = new Map<string, number>();
        const legacyStorage: RateLimitStorage = {
            increment: (key) => {
                const next = (counts.get(key) ?? 0) + 1;
                counts.set(key, next);
                return next;
            },
            reset: (key) => { counts.delete(key); },
        };

        class LegacyTool {
            @RateLimit({ requests: 1, window: '1m', storage: legacyStorage })
            async run() { return 'ok'; }
        }
        const tool = new LegacyTool();
        await expect(tool.run()).resolves.toBe('ok');

        let caught: unknown;
        try {
            await tool.run();
        } catch (err) {
            caught = err;
        }
        expect(caught).toBeInstanceOf(RateLimitError);
        const rlErr = caught as RateLimitError;
        expect(rlErr.message).toBe('Rate limit exceeded. Maximum 1 requests per 1m');
        expect(rlErr.details).toEqual({ limit: 1, count: 2, window: '1m' });
    });

    it('should reset custom storage via resetRateLimit(key, storage) and resetMethodRateLimit', async () => {
        const customStorage = new InMemoryRateLimitStorage();
        class CustomStorageTool {
            @RateLimit({
                requests: 1,
                window: '1m',
                storage: customStorage,
                key: (ctx) => ctx.auth?.subject || 'anonymous',
            })
            async run(_input: unknown, _ctx?: unknown) { return 'ok'; }
        }
        const tool = new CustomStorageTool();
        const ctx = { auth: { subject: 'alice' } };

        await expect(tool.run({}, ctx)).resolves.toBe('ok');
        await expect(tool.run({}, ctx)).rejects.toThrow(RateLimitError);

        // Explicit storage passed to resetRateLimit
        await resetRateLimit('CustomStorageTool:run:alice', customStorage);
        await expect(tool.run({}, ctx)).resolves.toBe('ok');
        await expect(tool.run({}, ctx)).rejects.toThrow(RateLimitError);

        // Method-aware reset resolves storage from decorator metadata
        await resetMethodRateLimit(tool, 'run', 'alice');
        await expect(tool.run({}, ctx)).resolves.toBe('ok');
    });

    it('should fail closed by default and fail open when onStorageError is open', async () => {
        const brokenStorage: RateLimitStorage = {
            increment: async () => { throw new Error('Redis connection refused'); },
            reset: async () => { },
        };

        class FailClosedTool {
            @RateLimit({ requests: 5, window: '1m', storage: brokenStorage })
            async run(_input: unknown, _ctx?: unknown) { return 'ok'; }
        }
        class FailOpenTool {
            @RateLimit({ requests: 5, window: '1m', storage: brokenStorage, onStorageError: 'open' })
            async run(_input: unknown, _ctx?: unknown) { return 'ok'; }
        }

        const warn = jest.fn();
        const ctx = { logger: { info: jest.fn(), warn } };

        await expect(new FailClosedTool().run({}, ctx)).rejects.toThrow('Redis connection refused');
        await expect(new FailOpenTool().run({}, ctx)).resolves.toBe('ok');
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('failing open'));
    });
});

// HealthCheck Decorator Tests
import {
    HealthCheck,
    registerHealthCheck,
    getAllHealthChecks,
    getOverallHealth,
    HealthCheckInterface,
    isHealthCheck,
    HealthCheckResult
} from '../health-check.decorator.js';

describe('HealthCheck Decorator', () => {
    // Need to clear the global registry? It's not exposed well for clearing.
    // We can just use unique names for tests.

    it('should mark class as health check', () => {
        @HealthCheck({ name: 'test-hc' })
        class MyCheck implements HealthCheckInterface {
            check(): HealthCheckResult { return { status: 'up' }; }
        }
        expect(isHealthCheck(MyCheck)).toBe(true);
    });

    it('should register and execute checks', async () => {
        const checker = {
            check: jest.fn<() => Promise<HealthCheckResult>>().mockResolvedValue({ status: 'up' })
        };
        registerHealthCheck(checker, { name: 'reg-check' });

        const results = await getAllHealthChecks();
        expect(results['reg-check'].status).toBe('up');
        expect(checker.check).toHaveBeenCalled();
    });

    it('should report overall health', async () => {
        // Override with known state
        const good = { check: () => ({ status: 'up' } as HealthCheckResult) };
        const bad = { check: () => ({ status: 'down' } as HealthCheckResult) };

        registerHealthCheck(good, { name: 'good' });

        // At this point, if 'bad' from previous test exists?
        // The registry is global module state.
        // We might need to be careful.
        // registerHealthCheck just sets in map.

        // Let's rely on map overwrite.
        registerHealthCheck(bad, { name: 'bad' });

        const health = await getOverallHealth();
        expect(health.status).toBe('unhealthy');
        expect(health.checks['good'].status).toBe('up');
        expect(health.checks['bad'].status).toBe('down');
    });
});
