/**
 * A secret the app is started with, which is then gone from the environment, under its old AO_ name too
 * (legacy-env.ts). Everything the app starts (agents, their commands, installers, connector programs) gets a copy of
 * the environment, and none of it needs these.
 */
export function takeEnv(name: string, env: NodeJS.ProcessEnv = process.env): string {
  const value = env[name] || '';
  delete env[name];
  delete env[name.replace(/^SURFERS_/, 'AO_')];
  return value;
}
