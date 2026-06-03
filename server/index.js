/**
 * Real-Time Image Sync POC - Backend
 * Protocol matches frontend-websocket-guide.md + socket-disconnect-research.md
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const express = require('express');
const { Server } = require('socket.io');
const cors = require('cors');

const RECORDINGS_DIR = path.join(__dirname, '..', 'recordings');
if (!fs.existsSync(RECORDINGS_DIR)) fs.mkdirSync(RECORDINGS_DIR, { recursive: true });

const PORT = process.env.PORT || 3001;
const app = express();
const server = http.createServer(app);

const io = new Server(server, {
  cors: { origin: '*', methods: ['GET', 'POST'] },
  pingInterval: 10000,
  pingTimeout: 5000,
  path: '/ws/session',
});

app.use(cors());
app.use(express.json({ limit: '10mb' }));

// --- Users (email = userId for local POC) ---
const USERS = {
  evaluator1: { id: 'evaluator1', email: 'evaluator1', name: 'Evaluator One', role: 'evaluator', password: 'eval1' },
  evaluator2: { id: 'evaluator2', email: 'evaluator2', name: 'Evaluator Two', role: 'evaluator', password: 'eval2' },
  'shumailazulfiqar+emily@folio3.com': { id: 'evaluator-emily', email: 'shumailazulfiqar+emily@folio3.com', name: 'Emily', role: 'evaluator', password: 'Click@123' },
  client1: { id: 'client1', email: 'client1', name: 'Client One', role: 'patient', password: 'client1' },
  client2: { id: 'client2', email: 'client2', name: 'Client Two', role: 'patient', password: 'client2' },
  'EVAL-31968': { id: 'EVAL-31968', email: 'EVAL-31968', name: 'Patient 31968', role: 'patient', password: 'D8%Y33X&i;FO' },
};

// token -> userId (simple mock tokens)
const tokenToUserId = new Map();

function generateToken(userId) {
  const token = `tok_${userId}_${Date.now()}`;
  tokenToUserId.set(token, userId);
  return token;
}

function verifyToken(token) {
  const userId = tokenToUserId.get(token);
  return userId ? USERS[userId] : null;
}

// evaluatorId -> { sessionId, clientSocketId, clientId, imageIndex, currentImageId }
const evaluatorSessions = new Map();
// sessionId -> evaluatorId (reverse lookup)
const sessionToEvaluator = new Map();
// One segment per image per client
const storedSegmentsByKey = new Map();

let sessionCounter = 1000;

function makeSessionId() {
  return ++sessionCounter;
}

// --- Image dataset (mirrors src/constants/images.ts) ---
const IMAGE_BASE = 'https://picsum.photos/seed';
function getImageUrl(imageId) {
  return `${IMAGE_BASE}/img${imageId}/800/600`;
}

// --- REST: Auth ---
app.post('/api/v1/auth/login', (req, res) => {
  const { email, password, role } = req.body || {};
  const user = USERS[email];
  if (!user || user.password !== password) {
    return res.status(401).json({ statusCode: 401, message: 'Invalid credentials' });
  }
  if (role && role !== user.role && !(role === 'patient' && user.role === 'patient')) {
    return res.status(401).json({ statusCode: 401, message: 'Role mismatch' });
  }
  const token = generateToken(user.email);
  res.json({
    data: {
      access_token: token,
      refresh_token: null,
      user: { id: user.id, email: user.email, role: user.role, name: user.name },
    },
  });
});

// --- REST: Session navigation (evaluator only) ---
app.post('/api/v1/sessions/navigate', (req, res) => {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.replace('Bearer ', '');
  const user = verifyToken(token);
  if (!user || user.role !== 'evaluator') {
    return res.status(401).json({ statusCode: 401, message: 'Unauthorized' });
  }

  const { sessionId, action } = req.body || {};
  if (!action) return res.status(400).json({ statusCode: 400, message: 'action is required' });

  const evaluatorId = user.id;

  if (action === 'start') {
    const session = evaluatorSessions.get(evaluatorId);
    // Require a patient to be connected
    if (!session?.clientSocketId || !io.sockets.sockets.get(session.clientSocketId)?.connected) {
      return res.status(409).json({ statusCode: 409, message: 'Client is not connected. Cannot start session.' });
    }
    const newSessionId = makeSessionId();
    session.sessionId = newSessionId;
    session.imageIndex = 0;
    session.currentImageId = 1;
    sessionToEvaluator.set(newSessionId, evaluatorId);

    const payload = buildPayload('start', newSessionId, session.currentImageId);
    // Notify patient
    io.to(session.clientSocketId).emit('session:started', payload);
    // Notify evaluator's own socket too (optional confirmation)
    const evalSocket = findEvaluatorSocket(evaluatorId);
    if (evalSocket) evalSocket.emit('session:started', payload);

    return res.json({ data: payload });
  }

  if (action === 'next') {
    const evalSessionId = sessionId || findSessionIdForEvaluator(evaluatorId);
    const evalId = sessionToEvaluator.get(Number(evalSessionId)) || evaluatorId;
    const session = evaluatorSessions.get(evalId);
    if (!session) return res.status(404).json({ statusCode: 404, message: 'Session not found' });
    if (!session.clientSocketId || !io.sockets.sockets.get(session.clientSocketId)?.connected) {
      return res.status(409).json({ statusCode: 409, message: 'Client is not connected. Cannot advance.' });
    }
    session.imageIndex = (session.imageIndex || 0) + 1;
    session.currentImageId = session.imageIndex + 1;
    const payload = buildPayload('next', session.sessionId, session.currentImageId);
    io.to(session.clientSocketId).emit('session:next-image', payload);
    const evalSocket = findEvaluatorSocket(evalId);
    if (evalSocket) evalSocket.emit('session:next-image', payload);
    return res.json({ data: payload });
  }

  if (action === 'resume') {
    const evalSessionId = sessionId || findSessionIdForEvaluator(evaluatorId);
    const evalId = sessionToEvaluator.get(Number(evalSessionId)) || evaluatorId;
    const session = evaluatorSessions.get(evalId);
    if (!session) return res.status(404).json({ statusCode: 404, message: 'Session not found' });
    const payload = buildPayload('resume', session.sessionId, session.currentImageId || 1);
    if (session.clientSocketId) io.to(session.clientSocketId).emit('session:resumed', payload);
    return res.json({ data: payload });
  }

  if (action === 'end') {
    const evalSessionId = sessionId || findSessionIdForEvaluator(evaluatorId);
    const evalId = sessionToEvaluator.get(Number(evalSessionId)) || evaluatorId;
    const session = evaluatorSessions.get(evalId);
    if (!session) return res.status(404).json({ statusCode: 404, message: 'Session not found' });
    const payload = buildPayload('end', session.sessionId, null);
    if (session.clientSocketId) io.to(session.clientSocketId).emit('session:ended', payload);
    const evalSocket = findEvaluatorSocket(evalId);
    if (evalSocket) evalSocket.emit('session:ended', payload);
    sessionToEvaluator.delete(session.sessionId);
    session.sessionId = null;
    session.imageIndex = 0;
    session.currentImageId = null;
    return res.json({ data: payload });
  }

  return res.status(400).json({ statusCode: 400, message: `Unknown action: ${action}` });
});

// --- REST: Get image by ID ---
app.get('/api/v1/images/:id', (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!id || id < 1) return res.status(400).json({ error: 'Invalid image id' });
  res.json({ id, url: getImageUrl(id), signedUrl: getImageUrl(id) });
});

// --- REST: Segment upload (keep existing) ---
app.post('/api/session/segment', (req, res) => {
  const { sessionId, evaluatorId, clientId, imageIndex, signedUrl, audioBase64 } = req.body || {};
  if (signedUrl == null && !audioBase64) {
    return res.status(400).json({ error: 'signedUrl or audioBase64 required' });
  }
  const segment = { sessionId: sessionId || null, evaluatorId: evaluatorId || null, clientId: clientId || null, imageIndex: imageIndex != null ? imageIndex : null, signedUrl: signedUrl || null, audioBase64: audioBase64 || null, receivedAt: Date.now() };
  const key = `${segment.evaluatorId ?? 'e'}_${segment.clientId ?? 'c'}_${segment.imageIndex}`;
  const isUpdate = storedSegmentsByKey.has(key);
  storedSegmentsByKey.set(key, segment);
  if (segment.audioBase64) {
    try {
      const filename = `segment_image_${segment.imageIndex}_${segment.clientId || 'unknown'}.m4a`;
      fs.writeFileSync(path.join(RECORDINGS_DIR, filename), Buffer.from(segment.audioBase64, 'base64'));
      console.log('[segment] saved audio to', filename, isUpdate ? '(overwrite)' : '');
    } catch (err) {
      console.warn('[segment] failed to save audio file', err.message);
    }
  }
  res.json({ ok: true, segmentId: key });
});

app.get('/api/session/segments', (req, res) => {
  const segments = Array.from(storedSegmentsByKey.entries()).map(([key, s]) => ({ id: key, ...s, audioBase64: undefined }));
  res.json({ segments });
});

// --- Helpers ---
function buildPayload(action, sessionId, currentImageId) {
  const imageId = currentImageId || null;
  return {
    action,
    sessionStatus: action === 'end' ? 'COMPLETED' : 'IN_PROGRESS',
    postSessionStatus: null,
    sessionUuid: String(sessionId || ''),
    currentImageId: imageId,
    uploadSignedUrl: imageId ? getImageUrl(imageId) : null,
    audioKey: imageId ? `audio/session_${sessionId}/image_${imageId}.m4a` : null,
    totalImages: 25,
    processedImages: imageId ? imageId - 1 : 0,
    message: `Session ${action}`,
    imageDetails: imageId ? { id: imageId, description: `Image ${imageId}`, ageGroup: null, gender: null, race: null } : null,
    imageUrl: imageId ? getImageUrl(imageId) : null,
  };
}

function findEvaluatorSocket(evaluatorId) {
  for (const socket of io.sockets.sockets.values()) {
    if (socket.userId === evaluatorId && socket.role === 'evaluator') return socket;
  }
  return null;
}

function findSessionIdForEvaluator(evaluatorId) {
  return evaluatorSessions.get(evaluatorId)?.sessionId || null;
}

// --- Socket.IO: token auth + auto-room-join ---
io.use((socket, next) => {
  const token = socket.handshake.auth?.token;
  if (!token) return next(new Error('Authentication required'));
  const user = verifyToken(token);
  if (!user) return next(new Error('Invalid token'));
  socket.userId = user.id;
  socket.userEmail = user.email;
  socket.role = user.role;
  socket.userName = user.name;
  next();
});

io.on('connection', (socket) => {
  const { userId, role, userName } = socket;
  console.log(`[socket] connected: ${userId} (${role}) id=${socket.id}`);

  if (role === 'evaluator') {
    // Evaluator auto-joins their own room
    socket.join(`evaluator:${userId}`);

    // If a patient is already connected to this evaluator, notify evaluator
    const session = evaluatorSessions.get(userId);
    if (session?.clientSocketId && io.sockets.sockets.get(session.clientSocketId)?.connected) {
      socket.emit('presence:client-connected', { clientId: session.clientId });
    }

    // Handle unexpected evaluator disconnect → SESSION_PAUSED to patient
    socket.on('disconnect', (reason) => {
      console.log(`[socket] evaluator disconnected: ${userId}, reason: ${reason}`);
      const unexpectedReasons = ['transport close', 'transport error', 'ping timeout'];
      if (unexpectedReasons.includes(reason)) {
        const sess = evaluatorSessions.get(userId);
        if (sess?.clientSocketId) {
          io.to(sess.clientSocketId).emit('SESSION_PAUSED', {
            reason: 'evaluator_disconnected',
            sessionId: sess.sessionId,
          });
          console.log(`[socket] SESSION_PAUSED → patient ${sess.clientId}`);
        }
      }
    });

    // Optional fast-path: evaluator voluntarily backgrounded
    socket.on('EVALUATOR_BACKGROUNDED', ({ sessionId: sid }) => {
      const sess = evaluatorSessions.get(userId);
      if (sess?.clientSocketId) {
        io.to(sess.clientSocketId).emit('SESSION_PAUSED', { reason: 'evaluator_backgrounded', sessionId: sid });
      }
    });
  }

  if (role === 'patient') {
    // Patient auto-joins evaluator room based on which evaluator they belong to
    // For local POC: assign patient to first available evaluator's session, or use round-robin
    // Simple: patient joins their own room; evaluator is matched by server
    const assignedEvaluatorId = findEvaluatorForPatient(userId);

    if (assignedEvaluatorId) {
      socket.join(`evaluator:${assignedEvaluatorId}`);

      // Track client socket for evaluator session
      let session = evaluatorSessions.get(assignedEvaluatorId);
      if (!session) {
        session = { clientSocketId: null, clientId: null, sessionId: null, imageIndex: 0, currentImageId: null };
        evaluatorSessions.set(assignedEvaluatorId, session);
      }

      // Disconnect previous client if any (only one client per evaluator)
      if (session.clientSocketId && session.clientSocketId !== socket.id) {
        const prevSocket = io.sockets.sockets.get(session.clientSocketId);
        if (prevSocket?.connected) {
          prevSocket.emit('error', { message: 'Replaced by a new connection' });
          prevSocket.disconnect();
        }
      }

      session.clientSocketId = socket.id;
      session.clientId = userId;

      // Notify evaluator
      const evalSocket = findEvaluatorSocket(assignedEvaluatorId);
      if (evalSocket) {
        evalSocket.emit('presence:client-connected', { clientId: userId, clientName: userName });
      }
      console.log(`[socket] patient ${userId} → evaluator ${assignedEvaluatorId}`);

      socket.on('disconnect', (reason) => {
        console.log(`[socket] patient disconnected: ${userId}, reason: ${reason}`);
        const sess = evaluatorSessions.get(assignedEvaluatorId);
        if (sess && sess.clientSocketId === socket.id) {
          sess.clientSocketId = null;
          sess.clientId = null;
        }
        const evalSock = findEvaluatorSocket(assignedEvaluatorId);
        if (evalSock) evalSock.emit('presence:client-disconnected', { clientId: userId });
      });
    } else {
      console.warn(`[socket] no evaluator found for patient ${userId}`);
    }

    // Heartbeat
    socket.on('presence:heartbeat', () => {
      socket.emit('presence:heartbeat-ack', { ts: Date.now() });
    });
  }
});

// For local POC: map patients to evaluators
// client1/client2 → evaluator1; EVAL-31968 → evaluator-emily
const patientToEvaluator = {
  'client1': 'evaluator1',
  'client2': 'evaluator1',
  'EVAL-31968': 'evaluator-emily',
};

function findEvaluatorForPatient(patientId) {
  return patientToEvaluator[patientId] || 'evaluator1';
}

server.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
  console.log(`Socket.IO path: /ws/session`);
});
