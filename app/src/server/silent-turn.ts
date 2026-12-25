/*
 * A turn must never end in silence (owner, 2026-12-19: "never suddenly stop somewhere without informing users").
 * Some AIs (Antigravity over ACP) end their turn without a word when the app turns a tool away. The orchestrator
 * keeps what was refused (noteRefusals), sends the turn back once with it (silentTurnPrompt), and if the crew is
 * silent again it says so in the chat with Continue (silentTurnLine).
 */

type Gate = (name: string, input: Record<string, unknown>) => Promise<{ allow: boolean; message?: string }>;

/** Keeps a refusal, as "tool: why", for the turn's end. */
export function noteRefusal(into: string[], name: string, input: Record<string, unknown>, r: { allow: boolean; message?: string }): void {
  if (r.allow || into.length >= 8) return;
  const what = name === 'Bash' && typeof input?.command === 'string' ? `the command \`${String(input.command).slice(0, 120)}\`` : name;
  into.push(`${what}: ${r.message || 'not allowed'}`);
}

/** Wraps a tool gate so every refusal is kept. */
export function noteRefusals<G extends Gate>(into: string[], gate: G): G {
  return (async (name: string, input: Record<string, unknown>) => {
    const r = await gate(name, input);
    noteRefusal(into, name, input, r);
    return r;
  }) as G;
}

/** The app's note that sends a silent turn back, with what was turned away. */
export function silentTurnPrompt(refused: string[]): string {
  const lines = [
    "[app] Your last turn ended without a word to the owner, so they don't know what happened. Reply to them now.",
    refused.length ? 'These were turned away by the app:\n' + refused.map((r) => '- ' + r).join('\n') : '',
    refused.length
      ? 'Say plainly what you found so far, what was blocked and why, and what the owner can do (allow it, or what you can do instead). Ask with ask_user if you need their OK.'
      : 'Say what you found or did. If you are stuck, say what is stopping you and what you need from the owner.',
  ];
  return lines.filter(Boolean).join('\n\n');
}

/** What the chat says when the crew was silent twice in a row. */
export function silentTurnLine(name: string, refused: string[]): string {
  const why = refused.length ? ` The app turned away ${refused.length === 1 ? 'one step' : `${refused.length} steps`} it tried.` : '';
  return `${name} stopped without replying.${why}`;
}
