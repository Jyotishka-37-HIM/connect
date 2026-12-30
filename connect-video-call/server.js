const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const crypto = require("crypto");
const path = require("path");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;
const MAX_PARTICIPANTS = 10;
const rooms = new Map();

app.use(express.static(path.join(__dirname, "public")));

app.get("/health", (_req, res) => {
  res.json({ status: "ok", app: "Connect" });
});

function makeRoomCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code;
  do {
    code = Array.from(crypto.randomBytes(6), byte => chars[byte % chars.length]).join("");
  } while (rooms.has(code));
  return code;
}

function leaveCurrentRoom(socket) {
  const code = socket.data.roomCode;
  if (!code) return;

  const room = rooms.get(code);
  socket.leave(code);
  socket.data.roomCode = null;

  if (room) {
    room.delete(socket.id);
    socket.to(code).emit("peer-left", { peerId: socket.id });
    if (room.size === 0) rooms.delete(code);
  }
}

io.on("connection", socket => {
  socket.on("create-room", ({ name } = {}, callback = () => {}) => {
    leaveCurrentRoom(socket);
    const code = makeRoomCode();
    rooms.set(code, new Map([[socket.id, { name: cleanName(name) }]]));
    socket.data.roomCode = code;
    socket.join(code);
    callback({ ok: true, code, peers: [] });
  });

  socket.on("join-room", ({ code, name } = {}, callback = () => {}) => {
    const roomCode = String(code || "").trim().toUpperCase();
    const room = rooms.get(roomCode);

    if (!room) return callback({ ok: false, error: "That room code was not found. Check it and try again." });
    if (room.size >= MAX_PARTICIPANTS) return callback({ ok: false, error: "This room is full (maximum 10 participants)." });

    leaveCurrentRoom(socket);
    const peers = Array.from(room.entries()).map(([id, info]) => ({ id, name: info.name }));
    room.set(socket.id, { name: cleanName(name) });
    socket.data.roomCode = roomCode;
    socket.join(roomCode);

    socket.to(roomCode).emit("peer-joined", { peerId: socket.id, name: cleanName(name) });
    callback({ ok: true, code: roomCode, peers });
  });

  socket.on("signal", ({ to, data } = {}) => {
    if (!to || !data || !socket.data.roomCode) return;
    const room = rooms.get(socket.data.roomCode);
    if (!room || !room.has(to)) return;
    io.to(to).emit("signal", { from: socket.id, data });
  });

  socket.on("leave-room", () => leaveCurrentRoom(socket));
  socket.on("disconnect", () => leaveCurrentRoom(socket));
});

function cleanName(value) {
  const name = String(value || "Guest").trim().slice(0, 24);
  return name || "Guest";
}

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Connect is running on port ${PORT}`);
});