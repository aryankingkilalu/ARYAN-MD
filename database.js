const mongoose = require('mongoose');

let isConnected = false;
const memoryStore = new Map();

async function connectDatabase() {
  const uri = process.env.MONGO_URL || process.env.MONGODB_URI || process.env.DATABASE_URL || '';

  if (uri && (uri.startsWith('mongodb://') || uri.startsWith('mongodb+srv://'))) {
    try {
      await mongoose.connect(uri, {
        serverSelectionTimeoutMS: 10000,
      });
      isConnected = true;
      console.log('[DB] Connected to MongoDB successfully.');
      return { driver: 'mongodb', connected: true, store: memoryStore };
    } catch (err) {
      console.error('[DB] MongoDB connection failed:', err.message);
      console.log('[DB] Using memory fallback so bot stays alive.');
      return { driver: 'memory', connected: false, store: memoryStore };
    }
  }

  console.log('[DB] No MongoDB URI set in env (MONGO_URL / MONGODB_URI). Using memory store.');
  return { driver: 'memory', connected: false, store: memoryStore };
}

module.exports = {
  connectDatabase,
  mongoose,
  memoryStore,
  isConnected: () => isConnected,
};
