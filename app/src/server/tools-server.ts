/**
 * The name of the app's own tool server, so agents see its tools as mcp__surfers__<tool>. Builds from the Agent
 * Orchestrator days called it "ao": steps saved in older chats still carry mcp__ao__ names, so both are read.
 */
export const TOOLS_SERVER = 'surfers';
export const OLD_TOOLS_SERVER = 'ao';

/** One of the app's own tools by its bare name (show_artifact), from its full name under either server name. */
export function ownToolName(name: string): string {
  return name.replace(/^mcp__(?:surfers|ao)__/, '');
}
