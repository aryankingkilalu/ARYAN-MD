# ARYAN Loader

Public loader for **ARYAN-X-ULTRA**. The bot source stays in its private
repo; this loader downloads it at startup, keeps your data safe across
restarts and updates, installs dependencies only when they change, and
restarts the bot if it crashes.

Zero dependencies — the loader itself needs no `npm install`. Just Node.js
(the bot needs **Node 20**).

## How it works

1. Downloads the bot zip from the private GitHub repo using the GitHub API
   zipball endpoint with your `GITHUB_TOKEN`.
2. Extracts it into `DATA_DIR` (default `./data`) and syncs the source in.
   These are **never overwritten or deleted** by an update:
   - `database/` — SQLite database, backups, settings
   - `session/` — WhatsApp login state
   - `data/` — ffmpeg cache, notes, other runtime data
   - `.env` — `SESSION_ID` and local settings
   - `config.js` — seeded once on first install, then yours
   - root `*.db` files and `node_modules/`
3. Runs `npm install` in the bot folder only when `package.json` changed
   (or on first install).
4. Starts the bot with a memory limit (`--max-old-space-size`, default
   384MB, fits a 512MB host) and restarts it on crash with backoff.
   Panel/Heroku stop signals are forwarded so the bot can flush its
   database and exit cleanly.

If a download fails (for example an expired token) but a bot copy already
exists in `DATA_DIR`, the loader logs the error clearly and starts the
existing copy instead of staying offline.

## Required: GitHub token

The bot repo is **private**, so the loader needs a token that can read it.
Never hardcode the token in code, never commit it, and never share it.

Create one of these (GitHub → Settings → Developer settings →
Personal access tokens):

- **Fine-grained token (recommended):** Repository access = *Only select
  repositories* → the bot repo. Permissions → Repository permissions →
  **Contents: Read-only**. Nothing else.
- **Classic token:** scope **`repo`** (full control of private
  repositories — broader than needed, so prefer fine-grained).

The token owner must have access to the private repo (be the owner or an
accepted collaborator). If the repo belongs to an organization with SSO,
authorize the token for that organization too.

Then set it **manually as an environment variable on your host only**
(Heroku Config Vars, Render/Railway/Koyeb Environment/Variables, Panel
variables, or a local `.env`). It is deliberately **not** in `app.json`,
`render.yaml`, `koyeb.yaml`, or any other deployment config file, and
must never be committed or put in code/zip:

```
GITHUB_TOKEN=<set-manually-in-host-env>
SESSION_ID=<set-manually-in-host-env>
```

Errors you may see, and what they mean:

| Error | Meaning |
|---|---|
| `GITHUB_TOKEN is not set` | Set the variable above and restart. |
| `401 Unauthorized` | Token invalid, expired, or revoked. Create a new one. |
| `403 Forbidden` | Token lacks access, needs SSO authorization, or rate-limited. |
| `404` | Repo/branch not found — for a private repo this usually means the token cannot see the repo. Check the repo name, branch, and token repository access. |

## Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `GITHUB_TOKEN` | — (required) | Token that can read the private bot repo |
| `SESSION_ID` | — (required by bot) | Your ARYAN-X session id |
| `REPO_URL` | `https://github.com/adev58285-star/ARYAN-X-ultra-` | Bot repo (`owner/repo`, a direct `.zip` URL, or `file://` zip for offline testing also work) |
| `BRANCH` | `main` | Branch to download |
| `DATA_DIR` | `./data` | Where the bot is extracted and run; point at a persistent volume if you have one |
| `UPDATE_ON_START` | `true` | `false` skips the download when a bot copy already exists |
| `BOT_MEMORY_MB` | `384` | Bot heap limit in MB; `0` disables |
| `MAX_RESTARTS` | `0` | Crash restarts allowed; `0` = unlimited |

All other variables (`PREFIX`, `OWNER_NUMBER`, `BOT_MODE`, …) are passed
through to the bot untouched. A `.env` file next to the loader is also
read (real environment variables win); see `.env.example`.

## Deploy on Panel (Pterodactyl)

1. Upload this loader's files (`index.js`, `package.json`, …) to your
   server and unzip. No install step is needed for the loader.
2. Set the startup command to `node index.js` (Node 20 egg/image).
3. In the panel variables (or a `.env` file next to `index.js`), set
   `GITHUB_TOKEN` and `SESSION_ID`.
4. Start the server. First boot downloads the bot into `./data`, installs
   its dependencies (this can take a few minutes), and starts it.
5. Restarts re-download the latest bot source but keep `data/database`,
   `data/session`, `data/.env` and `data/config.js`, so your login and
   settings survive. Keep the whole `data/` folder when moving servers.

## Deploy on Heroku

1. Push **this loader** (not the bot source) to Heroku, or use the
   `app.json` in this repo for a one-click style deploy.
2. After deploy, manually add Config Vars in Heroku Settings:
   `GITHUB_TOKEN` (not in `app.json`), `SESSION_ID` (and optionally
   `REPO_URL`, `BRANCH`, `BOT_MEMORY_MB`), then restart the dyno.
3. The `Procfile` runs `web: node index.js`. Use one web dyno.

> **Persistence warning:** Heroku's filesystem is ephemeral — `DATA_DIR`
> is wiped on every dyno restart/deploy. The bot re-downloads itself and
> re-installs dependencies on each boot, and it can log back in from
> `SESSION_ID`, but local database/session files do not survive. For
> durable data on Heroku, use the bot's remote database options
> (`DATABASE_URL` / MongoDB) — or host on Panel/VPS where `data/`
> persists. The same applies to any host without a persistent disk.

## Updating

- **Bot updates:** just restart. The loader downloads the latest `main`
  and syncs it in, preserving your data. To refresh `config.js` from
  upstream, delete `data/config.js` and restart.
- **Skip updates:** set `UPDATE_ON_START=false` to boot the existing copy
  in `DATA_DIR` without downloading.
- **Loader updates:** replace `index.js` (your `data/` folder is
  untouched).

## Notes

- The token is only sent to `api.github.com` (the zipball redirect target
  is a signed URL that needs no token) and is never written to logs or
  disk by the loader.
- Downloads are capped at 200MB (`MAX_DOWNLOAD_MB`) and archives are
  checked for path traversal, symlinks, and CRC corruption before use.
- First dependency install needs network access and may compile native
  modules (for example `better-sqlite3`); on minimal images that can need
  `python3`, `make`, and `g++` if no prebuilt binary matches.

## Deploy on Render

Use the included `render.yaml` (Blueprint) or create a Web Service:
build `npm install --omit=dev`, start `node index.js`, Node 20.
Manually add `GITHUB_TOKEN` (not in `render.yaml`) and `SESSION_ID`
in Render Environment after deploy, then redeploy/restart. The blueprint mounts a 1GB disk at
`/var/data` (`DATA_DIR=/var/data`) so database/session survive restarts;
without a disk the filesystem is ephemeral like Heroku. Free instances
spin down when idle — use Starter or above for a 24/7 bot.

## Deploy on Railway

`railway.json` is included (Nixpacks, start `node index.js`, restart on
failure). Manually set `GITHUB_TOKEN` and `SESSION_ID` in Railway Variables. Add a Volume
mounted at `/data` and set `DATA_DIR=/data` for persistent data;
Railway injects `PORT` automatically — do not set it yourself.

## Deploy on Koyeb

`koyeb.yaml` + `Dockerfile` are included. `GITHUB_TOKEN` is not in
`koyeb.yaml` — manually add it (and `SESSION_ID`) as environment
variables/secrets in Koyeb after deploy, then redeploy. Attach a volume at `/data` for persistent data.

## Deploy on VPS / Docker

```bash
docker build -t aryan-loader .
docker run -d --restart unless-stopped \
  --env-file .env -e PORT=5000 -p 5000:5000 \  # .env holds GITHUB_TOKEN/SESSION_ID, never commit it
  -v aryan-data:/data aryan-loader
```

Or without Docker: Node 20, `node index.js` under pm2/systemd
(`pm2 start index.js --name aryan-loader`). `data/` persists on disk.

## Persistence by host

| Host | Data survives restart? |
|---|---|
| Panel / VPS / Docker volume | Yes (`data/` or `/data`) |
| Render with disk, Railway volume, Koyeb volume | Yes |
| Heroku, Render/Railway/Koyeb without disk/volume | No — re-downloads, logs in from `SESSION_ID`; use remote `DATABASE_URL`/Mongo for durable data |

The loader binds `PORT` (or Panel `SERVER_PORT`) immediately with a
"starting" page while downloading/installing, then hands the port to the
bot dashboard — so Heroku/Render boot checks pass on first install.
