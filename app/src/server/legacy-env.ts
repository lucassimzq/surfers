/**
 * The app was called Agent Orchestrator, and its settings were AO_* environment variables. They are SURFERS_* now;
 * an AO_* one still works when its SURFERS_* name isn't set (older shells, scripts, and the Mac shell of an older build).
 * main.ts imports this first, so modules that read the environment when they load already see the new names.
 */
export function adoptLegacyEnv(env: NodeJS.ProcessEnv = process.env): void {
  for (const key of Object.keys(env)) {
    if (!key.startsWith('AO_')) continue;
    const now = 'SURFERS_' + key.slice(3);
    if (env[now] === undefined) env[now] = env[key];
  }
}

adoptLegacyEnv();
