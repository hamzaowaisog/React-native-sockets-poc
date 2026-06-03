# Evaluator App Kill → SESSION_PAUSED Event
> Research on detecting evaluator disconnection (React Native) and automatically emitting `SESSION_PAUSED` to the patient socket.

---

## Current Architecture

```
Evaluator App (React Native)  →  REST/API  →  Server  →  Socket  →  Patient App (React Native)
```

The evaluator talks to the server via REST. The server pushes socket events to the patient. The evaluator currently has **no socket connection**.

---

## Problem Statement

When the evaluator force-closes the app (hard kill / swipe away), **no REST call is made**. The OS kills the process and drops the TCP connection silently. The server has no signal that the evaluator is gone, so the patient remains stuck in an active session with no evaluator.

---

## React Native Specific Behavior — What Actually Happens on Kill

This is the most important thing to understand before picking an approach.

### iOS
| Event | AppState fired? | Socket notified? |
|---|---|---|
| App backgrounded (home button) | ✅ `background` | ⚠️ Eventually (ping timeout) |
| App killed from app switcher | ❌ No event | ⚠️ Server detects via ping timeout |
| App crashed | ❌ No event | ⚠️ Server detects via ping timeout |

iOS **suspends the JS thread** shortly after backgrounding. This means:
- `AppState` events fire for background, but your JS code may not run long enough to complete an API call
- On hard kill, **zero JS runs** — no API call, no socket disconnect event on client side
- Only the **server** can detect the kill, via ping timeout

### Android
| Event | AppState fired? | Socket notified? |
|---|---|---|
| App backgrounded | ✅ `background` | ⚠️ Eventually (ping timeout) |
| App killed from recents | ❌ No event | ⚠️ Server detects via ping timeout |
| App killed by OS (memory) | ❌ No event | ⚠️ Server detects via ping timeout |

Android is slightly more lenient than iOS with background execution, but a hard kill still gives no guarantee of JS running.

### Key Takeaway
> On both iOS and Android, **a hard kill produces no client-side event**. The only reliable detection is **server-side**, via Socket.IO's ping/pong timeout.

---

## How Socket.IO Detects Disconnect (Server Side)

Socket.IO uses a **ping/pong heartbeat mechanism**:

> *"At a given interval (the `pingInterval`) the server sends a PING packet and the client has a few seconds (`pingTimeout`) to send a PONG packet back. If the server does not receive a PONG packet back, it will consider that the connection is closed."*
> — [Socket.IO Official Docs](https://socket.io/docs/v4/how-it-works/)

| Parameter | Default | Recommended for mobile |
|---|---|---|
| `pingInterval` | 25,000ms | 10,000ms |
| `pingTimeout` | 20,000ms | 5,000ms |
| Total detection | ~45s | ~15s |

When the evaluator app is hard-killed:
1. TCP connection drops
2. Server sends PING, gets no PONG
3. After `pingTimeout`, server fires `disconnect` with reason `"transport close"` or `"ping timeout"`
4. Server can now act → emit `SESSION_PAUSED` to patient

---

## React Native — Important: Use `transports: ['websocket']`

By default, socket.io-client starts with HTTP long-polling and upgrades to WebSocket. On React Native, **always force WebSocket transport** to avoid issues:

```ts
// In your createSessionSocket helper
const socket = io(WS_URL, {
  transports: ['websocket'], // ← critical for React Native
  auth: { token: accessToken, role, sessionId },
});
```

This is already the recommended setup per the [Socket.IO React Native guide](https://socket.io/how-to/use-with-react-native) and avoids unnecessary polling connections that complicate disconnect detection.

---

## Approaches Considered

### ✅ Approach 1 — Evaluator connects via Socket.IO (Recommended)

Give the evaluator its own Socket.IO connection (same as patient already has). When the evaluator app is killed, the TCP connection drops. Server detects via ping timeout → emits `SESSION_PAUSED` to patient's session room.

**Pros:**
- Native to Socket.IO — no extra libraries
- Works for hard kill, crash, network loss on both iOS and Android
- Mirrors the existing `usePatientSocket.ts` pattern exactly
- Detection delay is tunable
- Zero changes to patient side

**Cons:**
- Not instant — ~15s with tuned config (unavoidable on mobile)
- Evaluator needs a socket connection (minor overhead)

---

### ❌ Approach 2 — AppState + REST call on background

Use React Native's `AppState` to detect `background` and call a REST endpoint.

```ts
AppState.addEventListener('change', (state) => {
  if (state === 'background') {
    api.pauseSession(sessionId); // May not complete on iOS
  }
});
```

**Pros:**
- Fast for soft background events

**Cons:**
- **iOS suspends JS thread within ~5 seconds of backgrounding** — API call may not complete
- Hard kills (swipe away) fire **no AppState event at all** on either platform
- Does not cover crashes
- Unreliable — this is the most common false assumption in React Native socket work

---

### 🟡 Approach 3 — Combine Approach 1 + AppState (Belt & Suspenders)

Use the evaluator socket connection (Approach 1) as the primary mechanism, and add `AppState` listener as a fast-path for graceful backgrounds.

```ts
// Fast path: app goes to background voluntarily
AppState.addEventListener('change', (state) => {
  if (state === 'background') {
    socket.emit('EVALUATOR_BACKGROUNDED', { sessionId });
  }
});

// Reliable path: server handles disconnect for everything else
socket.on('disconnect', (reason) => { ... });
```

**Pros:**
- Best of both — fast detection for clean background, reliable for kill/crash
- Matches production-grade React Native socket patterns

**Cons:**
- Slightly more code
- Need to deduplicate pause events on server side

---

## Comparison Table

| Approach | Hard Kill | iOS Kill | Android Kill | Reliability | Complexity |
|---|---|---|---|---|---|
| ✅ Evaluator Socket.IO | Yes | Yes | Yes | High | Low |
| ❌ AppState + REST | No | No | No | Low | Low |
| 🟡 Socket + AppState | Yes | Yes | Yes | High | Medium |

---

## Recommendation

**Approach 1: Connect the evaluator via Socket.IO.**

On the server, listen for the evaluator's `disconnect` event and filter by reason. For unexpected reasons emit `SESSION_PAUSED`; for clean disconnects (`io client disconnect`) do nothing.

Tune `pingInterval: 10000` and `pingTimeout: 5000` for ~15s detection on mobile.

**The patient side (`usePatientSocket.ts`) requires zero changes** — it already handles `SESSION_PAUSED`.

---

## Disconnect Reason Reference

| Reason | What caused it | Emit SESSION_PAUSED? |
|---|---|---|
| `transport close` | App killed / swiped away (TCP dropped) | ✅ Yes |
| `ping timeout` | Network lost / device asleep / JS thread frozen | ✅ Yes |
| `transport error` | WebSocket error / crash | ✅ Yes |
| `io client disconnect` | Evaluator cleanly left session (`socket.disconnect()`) | ❌ No |
| `io server disconnect` | Server manually disconnected client | ❌ No |

---

## POC Code

### 1. Server — tune ping config for mobile

```js
// server.js
const io = new Server(httpServer, {
  pingInterval: 10000,  // Send PING every 10s (default: 25s)
  pingTimeout:  5000,   // Wait 5s for PONG (default: 20s)
  // Total detection = ~15s — good balance for mobile
});
```

---

### 2. Server — handle evaluator disconnect → emit SESSION_PAUSED

```js
// server.js (Node.js + Socket.IO)
io.on("connection", (socket) => {
  const { sessionId, role } = socket.handshake.auth;

  if (role === "evaluator") {
    socket.join(`session:${sessionId}`);
    console.log(`[Server] Evaluator connected: session ${sessionId}`);

    socket.on("disconnect", (reason) => {
      console.log(`[Server] Evaluator disconnected: ${reason}`);

      const unexpectedReasons = [
        "transport close",  // Hard kill / TCP dropped
        "transport error",  // Network error / crash
        "ping timeout",     // No PONG received (JS thread suspended)
      ];

      if (unexpectedReasons.includes(reason)) {
        io.to(`session:${sessionId}`).emit("SESSION_PAUSED", {
          reason: "evaluator_disconnected",
          sessionId,
        });
        console.log(`[Server] SESSION_PAUSED → session ${sessionId}`);
      }
    });
  }

  if (role === "patient") {
    socket.join(`session:${sessionId}`);
  }
});
```

---

### 3. Evaluator client — `useEvaluatorSocket.ts` (React Native)

Mirrors the existing `usePatientSocket.ts` pattern from the codebase.

```ts
import { useEffect, useRef } from "react";
import { AppState } from "react-native";
import Config from "react-native-config";
import { createSessionSocket } from "../helpers/socket";
import { useAuthStore } from "@ted2/store";

const useEvaluatorSocket = (sessionId: string) => {
  const accessToken = useAuthStore(state => state.accessToken);
  const socketRef = useRef<any>(null);

  useEffect(() => {
    if (!accessToken || !sessionId) return;

    socketRef.current = createSessionSocket(accessToken, Config.WS_URL, {
      auth: { role: "evaluator", sessionId },
      // Force WebSocket — required for React Native, avoids polling issues
      transports: ["websocket"],
    });

    socketRef.current.on("connect", () => {
      console.log("[EvaluatorSocket] Connected");
    });

    socketRef.current.on("disconnect", (reason: string) => {
      console.log("[EvaluatorSocket] Disconnected:", reason);
      // Optionally show reconnecting UI
    });

    // Optional: fast-path for graceful background (Approach 3)
    // Server still handles the kill case via ping timeout
    const appStateSub = AppState.addEventListener("change", (state) => {
      if (state === "background" && socketRef.current?.connected) {
        socketRef.current.emit("EVALUATOR_BACKGROUNDED", { sessionId });
      }
    });

    return () => {
      appStateSub.remove();
      // Clean disconnect → server receives "io client disconnect" → does NOT pause
      socketRef.current?.disconnect();
    };
  }, [accessToken, sessionId]);
};

export default useEvaluatorSocket;
```

---

### 4. Patient side — no changes needed

`usePatientSocket.ts` already listens for `SESSION_PAUSED` and handles it correctly. Nothing to modify.

---

### 5. Usage in evaluator screen

```ts
// EvaluatorSessionScreen.tsx
import useEvaluatorSocket from "@/src/hooks/useEvaluatorSocket";

const EvaluatorSessionScreen = () => {
  const { sessionId } = useRoute().params;

  // Just mount the hook — it handles everything
  useEvaluatorSocket(sessionId);

  return ( ... );
};
```

---

## React Native Gotchas to Flag for Backend Team

1. **`transports: ['websocket']` is required** on React Native. Without it, socket.io-client starts with HTTP polling which can behave differently on disconnect.

2. **iOS freezes the JS thread on background** — the evaluator client will stop sending heartbeats, which is fine because the server detects this via `ping timeout` and treats it the same as a kill.

3. **Detection delay is unavoidable** — on a hard kill, the server needs `pingInterval + pingTimeout` to detect it. With `10s + 5s = 15s` config this is acceptable for a session use case.

4. **Don't rely on `AppState` alone** — it is a common mistake in React Native apps. It works for voluntary background but gives no signal on hard kill.

5. **Deduplication** — if using Approach 3 (socket + AppState), the server should guard against emitting `SESSION_PAUSED` twice for the same session.

---

## Sources

- [Socket.IO — How it works (ping/pong mechanism)](https://socket.io/docs/v4/how-it-works/)
- [Socket.IO — How to use with React Native](https://socket.io/how-to/use-with-react-native)
- [Socket.IO — Server-side socket instance (disconnect event & reasons)](https://socket.io/docs/v4/server-socket-instance/)
- [Socket.IO — Troubleshooting connection issues (mobile, app kill)](https://socket.io/docs/v4/troubleshooting-connection-issues/)
- [Socket.IO — Handling disconnections (tutorial)](https://socket.io/docs/v4/tutorial/handling-disconnections)
- [Socket.IO GitHub — Socket events stop working after idle on React Native (Discussion #4939)](https://github.com/socketio/socket.io/discussions/4939)
- [Socket.IO GitHub — Socket disconnect when RN app goes to background (Discussion #4346)](https://github.com/socketio/socket.io/discussions/4346)
- [Socket.IO GitHub — pingTimeout not working as expected (Issue #2296)](https://github.com/socketio/socket.io/issues/2296)
- [Apple Developer — App lifecycle & background execution limits](https://developer.apple.com/forums/thread/759762)
- [React Native Background Fetch — iOS terminates on background](https://dev.to/christophertdoc/a-close-look-at-react-native-background-fetch-2g73)
