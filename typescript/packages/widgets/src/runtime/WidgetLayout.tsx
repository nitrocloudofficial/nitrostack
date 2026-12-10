/**
 * Widget Layout Component
 * 
 * Handles all the RPC setup and window.openai initialization automatically.
 * Developers just wrap their widget content with this component.
 */

'use client';

import React, { useEffect, useRef, type ReactNode } from 'react';
import {
    isIncomingOriginAllowed,
    normalizeOrigin,
    resolvePostMessageTargetOrigin,
} from './post-message-origin.js';

export interface WidgetLayoutProps {
    children: ReactNode;
    /**
     * Optional callback when SDK is ready
     */
    onReady?: () => void;
    /**
     * Explicit `targetOrigin` passed to `window.parent.postMessage(...)`.
     *
     * When omitted, `WidgetLayout` automatically narrows the target origin when
     * possible using:
     * 1. The verified `event.origin` observed on an accepted parent message.
     * 2. `window.location.ancestorOrigins[0]` (when exposed by the browser).
     * 3. The origin parsed from `document.referrer` (unless it reflects internal
     *    same-origin iframe navigation under a cross-origin parent).
     * 4. `'*'` fallback for compatibility with dynamic/sandboxed embeds (such as
     *    ChatGPT or MCP Apps) when no concrete parent origin can be determined
     *    and `allowedOrigins` is not set.
     *
     * Provide a concrete origin (e.g. `'https://app.example.com'`) when the host
     * origin is known at build or runtime; inbound messages are then also
     * restricted to that origin.
     */
    targetOrigin?: string;
    /**
     * Optional allowlist of trusted parent origins (e.g. `['https://chatgpt.com', 'https://app.example.com']`).
     *
     * When configured:
     * - Inbound `message` events from non-listed origins are ignored.
     * - Outbound `postMessage` calls only target a concrete origin in the allowlist
     *   and will never fall back to `'*'`.
     */
    allowedOrigins?: readonly string[];
}

function getBrowserParentHints(): {
    ancestorOrigin: string | null;
    referrer: string | null;
    currentOrigin: string | null;
    isParentCrossOrigin: boolean;
} {
    if (typeof window === 'undefined') {
        return {
            ancestorOrigin: null,
            referrer: null,
            currentOrigin: null,
            isParentCrossOrigin: false,
        };
    }

    const locationWithAncestors = window.location as Location & {
        ancestorOrigins?: DOMStringList;
    };
    const ancestorOrigin =
        locationWithAncestors?.ancestorOrigins && locationWithAncestors.ancestorOrigins.length > 0
            ? locationWithAncestors.ancestorOrigins[0]
            : null;
    const referrer = typeof document !== 'undefined' ? document.referrer || null : null;
    const currentOrigin = window.location?.origin || null;

    let isParentCrossOrigin = false;
    try {
        if (window.parent && window.parent !== window) {
            const parentOrigin = window.parent.location?.origin;
            if (parentOrigin) {
                isParentCrossOrigin = parentOrigin !== currentOrigin;
            }
        }
    } catch {
        // Accessing window.parent.location throws SecurityError in cross-origin iframes.
        isParentCrossOrigin = true;
    }

    return {
        ancestorOrigin,
        referrer,
        currentOrigin,
        isParentCrossOrigin,
    };
}

/**
 * Widget Layout component that sets up the widget runtime
 * 
 * @example
 * ```tsx
 * export default function RootLayout({ children }) {
 *   return (
 *     <html lang="en">
 *       <body>
 *         <WidgetLayout>{children}</WidgetLayout>
 *       </body>
 *     </html>
 *   );
 * }
 * ```
 */
export function WidgetLayout({
    children,
    onReady,
    targetOrigin,
    allowedOrigins,
}: WidgetLayoutProps) {
    const observedParentOriginRef = useRef<string | null>(null);
    const originPolicyRef = useRef<{
        targetOrigin?: string;
        allowedOrigins?: readonly string[];
    }>({ targetOrigin, allowedOrigins });
    originPolicyRef.current = { targetOrigin, allowedOrigins };

    const getResolvedTargetOrigin = (): string | null => {
        const hints = getBrowserParentHints();
        return resolvePostMessageTargetOrigin({
            explicitTargetOrigin: originPolicyRef.current.targetOrigin,
            allowedOrigins: originPolicyRef.current.allowedOrigins,
            observedParentOrigin: observedParentOriginRef.current,
            ...hints,
        });
    };

    useEffect(() => {
        console.log('🔧 WidgetLayout: Setting up widget runtime');

        let rpcId = 0;
        const pendingRpcCalls = new Map<
            number,
            { resolve: Function; reject: Function; timer: ReturnType<typeof setTimeout> }
        >();

        // RPC helper to call parent methods
        const callParentRpc = (method: string, ...args: unknown[]) => {
            return new Promise((resolve, reject) => {
                const resolvedOrigin = getResolvedTargetOrigin();
                if (!resolvedOrigin) {
                    reject(
                        new Error(
                            `Blocked postMessage: unable to resolve a trusted targetOrigin for RPC "${method}"`
                        )
                    );
                    return;
                }

                const id = ++rpcId;
                // Timeout after 5 seconds
                const timer = setTimeout(() => {
                    if (pendingRpcCalls.has(id)) {
                        pendingRpcCalls.delete(id);
                        reject(new Error(`RPC timeout: ${method}`));
                    }
                }, 5000);
                pendingRpcCalls.set(id, { resolve, reject, timer });

                window.parent.postMessage({
                    type: 'NITRO_WIDGET_RPC',
                    method,
                    args,
                    id
                }, resolvedOrigin);
            });
        };

        // Listen for messages from parent
        const handleMessage = (event: MessageEvent) => {
            const messageType = event.data?.type;
            if (
                messageType !== 'NITRO_INJECT_OPENAI' &&
                messageType !== 'NITRO_WIDGET_RPC_RESPONSE' &&
                messageType !== 'TOOL_OUTPUT'
            ) {
                return;
            }

            // Ignore messages originating from another frame (such as a child iframe or popup)
            // when the browser populates event.source.
            if (event.source != null && window.parent !== window && event.source !== window.parent) {
                return;
            }

            if (!isIncomingOriginAllowed(event.origin, originPolicyRef.current)) {
                return;
            }

            const verifiedOrigin = normalizeOrigin(event.origin);
            if (verifiedOrigin) {
                observedParentOriginRef.current = verifiedOrigin;
            }

            // Handle openai data injection
            if (messageType === 'NITRO_INJECT_OPENAI') {
                console.log('📦 WidgetLayout: Received window.openai data from parent');

                const data = event.data.data;

                // Set up window.openai with data + RPC functions
                (window as any).openai = {
                    ...data,

                    // Functions that call back to parent via RPC
                    setWidgetState: async (state: Record<string, unknown>) => {
                        await callParentRpc('setWidgetState', state);
                    },

                    callTool: async (name: string, args: Record<string, unknown>) => {
                        return await callParentRpc('callTool', name, args);
                    },

                    sendFollowUpMessage: async (payload: { prompt?: string } | string) => {
                        const prompt = typeof payload === 'string' ? payload : payload?.prompt || '';
                        await callParentRpc('sendFollowUpMessage', { prompt });
                    },

                    openExternal: ({ href }: { href: string }) => {
                        callParentRpc('openExternal', { href }).catch((err) => {
                            console.error('WidgetLayout openExternal RPC failed:', err);
                        });
                    },

                    requestClose: () => {
                        callParentRpc('requestClose').catch((err) => {
                            console.error('WidgetLayout requestClose RPC failed:', err);
                        });
                    },

                    requestDisplayMode: async ({ mode }: { mode: 'inline' | 'pip' | 'fullscreen' }) => {
                        return await callParentRpc('requestDisplayMode', { mode });
                    },
                };

                // Also set up MCP Apps compatible interface
                // This provides compatibility with @modelcontextprotocol/ext-apps
                (window as any).__MCP_APP_CONTEXT__ = {
                    // Context data
                    toolInput: data.toolInput,
                    toolOutput: data.toolOutput,
                    theme: data.theme,
                    locale: data.locale,
                    displayMode: data.displayMode,
                    maxHeight: data.maxHeight,
                    // API methods (proxy to window.openai)
                    callTool: (window as any).openai.callTool,
                    requestDisplayMode: (window as any).openai.requestDisplayMode,
                    requestClose: (window as any).openai.requestClose,
                    openExternal: (window as any).openai.openExternal,
                    sendFollowUpMessage: (window as any).openai.sendFollowUpMessage,
                };

                // Dispatch ready event
                const readyEvent = new CustomEvent('openai:ready');
                window.dispatchEvent(readyEvent);

                // Also dispatch MCP Apps ready event
                const mcpReadyEvent = new CustomEvent('mcp:ready');
                window.dispatchEvent(mcpReadyEvent);

                console.log('✅ WidgetLayout: window.openai and __MCP_APP_CONTEXT__ initialized');

                // Call onReady callback if provided
                onReady?.();
            }

            // Handle RPC responses
            if (messageType === 'NITRO_WIDGET_RPC_RESPONSE') {
                const { id, result, error } = event.data;
                const pending = pendingRpcCalls.get(id);

                if (pending) {
                    clearTimeout(pending.timer);
                    pendingRpcCalls.delete(id);
                    if (error) {
                        pending.reject(new Error(error));
                    } else {
                        pending.resolve(result);
                    }
                }
            }

            // Handle legacy toolOutput for backward compatibility
            if (messageType === 'TOOL_OUTPUT' && event.data?.data) {
                console.log('📦 WidgetLayout: Received legacy toolOutput');
                if ((window as any).openai) {
                    (window as any).openai.toolOutput = event.data.data;
                }
            }
        };

        // Signals a co-loaded widget-polyfill that this component owns window.openai
        // setup and the openai:ready event. Must be set together with the listener:
        // the flag is only true while we are actually able to answer an injection.
        (window as any).__nitroWidgetLayoutActive = true;
        window.addEventListener('message', handleMessage);
        console.log('✅ WidgetLayout: Message listener registered');

        return () => {
            console.log('🔧 WidgetLayout: Cleaning up');
            for (const pending of pendingRpcCalls.values()) {
                clearTimeout(pending.timer);
            }
            pendingRpcCalls.clear();
            observedParentOriginRef.current = null;
            delete (window as any).__nitroWidgetLayoutActive;
            window.removeEventListener('message', handleMessage);
        };
    }, [onReady]);

    // Set up ResizeObserver to track content height
    useEffect(() => {
        // Reset body margins/padding for accurate measurement
        document.body.style.margin = '0';
        document.body.style.padding = '0';
        document.body.style.overflow = 'hidden';

        const contentWrapper = document.getElementById('nitro-widget-content');
        if (!contentWrapper) return;

        const resizeObserver = new ResizeObserver((entries) => {
            for (const entry of entries) {
                const resolvedOrigin = getResolvedTargetOrigin();
                if (!resolvedOrigin) continue;

                const height = entry.contentRect.height;
                const finalHeight = Math.ceil(height) + 16;
                console.log('📐 Widget content height:', height, '→ sending:', finalHeight);
                // Send height update to parent
                window.parent.postMessage({
                    type: 'NITRO_WIDGET_RESIZE',
                    height: finalHeight // Add small buffer
                }, resolvedOrigin);
            }
        });

        resizeObserver.observe(contentWrapper);

        return () => {
            resizeObserver.disconnect();
        };
    }, []);

    return <div id="nitro-widget-content">{children}</div>;
}
