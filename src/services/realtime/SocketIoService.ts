import { io, Socket } from 'socket.io-client';
import type { IRealtimeService, LatencyMetrics } from './RealtimeService.interface';
import { createDefaultLatencyMetrics } from './RealtimeService.interface';
import type { UserRole, NavigateSessionResponseDto } from '../../types/realtime.types';
import { CONFIG } from '../../constants/config';

type SessionEventCallback = (payload: NavigateSessionResponseDto) => void;
type PresenceCallback = (clientId?: string) => void;
type SessionPausedCallback = () => void;

export class SocketIoRealtimeService implements IRealtimeService {
  private socket: Socket | null = null;
  private role: UserRole | null = null;
  private metrics = createDefaultLatencyMetrics();

  private sessionStartCallbacks: Set<SessionEventCallback> = new Set();
  private sessionNextCallbacks: Set<SessionEventCallback> = new Set();
  private sessionResumedCallbacks: Set<SessionEventCallback> = new Set();
  private sessionEndCallbacks: Set<() => void> = new Set();
  private sessionPausedCallbacks: Set<SessionPausedCallback> = new Set();
  private clientConnectedCallbacks: Set<PresenceCallback> = new Set();
  private clientDisconnectedCallbacks: Set<PresenceCallback> = new Set();
  private reconnectedCallbacks: Set<() => void> = new Set();

  async connect(token: string, role: UserRole): Promise<void> {
    if (this.socket?.connected) await this.disconnect();
    this.role = role;

    return new Promise((resolve, reject) => {
      this.socket = io(CONFIG.SOCKET_IO_URL, {
        path: CONFIG.SOCKET_IO_PATH,
        transports: ['websocket'],
        auth: { token },
        reconnection: true,
        reconnectionAttempts: 20,
        reconnectionDelay: 1000,
        reconnectionDelayMax: 5000,
      });

      let isFirstConnect = true;

      this.socket.on('connect', () => {
        console.log('[Socket] connected id=', this.socket?.id, isFirstConnect ? '(initial)' : '(reconnect)');
        if (!isFirstConnect) {
          // Reconnect after background/network loss — notify evaluator to resume session
          this.metrics.reconnectionAttempts++;
          this.reconnectedCallbacks.forEach((cb) => cb());
        }
        isFirstConnect = false;
        resolve();
      });

      this.socket.on('connect_error', (err) => {
        console.error('[Socket] connect_error', err.message);
        // Only reject on the very first connection attempt
        if (isFirstConnect) reject(err);
      });

      // Patient events
      this.socket.on('session:started', (payload: NavigateSessionResponseDto) => {
        this.sessionStartCallbacks.forEach((cb) => cb(payload));
      });

      this.socket.on('session:next-image', (payload: NavigateSessionResponseDto) => {
        this.sessionNextCallbacks.forEach((cb) => cb(payload));
      });

      this.socket.on('session:resumed', (payload: NavigateSessionResponseDto) => {
        this.sessionResumedCallbacks.forEach((cb) => cb(payload));
      });

      this.socket.on('session:ended', (_payload: NavigateSessionResponseDto) => {
        this.sessionEndCallbacks.forEach((cb) => cb());
      });

      this.socket.on('SESSION_PAUSED', (_payload: any) => {
        this.sessionPausedCallbacks.forEach((cb) => cb());
      });

      // Evaluator presence events
      this.socket.on('presence:client-connected', (payload: any) => {
        this.clientConnectedCallbacks.forEach((cb) => cb(payload?.clientId));
      });

      this.socket.on('presence:client-disconnected', (payload: any) => {
        this.clientDisconnectedCallbacks.forEach((cb) => cb(payload?.clientId));
      });

      this.socket.on('disconnect', (reason) => {
        console.log('[Socket] disconnected', reason);
      });
    });
  }

  async disconnect(): Promise<void> {
    if (this.socket) {
      this.socket.removeAllListeners();
      this.socket.disconnect();
      this.socket = null;
    }
    this.clearAllCallbacks();
  }

  notifyEvaluatorBackgrounded(sessionId: string | null): void {
    if (this.socket?.connected && sessionId) {
      this.socket.emit('EVALUATOR_BACKGROUNDED', { sessionId });
    }
  }

  sendHeartbeat(): void {
    if (this.socket?.connected) {
      this.socket.emit('presence:heartbeat');
    }
  }

  // Patient callback registration
  onSessionStart(callback: SessionEventCallback): void {
    this.sessionStartCallbacks.add(callback);
  }

  onSessionNext(callback: SessionEventCallback): void {
    this.sessionNextCallbacks.add(callback);
  }

  onSessionResumed(callback: SessionEventCallback): void {
    this.sessionResumedCallbacks.add(callback);
  }

  onSessionEnd(callback: () => void): void {
    this.sessionEndCallbacks.add(callback);
  }

  onSessionPaused(callback: SessionPausedCallback): void {
    this.sessionPausedCallbacks.add(callback);
  }

  // Evaluator presence callbacks
  onClientConnected(callback: PresenceCallback): void {
    this.clientConnectedCallbacks.add(callback);
  }

  onClientDisconnected(callback: PresenceCallback): void {
    this.clientDisconnectedCallbacks.add(callback);
  }

  onReconnected(callback: () => void): void {
    this.reconnectedCallbacks.add(callback);
  }

  getLatencyMetrics(): LatencyMetrics {
    return { ...this.metrics };
  }

  isConnected(): boolean {
    return this.socket?.connected ?? false;
  }

  private clearAllCallbacks(): void {
    this.sessionStartCallbacks.clear();
    this.sessionNextCallbacks.clear();
    this.sessionResumedCallbacks.clear();
    this.sessionEndCallbacks.clear();
    this.sessionPausedCallbacks.clear();
    this.clientConnectedCallbacks.clear();
    this.clientDisconnectedCallbacks.clear();
    this.reconnectedCallbacks.clear();
  }
}

export const socketIoRealtimeService = new SocketIoRealtimeService();
