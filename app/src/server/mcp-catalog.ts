/**
 * The gallery in Settings › MCP servers › Add: official servers, each run by its own company.
 * Every entry here was found in the official MCP Registry (registry.modelcontextprotocol.io)
 * under the company's own name, except GitHub (see its note) and Datadog (only in Datadog's own docs,
 * docs.datadoghq.com/mcp_server/setup). Ships with the app, so it works offline
 * and never shows a server nobody checked.
 *
 * How you connect:
 * - oauth:  one click. The app signs you in through your browser (MCP OAuth with PKCE).
 * - github: uses the GitHub account from Settings › Accounts.
 * - google: one click with Surfers' own Google client, through the relay (google-relay.ts); or your own Google Cloud client.
 * - later:  not open to apps like this one yet. The page says why and what to do instead.
 */
import type { McpCatalogEntry, McpCatalogSite } from '../shared/types.js';

export const GOOGLE_SETUP_URL = 'https://developers.google.com/workspace/guides/configure-mcp-servers';

/**
 * Datadog runs one server per site (docs.datadoghq.com/mcp_server/setup): `mcp.` before the site, then /v1/mcp.
 * The US1-FED and US2-FED government sites have no MCP server. The host is where you sign in.
 */
export const DATADOG_SITES: McpCatalogSite[] = [
  ['us1', 'datadoghq.com', 'app.datadoghq.com'],
  ['us3', 'us3.datadoghq.com', 'us3.datadoghq.com'],
  ['us5', 'us5.datadoghq.com', 'us5.datadoghq.com'],
  ['eu1', 'datadoghq.eu', 'app.datadoghq.eu'],
  ['ap1', 'ap1.datadoghq.com', 'ap1.datadoghq.com'],
  ['ap2', 'ap2.datadoghq.com', 'ap2.datadoghq.com'],
  ['uk1', 'uk1.datadoghq.com', 'uk1.datadoghq.com'],
].map(([id, site, host]) => ({ id, label: `${id.toUpperCase()} · ${host}`, url: `https://mcp.${site}/v1/mcp`, host }));

export const CATALOG: McpCatalogEntry[] = [
  { id: 'notion', name: 'Notion', by: 'Notion', category: 'Docs', blurb: 'Pages, databases, search', url: 'https://mcp.notion.com/mcp', auth: 'oauth', host: 'notion.com' },
  { id: 'linear', name: 'Linear', by: 'Linear', category: 'Dev', blurb: 'Issues, projects, cycles', url: 'https://mcp.linear.app/mcp', auth: 'oauth', host: 'linear.app' },
  { id: 'atlassian', name: 'Jira and Confluence', by: 'Atlassian', category: 'Dev', blurb: 'Issues and wiki pages', url: 'https://mcp.atlassian.com/v2/mcp', auth: 'oauth', host: 'atlassian.com' },
  { id: 'sentry', name: 'Sentry', by: 'Sentry', category: 'Dev', blurb: 'Errors and releases', url: 'https://mcp.sentry.dev/mcp', auth: 'oauth', host: 'sentry.io' },
  {
    id: 'datadog', name: 'Datadog', by: 'Datadog', category: 'Dev', blurb: 'Monitors, logs, traces', url: DATADOG_SITES[0].url, auth: 'oauth', host: DATADOG_SITES[0].host,
    sites: DATADOG_SITES,
  },
  // The form takes any Grafana URL and a token and runs Grafana's mcp-grafana on this Mac (grafana-mcp.ts). The sign-in is
  // Grafana Cloud's hosted server: one address for every stack, its sign-in page asks which one, and it refuses self-hosted URLs.
  { id: 'grafana', name: 'Grafana', by: 'Grafana Labs', category: 'Dev', blurb: 'Dashboards and alerts', url: 'https://mcp.grafana.com/mcp', auth: 'oauth', host: 'grafana.com', form: 'grafana' },
  { id: 'github', name: 'GitHub', by: 'GitHub', category: 'Dev', blurb: "Uses the gh CLI's GitHub sign-in", url: 'https://api.githubcopilot.com/mcp/', auth: 'github', host: 'github.com' },
  { id: 'gitlab', name: 'GitLab', by: 'GitLab', category: 'Dev', blurb: 'Issues and merge requests', url: 'https://gitlab.com/api/v4/mcp', auth: 'oauth', host: 'gitlab.com' },
  { id: 'vercel', name: 'Vercel', by: 'Vercel', category: 'Dev', blurb: 'Deploys and logs', url: 'https://mcp.vercel.com', auth: 'oauth', host: 'vercel.com' },
  { id: 'figma', name: 'Figma', by: 'Figma', category: 'Design', blurb: 'Read designs and frames', url: 'https://mcp.figma.com/mcp', auth: 'oauth', host: 'figma.com' },
  { id: 'canva', name: 'Canva', by: 'Canva', category: 'Design', blurb: 'Designs and assets', url: 'https://mcp.canva.com/mcp', auth: 'oauth', host: 'canva.com' },
  { id: 'webflow', name: 'Webflow', by: 'Webflow', category: 'Design', blurb: 'Sites and CMS', url: 'https://mcp.webflow.com/mcp', auth: 'oauth', host: 'webflow.com' },
  { id: 'airtable', name: 'Airtable', by: 'Airtable', category: 'Data', blurb: 'Bases and records', url: 'https://mcp.airtable.com/mcp', auth: 'oauth', host: 'airtable.com' },
  { id: 'supabase', name: 'Supabase', by: 'Supabase', category: 'Data', blurb: 'Database and projects', url: 'https://mcp.supabase.com/mcp', auth: 'oauth', host: 'supabase.com' },
  { id: 'neon', name: 'Neon', by: 'Neon', category: 'Data', blurb: 'Postgres branches', url: 'https://mcp.neon.tech/mcp', auth: 'oauth', host: 'neon.tech' },
  { id: 'monday', name: 'monday.com', by: 'monday.com', category: 'Docs', blurb: 'Boards and items', url: 'https://mcp.monday.com/mcp', auth: 'oauth', host: 'monday.com' },
  { id: 'stripe', name: 'Stripe', by: 'Stripe', category: 'Money', blurb: 'Payments and customers', url: 'https://mcp.stripe.com', auth: 'oauth', host: 'stripe.com' },
  { id: 'paypal', name: 'PayPal', by: 'PayPal', category: 'Money', blurb: 'Invoices and orders', url: 'https://mcp.paypal.com/mcp', auth: 'oauth', host: 'paypal.com' },
  { id: 'zapier', name: 'Zapier', by: 'Zapier', category: 'Other', blurb: 'Thousands of apps through Zaps', url: 'https://mcp.zapier.com/api/v1/connect', auth: 'oauth', host: 'zapier.com' },
  {
    id: 'gmail', name: 'Gmail', by: 'Google', category: 'Google', blurb: 'Search mail, write drafts', url: 'https://gmailmcp.googleapis.com/mcp/v1', auth: 'google', host: 'google.com',
    scopes: ['https://www.googleapis.com/auth/gmail.readonly', 'https://www.googleapis.com/auth/gmail.compose'], apis: ['gmail.googleapis.com', 'gmailmcp.googleapis.com'],
  },
  {
    id: 'gcal', name: 'Google Calendar', by: 'Google', category: 'Google', blurb: 'Events and free/busy', url: 'https://calendarmcp.googleapis.com/mcp/v1', auth: 'google', host: 'google.com',
    scopes: ['https://www.googleapis.com/auth/calendar.calendarlist.readonly', 'https://www.googleapis.com/auth/calendar.events.freebusy', 'https://www.googleapis.com/auth/calendar.events.readonly'],
    apis: ['calendar-json.googleapis.com', 'calendarmcp.googleapis.com'],
  },
  {
    id: 'gdrive', name: 'Google Drive', by: 'Google', category: 'Google', blurb: 'Find and read files', url: 'https://drivemcp.googleapis.com/mcp/v1', auth: 'google', host: 'google.com',
    scopes: ['https://www.googleapis.com/auth/drive.readonly', 'https://www.googleapis.com/auth/drive.file'], apis: ['drive.googleapis.com', 'drivemcp.googleapis.com'],
  },
  { id: 'slack', name: 'Slack', by: 'Slack', category: 'Other', blurb: 'Messages and channels', url: 'https://mcp.slack.com/mcp', auth: 'later', host: 'slack.com' },
];

export function catalogEntry(id: string): McpCatalogEntry | undefined {
  return CATALOG.find((c) => c.id === id);
}

/** The entry's site with this id, or its default; undefined for entries without sites. Throws on an unknown id. */
export function catalogSite(c: McpCatalogEntry, siteId?: string): McpCatalogSite | undefined {
  if (!c.sites?.length) return undefined;
  if (!siteId) return c.sites[0];
  const site = c.sites.find((x) => x.id === siteId);
  if (!site) throw new Error(`${c.name} has no site called ${siteId}`);
  return site;
}
