const { Pool } = require('pg');

const DEFAULT_PG_URL = process.env.DATABASE_URL || process.env.POSTGRES_URL || process.env.POSTGRESQL_URL || "postgresql://neondb_owner:npg_lSCsHBtQfJ25@ep-cool-block-bc0xpu8w.c-16.us-east-1.aws.neon.tech/Teddytech?sslmode=require&channel_binding=require";

let pool = null;
let isConnected = false;
const memoryStore = new Map();

async function connectDatabase() {
  const uri = (DEFAULT_PG_URL || '').trim();

  if (uri && (uri.startsWith('postgres://') || uri.startsWith('postgresql://'))) {
    try {
      pool = new Pool({
        connectionString: uri,
        ssl: { rejectUnauthorized: false },
        connectionTimeoutMillis: 10000,
      });

      const client = await pool.connect();
      await client.query(`
        CREATE TABLE IF NOT EXISTS bot_kv_store (
          k TEXT PRIMARY KEY,
          v TEXT NOT NULL,
          updated_at TIMESTAMPTZ DEFAULT NOW()
        );
      `);
      client.release();

      isConnected = true;
      console.log('[DB] Connected to PostgreSQL (Neon) successfully.');
      return { driver: 'postgresql', connected: true, pool, store: memoryStore };
    } catch (err) {
      console.error('[DB] PostgreSQL connection failed:', err.message);
      console.log('[DB] Falling back to in-memory store so bot stays alive.');
      return { driver: 'memory', connected: false, pool: null, store: memoryStore };
    }
  }

  console.log('[DB] No PostgreSQL URI found. Using in-memory store.');
  return { driver: 'memory', connected: false, pool: null, store: memoryStore };
}

module.exports = {
  connectDatabase,
  getPool: () => pool,
  memoryStore,
  isConnected: () => isConnected,
};
