#!/usr/bin/env node
'use strict';
const http = require('node:http');
const path = require('node:path');
const { createDb, migrate, resetSchema } = require('./src/db');
const { seedIfEmpty } = require('./src/seed');
const { createHandler } = require('./src/app');
const { createNotifier, configFromEnv } = require('./src/notify');

const NEED_DB = 'Set DATABASE_URL to a PostgreSQL connection string, for example postgres://cc3:password@localhost:5432/cc3';

async function start({
  port = Number(process.env.PORT) || 3000,
  host = process.env.HOST || '127.0.0.1',
  databaseUrl = process.env.DATABASE_URL,
  uploadDir = process.env.UPLOAD_DIR || path.join(__dirname, 'data', 'uploads'),
  notifyConfig = configFromEnv(),
  reset = false, // tests only: wipe the schema first
} = {}) {
  if (!databaseUrl) throw new Error(NEED_DB);
  const db = createDb(databaseUrl);
  try {
    if (reset) await resetSchema(db);
    await migrate(db);
    await seedIfEmpty(db);
  } catch (err) {
    await db.close();
    throw err;
  }

  const notifier = createNotifier(db, notifyConfig);
  const server = http.createServer(createHandler(db, { notifier, uploadDir }));
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, resolve);
    });
  } catch (err) {
    await db.close();
    throw err;
  }

  const stop = async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await db.close();
  };
  return { server, db, port: server.address().port, uploadDir, stop };
}

if (require.main === module) {
  start()
    .then(({ port }) => {
      console.log(`CC3 is running at http://localhost:${port}`);
      console.log('Press Ctrl+C to stop.');
    })
    .catch((err) => {
      if (err.code === 'EADDRINUSE') {
        console.error(`Port ${process.env.PORT || 3000} is already in use. Close the other program or set PORT to a different number.`);
      } else if (err.code === 'ECONNREFUSED' || err.code === '28P01' || err.code === '3D000') {
        console.error(`Could not connect to PostgreSQL. Check DATABASE_URL and that the database is running. (${err.message})`);
      } else {
        console.error(err.message);
      }
      process.exit(1);
    });
}

module.exports = { start };
