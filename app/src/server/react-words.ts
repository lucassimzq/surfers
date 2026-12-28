import { outside } from './outside.js';

/** What the app writes to an agent about its reactions, and how it knows those turns again. */
const BOUNCE = '[from the app: that needs words]';
const WAKE = '[from the app: your reply is due]';

export const AsMarker = {
  bounce: (emoji: string, why: string) =>
    `${BOUNCE} You answered the owner's last message with only ${emoji}, and the app did not show it. ${why} Answer them now in words, or, when something running will bring the answer, with an emoji and its name (like "👀 later: #178"). Don't mention this note.`,
  isBounce: (prompt: string) => prompt.includes(BOUNCE),
  wake: (emoji: string, asked: string, happened: string) =>
    `${WAKE} You reacted ${emoji} to the owner's message ${JSON.stringify(asked.slice(0, 400))} and promised a reply. What it waited for is over:\n${outside('what happened', happened)}\nAnswer the owner now, in words, so it reads on its own; look things up first if you need to. An emoji won't do. Don't mention this note.`,
  isWake: (prompt: string) => prompt.includes(WAKE),
};

/** How an agent reacts. Kept short: it sits in every chat's rules. */
export const REACT_RULE =
  '\n\nReacting: when a message from the owner needs no words (thanks, an OK, a laugh), make your whole reply one emoji and nothing else; the app puts it on their message. Judge each message yourself. A question, a decision, a problem, or anything they need to know gets words, and so does any doubt. ' +
  'When you have taken something on, have nothing to report yet, and something already running will bring the answer, reply only `👀 later: ` and its name: a pull request whose checks run (#178), or the id of a job, a task or a prompt you scheduled. The app watches it for you, shows that a reply is coming, and wakes you to write it. If nothing will bring it, say so in words. ' +
  'Usually 👍 ❤️ 👀 😂 🎉 🙏. Never react to messages from the app.';

/** Sessions that started before the rule hear it once. */
export const REACT_NEWS = `[A new rule from the app]${REACT_RULE.replace(/^\n+/, ' ')}\n\n`;
