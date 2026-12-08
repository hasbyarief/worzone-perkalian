const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const path = require("path");

const PORT = Number(process.env.PORT || 3000);
const MAX_PLAYERS = 5;
const TICK_RATE = 20;
const SNAPSHOT_INTERVAL = 1000 / TICK_RATE;
const ROOM_CODE_LENGTH = 5;
const app = express();
const httpServer = http.createServer(app);
const io = new Server(httpServer, {
  cors: { origin: true, methods: ["GET", "POST"] },
  pingInterval: 5000,
  pingTimeout: 10000,
  maxHttpBufferSize: 1e5
});

app.use(express.static(__dirname, { dotfiles: "deny", extensions: ["html"] }));
app.get("/health", (_req, res) => res.json({ ok: true, service: "worm-zone-lan", rooms: rooms.size }));

const rooms = new Map();
const socketRoom = new Map();

function makeCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code;
  do {
    code = Array.from({ length: ROOM_CODE_LENGTH }, () => chars[Math.floor(Math.random() * chars.length)]).join("");
  } while (rooms.has(code));
  return code;
}

function cleanName(value) {
  return String(value || "Pemain").trim().replace(/[<>]/g, "").slice(0, 16) || "Pemain";
}

function publicRoom(room) {
  return {
    code: room.code,
    status: room.status,
    hostId: room.hostId,
    players: [...room.players.values()].map(({ id, name, color, connected, score, stage, stageProgress, kills, deaths, finished }) => ({
      id, name, color, connected, score, stage, stageProgress, kills, deaths, finished
    }))
  };
}

function leaveCurrentRoom(socket) {
  const code = socketRoom.get(socket.id);
  if (!code) return;
  const room = rooms.get(code);
  socketRoom.delete(socket.id);
  socket.leave(code);
  if (!room) return;
  room.players.delete(socket.id);
  if (room.hostId === socket.id) {
    io.to(code).emit("room:closed", { reason: "Host menutup koneksi." });
    for (const id of room.players.keys()) socketRoom.delete(id);
    rooms.delete(code);
    return;
  }
  if (room.players.size === 0) rooms.delete(code);
  else io.to(code).emit("room:update", publicRoom(room));
}

function emitError(socket, message) {
  socket.emit("room:error", { message });
}

io.on("connection", (socket) => {
  socket.emit("server:ready", { tickRate: TICK_RATE, maxPlayers: MAX_PLAYERS });

  socket.on("room:create", ({ name } = {}, ack = () => {}) => {
    leaveCurrentRoom(socket);
    const code = makeCode();
    const room = {
      code, hostId: socket.id, status: "lobby", createdAt: Date.now(),
      players: new Map(), lastBroadcast: 0
    };
    room.players.set(socket.id, {
      id: socket.id, name: cleanName(name), color: 0, connected: true,
      x: 1500, y: 1500, angle: 0, history: [], score: 0, stage: 1,
      stageProgress: 0, kills: 0, deaths: 0, finished: false,
      lastUpdate: Date.now()
    });
    rooms.set(code, room);
    socketRoom.set(socket.id, code);
    socket.join(code);
    const result = publicRoom(room);
    ack({ ok: true, room: result, selfId: socket.id });
    io.to(code).emit("room:update", result);
  });

  socket.on("room:join", ({ code, name } = {}, ack = () => {}) => {
    leaveCurrentRoom(socket);
    const normalized = String(code || "").toUpperCase().trim();
    const room = rooms.get(normalized);
    if (!room) return ack({ ok: false, message: "Room tidak ditemukan." });
    if (room.status !== "lobby") return ack({ ok: false, message: "Pertandingan sudah dimulai." });
    if (room.players.size >= MAX_PLAYERS) return ack({ ok: false, message: "Room sudah penuh (maksimal 5 pemain)." });
    const colors = [0, 1, 2, 3, 4];
    const used = new Set([...room.players.values()].map(p => p.color));
    const color = colors.find(c => !used.has(c)) ?? 0;
    room.players.set(socket.id, {
      id: socket.id, name: cleanName(name), color, connected: true,
      x: 1500 + Math.random() * 160 - 80, y: 1500 + Math.random() * 160 - 80,
      angle: Math.random() * Math.PI * 2, history: [], score: 0, stage: 1,
      stageProgress: 0, kills: 0, deaths: 0, finished: false,
      lastUpdate: Date.now()
    });
    socketRoom.set(socket.id, normalized);
    socket.join(normalized);
    const result = publicRoom(room);
    ack({ ok: true, room: result, selfId: socket.id });
    io.to(normalized).emit("room:update", result);
  });

  socket.on("match:start", (_payload, ack = () => {}) => {
    const code = socketRoom.get(socket.id);
    const room = rooms.get(code);
    if (!room || room.hostId !== socket.id) return ack({ ok: false, message: "Hanya Host yang dapat memulai." });
    if (room.players.size < 2) return ack({ ok: false, message: "Minimal 2 pemain untuk memulai." });
    room.status = "playing";
    room.startedAt = Date.now();
    for (const p of room.players.values()) {
      p.score = 0; p.stage = 1; p.stageProgress = 0;
      p.kills = 0; p.deaths = 0; p.finished = false;
      p.history = [];
    }
    io.to(code).emit("match:started", { room: publicRoom(room), startedAt: room.startedAt });
    ack({ ok: true });
  });

  socket.on("player:state", (state = {}) => {
    const code = socketRoom.get(socket.id);
    const room = rooms.get(code);
    const p = room?.players.get(socket.id);
    if (!room || room.status !== "playing" || !p) return;
    const num = (v, fallback) => Number.isFinite(v) ? v : fallback;
    p.x = Math.max(10, Math.min(2990, num(state.x, p.x)));
    p.y = Math.max(10, Math.min(2990, num(state.y, p.y)));
    p.angle = num(state.angle, p.angle);
    p.score = Math.max(0, Math.min(1e9, Math.floor(num(state.score, p.score))));
    p.stage = Math.max(1, Math.min(10, Math.floor(num(state.stage, p.stage))));
    p.stageProgress = Math.max(0, Math.min(10, Math.floor(num(state.stageProgress, p.stageProgress))));
    if (Array.isArray(state.history)) {
      p.history = state.history.slice(0, 160).filter(v => Number.isFinite(v?.x) && Number.isFinite(v?.y))
        .map(v => ({ x: Math.max(0, Math.min(3000, v.x)), y: Math.max(0, Math.min(3000, v.y)) }));
    }
    p.lastUpdate = Date.now();
    if (state.finished === true && p.stage >= 10 && p.stageProgress >= 10) {
      p.finished = true;
      if (!room.stageChampionId) {
        room.stageChampionId = p.id;
        room.stageChampionAt = Date.now();
        room.status = "finished";
        const players = [...room.players.values()];
        const scoreChampion = [...players].sort((a, b) => b.score - a.score || a.deaths - b.deaths)[0];
        room.scoreChampionId = scoreChampion?.id || null;
        io.to(code).emit("match:finished", {
          stageChampionId: room.stageChampionId,
          scoreChampionId: room.scoreChampionId,
          players: publicRoom(room).players,
          durationMs: Date.now() - (room.startedAt || Date.now())
        });
      }
    }
  });

  socket.on("player:kill", ({ victimId } = {}) => {
    const code = socketRoom.get(socket.id);
    const room = rooms.get(code);
    if (!room || room.status !== "playing" || !victimId || victimId === socket.id) return;
    const attacker = room.players.get(socket.id);
    const victim = room.players.get(victimId);
    if (!attacker || !victim) return;
    const now = Date.now();
    if (victim.lastKilledAt && now - victim.lastKilledAt < 1500) return;
    victim.lastKilledAt = now;
    victim.deaths += 1;
    attacker.kills += 1;
    attacker.score += 300;
    io.to(code).emit("player:killed", {
      attackerId: attacker.id, victimId: victim.id,
      attackerKills: attacker.kills, victimDeaths: victim.deaths,
      scoreBonus: 300, at: now
    });
  });

  socket.on("player:progress", ({ stage, stageProgress, score } = {}) => {
    const code = socketRoom.get(socket.id);
    const room = rooms.get(code);
    const p = room?.players.get(socket.id);
    if (!room || room.status !== "playing" || !p) return;
    if (Number.isFinite(stage)) p.stage = Math.max(p.stage, Math.min(10, Math.floor(stage)));
    if (Number.isFinite(stageProgress)) p.stageProgress = Math.max(0, Math.min(10, Math.floor(stageProgress)));
    if (Number.isFinite(score)) p.score = Math.max(p.score, Math.floor(score));
    io.to(code).emit("room:update", publicRoom(room));
  });

  socket.on("disconnect", () => leaveCurrentRoom(socket));
});

setInterval(() => {
  for (const room of rooms.values()) {
    if (room.status !== "playing") continue;
    const now = Date.now();
    if (now - room.lastBroadcast < SNAPSHOT_INTERVAL) continue;
    room.lastBroadcast = now;
    io.to(room.code).volatile.emit("world:snapshot", {
      at: now,
      players: [...room.players.values()].map(p => ({
        id: p.id, name: p.name, color: p.color, x: p.x, y: p.y,
        angle: p.angle, history: p.history, score: p.score, stage: p.stage,
        stageProgress: p.stageProgress, kills: p.kills, deaths: p.deaths,
        connected: p.connected, finished: p.finished
      }))
    });
  }
}, SNAPSHOT_INTERVAL);

httpServer.listen(PORT, "0.0.0.0", () => {
  console.log(`Worm Zone LAN server running at http://0.0.0.0:${PORT}`);
  console.log("Players on the same Wi-Fi can join using the Host's local IP.");
});
