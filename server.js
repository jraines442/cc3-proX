#!/usr/bin/env node
'use strict';
const http = require('node:http');
const path = require('node:path');
const { openDb, defaultUploadDir } = require('./src/db');
const { createHandler } = require('./src/app');
const { createNotifier, configFromEnv } = require('./src/notify');

async function start({
  port = Number(process.env.PORT) || 3000,
  dbFile = process.env.CC3_DB || path.join(__dirname, 'data', 'cc3.db'),
  uploadDir = defaultUploadDir(dbFile),
  notifyConfig = configFromEnv(),
} = {}) {
  const db = openDb(dbFile);
  const notifier = createNotifier(db, notifyConfig);
  const server = http.createServer(createHandler(db, { notifier, uploadDir }));
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  return { server, db, port: server.address().port, uploadDir };
}

if (require.main === module) {
  start()
    .then(({ port }) => {
      console.log(`CC3 demo is running at http://localhost:${port}`);
      console.log('Press Ctrl+C to stop.');
    })
    .catch((err) => {
      if (err.code === 'EADDRINUSE') {
        console.error(`Port ${process.env.PORT || 3000} is already in use. Close the other program or set PORT to a different number.`);
      } else {
        console.error(err.message);
      }
      process.exit(1);
    });
}

module.exports = { start };
