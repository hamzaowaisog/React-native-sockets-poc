/**
 * Evaluator: wait for patient to connect via presence events, then start session.
 */

import React from 'react';
import { View, Text, StyleSheet, TouchableOpacity, ActivityIndicator } from 'react-native';
import { SafeScreenView } from '../../components/SafeScreenView';
import { useSession } from '../../context';

export function ClientSelectionScreen({
  onStartSession,
  onBack,
}: {
  onStartSession: () => void;
  onBack: () => void;
}) {
  const { isClientConnected, connectedClientId, startSession } = useSession();
  const [starting, setStarting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const handleStart = async () => {
    setStarting(true);
    setError(null);
    try {
      await startSession();
      onStartSession();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to start session');
    } finally {
      setStarting(false);
    }
  };

  return (
    <SafeScreenView style={styles.container}>
      <View style={styles.header}>
        <TouchableOpacity onPress={onBack}>
          <Text style={styles.backText}>← Logout</Text>
        </TouchableOpacity>
        <Text style={styles.title}>Session Setup</Text>
      </View>

      <View style={styles.body}>
        {isClientConnected ? (
          <>
            <View style={styles.connectedBadge}>
              <View style={styles.dot} />
              <Text style={styles.connectedText}>
                Patient connected{connectedClientId ? `: ${connectedClientId}` : ''}
              </Text>
            </View>
            <Text style={styles.hint}>Ready to start the session</Text>
            {error ? <Text style={styles.error}>{error}</Text> : null}
            <TouchableOpacity
              style={[styles.startButton, starting && styles.startButtonDisabled]}
              onPress={handleStart}
              disabled={starting}
              activeOpacity={0.8}
            >
              {starting ? (
                <ActivityIndicator color="#fff" />
              ) : (
                <Text style={styles.startButtonText}>Start Session</Text>
              )}
            </TouchableOpacity>
          </>
        ) : (
          <>
            <ActivityIndicator size="large" color="#3b82f6" />
            <Text style={styles.waitingTitle}>Waiting for patient</Text>
            <Text style={styles.waitingSubtitle}>
              Ask the patient to log in and connect. The session button will appear when they're ready.
            </Text>
          </>
        )}
      </View>
    </SafeScreenView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0f0f14' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#222',
    gap: 16,
  },
  backText: { color: '#3b82f6', fontSize: 16 },
  title: { color: '#fff', fontSize: 20, fontWeight: '600' },
  body: { flex: 1, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 32 },
  connectedBadge: { flexDirection: 'row', alignItems: 'center', marginBottom: 8 },
  dot: { width: 10, height: 10, borderRadius: 5, backgroundColor: '#22c55e', marginRight: 8 },
  connectedText: { color: '#22c55e', fontSize: 16, fontWeight: '600' },
  hint: { color: '#888', fontSize: 14, marginBottom: 24 },
  error: { color: '#ef4444', marginBottom: 12, textAlign: 'center' },
  waitingTitle: { color: '#fff', fontSize: 20, fontWeight: '600', marginTop: 24 },
  waitingSubtitle: { color: '#888', fontSize: 14, textAlign: 'center', marginTop: 8 },
  startButton: {
    backgroundColor: '#3b82f6',
    paddingHorizontal: 40,
    paddingVertical: 16,
    borderRadius: 12,
    alignItems: 'center',
    minWidth: 200,
  },
  startButtonDisabled: { opacity: 0.6 },
  startButtonText: { color: '#fff', fontSize: 18, fontWeight: '600' },
});
