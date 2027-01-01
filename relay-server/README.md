# NatureSide Listen Together Relay Server

Metrolist-style **metadata-only** WebSocket relay server for NatureSide's Listen Together feature.
Only room membership, track metadata (`videoId`, title, artist, duration), queue, clock pings, and playback actions cross the relay—each connected NatureSide app streams audio directly from YouTube / its local cache.

## Option 1: Free Permanent URL on Cloudflare Workers (`wss://...workers.dev/ws`)
1. Install dependencies once globally or run with `npx`:
   ```bash
   cd relay-server
   npx wrangler login
   npx wrangler deploy
   ```
2. Copy the printed URL (e.g. `wss://natureside-listen-together-relay.<your-subdomain>.workers.dev/ws`) and add it in **NatureSide → Together → Add Server**.

## Option 2: Self-Host on Render / Railway / Fly.io / Any VPS / PC
```bash
node relay-server/server.js
```
Listens on `PORT` (default `8787`) at `/ws`.
