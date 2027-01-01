// Standalone Node.js Listen Together WebSocket Relay (zero external dependencies)
// Run locally: node server.js (defaults to port 8787, endpoint /ws)
// Or deploy to Render / Railway / Fly.io / any Node host.

const http = require('http');
const { createListenTogetherRelay } = require('../electron/listenTogetherRelay');

const PORT = Number(process.env.PORT || 8787);
const relay = createListenTogetherRelay({ wsPath: '/ws' });

const server = http.createServer((req, res) => {
  res.writeHead(200, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(JSON.stringify({
    service: 'NatureSide Listen Together Relay',
    protocol: 'ns-lt-v1',
    wsPath: '/ws',
    ...relay.getStats(),
  }));
});

server.on('upgrade', (req, socket, head) => {
  if (!relay.handleUpgrade(req, socket, head)) {
    socket.destroy();
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[NatureSide Relay] Listening on ws://0.0.0.0:${PORT}/ws`);
});
