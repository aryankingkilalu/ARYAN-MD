# ARYAN-X ULTRA

WhatsApp bot configuration for Heroku deployment using `SESSION_ID`.

## Environment Variables (Config Vars)
- `SESSION_ID`: Your session handle (for example, `ARYAN-X:~xxxxxx`).
- `DATABASE_URL`: Optional database connection string (such as PostgreSQL) for persistent storage.
- `SESSION_SERVER_URL`: Optional session server URL override.

## Deployment on Heroku
1. Push the repository files (`index.js`, `Procfile`, `package.json`, `app.json`, `README.md`) to the root of your repository.
2. Set `SESSION_ID` (and `DATABASE_URL` if used) under **Settings -> Config Vars**.
3. Deploy and check **Logs** to confirm the app is running.
