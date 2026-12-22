/**
 * Enterprise Google Meet WebRTC Group Calling Server (Socket.IO)
 * Focused strictly on multi-user room calling with host administrative controls.
 *
 * REST Endpoints:
 *   GET /api/webrtc/config -> Returns ICE servers (STUN/TURN) & staticRoomCode
 *   GET /api/rooms          -> Returns { activeRoomsCount, totalConnectedUsers, rooms: [...] }
 *   GET /api/rooms/:code    -> Returns { roomCode, totalUsers, participants: [...] }
 *
 * Socket Events (Root '/' and '/call'):
 *   join-room        -> receives all-users; broadcasts user-connected
 *   offer            -> relays { from, offer } to target
 *   answer           -> relays { from, answer } to target
 *   ice-candidate    -> relays { from, candidate } to target
 *   toggle-audio     -> broadcasts peer:toggle-audio & toggle-audio
 *   toggle-video     -> broadcasts peer:toggle-video & toggle-video
 *   hand-raise       -> broadcasts hand-raise
 *   change-name      -> broadcasts change-name
 *   host:mute-user   -> host mutes a participant
 *   host:mute-all    -> host mutes everyone
 *   host:stop-screenshare -> host stops a screen share
 *   host:remove-user -> host kicks out a participant
 *   host:settings-update -> updates room meeting permissions
 *   leave-room       -> broadcasts user-disconnected, user-left, peer:left, participant-left
 */

import http from 'http';
import crypto from 'crypto';
import { Server } from 'socket.io';

const PORT = process.env.PORT || 4000;
const STATIC_ROOM_CODE = process.env.STATIC_ROOM_CODE || 'TEST-ROOM';

const DEFAULT_ICE_SERVERS = [
  {
    urls: [
      'stun:13.126.239.227:3478',
      'stun:stun.l.google.com:19302',
    ],
  },
  {
    urls: [
      'turn:13.126.239.227:3478?transport=udp',
      'turn:13.126.239.227:3478?transport=tcp',
    ],
    username: 'turnuser',
    credential: 'techugo@123',
  },
];

// Room & Socket State
const rooms = new Map(); // roomCode -> Map<socketId, { socketId, userId, userName, isMuted, isCameraOff }>
const socketMeta = new Map(); // socketId -> { roomCode, userId, userName }
const roomMeta = new Map(); // roomCode -> { hostSocketId, coHostSocketIds, isLocked, linkExpiresAt, oneTimeLink, ... }
const roomChats = new Map(); // roomCode -> Array<ChatMessage>
const roomAttendance = new Map(); // roomCode -> Array<{ userId, userName, joinTime, leaveTime }>
const roomPolls = new Map(); // roomCode -> Array<Poll>
const roomQuestions = new Map(); // roomCode -> Array<Question>
const graceTimers = new Map(); // `${roomCode}:${userId}` -> timeoutId

// In-Memory User Auth Store & OTP Store
const usersByPhone = new Map(); // phone -> { id, name, phone, passwordHash, createdAt }
const usersById = new Map(); // id -> user
const tokensMap = new Map(); // token -> user
const otpStore = new Map(); // phone -> { code, expiresAt }

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, expected] = storedHash.split(':');
  const actual = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return crypto.timingSafeEqual(Buffer.from(actual, 'hex'), Buffer.from(expected, 'hex'));
}

function isRoomAdmin(meta, socketId) {
  if (!meta) return false;
  return meta.hostSocketId === socketId || Boolean(meta.coHostSocketIds?.has(socketId));
}

function generateToken(user) {
  const payload = {
    userId: user.id,
    phone: user.phone,
    name: user.name,
    exp: Date.now() + 30 * 24 * 60 * 60 * 1000,
  };
  const token = 'jwt_' + Buffer.from(JSON.stringify(payload)).toString('base64url');
  tokensMap.set(token, user);
  return token;
}

function resolveUserFromToken(token) {
  if (!token) return null;
  if (tokensMap.has(token)) return tokensMap.get(token);
  try {
    if (token.startsWith('jwt_')) {
      const json = JSON.parse(Buffer.from(token.slice(4), 'base64url').toString('utf8'));
      if (json && json.phone) {
        let user = usersByPhone.get(json.phone);
        if (!user) {
          user = {
            id: json.userId || `user_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            name: json.name || json.phone,
            phone: json.phone,
            createdAt: new Date().toISOString(),
          };
          usersByPhone.set(json.phone, user);
          usersById.set(user.id, user);
        }
        tokensMap.set(token, user);
        return user;
      }
    }
  } catch {}
  return null;
}

function parseRequestBody(req) {
  return new Promise((resolve) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 2e6) req.destroy();
    });
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch {
        resolve({});
      }
    });
    req.on('error', () => resolve({}));
  });
}

const server = http.createServer(async (req, res) => {
  // Enable CORS for REST endpoints
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

  // ── AUTH ENDPOINTS ─────────────────────────────────────────────
  // POST /api/calling/send-otp
  if (req.method === 'POST' && url.pathname === '/api/calling/send-otp') {
    const data = await parseRequestBody(req);
    const cleanPhone = String(data.phone || '').trim();
    if (!cleanPhone || cleanPhone.replace(/\D/g, '').length < 7) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Valid phone number with country code is required' }));
      return;
    }
    const code = String(Math.floor(100000 + Math.random() * 900000));
    otpStore.set(cleanPhone, { code, expiresAt: Date.now() + 10 * 60 * 1000 });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, message: 'OTP sent', devOtp: code }));
    return;
  }

  // POST /api/calling/reset-password
  if (req.method === 'POST' && url.pathname === '/api/calling/reset-password') {
    const data = await parseRequestBody(req);
    const cleanPhone = String(data.phone || '').trim();
    const otp = String(data.otp || '').trim();
    const newPassword = String(data.newPassword || '');
    const record = otpStore.get(cleanPhone);
    if (!record || record.expiresAt < Date.now() || record.code !== otp) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Invalid or expired OTP code' }));
      return;
    }
    if (newPassword.length < 8 || !/[A-Za-z]/.test(newPassword) || !/\d/.test(newPassword)) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Password must be at least 8 characters with letters and numbers' }));
      return;
    }
    let user = usersByPhone.get(cleanPhone);
    const passwordHash = hashPassword(newPassword);
    if (!user) {
      user = {
        id: `user_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        name: `User ${cleanPhone.slice(-4)}`,
        phone: cleanPhone,
        passwordHash,
        createdAt: new Date().toISOString(),
      };
      usersByPhone.set(cleanPhone, user);
      usersById.set(user.id, user);
    } else {
      user.passwordHash = passwordHash;
    }
    otpStore.delete(cleanPhone);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, message: 'Password reset successful' }));
    return;
  }

  // POST /api/calling/signup
  if (req.method === 'POST' && url.pathname === '/api/calling/signup') {
    const data = await parseRequestBody(req);
    const { name, phone, password, otp } = data;
    if (!phone) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Phone number is required' }));
      return;
    }
    const cleanPhone = String(phone).trim();
    if (otp !== undefined) {
      const record = otpStore.get(cleanPhone);
      if (!record || record.expiresAt < Date.now() || record.code !== String(otp).trim()) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid or expired OTP verification code' }));
        return;
      }
      otpStore.delete(cleanPhone);
    }
    if (!password || password.length < 8 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Password must be at least 8 characters with letters and numbers' }));
      return;
    }
    let user = usersByPhone.get(cleanPhone);
    const passwordHash = hashPassword(password);
    if (!user) {
      user = {
        id: `user_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        name: (name || cleanPhone).trim().slice(0, 40),
        phone: cleanPhone,
        passwordHash,
        createdAt: new Date().toISOString(),
      };
      usersByPhone.set(cleanPhone, user);
      usersById.set(user.id, user);
    } else {
      if (name) user.name = name.trim().slice(0, 40);
      user.passwordHash = passwordHash;
    }
    const token = generateToken(user);
    res.writeHead(201, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      success: true,
      message: 'Signup successful',
      user: { id: user.id, name: user.name, phone: user.phone },
      token,
    }));
    return;
  }

  // POST /api/calling/login
  if (req.method === 'POST' && url.pathname === '/api/calling/login') {
    const data = await parseRequestBody(req);
    const { phone, password } = data;
    if (!phone || !password) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Phone number and password are required' }));
      return;
    }
    const cleanPhone = String(phone).trim();
    let user = usersByPhone.get(cleanPhone);
    if (user && user.passwordHash && !verifyPassword(password, user.passwordHash)) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Incorrect password' }));
      return;
    }
    if (!user) {
      user = {
        id: `user_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        name: `User ${cleanPhone.slice(-4)}`,
        phone: cleanPhone,
        passwordHash: hashPassword(password),
        createdAt: new Date().toISOString(),
      };
      usersByPhone.set(cleanPhone, user);
      usersById.set(user.id, user);
    }
    const token = generateToken(user);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      success: true,
      message: 'Login successful',
      user: { id: user.id, name: user.name, phone: user.phone },
      token,
    }));
    return;
  }

  // 1. GET /api/webrtc/config
  if (url.pathname === '/api/webrtc/config') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        iceServers: DEFAULT_ICE_SERVERS,
        staticRoomCode: STATIC_ROOM_CODE,
      })
    );
    return;
  }

  // 2. GET /api/rooms
  if (url.pathname === '/api/rooms') {
    let totalConnectedUsers = 0;
    const roomList = [];

    for (const [code, userMap] of rooms.entries()) {
      totalConnectedUsers += userMap.size;
      roomList.push({
        roomCode: code,
        userCount: userMap.size,
        participants: Array.from(userMap.values()),
      });
    }

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        activeRoomsCount: rooms.size,
        totalConnectedUsers,
        rooms: roomList,
      })
    );
    return;
  }

  // 3. GET /api/rooms/:code/attendance
  if (url.pathname.startsWith('/api/rooms/') && url.pathname.endsWith('/attendance')) {
    const code = decodeURIComponent(url.pathname.replace('/api/rooms/', '').replace('/attendance', '')).toUpperCase();
    const records = roomAttendance.get(code) || [];
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ roomCode: code, records }));
    return;
  }

  // 4. GET /api/rooms/:code
  if (url.pathname.startsWith('/api/rooms/')) {
    const code = decodeURIComponent(url.pathname.replace('/api/rooms/', '')).toUpperCase();
    const userMap = rooms.get(code);

    if (!userMap) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ roomCode: code, totalUsers: 0, participants: [] }));
      return;
    }

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        roomCode: code,
        totalUsers: userMap.size,
        participants: Array.from(userMap.values()),
      })
    );
    return;
  }

  // Root status
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(
    JSON.stringify({
      name: 'GroupCall WebRTC Multi-User Signaling Server',
      status: 'active',
      port: PORT,
      activeRooms: rooms.size,
      staticRoomCode: STATIC_ROOM_CODE,
    })
  );
});

const io = new Server(server, {
  cors: { origin: '*' },
  pingTimeout: 10000,
  pingInterval: 5000,
});

function registerSocketHandlers(namespace) {
  // Support auth handshake token verification
  namespace.use((socket, next) => {
    const token = socket.handshake.auth?.token || socket.handshake.query?.token;
    if (token) {
      const user = resolveUserFromToken(token);
      if (user) {
        socket.user = user;
      }
    }
    next();
  });

  namespace.on('connection', (socket) => {
    console.log(`[Socket Connected] ${socket.id} in namespace ${namespace.name}`);

    // ── 1. JOIN ROOM ───────────────────────────────────────────────
    const handleJoin = (payload = {}, ackCallback) => {
      const roomCode = (payload.roomCode || payload.roomId || STATIC_ROOM_CODE).trim().toUpperCase();
      const userName = (payload.userName || payload.name || payload.user?.name || socket.user?.name || `User_${socket.id.slice(0, 4)}`).slice(0, 40);
      const userId = payload.userId || payload.user?.id || socket.user?.id || `user_${socket.id.slice(0, 6)}`;
      const hostSecret = typeof payload.hostSecret === 'string' && payload.hostSecret.trim() ? payload.hostSecret.trim() : null;
      const isAdmitted = Boolean(payload.isAdmitted);

      // Track room host metadata & approval settings (per-meeting secret, BUG-21 / BUG-15 / BUG-13)
      let meta = roomMeta.get(roomCode);
      if (!meta) {
        meta = {
          hostSocketId: hostSecret ? socket.id : null,
          coHostSocketIds: new Set(),
          hostSecret: hostSecret || null,
          isLocked: false,
          linkExpiresAt: null,
          oneTimeLink: false,
          oneTimeUsed: false,
          requireApprovalToJoin: true, // Waiting Room ON by default matching HostControlsModal
          allowRecording: false,
          settings: {
            allowScreenShare: true,
            allowChat: true,
            allowMic: true,
            allowUnmute: true,
            allowVideo: true,
            allowCamera: true,
            allowRecording: false,
            waitingRoom: true,
            requireApprovalToJoin: true,
          },
          pendingKnocks: new Map(),
          kickedUsers: new Set(),
          activeRecorders: new Map(),
          startedAt: Date.now(),
        };
        roomMeta.set(roomCode, meta);
      } else {
        if (!meta.startedAt) meta.startedAt = Date.now();
        if (!meta.coHostSocketIds) meta.coHostSocketIds = new Set();
        if (!meta.kickedUsers) meta.kickedUsers = new Set();
        if (!meta.activeRecorders) meta.activeRecorders = new Map();
        if (!meta.settings) {
          meta.settings = {
            allowScreenShare: true,
            allowChat: true,
            allowMic: true,
            allowUnmute: true,
            allowVideo: true,
            allowCamera: true,
            allowRecording: false,
            waitingRoom: meta.requireApprovalToJoin ?? true,
            requireApprovalToJoin: meta.requireApprovalToJoin ?? true,
          };
        }
        // Only grant host if caller possesses the per-meeting secret
        if (hostSecret) {
          if (!meta.hostSecret) {
            meta.hostSecret = hostSecret;
            meta.hostSocketId = socket.id;
          } else if (meta.hostSecret === hostSecret) {
            meta.hostSocketId = socket.id;
          }
        }
      }

      const isVerifiedHost = Boolean(
        meta.hostSocketId === socket.id ||
        meta.coHostSocketIds?.has(socket.id) ||
        (hostSecret && meta.hostSecret && hostSecret === meta.hostSecret)
      );

      // Cancel any pending smooth-reconnect grace timer for this user
      const graceKey = `${roomCode}:${userId}`;
      if (graceTimers.has(graceKey)) {
        clearTimeout(graceTimers.get(graceKey));
        graceTimers.delete(graceKey);
      }

      // Enforce room lock, link expiry, and one-time link (Suggestions #22, #26)
      if (!isVerifiedHost && !isAdmitted) {
        if (meta.isLocked) {
          socket.emit('room:denied', { roomCode, reason: 'This meeting is locked by the host.' });
          if (typeof ackCallback === 'function') {
            ackCallback({ ok: false, status: 'denied', reason: 'This meeting is locked by the host.' });
          }
          return;
        }
        if (meta.linkExpiresAt && Date.now() > meta.linkExpiresAt) {
          socket.emit('room:denied', { roomCode, reason: 'This meeting link has expired.' });
          if (typeof ackCallback === 'function') {
            ackCallback({ ok: false, status: 'denied', reason: 'This meeting link has expired.' });
          }
          return;
        }
        if (meta.oneTimeLink && meta.oneTimeUsed) {
          socket.emit('room:denied', { roomCode, reason: 'This one-time invite link has already been used.' });
          if (typeof ackCallback === 'function') {
            ackCallback({ ok: false, status: 'denied', reason: 'This one-time invite link has already been used.' });
          }
          return;
        }
        if (meta.oneTimeLink) {
          meta.oneTimeUsed = true;
        }
      }

      // If user was kicked by host and not re-admitted, require host approval (knock) or deny
      if (meta.kickedUsers.has(userId) && !isAdmitted && !isVerifiedHost) {
        const hostSocket = meta.hostSocketId
          ? (io.of('/').sockets.get(meta.hostSocketId) || io.of('/call').sockets.get(meta.hostSocketId))
          : null;
        if (hostSocket && hostSocket.connected) {
          meta.pendingKnocks.set(socket.id, { socketId: socket.id, userId, userName, payload });
          hostSocket.emit('room:knock-request', { socketId: socket.id, userId, userName, roomCode });
          socket.emit('room:waiting-approval', { roomCode });
          if (typeof ackCallback === 'function') {
            ackCallback({ ok: true, status: 'waiting_approval', roomCode });
          }
          return;
        }
        socket.emit('room:denied', { roomCode });
        if (typeof ackCallback === 'function') {
          ackCallback({ ok: false, status: 'denied', roomCode });
        }
        return;
      }

      // Check if room requires host approval and user is not yet admitted
      if (meta.hostSocketId && meta.requireApprovalToJoin && !isVerifiedHost && meta.hostSocketId !== socket.id && !isAdmitted) {
        const hostSocket = io.of('/').sockets.get(meta.hostSocketId) || io.of('/call').sockets.get(meta.hostSocketId);
        if (hostSocket && hostSocket.connected) {
          console.log(`[Waiting Room] ${userName} (${socket.id}) knocking to join '${roomCode}'`);
          meta.pendingKnocks.set(socket.id, { socketId: socket.id, userId, userName, payload });

          // Send knock request to the host
          hostSocket.emit('room:knock-request', {
            socketId: socket.id,
            userId,
            userName,
            roomCode,
          });

          // Tell joiner to wait for approval
          socket.emit('room:waiting-approval', { roomCode });

          if (typeof ackCallback === 'function') {
            ackCallback({ ok: true, status: 'waiting_approval', roomCode });
          }
          return;
        }
      }

      socket.join(roomCode);

      if (!rooms.has(roomCode)) {
        rooms.set(roomCode, new Map());
      }
      const room = rooms.get(roomCode);

      // Auto-prune ghost sockets: If this user already exists from a prior connection (e.g. page refresh),
      // prune the stale socket immediately and notify all participants!
      for (const [existingSid, existingP] of room.entries()) {
        if (
          existingSid !== socket.id &&
          (existingP.userId === userId ||
            (existingP.userName &&
              existingP.userName === userName &&
              (userName.startsWith('User_') || !userName.includes(' '))))
        ) {
          console.log(`[Join Room] Pruning ghost participant ${existingSid} (${existingP.userName}) for newly connected socket ${socket.id}`);
          room.delete(existingSid);
          socketMeta.delete(existingSid);
          const pruneEvt = { socketId: existingSid, userId: existingP.userId, userName: existingP.userName, remainingCount: room.size };
          namespace.to(roomCode).emit('user-disconnected', pruneEvt);
          io.of('/').to(roomCode).emit('user-disconnected', pruneEvt);
          io.of('/call').to(roomCode).emit('user-disconnected', pruneEvt);
          io.of('/').to(roomCode).emit('user-left', pruneEvt);
          io.of('/call').to(roomCode).emit('user-left', pruneEvt);
        }
      }

      // Collect existing users to send to the joiner, filtering out any dead sockets
      const existingUsers = [];
      const legacyPeers = [];
      for (const [sid, existing] of room.entries()) {
        const liveSocket = io.of('/').sockets.get(sid) || io.of('/call').sockets.get(sid);
        if (liveSocket && !liveSocket.connected) {
          room.delete(sid);
          continue;
        }
        existingUsers.push({
          socketId: existing.socketId,
          userName: existing.userName,
          userId: existing.userId,
          isMuted: existing.isMuted,
          isCameraOff: existing.isCameraOff,
          isHost: meta.hostSocketId === existing.socketId,
        });
        legacyPeers.push({
          id: existing.socketId,
          name: existing.userName,
          isMuted: existing.isMuted,
          isCameraOff: existing.isCameraOff,
          isHost: meta.hostSocketId === existing.socketId,
        });
      }

      // Store joiner info
      const participant = {
        socketId: socket.id,
        userId,
        userName,
        isMuted: false,
        isCameraOff: false,
      };
      room.set(socket.id, participant);
      socketMeta.set(socket.id, { roomCode, userId, userName });

      // Record attendance (Suggestion #20)
      if (!roomAttendance.has(roomCode)) roomAttendance.set(roomCode, []);
      const attList = roomAttendance.get(roomCode);
      const openRecord = attList.find((a) => a.userId === userId && !a.leaveTime);
      if (!openRecord) {
        attList.push({ userId, userName, joinTime: Date.now(), leaveTime: null });
      }

      // Send persistent chat history, polls & Q&A to joiner (Suggestions #8, #17)
      const chatHistory = roomChats.get(roomCode) || [];
      if (chatHistory.length > 0) {
        socket.emit('chat:history', { messages: chatHistory });
      }
      const polls = roomPolls.get(roomCode) || [];
      if (polls.length > 0) {
        socket.emit('polls:sync', { polls });
      }
      const questions = roomQuestions.get(roomCode) || [];
      if (questions.length > 0) {
        socket.emit('qa:sync', { questions });
      }

      // A. Standard event to joiner
      socket.emit('all-users', {
        users: existingUsers,
        startedAt: meta.startedAt,
        hostSocketId: meta.hostSocketId,
        isLocked: meta.isLocked,
        settings: meta.settings,
        activeRecorders: Array.from(meta.activeRecorders?.values() || []),
        myInfo: { isHost: meta.hostSocketId === socket.id || meta.coHostSocketIds?.has(socket.id) },
      });
      // B. Backward-compatible event to joiner
      socket.emit('room:peers', {
        peers: legacyPeers,
        startedAt: meta.startedAt,
        hostSocketId: meta.hostSocketId,
        settings: meta.settings,
      });

      // C. Broadcast to existing users in room
      const connData = {
        socketId: socket.id,
        userName,
        userId,
        isHost: meta.hostSocketId === socket.id,
        totalUsers: room.size,
      };
      socket.to(roomCode).emit('user-connected', connData);
      io.of('/').to(roomCode).emit('user-connected', connData);
      io.of('/call').to(roomCode).emit('user-connected', connData);

      // Backward-compatible
      socket.to(roomCode).emit('peer:joined', {
        user: { id: socket.id, name: userName, isHost: meta.hostSocketId === socket.id },
      });

      console.log(`[Join Room] ${userName} (${socket.id}) in '${roomCode}' (Host: ${meta.hostSocketId === socket.id ? 'YES' : 'NO'}). Total: ${room.size}`);

      if (typeof ackCallback === 'function') {
        ackCallback({
          ok: true,
          roomCode,
          totalUsers: room.size,
          startedAt: meta.startedAt,
          hostSocketId: meta.hostSocketId,
          settings: meta.settings,
          peerInfo: { isHost: meta.hostSocketId === socket.id },
        });
      }
    };

    socket.on('join-room', handleJoin);
    socket.on('room:join', handleJoin);
    socket.on('call:join', handleJoin);

    // ── 2. SDP OFFER ───────────────────────────────────────────────
    const handleOffer = (payload = {}) => {
      const targetId = payload.targetId || payload.to || payload.targetUserId || payload.targetSocketId;
      const offer = payload.offer || payload.sdp;
      if (!targetId || !offer) return;

      const offerData = { from: socket.id, offer };
      namespace.to(targetId).emit('offer', offerData);
      io.of('/').to(targetId).emit('offer', offerData);
      io.of('/call').to(targetId).emit('offer', offerData);

      // Backward-compatible
      const legacyOffer = { senderId: socket.id, sdp: offer };
      namespace.to(targetId).emit('peer:offer', legacyOffer);
      io.of('/').to(targetId).emit('peer:offer', legacyOffer);
      io.of('/call').to(targetId).emit('peer:offer', legacyOffer);
    };

    socket.on('offer', handleOffer);
    socket.on('call:offer', handleOffer);
    socket.on('signal:offer', handleOffer);
    socket.on('peer:offer', handleOffer);

    // ── 3. SDP ANSWER ──────────────────────────────────────────────
    const handleAnswer = (payload = {}) => {
      const targetId = payload.targetId || payload.to || payload.targetUserId || payload.targetSocketId;
      const answer = payload.answer || payload.sdp;
      if (!targetId || !answer) return;

      const answerData = { from: socket.id, answer };
      namespace.to(targetId).emit('answer', answerData);
      io.of('/').to(targetId).emit('answer', answerData);
      io.of('/call').to(targetId).emit('answer', answerData);

      // Backward-compatible
      const legacyAnswer = { senderId: socket.id, sdp: answer };
      namespace.to(targetId).emit('peer:answer', legacyAnswer);
      io.of('/').to(targetId).emit('peer:answer', legacyAnswer);
      io.of('/call').to(targetId).emit('peer:answer', legacyAnswer);
    };

    socket.on('answer', handleAnswer);
    socket.on('call:answer', handleAnswer);
    socket.on('signal:answer', handleAnswer);
    socket.on('peer:answer', handleAnswer);

    // ── 4. ICE CANDIDATE ───────────────────────────────────────────
    const handleIceCandidate = (payload = {}) => {
      const targetId = payload.targetId || payload.to || payload.targetUserId || payload.targetSocketId;
      const candidate = payload.candidate;
      if (!targetId || !candidate) return;

      const iceData = { from: socket.id, candidate };
      namespace.to(targetId).emit('ice-candidate', iceData);
      io.of('/').to(targetId).emit('ice-candidate', iceData);
      io.of('/call').to(targetId).emit('ice-candidate', iceData);

      // Backward-compatible
      const legacyIce = { senderId: socket.id, candidate };
      namespace.to(targetId).emit('peer:ice-candidate', legacyIce);
      io.of('/').to(targetId).emit('peer:ice-candidate', legacyIce);
      io.of('/call').to(targetId).emit('peer:ice-candidate', legacyIce);
    };

    socket.on('ice-candidate', handleIceCandidate);
    socket.on('call:ice-candidate', handleIceCandidate);
    socket.on('signal:ice-candidate', handleIceCandidate);
    socket.on('peer:ice-candidate', handleIceCandidate);

    // ── 5. MEDIA TOGGLES ───────────────────────────────────────────
    socket.on('toggle-audio', ({ enabled }) => {
      const meta = socketMeta.get(socket.id);
      if (!meta) return;
      const room = rooms.get(meta.roomCode);
      if (room && room.has(socket.id)) {
        room.get(socket.id).isMuted = !enabled;
      }
      const audioEvent = { socketId: socket.id, enabled };
      socket.to(meta.roomCode).emit('peer:toggle-audio', audioEvent);
      socket.to(meta.roomCode).emit('toggle-audio', audioEvent);
      socket.to(meta.roomCode).emit('peer:media-toggle', {
        userId: socket.id,
        isMuted: !enabled,
        isCameraOff: room ? room.get(socket.id)?.isCameraOff : false,
      });
    });

    socket.on('toggle-video', ({ enabled }) => {
      const meta = socketMeta.get(socket.id);
      if (!meta) return;
      const room = rooms.get(meta.roomCode);
      if (room && room.has(socket.id)) {
        room.get(socket.id).isCameraOff = !enabled;
      }
      const videoEvent = { socketId: socket.id, enabled };
      socket.to(meta.roomCode).emit('peer:toggle-video', videoEvent);
      socket.to(meta.roomCode).emit('toggle-video', videoEvent);
      socket.to(meta.roomCode).emit('peer:media-toggle', {
        userId: socket.id,
        isMuted: room ? room.get(socket.id)?.isMuted : false,
        isCameraOff: !enabled,
      });
    });

    // Hand raise
    const handleHandRaise = (payload = {}) => {
      const meta = socketMeta.get(socket.id);
      const roomCode = meta?.roomCode || payload.roomId || payload.roomCode;
      if (!roomCode) return;

      const isHandRaised =
        typeof payload.isHandRaised === 'boolean'
          ? payload.isHandRaised
          : typeof payload.enabled === 'boolean'
          ? payload.enabled
          : typeof payload.raised === 'boolean'
          ? payload.raised
          : true;

      const room = rooms.get(roomCode);
      if (room && room.has(socket.id)) {
        room.get(socket.id).isHandRaised = isHandRaised;
      }

      const eventData = {
        userId: meta?.userId || payload.userId || socket.id,
        socketId: socket.id,
        id: socket.id,
        isHandRaised,
        enabled: isHandRaised,
      };

      socket.to(roomCode).emit('peer:hand-raise', eventData);
      socket.to(roomCode).emit('hand-raise', eventData);
      io.of('/').to(roomCode).emit('peer:hand-raise', eventData);
      io.of('/').to(roomCode).emit('hand-raise', eventData);
      io.of('/call').to(roomCode).emit('peer:hand-raise', eventData);
      io.of('/call').to(roomCode).emit('hand-raise', eventData);
    };

    socket.on('peer:hand-raise', handleHandRaise);
    socket.on('hand-raise', handleHandRaise);
    socket.on('raise-hand', handleHandRaise);

    // Name change
    const handleNameChange = (payload = {}) => {
      const newName = (payload.userName || payload.name || '').trim();
      if (!newName) return;
      const meta = socketMeta.get(socket.id);
      if (!meta) return;

      meta.userName = newName;
      const room = rooms.get(meta.roomCode);
      if (room && room.has(socket.id)) {
        room.get(socket.id).userName = newName;
      }

      const eventData = {
        userId: meta.userId || socket.id,
        socketId: socket.id,
        id: socket.id,
        userName: newName,
        name: newName,
      };

      socket.to(meta.roomCode).emit('peer:name-change', eventData);
      socket.to(meta.roomCode).emit('change-name', eventData);
      console.log(`[Name Change] ${socket.id} changed name to '${newName}' in '${meta.roomCode}'`);
    };

    socket.on('change-name', handleNameChange);
    socket.on('peer:name-change', handleNameChange);
    socket.on('user:update-name', handleNameChange);

    // ── 6. HOST CONTROL EVENTS ─────────────────────────────────────
    // Host or Co-Host can mute a specific participant
    socket.on('host:mute-user', (payload) => {
      const { targetId, roomId } = payload || {};
      const roomCode = (roomId || (socketMeta.get(socket.id)?.roomCode) || '').toUpperCase();
      if (!roomCode || !targetId) return;
      const meta = roomMeta.get(roomCode);
      if (meta && !isRoomAdmin(meta, socket.id)) return;
      const room = rooms.get(roomCode);
      if (!room) return;
      let matchedSid = targetId;
      let matchedUserId = targetId;
      for (const [sid, p] of room.entries()) {
        if (sid === targetId || p.userId === targetId || p.socketId === targetId) {
          p.isMuted = true;
          matchedSid = sid;
          matchedUserId = p.userId || targetId;
          break;
        }
      }
      const muteData = {
        socketId: matchedSid,
        targetId: matchedSid,
        userId: matchedUserId,
        id: matchedSid,
        enabled: false,
        isMuted: true,
      };
      const targetSocket = io.of('/').sockets.get(matchedSid) || io.of('/call').sockets.get(matchedSid);
      if (targetSocket) {
        targetSocket.emit('host:mute-user', muteData);
      }
      namespace.to(roomCode).emit('host:mute-user', muteData);
      namespace.to(roomCode).emit('peer:toggle-audio', muteData);
      namespace.to(roomCode).emit('toggle-audio', muteData);
      namespace.to(roomCode).emit('peer:media-toggle', {
        userId: matchedUserId,
        socketId: matchedSid,
        isMuted: true,
        isCameraOff: false,
      });

      io.of('/').to(roomCode).emit('host:mute-user', muteData);
      io.of('/').to(roomCode).emit('peer:toggle-audio', muteData);
      io.of('/').to(roomCode).emit('toggle-audio', muteData);
      io.of('/').to(roomCode).emit('peer:media-toggle', {
        userId: matchedUserId,
        socketId: matchedSid,
        isMuted: true,
        isCameraOff: false,
      });

      io.of('/call').to(roomCode).emit('host:mute-user', muteData);
      io.of('/call').to(roomCode).emit('peer:toggle-audio', muteData);
      io.of('/call').to(roomCode).emit('toggle-audio', muteData);
      io.of('/call').to(roomCode).emit('peer:media-toggle', {
        userId: matchedUserId,
        socketId: matchedSid,
        isMuted: true,
        isCameraOff: false,
      });
      console.log(`[Host Control] Host ${socket.id} muted participant ${matchedSid} in '${roomCode}'`);
    });

    // Host or Co-Host can mute everyone (Supports both 'mute-all' and 'host:mute-all')
    const handleMuteAll = (payload = {}) => {
      const { roomId } = payload || {};
      const roomCode = (roomId || (socketMeta.get(socket.id)?.roomCode) || '').toUpperCase();
      if (!roomCode) return;
      const meta = roomMeta.get(roomCode);
      if (meta && !isRoomAdmin(meta, socket.id)) return;
      const room = rooms.get(roomCode);
      if (!room) return;

      for (const [sid, p] of room.entries()) {
        if (sid !== socket.id) {
          p.isMuted = true;
        }
      }

      const muteAllPayload = { hostSocketId: socket.id, roomCode };
      // Broadcast force-mute and host:mute-all across namespaces
      namespace.to(roomCode).emit('force-mute', muteAllPayload);
      io.of('/').to(roomCode).emit('force-mute', muteAllPayload);
      io.of('/call').to(roomCode).emit('force-mute', muteAllPayload);

      namespace.to(roomCode).emit('host:mute-all', muteAllPayload);
      io.of('/').to(roomCode).emit('host:mute-all', muteAllPayload);
      io.of('/call').to(roomCode).emit('host:mute-all', muteAllPayload);

      // Explicitly broadcast toggle-audio for every muted participant so UI badges immediately update
      for (const [sid, p] of room.entries()) {
        if (sid !== socket.id) {
          const muteData = {
            socketId: sid,
            userId: p.userId,
            id: sid,
            enabled: false,
            isMuted: true,
          };
          namespace.to(roomCode).emit('peer:toggle-audio', muteData);
          namespace.to(roomCode).emit('toggle-audio', muteData);
          namespace.to(roomCode).emit('peer:media-toggle', {
            userId: p.userId || sid,
            socketId: sid,
            isMuted: true,
            isCameraOff: p.isCameraOff || false,
          });

          io.of('/').to(roomCode).emit('peer:toggle-audio', muteData);
          io.of('/').to(roomCode).emit('toggle-audio', muteData);
          io.of('/').to(roomCode).emit('peer:media-toggle', {
            userId: p.userId || sid,
            socketId: sid,
            isMuted: true,
            isCameraOff: p.isCameraOff || false,
          });

          io.of('/call').to(roomCode).emit('peer:toggle-audio', muteData);
          io.of('/call').to(roomCode).emit('toggle-audio', muteData);
          io.of('/call').to(roomCode).emit('peer:media-toggle', {
            userId: p.userId || sid,
            socketId: sid,
            isMuted: true,
            isCameraOff: p.isCameraOff || false,
          });
        }
      }
      console.log(`[Host Control] Host ${socket.id} muted all participants in '${roomCode}'`);
    };

    socket.on('mute-all', handleMuteAll);
    socket.on('host:mute-all', handleMuteAll);

    // Host can stop a participant's screen share
    socket.on('host:stop-screenshare', (payload) => {
      const { targetId, roomId } = payload || {};
      const roomCode = roomId || (socketMeta.get(socket.id)?.roomCode);
      if (!roomCode || !targetId) return;
      socket.to(roomCode).emit('peer:toggle-screen-share', {
        socketId: targetId,
        enabled: false,
        isScreenSharing: false,
      });
    });

    // Host or Co-Host can remove a participant
    socket.on('host:remove-user', (payload) => {
      const { targetId, roomId } = payload || {};
      const roomCode = (roomId || (socketMeta.get(socket.id)?.roomCode) || '').toUpperCase();
      if (!roomCode || !targetId) return;
      const meta = roomMeta.get(roomCode);
      if (meta && !isRoomAdmin(meta, socket.id)) return;
      const room = rooms.get(roomCode);
      if (!room) return;
      let targetSid = null;
      let targetUserId = targetId;
      for (const [sid, p] of room.entries()) {
        if (sid === targetId || p.userId === targetId || p.socketId === targetId) {
          targetSid = sid;
          targetUserId = p.userId || targetId;
          break;
        }
      }
      if (targetSid) {
        room.delete(targetSid);
        socketMeta.delete(targetSid);
        if (meta) {
          if (!meta.kickedUsers) meta.kickedUsers = new Set();
          meta.kickedUsers.add(targetUserId);
          meta.kickedUsers.add(targetSid);
        }
        const targetSocket = io.of('/').sockets.get(targetSid) || io.of('/call').sockets.get(targetSid);
        if (targetSocket) {
          targetSocket.emit('host-remove', { roomCode });
          targetSocket.leave(roomCode);
        }
        const dcEvent = {
          socketId: targetSid,
          userId: targetUserId,
          userName: '',
          remainingCount: room.size,
        };
        namespace.to(roomCode).emit('peer:left', dcEvent);
        io.of('/').to(roomCode).emit('peer:left', dcEvent);
        io.of('/call').to(roomCode).emit('peer:left', dcEvent);
        io.of('/').to(roomCode).emit('user-left', dcEvent);
        io.of('/call').to(roomCode).emit('user-left', dcEvent);
        io.of('/').to(roomCode).emit('user-disconnected', dcEvent);
        io.of('/call').to(roomCode).emit('user-disconnected', dcEvent);
        io.of('/').to(roomCode).emit('participant-left', dcEvent);
        io.of('/call').to(roomCode).emit('participant-left', dcEvent);
        if (room.size === 0) {
          rooms.delete(roomCode);
        }
        console.log(`[Host Control] Host ${socket.id} removed ${targetSid} (${targetUserId}) from '${roomCode}'`);
      }
    });

    // Host or Co-Host can update meeting permissions (Supports both 'update-host-controls' and 'host:settings-update')
    const handleUpdateHostControls = (payload = {}) => {
      const { settings, roomId } = payload || {};
      const roomCode = (roomId || (socketMeta.get(socket.id)?.roomCode) || '').toUpperCase();
      if (!roomCode) return;
      const meta = roomMeta.get(roomCode);
      if (meta && !isRoomAdmin(meta, socket.id)) return;
      const rawSettings = settings || payload || {};

      const allowMic = typeof rawSettings.allowMic === 'boolean'
        ? rawSettings.allowMic
        : (typeof rawSettings.allowUnmute === 'boolean' ? rawSettings.allowUnmute : true);
      const allowVideo = typeof rawSettings.allowVideo === 'boolean'
        ? rawSettings.allowVideo
        : (typeof rawSettings.allowCamera === 'boolean' ? rawSettings.allowCamera : true);
      const allowScreenShare = typeof rawSettings.allowScreenShare === 'boolean'
        ? rawSettings.allowScreenShare
        : true;
      const allowChat = typeof rawSettings.allowChat === 'boolean'
        ? rawSettings.allowChat
        : true;
      const allowRecording = typeof rawSettings.allowRecording === 'boolean'
        ? rawSettings.allowRecording
        : false;
      const waitingRoom = typeof rawSettings.waitingRoom === 'boolean'
        ? rawSettings.waitingRoom
        : (typeof rawSettings.requireApprovalToJoin === 'boolean' ? rawSettings.requireApprovalToJoin : true);

      const normalizedSettings = {
        allowScreenShare,
        allowChat,
        allowMic,
        allowUnmute: allowMic,
        allowVideo,
        allowCamera: allowVideo,
        allowRecording,
        waitingRoom,
        requireApprovalToJoin: waitingRoom,
      };

      if (meta) {
        meta.requireApprovalToJoin = waitingRoom;
        meta.allowRecording = allowRecording;
        meta.settings = normalizedSettings;
      }

      // Broadcast across all namespaces and event aliases
      namespace.to(roomCode).emit('host-controls-updated', { settings: normalizedSettings });
      io.of('/').to(roomCode).emit('host-controls-updated', { settings: normalizedSettings });
      io.of('/call').to(roomCode).emit('host-controls-updated', { settings: normalizedSettings });

      namespace.to(roomCode).emit('peer:host-settings', { settings: normalizedSettings });
      io.of('/').to(roomCode).emit('peer:host-settings', { settings: normalizedSettings });
      io.of('/call').to(roomCode).emit('peer:host-settings', { settings: normalizedSettings });

      namespace.to(roomCode).emit('host:settings-update', { settings: normalizedSettings });
      io.of('/').to(roomCode).emit('host:settings-update', { settings: normalizedSettings });
      io.of('/call').to(roomCode).emit('host:settings-update', { settings: normalizedSettings });
      console.log(`[Host Control] Host ${socket.id} updated controls in '${roomCode}':`, normalizedSettings);
    };

    socket.on('update-host-controls', handleUpdateHostControls);
    socket.on('host:settings-update', handleUpdateHostControls);
    socket.on('peer:host-settings', handleUpdateHostControls);

    // ── Recording Status Broadcast (BUG-19) ────────────────────────
    socket.on('recording:start', (payload = {}, ack) => {
      const sMeta = socketMeta.get(socket.id);
      const roomCode = (payload.roomId || sMeta?.roomCode || '').toUpperCase();
      if (!roomCode) return;
      const meta = roomMeta.get(roomCode);
      const isHost = meta?.hostSocketId === socket.id;
      const allowed = isHost || Boolean(meta?.allowRecording || meta?.settings?.allowRecording);
      if (!allowed) {
        if (typeof ack === 'function') ack({ ok: false, error: 'Recording is only allowed when permitted by the host.' });
        return;
      }
      if (meta) {
        if (!meta.activeRecorders) meta.activeRecorders = new Map();
        meta.activeRecorders.set(socket.id, {
          socketId: socket.id,
          userName: sMeta?.userName || 'Participant',
          recordingType: payload.recordingType || 'audio',
        });
      }
      const recPayload = {
        isRecording: true,
        recorderSocketId: socket.id,
        recorderName: sMeta?.userName || 'Participant',
        recordingType: payload.recordingType || 'audio',
        activeRecorders: Array.from(meta?.activeRecorders?.values() || []),
      };
      io.of('/').to(roomCode).emit('recording-status', recPayload);
      io.of('/call').to(roomCode).emit('recording-status', recPayload);
      if (typeof ack === 'function') ack({ ok: true });
    });

    socket.on('recording:stop', (payload = {}) => {
      const sMeta = socketMeta.get(socket.id);
      const roomCode = (payload.roomId || sMeta?.roomCode || '').toUpperCase();
      if (!roomCode) return;
      const meta = roomMeta.get(roomCode);
      if (meta?.activeRecorders) {
        meta.activeRecorders.delete(socket.id);
      }
      const activeList = Array.from(meta?.activeRecorders?.values() || []);
      const recPayload = {
        isRecording: activeList.length > 0,
        recorderSocketId: socket.id,
        recorderName: sMeta?.userName || 'Participant',
        activeRecorders: activeList,
      };
      io.of('/').to(roomCode).emit('recording-status', recPayload);
      io.of('/call').to(roomCode).emit('recording-status', recPayload);
    });

    // Host or Co-Host admits a participant waiting in waiting room
    socket.on('host:admit-entry', (payload = {}) => {
      const { targetId, roomId } = payload;
      const roomCode = (roomId || (socketMeta.get(socket.id)?.roomCode) || '').toUpperCase();
      if (!roomCode || !targetId) return;

      const meta = roomMeta.get(roomCode);
      if (meta && !isRoomAdmin(meta, socket.id)) return;
      if (meta && meta.pendingKnocks?.has(targetId)) {
        const knock = meta.pendingKnocks.get(targetId);
        if (knock?.userId && meta.kickedUsers) meta.kickedUsers.delete(knock.userId);
        meta.pendingKnocks.delete(targetId);
      }
      if (meta?.kickedUsers) meta.kickedUsers.delete(targetId);

      const targetSocket = io.of('/').sockets.get(targetId) || io.of('/call').sockets.get(targetId);
      if (targetSocket) {
        console.log(`[Waiting Room] Host admitted ${targetId} into '${roomCode}'`);
        targetSocket.emit('room:admitted', { roomCode });
      }
    });

    // Host or Co-Host denies a participant waiting in waiting room
    socket.on('host:deny-entry', (payload = {}) => {
      const { targetId, roomId } = payload;
      const roomCode = (roomId || (socketMeta.get(socket.id)?.roomCode) || '').toUpperCase();
      if (!roomCode || !targetId) return;

      const meta = roomMeta.get(roomCode);
      if (meta && !isRoomAdmin(meta, socket.id)) return;
      if (meta && meta.pendingKnocks?.has(targetId)) {
        meta.pendingKnocks.delete(targetId);
      }

      const targetSocket = io.of('/').sockets.get(targetId) || io.of('/call').sockets.get(targetId);
      if (targetSocket) {
        console.log(`[Waiting Room] Host denied entry for ${targetId} into '${roomCode}'`);
        targetSocket.emit('room:denied', { roomCode });
      }
    });

    // ── Host Transfer (Make another participant Host) ──────────────
    socket.on('make-host', (payload = {}, ackCallback) => {
      const targetSocketId = payload.targetSocketId || payload.targetId;
      const meta = socketMeta.get(socket.id);
      if (!meta) return;
      const rMeta = roomMeta.get(meta.roomCode);
      if (!rMeta || rMeta.hostSocketId !== socket.id) {
        if (typeof ackCallback === 'function') {
          ackCallback({ ok: false, error: 'Only current host can transfer host role' });
        }
        return;
      }
      const room = rooms.get(meta.roomCode);
      if (!room || !room.has(targetSocketId)) {
        if (typeof ackCallback === 'function') {
          ackCallback({ ok: false, error: 'Target participant not found in room' });
        }
        return;
      }
      rMeta.hostSocketId = targetSocketId;
      const targetUser = room.get(targetSocketId);
      const hostChangedData = {
        newHost: {
          socketId: targetSocketId,
          userId: targetUser.userId,
          userName: targetUser.userName,
        },
        previousHostSocketId: socket.id,
        roomCode: meta.roomCode,
      };
      namespace.to(meta.roomCode).emit('host-changed', hostChangedData);
      io.of('/').to(meta.roomCode).emit('host-changed', hostChangedData);
      io.of('/call').to(meta.roomCode).emit('host-changed', hostChangedData);
      if (typeof ackCallback === 'function') {
        ackCallback({ ok: true, newHostSocketId: targetSocketId });
      }
      console.log(`[Host Transfer] ${socket.id} transferred host to ${targetUser.userName} (${targetSocketId}) in '${meta.roomCode}'`);
    });

    // ── Co-Host Assignment (Suggestion #1) ──────────────────────────
    socket.on('make-cohost', (payload = {}) => {
      const targetSocketId = payload.targetSocketId || payload.targetId;
      const meta = socketMeta.get(socket.id);
      if (!meta || !targetSocketId) return;
      const rMeta = roomMeta.get(meta.roomCode);
      if (!rMeta || rMeta.hostSocketId !== socket.id) return;
      if (!rMeta.coHostSocketIds) rMeta.coHostSocketIds = new Set();
      rMeta.coHostSocketIds.add(targetSocketId);
      const targetSocket = io.of('/').sockets.get(targetSocketId) || io.of('/call').sockets.get(targetSocketId);
      if (targetSocket) {
        targetSocket.emit('host:cohost-granted', { roomCode: meta.roomCode });
      }
      io.of('/').to(meta.roomCode).emit('peer:cohost-updated', { socketId: targetSocketId, isCoHost: true });
      io.of('/call').to(meta.roomCode).emit('peer:cohost-updated', { socketId: targetSocketId, isCoHost: true });
    });

    // ── Lock / Unlock Meeting & Room Link Controls (#22, #26) ───────
    socket.on('host:lock-room', (payload = {}) => {
      const meta = socketMeta.get(socket.id);
      const roomCode = (payload.roomId || meta?.roomCode || '').toUpperCase();
      if (!roomCode) return;
      const rMeta = roomMeta.get(roomCode);
      if (!rMeta || (rMeta.hostSocketId !== socket.id && !rMeta.coHostSocketIds?.has(socket.id))) return;
      rMeta.isLocked = Boolean(payload.locked);
      io.of('/').to(roomCode).emit('room:lock-changed', { isLocked: rMeta.isLocked });
      io.of('/call').to(roomCode).emit('room:lock-changed', { isLocked: rMeta.isLocked });
    });

    socket.on('host:link-settings', (payload = {}) => {
      const meta = socketMeta.get(socket.id);
      const roomCode = (payload.roomId || meta?.roomCode || '').toUpperCase();
      if (!roomCode) return;
      const rMeta = roomMeta.get(roomCode);
      if (!rMeta || (rMeta.hostSocketId !== socket.id && !rMeta.coHostSocketIds?.has(socket.id))) return;
      if (typeof payload.expiresInMinutes === 'number') {
        rMeta.linkExpiresAt = payload.expiresInMinutes > 0 ? Date.now() + payload.expiresInMinutes * 60000 : null;
      }
      if (typeof payload.oneTimeLink === 'boolean') {
        rMeta.oneTimeLink = payload.oneTimeLink;
        rMeta.oneTimeUsed = false;
      }
      io.of('/').to(roomCode).emit('room:link-settings-updated', {
        linkExpiresAt: rMeta.linkExpiresAt,
        oneTimeLink: rMeta.oneTimeLink,
      });
      io.of('/call').to(roomCode).emit('room:link-settings-updated', {
        linkExpiresAt: rMeta.linkExpiresAt,
        oneTimeLink: rMeta.oneTimeLink,
      });
    });

    // ── Persistent Chat & File Sharing (#17) ────────────────────────
    socket.on('chat:message', (payload = {}) => {
      const meta = socketMeta.get(socket.id);
      const roomCode = (payload.roomId || meta?.roomCode || '').toUpperCase();
      if (!roomCode || !payload.message) return;
      if (!roomChats.has(roomCode)) roomChats.set(roomCode, []);
      const list = roomChats.get(roomCode);
      list.push(payload.message);
      if (list.length > 200) list.shift();
      socket.to(roomCode).emit('chat:message', payload.message);
    });

    // ── Polls & Q&A (#8) ────────────────────────────────────────────
    socket.on('poll:create', (payload = {}) => {
      const meta = socketMeta.get(socket.id);
      const roomCode = (payload.roomId || meta?.roomCode || '').toUpperCase();
      if (!roomCode || !payload.question || !Array.isArray(payload.options)) return;
      if (!roomPolls.has(roomCode)) roomPolls.set(roomCode, []);
      const poll = {
        id: `poll_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        question: String(payload.question).slice(0, 200),
        options: payload.options.map((text, idx) => ({ id: `opt_${idx}`, text: String(text).slice(0, 100), votes: [] })),
        createdBy: meta?.userName || 'Host',
        createdAt: Date.now(),
      };
      roomPolls.get(roomCode).push(poll);
      io.of('/').to(roomCode).emit('polls:sync', { polls: roomPolls.get(roomCode) });
      io.of('/call').to(roomCode).emit('polls:sync', { polls: roomPolls.get(roomCode) });
    });

    socket.on('poll:vote', (payload = {}) => {
      const meta = socketMeta.get(socket.id);
      const roomCode = (payload.roomId || meta?.roomCode || '').toUpperCase();
      if (!roomCode || !payload.pollId || !payload.optionId) return;
      const polls = roomPolls.get(roomCode) || [];
      const poll = polls.find((p) => p.id === payload.pollId);
      if (!poll) return;
      const voterId = meta?.userId || socket.id;
      poll.options.forEach((opt) => {
        opt.votes = opt.votes.filter((v) => v !== voterId);
        if (opt.id === payload.optionId) opt.votes.push(voterId);
      });
      io.of('/').to(roomCode).emit('polls:sync', { polls });
      io.of('/call').to(roomCode).emit('polls:sync', { polls });
    });

    socket.on('qa:ask', (payload = {}) => {
      const meta = socketMeta.get(socket.id);
      const roomCode = (payload.roomId || meta?.roomCode || '').toUpperCase();
      if (!roomCode || !payload.text) return;
      if (!roomQuestions.has(roomCode)) roomQuestions.set(roomCode, []);
      const q = {
        id: `qa_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        text: String(payload.text).slice(0, 300),
        author: meta?.userName || 'Participant',
        upvotes: [],
        createdAt: Date.now(),
      };
      roomQuestions.get(roomCode).push(q);
      io.of('/').to(roomCode).emit('qa:sync', { questions: roomQuestions.get(roomCode) });
      io.of('/call').to(roomCode).emit('qa:sync', { questions: roomQuestions.get(roomCode) });
    });

    socket.on('qa:upvote', (payload = {}) => {
      const meta = socketMeta.get(socket.id);
      const roomCode = (payload.roomId || meta?.roomCode || '').toUpperCase();
      if (!roomCode || !payload.questionId) return;
      const questions = roomQuestions.get(roomCode) || [];
      const q = questions.find((item) => item.id === payload.questionId);
      if (!q) return;
      const voterId = meta?.userId || socket.id;
      if (q.upvotes.includes(voterId)) {
        q.upvotes = q.upvotes.filter((id) => id !== voterId);
      } else {
        q.upvotes.push(voterId);
      }
      io.of('/').to(roomCode).emit('qa:sync', { questions });
      io.of('/call').to(roomCode).emit('qa:sync', { questions });
    });

    // ── Breakout Rooms (#7) ─────────────────────────────────────────
    socket.on('breakout:open', (payload = {}) => {
      const meta = socketMeta.get(socket.id);
      const roomCode = (payload.roomId || meta?.roomCode || '').toUpperCase();
      if (!roomCode || !Array.isArray(payload.assignments)) return;
      const rMeta = roomMeta.get(roomCode);
      if (rMeta && !isRoomAdmin(rMeta, socket.id)) return;
      for (const assign of payload.assignments) {
        const targetSocket = io.of('/').sockets.get(assign.socketId) || io.of('/call').sockets.get(assign.socketId);
        if (targetSocket) {
          targetSocket.emit('breakout:assigned', {
            mainRoomCode: roomCode,
            breakoutRoomCode: assign.breakoutRoomCode,
            roomName: assign.roomName,
          });
        }
      }
    });

    socket.on('breakout:close', (payload = {}) => {
      const meta = socketMeta.get(socket.id);
      const roomCode = (payload.mainRoomCode || payload.roomId || meta?.roomCode || '').toUpperCase();
      if (!roomCode) return;
      const rMeta = roomMeta.get(roomCode);
      if (rMeta && !isRoomAdmin(rMeta, socket.id)) return;
      io.of('/').emit('breakout:return', { mainRoomCode: roomCode });
      io.of('/call').emit('breakout:return', { mainRoomCode: roomCode });
    });

    // ── Shared Whiteboard (#10) ─────────────────────────────────────
    socket.on('whiteboard:draw', (payload = {}) => {
      const meta = socketMeta.get(socket.id);
      const roomCode = (payload.roomId || meta?.roomCode || '').toUpperCase();
      if (!roomCode) return;
      socket.to(roomCode).emit('whiteboard:draw', payload);
    });

    socket.on('whiteboard:clear', (payload = {}) => {
      const meta = socketMeta.get(socket.id);
      const roomCode = (payload.roomId || meta?.roomCode || '').toUpperCase();
      if (!roomCode) return;
      socket.to(roomCode).emit('whiteboard:clear', payload);
    });

    // ── Live Captions (#9, #18) ─────────────────────────────────────
    socket.on('caption:line', (payload = {}) => {
      const meta = socketMeta.get(socket.id);
      const roomCode = (payload.roomId || meta?.roomCode || '').toUpperCase();
      if (!roomCode || !payload.text) return;
      socket.to(roomCode).emit('caption:line', {
        socketId: socket.id,
        userName: meta?.userName || payload.userName || 'Speaker',
        text: payload.text,
        lang: payload.lang || 'en-IN',
        ts: Date.now(),
      });
    });

    // ── Recording Consent (#21) ─────────────────────────────────────
    socket.on('recording:consent-response', (payload = {}) => {
      const meta = socketMeta.get(socket.id);
      const roomCode = (payload.roomId || meta?.roomCode || '').toUpperCase();
      if (!roomCode) return;
      socket.to(roomCode).emit('recording:consent-response', {
        socketId: socket.id,
        userId: meta?.userId || socket.id,
        userName: meta?.userName || 'Participant',
        accepted: Boolean(payload.accepted),
      });
    });

    // ── 7. LEAVE / DISCONNECT (Smooth 25s Grace Period + Ghost Cleanup) ──
    const finalizeLeave = (sid, roomCode, userName, userId) => {
      const room = rooms.get(roomCode);
      if (room) {
        room.delete(sid);
        const remainingCount = room.size;

        // Update attendance leaveTime
        const attList = roomAttendance.get(roomCode);
        if (attList) {
          const rec = attList.find((a) => a.userId === userId && !a.leaveTime);
          if (rec) rec.leaveTime = Date.now();
        }

        const dcEvent = {
          socketId: sid,
          userId: userId || sid,
          userName,
          remainingCount,
        };

        namespace.to(roomCode).emit('user-disconnected', dcEvent);
        io.of('/').to(roomCode).emit('user-disconnected', dcEvent);
        io.of('/call').to(roomCode).emit('user-disconnected', dcEvent);
        io.of('/').to(roomCode).emit('user-left', dcEvent);
        io.of('/call').to(roomCode).emit('user-left', dcEvent);
        io.of('/').to(roomCode).emit('peer:left', { userId: userId || sid, socketId: sid });
        io.of('/call').to(roomCode).emit('peer:left', { userId: userId || sid, socketId: sid });
        io.of('/').to(roomCode).emit('participant-left', dcEvent);
        io.of('/call').to(roomCode).emit('participant-left', dcEvent);

        if (room.size === 0) {
          rooms.delete(roomCode);
        }
      }

      const rMeta = roomMeta.get(roomCode);
      if (rMeta && rMeta.hostSocketId === sid) {
        if (room && room.size > 0) {
          const nextPeer = Array.from(room.values())[0];
          rMeta.hostSocketId = nextPeer.socketId;
          const hostChangedData = {
            newHost: {
              socketId: nextPeer.socketId,
              userId: nextPeer.userId,
              userName: nextPeer.userName,
            },
            previousHostSocketId: sid,
            roomCode,
          };
          namespace.to(roomCode).emit('host-changed', hostChangedData);
          io.of('/').to(roomCode).emit('host-changed', hostChangedData);
          io.of('/call').to(roomCode).emit('host-changed', hostChangedData);
        } else {
          rMeta.hostSocketId = null;
        }

        if (rMeta.pendingKnocks) {
          for (const [waitingSid] of rMeta.pendingKnocks.entries()) {
            const targetSocket = io.of('/').sockets.get(waitingSid) || io.of('/call').sockets.get(waitingSid);
            if (targetSocket) targetSocket.emit('room:admitted', { roomCode });
          }
          rMeta.pendingKnocks.clear();
        }
      }

      socketMeta.delete(sid);
    };

    const handleExplicitLeave = () => {
      const meta = socketMeta.get(socket.id);
      if (!meta) return;
      const graceKey = `${meta.roomCode}:${meta.userId}`;
      if (graceTimers.has(graceKey)) {
        clearTimeout(graceTimers.get(graceKey));
        graceTimers.delete(graceKey);
      }
      finalizeLeave(socket.id, meta.roomCode, meta.userName, meta.userId);
    };

    const handleUnexpectedDisconnect = () => {
      const meta = socketMeta.get(socket.id);
      if (!meta) return;
      const { roomCode, userName, userId } = meta;
      const graceKey = `${roomCode}:${userId}`;
      if (graceTimers.has(graceKey)) {
        clearTimeout(graceTimers.get(graceKey));
      }
      // Keep participant's tile & name for 25s so short network drops reconnect smoothly (#5)
      const sid = socket.id;
      const t = setTimeout(() => {
        graceTimers.delete(graceKey);
        finalizeLeave(sid, roomCode, userName, userId);
      }, 25000);
      graceTimers.set(graceKey, t);
    };

    socket.on('leave-room', handleExplicitLeave);
    socket.on('call:leave', handleExplicitLeave);
    socket.on('room:leave', handleExplicitLeave);
    socket.on('disconnect', handleUnexpectedDisconnect);
  });
}

// Support both root '/' and '/call' namespaces
registerSocketHandlers(io.of('/'));
registerSocketHandlers(io.of('/call'));

// Periodic Zombie Socket Reaper (Every 5 seconds)
// Purges any dropped or abruptly closed sockets that missed a disconnect event
setInterval(() => {
  for (const [roomCode, room] of rooms.entries()) {
    for (const [sid, p] of room.entries()) {
      const graceKey = `${roomCode}:${p.userId}`;
      if (graceTimers.has(graceKey)) continue;
      const liveSocket = io.of('/').sockets.get(sid) || io.of('/call').sockets.get(sid);
      if (!liveSocket || !liveSocket.connected) {
        room.delete(sid);
        socketMeta.delete(sid);
        const dcEvent = { socketId: sid, userId: p.userId, userName: p.userName, remainingCount: room.size };
        io.of('/').to(roomCode).emit('user-disconnected', dcEvent);
        io.of('/call').to(roomCode).emit('user-disconnected', dcEvent);
        io.of('/').to(roomCode).emit('user-left', dcEvent);
        io.of('/call').to(roomCode).emit('user-left', dcEvent);
      }
    }
    if (room.size === 0) {
      rooms.delete(roomCode);
    }
  }
}, 5000);

server.listen(PORT, () => {
  console.log(`\n🚀 GroupCall Multi-User Google Meet Signaling Server running on http://localhost:${PORT}`);
  console.log(`   Namespaces: '/' and '/call'`);
  console.log(`   REST Config: GET  /api/webrtc/config`);
  console.log(`   Rooms:       GET  /api/rooms`);
  console.log(`   Supports up to 50 concurrent Web and Mobile participants.\n`);
});
