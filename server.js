// server.js - Project Chat
// A small, stable real-time chat app: Express + Socket.IO + SQLite.

require('dotenv').config();

const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const http = require('node:http');

const express = require('express');
const session = require('express-session');
const SQLiteStore = require('connect-sqlite3')(session);
const bcrypt = require('bcryptjs');
const multer = require('multer');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { Server } = require('socket.io');

const db = require('./db');
const Q = require('./queries');

const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'data');
const UPLOADS_DIR = path.join(ROOT, 'uploads');
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOADS_DIR, { recursive: true });

const PORT = Number(process.env.PORT) || 3000;
const SESSION_SECRET = process.env.SESSION_SECRET || 'change-this-secret-in-.env';
const MAX_FILE_MB = Number(process.env.MAX_FILE_MB) || 15;

// ---------- App & server setup ----------

const app = express();
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 2e6 });

app.set('view engine', 'pug');
app.set('views', path.join(ROOT, 'views'));
app.set('trust proxy', 1);

app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: '200kb' }));
app.use(express.urlencoded({ extended: false, limit: '100kb' }));

const sessionMiddleware = session({
  store: new SQLiteStore({ db: 'sessions.sqlite', dir: DATA_DIR }),
  secret: SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: 7 * 24 * 60 * 60 * 1000,
  },
});
app.use(sessionMiddleware);
app.use(express.static(path.join(ROOT, 'public')));

const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: true, legacyHeaders: false });
const apiLimiter = rateLimit({ windowMs: 60 * 1000, limit: 240, standardHeaders: true, legacyHeaders: false });

// ---------- Small helpers ----------

const clean = (s) => String(s ?? '').trim().replace(/\s+/g, ' ');
const validUsername = (s) => /^[a-zA-Z0-9_.]{3,20}$/.test(s);
const validDisplayName = (s) => s.length >= 1 && s.length <= 40;
const validGroupName = (s) => /^[\p{L}\p{N}_ -]{2,40}$/u.test(s);

function requireAuth(req, res, next) {
  if (!req.session.userId) return res.status(401).json({ error: 'Please log in first.' });
  next();
}

function requireCsrf(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.headers['x-csrf-token'] !== req.session.csrf) {
    return res.status(403).json({ error: 'Security token invalid, please refresh the page.' });
  }
  next();
}

function ensureCsrf(req) {
  if (!req.session.csrf) req.session.csrf = crypto.randomBytes(24).toString('hex');
  return req.session.csrf;
}

// ---------- Presence tracking (in memory) ----------

const online = new Map(); // userId -> Set of socket ids

function isOnline(userId) {
  return online.has(userId);
}

function emitToUser(userId, event, payload) {
  const sockets = online.get(userId);
  if (!sockets) return;
  for (const socketId of sockets) io.to(socketId).emit(event, payload);
}

function broadcastPresence() {
  io.emit('presence', [...online.keys()]);
}

// ---------- Auth pages ----------

app.get('/', (req, res) => res.redirect(req.session.userId ? '/chat' : '/login'));

app.get('/login', (req, res) => {
  if (req.session.userId) return res.redirect('/chat');
  res.render('auth', { mode: 'login', title: 'Login - Project Chat' });
});

app.get('/register', (req, res) => {
  if (req.session.userId) return res.redirect('/chat');
  res.render('auth', { mode: 'register', title: 'Register - Project Chat' });
});

app.post('/register', loginLimiter, async (req, res) => {
  const username = clean(req.body.username).toLowerCase();
  const displayName = clean(req.body.displayName) || username;
  const password = String(req.body.password || '');

  if (!validUsername(username)) {
    return res.status(400).render('auth', { mode: 'register', title: 'Register - Project Chat', error: 'Username must be 3-20 characters: letters, numbers, "_" or "." only.' });
  }
  if (!validDisplayName(displayName)) {
    return res.status(400).render('auth', { mode: 'register', title: 'Register - Project Chat', error: 'Display name must be 1-40 characters.' });
  }
  if (password.length < 8 || password.length > 128) {
    return res.status(400).render('auth', { mode: 'register', title: 'Register - Project Chat', error: 'Password must be 8-128 characters.' });
  }

  try {
    const hash = await bcrypt.hash(password, 12);
    const info = db.prepare(
      `INSERT INTO users (username, display_name, password_hash) VALUES (?, ?, ?)`
    ).run(username, displayName, hash);
    const userId = Number(info.lastInsertRowid);

    const general = db.prepare(`SELECT id FROM groups WHERE name = 'General'`).get();
    if (general) db.prepare(`INSERT OR IGNORE INTO group_members (group_id, user_id) VALUES (?, ?)`).run(general.id, userId);

    req.session.regenerate((err) => {
      if (err) return res.status(500).render('auth', { mode: 'register', title: 'Register - Project Chat', error: 'Could not start a session. Please try again.' });
      req.session.userId = userId;
      ensureCsrf(req);
      req.session.save(() => res.redirect('/chat'));
    });
  } catch {
    res.status(400).render('auth', { mode: 'register', title: 'Register - Project Chat', error: 'That username is already taken.' });
  }
});

app.post('/login', loginLimiter, async (req, res) => {
  const username = clean(req.body.username).toLowerCase();
  const password = String(req.body.password || '');
  const user = Q.getUserByUsername(username);
  const genericError = 'Invalid username or password.';

  if (!user) {
    await bcrypt.compare(password, '$2a$12$invalidinvalidinvalidinvalidinvalidinvalidinvalidinva'); // constant-time-ish
    return res.status(401).render('auth', { mode: 'login', title: 'Login - Project Chat', error: genericError });
  }
  const ok = await bcrypt.compare(password, user.password_hash);
  if (!ok) return res.status(401).render('auth', { mode: 'login', title: 'Login - Project Chat', error: genericError });

  req.session.regenerate((err) => {
    if (err) return res.status(500).render('auth', { mode: 'login', title: 'Login - Project Chat', error: 'Could not start a session. Please try again.' });
    req.session.userId = user.id;
    ensureCsrf(req);
    db.prepare(`UPDATE users SET last_seen = CURRENT_TIMESTAMP WHERE id = ?`).run(user.id);
    req.session.save(() => res.redirect('/chat'));
  });
});

app.post('/logout', requireAuth, (req, res) => {
  req.session.destroy(() => {
    res.clearCookie('connect.sid');
    res.redirect('/login');
  });
});

// ---------- Main chat page ----------

app.get('/chat', requireAuth, (req, res) => {
  const user = Q.getUser(req.session.userId);
  if (!user) return res.redirect('/login');
  res.render('chat', {
    title: 'Project Chat',
    user,
    groups: Q.myGroups(user.id),
    csrfToken: ensureCsrf(req),
  });
});

// ---------- JSON API ----------

app.use('/api', requireAuth, requireCsrf, apiLimiter);

app.get('/api/me', (req, res) => {
  res.json({ user: Q.getUser(req.session.userId), csrf: req.session.csrf });
});

app.get('/api/users', (req, res) => {
  const users = Q.listOtherUsers(req.session.userId).map(u => ({ ...u, online: isOnline(u.id) }));
  res.json(users);
});

app.get('/api/groups', (req, res) => res.json(Q.myGroups(req.session.userId)));

app.get('/api/groups/all', (req, res) => res.json(Q.allGroups(req.session.userId)));

app.post('/api/groups', (req, res) => {
  const name = clean(req.body.name);
  const description = clean(req.body.description).slice(0, 140);
  if (!validGroupName(name)) return res.status(400).json({ error: 'Group name must be 2-40 characters.' });
  try {
    const info = db.prepare(`INSERT INTO groups (name, description, created_by) VALUES (?, ?, ?)`).run(name, description, req.session.userId);
    const groupId = Number(info.lastInsertRowid);
    db.prepare(`INSERT INTO group_members (group_id, user_id) VALUES (?, ?)`).run(groupId, req.session.userId);
    res.json({ ok: true, group: { id: groupId, name, description } });
  } catch {
    res.status(400).json({ error: 'A group with that name already exists.' });
  }
});

app.post('/api/groups/:id/join', (req, res) => {
  const groupId = Number(req.params.id);
  const group = db.prepare(`SELECT id, name, description FROM groups WHERE id = ?`).get(groupId);
  if (!group) return res.status(404).json({ error: 'Group not found.' });
  db.prepare(`INSERT OR IGNORE INTO group_members (group_id, user_id) VALUES (?, ?)`).run(groupId, req.session.userId);
  res.json({ ok: true, group });
});

app.get('/api/groups/:id/members', (req, res) => {
  const groupId = Number(req.params.id);
  if (!Q.isGroupMember(groupId, req.session.userId)) return res.status(403).json({ error: 'You are not a member of this group.' });
  res.json(Q.groupMembers(groupId));
});

app.get('/api/history', (req, res) => {
  const me = req.session.userId;
  const type = String(req.query.type || '');
  const id = Number(req.query.id);
  if (!id || (type !== 'private' && type !== 'group')) return res.status(400).json({ error: 'Invalid request.' });

  let rows;
  if (type === 'private') {
    rows = db.prepare(
      `SELECT m.*, u.username AS sender, u.display_name AS sender_name, u.avatar AS sender_avatar
       FROM messages m JOIN users u ON u.id = m.sender_id
       WHERE (m.sender_id = ? AND m.recipient_id = ?) OR (m.sender_id = ? AND m.recipient_id = ?)
       ORDER BY m.id DESC LIMIT 200`
    ).all(me, id, id, me);
  } else {
    if (!Q.isGroupMember(id, me)) return res.status(403).json({ error: 'You are not a member of this group.' });
    rows = db.prepare(
      `SELECT m.*, u.username AS sender, u.display_name AS sender_name, u.avatar AS sender_avatar
       FROM messages m JOIN users u ON u.id = m.sender_id
       WHERE m.group_id = ? ORDER BY m.id DESC LIMIT 200`
    ).all(id);
  }
  rows.reverse();
  for (const row of rows) Q.withExtras(row, me);
  res.json(rows);
});

app.get('/api/search', (req, res) => {
  const q = clean(req.query.q).slice(0, 80);
  if (!q) return res.json([]);
  const like = `%${q}%`;
  const me = req.session.userId;
  const rows = db.prepare(
    `SELECT m.id, m.body, m.kind, m.file_name, m.created_at, m.recipient_id, m.group_id,
            u.username AS sender, u.display_name AS sender_name
     FROM messages m JOIN users u ON u.id = m.sender_id
     WHERE m.deleted = 0
       AND (m.sender_id = ? OR m.recipient_id = ? OR m.group_id IN (SELECT group_id FROM group_members WHERE user_id = ?))
       AND (m.body LIKE ? OR m.file_name LIKE ?)
     ORDER BY m.id DESC LIMIT 50`
  ).all(me, me, me, like, like);
  res.json(rows);
});

app.post('/api/profile', (req, res) => {
  const displayName = clean(req.body.displayName);
  const about = clean(req.body.about).slice(0, 160);
  if (!validDisplayName(displayName)) return res.status(400).json({ error: 'Display name must be 1-40 characters.' });
  db.prepare(`UPDATE users SET display_name = ?, about = ? WHERE id = ?`).run(displayName, about, req.session.userId);
  const user = Q.getUser(req.session.userId);
  io.emit('user-updated', { id: user.id, display_name: user.display_name, about: user.about, avatar: user.avatar });
  res.json({ ok: true, user });
});

// ---------- File uploads ----------

const ALLOWED_MIME = new Set([
  'image/jpeg', 'image/png', 'image/gif', 'image/webp',
  'application/pdf', 'text/plain',
  'application/zip', 'application/x-zip-compressed',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
]);

const storage = multer.diskStorage({
  destination: UPLOADS_DIR,
  filename: (req, file, cb) => {
    const safeExt = path.extname(file.originalname).toLowerCase().replace(/[^a-z0-9.]/g, '');
    cb(null, crypto.randomBytes(20).toString('hex') + safeExt);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: MAX_FILE_MB * 1024 * 1024 },
  fileFilter: (req, file, cb) => cb(null, ALLOWED_MIME.has(file.mimetype)),
});

app.post('/api/upload', (req, res) => {
  upload.single('file')(req, res, (err) => {
    if (err) {
      const message = err.code === 'LIMIT_FILE_SIZE' ? `File is too large. Max ${MAX_FILE_MB}MB.` : 'Upload failed.';
      return res.status(400).json({ error: message });
    }
    if (!req.file) return res.status(400).json({ error: 'Unsupported file type or no file selected.' });
    res.json({
      ok: true,
      file: {
        originalName: req.file.originalname,
        storedName: req.file.filename,
        mime: req.file.mimetype,
        size: req.file.size,
        url: '/uploads/' + encodeURIComponent(req.file.filename),
      },
    });
  });
});

app.post('/api/avatar', (req, res) => {
  upload.single('file')(req, res, (err) => {
    if (err || !req.file || !req.file.mimetype.startsWith('image/')) {
      return res.status(400).json({ error: 'Please choose a valid image file (max ' + MAX_FILE_MB + 'MB).' });
    }
    const url = '/uploads/' + encodeURIComponent(req.file.filename);
    db.prepare(`UPDATE users SET avatar = ? WHERE id = ?`).run(url, req.session.userId);
    io.emit('user-updated', { id: req.session.userId, avatar: url });
    res.json({ ok: true, avatar: url });
  });
});

app.get('/uploads/:name', requireAuth, (req, res) => {
  const filename = path.basename(req.params.name);
  const filePath = path.join(UPLOADS_DIR, filename);
  if (!filePath.startsWith(UPLOADS_DIR) || !fs.existsSync(filePath)) return res.sendStatus(404);
  res.sendFile(filePath);
});

app.get('/health', (req, res) => res.json({ ok: true, uptime: process.uptime() }));

// ---------- Error handling (never crash, never leak stack traces) ----------

app.use((req, res) => res.status(404).json({ error: 'Not found.' }));
app.use((err, req, res, next) => {
  console.error('Request error:', err.message);
  if (res.headersSent) return next(err);
  res.status(500).json({ error: 'Something went wrong on the server.' });
});

// ---------- Socket.IO real-time layer ----------

io.use((socket, next) => sessionMiddleware(socket.request, {}, next));
io.use((socket, next) => {
  const req = socket.request;
  if (!req.session?.userId) return next(new Error('Please log in first.'));
  if (req.session.csrf !== socket.handshake.auth?.csrf) return next(new Error('Security token invalid.'));
  socket.userId = req.session.userId;
  next();
});

function broadcastMessage(message) {
  if (message.group_id) {
    for (const memberId of Q.memberIds(message.group_id)) emitToUser(memberId, 'new-message', message);
  } else {
    emitToUser(message.sender_id, 'new-message', message);
    emitToUser(message.recipient_id, 'new-message', message);
  }
}

io.on('connection', (socket) => {
  const userId = socket.userId;

  if (!online.has(userId)) online.set(userId, new Set());
  online.get(userId).add(socket.id);
  db.prepare(`UPDATE users SET last_seen = CURRENT_TIMESTAMP WHERE id = ?`).run(userId);
  broadcastPresence();

  socket.on('typing', (data) => {
    try {
      const type = data?.type === 'group' ? 'group' : 'private';
      const targetId = Number(data?.target);
      if (!targetId) return;
      const from = Q.getUser(userId);
      if (type === 'private') {
        emitToUser(targetId, 'typing', { type, from, typing: !!data.typing });
      } else {
        for (const memberId of Q.memberIds(targetId)) {
          if (memberId !== userId) emitToUser(memberId, 'typing', { type, from, groupId: targetId, typing: !!data.typing });
        }
      }
    } catch (e) { console.error('typing error:', e.message); }
  });

  socket.on('private-message', (data, ack) => {
    try {
      const targetId = Number(data?.target);
      const body = clean(data?.body).slice(0, 4000);
      if (!targetId || targetId === userId || !body) return ack?.({ ok: false, error: 'Message cannot be empty.' });
      const message = Q.saveMessage({ senderId: userId, recipientId: targetId, body, replyTo: Number(data?.replyTo) || null });
      Q.withExtras(message, userId);
      broadcastMessage(message);
      ack?.({ ok: true, id: message.id });
    } catch (e) {
      console.error('private-message error:', e.message);
      ack?.({ ok: false, error: 'Message could not be sent. Please try again.' });
    }
  });

  socket.on('group-message', (data, ack) => {
    try {
      const groupId = Number(data?.groupId);
      const body = clean(data?.body).slice(0, 4000);
      if (!Q.isGroupMember(groupId, userId)) return ack?.({ ok: false, error: 'You are not a member of this group.' });
      if (!body) return ack?.({ ok: false, error: 'Message cannot be empty.' });
      const message = Q.saveMessage({ senderId: userId, groupId, body, replyTo: Number(data?.replyTo) || null });
      Q.withExtras(message, userId);
      broadcastMessage(message);
      ack?.({ ok: true, id: message.id });
    } catch (e) {
      console.error('group-message error:', e.message);
      ack?.({ ok: false, error: 'Message could not be sent. Please try again.' });
    }
  });

  socket.on('send-file', (data, ack) => {
    try {
      const file = data?.file;
      if (!file?.storedName) return ack?.({ ok: false, error: 'File information missing.' });
      const isPrivate = data.type === 'private';
      const groupId = isPrivate ? null : Number(data.groupId);
      if (!isPrivate && !Q.isGroupMember(groupId, userId)) return ack?.({ ok: false, error: 'You are not a member of this group.' });
      const message = Q.saveMessage({
        senderId: userId,
        recipientId: isPrivate ? Number(data.target) : null,
        groupId,
        kind: (file.mime || '').startsWith('image/') ? 'image' : 'file',
        file,
      });
      Q.withExtras(message, userId);
      broadcastMessage(message);
      ack?.({ ok: true, id: message.id });
    } catch (e) {
      console.error('send-file error:', e.message);
      ack?.({ ok: false, error: 'File could not be sent. Please try again.' });
    }
  });

  socket.on('read', (data) => {
    try {
      const messageId = Number(data?.messageId);
      if (!messageId) return;
      db.prepare(`INSERT OR IGNORE INTO reads (message_id, user_id) VALUES (?, ?)`).run(messageId, userId);
      const message = db.prepare(`SELECT sender_id FROM messages WHERE id = ?`).get(messageId);
      if (message && message.sender_id !== userId) emitToUser(message.sender_id, 'read', { messageId, userId });
    } catch (e) { console.error('read error:', e.message); }
  });

  socket.on('reaction', (data) => {
    try {
      const messageId = Number(data?.messageId);
      const reaction = String(data?.reaction || '').slice(0, 8);
      if (!messageId || !reaction) return;
      const message = db.prepare(`SELECT * FROM messages WHERE id = ?`).get(messageId);
      if (!message) return;
      const allowed = message.group_id ? Q.isGroupMember(message.group_id, userId) : (message.sender_id === userId || message.recipient_id === userId);
      if (!allowed) return;

      const existing = db.prepare(`SELECT 1 FROM reactions WHERE message_id = ? AND user_id = ? AND reaction = ?`).get(messageId, userId, reaction);
      if (existing) db.prepare(`DELETE FROM reactions WHERE message_id = ? AND user_id = ? AND reaction = ?`).run(messageId, userId, reaction);
      else db.prepare(`INSERT INTO reactions (message_id, user_id, reaction) VALUES (?, ?, ?)`).run(messageId, userId, reaction);

      const full = Q.getMessageFull(messageId);
      Q.withExtras(full, userId);
      broadcastMessage(full);
    } catch (e) { console.error('reaction error:', e.message); }
  });

  socket.on('edit-message', (data) => {
    try {
      const messageId = Number(data?.messageId);
      const body = clean(data?.body).slice(0, 4000);
      const message = db.prepare(`SELECT * FROM messages WHERE id = ? AND sender_id = ?`).get(messageId, userId);
      if (!message || !body || message.deleted) return;
      db.prepare(`UPDATE messages SET body = ?, edited = 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(body, messageId);
      const full = Q.getMessageFull(messageId);
      Q.withExtras(full, userId);
      broadcastMessage(full);
    } catch (e) { console.error('edit-message error:', e.message); }
  });

  socket.on('delete-message', (data) => {
    try {
      const messageId = Number(data?.messageId);
      const message = db.prepare(`SELECT * FROM messages WHERE id = ? AND sender_id = ?`).get(messageId, userId);
      if (!message) return;
      db.prepare(`UPDATE messages SET deleted = 1, body = NULL WHERE id = ?`).run(messageId);
      const full = Q.getMessageFull(messageId);
      Q.withExtras(full, userId);
      broadcastMessage(full);
    } catch (e) { console.error('delete-message error:', e.message); }
  });

  socket.on('disconnect', () => {
    const sockets = online.get(userId);
    sockets?.delete(socket.id);
    if (sockets && sockets.size === 0) {
      online.delete(userId);
      db.prepare(`UPDATE users SET last_seen = CURRENT_TIMESTAMP WHERE id = ?`).run(userId);
    }
    broadcastPresence();
  });
});

server.listen(PORT, () => {
  console.log(`Project Chat running at http://localhost:${PORT}`);
});
