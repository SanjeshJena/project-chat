// queries.js - small collection of reusable prepared-statement helpers.
// Keeping these in one place avoids duplicating SQL across routes and sockets.

const db = require('./db');

function getUser(id) {
  return db.prepare(
    `SELECT id, username, display_name, about, avatar, last_seen, created_at
     FROM users WHERE id = ?`
  ).get(id);
}

function getUserByUsername(username) {
  return db.prepare(`SELECT * FROM users WHERE username = ? COLLATE NOCASE`).get(username);
}

function listOtherUsers(selfId) {
  return db.prepare(
    `SELECT id, username, display_name, about, avatar, last_seen
     FROM users WHERE id <> ? ORDER BY display_name COLLATE NOCASE`
  ).all(selfId);
}

function myGroups(userId) {
  return db.prepare(
    `SELECT g.id, g.name, g.description
     FROM groups g
     JOIN group_members gm ON gm.group_id = g.id
     WHERE gm.user_id = ?
     ORDER BY g.name COLLATE NOCASE`
  ).all(userId);
}

function allGroups(userId) {
  return db.prepare(
    `SELECT g.id, g.name, g.description,
            EXISTS(SELECT 1 FROM group_members m WHERE m.group_id = g.id AND m.user_id = ?) AS joined
     FROM groups g
     ORDER BY g.name COLLATE NOCASE`
  ).all(userId);
}

function groupMembers(groupId) {
  return db.prepare(
    `SELECT u.id, u.username, u.display_name, u.avatar
     FROM group_members gm
     JOIN users u ON u.id = gm.user_id
     WHERE gm.group_id = ?
     ORDER BY u.display_name COLLATE NOCASE`
  ).all(groupId);
}

function isGroupMember(groupId, userId) {
  return !!db.prepare(
    `SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?`
  ).get(groupId, userId);
}

function memberIds(groupId) {
  return db.prepare(`SELECT user_id FROM group_members WHERE group_id = ?`).all(groupId).map(r => r.user_id);
}

function withExtras(message, viewerId) {
  if (!message) return message;
  message.reactions = db.prepare(
    `SELECT reaction, COUNT(*) AS count FROM reactions WHERE message_id = ? GROUP BY reaction`
  ).all(message.id);
  message.read = !!db.prepare(
    `SELECT 1 FROM reads WHERE message_id = ? AND user_id <> ? LIMIT 1`
  ).get(message.id, message.sender_id);
  return message;
}

function getMessageFull(id) {
  return db.prepare(
    `SELECT m.*, u.username AS sender, u.display_name AS sender_name, u.avatar AS sender_avatar
     FROM messages m JOIN users u ON u.id = m.sender_id
     WHERE m.id = ?`
  ).get(id);
}

function saveMessage({ senderId, recipientId = null, groupId = null, body = '', kind = 'text', file = null, replyTo = null }) {
  const info = db.prepare(
    `INSERT INTO messages (sender_id, recipient_id, group_id, body, kind, file_name, file_path, file_mime, file_size, reply_to)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    senderId, recipientId, groupId, body, kind,
    file?.originalName || null, file?.storedName || null, file?.mime || null, file?.size || null,
    replyTo || null
  );
  return getMessageFull(info.lastInsertRowid);
}

module.exports = {
  getUser, getUserByUsername, listOtherUsers,
  myGroups, allGroups, groupMembers, isGroupMember, memberIds,
  withExtras, getMessageFull, saveMessage,
};
