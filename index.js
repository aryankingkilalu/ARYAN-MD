#!/usr/bin/env node
'use strict';

/**
 * ARYAN loader
 * ------------
 * Downloads the ARYAN-X-ULTRA bot from a PRIVATE GitHub repo, extracts it
 * into a persistent data directory, installs its dependencies when they
 * change, then runs it and restarts it if it crashes.
 *
 * The bot source is never committed to the public loader repo. A GitHub
 * token with read access to the private repo is required (GITHUB_TOKEN).
 * The token is only ever sent to api.github.com and is never logged.
 *
 * Zero dependencies: only Node.js built-ins are used, so this file runs
 * as-is on Panel / Heroku / a VPS with no install step for the loader.
 *
 * Configuration (environment variables):
 *   GITHUB_TOKEN     Required. Token that can read the private bot repo.
 *   REPO_URL         Bot repo. Default: https://github.com/adev58285-star/ARYAN-X-ultra-
 *                    Also accepts owner/repo, a direct .zip URL, or a
 *                    file:// URL / local path to a zip (offline testing).
 *   BRANCH           Branch to download. Default: main
 *   DATA_DIR         Where the bot is extracted and run. Default: ./data
 *                    Point this at a persistent volume where available.
 *   UPDATE_ON_START  Set to "false" to skip the download when a bot copy
 *                    already exists in DATA_DIR. Default: true
 *   BOT_MEMORY_MB    --max-old-space-size for the bot. Default: 384
 *                    (fits a 512MB host). Set to 0 to disable the limit.
 *   MAX_RESTARTS     Crash restarts allowed. Default: 0 (unlimited)
 *   SESSION_ID etc.  Passed through to the bot untouched.
 *
 * A .env file next to this loader is also read (existing environment
 * variables win), which is handy on panels where editing a file is
 * easier than setting variables.
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const zlib = require('zlib');
const { spawn } = require('child_process');

const LOADER_DIR = __dirname;
const DEFAULT_REPO_URL = 'https://github.com/adev58285-star/ARYAN-X-ultra-';

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function clean(message) {
  let out = String(message == null ? '' : message);
  for (const secret of [process.env.GITHUB_TOKEN, process.env.SESSION_ID]) {
    if (secret) out = out.split(secret).join('***');
  }
  out = out
    .replace(/https?:\/\/\S+/gi, '[url]')
    .replace(/\bgh[pousr]_[A-Za-z0-9_]+/g, '***')
    .replace(/(?:[A-Za-z]:)?(?:\/[\w.@-]+){2,}/g, '[path]')
    .replace(/\b[\w.-]+\/[\w.-]+\b/g, '[repo]')
    .split('\n')[0]
    .slice(0, 160);
  return out;
}
function log(message) { console.log(`[LOADER] ${clean(message)}`); }
function warn(message) { console.error(`[LOADER] ${clean(message)}`); }

/** Remove the token from any text before it can reach the logs. */
function redact(text) {
  const token = process.env.GITHUB_TOKEN;
  let out = String(text == null ? '' : text);
  if (token) out = out.split(token).join('***');
  return out;
}

function envFlag(name, fallback) {
  const value = process.env[name];
  if (value == null || value === '') return fallback;
  return /^(1|true|yes|on)$/i.test(String(value).trim());
}

function envInt(name, fallback) {
  const value = parseInt(process.env[name], 10);
  return Number.isFinite(value) ? value : fallback;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Read KEY=VALUE pairs from a .env file without overriding real env vars. */
function loadDotEnv(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (_) {
    return; // No .env file: perfectly normal on Heroku/Panel variables.
  }
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!match) continue;
    const [, key, rawValue] = match;
    if (process.env[key] != null && process.env[key] !== '') continue;
    let value = rawValue.trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
}

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

loadDotEnv(path.join(LOADER_DIR, '.env'));

const config = {
  repoUrl: (process.env.REPO_URL || DEFAULT_REPO_URL).trim(),
  branch: (process.env.BRANCH || process.env.REPO_BRANCH || 'main').trim(),
  token: (process.env.GITHUB_TOKEN || '').trim(),
  updateOnStart: envFlag('UPDATE_ON_START', true),
  memoryMb: envInt('BOT_MEMORY_MB', envInt('MEMORY_LIMIT_MB', 384)),
  maxRestarts: envInt('MAX_RESTARTS', 0),
  maxDownloadMb: envInt('MAX_DOWNLOAD_MB', 200),
};

/**
 * Where the bot lives. If DATA_DIR points at the loader folder itself,
 * use ./data inside it so extracting the bot can never overwrite this
 * loader's own index.js.
 */
function resolveBotDir() {
  const requested = path.resolve(LOADER_DIR, process.env.DATA_DIR || './data');
  if (requested === LOADER_DIR) return path.join(LOADER_DIR, 'data');
  return requested;
}

const BOT_DIR = resolveBotDir();
const STATE_FILE = path.join(BOT_DIR, '.loader-state.json');
const STAGING_DIR = path.join(BOT_DIR, '.loader-staging');
const ARCHIVE_FILE = path.join(BOT_DIR, '.loader-download.zip');

/**
 * Paths inside the bot folder that belong to the user, not the source.
 * They are never overwritten and never deleted by an update:
 *   database/  SQLite database, backups, webchat store, settings
 *   session/   WhatsApp auth state (plus quarantine folders)
 *   data/      ffmpeg cache, brand image, notes, chatbot data
 *   .env       SESSION_ID and local settings
 *   config.js  deployment config (copied once on first install only)
 * plus root-level *.db files and node_modules (managed by npm).
 */
const PRESERVED_DIRS = new Set(['database', 'session', 'data', 'logs', 'node_modules', '.git']);

function isPreserved(relativePath) {
  const parts = relativePath.split('/');
  const top = parts[0];
  if (PRESERVED_DIRS.has(top)) return true;
  if (top.startsWith('session.') || top.startsWith('session-')) return true;
  if (parts.length > 1) return false;
  if (top === '.env' || (top.startsWith('.env.') && top !== '.env.example')) return true;
  if (top === 'config.js') return true;
  if (top === '.loader-state.json' || top === 'package-lock.json') return true;
  if (/\.db(-wal|-shm|\.backup)?$/.test(top)) return true;
  return false;
}

// ---------------------------------------------------------------------------
// Resolving what to download
// ---------------------------------------------------------------------------

/**
 * Turn REPO_URL into a download plan:
 *   { kind: 'github', owner, repo }  -> GitHub API zipball, token required
 *   { kind: 'url', url }             -> direct zip URL
 *   { kind: 'file', file }           -> local zip file (offline/testing)
 */
function resolveSource(repoUrl) {
  if (repoUrl.startsWith('file://')) {
    return { kind: 'file', file: decodeURIComponent(new URL(repoUrl).pathname) };
  }
  if (/^https?:\/\//i.test(repoUrl)) {
    const url = new URL(repoUrl);
    if (url.hostname === 'github.com' || url.hostname === 'www.github.com') {
      const parts = url.pathname.split('/').filter(Boolean);
      if (parts.length >= 2) {
        return {
          kind: 'github',
          owner: parts[0],
          repo: parts[1].replace(/\.git$/i, ''),
        };
      }
    }
    if (url.hostname === 'api.github.com') {
      const match = url.pathname.match(/^\/repos\/([^/]+)\/([^/]+)\/zipball\/?(.*)$/);
      if (match) {
        return { kind: 'github', owner: match[1], repo: match[2], branch: match[3] || undefined };
      }
    }
    return { kind: 'url', url: repoUrl };
  }
  const shorthand = repoUrl.match(/^([\w.-]+)\/([\w.-]+?)(?:\.git)?$/);
  if (shorthand) return { kind: 'github', owner: shorthand[1], repo: shorthand[2] };
  // Anything else is treated as a local zip path.
  return { kind: 'file', file: path.resolve(LOADER_DIR, repoUrl) };
}

function tokenMissingError() { return new Error('Access token missing.'); }

function httpStatusError(status) { return new Error(`Download failed (${status}). Check access.`); }

// -+
// Downloading (streamed to disk, redirects followed, token kept on GitHub)
// ---------------------------------------------------------------------------

function downloadOnce(url, destination, sendToken) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const transport = parsed.protocol === 'http:' ? http : https;
    const headers = {
      'User-Agent': 'ARYAN-loader',
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    };
    // The token is only ever sent to api.github.com. The zipball endpoint
    // redirects to a signed codeload URL, which needs no token.
    if (sendToken && config.token && parsed.hostname === 'api.github.com') {
      headers.Authorization = `Bearer ${config.token}`;
    }

    const request = transport.get(parsed, { headers }, (response) => {
      const status = response.statusCode || 0;

      if (status >= 300 && status < 400 && response.headers.location) {
        response.resume();
        const next = new URL(response.headers.location, parsed).toString();
        resolve({ redirect: next });
        return;
      }

      if (status !== 200) {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', (chunk) => {
          if (body.length < 4096) body += chunk;
        });
        response.on('end', () => resolve({ status, body }));
        return;
      }

      const maxBytes = config.maxDownloadMb * 1024 * 1024;
      let received = 0;
      const out = fs.createWriteStream(destination);
      response.on('data', (chunk) => {
        received += chunk.length;
        if (received > maxBytes) {
          request.destroy(new Error(`Download exceeded ${config.maxDownloadMb}MB limit.`));
        }
      });
      response.pipe(out);
      out.on('finish', () => out.close(() => resolve({ status, bytes: received })));
      out.on('error', reject);
      response.on('error', reject);
    });

    request.setTimeout(120000, () => {
      request.destroy(new Error('Download timed out after 120s.'));
    });
    request.on('error', reject);
  });
}

async function download(url, destination, source) {
  let current = url;
  for (let redirects = 0; redirects <= 5; redirects += 1) {
    const result = await downloadOnce(current, destination, true);
    if (result.redirect) {
      current = result.redirect;
      continue;
    }
    if (result.status !== 200) throw httpStatusError(result.status, result.body, source);
    return result.bytes;
  }
  throw new Error('Download failed: too many redirects.');
}

async function fetchArchive(source) {
  if (source.kind === 'file') {
    if (!fs.existsSync(source.file)) {
      throw new Error('Local archive not found.');
    }
    fs.copyFileSync(source.file, ARCHIVE_FILE);
    return fs.statSync(ARCHIVE_FILE).size;
  }

  let url;
  if (source.kind === 'github') {
    if (!config.token) throw tokenMissingError();
    const branch = source.branch || config.branch;
    url =
      `https://api.github.com/repos/${encodeURIComponent(source.owner)}/` +
      `${encodeURIComponent(source.repo)}/zipball/${encodeURIComponent(branch)}`;
    log('Downloading update...');
  } else {
    url = source.url;
    log('Downloading bot archive...');
  }

  // Retry transient failures; auth/not-found errors fail immediately so
  // the real problem is obvious in the logs.
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      return await download(url, ARCHIVE_FILE, source);
    } catch (error) {
      lastError = error;
      const message = redact(error.message);
      if (/401|403|404|GITHUB_TOKEN/.test(message)) throw error;
      warn(`Download attempt ${attempt} failed: ${message}`);
      if (attempt < 3) await sleep(attempt * 3000);
    }
  }
  throw lastError;
}

// ---------------------------------------------------------------------------
// Zip extraction (built-ins only: store + deflate, CRC checked, zip-slip safe)
// ---------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buffer) {
  let crc = -1;
  for (let i = 0; i < buffer.length; i += 1) {
    crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ buffer[i]) & 0xff];
  }
  return (crc ^ -1) >>> 0;
}

function readZipEntries(buffer) {
  // Find the End Of Central Directory record (scan from the end).
  let eocd = -1;
  const minPos = Math.max(0, buffer.length - 65557);
  for (let i = buffer.length - 22; i >= minPos; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd === -1) throw new Error('Downloaded file is not a valid zip archive.');

  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  const entries = [];

  for (let i = 0; i < count; i += 1) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error('Corrupt zip archive (bad central directory).');
    }
    const method = buffer.readUInt16LE(offset + 10);
    const crc = buffer.readUInt32LE(offset + 16);
    let compressedSize = buffer.readUInt32LE(offset + 20);
    let size = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const externalAttrs = buffer.readUInt32LE(offset + 38);
    let localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLength);

    // Zip64 extra field, when the 32-bit fields overflow.
    const extraStart = offset + 46 + nameLength;
    let extraPos = extraStart;
    while (extraPos + 4 <= extraStart + extraLength) {
      const tag = buffer.readUInt16LE(extraPos);
      const length = buffer.readUInt16LE(extraPos + 2);
      if (tag === 0x0001) {
        let p = extraPos + 4;
        if (size === 0xffffffff) { size = Number(buffer.readBigUInt64LE(p)); p += 8; }
        if (compressedSize === 0xffffffff) { compressedSize = Number(buffer.readBigUInt64LE(p)); p += 8; }
        if (localOffset === 0xffffffff) { localOffset = Number(buffer.readBigUInt64LE(p)); }
      }
      extraPos += 4 + length;
    }

    entries.push({ name, method, crc, compressedSize, size, localOffset, externalAttrs });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function extractZip(archiveFile, destinationDir) {
  const buffer = fs.readFileSync(archiveFile);
  const entries = readZipEntries(buffer);

  // GitHub zipballs wrap everything in one top folder (repo-branch/).
  // Strip it when present; a flat zip (index.js at the root) is kept as-is.
  const fileNames = entries.map((e) => e.name.replace(/\\/g, '/')).filter((n) => !n.endsWith('/'));
  const hasRootIndex = fileNames.includes('index.js');
  let stripPrefix = '';
  if (!hasRootIndex && fileNames.length > 0) {
    const first = fileNames[0].split('/')[0];
    if (first && fileNames.every((n) => n.startsWith(`${first}/`))) {
      stripPrefix = `${first}/`;
    }
  }

  let extracted = 0;
  for (const entry of entries) {
    let name = entry.name.replace(/\\/g, '/');
    if (stripPrefix && name.startsWith(stripPrefix)) name = name.slice(stripPrefix.length);
    if (!name || name.endsWith('/')) continue;
    if (name.startsWith('__MACOSX/') || name.startsWith('.git/')) continue;

    // Zip-slip protection: the target must stay inside destinationDir.
    const target = path.resolve(destinationDir, name);
    if (target !== destinationDir && !target.startsWith(destinationDir + path.sep)) {
      warn('Skipped unsafe archive entry.');
      continue;
    }

    // Never create symlinks from an archive.
    const unixMode = entry.externalAttrs >>> 16;
    if ((unixMode & 0o170000) === 0o120000) {
      warn('Skipped archive link.');
      continue;
    }

    if (buffer.readUInt32LE(entry.localOffset) !== 0x04034b50) {
      throw new Error('Corrupt archive.');
    }
    const localNameLength = buffer.readUInt16LE(entry.localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(entry.localOffset + 28);
    const dataStart = entry.localOffset + 30 + localNameLength + localExtraLength;
    const compressed = buffer.subarray(dataStart, dataStart + entry.compressedSize);

    let data;
    if (entry.method === 0) data = Buffer.from(compressed);
    else if (entry.method === 8) data = zlib.inflateRawSync(compressed);
    else throw new Error('Unsupported archive.');

    if (data.length !== entry.size || crc32(data) !== entry.crc) {
      throw new Error('Corrupt archive.');
    }

    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, data);
    if (unixMode & 0o100) {
      try { fs.chmodSync(target, 0o755); } catch (_) { /* best effort */ }
    }
    extracted += 1;
  }
  return extracted;
}

// ---------------------------------------------------------------------------
// Syncing the extracted source into the bot folder (preserving user data)
// ---------------------------------------------------------------------------

function walkFiles(root, relative = '', out = [], skipPreservedDirs = false) {
  const dir = relative ? path.join(root, relative) : root;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (_) {
    return out;
  }
  for (const entry of entries) {
    const rel = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      // Don't descend into node_modules/database/session/... when scanning
      // the installed bot: they are preserved and can be very large.
      if (skipPreservedDirs && !relative && isPreserved(rel)) continue;
      walkFiles(root, rel, out, skipPreservedDirs);
    } else {
      out.push(rel);
    }
  }
  return out;
}

function syncSource(stagingDir) {
  const stagedFiles = walkFiles(stagingDir);
  const stagedSet = new Set(stagedFiles);

  for (const rel of stagedFiles) {
    const from = path.join(stagingDir, rel);
    const to = path.join(BOT_DIR, rel);
    if (isPreserved(rel)) {
      // User data wins. The one exception: config.js is required by the
      // bot, so seed it from the archive on first install. Delete it in
      // DATA_DIR and restart to pick up a fresh upstream config.
      if (rel === 'config.js' && !fs.existsSync(to)) {
        fs.copyFileSync(from, to);
        log('First install ready.');
      }
      continue;
    }
    fs.mkdirSync(path.dirname(to), { recursive: true });
    // Replace symlinks instead of writing through them.
    try {
      if (fs.lstatSync(to).isSymbolicLink()) fs.unlinkSync(to);
    } catch (_) { /* does not exist yet */ }
    fs.copyFileSync(from, to);
  }

  // Mirror-delete: remove old source files that no longer exist upstream,
  // but never touch preserved paths or loader working files.
  let removed = 0;
  for (const rel of walkFiles(BOT_DIR, '', [], true)) {
    if (stagedSet.has(rel) || isPreserved(rel)) continue;
    if (rel.startsWith('.loader-')) continue;
    try {
      fs.unlinkSync(path.join(BOT_DIR, rel));
      removed += 1;
    } catch (_) { /* already gone */ }
  }

  // Prune now-empty source directories (preserved dirs are left alone).
  const prune = (dir, relative) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (_) {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const rel = relative ? `${relative}/${entry.name}` : entry.name;
      if (isPreserved(rel) || rel.startsWith('.loader-')) continue;
      prune(path.join(dir, entry.name), rel);
      try { fs.rmdirSync(path.join(dir, entry.name)); } catch (_) { /* not empty */ }
    }
  };
  prune(BOT_DIR, '');

  return { files: stagedFiles.length, removed };
}

// ---------------------------------------------------------------------------
// Dependencies: install only when package.json changed
// ---------------------------------------------------------------------------

function readState() {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch (_) {
    return {};
  }
}

function writeState(patch) {
  const next = { ...readState(), ...patch };
  fs.writeFileSync(STATE_FILE, `${JSON.stringify(next, null, 2)}\n`);
}

function runCommand(command, args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: 'ignore', ...options });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`Install failed (${code}).`));
    });
  });
}

async function ensureDependencies() {
  const packageFile = path.join(BOT_DIR, 'package.json');
  const packageText = fs.readFileSync(packageFile, 'utf8');
  const hash = crypto.createHash('sha256').update(packageText).digest('hex');

  let dependencyCount = 0;
  try {
    dependencyCount = Object.keys(JSON.parse(packageText).dependencies || {}).length;
  } catch (_) { /* invalid package.json will surface at bot start */ }

  const nodeModules = path.join(BOT_DIR, 'node_modules');
  const installed = dependencyCount === 0 || fs.existsSync(nodeModules);
  if (readState().packageJsonHash === hash && installed) {
    log('Dependencies up to date, skipping install.');
    return;
  }

  log('Installing bot dependencies (package.json changed or first install)...');
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  try {
    await runCommand(
      npm,
      ['install', '--omit=dev', '--no-audit', '--no-fund', '--loglevel=error'],
      {
        cwd: BOT_DIR,
        env: {
          ...process.env,
          PUPPETEER_SKIP_DOWNLOAD: 'true',
          PUPPETEER_SKIP_CHROMIUM_DOWNLOAD: 'true',
          npm_config_engine_strict: 'false',
        },
      }
    );
  } catch (error) {
    if (fs.existsSync(nodeModules)) {
      warn(`Dependency install failed (${redact(error.message)}); ` +
        'continuing with the existing node_modules.');
      return;
    }
    throw new Error(
      `Dependency install failed and no node_modules exists: ${redact(error.message)}`
    );
  }
  writeState({ packageJsonHash: hash, dependenciesInstalledAt: new Date().toISOString() });
  log('Dependencies installed.');
}

// ---------------------------------------------------------------------------
// Update flow
// ---------------------------------------------------------------------------

function botIsInstalled() {
  return (
    fs.existsSync(path.join(BOT_DIR, 'index.js')) &&
    fs.existsSync(path.join(BOT_DIR, 'package.json'))
  );
}

async function updateBot(source) {
  fs.mkdirSync(BOT_DIR, { recursive: true });
  const bytes = await fetchArchive(source);
  log(`Downloaded ${(bytes / 1024 / 1024).toFixed(2)} MB. Extracting...`);

  fs.rmSync(STAGING_DIR, { recursive: true, force: true });
  fs.mkdirSync(STAGING_DIR, { recursive: true });
  try {
    const count = extractZip(ARCHIVE_FILE, STAGING_DIR);
    if (
      !fs.existsSync(path.join(STAGING_DIR, 'index.js')) ||
      !fs.existsSync(path.join(STAGING_DIR, 'package.json'))
    ) {
      throw new Error(
        'Archive does not look like the bot source (index.js/package.json ' +
          'missing). Check REPO_URL and BRANCH.'
      );
    }
    const { removed } = syncSource(STAGING_DIR);
    log(
      `Bot source updated (${count} files${removed ? `, ${removed} stale removed` : ''}). ` +
        'Saved data preserved.'
    );
  } finally {
    fs.rmSync(STAGING_DIR, { recursive: true, force: true });
    fs.rmSync(ARCHIVE_FILE, { force: true });
  }

  writeState({
    repo: 'private',
    branch: config.branch,
    updatedAt: new Date().toISOString(),
  });
}

// ---------------------------------------------------------------------------
// Running the bot (restart on crash, forward stop signals)
// ---------------------------------------------------------------------------

let child = null;
let shuttingDown = false;

// Hosts like Heroku/Render kill a web process that does not bind $PORT
// quickly, but downloading + installing the bot can take minutes. Bind a
// tiny placeholder immediately, then release the port just before the bot
// starts so the bot's own dashboard can bind it.
let bootServer = null;
function bootPort() {
  const port = parseInt(process.env.PORT || process.env.SERVER_PORT, 10);
  return Number.isFinite(port) && port > 0 ? port : null;
}
function startBootServer() {
  const port = bootPort();
  if (!port || bootServer) return;
  bootServer = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ARYAN-X-ULTRA is starting...\n');
  });
  bootServer.on('error', () => { bootServer = null; });
  bootServer.listen(port, '0.0.0.0');
}
function stopBootServer() {
  return new Promise((resolve) => {
    if (!bootServer) return resolve();
    const server = bootServer;
    bootServer = null;
    try { if (server.closeAllConnections) server.closeAllConnections(); } catch (_) {}
    server.close(() => resolve());
    setTimeout(resolve, 2000).unref();
  });
}

async function startBotOnce() {
  await stopBootServer();
  return new Promise((resolve) => {
    const args = [];
    if (config.memoryMb > 0) args.push(`--max-old-space-size=${config.memoryMb}`);
    args.push('--expose-gc', 'index.js');

    const env = { ...process.env, ARYAN_LOADER: '1' };
    if (!env.PORT && env.SERVER_PORT) env.PORT = env.SERVER_PORT;

    log(`Starting bot${config.memoryMb > 0 ? ` (memory limit ${config.memoryMb}MB)` : ''}...`);
    child = spawn(process.execPath, args, { cwd: BOT_DIR, env, stdio: 'inherit' });
    const startedAt = Date.now();

    child.on('error', (error) => {
      warn(`Failed to start bot: ${redact(error.message)}`);
      resolve({ code: 1, ranMs: Date.now() - startedAt });
    });
    child.on('close', (code, signal) => {
      const ranMs = Date.now() - startedAt;
      child = null;
      resolve({ code: code == null ? 1 : code, signal, ranMs });
    });
  });
}

async function runBot() {
  let restarts = 0;
  let delayMs = 2000;

  for (;;) {
    const { code, signal, ranMs } = await startBotOnce();
    // A stop we initiated is a clean stop, even if the bot died from the
    // forwarded signal instead of exiting 0 itself.
    if (shuttingDown) return signal ? 0 : code;

    restarts += 1;
    if (config.maxRestarts > 0 && restarts > config.maxRestarts) {
      warn(`Bot exited (${signal || `code ${code}`}) and MAX_RESTARTS=${config.maxRestarts} reached.`);
      return code || 1;
    }

    // A bot that stayed up a while gets a fresh, short restart delay.
    if (ranMs > 60000) delayMs = 2000;
    warn(
      `Bot exited (${signal || `code ${code}`}) after ${Math.round(ranMs / 1000)}s. ` +
        `Restarting in ${Math.round(delayMs / 1000)}s (restart #${restarts})...`
    );
    startBootServer();
    await sleep(delayMs);
    if (shuttingDown) return 0;
    delayMs = Math.min(delayMs * 2, 60000);
  }
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    if (shuttingDown) return;
    shuttingDown = true;
    log(`Received ${signal}, stopping bot...`);
    if (child) {
      child.kill(signal);
      // Give the bot time to flush its database, then force it.
      setTimeout(() => {
        if (child) child.kill('SIGKILL');
      }, 15000).unref();
    }
  });
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  const source = resolveSource(config.repoUrl);
  fs.mkdirSync(BOT_DIR, { recursive: true });
  startBootServer();
  log('Starting loader...');

  if (!config.updateOnStart && botIsInstalled()) {
    log('UPDATE_ON_START=false and a bot copy exists; skipping download.');
  } else {
    try {
      await updateBot(source);
    } catch (error) {
      warn(`Update failed: ${redact(error.message)}`);
      if (!botIsInstalled()) {
        warn('No existing bot copy to fall back to. Fix the problem above and restart.');
        process.exit(1);
      }
      warn('Starting existing copy.');
    }
  }

  if (!botIsInstalled()) {
    warn('Bot source missing.');
    process.exit(1);
  }

  await ensureDependencies();
  const exitCode = await runBot();
  process.exit(exitCode);
}

main().catch((error) => {
  warn('Loader failed.');
  process.exit(1);
});
