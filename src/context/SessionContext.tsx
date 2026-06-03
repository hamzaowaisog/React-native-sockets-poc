import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { LatencyMetrics, NavigateSessionResponseDto } from '../types/realtime.types';
import { useAuth } from './AuthContext';
import { useRealtime } from './RealtimeContext';
import * as AuthService from '../services/auth/AuthService';

interface SessionState {
  sessionId: string | null;
  currentImageId: number | null;
  currentImageUrl: string | null;
  uploadSignedUrl: string | null;
  audioKey: string | null;
  imageDetails: NavigateSessionResponseDto['imageDetails'];
  totalImages: number;
  processedImages: number;
  isSessionActive: boolean;
  isSessionPaused: boolean;
  isClientConnected: boolean;
  connectedClientId: string | null;
  metrics: LatencyMetrics | null;
}

interface SessionContextValue extends SessionState {
  startSession: () => Promise<void>;
  nextImage: () => Promise<void>;
  resumeSession: () => Promise<void>;
  endSession: () => Promise<void>;
  getMetrics: () => LatencyMetrics;
  // Patient-side: called by navigation after receiving session events
  onSessionEvent: (payload: NavigateSessionResponseDto) => void;
}

const SessionContext = createContext<SessionContextValue | null>(null);

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const { user, token } = useAuth();
  const { service } = useRealtime();

  const [sessionId, setSessionId] = useState<string | null>(null);
  const [currentImageId, setCurrentImageId] = useState<number | null>(null);
  const [currentImageUrl, setCurrentImageUrl] = useState<string | null>(null);
  const [uploadSignedUrl, setUploadSignedUrl] = useState<string | null>(null);
  const [audioKey, setAudioKey] = useState<string | null>(null);
  const [imageDetails, setImageDetails] = useState<NavigateSessionResponseDto['imageDetails']>(null);
  const [totalImages, setTotalImages] = useState(0);
  const [processedImages, setProcessedImages] = useState(0);
  const [isSessionActive, setIsSessionActive] = useState(false);
  const [isSessionPaused, setIsSessionPaused] = useState(false);
  const [isClientConnected, setIsClientConnected] = useState(false);
  const [connectedClientId, setConnectedClientId] = useState<string | null>(null);
  const [metrics, setMetrics] = useState<LatencyMetrics | null>(null);

  const sessionIdRef = useRef<string | null>(null);

  const applyPayload = useCallback((payload: NavigateSessionResponseDto) => {
    const sid = payload.sessionUuid || null;
    if (sid) {
      setSessionId(sid);
      sessionIdRef.current = sid;
    }
    setCurrentImageId(payload.currentImageId);
    setCurrentImageUrl(payload.imageUrl ?? null);
    setUploadSignedUrl(payload.uploadSignedUrl);
    setAudioKey(payload.audioKey);
    setImageDetails(payload.imageDetails);
    setTotalImages(payload.totalImages);
    setProcessedImages(payload.processedImages);
  }, []);

  // Evaluator: navigate via REST
  const startSession = useCallback(async () => {
    if (!token) return;
    const payload: NavigateSessionResponseDto = await AuthService.navigateSession(token, 'start', null);
    applyPayload(payload);
    setIsSessionActive(true);
    setIsSessionPaused(false);
    setMetrics(service.getLatencyMetrics());
  }, [token, applyPayload, service]);

  const nextImage = useCallback(async () => {
    if (!token) return;
    const payload: NavigateSessionResponseDto = await AuthService.navigateSession(token, 'next', sessionIdRef.current);
    applyPayload(payload);
    setMetrics(service.getLatencyMetrics());
  }, [token, applyPayload, service]);

  const resumeSession = useCallback(async () => {
    if (!token) return;
    const payload: NavigateSessionResponseDto = await AuthService.navigateSession(token, 'resume', sessionIdRef.current);
    applyPayload(payload);
    setIsSessionActive(true);
    setIsSessionPaused(false);
    setMetrics(service.getLatencyMetrics());
  }, [token, applyPayload, service]);

  const endSession = useCallback(async () => {
    if (!token) return;
    await AuthService.navigateSession(token, 'end', sessionIdRef.current);
    setIsSessionActive(false);
    setIsSessionPaused(false);
    setSessionId(null);
    sessionIdRef.current = null;
    setCurrentImageId(null);
    setCurrentImageUrl(null);
    setMetrics(service.getLatencyMetrics());
  }, [token, service]);

  const getMetrics = useCallback(() => service.getLatencyMetrics(), [service]);

  // Patient-side: handle incoming session event (called from ClientStack)
  const onSessionEvent = useCallback((payload: NavigateSessionResponseDto) => {
    applyPayload(payload);
    if (payload.action === 'start' || payload.action === 'resume') {
      setIsSessionActive(true);
      setIsSessionPaused(false);
    } else if (payload.action === 'end') {
      setIsSessionActive(false);
    }
  }, [applyPayload]);

  // Evaluator presence
  useEffect(() => {
    if (user?.role !== 'evaluator') return;
    service.onClientConnected((clientId) => {
      setIsClientConnected(true);
      setConnectedClientId(clientId ?? null);
    });
    service.onClientDisconnected(() => {
      setIsClientConnected(false);
      setConnectedClientId(null);
    });
  }, [user?.role, service]);

  // SESSION_PAUSED
  useEffect(() => {
    service.onSessionPaused(() => {
      setIsSessionPaused(true);
      setIsSessionActive(false);
    });
  }, [service]);

  // Auto-resume when evaluator socket reconnects and a session was in progress
  useEffect(() => {
    if (user?.role !== 'evaluator') return;
    service.onReconnected(() => {
      if (!sessionIdRef.current) return;
      resumeSession().catch(() => {});
    });
  }, [user?.role, service, resumeSession]);

  // Poll metrics during active session
  useEffect(() => {
    if (!isSessionActive) return;
    const interval = setInterval(() => setMetrics({ ...service.getLatencyMetrics() }), 1000);
    return () => clearInterval(interval);
  }, [isSessionActive, service]);

  const value: SessionContextValue = {
    sessionId,
    currentImageId,
    currentImageUrl,
    uploadSignedUrl,
    audioKey,
    imageDetails,
    totalImages,
    processedImages,
    isSessionActive,
    isSessionPaused,
    isClientConnected,
    connectedClientId,
    metrics,
    startSession,
    nextImage,
    resumeSession,
    endSession,
    getMetrics,
    onSessionEvent,
  };

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionContextValue {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error('useSession must be used within SessionProvider');
  return ctx;
}
