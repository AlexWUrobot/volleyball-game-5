// Chick Volley server
// - Serves the game (public/)
// - WebSocket rooms for online play (1v1 = 2 players, 2v2 = 4 players)
//   Member 0 (host) runs the physics and broadcasts state.
//   Guests send inputs; the server tags each input with its player slot.

const express = require("express");
const http = require("http");
const path = require("path");
const { WebSocketServer } = require("ws");

const app = express();
app.use(express.static(path.join(__dirname, "public")));

const server = http.createServer(app);
const wss = new WebSocketServer({ server });

// Player-index assignment by join order.
// 2v2 player indices: 0,1 = left team · 2,3 = right team.
// Join order alternates teams so the first two arrivals are opponents.
const SLOT_MAP = { 2: [0, 1], 4: [0, 2, 1, 3] };

const rooms = new Map(); // code -> { size, members: [ws], started }

function makeCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 4; i++) code += chars[(Math.random() * chars.length) | 0];
  return rooms.has(code) ? makeCode() : code;
}

function send(ws, obj) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
}
function broadcast(room, obj, exceptWs) {
  room.members.forEach((m) => m !== exceptWs && send(m, obj));
}

wss.on("connection", (ws) => {
  ws.isAlive = true;
  ws.on("pong", () => (ws.isAlive = true));

  ws.on("message", (data) => {
    let msg;
    try { msg = JSON.parse(data); } catch { return; }

    switch (msg.type) {
      case "create": {
        const size = msg.size === 4 ? 4 : 2;
        const code = makeCode();
        rooms.set(code, { size, members: [ws], started: false });
        ws.room = code;
        ws.memberIdx = 0;
        send(ws, { type: "created", code, size, count: 1 });
        break;
      }

      case "join": {
        const code = (msg.code || "").toUpperCase().trim();
        const room = rooms.get(code);
        if (!room) return send(ws, { type: "error", reason: "Room not found" });
        if (room.members.length >= room.size)
          return send(ws, { type: "error", reason: "Room is full" });
        ws.room = code;
        ws.memberIdx = room.members.length;
        room.members.push(ws);
        broadcast(room, { type: "lobby", count: room.members.length, size: room.size });

        if (room.members.length === room.size) {
          room.started = true;
          const map = SLOT_MAP[room.size];
          room.members.forEach((m, i) =>
            send(m, { type: "start", slot: map[i], size: room.size })
          );
        }
        break;
      }

      // Host -> everyone else: full game state
      case "state": {
        const room = rooms.get(ws.room);
        if (room && ws.memberIdx === 0) broadcast(room, msg, ws);
        break;
      }

      // Guest -> host: input keys (server tags the slot so guests can't spoof)
      case "input": {
        const room = rooms.get(ws.room);
        if (room && ws.memberIdx > 0) {
          const slot = SLOT_MAP[room.size][ws.memberIdx];
          send(room.members[0], { type: "input", slot, k: msg.k, v: msg.v, c: msg.c, ci: msg.ci });
        }
        break;
      }

      // Small messages relayed to everyone else (rematch requests etc.)
      case "relay": {
        const room = rooms.get(ws.room);
        if (room) broadcast(room, msg, ws);
        break;
      }
    }
  });

  ws.on("close", () => {
    const room = rooms.get(ws.room);
    if (!room) return;
    broadcast(room, { type: "peer-left" }, ws);
    rooms.delete(ws.room);
  });
});

// Heartbeat: drop dead connections (Render's proxy closes idle sockets)
setInterval(() => {
  wss.clients.forEach((ws) => {
    if (!ws.isAlive) return ws.terminate();
    ws.isAlive = false;
    ws.ping();
  });
}, 30000);

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Chick Volley running on port ${PORT}`));
