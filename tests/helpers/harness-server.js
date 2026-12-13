// Starts the REAL server code (main.js + app.js + monitor) but with a fake database connection.
const { start } = require('../../src/main');
start({ port: Number(process.env.PORT), connect: async () => {} }).catch((err) => {
  console.error('harness failed:', err);
  process.exit(1);
});
