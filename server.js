'use strict';

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const cookieParser = require('cookie-parser');
const multer = require('multer');
const bcrypt = require('bcryptjs');
const Database = require('better-sqlite3');

const PORT = process.env.PORT || 3000;
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const SESSION_DAYS = 30;
// Optionaler Einladungscode: wenn gesetzt, braucht die Registrierung diesen Code.
const INVITE_CODE = process.env.INVITE_CODE || '';

fs.mkdirSync(UPLOAD_DIR, { recursive: true });

// ---------- Datenbank ----------
const db = new Database(path.join(DATA_DIR, 'ketrag.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  is_admin INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  accuracy REAL,
  category TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  photo TEXT,
  status TEXT NOT NULL DEFAULT 'offen',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS track_points (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  accuracy REAL,
  recorded_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_track_user_time ON track_points(user_id, recorded_at);
`);

const CATEGORIES = ['Hindernis', 'Baustelle', 'Sperrung', 'Schaden am Weg', 'Gefahr', 'Sonstiges'];
const STATUSES = ['offen', 'erledigt'];

// ---------- App ----------
const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());

const upload = multer({
  storage: multer.diskStorage({
    destination: UPLOAD_DIR,
    filename: (req, file, cb) => {
      const ext = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' }[file.mimetype] || '.jpg';
      cb(null, crypto.randomBytes(16).toString('hex') + ext);
    },
  }),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, cb) => cb(null, /^image\/(jpeg|png|webp)$/.test(file.mimetype)),
});

function isNum(v, min, max) {
  return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
}

function createSession(res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + SESSION_DAYS * 864e5);
  db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').run(token, userId, expires.toISOString());
  res.cookie('ketrag_session', token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.COOKIE_SECURE === '1',
    expires,
  });
}

function currentUser(req) {
  const token = req.cookies.ketrag_session;
  if (!token) return null;
  return db.prepare(`
    SELECT u.id, u.email, u.name, u.is_admin FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token = ? AND s.expires_at > ?`).get(token, new Date().toISOString()) || null;
}

function requireUser(req, res, next) {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'Bitte anmelden.' });
  req.user = user;
  next();
}

// ---------- Auth ----------
app.post('/api/register', (req, res) => {
  const { email, name, password, invite } = req.body || {};
  if (INVITE_CODE && invite !== INVITE_CODE) return res.status(403).json({ error: 'Einladungscode ist falsch.' });
  if (typeof email !== 'string' || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())) {
    return res.status(400).json({ error: 'Bitte eine gültige E-Mail-Adresse angeben.' });
  }
  if (typeof name !== 'string' || !name.trim() || name.length > 80) {
    return res.status(400).json({ error: 'Bitte einen Namen angeben.' });
  }
  if (typeof password !== 'string' || password.length < 8) {
    return res.status(400).json({ error: 'Das Passwort muss mindestens 8 Zeichen haben.' });
  }
  if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email.trim())) {
    return res.status(409).json({ error: 'Diese E-Mail ist bereits registriert.' });
  }
  // Die erste registrierte Person wird Administrator.
  const isFirst = db.prepare('SELECT COUNT(*) AS n FROM users').get().n === 0;
  const info = db.prepare('INSERT INTO users (email, name, password_hash, is_admin) VALUES (?, ?, ?, ?)')
    .run(email.trim(), name.trim(), bcrypt.hashSync(password, 10), isFirst ? 1 : 0);
  createSession(res, info.lastInsertRowid);
  res.json({ ok: true });
});

app.post('/api/login', (req, res) => {
  const { email, password } = req.body || {};
  const user = typeof email === 'string' && db.prepare('SELECT * FROM users WHERE email = ?').get(email.trim());
  if (!user || typeof password !== 'string' || !bcrypt.compareSync(password, user.password_hash)) {
    return res.status(401).json({ error: 'E-Mail oder Passwort ist falsch.' });
  }
  createSession(res, user.id);
  res.json({ ok: true });
});

app.post('/api/logout', (req, res) => {
  if (req.cookies.ketrag_session) db.prepare('DELETE FROM sessions WHERE token = ?').run(req.cookies.ketrag_session);
  res.clearCookie('ketrag_session');
  res.json({ ok: true });
});

app.get('/api/me', (req, res) => {
  const user = currentUser(req);
  res.json({ user, categories: CATEGORIES, inviteRequired: !!INVITE_CODE });
});

// ---------- Meldungen ----------
function reportRow(r) {
  return { ...r, photo_url: r.photo ? `/uploads/${r.photo}` : null };
}

app.get('/api/reports', requireUser, (req, res) => {
  const rows = db.prepare(`
    SELECT r.id, r.user_id, r.lat, r.lng, r.accuracy, r.category, r.description, r.photo, r.status, r.created_at,
           u.name AS user_name
    FROM reports r JOIN users u ON u.id = r.user_id
    ORDER BY r.created_at DESC`).all();
  res.json(rows.map(reportRow));
});

app.post('/api/reports', requireUser, upload.single('photo'), (req, res) => {
  const lat = Number(req.body.lat);
  const lng = Number(req.body.lng);
  const accuracy = req.body.accuracy ? Number(req.body.accuracy) : null;
  const category = req.body.category;
  const description = String(req.body.description || '').slice(0, 2000);
  const cleanup = () => req.file && fs.unlink(req.file.path, () => {});
  if (!isNum(lat, -90, 90) || !isNum(lng, -180, 180)) {
    cleanup();
    return res.status(400).json({ error: 'Keine gültige Position.' });
  }
  if (!CATEGORIES.includes(category)) {
    cleanup();
    return res.status(400).json({ error: 'Bitte eine Art auswählen.' });
  }
  const info = db.prepare(`
    INSERT INTO reports (user_id, lat, lng, accuracy, category, description, photo) VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(req.user.id, lat, lng, Number.isFinite(accuracy) ? accuracy : null, category, description,
      req.file ? req.file.filename : null);
  const row = db.prepare(`SELECT r.*, u.name AS user_name FROM reports r JOIN users u ON u.id = r.user_id WHERE r.id = ?`)
    .get(info.lastInsertRowid);
  res.json(reportRow(row));
});

app.patch('/api/reports/:id', requireUser, (req, res) => {
  const report = db.prepare('SELECT * FROM reports WHERE id = ?').get(req.params.id);
  if (!report) return res.status(404).json({ error: 'Meldung nicht gefunden.' });
  if (report.user_id !== req.user.id && !req.user.is_admin) return res.status(403).json({ error: 'Keine Berechtigung.' });
  const { status } = req.body || {};
  if (!STATUSES.includes(status)) return res.status(400).json({ error: 'Ungültiger Status.' });
  db.prepare('UPDATE reports SET status = ? WHERE id = ?').run(status, report.id);
  res.json({ ok: true });
});

app.delete('/api/reports/:id', requireUser, (req, res) => {
  const report = db.prepare('SELECT * FROM reports WHERE id = ?').get(req.params.id);
  if (!report) return res.status(404).json({ error: 'Meldung nicht gefunden.' });
  if (report.user_id !== req.user.id && !req.user.is_admin) return res.status(403).json({ error: 'Keine Berechtigung.' });
  db.prepare('DELETE FROM reports WHERE id = ?').run(report.id);
  if (report.photo) fs.unlink(path.join(UPLOAD_DIR, report.photo), () => {});
  res.json({ ok: true });
});

// Fotos nur für angemeldete Personen.
app.use('/uploads', requireUser, express.static(UPLOAD_DIR, { fallthrough: false, maxAge: '7d' }));

// ---------- Spur (Track) ----------
app.post('/api/track', requireUser, (req, res) => {
  const points = Array.isArray(req.body && req.body.points) ? req.body.points.slice(0, 500) : [];
  const insert = db.prepare('INSERT INTO track_points (user_id, lat, lng, accuracy, recorded_at) VALUES (?, ?, ?, ?, ?)');
  let n = 0;
  db.transaction(() => {
    for (const p of points) {
      if (!p || !isNum(p.lat, -90, 90) || !isNum(p.lng, -180, 180)) continue;
      const t = new Date(p.t);
      if (Number.isNaN(t.getTime())) continue;
      insert.run(req.user.id, p.lat, p.lng, isNum(p.accuracy, 0, 1e6) ? p.accuracy : null, t.toISOString());
      n++;
    }
  })();
  res.json({ saved: n });
});

app.get('/api/track', requireUser, (req, res) => {
  const hours = Math.min(Math.max(Number(req.query.hours) || 24, 1), 24 * 30);
  const since = new Date(Date.now() - hours * 3600e3).toISOString();
  const rows = db.prepare(`
    SELECT lat, lng, accuracy, recorded_at FROM track_points
    WHERE user_id = ? AND recorded_at >= ? ORDER BY recorded_at`).all(req.user.id, since);
  res.json(rows);
});

app.delete('/api/track', requireUser, (req, res) => {
  db.prepare('DELETE FROM track_points WHERE user_id = ?').run(req.user.id);
  res.json({ ok: true });
});

// ---------- Statische Dateien ----------
app.use('/vendor/leaflet', express.static(path.join(__dirname, 'node_modules/leaflet/dist')));
app.use(express.static(path.join(__dirname, 'public')));

app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'Das Foto ist zu gross (max. 10 MB).' : 'Upload fehlgeschlagen.' });
  }
  if (err.status === 404) return res.status(404).end();
  console.error(err);
  res.status(500).json({ error: 'Serverfehler.' });
});

// Abgelaufene Sessions aufräumen.
db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(new Date().toISOString());

if (require.main === module) {
  app.listen(PORT, () => console.log(`KETRAG läuft auf http://localhost:${PORT}`));
}

module.exports = app;
