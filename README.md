# Project Chat

A small, stable, real-time chat application built for a college project exhibition.

**Stack:** Node.js, Express, Socket.IO, SQLite (better-sqlite3), bcrypt, Pug, vanilla HTML/CSS/JS.
No React, no Docker, no cloud services — just a simple app that runs locally.

---

## Features

- Register / login / logout with hashed passwords (bcrypt) and secure sessions
- Real-time private chat: online status, typing indicator, sent/read ticks, timestamps
- Simple group chat: create a group, browse and join groups, see members
- Reply, edit, delete, emoji reactions (❤️ 👍 😂 😮 😢 🔥), copy message text
- Image and file upload with type/size validation and safe filenames
- Debounced message search
- Profile: display name, username, about, profile picture
- Browser notifications (asked for permission only once) and unread badges
- Dark / light mode (remembered in your browser)
- Responsive layout — works on desktop, tablet, and mobile
- All data stored in SQLite and survives server restarts

---

## Requirements

- [Node.js](https://nodejs.org) version 18 or newer (includes npm)

---

## How to run it (Windows PowerShell)

Open PowerShell in the project folder and run:

```powershell
cd "project-chat"
npm.cmd install
npm.cmd start
```

Then open your browser at:

```
http://localhost:3000
```

That's it. The database and uploads folder are created automatically the first time you run the app.

---

## How to run it (macOS / Linux)

```bash
cd project-chat
npm install
npm start
```

Then open `http://localhost:3000`.

---

## Trying it out

1. Open `http://localhost:3000` in your browser and click **Register** to create an account.
2. Open a **second browser window** (or an incognito/private window) and register a second account.
3. Click on the other user's name in the **People** tab to start a private chat.
4. Try sending messages, reacting, replying, editing, deleting, and uploading an image or file.
5. Switch to the **Groups** tab to create or join a group chat.
6. Try dark/light mode, resizing the browser (or opening on your phone) to see the responsive layout, and the search box.

---

## Configuration

Copy `.env.example` to `.env` if you want to change any settings (all optional — the app works with defaults):

```
PORT=3000
SESSION_SECRET=change-this-to-a-long-random-string
MAX_FILE_MB=15
```

For a real deployment, always set `SESSION_SECRET` to a long random value.

---

## Project structure

```
project-chat/
├── server.js         # Express app, routes, and Socket.IO event handlers
├── db.js              # SQLite database setup (creates tables automatically)
├── queries.js         # Shared database query helpers
├── views/              # Pug templates (login/register page, main chat page)
├── public/
│   ├── css/styles.css  # All styling (dark/light theme, responsive layout)
│   ├── js/app.js       # Front-end logic (sockets, rendering, UI actions)
│   └── avatars/         # Default avatar image
├── uploads/             # Uploaded images/files are stored here (created automatically)
├── data/                 # SQLite database files live here (created automatically)
└── .env.example
```

## Notes

- Passwords are hashed with bcrypt — plaintext passwords are never stored.
- Login attempts are rate-limited to prevent brute-force attempts.
- Uploaded files are validated by type and size, and given random filenames.
- Only the sender can edit or delete their own message; only group members can post or read a group's messages.
