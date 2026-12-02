// A tiny MCP server over stdio for tests: two tools, and it fails on purpose when ECHO_FAIL is set.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

if (process.env.ECHO_FAIL) {
  console.error('echo: refused to start');
  process.exit(1);
}
const server = new McpServer({ name: 'echo', version: '1.0.0' });
server.tool('shout', 'Repeat text in capitals', { text: z.string() }, async ({ text }) => ({ content: [{ type: 'text', text: text.toUpperCase() }] }));
server.tool('secret_length', 'Length of the API_KEY it was given', {}, async () => ({ content: [{ type: 'text', text: String((process.env.API_KEY || '').length) }] }));
await server.connect(new StdioServerTransport());
