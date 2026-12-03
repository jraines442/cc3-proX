'use strict';
const crypto = require('node:crypto');

const SESSION_MS = 7 * 24 * 60 * 60 * 1000;

const isStaff = (role) => role === 'staff' || role === 'admin';

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

function verifyPassword(password, stored) {
  const parts = String(stored).split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const salt = Buffer.from(parts[1], 'hex');
  const expected = Buffer.from(parts[2], 'hex');
  const actual = crypto.scryptSync(password, salt, expected.length);
  return crypto.timingSafeEqual(actual, expected);
}

function bearerToken(req) {
  const header = req.headers.authorization || '';
  return header.startsWith('Bearer ') ? header.slice(7).trim() : null;
}

function startSession(db, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)')
    .run(token, userId, new Date().toISOString());
  return token;
}

function endSession(db, token) {
  if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
}

function publicUser(db, userId) {
  return db
    .prepare('SELECT id, email, name, role, department_id AS departmentId FROM users WHERE id = ?')
    .get(userId);
}

function currentUser(db, req) {
  const token = bearerToken(req);
  if (!token) return null;
  const row = db
    .prepare(`SELECT u.id, u.email, u.name, u.role, u.department_id AS departmentId,
                     s.created_at AS sessionAt
              FROM sessions s JOIN users u ON u.id = s.user_id
              WHERE s.token = ?`)
    .get(token);
  if (!row) return null;
  if (Date.now() - Date.parse(row.sessionAt) > SESSION_MS) {
    endSession(db, token);
    return null;
  }
  const { sessionAt, ...user } = row;
  return user;
}

module.exports = {
  isStaff,
  hashPassword,
  verifyPassword,
  bearerToken,
  startSession,
  endSession,
  publicUser,
  currentUser,
};
