// @ts-check
//
// MongoDB connection helper shared by the server, the import worker thread and the check-db script.

const mongoose = require('mongoose');
const dns = require('dns');

// Atlas `mongodb+srv://` URIs need a DNS SRV lookup. On some Windows machines Node cannot read
// the system DNS settings and falls back to 127.0.0.1, so the lookup fails with
// "querySrv ECONNREFUSED". DNS_SERVERS (comma-separated, for example 8.8.8.8,1.1.1.1) overrides
// the resolvers. Optional.
if (process.env.DNS_SERVERS) {
  const servers = process.env.DNS_SERVERS.split(',').map((s) => s.trim()).filter(Boolean);
  dns.setServers(servers);
}

/**
 * Connects mongoose to MongoDB. Throws if no connection string is available.
 * @param {string | undefined} [uri] Connection string; defaults to the MONGODB_URI variable
 * @returns {Promise<void>}
 */
async function connectDB(uri = process.env.MONGODB_URI) {
  if (!uri) {
    throw new Error('MONGODB_URI is missing. Create a .env file (see .env.example).');
  }

  await mongoose.connect(uri);

  console.log(`MongoDB connected -> database "${mongoose.connection.name}"`);
}

module.exports = connectDB;
