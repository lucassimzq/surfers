/**
 * Whether words hold a password, a key or another secret. Memory never keeps those (memory.ts): it is plain text, goes
 * into prompts and into exports. It errs on the side of letting ordinary notes through ("the token is in the Keychain",
 * "set GITHUB_TOKEN first"), since a refused note is a note the owner has to say again.
 */

/** Keys that say what they are by how they start. */
const KNOWN = [
  /-----BEGIN [A-Z ]*PRIVATE KEY/,
  /\bsk-(?:ant-|proj-)?[\w-]{16,}/,
  /\b(?:sk|rk|pk)_(?:live|test)_\w{12,}/,
  /\bgh[pousr]_\w{20,}/,
  /\bgithub_pat_\w{20,}/,
  /\bglpat-[\w-]{16,}/,
  /\bxox[abeoprs]-[\w-]{10,}/,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
  /\bAIza[\w-]{30,}/,
  /\bnpm_\w{30,}/,
  /\bATATT[\w=-]{20,}/,
  /\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{5,}/,
  // A sign-in inside an address: https://name:password@host.
  /:\/\/[^\s/:@]+:[^\s/@]{3,}@/,
];

/** "password is x", "PIN: 1234", "api key = x", up to a few words in between ("the wifi password for home is x"). */
const NAMED = /\b(pass(?:word|phrase|code)|pwd|pin(?: code)?|api[ _-]?key|secret(?: key)?|access[ _-]?key|(?:access |auth |bearer |bot )?token|cvv|otp|recovery code)s?\b(?:\s+(?!is\b|are\b|was\b)[\w'’-]+){0,4}?\s*(?::|=|\bis\b|\bare\b|\bwas\b)\s*(["'`“”]?)([^\s"'`“”]{3,})/giu;

/** A value that reads as a secret: digits in it, or signs a word doesn't have. A path, an address, a setting's name or a version doesn't. */
function valueLooksSecret(name: string, value: string, quoted: boolean): boolean {
  const v = value.replace(/[.,;:)\]]+$/, '');
  if (/^(?:https?:|[~./])/.test(v) || /^[A-Z][A-Z0-9_]*$/.test(v) && /_/.test(v)) return false;
  if (/^(?:pin|cvv|otp)/i.test(name)) return /^\d[\d-]{2,}$/.test(v);
  // "tokens: 4,096", "token is 15 minutes": an amount, not a key.
  if (/^(?:pass|pwd)/i.test(name)) return /\d/.test(v) || /[!@#$%^&*+?~]/.test(v) || (quoted && v.length >= 6);
  return v.length >= 12 && /\d/.test(v) && /[a-z]/i.test(v) && !/[/.]/.test(v);
}

/** A payment card's number passes the Luhn sum; most long numbers don't. */
function isCard(digits: string): boolean {
  if (/^(\d)\1+$/.test(digits)) return false;
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 && (d *= 2) > 9) d -= 9;
    sum += d;
  }
  return sum % 10 === 0;
}

export function looksSecret(text: string): boolean {
  if (KNOWN.some((re) => re.test(text))) return true;
  for (const m of text.matchAll(NAMED)) if (valueLooksSecret(m[1], m[3], !!m[2])) return true;
  for (const m of text.matchAll(/(?<![\w-])(?:\d{4}[ -]){3}\d{4}(?![\w-])|(?<![\w.-])[3-6]\d{14,15}(?![\w.-])/g)) if (isCard(m[0].replace(/\D/g, ''))) return true;
  // One long run of mixed letters and digits (a commit's hash has only one case and a server key's fingerprint is public: both are let through).
  for (const m of text.matchAll(/(?<![\w/.-]|SHA256:)[A-Za-z0-9+=]{32,}(?![\w/.-])/g)) if (/[a-z]/.test(m[0]) && /[A-Z]/.test(m[0]) && (m[0].match(/\d/g) || []).length >= 3) return true;
  return false;
}
