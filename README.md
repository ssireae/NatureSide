<div align="center">
  <img src="./icon.png" alt="NatureSide Logo" width="96" height="96" />
  <h1>NatureSide</h1>
  <p>
    Open-source desktop &amp; LAN companion music player built with <strong>Electron</strong>, <strong>React 19</strong>, and <strong>Material 3</strong> dynamic theming.
  </p>

  <p>
    <a href="https://github.com/ssireae/NatureSide/releases"><img src="https://img.shields.io/github/v/release/ssireae/NatureSide?style=flat-square&color=1db954" alt="Latest Release" /></a>
    <img src="https://img.shields.io/badge/Electron-Desktop-47848F?style=flat-square&logo=electron&logoColor=white" alt="Electron" />
    <img src="https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=black" alt="React 19" />
    <img src="https://img.shields.io/badge/Vite-8-646CFF?style=flat-square&logo=vite&logoColor=white" alt="Vite" />
    <a href="./TERMS.md"><img src="https://img.shields.io/badge/Terms%20%26%20Disclaimer-Read-orange?style=flat-square" alt="Terms & Disclaimer" /></a>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/License-ISC-blue?style=flat-square" alt="License ISC" /></a>
    <a href="https://buymeacoffee.com/pandafantazp">
      <img src="https://img.shields.io/badge/Buy%20Me%20a%20Coffee-Support-FFDD00?style=flat-square&logo=buy-me-a-coffee&logoColor=black" alt="Buy Me a Coffee" />
    </a>
  </p>
</div>

> [!WARNING]
> <details>
>   <summary>The use of NatureSide to access YouTube Music may violate YouTube's Terms of Service.</summary>
>   <p>You use NatureSide at your own risk and are solely responsible for any consequences, including account warnings or restrictions, and compliance with local copyright laws. NatureSide's author and contributors are not liable for any claims, damages, or actions against your account. Offline features are intended strictly for personal, lawful use — never for redistribution or piracy. Read <a href="./TERMS.md">TERMS.md</a> before using this software.</p>
> </details>
>
> YouTube Music is only available in [some countries and regions](https://support.google.com/youtubemusic/answer/6313540). NatureSide connects directly from your own device and does not bypass YouTube's regional limits.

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

### 3. Optional YouTube Music Sign-In (External Browser — Zero Passwords in App)
- Search, playback, downloads, lyrics, local playlists, and Listen Together work completely in **Guest Mode** with no login required.
- To sync personal Liked Songs and History, click **Account Menu → Login** inside NatureSide:
  - **1-Click External Browser Login:** Opens your real installed Chrome, Edge, or Brave browser directly to Google's official login page, captures only your verified YouTube Music cookies locally, closes the temporary browser session automatically, and lets you **Log Out** cleanly anytime.
  - **Manual / Extension / Firefox:** Also supports importing Netscape `cookies.txt`, Chrome DevTools `Copy as cURL`, Firefox profile cookies, or the optional open-source [`companion-extension/`](./companion-extension/README.md).

### 4. Support & Donations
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
NatureSide/
├── electron/          # Electron main process, IPC handlers, audio cache, SQLite DB, lyrics, Discord RPC
├── player-app/        # React 19 + Vite + Tailwind CSS UI and community config
├── relay-server/      # Optional Cloudflare Worker DO & Node WebSocket relay for internet Listen Together rooms
├── companion-extension/ # Optional open-source Chrome/Edge pairing extension
├── bin/               # Local external binaries placeholder (see bin/README.md)
├── TERMS.md           # Terms of Use, Legal Disclaimer, Privacy & DMCA notice
└── .github/           # GitHub FUNDING config, issue templates, and PR template
```

---

> [!WARNING]
> <h2>Legal Disclaimer</h2>
> <p>This project is an independent, unofficial client and is <strong>not</strong> affiliated with, funded, authorized, or endorsed by YouTube, Google LLC, Apple Inc., Discord Inc., MetrolistGroup, or any of their affiliates and subsidiaries.</p>
> <p>All trademarks, service marks, logos, and intellectual property rights referenced in this project belong strictly to their respective owners. Full terms, privacy details, and DMCA contact instructions are listed in <a href="./TERMS.md"><strong>TERMS.md</strong></a>.</p>

---

## Contributing & License

Pull requests and bug reports are welcome! Please read [TERMS.md](./TERMS.md) and the issue templates in [`.github/ISSUE_TEMPLATE/`](./.github/ISSUE_TEMPLATE/) before opening a report.

Released under the [ISC License](./LICENSE).
