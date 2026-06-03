import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ActivityIndicator,
  ScrollView,
  Alert,
  AppState,
} from 'react-native';
import { SafeScreenView } from '../../components/SafeScreenView';
import { useSession } from '../../context';
import { ImageController } from '../../components/ImageController';
import { PerformanceMetrics } from '../../components/PerformanceMetrics';

export function ImageControlScreen({ onEndSession }: { onEndSession: () => void }) {
  const {
    currentImageId,
    currentImageUrl,
    totalImages,
    processedImages,
    isSessionActive,
    isSessionPaused,
    isClientConnected,
    metrics,
    getMetrics,
    nextImage,
    resumeSession,
    endSession,
    connectedClientId,
  } = useSession();

  const [loading, setLoading] = useState(false);
  const appState = useRef(AppState.currentState);

  // Fast-path resume: when evaluator brings app to foreground after a pause
  useEffect(() => {
    if (!isSessionActive && !isSessionPaused) return;
    const sub = AppState.addEventListener('change', (next) => {
      if (appState.current.match(/inactive|background/) && next === 'active') {
        if (isSessionPaused) {
          resumeSession().catch(() => {});
        }
      }
      appState.current = next;
    });
    return () => sub.remove();
  }, [isSessionActive, isSessionPaused, resumeSession]);

  const handleNext = useCallback(async () => {
    setLoading(true);
    try {
      await nextImage();
    } catch (e: any) {
      Alert.alert('Error', e.message || 'Failed to advance image');
    } finally {
      setLoading(false);
    }
  }, [nextImage]);

  const handleEnd = useCallback(async () => {
    setLoading(true);
    try {
      await endSession();
      onEndSession();
    } catch {
      onEndSession();
    } finally {
      setLoading(false);
    }
  }, [endSession, onEndSession]);

  if (!isSessionActive) {
    return (
      <SafeScreenView style={styles.container}>
        <View style={styles.centered}>
          <ActivityIndicator size="large" color="#3b82f6" />
          <Text style={styles.waiting}>Starting session...</Text>
        </View>
      </SafeScreenView>
    );
  }

  return (
    <SafeScreenView style={styles.container}>
      <View style={styles.header}>
        <View style={styles.headerInfo}>
          <View style={[styles.dot, isClientConnected && styles.dotOnline]} />
          <Text style={styles.badge} numberOfLines={1}>
            {connectedClientId ? `Patient: ${connectedClientId}` : 'Patient'}
          </Text>
        </View>
        <TouchableOpacity style={styles.endButton} onPress={handleEnd} disabled={loading}>
          <Text style={styles.endButtonText}>End Session</Text>
        </TouchableOpacity>
      </View>

      <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        <ImageController
          imageUrl={currentImageUrl}
          imageIndex={currentImageId != null ? currentImageId - 1 : 0}
          totalImages={totalImages || 25}
          onNext={handleNext}
          onPrev={() => {}}
          loading={loading}
        />

        <View style={styles.progressRow}>
          <Text style={styles.progressText}>
            Image {currentImageId ?? '–'} / {totalImages || '–'}
          </Text>
          <Text style={styles.progressText}>Processed: {processedImages}</Text>
        </View>

        <PerformanceMetrics metrics={metrics ?? getMetrics()} />
      </ScrollView>
    </SafeScreenView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0f0f14' },
  centered: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  waiting: { color: '#888', marginTop: 16 },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#222',
  },
  headerInfo: { flexDirection: 'row', alignItems: 'center', flex: 1, marginRight: 8 },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: '#444', marginRight: 8 },
  dotOnline: { backgroundColor: '#22c55e' },
  badge: { color: '#22c55e', fontSize: 14, flex: 1 },
  endButton: { paddingHorizontal: 16, paddingVertical: 8, backgroundColor: '#dc2626', borderRadius: 8 },
  endButtonText: { color: '#fff', fontWeight: '600' },
  scroll: { flex: 1 },
  scrollContent: { paddingBottom: 24 },
  progressRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  progressText: { color: '#666', fontSize: 12 },
});
