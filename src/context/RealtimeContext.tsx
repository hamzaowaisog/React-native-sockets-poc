import React, { createContext, useContext, useMemo } from 'react';
import type { IRealtimeService } from '../services/realtime/RealtimeService.interface';
import { socketIoRealtimeService } from '../services/realtime';

interface RealtimeContextValue {
  service: IRealtimeService;
}

const RealtimeContext = createContext<RealtimeContextValue | null>(null);

export function RealtimeProvider({ children }: { children: React.ReactNode }) {
  const value = useMemo<RealtimeContextValue>(
    () => ({ service: socketIoRealtimeService }),
    [],
  );
  return <RealtimeContext.Provider value={value}>{children}</RealtimeContext.Provider>;
}

export function useRealtime(): RealtimeContextValue {
  const ctx = useContext(RealtimeContext);
  if (!ctx) throw new Error('useRealtime must be used within RealtimeProvider');
  return ctx;
}
