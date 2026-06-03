import type { LatencyMetrics, NavigateSessionResponseDto } from '../../types/realtime.types';
import type { UserRole } from '../../types/realtime.types';

export type { LatencyMetrics };

export interface IRealtimeService {
  connect(token: string, role: UserRole): Promise<void>;
  disconnect(): Promise<void>;

  // Patient listeners
  onSessionStart(callback: (payload: NavigateSessionResponseDto) => void): void;
  onSessionNext(callback: (payload: NavigateSessionResponseDto) => void): void;
  onSessionResumed(callback: (payload: NavigateSessionResponseDto) => void): void;
  onSessionEnd(callback: () => void): void;
  onSessionPaused(callback: () => void): void;

  // Evaluator presence listeners
  onClientConnected(callback: (clientId?: string) => void): void;
  onClientDisconnected(callback: (clientId?: string) => void): void;

  // Evaluator disconnect signal (fast-path for graceful background)
  notifyEvaluatorBackgrounded(sessionId: string | null): void;

  // Fires when socket auto-reconnects (evaluator uses this to resume session)
  onReconnected(callback: () => void): void;

  getLatencyMetrics(): LatencyMetrics;
  isConnected(): boolean;
}

export const createDefaultLatencyMetrics = (): LatencyMetrics => ({
  lastLatencyMs: 0,
  avgLatencyMs: 0,
  minLatencyMs: Infinity,
  maxLatencyMs: 0,
  sampleCount: 0,
  reconnectionAttempts: 0,
  failedMessages: 0,
  successfulMessages: 0,
});
