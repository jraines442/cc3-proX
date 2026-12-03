'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { hashPassword } = require('./auth');
const { STATUS_LABELS } = require('./constants');
const { DEPARTMENTS, CATEGORIES, USERS, SAMPLE_TICKETS } = require('./seed-data');

let DatabaseSync;
try {
  ({ DatabaseSync } = require('node:sqlite'));
} catch {
  throw new Error('CC3 needs Node.js 22.13 or newer (it uses the built-in SQLite module). Download it from https://nodejs.org');
}

const DAY = 24 * 60 * 60 * 1000;
const nowIso = (ms = Date.now()) => new Date(ms).toISOString();

const SCHEMA = `
CREATE TABLE IF NOT EXISTS departments (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  department_id INTEGER NOT NULL REFERENCES departments(id)
);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('citizen','staff','admin')),
  department_id INTEGER REFERENCES departments(id),
  phone TEXT,
  notify_email INTEGER NOT NULL DEFAULT 1,
  notify_sms INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tickets (
  id INTEGER PRIMARY KEY,
  number TEXT UNIQUE,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  location TEXT,
  category_id INTEGER NOT NULL REFERENCES categories(id),
  department_id INTEGER NOT NULL REFERENCES departments(id),
  status TEXT NOT NULL CHECK (status IN ('new','open','in_progress','waiting_citizen','closed','rejected')),
  priority TEXT NOT NULL CHECK (priority IN ('low','medium','high','critical')),
  submitted_by INTEGER NOT NULL REFERENCES users(id),
  assigned_to INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  resolved_at TEXT
);
CREATE TABLE IF NOT EXISTS comments (
  id INTEGER PRIMARY KEY,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  author_id INTEGER NOT NULL REFERENCES users(id),
  body TEXT NOT NULL,
  internal INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  actor_id INTEGER REFERENCES users(id),
  message TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS attachments (
  id INTEGER PRIMARY KEY,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  uploaded_by INTEGER NOT NULL REFERENCES users(id),
  filename TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  storage_name TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ticket_id INTEGER REFERENCES tickets(id) ON DELETE CASCADE,
  channel TEXT NOT NULL CHECK (channel IN ('email','sms')),
  recipient TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued','sent','logged','failed')),
  error TEXT,
  created_at TEXT NOT NULL,
  sent_at TEXT
);
`;

// Databases created by version 0.2 lack the newer columns; add them in place.
function migrate(db) {
  const cols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  if (!cols.includes('phone')) db.exec('ALTER TABLE users ADD COLUMN phone TEXT');
  if (!cols.includes('notify_email')) db.exec('ALTER TABLE users ADD COLUMN notify_email INTEGER NOT NULL DEFAULT 1');
  if (!cols.includes('notify_sms')) db.exec('ALTER TABLE users ADD COLUMN notify_sms INTEGER NOT NULL DEFAULT 0');
}

function tx(db, fn) {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function logEvent(db, ticketId, actorId, message, at = nowIso()) {
  db.prepare('INSERT INTO events (ticket_id, actor_id, message, created_at) VALUES (?, ?, ?, ?)')
    .run(ticketId, actorId, message, at);
}

// Human-friendly reference such as SR-2026-00042, built from the year and row id.
const makeNumber = (createdAt, id) => `SR-${createdAt.slice(0, 4)}-${String(id).padStart(5, '0')}`;

function seed(db) {
  if (db.prepare('SELECT COUNT(*) AS n FROM departments').get().n > 0) return;
  const now = Date.now();

  tx(db, () => {
    const deptIds = {};
    for (const name of DEPARTMENTS) {
      deptIds[name] = Number(db.prepare('INSERT INTO departments (name) VALUES (?)').run(name).lastInsertRowid);
    }

    const catIds = {};
    for (const [name, dept] of CATEGORIES) {
      catIds[name] = Number(
        db.prepare('INSERT INTO categories (name, department_id) VALUES (?, ?)').run(name, deptIds[dept]).lastInsertRowid,
      );
    }

    const userIds = {};
    for (const u of USERS) {
      userIds[u.key] = Number(
        db
          .prepare('INSERT INTO users (email, name, password_hash, role, department_id, created_at) VALUES (?, ?, ?, ?, ?, ?)')
          .run(u.email, u.name, hashPassword(u.password), u.role, u.department ? deptIds[u.department] : null, nowIso(now))
          .lastInsertRowid,
      );
    }

    SAMPLE_TICKETS.forEach(([title, catName, status, priority, daysAgo, submitterKey, assigneeKey, location], i) => {
      const createdMs = now - daysAgo * DAY - i * 3600000;
      const createdAt = nowIso(createdMs);
      const closing = status === 'closed' || status === 'rejected';
      const updatedAt = status === 'new' ? createdAt : nowIso(Math.min(now, createdMs + 2 * DAY));
      const resolvedAt = closing ? nowIso(Math.min(now, createdMs + 3 * DAY)) : null;
      const categoryId = catIds[catName];
      const deptId = db.prepare('SELECT department_id AS d FROM categories WHERE id = ?').get(categoryId).d;
      const submittedBy = userIds[submitterKey];
      const assignedTo = assigneeKey ? userIds[assigneeKey] : null;

      const info = db
        .prepare(`INSERT INTO tickets (title, description, location, category_id, department_id, status, priority,
                                       submitted_by, assigned_to, created_at, updated_at, resolved_at)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(
          title,
          `${title}. Reported by a resident; please inspect and advise on next steps.`,
          location,
          categoryId,
          deptId,
          status,
          priority,
          submittedBy,
          assignedTo,
          createdAt,
          updatedAt,
          resolvedAt,
        );
      const id = Number(info.lastInsertRowid);
      db.prepare('UPDATE tickets SET number = ? WHERE id = ?').run(makeNumber(createdAt, id), id);

      logEvent(db, id, submittedBy, 'Request submitted', createdAt);
      const staffId = userIds.staff;
      if (status !== 'new') {
        logEvent(db, id, assignedTo ?? staffId, `Status changed from New to ${STATUS_LABELS[status]}`, nowIso(createdMs + DAY));
      }
      if (status === 'in_progress' || status === 'waiting_citizen') {
        const text = status === 'waiting_citizen'
          ? 'Could you confirm the exact location and send a photo if you can?'
          : 'A crew has been assigned. We will post an update once work is scheduled.';
        db.prepare('INSERT INTO comments (ticket_id, author_id, body, internal, created_at) VALUES (?, ?, ?, 0, ?)')
          .run(id, staffId, text, nowIso(createdMs + DAY));
      }
    });
  });
}

// file: path to the SQLite file, or ':memory:' for tests.
function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON;');
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  db.exec(SCHEMA);
  migrate(db);
  seed(db);
  return db;
}

// Where uploaded photos live. Tests pass their own temp folder.
function defaultUploadDir(dbFile) {
  if (process.env.CC3_UPLOADS) return process.env.CC3_UPLOADS;
  if (dbFile === ':memory:') return fs.mkdtempSync(path.join(os.tmpdir(), 'cc3-uploads-'));
  return path.join(path.dirname(dbFile), 'uploads');
}

module.exports = { openDb, tx, logEvent, nowIso, makeNumber, defaultUploadDir };
