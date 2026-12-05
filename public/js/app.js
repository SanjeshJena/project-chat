(() => {
  'use strict';

  // ---------- Small helpers ----------

  const $ = (id) => document.getElementById(id);
  const esc = (s) => {
    const div = document.createElement('div');
    div.textContent = s ?? '';
    return div.innerHTML;
  };
  const toast = (msg) => {
    const t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(t._timer);
    t._timer = setTimeout(() => t.classList.remove('show'), 3000);
  };
  const formatTime = (v) => {
    if (!v) return '';
    const d = new Date(String(v).replace(' ', 'T') + 'Z');
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  };

  async function api(url, opts = {}) {
    const headers = Object.assign({}, opts.headers || {});
    if (opts.body && !(opts.body instanceof FormData)) headers['content-type'] = 'application/json';
    if (opts.method && opts.method !== 'GET') headers['x-csrf-token'] = window.APP_CSRF;
    try {
      const res = await fetch(url, Object.assign({}, opts, { headers }));
      let data = {};
      try { data = await res.json(); } catch { /* no body */ }
      if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
      return data;
    } catch (err) {
      toast(err.message || 'Something went wrong. Please try again.');
      throw err;
    }
  }

  // ---------- App state ----------

  const S = {
    type: null,      // 'private' | 'group'
    id: null,
    name: '',
    users: [],
    groups: window.APP_GROUPS || [],
    messages: [],
    replyTo: null,
    readSent: new Set(),
    unread: new Map(), // key `${type}:${id}` -> count
    loadToken: 0,
    activeTab: 'people',
  };

  const key = (type, id) => `${type}:${id}`;

  // ---------- Elements ----------

  const E = {
    app: document.querySelector('.app'),
    userList: $('userList'),
    groupList: $('groupList'),
    search: $('searchInput'),
    messages: $('messages'),
    typing: $('typingIndicator'),
    title: $('chatTitle'),
    subtitle: $('chatSubtitle'),
    avatar: $('chatAvatar'),
    composer: $('composer'),
    input: $('messageInput'),
    sendBtn: document.querySelector('.send-btn'),
    fileInput: $('fileInput'),
    attachBtn: $('attachBtn'),
    emojiBtn: $('emojiBtn'),
    emojiPanel: $('emojiPanel'),
    replyBar: $('replyBar'),
    replyPreview: $('replyPreview'),
    cancelReplyBtn: $('cancelReplyBtn'),
    membersBtn: $('membersBtn'),
  };

  // ---------- Socket connection ----------

  const socket = io({ auth: { csrf: window.APP_CSRF }, reconnection: true, reconnectionAttempts: 20 });

  socket.on('connect_error', (err) => toast('Connection problem: ' + (err.message || 'please refresh the page.')));
  socket.on('disconnect', () => toast('Connection lost. Reconnecting…'));
  socket.on('connect', () => { if (S.id) setHeaderStatus(); });

  // ---------- Emoji panel ----------

  const EMOJIS = '😀 😂 😍 🙂 😉 😎 🤔 😢 😮 😡 👍 👎 ❤️ 🔥 🎉 👏 🙏 💯 🤝 ✨ 🚀 ☕ 🎵 💬 ✅'.split(' ');
  EMOJIS.forEach((emoji) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = emoji;
    b.addEventListener('click', () => {
      E.input.value += emoji;
      E.input.focus();
      E.emojiPanel.classList.add('hidden');
    });
    E.emojiPanel.appendChild(b);
  });

  const QUICK_REACTIONS = ['❤️', '👍', '😂', '😮', '😢', '🔥'];

  // ---------- Rendering: lists ----------

  function currentUserInfo(id) {
    return S.users.find((u) => Number(u.id) === Number(id));
  }

  function renderPeopleList() {
    const q = (E.search.value || '').trim().toLowerCase();
    E.userList.innerHTML = '';
    const filtered = S.users.filter((u) => u.display_name.toLowerCase().includes(q) || u.username.toLowerCase().includes(q));
    if (!filtered.length) {
      E.userList.innerHTML = '<p class="muted" style="padding:10px">No people found.</p>';
      return;
    }
    for (const u of filtered) {
      const unread = S.unread.get(key('private', u.id)) || 0;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'list-item' + (S.type === 'private' && S.id === u.id ? ' active' : '');
      btn.innerHTML = `
        <img class="avatar" src="${esc(u.avatar)}" alt="">
        <span class="presence-dot ${u.online ? 'online' : ''}"></span>
        <span class="list-item-body">
          <span class="list-item-name">${esc(u.display_name)}</span>
          <span class="list-item-sub">${u.online ? 'Online' : 'Offline'}</span>
        </span>
        ${unread ? `<span class="unread-badge">${unread}</span>` : ''}
      `;
      btn.addEventListener('click', () => openChat('private', u.id, u.display_name, u.avatar));
      E.userList.appendChild(btn);
    }
  }

  function renderGroupList() {
    const q = (E.search.value || '').trim().toLowerCase();
    E.groupList.innerHTML = '';
    const filtered = S.groups.filter((g) => g.name.toLowerCase().includes(q));
    if (!filtered.length) {
      E.groupList.innerHTML = '<p class="muted" style="padding:10px">No groups yet. Create or browse one.</p>';
      return;
    }
    for (const g of filtered) {
      const unread = S.unread.get(key('group', g.id)) || 0;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'list-item' + (S.type === 'group' && S.id === g.id ? ' active' : '');
      btn.innerHTML = `
        <span class="avatar" style="display:grid;place-items:center;background:var(--accent);color:#fff;font-weight:700;">${esc(g.name.slice(0, 1).toUpperCase())}</span>
        <span class="list-item-body">
          <span class="list-item-name">${esc(g.name)}</span>
          <span class="list-item-sub">${esc(g.description || 'Group chat')}</span>
        </span>
        ${unread ? `<span class="unread-badge">${unread}</span>` : ''}
      `;
      btn.addEventListener('click', () => openChat('group', g.id, g.name, null));
      E.groupList.appendChild(btn);
    }
  }

  function renderLists() { renderPeopleList(); renderGroupList(); }

  // ---------- Tabs ----------

  document.querySelectorAll('.tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      S.activeTab = tab.dataset.tab;
      $('peoplePane').classList.toggle('hidden', S.activeTab !== 'people');
      $('groupsPane').classList.toggle('hidden', S.activeTab !== 'groups');
    });
  });

  // ---------- Opening a conversation ----------

  function setHeaderStatus() {
    if (S.type === 'group') {
      E.subtitle.textContent = 'Group chat';
    } else {
      const u = currentUserInfo(S.id);
      E.subtitle.textContent = u?.online ? 'Online' : 'Offline';
    }
  }

  function openChat(type, id, name, avatar) {
    S.type = type;
    S.id = Number(id);
    S.name = name;
    S.replyTo = null;
    S.readSent = new Set();
    S.unread.set(key(type, id), 0);

    E.title.textContent = name;
    E.avatar.src = avatar || '/avatars/default.svg';
    E.input.disabled = false;
    E.sendBtn.disabled = false;
    E.attachBtn.disabled = false;
    E.input.placeholder = 'Type a message…';
    E.membersBtn.classList.toggle('hidden', type !== 'group');
    hideReplyBar();
    setHeaderStatus();
    renderLists();
    loadHistory();

    if (window.innerWidth <= 780) E.app.classList.add('show-chat');
  }

  $('backBtn').addEventListener('click', () => E.app.classList.remove('show-chat'));

  // ---------- Loading & rendering messages ----------

  async function loadHistory() {
    if (!S.id) return;
    const token = ++S.loadToken;
    try {
      const data = await api(`/api/history?type=${encodeURIComponent(S.type)}&id=${S.id}`);
      if (token !== S.loadToken) return; // a newer chat was opened meanwhile
      S.messages = Array.isArray(data) ? data : [];
      drawAllMessages();
    } catch {
      if (token === S.loadToken) {
        E.messages.innerHTML = '<div class="empty-state"><h2>Could not load messages</h2><p>Please try again.</p></div>';
      }
    }
  }

  function drawAllMessages() {
    E.messages.replaceChildren();
    if (!S.messages.length) {
      E.messages.innerHTML = '<div class="empty-state"><h2>No messages yet</h2><p>Say hello 👋</p></div>';
      return;
    }
    for (const m of S.messages) E.messages.appendChild(buildMessageNode(m));
    scrollToBottom();
    markVisibleAsRead();
  }

  function scrollToBottom() {
    E.messages.scrollTop = E.messages.scrollHeight;
  }

  function isNearBottom() {
    return E.messages.scrollHeight - E.messages.scrollTop - E.messages.clientHeight < 140;
  }

  function findReplySource(replyToId) {
    return S.messages.find((m) => Number(m.id) === Number(replyToId));
  }

  function buildMessageNode(m) {
    const mine = Number(m.sender_id) === Number(window.APP_USER.id);
    const row = document.createElement('div');
    row.className = 'message-row' + (mine ? ' mine' : '');
    row.dataset.messageId = String(m.id);

    let bodyHtml;
    if (m.deleted) {
      bodyHtml = '<div class="bubble-text muted"><em>This message was deleted</em></div>';
    } else if (m.kind === 'image') {
      bodyHtml = `<a href="/uploads/${encodeURIComponent(m.file_path)}" target="_blank" rel="noopener"><img class="chat-image" src="/uploads/${encodeURIComponent(m.file_path)}" alt="${esc(m.file_name || 'image')}"></a>`;
    } else if (m.kind === 'file') {
      bodyHtml = `<a class="file-card" href="/uploads/${encodeURIComponent(m.file_path)}" target="_blank" rel="noopener" download>📎 ${esc(m.file_name || 'File')}</a>`;
    } else {
      bodyHtml = `<div class="bubble-text">${esc(m.body)}</div>`;
    }

    let replyHtml = '';
    if (m.reply_to) {
      const source = findReplySource(m.reply_to);
      const label = source ? (source.deleted ? 'Deleted message' : (source.body || source.file_name || 'Attachment')) : 'Original message';
      replyHtml = `<div class="reply-quote">${esc(label).slice(0, 90)}</div>`;
    }

    const reactionsHtml = (m.reactions || []).length
      ? `<div class="reactions-row">${m.reactions.map((r) => `<span class="reaction-chip">${esc(r.reaction)} ${r.count}</span>`).join('')}</div>`
      : '';

    const ticks = !m.deleted && mine ? `<span class="ticks">${m.read ? '✓✓' : '✓'}</span>` : '';
    const editedLabel = m.edited && !m.deleted ? ' · edited' : '';

    const toolbarButtons = [
      ...QUICK_REACTIONS.map((r) => `<button type="button" data-action="react" data-reaction="${r}">${r}</button>`),
      '<button type="button" data-action="reply" title="Reply">↩️</button>',
      '<button type="button" data-action="copy" title="Copy text">📋</button>',
    ];
    if (mine && !m.deleted) {
      toolbarButtons.push('<button type="button" data-action="edit" title="Edit">✏️</button>');
      toolbarButtons.push('<button type="button" data-action="delete" title="Delete">🗑️</button>');
    }

    row.innerHTML = `
      <div class="bubble-wrap">
        <div class="msg-toolbar">${toolbarButtons.join('')}</div>
        ${!mine ? `<div class="sender-name">${esc(m.sender_name || m.sender || 'Unknown')}</div>` : ''}
        <div class="bubble">
          ${replyHtml}
          ${bodyHtml}
          ${reactionsHtml}
          <div class="bubble-meta">${formatTime(m.created_at)}${editedLabel} ${ticks}</div>
        </div>
      </div>
    `;
    return row;
  }

  function replaceMessageNode(m) {
    const existing = E.messages.querySelector(`[data-message-id="${m.id}"]`);
    const fresh = buildMessageNode(m);
    if (existing) existing.replaceWith(fresh);
    else E.messages.appendChild(fresh);
  }

  // Delegated toolbar actions — one listener handles every message, current and future.
  E.messages.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const row = btn.closest('.message-row');
    const id = Number(row?.dataset.messageId);
    if (!id) return;
    const message = S.messages.find((x) => Number(x.id) === id);
    const action = btn.dataset.action;

    if (action === 'react') {
      socket.emit('reaction', { messageId: id, reaction: btn.dataset.reaction });
    } else if (action === 'reply') {
      if (!message || message.deleted) return;
      S.replyTo = message;
      E.replyPreview.textContent = message.body || message.file_name || 'Attachment';
      E.replyBar.classList.remove('hidden');
      E.input.focus();
    } else if (action === 'copy') {
      if (!message) return;
      const text = message.body || message.file_name || '';
      navigator.clipboard?.writeText(text).then(
        () => toast('Copied to clipboard'),
        () => toast('Could not copy text')
      );
    } else if (action === 'edit') {
      if (!message) return;
      const updated = window.prompt('Edit message', message.body || '');
      if (updated != null && updated.trim()) socket.emit('edit-message', { messageId: id, body: updated.trim() });
    } else if (action === 'delete') {
      if (window.confirm('Delete this message?')) socket.emit('delete-message', { messageId: id });
    }
  });

  function hideReplyBar() {
    S.replyTo = null;
    E.replyBar.classList.add('hidden');
  }
  E.cancelReplyBtn.addEventListener('click', hideReplyBar);

  function markVisibleAsRead() {
    if (!S.id) return;
    for (const m of S.messages) {
      if (Number(m.sender_id) !== Number(window.APP_USER.id) && !S.readSent.has(m.id)) {
        S.readSent.add(m.id);
        socket.emit('read', { messageId: m.id });
      }
    }
  }

  // ---------- Incoming realtime messages ----------

  function isMessageForCurrentChat(m) {
    if (S.type === 'private') {
      return (Number(m.sender_id) === S.id && Number(m.recipient_id) === Number(window.APP_USER.id)) ||
             (Number(m.sender_id) === Number(window.APP_USER.id) && Number(m.recipient_id) === S.id);
    }
    if (S.type === 'group') return Number(m.group_id) === S.id;
    return false;
  }

  function chatKeyForMessage(m) {
    return m.group_id ? key('group', m.group_id) : key('private', m.sender_id);
  }

  function notifyIncoming(m) {
    const label = m.group_id ? `New message in a group` : `New message from ${m.sender_name || m.sender || 'someone'}`;
    toast(label);
    if (document.hidden && 'Notification' in window && Notification.permission === 'granted') {
      try { new Notification(label, { body: m.body || m.file_name || 'Open Project Chat to view it.' }); } catch { /* ignore */ }
    }
  }

  socket.on('new-message', (m) => {
    const own = Number(m.sender_id) === Number(window.APP_USER.id);

    if (isMessageForCurrentChat(m)) {
      const wasAtBottom = isNearBottom();
      const idx = S.messages.findIndex((x) => Number(x.id) === Number(m.id));
      if (idx >= 0) { S.messages[idx] = m; replaceMessageNode(m); }
      else { S.messages.push(m); E.messages.appendChild(buildMessageNode(m)); }
      if (wasAtBottom || own) scrollToBottom();
      if (!own) markVisibleAsRead();
    } else if (!own) {
      const k = chatKeyForMessage(m);
      S.unread.set(k, (S.unread.get(k) || 0) + 1);
      renderLists();
      notifyIncoming(m);
    }
  });

  socket.on('read', (d) => {
    const row = E.messages.querySelector(`[data-message-id="${d.messageId}"] .ticks`);
    if (row) row.textContent = '✓✓';
    const m = S.messages.find((x) => Number(x.id) === Number(d.messageId));
    if (m) m.read = true;
  });

  socket.on('presence', (onlineIds) => {
    const set = new Set(onlineIds.map(Number));
    S.users.forEach((u) => { u.online = set.has(Number(u.id)); });
    renderLists();
    if (S.type === 'private') setHeaderStatus();
  });

  socket.on('user-updated', (u) => {
    const existing = S.users.find((x) => Number(x.id) === Number(u.id));
    if (existing) Object.assign(existing, u);
    renderLists();
  });

  let typingTimeoutId;
  socket.on('typing', (d) => {
    const relevant = (S.type === 'private' && Number(d.from?.id) === S.id) || (S.type === 'group' && Number(d.groupId) === S.id);
    if (!relevant) return;
    clearTimeout(typingTimeoutId);
    if (d.typing) {
      E.typing.textContent = `${d.from?.display_name || 'Someone'} is typing…`;
      typingTimeoutId = setTimeout(() => { E.typing.textContent = ''; }, 4000);
    } else {
      E.typing.textContent = '';
    }
  });

  // ---------- Composer ----------

  E.composer.addEventListener('submit', (e) => {
    e.preventDefault();
    const body = E.input.value.trim();
    if (!body || !S.id || !socket.connected) return;
    const payload = { body, replyTo: S.replyTo?.id || null };
    const ackHandler = (r) => { if (!r?.ok) toast(r?.error || 'Message could not be sent. Please try again.'); };
    if (S.type === 'private') socket.emit('private-message', { target: S.id, ...payload }, ackHandler);
    else socket.emit('group-message', { groupId: S.id, ...payload }, ackHandler);
    E.input.value = '';
    hideReplyBar();
    socket.emit('typing', { type: S.type, target: S.id, typing: false });
  });

  let typingStopTimer;
  E.input.addEventListener('input', () => {
    if (!S.id || !socket.connected) return;
    socket.emit('typing', { type: S.type, target: S.id, typing: true });
    clearTimeout(typingStopTimer);
    typingStopTimer = setTimeout(() => socket.emit('typing', { type: S.type, target: S.id, typing: false }), 800);
  });

  E.emojiBtn.addEventListener('click', () => E.emojiPanel.classList.toggle('hidden'));
  document.addEventListener('click', (e) => {
    if (!E.emojiPanel.classList.contains('hidden') && !E.emojiPanel.contains(e.target) && e.target !== E.emojiBtn) {
      E.emojiPanel.classList.add('hidden');
    }
  });

  // ---------- File upload ----------

  E.attachBtn.addEventListener('click', () => { if (S.id) E.fileInput.click(); else toast('Choose a conversation first'); });
  E.fileInput.addEventListener('change', async () => {
    const file = E.fileInput.files[0];
    if (!file || !S.id) return;
    try {
      const form = new FormData();
      form.append('file', file);
      const data = await api('/api/upload', { method: 'POST', body: form });
      socket.emit('send-file', {
        type: S.type,
        target: S.type === 'private' ? S.id : null,
        groupId: S.type === 'group' ? S.id : null,
        file: data.file,
      }, (r) => { if (!r?.ok) toast(r?.error || 'File could not be sent.'); });
    } catch { /* toast already shown by api() */ }
    finally { E.fileInput.value = ''; }
  });

  // ---------- Search (local filter + debounced message search) ----------

  let searchDebounce;
  E.search.addEventListener('input', () => {
    renderLists();
    clearTimeout(searchDebounce);
    const q = E.search.value.trim();
    if (q.length < 2) return;
    searchDebounce = setTimeout(() => runMessageSearch(q), 400);
  });

  // Message search results are shown in a lightweight dialog.
  async function runMessageSearch(q) {
    try {
      const results = await api('/api/search?q=' + encodeURIComponent(q));
      const dialog = $('groupBrowseDialog');
      const list = $('browseList');
      dialog.querySelector('h3').textContent = `Messages matching "${q}"`;
      list.innerHTML = results.length
        ? results.map((r) => `<div class="row"><span>${esc(r.sender_name || r.sender)}: ${esc((r.body || r.file_name || '').slice(0, 60))}</span></div>`).join('')
        : '<p class="muted">No messages found.</p>';
      dialog.classList.remove('hidden');
    } catch { /* handled by api() */ }
  }

  // ---------- Dialog open/close helpers ----------

  function openDialog(id) { $(id).classList.remove('hidden'); }
  function closeDialog(id) { $(id).classList.add('hidden'); }
  document.querySelectorAll('.dialog-close').forEach((btn) => btn.addEventListener('click', () => btn.closest('.dialog-overlay').classList.add('hidden')));
  document.querySelectorAll('.dialog-overlay').forEach((overlay) => overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.classList.add('hidden'); }));

  // ---------- Theme ----------

  const themeBtn = $('themeToggle');
  function applyTheme(theme) {
    if (theme === 'dark') { document.documentElement.dataset.theme = 'dark'; themeBtn.textContent = '☀️'; }
    else { delete document.documentElement.dataset.theme; themeBtn.textContent = '🌙'; }
  }
  applyTheme(localStorage.getItem('theme') || 'light');
  themeBtn.addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    localStorage.setItem('theme', next);
    applyTheme(next);
  });

  // ---------- Notifications ----------

  $('notifyBtn').addEventListener('click', async () => {
    if (!('Notification' in window)) return toast('Notifications are not supported in this browser.');
    if (Notification.permission === 'granted') return toast('Notifications are already enabled.');
    if (Notification.permission === 'denied') return toast('Notifications are blocked in your browser settings.');
    try {
      const permission = await Notification.requestPermission();
      toast(permission === 'granted' ? 'Notifications enabled' : 'Permission not granted');
    } catch { toast('Notifications are not available.'); }
  });

  // ---------- Profile ----------

  $('profileBtn').addEventListener('click', () => openDialog('profileDialog'));
  $('profileForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const data = await api('/api/profile', {
        method: 'POST',
        body: JSON.stringify({ displayName: $('profileDisplayName').value, about: $('profileAbout').value }),
      });
      window.APP_USER = data.user;
      $('meName').textContent = data.user.display_name;
      closeDialog('profileDialog');
      toast('Profile updated');
    } catch { /* toast already shown */ }
  });

  $('avatarInput').addEventListener('change', async () => {
    const file = $('avatarInput').files[0];
    if (!file) return;
    try {
      const form = new FormData();
      form.append('file', file);
      const data = await api('/api/avatar', { method: 'POST', body: form });
      $('profileAvatarPreview').src = data.avatar;
      $('meAvatar').src = data.avatar;
      window.APP_USER.avatar = data.avatar;
      toast('Profile picture updated');
    } catch { /* toast already shown */ }
  });

  // ---------- Groups ----------

  $('newGroupBtn').addEventListener('click', () => openDialog('newGroupDialog'));
  $('newGroupForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = $('groupName').value.trim();
    const description = $('groupDesc').value.trim();
    if (!name) return;
    try {
      const data = await api('/api/groups', { method: 'POST', body: JSON.stringify({ name, description }) });
      S.groups.push(data.group);
      renderLists();
      closeDialog('newGroupDialog');
      $('newGroupForm').reset();
      openChat('group', data.group.id, data.group.name, null);
    } catch { /* toast already shown */ }
  });

  $('browseGroupsBtn').addEventListener('click', async () => {
    try {
      const all = await api('/api/groups/all');
      const dialog = $('groupBrowseDialog');
      dialog.querySelector('h3').textContent = 'Browse groups';
      const list = $('browseList');
      list.innerHTML = all.map((g) => `
        <div class="row">
          <span>${esc(g.name)}</span>
          ${g.joined ? '<span class="muted">Joined</span>' : `<button class="btn small" data-join="${g.id}">Join</button>`}
        </div>
      `).join('') || '<p class="muted">No groups yet.</p>';
      list.querySelectorAll('[data-join]').forEach((btn) => btn.addEventListener('click', async () => {
        const data = await api(`/api/groups/${btn.dataset.join}/join`, { method: 'POST' });
        if (!S.groups.find((g) => g.id === data.group.id)) S.groups.push(data.group);
        renderLists();
        closeDialog('groupBrowseDialog');
        openChat('group', data.group.id, data.group.name, null);
      }));
      openDialog('groupBrowseDialog');
    } catch { /* toast already shown */ }
  });

  E.membersBtn.addEventListener('click', async () => {
    if (S.type !== 'group') return;
    try {
      const members = await api(`/api/groups/${S.id}/members`);
      $('memberList').innerHTML = members.map((m) => `
        <div class="row"><span><img class="avatar small" src="${esc(m.avatar)}" style="width:24px;height:24px;vertical-align:middle;margin-right:8px;">${esc(m.display_name)}</span></div>
      `).join('');
      openDialog('memberDialog');
    } catch { /* toast already shown */ }
  });

  // ---------- Initial load ----------

  async function boot() {
    try {
      const users = await api('/api/users');
      S.users = users;
    } catch { /* toast already shown */ }
    renderLists();
  }

  boot();
})();
