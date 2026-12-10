# @nitrostack/widgets

React SDK for building interactive widget UIs that render with NitroStack MCP
tool outputs.

[![npm version](https://img.shields.io/npm/v/@nitrostack/widgets?style=flat-square)](https://www.npmjs.com/package/@nitrostack/widgets)
[![npm downloads](https://img.shields.io/npm/dm/@nitrostack/widgets?style=flat-square)](https://www.npmjs.com/package/@nitrostack/widgets)
[![license](https://img.shields.io/badge/license-Apache%202.0-blue?style=flat-square)](https://opensource.org/licenses/Apache-2.0)

## Installation

```bash
npm install @nitrostack/widgets react react-dom
```

## What You Get

- `useWidgetSDK()` for data and host interaction
- Theme/display helpers for adaptive UI behavior
- State helpers for interactive widget flows
- Compatibility with NitroStudio widget previews

## Quick Example

```tsx
'use client';

import { useWidgetSDK } from '@nitrostack/widgets';

export default function ProductCard() {
  const { isReady, getToolOutput } = useWidgetSDK();
  const data = getToolOutput<{ name: string; price: number }>();

  if (!isReady || !data) return <div>Loading...</div>;

  return (
    <div>
      <h3>{data.name}</h3>
      <p>${data.price}</p>
    </div>
  );
}
```

## Security & `postMessage` Origins

`WidgetLayout` bridges widget RPC calls (`NITRO_WIDGET_RPC`) and resize events (`NITRO_WIDGET_RESIZE`) to `window.parent` via `postMessage`.

### Automatic Origin Narrowing & Backwards Compatibility

When neither `targetOrigin` nor `allowedOrigins` is specified (e.g., for dynamic embeds such as ChatGPT or MCP Apps where the parent origin is not known at build time), `WidgetLayout` automatically narrows the outbound `targetOrigin` in priority order:

1. Verified `event.origin` observed from an accepted parent host message (`NITRO_INJECT_OPENAI`, `NITRO_WIDGET_RPC_RESPONSE`, or `TOOL_OUTPUT`).
2. `window.location.ancestorOrigins[0]` (when exposed by the browser).
3. The origin parsed from `document.referrer` (unless it reflects an internal same-origin navigation under a cross-origin parent).
4. `'*'` fallback only when no concrete parent origin can be inferred.

### Hardening Known Host Deployments (Widget Side)

When your widget is embedded in known host origin(s), pass `targetOrigin` or `allowedOrigins` on `<WidgetLayout>` to enforce strict inbound and outbound origin checks (fail-closed; never falls back to `'*'`):

```tsx
import { WidgetLayout } from '@nitrostack/widgets';

// Single known host
<WidgetLayout targetOrigin="https://app.example.com">
  {children}
</WidgetLayout>

// Multiple trusted hosts (e.g. production + local preview)
<WidgetLayout allowedOrigins={['https://app.example.com', 'http://localhost:3000']}>
  {children}
</WidgetLayout>
```

### Recommended Host-Side `message` Listener Pattern

Host applications embedding NitroStack widgets in an `<iframe>` **must** validate both `event.origin` and `event.source` before handling widget RPC calls, and reply using the verified `event.origin` rather than `'*'`:

```ts
const TRUSTED_WIDGET_ORIGINS = new Set(['https://widgets.example.com']);

window.addEventListener('message', async (event: MessageEvent) => {
  // 1. Verify the message came from a trusted widget origin
  if (!TRUSTED_WIDGET_ORIGINS.has(event.origin)) return;

  // 2. Verify the message came from the expected widget iframe
  if (event.source !== widgetIframe.contentWindow) return;

  const msg = event.data;
  if (!msg || typeof msg !== 'object') return;

  if (msg.type === 'NITRO_WIDGET_RESIZE' && typeof msg.height === 'number') {
    widgetIframe.style.height = `${msg.height}px`;
    return;
  }

  if (msg.type === 'NITRO_WIDGET_RPC') {
    try {
      const result = await handleWidgetRpc(msg.method, msg.args);
      widgetIframe.contentWindow?.postMessage(
        { type: 'NITRO_WIDGET_RPC_RESPONSE', id: msg.id, result },
        event.origin,
      );
    } catch (error) {
      widgetIframe.contentWindow?.postMessage(
        {
          type: 'NITRO_WIDGET_RPC_RESPONSE',
          id: msg.id,
          error: error instanceof Error ? error.message : String(error),
        },
        event.origin,
      );
    }
  }
});
```

## NitroStudio

NitroStudio is the fastest way to test widget output and interaction behavior in
real MCP workflows.

- Download: <https://nitrostack.ai/studio>
- Widgets guide: <https://docs.nitrostack.ai/sdk/typescript/ui/widgets>

## Links

- Widgets docs: <https://docs.nitrostack.ai/sdk/typescript/ui/widgets>
- Full docs: <https://docs.nitrostack.ai>
- Source: <https://github.com/nitrocloudofficial/nitrostack>
- npm: <https://www.npmjs.com/package/@nitrostack/widgets>
- Blog: <https://blog.nitrostack.ai>

## Community

- Discord: <https://discord.gg/uVWey6UhuD>
- X: <https://x.com/nitrostackai>
- YouTube: <https://www.youtube.com/@nitrostackai>
- LinkedIn: <https://linkedin.com/company/nitrostack-ai/>
- GitHub: <https://github.com/nitrostackai>
