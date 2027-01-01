# NatureSide Connect — Companion Browser Extension

An open-source, auditable Manifest V3 extension that lets you connect your logged-in YouTube Music browser session to **NatureSide Desktop** without entering your Google password inside an Electron window.

## Privacy & Permissions
- Only requests `"cookies"` permission limited strictly to `https://*.youtube.com/*` and local pairing on `http://127.0.0.1/*` / `http://localhost/*`.
- Never reads Google emails/passwords or non-YouTube sites.
- Requires the one-time 8-character pairing code displayed inside NatureSide before pairing succeeds.

## Install in Chrome, Edge, or Brave (10 Seconds)
1. Open `chrome://extensions` (Chrome), `edge://extensions` (Edge), or `brave://extensions` (Brave).
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and select this `companion-extension` folder.
4. Sign into `https://music.youtube.com` in your browser, click **NatureSide Connect**, and paste the pairing code shown in NatureSide.
