'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');

const BOT_NAME = process.env.BOT_NAME || 'ARYAN-X ULTRA';
const PORT = Number(process.env.PORT) || 3000;
const ENV_FILE = path.join(__dirname, '.env');

function loadEnvSafely() {
  if (!fs.existsSync(ENV_FILE)) {
    try {
      const initialSession = String(process.env.SESSION_ID || '').trim();
      fs.writeFileSync(ENV_FILE, `SESSION_ID=${initialSession}\n`, 'utf8');
    } catch (_) {}
  }

  try {
    const content = fs.readFileSync(ENV_FILE, 'utf8');
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eqIdx = line.indexOf('=');
      if (eqIdx === -1) continue;
      const key = line.slice(0, eqIdx).trim();
      let val = line.slice(eqIdx + 1).trim();
      val = val.replace(/^(['"])(.*)\1$/, '$2').trim();
      // Never overwrite an existing non-empty process.env[key] with an empty value
      if (!process.env[key] && val) {
        process.env[key] = val;
      }
    }
  } catch (err) {
    console.error('[ENV] Warning reading .env:', err.message);
  }
}

function normalizeSessionId() {
  const sid = String(process.env.SESSION_ID || '').trim().replace(/^['"]|['"]$/g, '');
  if (sid) {
    process.env.SESSION_ID = sid;
    global.SESSION_ID = sid;
    return sid;
  }
  return '';
}

function startHealthServer() {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      status: 'ok',
      bot: BOT_NAME,
      sessionConfigured: Boolean(process.env.SESSION_ID)
    }));
  });
  server.on('error', (err) => {
    console.warn('[HTTP] Server notice:', err.message);
  });
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`[HTTP] Keep-alive server listening on port ${PORT}`);
  });
}

async function boot() {
  loadEnvSafely();
  const sid = normalizeSessionId();
  console.log(`[INIT] Starting ${BOT_NAME}...`);
  console.log(`[SESSION] SESSION_ID status: ${sid ? 'configured (' + sid.slice(0, 10) + '...)' : 'not set'}`);

  startHealthServer();

  // If a full bot module/entry exists alongside this loader, load it; otherwise keep alive cleanly
  const candidateEntries = ['bot.js', 'main.js', 'core/index.js', 'src/index.js'];
  for (const rel of candidateEntries) {
    const full = path.join(__dirname, rel);
    if (fs.existsSync(full)) {
      console.log(`[BOOT] Launching ${rel}...`);
      require(full);
      return;
    }
  }

  console.log('[READY] Repo entry initialized without wiping SESSION_ID.');
}

boot().catch((err) => {
  console.error('[FATAL] Boot error:', err);
});
