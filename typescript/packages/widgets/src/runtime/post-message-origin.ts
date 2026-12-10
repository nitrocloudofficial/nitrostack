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
 * Policy governing trusted parent origins for widget `postMessage` communication.
 */
export interface OriginPolicy {
    /**
     * Explicit `targetOrigin` passed to `window.parent.postMessage(...)`.
     * Use a concrete `http:`/`https:` origin (e.g. `'https://app.example.com'`)
     * to pin communication to a single host, or `'*'` to explicitly opt into
     * wildcard targeting when `allowedOrigins` is not configured.
     */
    targetOrigin?: string;
    /**
     * Optional allowlist of trusted parent `http:`/`https:` origins.
     * When configured, inbound messages from non-listed origins are ignored and
     * outbound messages will never fall back to `'*'`.
     */
    allowedOrigins?: readonly string[];
}

/**
 * Inputs used to resolve the safest concrete `targetOrigin` for `window.parent.postMessage`.
 */
export interface ResolveTargetOriginOptions {
    /** Explicit `targetOrigin` prop configured on `WidgetLayout`. */
    explicitTargetOrigin?: string;
    /** Optional allowlist of trusted parent origins configured on `WidgetLayout`. */
    allowedOrigins?: readonly string[];
    /** Parent origin observed on an accepted incoming host `MessageEvent`. */
    observedParentOrigin?: string | null;
    /** Immediate parent origin from `window.location.ancestorOrigins?.[0]`. */
    ancestorOrigin?: string | null;
    /** Value of `document.referrer`. */
    referrer?: string | null;
    /** Current widget origin (`window.location.origin`), used to detect internal iframe navigation. */
    currentOrigin?: string | null;
    /** True when `window.parent` is known to be cross-origin relative to `window`. */
    isParentCrossOrigin?: boolean;
}

/**
 * Normalize an origin or URL string to a canonical `http:` or `https:` origin
 * (scheme + host + optional non-default port). Returns `null` for `'*'`,
 * opaque `'null'` origins, non-HTTP(S) schemes, or malformed inputs.
 */
export function normalizeOrigin(input?: string | null): string | null {
    if (typeof input !== 'string') {
        return null;
    }

    const trimmed = input.trim();
    if (!trimmed || trimmed === '*' || trimmed.toLowerCase() === 'null') {
        return null;
    }

    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            return null;
        }
        if (!parsed.origin || parsed.origin === 'null') {
            return null;
        }
        return parsed.origin;
    } catch {
        return null;
    }
}

function buildAllowedOriginSet(allowedOrigins: readonly string[]): Set<string> {
    const normalized = new Set<string>();
    for (const entry of allowedOrigins) {
        const origin = normalizeOrigin(entry);
        if (origin) {
            normalized.add(origin);
        }
    }
    return normalized;
}

/**
 * Determine whether an incoming `MessageEvent.origin` is permitted under the
 * configured `OriginPolicy`.
 *
 * - If `allowedOrigins` is configured, `eventOrigin` must normalize to one of
 *   the concrete origins in the allowlist (fail-closed if empty).
 * - Otherwise, if `targetOrigin` is configured and not `'*'`, `eventOrigin`
 *   must match the normalized `targetOrigin` (fail-closed if invalid).
 * - Otherwise (default zero-config or explicit `targetOrigin: '*'`), all
 *   origins are accepted for compatibility with dynamic/sandboxed embeds.
 */
export function isIncomingOriginAllowed(
    eventOrigin: string | null | undefined,
    policy: OriginPolicy = {},
): boolean {
    if (policy.allowedOrigins !== undefined) {
        const allowSet = buildAllowedOriginSet(policy.allowedOrigins);
        const normalized = normalizeOrigin(eventOrigin);
        return normalized !== null && allowSet.has(normalized);
    }

    if (policy.targetOrigin !== undefined) {
        const trimmed = policy.targetOrigin.trim();
        if (trimmed === '*') {
            return true;
        }
        const normalizedTarget = normalizeOrigin(trimmed);
        if (!normalizedTarget) {
            return false;
        }
        const normalizedEvent = normalizeOrigin(eventOrigin);
        return normalizedEvent !== null && normalizedEvent === normalizedTarget;
    }

    return true;
}

/**
 * Resolve the `targetOrigin` argument for `window.parent.postMessage(...)`.
 *
 * Resolution priority:
 * 1. Explicit `explicitTargetOrigin` (validated against `allowedOrigins` when set).
 * 2. Verified `observedParentOrigin` from an accepted host message (`event.origin`).
 * 3. Immediate `ancestorOrigin` (`window.location.ancestorOrigins?.[0]`).
 * 4. Origin derived from `document.referrer` (skipped if it matches `currentOrigin`
 *    while `isParentCrossOrigin` is true, which indicates internal iframe navigation).
 * 5. If `allowedOrigins` contains exactly one valid origin, that concrete origin;
 *    if `allowedOrigins` is configured with 0 or multiple origins, `null` (fail-closed,
 *    never broadcasts to `'*'`); otherwise `'*'` fallback for dynamic embeds.
 */
export function resolvePostMessageTargetOrigin(
    options: ResolveTargetOriginOptions = {},
): string | null {
    const allowSet =
        options.allowedOrigins !== undefined
            ? buildAllowedOriginSet(options.allowedOrigins)
            : null;
    const isAllowed = (origin: string): boolean => allowSet === null || allowSet.has(origin);

    if (options.explicitTargetOrigin !== undefined) {
        const trimmed = options.explicitTargetOrigin.trim();
        if (trimmed === '*') {
            return allowSet === null ? '*' : null;
        }
        const normalized = normalizeOrigin(trimmed);
        if (!normalized || !isAllowed(normalized)) {
            return null;
        }
        return normalized;
    }

    const observed = normalizeOrigin(options.observedParentOrigin);
    if (observed && isAllowed(observed)) {
        return observed;
    }

    const ancestor = normalizeOrigin(options.ancestorOrigin);
    if (ancestor && isAllowed(ancestor)) {
        return ancestor;
    }

    const refOrigin = normalizeOrigin(options.referrer);
    if (refOrigin) {
        const currentOrigin = normalizeOrigin(options.currentOrigin);
        const isStaleSelfReferrer = Boolean(
            options.isParentCrossOrigin && currentOrigin && refOrigin === currentOrigin,
        );
        if (!isStaleSelfReferrer && isAllowed(refOrigin)) {
            return refOrigin;
        }
    }

    if (allowSet !== null) {
        if (allowSet.size === 1) {
            return allowSet.values().next().value ?? null;
        }
        return null;
    }

    return '*';
}
