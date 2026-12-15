// Stable stdio transport for optional modules targeting web-search-safe.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { resolveBridgeHostPaths } from './app/paths.mjs';
import { loadToolRegistrars } from './app/assemble.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const hostPaths = resolveBridgeHostPaths({
  fallbackRoot: path.resolve(here, '..'),
  env: process.env,
  entry: 'bridge'
});
const server = new McpServer({ name: 'web-search-safe', version: '1.0.0' });

try {
  const { tools, diagnostics } = await loadToolRegistrars({
    selectableRoot: hostPaths.selectableRoot,
    file: hostPaths.modulesFile,
    serverName: 'web-search-safe'
  });
  for (const diag of diagnostics) {
    process.stderr.write(`[mcp] 模块工具诊断：${diag.kind}${diag.moduleId ? ' ' + diag.moduleId : ''}\n`);
  }
  for (const entry of tools) {
    try {
      await entry.register({
        hostPaths,
        registerTool: (name, description, shape, handler) =>
          server.tool(name, description, shape, handler)
      });
    } catch {
      process.stderr.write('[mcp] 模块工具注册失败\n');
    }
  }
} catch {
  process.stderr.write('[mcp] 模块工具装配失败\n');
}

await server.connect(new StdioServerTransport());
