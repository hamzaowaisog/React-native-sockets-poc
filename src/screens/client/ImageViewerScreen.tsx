import React, { useEffect, useState, useRef } from 'react';
import { View, Text, StyleSheet, ActivityIndicator, TouchableOpacity } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { SafeScreenView } from '../../components/SafeScreenView';
import { useRealtime, useAuth } from '../../context';
import { ImageViewer } from '../../components/ImageViewer';
import { getRecordingAdapter } from '../../services/audio/RecordingAdapter';
import { submitSegment } from '../../services/session/SegmentService';
import type { NavigateSessionResponseDto } from '../../types/realtime.types';

export function ImageViewerScreen({
  sessionUuid,
  initialPayload,
  onSessionEnd,
  onSessionPaused,
  onLogout,
}: {
  sessionUuid: string | null;
  initialPayload: NavigateSessionResponseDto | null;
  onSessionEnd: () => void;
  onSessionPaused: () => void;
  onLogout?: () => void;
}) {
  const { service } = useRealtime();
  const { user } = useAuth();
  const [currentPayload, setCurrentPayload] = useState<NavigateSessionResponseDto | null>(initialPayload);
  const [loading, setLoading] = useState(!initialPayload?.currentImageId);
  const [segmentsSent, setSegmentsSent] = useState(0);
  const [lastSegmentStatus, setLastSegmentStatus] = useState('');

  const previousRef = useRef<{ imageId: number; uploadSignedUrl: string | null; audioKey: string | null } | null>(null);
  const recordingStartedRef = useRef(false);
  const sentImageIdsRef = useRef<Set<number>>(new Set());

  // Start recording for the first image delivered via session:started
  useEffect(() => {
    if (!initialPayload?.currentImageId) return;
    const recorder = getRecordingAdapter();
    previousRef.current = {
      imageId: initialPayload.currentImageId,
      uploadSignedUrl: initialPayload.uploadSignedUrl,
      audioKey: initialPayload.audioKey,
    };
    recordingStartedRef.current = true;
    recorder.startRecording().catch(() => {});
  }, []); // intentionally runs once on mount

  useEffect(() => {
    const recorder = getRecordingAdapter();

    const handleImageEvent = async (payload: NavigateSessionResponseDto) => {
      const prev = previousRef.current;
      const newImageId = payload.currentImageId;
      const isNewImage = newImageId != null && (prev === null || prev.imageId !== newImageId);

      // Submit segment for previous image when advancing
      if (prev !== null && recordingStartedRef.current && isNewImage) {
        const audioBase64 = await recorder.stopRecording().catch(() => null);
        submitSegment({
          sessionId: sessionUuid ?? undefined,
          evaluatorId: undefined,
          clientId: user?.id ?? undefined,
          imageIndex: prev.imageId - 1,
          signedUrl: prev.uploadSignedUrl ?? null,
          audioBase64,
        })
          .then(() => {
            if (prev.imageId != null) sentImageIdsRef.current.add(prev.imageId);
            setSegmentsSent((n) => n + 1);
            setLastSegmentStatus(`Segment sent: image ${prev.imageId}`);
          })
          .catch((e) => setLastSegmentStatus(`Segment failed: ${e.message}`));
      }

      if (isNewImage) {
        recordingStartedRef.current = true;
        await recorder.startRecording();
      }

      if (newImageId != null) {
        previousRef.current = {
          imageId: newImageId,
          uploadSignedUrl: payload.uploadSignedUrl,
          audioKey: payload.audioKey,
        };
      }

      setCurrentPayload(payload);
      setLoading(false);
      if (prev === null && newImageId != null) {
        setLastSegmentStatus(`Recording started for image ${newImageId}`);
      }
    };

    const handleEnd = async () => {
      const prev = previousRef.current;
      const alreadySent = prev != null && sentImageIdsRef.current.has(prev.imageId);
      if (prev != null && recordingStartedRef.current && !alreadySent) {
        const audioBase64 = await recorder.stopRecording().catch(() => null);
        submitSegment({
          sessionId: sessionUuid ?? undefined,
          evaluatorId: undefined,
          clientId: user?.id ?? undefined,
          imageIndex: prev.imageId - 1,
          signedUrl: prev.uploadSignedUrl ?? null,
          audioBase64,
        })
          .then(() => setSegmentsSent((n) => n + 1))
          .catch(() => {});
      }
      previousRef.current = null;
      recordingStartedRef.current = false;
      sentImageIdsRef.current.clear();
      onSessionEnd();
    };

    const handlePaused = async () => {
      const prev = previousRef.current;
      if (prev != null && recordingStartedRef.current) {
        await recorder.stopRecording().catch(() => {});
      }
      recordingStartedRef.current = false;
      onSessionPaused();
    };

    service.onSessionNext(handleImageEvent);
    service.onSessionResumed(handleImageEvent);
    service.onSessionEnd(handleEnd);
    service.onSessionPaused(handlePaused);

    return () => {
      service.onSessionNext(() => {});
      service.onSessionResumed(() => {});
      service.onSessionEnd(() => {});
      service.onSessionPaused(() => {});
    };
  }, [service, onSessionEnd, onSessionPaused, sessionUuid, user?.id]);

  const insets = useSafeAreaInsets();
  const imageUrl = currentPayload?.imageUrl ?? null;
  const imageId = currentPayload?.currentImageId ?? null;

  return (
    <SafeScreenView style={styles.container} edges={['left', 'right', 'bottom']} backgroundColor="#000">
      <View style={[styles.badgeRow, { top: insets.top + 8 }]}>
        <View style={styles.badge}>
          <Text style={styles.badgeText} numberOfLines={1}>
            Session active
          </Text>
        </View>
        {onLogout ? (
          <TouchableOpacity style={styles.logoutButton} onPress={onLogout}>
            <Text style={styles.logoutText}>Logout</Text>
          </TouchableOpacity>
        ) : null}
      </View>

      {loading || !imageUrl ? (
        <View style={styles.centered}>
          <ActivityIndicator size="large" color="#3b82f6" />
          <Text style={styles.waiting}>Waiting for first image...</Text>
        </View>
      ) : (
        <>
          <ImageViewer imageUrl={imageUrl} imageIndex={imageId != null ? imageId - 1 : 0} />
          <View style={[styles.outputBar, { paddingBottom: 10 + insets.bottom }]}>
            <Text style={styles.outputText}>Image {imageId} • Recording</Text>
            <Text style={styles.outputText}>Segments sent: {segmentsSent}</Text>
            {lastSegmentStatus ? (
              <Text style={styles.outputStatus} numberOfLines={1}>{lastSegmentStatus}</Text>
            ) : null}
          </View>
        </>
      )}
    </SafeScreenView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#000' },
  badgeRow: {
    position: 'absolute',
    left: 16,
    right: 16,
    zIndex: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  badge: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.6)',
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 8,
    alignItems: 'center',
    marginRight: 8,
  },
  badgeText: { color: '#22c55e', fontSize: 14 },
  logoutButton: { paddingVertical: 8, paddingHorizontal: 12 },
  logoutText: { color: '#93c5fd', fontSize: 14 },
  centered: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  waiting: { color: '#888', marginTop: 16 },
  outputBar: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    backgroundColor: 'rgba(0,0,0,0.85)',
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderTopWidth: 1,
    borderTopColor: '#333',
  },
  outputText: { color: '#a5b4fc', fontSize: 12 },
  outputStatus: { color: '#22c55e', fontSize: 11, marginTop: 4 },
});
