<div align="center">
  <img src="./icon.png" alt="NatureSide Logo" width="96" height="96" />
  <h1>NatureSide</h1>
  <p>
    Open-source desktop &amp; LAN companion music player built with <strong>Electron</strong>, <strong>React 19</strong>, and <strong>Material 3</strong> dynamic theming.
  </p>

  <p>
    <img src="https://img.shields.io/badge/Electron-Desktop-47848F?style=flat-square&logo=electron&logoColor=white" alt="Electron" />
    <img src="https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=black" alt="React 19" />
    <img src="https://img.shields.io/badge/Vite-8-646CFF?style=flat-square&logo=vite&logoColor=white" alt="Vite" />
    <img src="https://img.shields.io/badge/License-ISC-blue?style=flat-square" alt="License ISC" />
    <a href="https://buymeacoffee.com/pandafantazp">
      <img src="https://img.shields.io/badge/Buy%20Me%20a%20Coffee-Support-FFDD00?style=flat-square&logo=buy-me-a-coffee&logoColor=black" alt="Buy Me a Coffee" />
    </a>
  </p>
</div>

---

## Features

| Category | Capabilities |
| :--- | :--- |
| **Audio & Library** | Speed dial home, instant search with auto-radio continuation, local SQLite library (`MyMusic`), custom download directory picker, `Save File As...`, and custom playlists |
| **Word-Synced Lyrics** | Multi-provider word & line lyric alignment, smooth 144Hz highlight progression, timing offset tuning, translation, and lyric quote selection |
| **Material 3 Theming** | Artwork-driven dynamic color palettes with Dark, Light, and AMOLED pure-black appearance modes |
| **Listen Together** | Metrolist-style metadata-only WebSocket relay (8-char rooms, join approval, host transfer, buffer barrier sync, track suggestions) + Same Wi-Fi browser mode |
| **Mini-Player** | Always-on-top draggable pill window displaying live synced lyrics with smooth Hero zoom transitions |
| **Discord Rich Presence** | Local IPC and OAuth2 Gateway integration displaying active track info with one-click sign-in |
| **Low-RAM Compatibility** | Reversible `software` (default low-RAM, runs without dedicated GPU) and `gpu` graphics modes in Settings |
| **In-App Feedback & Support** | Scheduled 3.5h rating modal with direct Google Forms delivery, GitHub issue integration, and Buy Me a Coffee modal |

---

## Quick Start

### Prerequisites
- **Node.js 20+** and **npm**
- Optional external binaries placed in [`bin/`](./bin/README.md) (or available on system `PATH`): `yt-dlp` and `ffmpeg`.

### Installation & Run

1. **Install root & UI dependencies**
   ```bash
   npm install
   cd player-app && npm install && cd ..
   ```

2. **Build the React bundle & launch the desktop app**
   ```bash
   npm run build
   npm start
   ```

3. **Run in development mode (Vite HMR + Electron)**
   ```bash
   npm run dev
   ```

4. **Package a Windows installer**
   ```bash
   npm run dist
   ```

---

## Configuration

### 1. Google Form Feedback Delivery
NatureSide submits ratings (`1–5`) and optional comments directly to a Google Form without requiring users to log in:

1. Create a Google Form with two (or three) questions:
   - **Rating** (`Linear scale 1 to 5` or `Short answer`)
   - **Feedback / Suggestions** (`Paragraph`)
   - *(Optional)* **App Version / OS** (`Short answer`)
2. Click the **`⋮`** menu in Google Forms &rarr; **Get pre-filled link**, enter sample values (`5`, `test`), and click **Get link &rarr; Copy link**.
3. Open [`player-app/src/config/community.js`](./player-app/src/config/community.js) and paste the link into `googleForm.prefilledSampleUrl` (and fill your `githubRepoUrl`):
   ```js
   githubRepoUrl: 'https://github.com/ssireae/NatureSide',
   googleForm: {
     prefilledSampleUrl: 'https://docs.google.com/forms/d/e/.../viewform?usp=pp_url&entry.111=5&entry.222=test',
   }
   ```
4. Make sure **"Limit to 1 response"** is turned **off** in Google Form Settings so anonymous feedback succeeds, then run `npm run build`.

### 2. Listen Together (Metrolist-Style Relay & Same Wi-Fi)
- NatureSide launches straight into the player on first install with **no setup popup** and **no external tunnel tools**.
- Open **Together** in the sidebar to create or join a synchronized room:
  - **Same Wi-Fi Apps (Built-in):** Uses the built-in relay at `ws://<local-ip>:3000/ws` right away—or open the **Same Wi-Fi Link** QR code for mobile browsers.
  - **Internet Rooms (`wss://` Relay):** Deploy [`relay-server/`](./relay-server/README.md) once to Cloudflare Workers (`npx wrangler deploy`) for a free permanent `wss://` URL (or run `node relay-server/server.js`), add it under **Relay Server**, and share your 8-character Room Code anywhere. Each app streams audio independently with host join approval, track suggestions, host transfer, and synchronized buffer barrier playback.

### 3. Support & Donations
Update `buyMeACoffeeUrl` in [`player-app/src/config/community.js`](./player-app/src/config/community.js), [`FUNDING.yml`](./.github/FUNDING.yml), and replace [`player-app/public/support-qr.png`](./player-app/public/support-qr.png) with your QR image if needed.

---

## Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `Space` | Play / Pause |
| `Left` / `Right` | Seek backward / forward |
| `Shift + Left` / `Shift + Right` or `P` / `N` | Previous / Next track |
| `Up` / `Down` | Volume + / - 5% |
| `M` | Mute / Unmute |
| `L` | Toggle Lyrics drawer |
| `Q` | Toggle Queue drawer |
| `F` | Toggle Fullscreen Now Playing |
| `Ctrl + ,` | Open Settings |
| `Escape` | Close Drawer / Fullscreen / Modal |

---

## Repository Structure

```text
natureside/
├── electron/          # Electron main process, IPC handlers, audio cache, SQLite DB, lyrics, Discord RPC
├── player-app/        # React 19 + Vite + Tailwind CSS UI and community config
├── relay-server/      # Optional Cloudflare Worker DO & Node WebSocket relay for internet Listen Together rooms
├── bin/               # Local external binaries placeholder (see bin/README.md)
└── .github/           # GitHub FUNDING config, issue templates, and PR template
```

---

## Contributing & License

Pull requests and bug reports are welcome! Please read the issue templates in [`.github/ISSUE_TEMPLATE/`](./.github/ISSUE_TEMPLATE/) before opening a report.

Released under the [ISC License](./LICENSE).
