# Real-Time Image Sync — Full Implementation Report

## Table of Contents

1. [Overview](#1-overview)
2. [Architecture](#2-architecture)
3. [Technology Stack](#3-technology-stack)
4. [Backend Implementation](#4-backend-implementation)
5. [Frontend Implementation](#5-frontend-implementation)
6. [Socket Protocol Reference](#6-socket-protocol-reference)
7. [Session Lifecycle](#7-session-lifecycle)
8. [Evaluator Disconnect & Resume Flow](#8-evaluator-disconnect--resume-flow)
9. [Known React Native Gotchas](#9-known-react-native-gotchas)
10. [Configuration](#10-configuration)
11. [Running the Project](#11-running-the-project)
12. [File Structure](#12-file-structure)

---

## 1. Overview

This POC demonstrates real-time image synchronization between two roles:

- **Evaluator** — controls which image is shown, starts/ends sessions, navigates images via REST
- **Patient (Client)** — receives image updates in real time via WebSocket

The evaluator drives session flow entirely through REST calls. The server simultaneously broadcasts the result to the patient via Socket.IO. The evaluator also maintains a socket connection so the server can detect if the evaluator's app is killed or backgrounded and notify the patient to pause.

---

## 2. Architecture

```
┌─────────────────────┐         REST (session nav)        ┌──────────────────────┐
│                     │ ──────────────────────────────→   │                      │
│   Evaluator App     │                                   │   Express Server     │
│   (React Native)    │ ←────────── Socket.IO ──────────→ │   (Node.js)          │
│                     │   presence / SESSION_PAUSED        │                      │
└─────────────────────┘                                   └──────────┬───────────┘
                                                                     │
                                                              Socket.IO events
                                                      (session:started/next/ended...)
                                                                     │
                                                                     ↓
                                                          ┌──────────────────────┐
                                                          │   Patient App        │
                                                          │   (React Native)     │
                                                          └──────────────────────┘
```

### Key Design Decisions


| Decision             | Choice               | Reason                                                                        |
| -------------------- | -------------------- | ----------------------------------------------------------------------------- |
| Evaluator navigation | REST API             | Server is source of truth; response and socket event are sent atomically      |
| Evaluator socket     | Yes (alongside REST) | Only way to detect app kill / crash reliably on mobile                        |
| Patient navigation   | Socket events only   | Patient is purely reactive — no REST calls needed                             |
| Package              | Socket.IO only       | Removed MQTT and WebRTC — Socket.IO covers all requirements for this use case |


---

## 3. Technology Stack

### App


| Package                              | Version | Purpose                   |
| ------------------------------------ | ------- | ------------------------- |
| `react-native`                       | 0.81.6  | Mobile framework          |
| `react`                              | 19.1.4  | UI library                |
| `socket.io-client`                   | ^4.8.3  | WebSocket client          |
| `@react-navigation/native-stack`     | ^7.2.1  | Screen navigation         |
| `react-native-safe-area-context`     | ^5.5.2  | Safe area handling        |
| `react-native-fast-image`            | ^8.6.3  | Optimized image rendering |
| `react-native-audio-recorder-player` | ^3.6.6  | Audio recording per image |


### Server


| Package     | Version | Purpose              |
| ----------- | ------- | -------------------- |
| `express`   | ^4.21.0 | HTTP server          |
| `socket.io` | ^4.8.1  | WebSocket server     |
| `cors`      | ^2.8.5  | Cross-origin support |


---

## 4. Backend Implementation

### 4.1 Server Entry Point — `server/index.js`

#### Socket.IO Server Configuration

```js
const io = new Server(server, {
  cors: { origin: '*', methods: ['GET', 'POST'] },
  pingInterval: 10000,  // Send PING every 10s (default: 25s)
  pingTimeout:  5000,   // Wait 5s for PONG before disconnect (default: 20s)
  path: '/ws/session',  // Matches frontend config
});
```

**Why tune ping values?** On a hard kill or iOS background freeze, the server needs `pingInterval + pingTimeout` to detect the disconnect. At default values (25s + 20s = 45s) the patient would be stuck for 45s. At 10s + 5s = **~15s detection** which is acceptable for a session use case.

#### Token Authentication Middleware

Every socket connection is authenticated via JWT before it's accepted:

```js
io.use((socket, next) => {
  const token = socket.handshake.auth?.token;
  if (!token) return next(new Error('Authentication required'));
  const user = verifyToken(token);
  if (!user) return next(new Error('Invalid token'));
  socket.userId = user.id;
  socket.role = user.role;
  socket.userName = user.name;
  next();
});
```

The client passes the token on connect — no separate `register` emit is needed:

```ts
const socket = io(WS_URL, {
  auth: { token },           // ← token from login response
  transports: ['websocket'], // ← required for React Native
});
```

#### Room Structure

- Evaluator joins room: `evaluator:{userId}`
- Patient joins the same room based on a server-side mapping

#### Auto-Join on Connection

```js
io.on('connection', (socket) => {
  if (role === 'evaluator') {
    socket.join(`evaluator:${userId}`);
    // If patient already connected, notify evaluator
    const session = evaluatorSessions.get(userId);
    if (session?.clientSocketId && io.sockets.sockets.get(session.clientSocketId)?.connected) {
      socket.emit('presence:client-connected', { clientId: session.clientId });
    }
  }

  if (role === 'patient') {
    const assignedEvaluatorId = findEvaluatorForPatient(userId);
    // Track patient socket in evaluatorSessions
    // Notify evaluator
    evalSocket.emit('presence:client-connected', { clientId: userId });
  }
});
```

#### SESSION_PAUSED on Evaluator Disconnect

```js
socket.on('disconnect', (reason) => {
  const unexpectedReasons = ['transport close', 'transport error', 'ping timeout'];
  if (role === 'evaluator' && unexpectedReasons.includes(reason)) {
    const sess = evaluatorSessions.get(userId);
    if (sess?.clientSocketId) {
      io.to(sess.clientSocketId).emit('SESSION_PAUSED', {
        reason: 'evaluator_disconnected',
        sessionId: sess.sessionId,
      });
    }
  }
});
```

**Disconnect reason reference:**


| Reason                 | Cause                           | Emit SESSION_PAUSED? |
| ---------------------- | ------------------------------- | -------------------- |
| `transport close`      | App killed / TCP dropped        | ✅ Yes                |
| `ping timeout`         | Network lost / JS thread frozen | ✅ Yes                |
| `transport error`      | WebSocket error / crash         | ✅ Yes                |
| `io client disconnect` | Clean `socket.disconnect()`     | ❌ No                 |
| `io server disconnect` | Server disconnected client      | ❌ No                 |


### 4.2 REST API Endpoints

#### `POST /api/v1/auth/login`

```
Body:  { email, password, role }
Response: { data: { access_token, refresh_token, user: { id, email, role, name } } }
```

Tokens are stored in-memory (`tokenToUserId` Map). The same token is passed to both REST calls and socket auth.

#### `POST /api/v1/sessions/navigate`

```
Authorization: Bearer <access_token>
Body: { action: "start" | "next" | "resume" | "end", sessionId?: string }
Response: { data: NavigateSessionResponseDto }
```

This is the **only** way the evaluator controls session flow. The server:

1. Validates the evaluator's token
2. Updates session state
3. Emits the matching socket event to the patient simultaneously
4. Returns the same payload as the HTTP response

`**start`** — creates a new session, requires patient to be connected (returns 409 if not):

```js
if (!session?.clientSocketId || !io.sockets.sockets.get(session.clientSocketId)?.connected) {
  return res.status(409).json({ message: 'Client is not connected. Cannot start session.' });
}
```

`**next**` — increments `imageIndex`, emits `session:next-image` to patient

`**resume**` — re-sends current image state, emits `session:resumed` to patient

`**end**` — clears session, emits `session:ended` to patient

#### `NavigateSessionResponseDto` — Payload Shape

All session socket events and REST responses share this shape:

```ts
{
  action: string;                    // "start" | "next" | "resume" | "end"
  sessionStatus: string;             // "IN_PROGRESS" | "COMPLETED"
  postSessionStatus: string | null;
  sessionUuid: string;               // Session ID as string
  currentImageId: number | null;     // 1-based image ID
  uploadSignedUrl: string | null;    // URL for audio upload (S3 presigned in prod)
  audioKey: string | null;           // Audio file key
  totalImages: number;
  processedImages: number;
  message: string;
  imageDetails: { id, description, ageGroup, gender, race } | null;
  imageUrl: string | null;           // Pre-resolved image URL (local server only)
}
```

---

## 5. Frontend Implementation

### 5.1 Project Structure

```
src/
├── constants/
│   └── config.ts              ← HOST_IP, API_BASE_URL, SOCKET_IO_URL/PATH
├── types/
│   └── realtime.types.ts      ← UserRole, NavigateSessionResponseDto, etc.
├── services/
│   ├── auth/
│   │   └── AuthService.ts     ← login(), navigateSession()
│   ├── realtime/
│   │   ├── RealtimeService.interface.ts
│   │   └── SocketIoService.ts ← singleton, all socket logic
│   ├── audio/
│   │   └── RecordingAdapter.ts
│   └── session/
│       └── SegmentService.ts  ← audio + signedUrl upload
├── context/
│   ├── AuthContext.tsx         ← user, token, login(), logout()
│   ├── RealtimeContext.tsx     ← socket service singleton provider
│   └── SessionContext.tsx      ← session state, REST navigation, metrics
├── navigation/
│   ├── RootNavigator.tsx       ← auth gate, socket connect on login
│   ├── AuthStack.tsx           ← Login → EvaluatorLogin / PatientLogin
│   ├── EvaluatorStack.tsx      ← ClientSelection → ImageControl → Metrics
│   └── ClientStack.tsx         ← Waiting → ImageViewer
└── screens/
    ├── auth/LoginScreen.tsx
    ├── evaluator/
    │   ├── ClientSelectionScreen.tsx   ← presence gate (wait for patient)
    │   ├── ImageControlScreen.tsx      ← next/end + AppState resume
    │   └── PerformanceMetricsScreen.tsx
    └── client/
        ├── WaitingScreen.tsx
        └── ImageViewerScreen.tsx       ← initialPayload + audio recording
```

### 5.2 Config — `src/constants/config.ts`

```ts
const HOST_IP = getEnv('HOST_IP', 'localhost'); // 'localhost' for simulator
const BASE = `http://${HOST_IP}:3001`;

export const CONFIG = {
  API_BASE_URL: BASE,
  SOCKET_IO_URL: BASE,
  SOCKET_IO_PATH: '/ws/session',
};
```

For a **physical device** replace `localhost` with your Mac's local IP (e.g. `192.168.1.10`). The simulator runs on the same machine so `localhost` always works.

### 5.3 AuthService — `src/services/auth/AuthService.ts`

Two exported functions:

```ts
// Login — returns token + user
login({ email, password, role }): Promise<AuthResult>

// Session navigation — evaluator only
navigateSession(token, action, sessionId?): Promise<NavigateSessionResponseDto>
```

Both include a **5-second AbortController timeout** so a missing server fails fast instead of hanging:

```ts
const controller = new AbortController();
const timeout = setTimeout(() => controller.abort(), 5000);
try {
  res = await fetch(url, { ...options, signal: controller.signal });
} catch (err: any) {
  throw new Error(err?.name === 'AbortError' ? 'Server unreachable (timeout)' : 'Network error');
} finally {
  clearTimeout(timeout);
}
```

### 5.4 SocketIoService — `src/services/realtime/SocketIoService.ts`

A singleton (`socketIoRealtimeService`) shared across the entire app.

#### Connection

```ts
async connect(token: string, role: UserRole): Promise<void> {
  this.socket = io(CONFIG.SOCKET_IO_URL, {
    path: CONFIG.SOCKET_IO_PATH,
    transports: ['websocket'], // REQUIRED — avoids polling on React Native
    auth: { token },
    reconnection: true,
    reconnectionAttempts: 20,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 5000,
  });
}
```

#### Reconnect Detection

Uses the `connect` event (not `reconnect`) because `connect` fires reliably on every successful connection including reconnections in React Native:

```ts
let isFirstConnect = true;
this.socket.on('connect', () => {
  if (!isFirstConnect) {
    // This is a reconnect — notify evaluator to resume
    this.reconnectedCallbacks.forEach((cb) => cb());
  }
  isFirstConnect = false;
  resolve();
});
```

#### Callbacks (pub/sub pattern)

All callbacks use `Set` — multiple consumers can register without overwriting each other:

```ts
onSessionStart(callback)      // patient: session:started
onSessionNext(callback)       // patient: session:next-image
onSessionResumed(callback)    // patient: session:resumed
onSessionEnd(callback)        // patient: session:ended
onSessionPaused(callback)     // patient: SESSION_PAUSED
onClientConnected(callback)   // evaluator: presence:client-connected
onClientDisconnected(callback)// evaluator: presence:client-disconnected
onReconnected(callback)       // evaluator: socket reconnect
```

### 5.5 AuthContext — `src/context/AuthContext.tsx`

Holds `user`, `token`, `isLoading`, `error`.

**Critical Hermes fix** — catch clause variables cannot be used directly inside `setState` callbacks in Hermes (React Native's JS engine). Extract to a `const` first:

```ts
// ❌ Crashes on Hermes
} catch (e) {
  setState(s => ({ ...s, error: e instanceof Error ? e.message : 'failed' }));
}

// ✅ Correct
} catch (e) {
  const errMsg = e instanceof Error ? e.message : 'Login failed';
  setState(s => ({ ...s, error: errMsg }));
}
```

### 5.6 SessionContext — `src/context/SessionContext.tsx`

Orchestrates all session state. Key responsibilities:

- **Evaluator side**: `startSession()`, `nextImage()`, `resumeSession()`, `endSession()` all call `AuthService.navigateSession()` and update local state from the response payload
- **Patient side**: `onSessionEvent()` applies incoming payloads to state
- **Presence tracking**: listens for `onClientConnected/Disconnected` to show/hide "Start" button
- **Auto-resume on reconnect**: when the evaluator's socket reconnects and `sessionIdRef.current` is set, calls `resumeSession()` automatically

```ts
// Auto-resume when evaluator reconnects
service.onReconnected(() => {
  if (!sessionIdRef.current) return;
  resumeSession().catch(() => {});
});
```

`sessionIdRef` (a `useRef`) is used instead of state to avoid stale closure issues in callbacks.

### 5.7 RootNavigator — `src/navigation/RootNavigator.tsx`

Connects the socket immediately after login using the token from AuthContext:

```ts
useEffect(() => {
  if (!user || !token) { service.disconnect(); return; }
  service.connect(token, user.role).catch(err => {
    console.warn('socket connect failed:', err?.message);
  });
  return () => service.disconnect();
}, [user?.id, token, service]);
```

Routes to `EvaluatorStack` or `ClientStack` based on `user.role`.

### 5.8 EvaluatorStack — `src/navigation/EvaluatorStack.tsx`

```
ClientSelectionScreen  →  ImageControlScreen  →  PerformanceMetricsScreen
```

No PackageSelector screen — Socket.IO is the only transport.

### 5.9 ClientStack — `src/navigation/ClientStack.tsx`

```
WaitingScreen  →  ImageViewerScreen
```

`WaitingWrapper` listens for **both** `session:started` AND `session:resumed` to navigate to the viewer. Both trigger the same navigation with the full payload:

```ts
const goToViewer = (payload: NavigateSessionResponseDto) => {
  navigation.navigate('ImageViewer', {
    sessionUuid: payload.sessionUuid ?? null,
    initialPayload: payload,          // ← passed so first image shows immediately
  });
};
service.onSessionStart(goToViewer);
service.onSessionResumed(goToViewer);
```

### 5.10 ClientSelectionScreen — `src/screens/evaluator/ClientSelectionScreen.tsx`

Acts as a **presence gate**. The Start Session button is only shown when `isClientConnected === true` (set by `presence:client-connected` socket event):

```tsx
{isClientConnected ? (
  <TouchableOpacity onPress={handleStart}>Start Session</TouchableOpacity>
) : (
  <ActivityIndicator /> // "Waiting for patient..."
)}
```

If the REST call returns 409 (patient disconnected between the presence event and the tap), the error is shown inline.

### 5.11 ImageControlScreen — `src/screens/evaluator/ImageControlScreen.tsx`

Evaluator navigates images via `nextImage()` (REST). Also handles the **AppState fast-path resume**:

```ts
const sub = AppState.addEventListener('change', (next) => {
  if (appState.current.match(/inactive|background/) && next === 'active') {
    if (isSessionPaused) {
      resumeSession().catch(() => {});
    }
  }
  appState.current = next;
});
```

This fires as soon as the evaluator brings the app to foreground — before the socket even reconnects — giving the fastest possible patient resume.

### 5.12 ImageViewerScreen — `src/screens/client/ImageViewerScreen.tsx`

#### First Image Problem

`session:started` fires exactly once before `ImageViewerScreen` mounts. The screen would never see it if it only listened to `session:next-image`. The fix is to pass `initialPayload` through navigation params:

```ts
// In ClientStack WaitingWrapper:
navigation.navigate('ImageViewer', {
  initialPayload: payload,  // ← the session:started payload
});

// In ImageViewerScreen:
const [currentPayload, setCurrentPayload] = useState(initialPayload); // ← immediate render
const [loading, setLoading] = useState(!initialPayload?.currentImageId);
```

#### Audio Recording Per Image

Recording starts on first image, submits previous segment when the next image arrives:

```
session:started  → start recording image 1
session:next-image (image 2) → stop recording image 1 → submit segment(signedUrl+audio) → start recording image 2
session:next-image (image 3) → stop recording image 2 → submit segment → start recording image 3
session:ended → stop recording last image → submit final segment
SESSION_PAUSED → stop recording (no submit)
```

Segments are submitted to `POST /api/session/segment` with:

```ts
{ sessionId, clientId, imageIndex, signedUrl, audioBase64 }
```

---

## 6. Socket Protocol Reference

### Client → Server


| Event                    | Sent By   | Payload                  | Description                                               |
| ------------------------ | --------- | ------------------------ | --------------------------------------------------------- |
| *(connect with auth)*    | Both      | `{ token }` in handshake | Auto-authenticates and joins room                         |
| `presence:heartbeat`     | Patient   | —                        | Keep-alive; server responds with `presence:heartbeat-ack` |
| `EVALUATOR_BACKGROUNDED` | Evaluator | `{ sessionId }`          | Fast-path voluntary pause signal                          |


### Server → Client


| Event                          | Received By | Payload                      | Trigger                              |
| ------------------------------ | ----------- | ---------------------------- | ------------------------------------ |
| `session:started`              | Patient     | `NavigateSessionResponseDto` | Evaluator called `start`             |
| `session:next-image`           | Patient     | `NavigateSessionResponseDto` | Evaluator called `next`              |
| `session:resumed`              | Patient     | `NavigateSessionResponseDto` | Evaluator called `resume`            |
| `session:ended`                | Patient     | `NavigateSessionResponseDto` | Evaluator called `end`               |
| `SESSION_PAUSED`               | Patient     | `{ reason, sessionId }`      | Evaluator disconnected unexpectedly  |
| `presence:client-connected`    | Evaluator   | `{ clientId, clientName }`   | Patient socket connected             |
| `presence:client-disconnected` | Evaluator   | `{ clientId }`               | Patient socket disconnected          |
| `presence:heartbeat-ack`       | Patient     | `{ ts }`                     | Response to heartbeat                |
| `error`                        | Either      | `{ message }`                | Socket error or duplicate connection |


---

## 7. Session Lifecycle

```
[Evaluator logs in]
  └→ Socket connects with token (auto-joins evaluator room)

[Patient logs in]
  └→ Socket connects with token
  └→ Server maps patient to evaluator
  └→ Server emits presence:client-connected → Evaluator

[Evaluator taps "Start Session"]
  └→ POST /api/v1/sessions/navigate { action: "start" }
  └→ Server creates session, emits session:started → Patient
  └→ Patient navigates from WaitingScreen → ImageViewerScreen (initialPayload = session:started payload)
  └→ Patient starts audio recording for image 1

[Evaluator taps "Next →"]
  └→ POST /api/v1/sessions/navigate { action: "next", sessionId }
  └→ Server increments imageIndex, emits session:next-image → Patient
  └→ Patient stops recording image N → submits segment → starts recording image N+1
  └→ Patient updates displayed image

[Evaluator taps "End Session"]
  └→ POST /api/v1/sessions/navigate { action: "end", sessionId }
  └→ Server emits session:ended → Patient
  └→ Patient stops recording → submits final segment → navigates to WaitingScreen
  └→ Evaluator navigates to PerformanceMetricsScreen
```

---

## 8. Evaluator Disconnect & Resume Flow

This is the most complex part of the implementation, covering all the ways an evaluator can go offline.

### Why REST Alone Is Not Enough

When the evaluator force-closes the app or the OS kills it, **no REST call runs**. Only the server can detect the disconnection.

### Detection Mechanism

```
Evaluator app killed / backgrounded long enough for JS thread to freeze
  │
  └→ Evaluator socket stops sending PONG to server's PING
  └→ After pingTimeout (5s) with no PONG → server fires 'disconnect' event
  └→ reason = "ping timeout" or "transport close"
  └→ Server checks: reason is unexpected → emits SESSION_PAUSED to patient
  └→ Patient navigates to WaitingScreen
```

Total detection time: `pingInterval (10s) + pingTimeout (5s) = ~15s`

### Resume Flow — Two Parallel Paths

When the evaluator returns to the foreground, **two independent mechanisms** both trigger resume. Whichever fires first wins (the second is a no-op if the session is already active):

#### Path 1: AppState (fast, ~0–1s)

```
Evaluator app becomes 'active' from 'background'
  └→ AppState listener in ImageControlScreen fires
  └→ isSessionPaused === true → calls resumeSession()
  └→ POST /api/v1/sessions/navigate { action: "resume" }
  └→ Server emits session:resumed → Patient
  └→ Patient WaitingWrapper receives session:resumed → navigates to ImageViewer with payload
```

This path fires even before the socket reconnects. On iOS, AppState `active` event fires within milliseconds of the user opening the app.

#### Path 2: Socket Reconnect (reliable fallback, 1–5s)

```
Socket.IO detects TCP connection restored → reconnects
  └→ 'connect' event fires on socket (2nd time = reconnect)
  └→ SocketIoService fires onReconnected callbacks
  └→ SessionContext: sessionIdRef.current is set → calls resumeSession()
  └→ Same REST call → server:resumed → Patient
```

**Why `connect` and not `reconnect` event?** In React Native, the `reconnect` event (on the Manager) is unreliable after an iOS background/foreground cycle. The `connect` event fires on EVERY successful connection and is guaranteed to fire. We track `isFirstConnect` to distinguish initial connection from reconnection.

### Handling on Patient Side

```
Patient is in WaitingScreen
  └→ WaitingWrapper listens for BOTH session:started AND session:resumed
  └→ Both navigate to ImageViewer with the received payload
  └→ ImageViewerScreen uses payload as initialPayload → shows image immediately
  └→ Audio recording starts for current image
```

---

## 9. Known React Native Gotchas

### 1. `transports: ['websocket']` is mandatory

```ts
// ❌ Default — starts with HTTP polling, breaks disconnect detection
const socket = io(url, { auth: { token } });

// ✅ Correct
const socket = io(url, {
  transports: ['websocket'],
  auth: { token },
});
```

Without this, socket.io-client starts with HTTP long-polling and upgrades. On React Native this causes unreliable disconnect detection and increased latency.

### 2. Hermes engine — catch variable in setState callback

```ts
// ❌ Crashes on Hermes: "Property 'e' doesn't exist"
} catch (e) {
  setState(s => ({ error: e instanceof Error ? e.message : 'failed' }));
}

// ✅ Extract to const first
} catch (e) {
  const errMsg = e instanceof Error ? e.message : 'Login failed';
  setState(s => ({ error: errMsg }));
}
```

Hermes does not allow catch clause variables to be referenced inside nested closures/callbacks. Always extract the value to a `const` before passing it into any function.

### 3. `reconnect` event is unreliable in React Native

The `reconnect` event is emitted on the Socket.IO Manager (`socket.io`), not on the socket directly. In React Native (especially after iOS background/foreground), it may not fire consistently. Use the `connect` event with a `isFirstConnect` flag instead:

```ts
let isFirstConnect = true;
socket.on('connect', () => {
  if (!isFirstConnect) {
    // reconnect case
  }
  isFirstConnect = false;
});
```

### 4. One-shot events and screen mounting order

`session:started` fires once Fbefore `ImageViewerScreen` mounts. Passing the payload through navigation params (`initialPayload`) ensures the first image is displayed immediately on mount. The screen starts in loading state only if `initialPayload` is null.

### 5. iOS freezes JS thread on background

When iOS backgrounds the app, the JS thread is suspended within ~5 seconds. The socket stops sending heartbeats. The server correctly treats this as a `ping timeout` disconnect — the same as a hard kill. This is expected behavior and is why server-side detection (not AppState) is the primary mechanism.

### 6. AppState `background` event — do not rely on it alone

```ts
// ❌ Will not complete on iOS (JS thread suspended too fast)
AppState.addEventListener('change', state => {
  if (state === 'background') {
    await pauseSession(); // may never complete
  }
});
```

Use AppState `active` (foreground) event for the resume path, not the `background` event for the pause path. The pause is handled server-side via ping timeout.

---

## 10. Configuration

### `src/constants/config.ts`

```ts
const HOST_IP = 'localhost'; // For iOS Simulator
// const HOST_IP = '192.168.1.10'; // For physical device — use Mac's local IP
```

### `server/index.js` — Patient-to-Evaluator Mapping

For the local POC, patients are statically mapped to evaluators:

```js
const patientToEvaluator = {
  'client1':   'evaluator1',
  'client2':   'evaluator1',
  'EVAL-31968': 'evaluator-emily',
};
```

Replace this with a database lookup in production.

### Local Test Credentials


| Role      | Email        | Password  |
| --------- | ------------ | --------- |
| Evaluator | `evaluator1` | `eval1`   |
| Evaluator | `evaluator2` | `eval2`   |
| Patient   | `client1`    | `client1` |
| Patient   | `client2`    | `client2` |


---

## 11. Running the Project

### Prerequisites

- Node.js >= 20
- Xcode (for iOS)
- iOS Simulator or physical device

### Step 1: Install dependencies

```bash
# App dependencies
npm install

# Server dependencies
cd server && npm install && cd ..

# iOS pods
cd ios && pod install && cd ..
```

### Step 2: Start the server

```bash
node server/index.js
# Output: Server running on http://localhost:3001
#         Socket.IO path: /ws/session
```

### Step 3: Start Metro bundler

```bash
npm start
```

### Step 4: Run the app

```bash
# Single simulator
npm run ios

# Two simulators simultaneously (evaluator + patient)
npm run ios:device1 & npm run ios:device2
```

### Testing the Full Flow

1. **Evaluator simulator**: tap "Evaluator" → login with `evaluator1` / `eval1` → see "Waiting for patient" screen
2. **Patient simulator**: tap "Patient / Client" → login with `client1` / `client1` → see "Waiting for session"
3. **Evaluator**: presence indicator turns green → tap "Start Session"
4. **Patient**: image appears immediately, audio recording starts
5. **Evaluator**: tap "Next →" to advance images — patient updates in real time
6. **Test background/resume**: background the evaluator app → after ~15s patient sees "Waiting for session" → foreground evaluator → patient resumes automatically
7. **Evaluator**: tap "End Session" → patient returns to waiting → evaluator sees metrics

---

## 12. File Structure

```
.
├── server/
│   ├── index.js                    ← Full server implementation
│   └── package.json
├── src/
│   ├── constants/
│   │   ├── config.ts               ← HOST_IP, URLs, socket path
│   │   └── images.ts               ← 25-image dataset (picsum.photos)
│   ├── types/
│   │   ├── realtime.types.ts       ← UserRole, NavigateSessionResponseDto
│   │   └── socket.types.ts
│   ├── services/
│   │   ├── auth/
│   │   │   └── AuthService.ts      ← login(), navigateSession()
│   │   ├── realtime/
│   │   │   ├── RealtimeService.interface.ts
│   │   │   └── SocketIoService.ts  ← singleton socket service
│   │   ├── audio/
│   │   │   ├── RecordingAdapter.ts
│   │   │   └── RealRecordingAdapter.ts
│   │   └── session/
│   │       └── SegmentService.ts   ← audio + signedUrl upload
│   ├── context/
│   │   ├── AuthContext.tsx         ← user, token, login/logout
│   │   ├── RealtimeContext.tsx     ← socket service provider
│   │   └── SessionContext.tsx      ← session state + REST navigation
│   ├── navigation/
│   │   ├── RootNavigator.tsx       ← auth gate + socket connect
│   │   ├── AuthStack.tsx
│   │   ├── EvaluatorStack.tsx
│   │   └── ClientStack.tsx         ← session:started + session:resumed → ImageViewer
│   ├── screens/
│   │   ├── auth/LoginScreen.tsx
│   │   ├── evaluator/
│   │   │   ├── ClientSelectionScreen.tsx   ← presence gate
│   │   │   ├── ImageControlScreen.tsx      ← next/end + AppState resume
│   │   │   └── PerformanceMetricsScreen.tsx
│   │   └── client/
│   │       ├── WaitingScreen.tsx
│   │       └── ImageViewerScreen.tsx       ← initialPayload + audio
│   └── components/
│       ├── ImageController.tsx
│       ├── ImageViewer.tsx
│       ├── PerformanceMetrics.tsx
│       └── SafeScreenView.tsx
├── Sockets/
│   ├── config.json                 ← Remote QA backend credentials
│   ├── patient-listener.ts         ← Node.js script to test real backend
│   └── frontend-websocket-guide.md
├── docs/
│   └── ...
├── App.tsx
└── IMPLEMENTATION_REPORT.md        ← this file
```

