# Evaluator App Kill → SESSION_PAUSED Event
> Research on detecting evaluator disconnection and automatically emitting `SESSION_PAUSED` to the patient socket.

---

## Current Architecture

```
Evaluator App  →  REST/API  →  Server  →  Socket  →  Patient App
```

The evaluator talks to the server via REST. The server pushes socket events to the patient. The evaluator currently has **no socket connection**.

---

## Problem Statement

When the evaluator force-closes the app (hard kill / swipe away), **no REST call is made**. The OS kills the process and drops the TCP connection silently. The server has no signal that the evaluator is gone, so the patient remains stuck in an active session with no evaluator.

---

## How Socket.IO Detects Disconnect

Socket.IO uses a **ping/pong heartbeat mechanism** to detect dead connections.

> *"At a given interval (the `pingInterval` value sent in the handshake) the server sends a PING packet and the client has a few seconds (`pingTimeout`) to send a PONG packet back. If the server does not receive a PONG packet back, it will consider that the connection is closed."*
> — [Socket.IO Official Docs](https://socket.io/docs/v4/how-it-works/)

| Parameter | Default | Description |
|---|---|---|
| `pingInterval` | 25,000ms | How often server sends PING |
| `pingTimeout` | 20,000ms | How long to wait for PONG |
| Total detection | ~45s | Tunable (see POC) |

When a client app is hard-killed, the TCP connection drops. The server stops receiving PONGs and eventually fires `disconnect` with reason `"transport close"`.

---

## Approaches Considered

### ✅ Approach 1 — Evaluator connects via Socket.IO (Recommended)

Give the evaluator its own Socket.IO connection. When the evaluator app is killed, the server detects it via ping timeout and fires `disconnect`. The server then emits `SESSION_PAUSED` to the patient's session room.

**Pros:**
- Native to Socket.IO — no extra libraries
- Handles hard kill, crash, and network loss
- Consistent with existing patient socket pattern in `usePatientSocket.ts`
- Detection delay is tunable via `pingTimeout` / `pingInterval`

**Cons:**
- Evaluator needs a socket connection (small overhead)
- Disconnect is not instant — ~15–30s depending on config

---

### ❌ Approach 2 — App lifecycle + explicit API call

Use React Native `AppState` to detect background/inactive and call a REST endpoint to pause the session.

**Pros:**
- Immediate for soft backgrounds
- Simple REST call

**Cons:**
- Hard kills (force-close) give ~0–1s — API call will not complete
- iOS/Android does not guarantee background execution on kill
- Does not cover crashes or network loss

---

### 🟡 Approach 3 — Custom heartbeat timeout

Evaluator sends a custom `HEARTBEAT` event on an interval. Server triggers `SESSION_PAUSED` if no heartbeat is received within a threshold.

**Pros:**
- Familiar pattern — already used on patient side in `usePatientSocket.ts`
- Delay is configurable

**Cons:**
- More server-side code than Approach 1
- Redundant — Socket.IO already has built-in ping/pong

---

## Comparison Table

| Approach | Handles Hard Kill | Reliability | Complexity | Detection Delay |
|---|---|---|---|---|
| ✅ Evaluator Socket.IO | Yes | High | Low | ~15s (tunable) |
| ❌ App lifecycle + REST | No | Low | Low | ~0s (soft only) |
| 🟡 Custom heartbeat | Yes | Medium | Medium | Configurable |

---

## Recommendation

**Connect the evaluator via Socket.IO.**

On the server, listen for the evaluator's `disconnect` event and filter by reason:
- **Unexpected reasons** (`transport close`, `ping timeout`, `transport error`) → emit `SESSION_PAUSED` to patient
- **Clean disconnect** (`io client disconnect`) → do nothing, evaluator intentionally left

Tune `pingInterval` to `10000ms` and `pingTimeout` to `5000ms` for faster detection on mobile (~15s total).

**The patient side requires zero changes** — `usePatientSocket.ts` already handles `SESSION_PAUSED`.

---

## Disconnect Reason Reference

| Reason | What caused it | Emit SESSION_PAUSED? |
|---|---|---|
| `transport close` | App killed / swiped away | ✅ Yes |
| `ping timeout` | Network lost / device asleep | ✅ Yes |
| `transport error` | WebSocket error / crash | ✅ Yes |
| `io client disconnect` | Evaluator cleanly left session | ❌ No |
| `io server disconnect` | Server manually disconnected client | ❌ No |

---

## POC Code

### 1. Server configuration — tune detection speed

```js
// server.js
const io = new Server(httpServer, {
  pingInterval: 10000,  // Server sends PING every 10s (default: 25s)
  pingTimeout:  5000,   // Wait 5s for PONG before disconnect (default: 20s)
  // Total detection time = pingInterval + pingTimeout = ~15s
});
// Note: Lower values = faster detection but higher risk of false positives
// on poor networks. Recommended: 10s interval + 5s timeout for mobile apps.
```

---

### 2. Server — handle evaluator disconnect and emit SESSION_PAUSED

```js
// server.js (Node.js + Socket.IO)
io.on("connection", (socket) => {
  const { sessionId, role } = socket.handshake.auth;

  if (role === "evaluator") {
    socket.join(`session:${sessionId}`);
    console.log(`[Server] Evaluator connected for session ${sessionId}`);

    // When evaluator app is killed / crashes / loses network,
    // Socket.IO fires this after pingInterval + pingTimeout (~15s with tuned config)
    socket.on("disconnect", (reason) => {
      console.log(`[Server] Evaluator disconnected: ${reason}`);

      // Only auto-pause on unexpected disconnects
      const unexpectedReasons = [
        "transport close",   // TCP connection dropped (app killed)
        "transport error",   // Network error
        "ping timeout",      // Server stopped receiving PONG from client
      ];

      if (unexpectedReasons.includes(reason)) {
        // Emit SESSION_PAUSED to all patients in this session room
        io.to(`session:${sessionId}`).emit("SESSION_PAUSED", {
          reason: "evaluator_disconnected",
          sessionId,
        });

        console.log(`[Server] SESSION_PAUSED emitted to session ${sessionId}`);
      }
    });
  }

  if (role === "patient") {
    socket.join(`session:${sessionId}`);
  }
});
```

---

### 3. Evaluator client — `useEvaluatorSocket.ts`

Mirrors the existing pattern in `usePatientSocket.ts` from `FEW_CENTER/frontend`.

```ts
// useEvaluatorSocket.ts (React Native — Evaluator side)
import { useEffect } from "react";
import { createSessionSocket } from "../helpers/socket";
import { useAuthStore } from "@ted2/store";
import Config from "react-native-config";

const useEvaluatorSocket = (sessionId: string) => {
  const accessToken = useAuthStore(state => state.accessToken);

  useEffect(() => {
    if (!accessToken || !sessionId) return;

    const socket = createSessionSocket(accessToken, Config.WS_URL, {
      auth: { role: "evaluator", sessionId },
    });

    socket.on("connect", () => {
      console.log("[EvaluatorSocket] Connected");
    });

    socket.on("disconnect", (reason) => {
      console.log("[EvaluatorSocket] Disconnected:", reason);
      // Show reconnecting UI if needed
    });

    return () => {
      // Clean disconnect when evaluator explicitly leaves
      // Server receives reason = "io client disconnect" → does NOT pause
      socket.disconnect();
    };
  }, [accessToken, sessionId]);
};

export default useEvaluatorSocket;
```

---

### 4. Patient side — no changes needed

`usePatientSocket.ts` already listens for `SESSION_PAUSED` and handles it correctly. Nothing to modify.

---

## Sources

- [Socket.IO — How it works (ping/pong mechanism)](https://socket.io/docs/v4/how-it-works/)
- [Socket.IO — Server-side socket instance (disconnect event & reasons)](https://socket.io/docs/v4/server-socket-instance/)
- [Socket.IO — Troubleshooting connection issues (mobile, app kill)](https://socket.io/docs/v4/troubleshooting-connection-issues/)
- [Socket.IO — Handling disconnections (tutorial)](https://socket.io/docs/v4/tutorial/handling-disconnections)
- [Socket.IO — Client-side disconnect reasons](https://socket.io/docs/v3/client-socket-instance/)
- [Socket.IO GitHub — pingTimeout issue (Issue #2296)](https://github.com/socketio/socket.io/issues/2296)
- [Socket.IO GitHub — Server doesn't receive disconnect on mobile WiFi loss](https://github.com/miguelgrinberg/Flask-SocketIO/issues/442)
- [Apple Developer — App lifecycle & background execution limits](https://developer.apple.com/forums/thread/759762)
