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

import { describe, it, expect } from '@jest/globals';
import {
    normalizeOrigin,
    isIncomingOriginAllowed,
    resolvePostMessageTargetOrigin,
} from '../post-message-origin.js';

describe('postMessage origin policy helpers', () => {
    describe('normalizeOrigin', () => {
        it('normalizes valid http and https URLs/origins to canonical origins', () => {
            expect(normalizeOrigin('https://chatgpt.com')).toBe('https://chatgpt.com');
            expect(normalizeOrigin('https://ChatGPT.com:443/c/123?foo=bar')).toBe('https://chatgpt.com');
            expect(normalizeOrigin('http://localhost:3000/studio/preview')).toBe('http://localhost:3000');
            expect(normalizeOrigin('  https://app.example.com:8443/  ')).toBe('https://app.example.com:8443');
        });

        it.each([
            undefined,
            null,
            '',
            '   ',
            '*',
            'null',
            'NULL',
            'about:blank',
            'javascript:alert(1)',
            'data:text/html,hi',
            'file:///etc/passwd',
            'not-a-valid-url',
        ])('returns null for non-concrete or unsafe input (%s)', (input) => {
            expect(normalizeOrigin(input as any)).toBeNull();
        });
    });

    describe('isIncomingOriginAllowed', () => {
        it('allows any origin (including empty or opaque) when no policy is configured', () => {
            expect(isIncomingOriginAllowed('https://chatgpt.com')).toBe(true);
            expect(isIncomingOriginAllowed('')).toBe(true);
            expect(isIncomingOriginAllowed('null')).toBe(true);
            expect(isIncomingOriginAllowed(undefined)).toBe(true);
        });

        it('allows any origin when targetOrigin is explicitly "*" and allowedOrigins is unset', () => {
            expect(isIncomingOriginAllowed('https://any.example.com', { targetOrigin: '*' })).toBe(true);
            expect(isIncomingOriginAllowed('', { targetOrigin: '*' })).toBe(true);
        });

        it('enforces exact normalized origin match when concrete targetOrigin is configured', () => {
            const policy = { targetOrigin: 'https://App.Example.com/' };
            expect(isIncomingOriginAllowed('https://app.example.com', policy)).toBe(true);
            expect(isIncomingOriginAllowed('https://app.example.com:443', policy)).toBe(true);
            expect(isIncomingOriginAllowed('https://evil.example.com', policy)).toBe(false);
            expect(isIncomingOriginAllowed('http://app.example.com', policy)).toBe(false);
            expect(isIncomingOriginAllowed('', policy)).toBe(false);
            expect(isIncomingOriginAllowed('null', policy)).toBe(false);
        });

        it('fails closed when targetOrigin is malformed or non-HTTP(S)', () => {
            expect(isIncomingOriginAllowed('https://app.example.com', { targetOrigin: 'not-a-url' })).toBe(false);
            expect(isIncomingOriginAllowed('https://app.example.com', { targetOrigin: 'javascript:alert(1)' })).toBe(false);
            expect(isIncomingOriginAllowed('https://app.example.com', { targetOrigin: '' })).toBe(false);
        });

        it('enforces allowedOrigins allowlist and ignores wildcard/invalid entries in the list', () => {
            const policy = {
                allowedOrigins: ['https://chatgpt.com/', 'http://localhost:3000', '*', 'not-a-url'],
            };
            expect(isIncomingOriginAllowed('https://chatgpt.com', policy)).toBe(true);
            expect(isIncomingOriginAllowed('http://localhost:3000', policy)).toBe(true);
            expect(isIncomingOriginAllowed('https://evil.example.com', policy)).toBe(false);
            expect(isIncomingOriginAllowed('', policy)).toBe(false);
            expect(isIncomingOriginAllowed('null', policy)).toBe(false);
        });

        it('fails closed when allowedOrigins is an empty array', () => {
            expect(isIncomingOriginAllowed('https://chatgpt.com', { allowedOrigins: [] })).toBe(false);
            expect(isIncomingOriginAllowed('', { allowedOrigins: [] })).toBe(false);
        });
    });

    describe('resolvePostMessageTargetOrigin', () => {
        it('returns normalized explicitTargetOrigin when configured', () => {
            expect(
                resolvePostMessageTargetOrigin({
                    explicitTargetOrigin: 'https://App.Example.com/host',
                    observedParentOrigin: 'https://other.example.com',
                    referrer: 'https://ref.example.com/',
                }),
            ).toBe('https://app.example.com');
        });

        it('supports explicit "*" only when allowedOrigins is not set', () => {
            expect(
                resolvePostMessageTargetOrigin({
                    explicitTargetOrigin: '*',
                    referrer: 'https://chatgpt.com/',
                }),
            ).toBe('*');

            expect(
                resolvePostMessageTargetOrigin({
                    explicitTargetOrigin: '*',
                    allowedOrigins: ['https://chatgpt.com'],
                }),
            ).toBeNull();
        });

        it('fails closed when explicitTargetOrigin is invalid or outside allowedOrigins', () => {
            expect(
                resolvePostMessageTargetOrigin({
                    explicitTargetOrigin: 'javascript:alert(1)',
                    referrer: 'https://chatgpt.com/',
                }),
            ).toBeNull();

            expect(
                resolvePostMessageTargetOrigin({
                    explicitTargetOrigin: 'https://evil.example.com',
                    allowedOrigins: ['https://chatgpt.com'],
                }),
            ).toBeNull();

            expect(
                resolvePostMessageTargetOrigin({
                    explicitTargetOrigin: 'https://chatgpt.com',
                    allowedOrigins: ['https://chatgpt.com', 'http://localhost:3000'],
                }),
            ).toBe('https://chatgpt.com');
        });

        it('prefers observedParentOrigin > ancestorOrigin > referrer > "*" fallback', () => {
            expect(
                resolvePostMessageTargetOrigin({
                    observedParentOrigin: 'https://observed.example.com',
                    ancestorOrigin: 'https://ancestor.example.com',
                    referrer: 'https://referrer.example.com/page',
                }),
            ).toBe('https://observed.example.com');

            expect(
                resolvePostMessageTargetOrigin({
                    ancestorOrigin: 'https://ancestor.example.com',
                    referrer: 'https://referrer.example.com/page',
                }),
            ).toBe('https://ancestor.example.com');

            expect(
                resolvePostMessageTargetOrigin({
                    referrer: 'https://referrer.example.com/chat/123',
                }),
            ).toBe('https://referrer.example.com');

            expect(resolvePostMessageTargetOrigin({})).toBe('*');
        });

        it('ignores stale self-referrer after internal navigation inside a cross-origin iframe', () => {
            expect(
                resolvePostMessageTargetOrigin({
                    referrer: 'https://widget.example.com/step-1',
                    currentOrigin: 'https://widget.example.com',
                    isParentCrossOrigin: true,
                }),
            ).toBe('*');

            // Same-origin parent legitimately shares widget origin as referrer
            expect(
                resolvePostMessageTargetOrigin({
                    referrer: 'http://localhost:3000/host',
                    currentOrigin: 'http://localhost:3000',
                    isParentCrossOrigin: false,
                }),
            ).toBe('http://localhost:3000');
        });

        it('uses single allowedOrigins entry as concrete fallback when no runtime origin hint exists', () => {
            expect(
                resolvePostMessageTargetOrigin({
                    allowedOrigins: ['https://app.example.com'],
                }),
            ).toBe('https://app.example.com');
        });

        it('never falls back to "*" when allowedOrigins has 0 or multiple entries and no allowed origin is observed', () => {
            expect(
                resolvePostMessageTargetOrigin({
                    allowedOrigins: [],
                    referrer: 'https://chatgpt.com/',
                }),
            ).toBeNull();

            expect(
                resolvePostMessageTargetOrigin({
                    allowedOrigins: ['https://chatgpt.com', 'https://studio.nitrostack.ai'],
                    referrer: 'https://untrusted.example.com/',
                }),
            ).toBeNull();

            expect(
                resolvePostMessageTargetOrigin({
                    allowedOrigins: ['https://chatgpt.com', 'https://studio.nitrostack.ai'],
                    referrer: 'https://chatgpt.com/c/42',
                }),
            ).toBe('https://chatgpt.com');
        });
    });
});
