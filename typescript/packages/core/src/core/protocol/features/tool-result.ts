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

import type { Tool } from '../../tool.js';
import type { JsonValue } from '../../types.js';

/**
 * The `structuredContent` owed by a tool that declares an `outputSchema`.
 *
 * MCP requires it on every successful result of such a tool. Returns undefined
 * when there is nothing to add: no schema, a value that is not a JSON object, or
 * a result the handler already shaped as a `CallToolResult`.
 */
export function outputSchemaContent(tool: Tool, result: unknown): JsonValue | undefined {
  if (!tool.outputSchema || result === null || typeof result !== 'object' || Array.isArray(result)) {
    return undefined;
  }
  const content = (result as { content?: unknown }).content;
  if (Array.isArray(content) && typeof content[0]?.type === 'string') {
    return undefined;
  }
  return result as JsonValue;
}
