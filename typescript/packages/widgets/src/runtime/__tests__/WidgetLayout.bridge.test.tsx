import { jest, describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { render, act, cleanup } from '@testing-library/react';

type AnyRecord = Record<string, any>;

class NoopResizeObserver {
  observe() { }
  unobserve() { }
  disconnect() { }
}

const INJECT_PAYLOAD = {
  theme: 'dark',
  locale: 'en-US',
  displayMode: 'inline',
  maxHeight: 500,
  toolInput: { query: 'dune' },
  toolOutput: { result: 'ok' },
};

describe('WidgetLayout runtime bridge', () => {
  let postMessage: jest.Mock;

  beforeEach(() => {
    (globalThis as any).ResizeObserver = NoopResizeObserver;
    postMessage = jest.fn();
    Object.defineProperty(window, 'parent', { configurable: true, value: { postMessage } });
    delete (window as any).openai;
    delete (window as any).__MCP_APP_CONTEXT__;
    delete (window as any).__nitroWidgetLayoutActive;
  });

  afterEach(() => {
    cleanup();
    Object.defineProperty(window, 'parent', { configurable: true, value: window });
    delete (window as any).openai;
    delete (window as any).__MCP_APP_CONTEXT__;
    delete (window as any).__nitroWidgetLayoutActive;
    delete (globalThis as any).ResizeObserver;
  });

  const rpcCalls = () => postMessage.mock.calls
    .map(call => call[0] as AnyRecord)
    .filter(message => message?.type === 'NITRO_WIDGET_RPC');

  // Answer every outstanding RPC so the widget-side promises settle.
  const answerAllRpc = async (origin: string = '') => {
    await act(async () => {
      rpcCalls().forEach(({ id }) => {
        window.dispatchEvent(new MessageEvent('message', {
          origin,
          data: { type: 'NITRO_WIDGET_RPC_RESPONSE', id, result: null },
        }));
      });
    });
  };

  const mount = async (
    props: {
      onReady?: () => void;
      targetOrigin?: string;
      allowedOrigins?: readonly string[];
    } = {},
  ) => {
    const { WidgetLayout } = await import('../WidgetLayout.js');
    return render(<WidgetLayout {...props}>content</WidgetLayout>);
  };

  const inject = async (origin: string = '') => {
    await act(async () => {
      window.dispatchEvent(new MessageEvent('message', {
        origin,
        data: { type: 'NITRO_INJECT_OPENAI', data: INJECT_PAYLOAD },
      }));
    });
  };

  describe('layout-active flag', () => {
    it('is set while mounted and cleared on unmount', async () => {
      const view = await mount();
      expect((window as any).__nitroWidgetLayoutActive).toBe(true);

      view.unmount();
      expect((window as any).__nitroWidgetLayoutActive).toBeUndefined();
    });

    it('is not set merely by importing the module', async () => {
      await import('../WidgetLayout.js');
      expect((window as any).__nitroWidgetLayoutActive).toBeUndefined();
    });
  });

  describe('injection', () => {
    it('installs window.openai and __MCP_APP_CONTEXT__ with bridge methods', async () => {
      await mount();
      await inject();

      const openai = (window as any).openai;
      expect(openai.theme).toBe('dark');
      expect(openai.toolOutput).toEqual({ result: 'ok' });
      expect(typeof openai.sendFollowUpMessage).toBe('function');
      expect(typeof openai.callTool).toBe('function');

      const mcp = (window as any).__MCP_APP_CONTEXT__;
      expect(mcp.toolInput).toEqual({ query: 'dune' });
      expect(typeof mcp.sendFollowUpMessage).toBe('function');
    });

    it('fires ready events and calls onReady', async () => {
      const readySpy = jest.fn();
      const mcpReadySpy = jest.fn();
      const onReady = jest.fn();
      window.addEventListener('openai:ready', readySpy);
      window.addEventListener('mcp:ready', mcpReadySpy);

      await mount({ onReady });
      await inject();

      expect(readySpy).toHaveBeenCalledTimes(1);
      expect(mcpReadySpy).toHaveBeenCalledTimes(1);
      expect(onReady).toHaveBeenCalledTimes(1);

      window.removeEventListener('openai:ready', readySpy);
      window.removeEventListener('mcp:ready', mcpReadySpy);
    });
  });

  describe('sendFollowUpMessage payloads', () => {
    it('sends a string payload to the host as { prompt }', async () => {
      await mount();
      await inject();

      const pending = (window as any).openai.sendFollowUpMessage('Hello');
      expect(rpcCalls()[0]).toMatchObject({
        method: 'sendFollowUpMessage',
        args: [{ prompt: 'Hello' }],
      });

      await answerAllRpc();
      await expect(pending).resolves.toBeUndefined();
    });

    it('sends an object payload to the host as { prompt }', async () => {
      await mount();
      await inject();

      const pending = (window as any).openai.sendFollowUpMessage({ prompt: 'Hello again' });
      expect(rpcCalls()[0]).toMatchObject({
        method: 'sendFollowUpMessage',
        args: [{ prompt: 'Hello again' }],
      });

      await answerAllRpc();
      await expect(pending).resolves.toBeUndefined();
    });

    it('uses numeric ids that stay distinct across calls', async () => {
      await mount();
      await inject();

      const first = (window as any).openai.sendFollowUpMessage('one');
      const second = (window as any).openai.sendFollowUpMessage('two');

      const ids = rpcCalls().map(call => call.id);
      expect(ids).toHaveLength(2);
      expect(ids[0]).not.toBe(ids[1]);
      ids.forEach(id => expect(typeof id).toBe('number'));

      await answerAllRpc();
      await expect(Promise.all([first, second])).resolves.toEqual([undefined, undefined]);
    });
  });

  describe('postMessage targetOrigin and origin validation', () => {
    let originalReferrerDescriptor: PropertyDescriptor | undefined;

    beforeEach(() => {
      originalReferrerDescriptor = Object.getOwnPropertyDescriptor(document, 'referrer');
    });

    afterEach(() => {
      if (originalReferrerDescriptor) {
        Object.defineProperty(document, 'referrer', originalReferrerDescriptor);
      } else {
        Object.defineProperty(document, 'referrer', { configurable: true, value: '' });
      }
    });

    it('falls back to "*" when no targetOrigin, allowedOrigins, referrer, or event.origin exist', async () => {
      Object.defineProperty(document, 'referrer', { configurable: true, value: '' });
      await mount();
      await inject('');

      const pending = (window as any).openai.sendFollowUpMessage('Hello');
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'NITRO_WIDGET_RPC', method: 'sendFollowUpMessage' }),
        '*',
      );

      await answerAllRpc('');
      await expect(pending).resolves.toBeUndefined();
    });

    it('automatically narrows postMessage targetOrigin to the verified parent event.origin', async () => {
      Object.defineProperty(document, 'referrer', { configurable: true, value: '' });
      await mount();
      await inject('https://chatgpt.com');

      const pending = (window as any).openai.sendFollowUpMessage('Scoped message');
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'NITRO_WIDGET_RPC', method: 'sendFollowUpMessage' }),
        'https://chatgpt.com',
      );

      await answerAllRpc('https://chatgpt.com');
      await expect(pending).resolves.toBeUndefined();
    });

    it('uses document.referrer origin for outbound postMessage when available', async () => {
      Object.defineProperty(document, 'referrer', {
        configurable: true,
        value: 'https://host.example.com/workspace/42',
      });

      let resizeCallback: ((entries: Array<{ contentRect: { height: number } }>) => void) | undefined;
      (globalThis as any).ResizeObserver = class {
        constructor(cb: (entries: Array<{ contentRect: { height: number } }>) => void) {
          resizeCallback = cb;
        }
        observe() { }
        unobserve() { }
        disconnect() { }
      };

      await mount();
      resizeCallback?.([{ contentRect: { height: 240 } }]);

      expect(postMessage).toHaveBeenCalledWith(
        { type: 'NITRO_WIDGET_RESIZE', height: 256 },
        'https://host.example.com',
      );
    });

    it('enforces explicit targetOrigin for both outbound postMessage and inbound messages', async () => {
      await mount({ targetOrigin: 'https://trusted.example.com/' });

      // Untrusted origin is ignored
      await inject('https://evil.example.com');
      expect((window as any).openai).toBeUndefined();

      // Trusted origin succeeds and pins outbound targetOrigin
      await inject('https://trusted.example.com');
      expect((window as any).openai).toBeDefined();

      const pending = (window as any).openai.sendFollowUpMessage('Secure');
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'NITRO_WIDGET_RPC', method: 'sendFollowUpMessage' }),
        'https://trusted.example.com',
      );

      await answerAllRpc('https://trusted.example.com');
      await expect(pending).resolves.toBeUndefined();
    });

    it('enforces allowedOrigins allowlist and never falls back to "*"', async () => {
      Object.defineProperty(document, 'referrer', {
        configurable: true,
        value: 'https://evil.example.com/',
      });

      let resizeCallback: ((entries: Array<{ contentRect: { height: number } }>) => void) | undefined;
      (globalThis as any).ResizeObserver = class {
        constructor(cb: (entries: Array<{ contentRect: { height: number } }>) => void) {
          resizeCallback = cb;
        }
        observe() { }
        unobserve() { }
        disconnect() { }
      };

      await mount({
        allowedOrigins: ['https://chatgpt.com', 'https://studio.nitrostack.ai'],
      });

      // Untrusted referrer + multiple allowed origins -> resize message is not broadcast to '*'
      resizeCallback?.([{ contentRect: { height: 200 } }]);
      expect(postMessage).not.toHaveBeenCalled();

      // Untrusted inbound injection is ignored
      await inject('https://evil.example.com');
      expect((window as any).openai).toBeUndefined();

      // Allowlisted host injection succeeds and locks outbound messages to that host
      await inject('https://studio.nitrostack.ai');
      expect((window as any).openai).toBeDefined();

      resizeCallback?.([{ contentRect: { height: 200 } }]);
      expect(postMessage).toHaveBeenCalledWith(
        { type: 'NITRO_WIDGET_RESIZE', height: 216 },
        'https://studio.nitrostack.ai',
      );

      const pending = (window as any).openai.callTool('search', { q: 'mcp' });
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'NITRO_WIDGET_RPC', method: 'callTool' }),
        'https://studio.nitrostack.ai',
      );

      await answerAllRpc('https://studio.nitrostack.ai');
      await expect(pending).resolves.toBeNull();
    });

    it('ignores messages whose event.source is a frame other than window.parent', async () => {
      await mount();
      await act(async () => {
        window.dispatchEvent(new MessageEvent('message', {
          origin: 'https://chatgpt.com',
          source: {} as Window,
          data: { type: 'NITRO_INJECT_OPENAI', data: INJECT_PAYLOAD },
        }));
      });

      expect((window as any).openai).toBeUndefined();
    });
  });
});
