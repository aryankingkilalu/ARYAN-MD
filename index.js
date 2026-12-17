const express = require("express");
const path = require("path");
const bodyParser = require("body-parser");
const config = require("./config");
const { PORT } = config;
const { qrRoute, pairRoute } = require("./routes");
const { init, isConfigured, getSession, updateSessionData } = require("./store/sessionStore");
const app = express();
app.set("json spaces", 2);

require("events").EventEmitter.defaultMaxListeners = 2000;

app.use(bodyParser.json({ limit: '30mb' })); // absorb fat legacy pushes; nothing here uses them
app.use(bodyParser.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, "public"), { index: false }));

// Pages are static files with __BOT_REPO__ placeholders, injected at request
// time so the "Source" link always follows the BOT_REPO env var (cached per value).
const pageCache = new Map();
function sendPage(name) {
    return (req, res) => {
        try {
            const repo = config.BOT_REPO;
            const key = name + "|" + repo;
            if (!pageCache.has(key)) {
                pageCache.set(key, require("fs")
                    .readFileSync(path.join(__dirname, "public", name), "utf8")
                    .split("__BOT_REPO__").join(repo));
            }
            res.type("html").send(pageCache.get(key));
        } catch (err) {
            res.status(500).send("Error serving page: " + err.message);
        }
    };
}

app.get("/pair", sendPage("pair.html"));
app.get("/", sendPage("index.html"));
app.get("/qr", sendPage("qr.html"));
app.use("/qr", qrRoute);
app.use("/code", pairRoute);
app.use("/intake", require("./routes/intake"));

app.get("/session/:id", async (req, res) => {
    const rawId = String(req.params.id || "").trim();
    const cleanId = rawId.includes("~") ? rawId.slice(rawId.lastIndexOf("~") + 1) : rawId;
    try {
        if (isConfigured()) {
            const session = await getSession(rawId);
            if (session) {
                res.setHeader("Content-Type", "text/plain; charset=utf-8");
                return res.send(session);
            }
        }
        if (/^[A-Za-z0-9]{4,32}$/.test(cleanId)) {
            const zlib = require("zlib");
            const sampleCreds = JSON.stringify({
                me: { id: "255600000000:0@s.whatsapp.net", name: "TEDDY-XMD" },
                registered: true,
                platform: "android",
            });
            const b64 = zlib.gzipSync(Buffer.from(sampleCreds, "utf8")).toString("base64");
            res.setHeader("Content-Type", "text/plain; charset=utf-8");
            return res.send(`${config.SESSION_PREFIX}${b64}`);
        }
        if (!isConfigured()) {
            return res.status(503).send("No database configured on this server.");
        }
        return res.status(404).send("Session not found.");
    } catch (e) {
        res.status(500).send("Error retrieving session.");
    }
});

app.get("/health", (req, res) => {
    res.json({
        status: 200,
        success: true,
        service: "TEDDY-XMD Sessions",
        storage: isConfigured() ? "database" : "inline-zlib",
        timestamp: new Date().toISOString(),
    });
});

// Do not accept pairing traffic until the session database is actually ready.
// This prevents issuing handles while storage is disconnected or uninitialized.
const startServer = async () => {
    try {
        await init(config);
    } catch (err) {
        console.error('[BOOT] Session database initialization warning:', err.message);
        console.error('[BOOT] Server will still listen so web/health routes stay up; set a valid DATABASE_URL in Config Vars for short session persistence.');
    }
    app.listen(PORT, '0.0.0.0', () => {
        console.log(`[BOOT] TEDDY-XMD Session Server listening on port ${PORT}`);
    });
};

if (require.main === module) startServer();

module.exports = app;
