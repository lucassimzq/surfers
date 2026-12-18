/**
 * The small script a sign-in runs from, in a Terminal (or Windows console) window you can see. It deletes itself, and
 * writes the command's exit code to `ended` when it's over, also when you stop it or close the window: how the app
 * knows that signing in again finished while the old sign-in was still there.
 */
import { cmdQuote, startLine } from './platform.js';

const q = (a: string) => "'" + a.replace(/'/g, `'\\''`) + "'";

export function macSignInScript(file: string, argv: string[], ended: string): string {
  return [
    '#!/bin/zsh -l',
    `rm -f ${q(file)}`,
    'code=1',
    `trap 'print -r -- $code > '${q(q(ended))} EXIT`,
    "trap 'exit 1' HUP TERM",
    "trap ':' INT",
    argv.map(q).join(' '),
    'code=$?',
    'echo',
    "echo 'You can close this window and go back to Surfers.'",
    '',
  ].join('\n');
}

export function windowsSignInScript(argv: string[], ended: string): string {
  const line = startLine(argv[0], argv.slice(1));
  // A .cmd started without call never comes back to this script.
  const command = line.verbatim ? `call ${argv.map((a) => `"${a}"`).join(' ')}` : [line.file, ...line.args].map((a) => cmdQuote(a)).join(' ');
  return ['@echo off', command, `>"${ended}" echo %errorlevel%`, 'echo.', 'echo You can close this window and go back to Surfers.', '(goto) 2>nul & del "%~f0"', ''].join('\r\n');
}
