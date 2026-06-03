# Frontend WebSocket Integration Guide

This guide covers how to connect the evaluator and patient frontends to the WebSocket server and handle incoming events.

---

## 1. Install Socket.IO Client

```bash
npm install socket.io-client
```

---

## 2. Patient Side

### 2.1 Login

```
POST /api/v1/auth/login
Content-Type: application/json

{
  "email": "<clientId>",
  "password": "<clientPassword>",
  "role": "patient"
}
```

Response:
```json
{
  "data": {
    "access_token": "eyJhbGci...",
    "refresh_token": null,
    "user": {
      "id": 5,
      "email": "EVAL-13944",
      "role": "patient",
      "roleId": 3,
      "evaluatorId": 2
    }
  }
}
```

Store `data.access_token` -- you'll use it to connect the socket.

### 2.2 Connect WebSocket

```typescript
import { io } from 'socket.io-client';

const token = loginResponse.data.access_token;

const socket = io('http://localhost:3004/ws/session', {
  transports: ['websocket'],
  auth: { token },
  reconnection: false,
});
```

That's it. On connection the server automatically:
- Authenticates the patient via the JWT
- Joins the patient's socket into the evaluator's room
- Notifies the evaluator that a client connected (`presence:client-connected`)

**No additional `emit` or `join` call is needed.** The patient is immediately ready to receive session events.

### 2.3 Listen for Events

```typescript
socket.on('connect', () => {
  console.log('Connected:', socket.id);
});

socket.on('disconnect', (reason) => {
  console.log('Disconnected:', reason);
});

socket.on('error', (payload) => {
  console.error('Socket error:', payload.message);
});

// Session navigation events
socket.on('session:started', (payload) => {
  // Session has started -- show the first image UI
  console.log('Session started:', payload);
});

socket.on('session:next-image', (payload) => {
  // Evaluator advanced to the next image -- update the displayed image
  console.log('Next image:', payload);
});

socket.on('session:resumed', (payload) => {
  // Session has been resumed -- restore session UI
  console.log('Session resumed:', payload);
});

socket.on('session:ended', (payload) => {
  // Session has ended -- show completion/post-session UI
  console.log('Session ended:', payload);
});
```

### 2.4 Event Payload Shape

All session events deliver the same `NavigateSessionResponseDto` payload:

```typescript
interface NavigateSessionResponseDto {
  action: string;                    // "start" | "next" | "resume" | "end"
  sessionStatus: string;             // "SCHEDULED" | "IN_PROGRESS" | "COMPLETED"
  postSessionStatus: string | null;  // "BEHAVIOURAL_OBSERVATIONS" | "REPORT_DRAFT" | "SUMMARY" | "COMPLETED"
  sessionUuid: string;
  currentImageId: number | null;
  uploadSignedUrl: string | null;    // Presigned URL for audio upload
  audioKey: string | null;           // S3 key for the audio file
  totalImages: number;
  processedImages: number;
  message: string;
  imageDetails: {
    id: number;
    description: string;
    ageGroup: { id: number; code: string; name: string } | null;
    gender: { id: number; code: string; name: string } | null;
    race: { id: number; code: string; name: string } | null;
  } | null;
}
```

### 2.5 Disconnect

```typescript
socket.disconnect();
```

The server will automatically notify the evaluator via `presence:client-disconnected`.

---

## 3. Evaluator Side

### 3.1 Login

```
POST /api/v1/auth/login
Content-Type: application/json

{
  "email": "evaluator@example.com",
  "password": "..."
}
```

Response:
```json
{
  "data": {
    "access_token": "eyJhbGci...",
    "refresh_token": "eyJhbGci...",
    "user": {
      "id": 2,
      "email": "evaluator@example.com",
      "role": "evaluator",
      "roleId": 2
    }
  }
}
```

### 3.2 Connect WebSocket

```typescript
import { io } from 'socket.io-client';

const token = loginResponse.data.access_token;

const socket = io('http://localhost:3004/ws/session', {
  transports: ['websocket'],
  auth: { token },
  reconnection: false,
});
```

On connection the server automatically joins the evaluator's socket into their room.

### 3.3 Listen for Presence Events

```typescript
socket.on('connect', () => {
  console.log('Evaluator connected:', socket.id);
});

socket.on('presence:client-connected', () => {
  // A patient client has connected -- enable session start button
  console.log('Patient client connected');
});

socket.on('presence:client-disconnected', () => {
  // A patient client has disconnected -- show warning
  console.log('Patient client disconnected');
});
```

### 3.4 Session Navigation (REST API, Not WebSocket)

The evaluator drives session navigation via REST. The API returns the result in the HTTP response, and the same payload is simultaneously broadcast to the patient via WebSocket.

```
POST /api/v1/sessions/navigate
Authorization: Bearer <access_token>
Content-Type: application/json

{
  "sessionId": 42,
  "action": "start"
}
```

**Available actions:**

| Action     | Body                                               | When to Use             |
|------------|----------------------------------------------------|-------------------------|
| `start`    | `{ "sessionId": N, "action": "start" }`            | Begin a new session     |
| `next`     | `{ "sessionId": N, "action": "next" }`             | Advance to next image   |
| `resume`   | `{ "sessionId": N, "action": "resume" }`           | Resume an active session|
| `end`      | `{ "sessionId": N, "action": "end" }`              | End the session         |

**`start`, `next`, and `resume` require the patient client to be connected.** If no client is connected, the API returns `409 Conflict`:

```json
{
  "statusCode": 409,
  "message": "Client is not connected. Cannot start/resume session."
}
```

**Example flow for the evaluator frontend:**

```typescript
async function navigateSession(sessionId: number, action: string) {
  const res = await fetch('/api/v1/sessions/navigate', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ sessionId, action }),
  });

  if (!res.ok) {
    const error = await res.json();
    // Handle 409 (client not connected) or other errors
    throw new Error(error.message);
  }

  const { data } = await res.json();
  return data; // NavigateSessionResponseDto
}
```

### 3.5 Listen for Session Events (Optional)

The evaluator's socket is in the same room, so it also receives `session:started`, `session:next-image`, etc. However, **the primary data source for the evaluator should be the REST response**. The WS events can be used as a secondary confirmation if needed.

---

## 4. Complete Event Reference

### Client → Server

| Event               | Payload | Description                     |
|---------------------|---------|---------------------------------|
| `presence:heartbeat`| None    | Keep-alive ping                 |

### Server → Client

| Event                      | Payload                          | Received By       |
|----------------------------|----------------------------------|-------------------|
| `session:started`          | `NavigateSessionResponseDto`     | Patient           |
| `session:next-image`       | `NavigateSessionResponseDto`     | Patient           |
| `session:resumed`          | `NavigateSessionResponseDto`     | Patient           |
| `session:ended`            | `NavigateSessionResponseDto`     | Patient           |
| `presence:client-connected`| `{}`                             | Evaluator         |
| `presence:client-disconnected`| `{}`                          | Evaluator         |
| `presence:heartbeat-ack`   | `{ ts: number }`                 | Sender (either)   |
| `error`                    | `{ message: string }`            | Sender (either)   |

---

## 5. Common Scenarios

### Scenario: Patient reconnects

If the patient refreshes the page or reconnects, the server disconnects the old stale socket and the new one takes its place. The evaluator receives `presence:client-disconnected` (stale) followed by `presence:client-connected` (new).

```typescript
// Patient reconnects -- just reconnect with the same token
socket.disconnect();
// Re-authenticate if token expired, then:
const newSocket = io('http://localhost:3004/ws/session', {
  transports: ['websocket'],
  auth: { token },
  reconnection: false,
});
```

### Scenario: Session already in progress

If the patient connects while a session is already running, they will start receiving events from that point onward. The evaluator can call `resume` to re-sync the patient:

```
POST /api/v1/sessions/navigate
{ "sessionId": 42, "action": "resume" }
```

### Scenario: Multiple tabs

Only **one** client socket per evaluator is allowed. If a second tab opens, the first one gets disconnected with:

```json
{ "event": "error", "data": { "message": "Replaced by a new connection" } }
```

---

## 6. Quick Reference: Patient Connection in React

```tsx
import { useEffect, useRef, useState } from 'react';
import { io, Socket } from 'socket.io-client';

function usePatientSocket(token: string | null) {
  const socketRef = useRef<Socket | null>(null);
  const [connected, setConnected] = useState(false);
  const [lastEvent, setLastEvent] = useState<{ event: string; payload: any } | null>(null);

  useEffect(() => {
    if (!token) return;

    const socket = io('http://localhost:3004/ws/session', {
      transports: ['websocket'],
      auth: { token },
      reconnection: false,
    });

    socket.on('connect', () => setConnected(true));
    socket.on('disconnect', () => setConnected(false));

    const events = [
      'session:started',
      'session:next-image',
      'session:resumed',
      'session:ended',
    ];

    events.forEach((event) => {
      socket.on(event, (payload) => setLastEvent({ event, payload }));
    });

    socket.on('error', (payload) => {
      console.error('Socket error:', payload.message);
    });

    socketRef.current = socket;

    return () => {
      socket.disconnect();
    };
  }, [token]);

  return { connected, lastEvent };
}
```

---

## 7. Quick Reference: Evaluator Connection in React

```tsx
import { useEffect, useRef, useState } from 'react';
import { io, Socket } from 'socket.io-client';

function useEvaluatorSocket(token: string | null) {
  const socketRef = useRef<Socket | null>(null);
  const [clientConnected, setClientConnected] = useState(false);

  useEffect(() => {
    if (!token) return;

    const socket = io('http://localhost:3004/ws/session', {
      transports: ['websocket'],
      auth: { token },
      reconnection: false,
    });

    socket.on('connect', () => console.log('Evaluator connected'));

    socket.on('presence:client-connected', () => setClientConnected(true));
    socket.on('presence:client-disconnected', () => setClientConnected(false));

    socketRef.current = socket;

    return () => {
      socket.disconnect();
    };
  }, [token]);

  return { clientConnected };
}
```
