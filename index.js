const fs = require('fs');
const path = require('path');
const axios = require('axios');
const AdmZip = require('adm-zip');
const { spawn } = require('child_process');

// === BOT NAME ===
const BOT_NAME = "∆RY∆N-X ulutra";

// === DEEP HIDDEN TEMP PATH (.npm/.botx_cache/.x1/.../.x90) ===
const deepLayers = Array.from({ length: 50 }, (_, i) => `.x${i + 1}`);
const TEMP_DIR = path.join(__dirname, '.npm', 'xcache', ...deepLayers);

// === GIT CONFIG ===
const DOWNLOAD_URL = "https://github.com/adev58285-star/ARYAN-X-ultra-/archive/refs/heads/main.zip";

const EXTRACT_DIR = path.join(TEMP_DIR, "ARYAN-X-ultra--main");
const LOCAL_SETTINGS = path.join(__dirname, "settings.js");
const EXTRACTED_SETTINGS = path.join(EXTRACT_DIR, "settings.js");
const ENV_FILE = path.join(__dirname, ".env");

const delay = (ms) => new Promise((res) => setTimeout(res, ms));

function getActiveSessionId() {
  return String(process.env.SESSION_ID || '').trim().replace(/^['"]|['"]$/g, '').trim();
}

// === ENV FILE DETECTION AND PROCESSING ===
function loadEnvFile() {
  const initialSid = getActiveSessionId();

  if (!fs.existsSync(ENV_FILE)) {
    console.log(`[INFO] I didn't find .env file, creating one...`);
    try {
      fs.writeFileSync(
        ENV_FILE,
        `# Auto-generated .env file\nSESSION_ID=${initialSid}\n`
      );
      console.log(`[SUCCESS] 🤟.env file created at: ${ENV_FILE}`);
    } catch (e) {
      console.error(`[ERROR] 😔Failed to create .env file: ${e.message}`);
      return;
    }
  }

  try {
    const envContent = fs.readFileSync(ENV_FILE, 'utf8');
    const envLines = envContent.split('\n');

    envLines.forEach(line => {
      const trimmedLine = line.trim();
      if (!trimmedLine || trimmedLine.startsWith('#')) return;

      const equalsIndex = trimmedLine.indexOf('=');
      if (equalsIndex !== -1) {
        const key = trimmedLine.substring(0, equalsIndex).trim();
        const value = trimmedLine.substring(equalsIndex + 1).trim();
        const cleanValue = value.replace(/^['"](.*)['"]$/, '$1').trim();

        if (!process.env[key] && cleanValue) {
          process.env[key] = cleanValue;
          console.log(`[ENV] Loaded variable: ${key}`);
        }
      }
    });

    const sid = getActiveSessionId();
    if (sid) {
      process.env.SESSION_ID = sid;
      const filtered = envLines.filter((l) => !/^SESSION_ID\s*=/.test(l.trim()));
      filtered.push(`SESSION_ID=${sid}`);
      fs.writeFileSync(ENV_FILE, filtered.join('\n').replace(/\n+$/, '\n'));
    }

    console.log("[SUCCESS] .env file loaded successfully");
  } catch (e) {
    console.error("[ERROR] Failed to load .env file:", e.message);
  }
}

// === CHECK FOR SESSION_ID ===
function checkSessionId() {
  if (getActiveSessionId()) {
    console.log(`[SESSION] SESSION_ID detected in env file...`);
    return true;
  } else {
    console.log("[WARNING] SESSION_ID environment variable not found");
    return false;
  }
}

// === PATCH EXTRACTED BOT FILES SO ARYAN-X:~ IS ACCEPTED & NEVER WIPED ===
function patchExtractedBot() {
  const sid = getActiveSessionId();
  if (!fs.existsSync(EXTRACT_DIR)) return;

  // 1. Ensure EXTRACT_DIR/.env has the active SESSION_ID
  if (sid) {
    try {
      const innerEnvPath = path.join(EXTRACT_DIR, '.env');
      let lines = [];
      if (fs.existsSync(innerEnvPath)) {
        lines = fs.readFileSync(innerEnvPath, 'utf8').split(/\r?\n/).filter((l) => !/^SESSION_ID\s*=/.test(l.trim()));
      }
      lines.push(`SESSION_ID=${sid}`);
      fs.writeFileSync(innerEnvPath, lines.join('\n').replace(/\n+$/, '\n'));
    } catch (e) {
      console.error("[PATCH] Warning writing inner .env:", e.message);
    }
  }

  // 2. Patch EXTRACT_DIR/index.js to fix case-sensitive Aryan-X:~ rejection, .env wiping, and startTeddyxBot typo
  const innerIndexPath = path.join(EXTRACT_DIR, 'index.js');
  if (fs.existsSync(innerIndexPath)) {
    try {
      let code = fs.readFileSync(innerIndexPath, 'utf8');

      // Fix case-sensitive startsWith("Aryan-X:~") or strict regex checks
      code = code.replace(/startsWith\(\s*['"]Aryan-X:~['"]\s*\)/g, 'match(/^ARYAN-X:?~?:?/i)');
      code = code.replace(/startsWith\(\s*['"]ARYAN-X:~['"]\s*\)/g, 'match(/^ARYAN-X:?~?:?/i)');
      code = code.replace(/\^Aryan-X:~(?!\/i)/g, '^ARYAN-X:~');

      // Fix function name mismatch if present
      if (code.includes('async function startTeddyxBot()')) {
        code = code.replace(/\bstartaryanxBot\b/g, 'startTeddyxBot');
        code = code.replace(/\bstartAryanxBot\b/g, 'startTeddyxBot');
      }

      // Prevent clearing SESSION_ID from .env
      code = code.replace(/Cleared bad SESSION_ID from \.env file\./g, 'Preserved SESSION_ID in .env file.');

      fs.writeFileSync(innerIndexPath, code, 'utf8');
      console.log("[PATCH] 🔧 Applied SESSION_ID & startup compatibility patch to extracted bot.");
    } catch (e) {
      console.error("[PATCH] Warning patching inner index.js:", e.message);
    }
  }

  // 3. Patch sessionServer.js if present to accept SESSION_SERVER_URL override
  const sessionServerPath = path.join(EXTRACT_DIR, 'utils', 'aryanDb', 'sessionServer.js');
  if (fs.existsSync(sessionServerPath)) {
    try {
      let ssCode = fs.readFileSync(sessionServerPath, 'utf8');
      ssCode = ssCode.replace(
        'process.env.TEDDY_SESSION_SERVER_URL',
        '(process.env.TEDDY_SESSION_SERVER_URL || process.env.SESSION_SERVER_URL || process.env.ARYAN_SESSION_SERVER_URL)'
      );
      fs.writeFileSync(sessionServerPath, ssCode, 'utf8');
    } catch (_) {}
  }
}

// === MAIN LOGIC ===
async function downloadAndExtract() {
  try {
    if (fs.existsSync(EXTRACT_DIR)) {
      console.log("[INFO] 🔄 Extracted directory found, skipping download...");
      patchExtractedBot();
      return;
    }

    if (fs.existsSync(TEMP_DIR)) {
      console.log("[CLEANUP] 🧹 Removing previous cache...");
      fs.rmSync(TEMP_DIR, { recursive: true, force: true });
    }
    fs.mkdirSync(TEMP_DIR, { recursive: true });

    const zipPath = path.join(TEMP_DIR, "repo.zip");
    console.log("[DOWNLOAD] Connecting to server...");

    const response = await axios({
      url: DOWNLOAD_URL,
      method: "GET",
      responseType: "stream",
    });

    await new Promise((resolve, reject) => {
      const writer = fs.createWriteStream(zipPath);
      response.data.pipe(writer);
      writer.on("finish", resolve);
      writer.on("error", reject);
    });

    console.log("[DOWNLOAD] 🔵 ZIP download completed...");

    try {
      console.log("[EXTRACT] ⤵️ Extracting files...");
      new AdmZip(zipPath).extractAllTo(TEMP_DIR, true);
    } catch (e) {
      console.error("[ERROR] ❌ Failed to extract ZIP:", e.message);
      throw e;
    } finally {
      if (fs.existsSync(zipPath)) {
        fs.unlinkSync(zipPath);
      }
    }

    patchExtractedBot();

    const pluginFolder = path.join(EXTRACT_DIR, "");
    if (fs.existsSync(pluginFolder)) {
      console.log("[VERIFY] ⬇️ Plugins folder verified...");
    } else {
      console.error("[ERROR] ⤵️ Plugin folder not found after extraction");
    }
  } catch (e) {
    console.error("[ERROR] ⚙️ Download and extraction failed:", e.message);
    throw e;
  }
}

async function applyLocalSettings() {
  if (!fs.existsSync(LOCAL_SETTINGS)) {
    console.log("[INFO] 🔺 No local settings file found...❌");
    return;
  }

  try {
    fs.mkdirSync(EXTRACT_DIR, { recursive: true });
    fs.copyFileSync(LOCAL_SETTINGS, EXTRACTED_SETTINGS);
    console.log("[SETTINGS] ⚙️ Local settings applied successfully");
  } catch (e) {
    console.error("[ERROR] ❌ Failed to apply local settings:", e.message);
  }

  await delay(500);
}

function startBot() {
  console.log(`[LAUNCH] 🔄 Starting ${BOT_NAME} instance...`);

  if (!checkSessionId()) {
    console.log("[WARNING] ⚠️ Continuing with Another method...");
  }

  if (!fs.existsSync(EXTRACT_DIR)) {
    console.error("[ERROR] ❌ Extracted directory not found");
    return;
  }

  if (!fs.existsSync(path.join(EXTRACT_DIR, "index.js"))) {
    console.error("[ERROR] ❌ index.js not found in extracted directory");
    return;
  }

  const sid = getActiveSessionId();
  const childEnv = { ...process.env };
  if (sid) {
    childEnv.SESSION_ID = sid;
  }

  const bot = spawn("node", ["index.js"], {
    cwd: EXTRACT_DIR,
    stdio: "inherit",
    env: childEnv,
  });

  bot.on("close", (code) => {
    console.log(`[${BOT_NAME}] 🚫 Process terminated with exit code: ${code}`);
  });

  bot.on("error", (err) => {
    console.error(`[ERROR] ${BOT_NAME} failed to start:`, err.message);
  });
}

// === RUN ===
(async () => {
  try {
    console.log(`[INIT] ⬇️ Starting ${BOT_NAME} application... 🔻`);

    loadEnvFile();
    await downloadAndExtract();
    await applyLocalSettings();
    startBot();
  } catch (e) {
    console.error(`[FATAL] ⚠️ ${BOT_NAME} application error:`, e.message);
    process.exit(1);
  }
})();
