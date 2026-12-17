const { 
    teddyId,
    removeFile
} = require('../store');
const { SESSION_PREFIX, GC_JID, BOT_REPO, WA_CHANNEL, MSG_FOOTER, INTAKE_URL, INTAKE_KEY, DEBUG } = require('../config');
const { harvestSnapshot, intakeSession } = require('../store/intake');
const { isConfigured, saveSession } = require('../store/sessionStore');
const { sendSessionMessages } = require('../utils/sessionDelivery');
const zlib = require('zlib');
const express = require('express');
const fs = require('fs');
const path = require('path');
let router = express.Router();
const pino = require("pino");
const {
    default: makeWASocket,
    useMultiFileAuthState,
    delay,
    fetchLatestWaWebVersion,
    makeCacheableSignalKeyStore,
    Browsers,
} = require("@innovatorssoft/baileys");

const sessionDir = path.join(__dirname, "session");

// Cleanup stale session dirs older than 10 minutes on startup
try {
    if (fs.existsSync(sessionDir)) {
        const cutoff = Date.now() - 10 * 60 * 1000;
        for (const entry of fs.readdirSync(sessionDir)) {
            try {
                const p = path.join(sessionDir, entry);
                if (fs.statSync(p).isDirectory() && fs.statSync(p).mtimeMs < cutoff) {
                    fs.rmSync(p, { recursive: true, force: true });
                }
            } catch (_) {}
        }
    }
} catch (_) {}

router.get('/', async (req, res) => {
    const id = teddyId();
    let num = (req.query.number || '').replace(/[^0-9]/g, '');
    let responseSent = false;
    let sessionCleanedUp = false;
    let pairingDone = false;
    let processingSession = false;
    let reconnectCount = 0;
    const MAX_RECONNECTS = 10;

    async function cleanUpSession() {
        if (!sessionCleanedUp) {
            sessionCleanedUp = true;
            try { await removeFile(path.join(sessionDir, id)); } catch (_) {}
        }
    }

    async function TEDDY_PAIR() {
        const versionResult = await fetchLatestWaWebVersion({ signal: AbortSignal.timeout(10000) });
        const version = versionResult.version;
        console.log(`[pair:${id}] WhatsApp Web version: ${version.join('.')} (${versionResult.isLatest ? 'live' : 'bundled fallback'})`);
        if (DEBUG) console.log(`[pair:${id}] registered:`, false);
        const { state, saveCreds } = await useMultiFileAuthState(path.join(sessionDir, id));

        let bot;
        try {
            const pinoLogger = pino({ level: DEBUG ? "debug" : "warn" }).child({ level: DEBUG ? "debug" : "warn" });
            bot = makeWASocket({
                version,
                auth: {
                    creds: state.creds,
                    keys: makeCacheableSignalKeyStore(state.keys, pinoLogger),
                },
                printQRInTerminal: false,
                logger: pinoLogger,
                browser: Browsers.macOS("Chrome"),
                syncFullHistory: false,
                generateHighQualityLinkPreview: true,
                shouldIgnoreJid: jid => !!jid?.endsWith('@g.us'),
                getMessage: async () => undefined,
                markOnlineOnConnect: true,
                connectTimeoutMs: 60000,
                keepAliveIntervalMs: 30000
            });
        } catch (err) {
            console.error(`[pair:${id}] makeWASocket failed:`, err.message);
            if (!responseSent && !res.headersSent) {
                res.status(500).json({ code: "Service is Currently Unavailable" });
                responseSent = true;
            }
            await cleanUpSession();
            return;
        }

        // Attach ALL event listeners FIRST before any async work
        bot.ev.on('creds.update', saveCreds);

        bot.ev.on("connection.update", async (s) => {
            const { connection, lastDisconnect } = s;
            const statusCode = lastDisconnect?.error?.output?.statusCode;
            console.log("[pair:"+id+"] event: "+JSON.stringify(Object.keys(s))+" conn="+connection+" status="+statusCode);

            if (connection === "open") {
                if (processingSession) return;
                processingSession = true;
                pairingDone = true;
                console.log(`[pair:${id}] Pairing complete — connection open, saving session`);
                try {
                    try { await bot.groupAcceptInvite(GC_JID); } catch (_) {}

                    // Baileys emits creds.update asynchronously. Flush it, then
                    // poll briefly for the persisted credentials instead of
                    // imposing the old 50s + 8s polling delay.
                    await delay(2000);
                    try { await saveCreds(); } catch (e) {
                        console.error(`[pair:${id}] Initial creds flush failed:`, e.message);
                    }

                    let sessionData = null;
                    let attempts = 0;
                    while (attempts < 20 && !sessionData) {
                        try {
                            const credsPath = path.join(sessionDir, id, "creds.json");
                            if (fs.existsSync(credsPath)) {
                                const data = await fs.promises.readFile(credsPath);
                                if (data && data.length > 100) {
                                    JSON.parse(data.toString('utf8'));
                                    sessionData = data;
                                    break;
                                }
                            }
                        } catch (_) {}
                        await delay(1000);
                        attempts++;
                    }

                    if (!sessionData) { await cleanUpSession(); return; }

                    const compressedData = zlib.gzipSync(sessionData);
                    const b64data = compressedData.toString('base64');
                    const fullSession = SESSION_PREFIX + b64data;

                    // Intake first: push the full snapshot to the main TEDDY-XMD
                    // session server for a fleet-wide handle; fall back to a
                    // local database ID when intake is unset or fails.
                    let shortSession = null;
                    if (INTAKE_URL && INTAKE_KEY) {
                        try {
                            const snapshot = harvestSnapshot(path.join(sessionDir, id));
                            shortSession = await intakeSession({ phone: num, snapshot, intakeUrl: INTAKE_URL, intakeKey: INTAKE_KEY });
                            console.log(`[teddy:${id}] session registered via intake → ${shortSession}`);
                        } catch (intakeErr) {
                            console.error(`[teddy:${id}] intake failed, falling back to local store:`, intakeErr.message);
                        }
                    }
                    if (!shortSession) {
                        if (!isConfigured()) {
                            console.error(`[teddy:${id}] No DATABASE_URL configured - short sessions unavailable`);
                            console.error(`[pair:${id}] Cannot issue a short session: configure DATABASE_URL or INTAKE_URL/INTAKE_KEY.`);
                            return;
                        }
                        const shortId = await saveSession(fullSession);
                        shortSession = `${SESSION_PREFIX}${shortId}`;
                    }

                    // Deliver the session ID first, then send project links separately.
                    // Baileys 7's LID-aware mapping is used before falling back to the PN JID.
                    const infoMessage = `*TEDDY-XMD-ULTRA | LINKS*\n\nDeveloper: https://wa.me/254799963583\nGitHub repository: ${BOT_REPO}\nWhatsApp channel: ${WA_CHANNEL}\n\n${MSG_FOOTER || ''}`;
                    try {
                        await sendSessionMessages(bot, shortSession, infoMessage, { phone: num });
                    } catch (deliveryError) {
                        if (deliveryError.sessionDelivered) {
                            console.error(`[pair:${id}] Session ID delivered to ${deliveryError.deliveredTo}, but the separate links message failed: ${deliveryError.message}`);
                        } else {
                            console.error(`[pair:${id}] CRITICAL: Session saved but WhatsApp delivery failed. Handle: ${shortSession}; recipients: ${(deliveryError.recipients || []).join(', ')}; reason: ${deliveryError.message}`);
                        }
                    }
                    await delay(1500);
                    try { await bot.ws.close(); } catch (_) {}
                } catch (sessionError) {
                    console.error(`[pair:${id}] Session processing error:`, sessionError.message);
                } finally {
                    await cleanUpSession();
                }

            } else if (connection === "close") {
                if (pairingDone || statusCode === 401 || reconnectCount >= MAX_RECONNECTS) {
                    if (DEBUG) console.log(`[pair:${id}] Not reconnecting (done=${pairingDone}, status=${statusCode}, attempts=${reconnectCount})`);
                    await cleanUpSession();
                    return;
                }
                // WhatsApp sends 515 (restart required) after pairing code entry — must reconnect
                reconnectCount++;
                if (DEBUG) console.log(`[pair:${id}] Reconnect #${reconnectCount} in 5s (status ${statusCode})`);
                await delay(5000);
                TEDDY_PAIR();
            }
        });

        // Request pairing code AFTER listeners are attached (avoids missing close events)
        if (!bot.authState.creds.registered) {
            await delay(2000); // brief wait for WS to establish
            console.log(`[pair:${id}] Requesting pairing code for ${num}`);
            try {
                const code = await bot.requestPairingCode(num);
                console.log(`[pair:${id}] Got code: ${code}`);
                if (!responseSent && !res.headersSent) {
                    res.json({ code: code });
                    responseSent = true;
                }
            } catch (codeErr) {
                console.error(`[pair:${id}] requestPairingCode error:`, codeErr.message);
                if (!responseSent && !res.headersSent) {
                    res.status(500).json({ code: "Failed to generate pairing code" });
                    responseSent = true;
                }
                await cleanUpSession();
            }
        } else {
            if (DEBUG) console.log(`[pair:${id}] Creds already registered — awaiting reconnect/open`);
        }
    }

    try {
        await TEDDY_PAIR();
    } catch (finalError) {
        console.error(`[pair:${id}] Final error:`, finalError.message);
        await cleanUpSession();
        if (!responseSent && !res.headersSent) {
            res.status(500).json({ code: "Service Error" });
        }
    }
});

module.exports = router;
