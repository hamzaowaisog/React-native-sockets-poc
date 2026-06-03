import React from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ActivityIndicator,
  TextInput,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { SafeScreenView } from '../../components/SafeScreenView';
import { useAuth } from '../../context';
import type { UserRole } from '../../types/realtime.types';

export function LoginScreen({ onSelectRole }: { onSelectRole: (role: UserRole) => void }) {
  return (
    <SafeScreenView style={styles.container}>
      <Text style={styles.title}>Real-Time Image Sync</Text>
      <Text style={styles.subtitle}>Select your role to continue</Text>
      <TouchableOpacity style={styles.button} onPress={() => onSelectRole('evaluator')} activeOpacity={0.8}>
        <Text style={styles.buttonText}>Evaluator</Text>
        <Text style={styles.hint}>Control images, start sessions</Text>
      </TouchableOpacity>
      <TouchableOpacity style={[styles.button, styles.buttonPatient]} onPress={() => onSelectRole('patient')} activeOpacity={0.8}>
        <Text style={styles.buttonText}>Patient / Client</Text>
        <Text style={styles.hint}>View images in real time</Text>
      </TouchableOpacity>
    </SafeScreenView>
  );
}

export function EvaluatorLoginScreen({ onSuccess, onBack }: { onSuccess: () => void; onBack: () => void }) {
  const { login, isLoading, error, clearError } = useAuth();
  const [email, setEmail] = React.useState('evaluator1');
  const [password, setPassword] = React.useState('eval1');
  const insets = useSafeAreaInsets();

  const handleLogin = async () => {
    clearError();
    try {
      await login(email, password, 'evaluator');
      onSuccess();
    } catch {}
  };

  return (
    <SafeScreenView style={styles.container}>
      <TouchableOpacity style={[styles.backButton, { top: Math.max(insets.top, 12) }]} onPress={onBack}>
        <Text style={styles.backButtonText}>← Back</Text>
      </TouchableOpacity>
      <Text style={styles.title}>Evaluator Login</Text>
      <View style={styles.form}>
        <Text style={styles.label}>Email / ID</Text>
        <TextInput
          style={styles.input}
          value={email}
          onChangeText={setEmail}
          placeholder="e.g. evaluator1"
          placeholderTextColor="#666"
          autoCapitalize="none"
          keyboardType="email-address"
          editable={!isLoading}
        />
        <Text style={styles.label}>Password</Text>
        <TextInput
          style={styles.input}
          value={password}
          onChangeText={setPassword}
          placeholder="password"
          placeholderTextColor="#666"
          secureTextEntry
          editable={!isLoading}
        />
        <Text style={styles.credentialsHint}>Local: evaluator1 / eval1  or  evaluator2 / eval2</Text>
        {error ? <Text style={styles.error}>{error}</Text> : null}
        <TouchableOpacity style={[styles.button, styles.loginButton]} onPress={handleLogin} disabled={isLoading}>
          {isLoading ? <ActivityIndicator color="#fff" /> : <Text style={styles.buttonText}>Login</Text>}
        </TouchableOpacity>
      </View>
    </SafeScreenView>
  );
}

export function PatientLoginScreen({ onSuccess, onBack }: { onSuccess: () => void; onBack: () => void }) {
  const { login, isLoading, error, clearError } = useAuth();
  const [email, setEmail] = React.useState('client1');
  const [password, setPassword] = React.useState('client1');
  const insets = useSafeAreaInsets();

  const handleLogin = async () => {
    clearError();
    try {
      await login(email, password, 'patient');
      onSuccess();
    } catch {}
  };

  return (
    <SafeScreenView style={styles.container}>
      <TouchableOpacity style={[styles.backButton, { top: Math.max(insets.top, 12) }]} onPress={onBack}>
        <Text style={styles.backButtonText}>← Back</Text>
      </TouchableOpacity>
      <Text style={styles.title}>Patient Login</Text>
      <View style={styles.form}>
        <Text style={styles.label}>Email / ID</Text>
        <TextInput
          style={styles.input}
          value={email}
          onChangeText={setEmail}
          placeholder="e.g. client1"
          placeholderTextColor="#666"
          autoCapitalize="none"
          keyboardType="email-address"
          editable={!isLoading}
        />
        <Text style={styles.label}>Password</Text>
        <TextInput
          style={styles.input}
          value={password}
          onChangeText={setPassword}
          placeholder="password"
          placeholderTextColor="#666"
          secureTextEntry
          editable={!isLoading}
        />
        <Text style={styles.credentialsHint}>Local: client1 / client1  or  client2 / client2</Text>
        {error ? <Text style={styles.error}>{error}</Text> : null}
        <TouchableOpacity style={[styles.button, styles.loginButton]} onPress={handleLogin} disabled={isLoading}>
          {isLoading ? <ActivityIndicator color="#fff" /> : <Text style={styles.buttonText}>Login</Text>}
        </TouchableOpacity>
      </View>
    </SafeScreenView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, justifyContent: 'center', padding: 24, backgroundColor: '#0f0f14' },
  title: { fontSize: 24, fontWeight: '700', color: '#fff', textAlign: 'center', marginBottom: 8 },
  subtitle: { fontSize: 16, color: '#888', textAlign: 'center', marginBottom: 32 },
  button: { backgroundColor: '#3b82f6', padding: 20, borderRadius: 12, marginBottom: 16, alignItems: 'center' },
  buttonPatient: { backgroundColor: '#059669' },
  buttonText: { color: '#fff', fontSize: 18, fontWeight: '600' },
  hint: { color: 'rgba(255,255,255,0.8)', fontSize: 12, marginTop: 4 },
  backButton: { position: 'absolute', left: 24 },
  backButtonText: { color: '#3b82f6', fontSize: 16 },
  form: { marginTop: 24 },
  label: { color: '#aaa', fontSize: 14, marginBottom: 4 },
  input: { color: '#fff', fontSize: 16, padding: 12, borderWidth: 1, borderColor: '#333', borderRadius: 8, marginBottom: 16 },
  credentialsHint: { color: '#666', fontSize: 12, marginBottom: 8 },
  error: { color: '#ef4444', marginBottom: 12 },
  loginButton: { marginTop: 16 },
});
