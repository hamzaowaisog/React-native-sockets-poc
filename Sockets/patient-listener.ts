/**
 * patient-listener.ts
 *
 * Connects a patient socket to the evaluator's room and logs every event.
 * The patient auto-joins the evaluator room on connect — no explicit
 * session:join is needed. Trigger start/next/end from the evaluator
 * (Swagger / Postman) and watch the events arrive here.
 *
 *   npx -y tsx "Sockets/patient-listener.ts"
 */
import * as fs from 'fs';
import * as path from 'path';
import { io as ioClient, Socket } from 'socket.io-client';

interface TestConfig {
  baseUrl: string;
  wsUrl: string;
  patientClientId: string;
  patientClientPassword: string;
}

const configPath = process.env.CONFIG || 'Sockets/config.json';
const raw = fs.readFileSync(path.resolve(configPath), 'utf-8');
const config: TestConfig = JSON.parse(raw);

function log(tag: string, ...args: unknown[]) {
  const ts = new Date().toISOString().slice(11, 19);
  console.log(`[${ts}] [${tag}]`, ...args);
}

async function run() {
  // Login
  log('AUTH', 'Logging in patient...');
  const res = await fetch(`${config.baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: config.patientClientId,
      password: config.patientClientPassword,
      role: 'patient',
    }),
  });
  const { data } = await res.json();
  console.log(data);
  const token = data.access_token;
  log('AUTH', `Logged in (userId=${data.user.id})`);
  console.log();

  // Connect socket
  log('WS', `Connecting to ${config.wsUrl} ...`);
  const socket: Socket = ioClient(config.wsUrl, {
    auth: { token },
    transports: ['websocket'],
    reconnection: false,
  });

  socket.on('connect', () => {
    log('WS', `Connected (id=${socket.id})`);

    console.log();
    console.log('Connected to evaluator room. Listening for events...');
    console.log('Trigger start/next/end from Swagger. Press Ctrl+C to exit.');
    console.log('-'.repeat(50));
  });

  socket.on('connect_error', (err: Error) => {
    log('ERROR', `Connection failed: ${err.message}`);
    socket.disconnect();
    process.exit(1);
  });

  socket.on('disconnect', (reason: Socket.DisconnectReason) => {
    log('WS', `Disconnected: ${reason}`);
  });

  // Log all events
  const events = [
    'session:started',
    'session:next-image',
    'session:resumed',
    'session:ended',
    'presence:client-connected',
    'presence:client-disconnected',
    'presence:heartbeat-ack',
    'error',
  ];

  for (const event of events) {
    socket.on(event, (payload: any) => {
      log('RECV', `"${event}"`);
      console.log(JSON.stringify(payload, null, 2));
      console.log('-'.repeat(50));
    });
  }
}

run().catch(err => {
  console.error('Failed:', err);
  process.exit(1);
});
