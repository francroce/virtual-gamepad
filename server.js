// ============================================
// ☁️ Virtual Gamepad — Relay Server (Cloud)
// ============================================
// Deploy to: Render, Railway, Fly.io, etc.
// This server handles sessions and relays
// WebSocket messages between phones and PCs.
//
// It does NOT run ViGEm — that's the desktop client.

const express = require('express');
const http = require('http');
const { WebSocketServer } = require('ws');
const crypto = require('crypto');
const path = require('path');

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ server });

// ============================================
// CORS + Static Frontend
// ============================================
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept');
  next();
});

// Serve frontend from /public
app.use(express.static(path.join(__dirname, 'public')));

// Health check
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    sessions: sessions.size,
    uptime: Math.floor(process.uptime()),
  });
});

// Stats endpoint
app.get('/api/stats', (req, res) => {
  let totalControllers = 0;
  sessions.forEach(s => { totalControllers += s.controllers.length; });
  res.json({
    activeSessions: sessions.size,
    totalControllers,
    uptime: Math.floor(process.uptime()),
  });
});

// ============================================
// Session Management
// ============================================
const sessions = new Map();

function generateCode() {
  return crypto.randomInt(100000, 999999).toString();
}

function cleanSession(code) {
  const session = sessions.get(code);
  if (session) {
    session.controllers.forEach(c => {
      if (c.readyState === 1) c.send(JSON.stringify({ type: 'session_closed' }));
    });
    sessions.delete(code);
    console.log(`🧹 Session ${code} cleaned`);
  }
}

// ============================================
// WebSocket Handler
// ============================================
wss.on('connection', (ws, req) => {
  let sessionCode = null;
  let role = null;

  // Ping to keep connection alive through proxies
  const pingInterval = setInterval(() => {
    if (ws.readyState === 1) ws.ping();
  }, 25000);

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw);

      switch (msg.type) {
        // ---- HOST (PC) creates session ----
        case 'create_session': {
          const code = generateCode();
          sessions.set(code, {
            host: ws,
            controllers: [],
            controllerType: msg.controllerType || 'ps4',
            createdAt: Date.now(),
          });
          sessionCode = code;
          role = 'host';
          ws.send(JSON.stringify({ type: 'session_created', code }));
          console.log(`📡 Session ${code} created (${msg.controllerType})`);
          break;
        }

        // ---- CONTROLLER (phone) joins session ----
        case 'join_session': {
          const session = sessions.get(msg.code);
          if (!session) {
            ws.send(JSON.stringify({ type: 'error', message: 'Sesión no encontrada' }));
            return;
          }
          if (session.controllers.length >= 4) {
            ws.send(JSON.stringify({ type: 'error', message: 'Sesión llena (máx 4)' }));
            return;
          }
          const playerIndex = session.controllers.length + 1;
          session.controllers.push(ws);
          sessionCode = msg.code;
          role = 'controller';

          ws.send(JSON.stringify({
            type: 'joined',
            controllerType: session.controllerType,
            playerIndex,
          }));

          if (session.host && session.host.readyState === 1) {
            session.host.send(JSON.stringify({
              type: 'controller_connected',
              playerIndex,
              totalControllers: session.controllers.length,
            }));
          }
          console.log(`🎮 P${playerIndex} joined session ${msg.code}`);
          break;
        }

        // ---- CONTROLLER sends input → relay to HOST ----
        case 'input': {
          const session = sessions.get(sessionCode);
          if (session && session.host && session.host.readyState === 1) {
            session.host.send(JSON.stringify({
              type: 'input',
              playerIndex: session.controllers.indexOf(ws) + 1,
              data: msg.data,
            }));
          }
          break;
        }

        // ---- HOST changes controller type → relay to all controllers ----
        case 'change_controller': {
          const session = sessions.get(sessionCode);
          if (session && role === 'host') {
            session.controllerType = msg.controllerType;
            session.controllers.forEach(c => {
              if (c.readyState === 1) {
                c.send(JSON.stringify({
                  type: 'controller_changed',
                  controllerType: msg.controllerType,
                }));
              }
            });
          }
          break;
        }

        // ---- Ping/pong for latency measurement ----
        case 'ping': {
          ws.send(JSON.stringify({ type: 'pong', ts: msg.ts }));
          break;
        }
      }
    } catch (e) {
      console.error('Message error:', e.message);
    }
  });

  ws.on('close', () => {
    clearInterval(pingInterval);

    if (role === 'host' && sessionCode) {
      cleanSession(sessionCode);
    } else if (role === 'controller' && sessionCode) {
      const session = sessions.get(sessionCode);
      if (session) {
        const idx = session.controllers.indexOf(ws);
        if (idx !== -1) {
          session.controllers.splice(idx, 1);
          if (session.host && session.host.readyState === 1) {
            session.host.send(JSON.stringify({
              type: 'controller_disconnected',
              playerIndex: idx + 1,
              totalControllers: session.controllers.length,
            }));
          }
          console.log(`❌ P${idx + 1} left session ${sessionCode}`);
        }
      }
    }
  });

  ws.on('error', () => { /* handled by close */ });
});

// Cleanup stale sessions every 5 min
setInterval(() => {
  const now = Date.now();
  sessions.forEach((session, code) => {
    if (now - session.createdAt > 7200000) { // 2 hours
      cleanSession(code);
    }
  });
}, 300000);

// ============================================
// Start
// ============================================
const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`
  ╔══════════════════════════════════════╗
  ║  ☁️  Virtual Gamepad Relay Server   ║
  ║  Port: ${PORT}                         ║
  ║  Status: /api/health                 ║
  ╚══════════════════════════════════════╝
  `);
});
