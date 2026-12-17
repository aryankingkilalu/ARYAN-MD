const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  jidNormalizedUser,
} = require('@whiskeysockets/baileys');
const pino = require('pino');
const fs = require('fs');
const path = require('path');
const express = require('express');
const zlib = require('zlib');
require('dotenv').config();

const { connectDatabase } = require('./database');

const app = express();
const PORT = process.env.PORT || 3000;

app.get('/', (req, res) => {
  res.status(200).send('ARYAN-MD / TEDDY-XMD-ULTRA Bot is running with PostgreSQL!');
});

app.get('/health', (req, res) => {
  res.status(200).json({ status: 'ok', service: 'ARYAN-MD' });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`[WEB] Listening on port ${PORT}`);
});

const SESSION_DIR = path.join(__dirname, 'session');
if (!fs.existsSync(SESSION_DIR)) {
  fs.mkdirSync(SESSION_DIR, { recursive: true });
}

async function loadSessionFromEnv() {
  const sessionId = process.env.SESSION_ID;
  const credsPath = path.join(SESSION_DIR, 'creds.json');

  if (!sessionId || !sessionId.trim()) {
    console.log('[SESSION] SESSION_ID is not set. Add SESSION_ID in Heroku Config Vars.');
    return false;
  }

  try {
    let payload = sessionId.trim();
    if (payload.includes('~')) {
      payload = payload.slice(payload.lastIndexOf('~') + 1).trim();
    }

    const buf = Buffer.from(payload, 'base64');
    let jsonStr;

    try {
      jsonStr = zlib.gunzipSync(buf).toString('utf-8');
    } catch (_) {
      try {
        jsonStr = zlib.inflateSync(buf).toString('utf-8');
      } catch (__) {
        jsonStr = buf.toString('utf-8');
      }
    }

    JSON.parse(jsonStr);
    fs.writeFileSync(credsPath, jsonStr, 'utf-8');
    console.log('[SESSION] Session credentials saved to session/creds.json');
    return true;
  } catch (err) {
    console.error('[SESSION ERROR] Could not parse SESSION_ID:', err.message);
    return false;
  }
}

async function startBot() {
  await connectDatabase();
  await loadSessionFromEnv();

  const { state, saveCreds } = await useMultiFileAuthState(SESSION_DIR);
  const { version } = await fetchLatestBaileysVersion();

  const sock = makeWASocket({
    version,
    logger: pino({ level: 'silent' }),
    printQRInTerminal: false,
    auth: {
      creds: state.creds,
      keys: makeCacheableSignalKeyStore(state.keys, pino({ level: 'silent' })),
    },
    browser: ['ARYAN-MD', 'Chrome', '1.0.0'],
    syncFullHistory: false,
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect } = update;

    if (connection === 'close') {
      const code = lastDisconnect?.error?.output?.statusCode;
      const shouldReconnect = code !== DisconnectReason.loggedOut;
      console.log(`[WA] Connection closed (${code || 'unknown'}). Reconnect: ${shouldReconnect}`);
      if (shouldReconnect) {
        setTimeout(startBot, 5000);
      } else {
        console.log('[WA] Logged out. Generate a fresh SESSION_ID.');
      }
    } else if (connection === 'open') {
      console.log('[WA] Connected successfully!');
      try {
        const me = jidNormalizedUser(sock.user.id);
        await sock.sendMessage(me, {
          text: '*ARYAN-MD Connected!*

Bot is online on Heroku with PostgreSQL (Neon).',
        });
      } catch (_) {}
    }
  });

  sock.ev.on('messages.upsert', async (m) => {
    try {
      const msg = m.messages && m.messages[0];
      if (!msg || !msg.message || msg.key.fromMe) return;

      const body =
        msg.message.conversation ||
        msg.message.extendedTextMessage?.text ||
        '';
      const prefix = process.env.PREFIX || '.';
      if (!body.startsWith(prefix)) return;

      const args = body.slice(prefix.length).trim().split(/\s+/);
      const cmd = (args.shift() || '').toLowerCase();
      const from = msg.key.remoteJid;

      if (cmd === 'ping') {
        const t0 = Date.now();
        const sent = await sock.sendMessage(from, { text: 'Pinging...' }, { quoted: msg });
        const ms = Date.now() - t0;
        await sock.sendMessage(from, { text: `*Pong!* 🏓\nSpeed: *${ms}ms*`, edit: sent.key });
      } else if (cmd === 'alive' || cmd === 'menu') {
        await sock.sendMessage(from, {
          text: `*ARYAN-MD* is active!\nPrefix: *${prefix}*\nCommands: *${prefix}ping*, *${prefix}alive*`,
        }, { quoted: msg });
      }
    } catch (err) {
      console.error('[MSG ERROR]', err.message);
    }
  });
}

startBot().catch((err) => {
  console.error('[FATAL]', err.message);
});
