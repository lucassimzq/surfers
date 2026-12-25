import crypto from 'node:crypto';
import { outsideBlock } from '../shared/outside.js';

const secret = crypto.randomBytes(32);

/**
 * Marks text from outside in a prompt the app writes (shared/outside.ts). `from` says in a few words where it is from.
 * The same text keeps the same block while the app runs, so a system prompt that holds one stays the same between turns.
 */
export function outside(from: string, text: string): string {
  return outsideBlock(from, text, crypto.createHmac('sha256', secret).update(text).digest('hex').slice(0, 12));
}
