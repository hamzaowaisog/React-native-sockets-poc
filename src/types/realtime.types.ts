export type UserRole = 'evaluator' | 'patient';

export interface LatencyMetrics {
  lastLatencyMs: number;
  avgLatencyMs: number;
  minLatencyMs: number;
  maxLatencyMs: number;
  sampleCount: number;
  reconnectionAttempts: number;
  failedMessages: number;
  successfulMessages: number;
}

export interface NavigateSessionResponseDto {
  action: string;
  sessionStatus: string;
  postSessionStatus: string | null;
  sessionUuid: string;
  currentImageId: number | null;
  uploadSignedUrl: string | null;
  audioKey: string | null;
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
  // Local server extension: pre-resolved image URL
  imageUrl?: string | null;
}

export interface SessionInfo {
  sessionId: string;
  evaluatorId: string;
  clientId: string;
  startedAt: number;
}

export interface ImageItem {
  id: number;
  url: string;
  signedUrl?: string;
}
