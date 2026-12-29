// Stands in for Grafana's own mcp-grafana in tests: says which address it was given, marks what only reads, and leaves
// the changing tool out with --disable-write, as the real one does.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

const server = new McpServer({ name: 'grafana', version: '1.0.0' });
const text = (t) => async () => ({ content: [{ type: 'text', text: t }] });
server.registerTool('search_dashboards', { description: 'Find dashboards', annotations: { readOnlyHint: true } }, text(process.env.GRAFANA_URL || ''));
server.registerTool('list_alerts', { description: 'List alert rules', annotations: { readOnlyHint: true } }, text('none'));
if (!process.argv.includes('--disable-write')) server.registerTool('update_dashboard', { description: 'Change a dashboard' }, text('changed'));
await server.connect(new StdioServerTransport());
