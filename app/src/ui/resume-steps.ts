/**
 * Runs steps in order and remembers each one that worked in `done`, so trying again after a failure goes on from the
 * step that failed instead of doing the earlier ones twice (onboarding's Start would add a second crew member).
 */
export async function resumeSteps(done: Set<string>, steps: [name: string, run: () => Promise<unknown>][]): Promise<void> {
  for (const [name, run] of steps) {
    if (done.has(name)) continue;
    await run();
    done.add(name);
  }
}
