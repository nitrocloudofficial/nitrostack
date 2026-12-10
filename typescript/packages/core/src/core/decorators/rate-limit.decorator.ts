import 'reflect-metadata';

const RATE_LIMIT_KEY = 'nitrostack:rate_limit';

/**
 * Rate limit options
 */
import { ExecutionContext } from '../types.js';
import { RateLimitError } from '../errors.js';

/**
 * Policy when a rate-limit storage backend throws during `increment()`:
 * - `'close'` (default): propagate the error and reject the request.
 * - `'open'`: log a warning and allow the request to proceed.
 */
export type RateLimitStorageErrorPolicy = 'close' | 'open';

/**
 * Structured result returned by `RateLimitStorage.increment()`.
 */
export interface RateLimitResult {
  /** Current request count within the active window */
  count: number;
  /** Epoch timestamp (in ms) when the current window resets */
  resetAt: number;
}

export interface RateLimitOptions {
  /** Maximum number of requests */
  requests: number;
  
  /** Time window (e.g., '1m', '1h', '1d') */
  window: string;
  
  /** Custom key generator (default: uses auth subject or IP) */
  key?: (context: ExecutionContext) => string;
  
  /** Storage for rate limit data */
  storage?: RateLimitStorage;
  
  /** Custom error message */
  message?: string;

  /** Behavior when `storage.increment()` throws (default: `'close'`) */
  onStorageError?: RateLimitStorageErrorPolicy;
}

/**
 * Rate limit storage interface.
 *
 * Returning a {@link RateLimitResult} exposes `resetAt` for retry hints;
 * returning a plain `number` remains supported for backwards compatibility.
 */
export interface RateLimitStorage {
  increment(
    key: string,
    windowMs: number
  ): Promise<number | RateLimitResult> | number | RateLimitResult;
  reset(key: string): Promise<void> | void;
}

/**
 * Default in-memory rate limit storage
 */
export class InMemoryRateLimitStorage implements RateLimitStorage {
  private limits = new Map<string, { count: number; resetAt: number }>();

  increment(key: string, windowMs: number): RateLimitResult {
    const now = Date.now();
    const limit = this.limits.get(key);
    
    // Reset if window expired
    if (!limit || limit.resetAt <= now) {
      const entry = {
        count: 1,
        resetAt: now + windowMs,
      };
      this.limits.set(key, entry);
      return { ...entry };
    }
    
    // Increment
    limit.count++;
    this.limits.set(key, limit);
    return { ...limit };
  }

  reset(key: string): void {
    this.limits.delete(key);
  }

  // Cleanup expired entries
  cleanup(): void {
    const now = Date.now();
    for (const [key, limit] of this.limits.entries()) {
      if (limit.resetAt <= now) {
        this.limits.delete(key);
      }
    }
  }
}

// Default storage instance
const defaultStorage = new InMemoryRateLimitStorage();

// Cleanup every minute (unref so background cleanup does not keep Node/test loops alive)
const cleanupInterval = setInterval(() => defaultStorage.cleanup(), 60000);
cleanupInterval.unref?.();

/**
 * Parse time window string to milliseconds
 */
function parseWindow(window: string): number {
  const match = window.match(/^(\d+)([smhd])$/);
  if (!match) {
    throw new Error(`Invalid time window format: ${window}. Use format like '1m', '1h', '1d'`);
  }
  
  const value = parseInt(match[1], 10);
  const unit = match[2];
  
  const multipliers: Record<string, number> = {
    s: 1000,
    m: 60 * 1000,
    h: 60 * 60 * 1000,
    d: 24 * 60 * 60 * 1000,
  };
  
  return value * multipliers[unit];
}

function normalizeIncrementResult(result: number | RateLimitResult): {
  count: number;
  resetAt?: number;
} {
  if (typeof result === 'number') {
    return { count: result };
  }
  return { count: result.count, resetAt: result.resetAt };
}

/**
 * Rate limit decorator - limits the number of requests per time window
 * 
 * @example
 * ```typescript
 * @Tool({ name: 'send_email', ... })
 * @RateLimit({ requests: 10, window: '1m' }) // 10 requests per minute
 * async sendEmail(input: Record<string, unknown>, context: ExecutionContext) {
 *   // Send email
 * }
 * 
 * // With custom key (per user)
 * @RateLimit({ 
 *   requests: 100, 
 *   window: '1h',
 *   key: (ctx) => ctx.auth?.subject || 'anonymous'
 * })
 * async createOrder(input: Record<string, unknown>, context: ExecutionContext) { }
 * ```
 */
export function RateLimit(options: RateLimitOptions): MethodDecorator {
  return (target: object, propertyKey: string | symbol, descriptor: PropertyDescriptor) => {
    const originalMethod = descriptor.value;
    const windowMs = parseWindow(options.window);
    const errorPolicy: RateLimitStorageErrorPolicy = options.onStorageError ?? 'close';
    
    descriptor.value = async function (...args: unknown[]) {
      const context = args[1] as ExecutionContext | undefined;
      const storage = options.storage || defaultStorage;
      
      // Generate rate limit key
      let rateLimitKey: string;
      if (options.key && context) {
        rateLimitKey = options.key(context);
      } else {
        // Default: use auth subject or 'anonymous'
        rateLimitKey = context?.auth?.subject || 'anonymous';
      }
      
      const fullKey = `${target.constructor.name}:${String(propertyKey)}:${rateLimitKey}`;
      
      // Check rate limit
      let count: number;
      let resetAt: number | undefined;
      try {
        const raw = await storage.increment(fullKey, windowMs);
        ({ count, resetAt } = normalizeIncrementResult(raw));
      } catch (storageError) {
        if (errorPolicy === 'open') {
          if (context?.logger) {
            const errMsg = storageError instanceof Error ? storageError.message : String(storageError);
            context.logger.warn(
              `[RateLimit] Storage error for key: ${fullKey}; failing open (${errMsg})`
            );
          }
          return await originalMethod.apply(this, args);
        }
        if (context?.logger) {
          const errMsg = storageError instanceof Error ? storageError.message : String(storageError);
          context.logger.warn(
            `[RateLimit] Storage error for key: ${fullKey}; failing closed (${errMsg})`
          );
        }
        throw storageError;
      }
      
      if (count > options.requests) {
        const retryAfterSeconds =
          resetAt !== undefined
            ? Math.max(1, Math.ceil((resetAt - Date.now()) / 1000))
            : undefined;
        const message =
          options.message ||
          (retryAfterSeconds !== undefined
            ? `Rate limit exceeded. Maximum ${options.requests} requests per ${options.window}. Try again in ${retryAfterSeconds}s`
            : `Rate limit exceeded. Maximum ${options.requests} requests per ${options.window}`);
        
        if (context?.logger) {
          context.logger.warn(`[RateLimit] Limit exceeded for key: ${fullKey}`);
        }
        
        const details: Record<string, unknown> = {
          limit: options.requests,
          count,
          window: options.window,
        };
        if (resetAt !== undefined) {
          details.resetAt = resetAt;
          details.retryAfterSeconds = retryAfterSeconds;
        }
        throw new RateLimitError(message, details);
      }
      
      if (context?.logger) {
        context.logger.info(`[RateLimit] Request ${count}/${options.requests} for key: ${fullKey}`);
      }
      
      // Execute original method
      return await originalMethod.apply(this, args);
    };
    
    // Store metadata
    Reflect.defineMetadata(RATE_LIMIT_KEY, options, target, propertyKey);
    
    return descriptor;
  };
}

/**
 * Get rate limit options from metadata
 */
export function getRateLimitMetadata(target: object, propertyKey: string | symbol): RateLimitOptions | undefined {
  return Reflect.getMetadata(RATE_LIMIT_KEY, target, propertyKey);
}

/**
 * Reset rate limit for a specific key in the given storage (defaults to the
 * built-in in-memory storage).
 */
export async function resetRateLimit(
  key: string,
  storage: RateLimitStorage = defaultStorage
): Promise<void> {
  await storage.reset(key);
}

/**
 * Reset the rate limit for a decorated method using the storage configured on
 * its `@RateLimit` metadata (falling back to the default in-memory storage).
 */
export async function resetMethodRateLimit(
  target: object,
  propertyKey: string | symbol,
  rateLimitKey: string = 'anonymous'
): Promise<void> {
  const metadata = getRateLimitMetadata(target, propertyKey);
  const storage = metadata?.storage ?? defaultStorage;
  const className = typeof target === 'function' ? target.name : target.constructor.name;
  const fullKey = `${className}:${String(propertyKey)}:${rateLimitKey}`;
  await storage.reset(fullKey);
}

