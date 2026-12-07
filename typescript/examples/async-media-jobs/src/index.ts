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
import { McpApp, McpApplicationFactory, Module, OAuthModule } from '@nitrostack/core';
import { DemoRenderer, MediaJobsService } from './media-jobs.js';
import { MediaTools } from './media.tools.js';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name} before starting this example`);
  return value;
}

@McpApp({
  module: AppModule,
  server: { name: 'async-media-jobs', version: '1.0.0' },
  transport: { type: 'http', http: { host: '127.0.0.1', port: Number(process.env.PORT || 3002) } },
})
@Module({
  name: 'async-media-jobs',
  imports: [
    OAuthModule.forRoot({
      required: true,
      resourceUri: required('RESOURCE_URI'),
      audience: required('RESOURCE_URI'),
      authorizationServers: [required('AUTH_SERVER_URL')],
      issuer: required('TOKEN_ISSUER'),
      jwksUri: required('JWKS_URI'),
      scopesSupported: ['generation.read', 'generation.create'],
      allowInsecureTokenDecode: false,
    }),
  ],
  providers: [DemoRenderer, MediaJobsService],
  controllers: [MediaTools],
})
class AppModule {}

const server = await McpApplicationFactory.create(AppModule);
await server.start();
