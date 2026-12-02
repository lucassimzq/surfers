#!/usr/bin/env node
// The key that signs Mac app updates, in the minisign format Tauri's updater checks (prehashed Ed25519, "ED").
// The private key lives only in this Mac's Keychain (service "Surfers update key"); the public key is in
// tauri.conf.json under plugins.updater.pubkey, so the app only installs updates signed with it.
//
//   node update-key.mjs new                  Make the key, save it in the Keychain, print the public key for tauri.conf.json
//   node update-key.mjs sign <file> <ver>    Print the signature of <file> for latest.json (base64, as Tauri wants it)
//   node update-key.mjs export               Print the private key, to back it up in a password manager
//   node update-key.mjs import <backup>      Put a backed-up key in this Mac's Keychain
//
// The release workflow on GitHub reads the same backup from SURFERS_UPDATE_KEY (a secret) instead of the Keychain.
// Lose the key and installed apps can't update any more (they'd need a new download), so back it up once.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const SERVICE = 'Surfers update key';
const ACCOUNT = 'surfers';

function readKey() {
  // The release workflow on GitHub has no Keychain: it passes the backup (the output of export) in SURFERS_UPDATE_KEY.
  if (process.env.SURFERS_UPDATE_KEY) {
    try {
      return parseKey(process.env.SURFERS_UPDATE_KEY.trim());
    } catch {
      fail('SURFERS_UPDATE_KEY is set but is not an update key backup (the output of: node update-key.mjs export).');
    }
  }
  let raw;
  try {
    raw = execFileSync('security', ['find-generic-password', '-s', SERVICE, '-a', ACCOUNT, '-w'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    fail(`No update key in the Keychain ("${SERVICE}"). Make one with: node ${path.relative(process.cwd(), process.argv[1])} new, or bring a backup in with import.`);
  }
  return parseKey(raw);
}

function parseKey(raw) {
  const k = JSON.parse(Buffer.from(raw, 'base64').toString('utf8'));
  return { id: Buffer.from(k.id, 'hex'), key: crypto.createPrivateKey({ key: Buffer.from(k.pkcs8, 'base64'), format: 'der', type: 'pkcs8' }) };
}

function saveKey(raw) {
  execFileSync('security', ['add-generic-password', '-U', '-s', SERVICE, '-a', ACCOUNT, '-l', SERVICE, '-w', raw], { stdio: 'inherit' });
}

/** The public key as Tauri's config wants it: base64 of minisign's two-line public key file. */
function publicKey({ id, key }) {
  const der = crypto.createPublicKey(key).export({ format: 'der', type: 'spki' });
  const pk = der.subarray(der.length - 32);
  const file = `untrusted comment: minisign public key: ${Buffer.from(id).reverse().toString('hex').toUpperCase()}\n${Buffer.concat([Buffer.from('Ed'), id, pk]).toString('base64')}\n`;
  return Buffer.from(file).toString('base64');
}

/** A minisign signature file (prehashed), base64 again, with the version in the trusted comment for the updater's check. */
function sign({ id, key }, data, file, version) {
  const hash = crypto.createHash('blake2b512').update(data).digest();
  const sig = crypto.sign(null, hash, key);
  const trusted = `timestamp:${Math.floor(Date.now() / 1000)}\tfile:${file}\tversion:${version}`;
  const global = crypto.sign(null, Buffer.concat([sig, Buffer.from(trusted)]), key);
  const text = `untrusted comment: signature from Surfers update key\n${Buffer.concat([Buffer.from('ED'), id, sig]).toString('base64')}\ntrusted comment: ${trusted}\n${global.toString('base64')}\n`;
  return Buffer.from(text).toString('base64');
}

function fail(msg) {
  console.error(msg);
  process.exit(1);
}

const [cmd, ...args] = process.argv.slice(2);
if (cmd === 'new') {
  let exists = true;
  try {
    execFileSync('security', ['find-generic-password', '-s', SERVICE, '-a', ACCOUNT], { stdio: 'ignore' });
  } catch {
    exists = false;
  }
  if (exists) fail(`There is an update key in the Keychain already. Replacing it would stop installed apps from updating, so this won't.`);
  const { privateKey } = crypto.generateKeyPairSync('ed25519');
  const id = crypto.randomBytes(8);
  const raw = Buffer.from(JSON.stringify({ id: id.toString('hex'), pkcs8: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64') })).toString('base64');
  saveKey(raw);
  console.error(`Saved in the Keychain as "${SERVICE}". Back it up once: node update-key.mjs export`);
  console.log(publicKey({ id, key: privateKey }));
} else if (cmd === 'sign') {
  const [file, version] = args;
  if (!file || !version) fail('Usage: update-key.mjs sign <file> <version>');
  const k = readKey();
  process.stdout.write(sign(k, fs.readFileSync(file), path.basename(file), version));
} else if (cmd === 'pubkey') {
  console.log(publicKey(readKey()));
} else if (cmd === 'export') {
  const k = readKey();
  console.log(Buffer.from(JSON.stringify({ id: k.id.toString('hex'), pkcs8: k.key.export({ format: 'der', type: 'pkcs8' }).toString('base64') })).toString('base64'));
} else if (cmd === 'import') {
  const [raw] = args;
  if (!raw) fail('Usage: update-key.mjs import <backup>');
  parseKey(raw);
  saveKey(raw);
  console.error(`Saved in the Keychain as "${SERVICE}".`);
} else {
  fail('Usage: update-key.mjs new | sign <file> <version> | pubkey | export | import <backup>');
}
