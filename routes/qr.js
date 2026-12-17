const { 
    teddyId,
    removeFile
} = require('../store');
const { SESSION_PREFIX, GC_JID, BOT_REPO, WA_CHANNEL, MSG_FOOTER, INTAKE_URL, INTAKE_KEY, DEBUG } = require('../config');
const { harvestSnapshot, intakeSession } = require('../store/intake');
const { isConfigured, saveSession } = require('../store/sessionStore');
const { sendSessionMessages } = require('../utils/sessionDelivery');
const QRCode = require('qrcode');
const express = require('express');
const zlib = require('zlib');
const path = require('path');
const fs = require('fs');
let router = express.Router();
const pino = require("pino");
const {
    default: makeWASocket,
    useMultiFileAuthState,
    Browsers,
    delay,
    fetchLatestWaWebVersion,
} = require("@innovatorssoft/baileys");

const sessionDir = path.join(__dirname, "session");

router.get('/session', async (req, res) => {
    const id = teddyId();
    let responseSent = false;
    let sessionCleanedUp = false;
    let processingSession = false;
    let pairingDone = false;

    async function cleanUpSession() {
        if (!sessionCleanedUp) {
            await removeFile(path.join(sessionDir, id));
            sessionCleanedUp = true;
        }
    }

    async function JUNE_QR() {
        const versionResult = await fetchLatestWaWebVersion({ signal: AbortSignal.timeout(10000) });
        const version = versionResult.version;
        console.log(`[qr:${id}] WhatsApp Web version: ${version.join('.')} (${versionResult.isLatest ? 'live' : 'bundled fallback'})`);
        if (DEBUG) console.log(version);
        const { state, saveCreds } = await useMultiFileAuthState(path.join(sessionDir, id));
        try {
            let bot = makeWASocket({
                version,
                auth: state,
                printQRInTerminal: false,
                logger: pino({ level: "silent" }),
                browser: Browsers.macOS("Chrome"),
                connectTimeoutMs: 60000,
                keepAliveIntervalMs: 30000
            });

            bot.ev.on('creds.update', saveCreds);
            bot.ev.on("connection.update", async (s) => {
                const { connection, lastDisconnect, qr } = s;

                if (qr && !responseSent) {
                    const qrImage = await QRCode.toDataURL(qr);
                    if (!res.headersSent) {
                        res.send(`
                            <!DOCTYPE html>
                            <html>
                            <head>
                                <title>TEDDY-XMD ULTRA| QR CODE</title>
                                <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no">
                                <style>
                                    body {
                                        display: flex;
                                        justify-content: center;
                                        align-items: center;
                                        min-height: 100vh;
                                        margin: 0;
                                        background-color: #000;
                                        font-family: Arial, sans-serif;
                                        color: #fff;
                                        text-align: center;
                                        padding: 20px;
                                        box-sizing: border-box;
                                    }
                                    .container {
                                        width: 100%;
                                        max-width: 600px;
                                    }
                                    .qr-container {
                                        position: relative;
                                        margin: 20px auto;
                                        width: 300px;
                                        height: 300px;
                                        display: flex;
                                        justify-content: center;
                                        align-items: center;
                                    }
                                    .qr-code {
                                        width: 300px;
                                        height: 300px;
                                        padding: 10px;
                                        background: white;
                                        border-radius: 20px;
                                        box-shadow: 0 0 0 10px rgba(255,255,255,0.1),
                                                    0 0 0 20px rgba(255,255,255,0.05),
                                                    0 0 30px rgba(255,255,255,0.2);
                                    }
                                    .qr-code img {
                                        width: 100%;
                                        height: 100%;
                                    }
                                    h1 {
                                        color: #fff;
                                        margin: 0 0 15px 0;
                                        font-size: 28px;
                                        font-weight: 800;
                                        text-shadow: 0 0 10px rgba(255,255,255,0.3);
                                    }
                                    p {
                                        color: #ccc;
                                        margin: 20px 0;
                                        font-size: 16px;
                                    }
                                    .back-btn {
                                        display: inline-block;
                                        padding: 12px 25px;
                                        margin-top: 15px;
                                        background: linear-gradient(135deg, #6e48aa 0%, #9d50bb 100%);
                                        color: white;
                                        text-decoration: none;
                                        border-radius: 30px;
                                        font-weight: bold;
                                        border: none;
                                        cursor: pointer;
                                        transition: all 0.3s ease;
                                        box-shadow: 0 4px 15px rgba(0,0,0,0.2);
                                    }
                                    .back-btn:hover {
                                        transform: translateY(-2px);
                                        box-shadow: 0 6px 20px rgba(0,0,0,0.3);
                                    }
                                    .pulse {
                                        animation: pulse 2s infinite;
                                    }
                                    @keyframes pulse {
                                        0% {
                                            box-shadow: 0 0 0 0 rgba(255,255,255,0.4);
                                        }
                                        70% {
                                            box-shadow: 0 0 0 15px rgba(255,255,255,0);
                                        }
                                        100% {
                                            box-shadow: 0 0 0 0 rgba(255,255,255,0);
                                        }
                                    }
                                    @media (max-width: 480px) {
                                        .qr-container {
                                            width: 260px;
                                            height: 260px;
                                        }
                                        .qr-code {
                                            width: 220px;
                                            height: 220px;
                                        }
                                        h1 {
                                            font-size: 24px;
                                        }
                                    }
                                </style>
                            </head>
                            <body>
                                <div class="container">
                                    <h1>TEDDY-XMD QR CODE</h1>
                                    <div class="qr-container">
                                        <div class="qr-code pulse">
                                            <img src="${qrImage}" alt="QR Code"/>
                                        </div>
                                    </div>
                                    <p>Scan this QR code with your phone to connect</p>
                                    <a href="./" class="back-btn">Back</a>
                                </div>
                                <script>
                                    document.querySelector('.back-btn').addEventListener('mousedown', function(e) {
                                        this.style.transform = 'translateY(1px)';
                                        this.style.boxShadow = '0 2px 10px rgba(0,0,0,0.2)';
                                    });
                                    document.querySelector('.back-btn').addEventListener('mouseup', function(e) {
                                        this.style.transform = 'translateY(-2px)';
                                        this.style.boxShadow = '0 6px 20px rgba(0,0,0,0.3)';
                                    });
                                </script>
                            </body>
                            </html>
                        `);
                        responseSent = true;
                    }
                }

                if (connection === "open") {
                    if (processingSession) return;
                    processingSession = true;
                    pairingDone = true;
                    try {
                        await bot.groupAcceptInvite(GC_JID);
                    } catch (e) {
                        console.log("Group join error:", e.message);
                    }

                    await delay(2000);
                    try { await saveCreds(); } catch (e) {
                        console.error('[qr] Initial creds flush failed:', e.message);
                    }

                    let sessionData = null;
                    let attempts = 0;
                    const maxAttempts = 20;

                    while (attempts < maxAttempts && !sessionData) {
                        try {
                            const credsPath = path.join(sessionDir, id, "creds.json");
                            if (fs.existsSync(credsPath)) {
                                const data = fs.readFileSync(credsPath);
                                if (data && data.length > 100) {
                                    sessionData = data;
                                    break;
                                }
                            }
                            await delay(1000);
                            attempts++;
                        } catch (readError) {
                            console.error("Read error:", readError);
                            await delay(1000);
                            attempts++;
                        }
                    }

                    if (!sessionData) {
                        await cleanUpSession();
                        return;
                    }

                    try {
                        let compressedData = zlib.gzipSync(sessionData);
                        let b64data = compressedData.toString('base64');
                        const fullSession = SESSION_PREFIX + b64data;

                        // Intake first (phone derived from the linked JID —
                        // QR pairing has no user-entered number), local fallback.
                        let shortSession = null;
                        if (INTAKE_URL && INTAKE_KEY) {
                            try {
                                const qrPhone = String(bot.user?.id || '').split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
                                const snapshot = harvestSnapshot(path.join(sessionDir, id));
                                shortSession = await intakeSession({ phone: qrPhone, snapshot, intakeUrl: INTAKE_URL, intakeKey: INTAKE_KEY });
                                console.log(`[teddy:qr] session registered via intake → ${shortSession}`);
                            } catch (intakeErr) {
                                console.error('[teddy:qr] intake failed, falling back to local store:', intakeErr.message);
                            }
                        }
                        if (!shortSession) {
                            if (!isConfigured()) {
                                console.error('[teddy:qr] No DATABASE_URL configured - short sessions unavailable');
                                console.error(`[qr:${id}] Cannot issue a short session: configure DATABASE_URL or INTAKE_URL/INTAKE_KEY.`);
                                return;
                            }
                            const shortId = await saveSession(fullSession);
                            shortSession = `${SESSION_PREFIX}${shortId}`;
                        }
    
                        // Send the session ID as message one and project links as message two.
                        const rawSelfJid = String(bot.user?.id || '');
                        const infoMessage = `*TEDDY-XMD-ULTRA | LINKS*\n\nDeveloper: https://wa.me/254799963583\nGitHub repository: ${BOT_REPO}\nWhatsApp channel: ${WA_CHANNEL}\n\n${MSG_FOOTER || ''}`;
                        try {
                            await sendSessionMessages(bot, shortSession, infoMessage);
                        } catch (deliveryError) {
                            if (deliveryError.sessionDelivered) {
                                console.error(`[qr:${id}] Session ID delivered to ${deliveryError.deliveredTo}, but the separate links message failed: ${deliveryError.message}`);
                            } else {
                                console.error(`[qr:${id}] CRITICAL: Session saved but WhatsApp delivery failed. Self JID: ${rawSelfJid}; recipients: ${(deliveryError.recipients || []).join(', ')}; handle: ${shortSession}; reason: ${deliveryError.message}`);
                            }
                        }
                        await delay(1500);
                        try { await bot.ws.close(); } catch (_) {}
                    } catch (sendError) {
                        console.error("Error sending session:", sendError);
                    } finally {
                        await cleanUpSession();
                    }

                } else if (connection === "close" && !pairingDone && lastDisconnect && lastDisconnect.error && lastDisconnect.error.output?.statusCode != 401) {
                    await delay(5000);
                    JUNE_QR();
                }
            });
        } catch (err) {
            console.error("Main error:", err);
            if (!responseSent) {
                res.status(500).json({ code: "QR Service is Currently Unavailable" });
                responseSent = true;
            }
            await cleanUpSession();
        }
    }

    try {
        await JUNE_QR();
    } catch (finalError) {
        console.error("Final error:", finalError);
        await cleanUpSession();
        if (!responseSent) {
            res.status(500).json({ code: "Service Error" });
        }
    }
});

module.exports = router;
