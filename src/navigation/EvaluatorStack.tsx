import React from 'react';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { ClientSelectionScreen } from '../screens/evaluator/ClientSelectionScreen';
import { ImageControlScreen } from '../screens/evaluator/ImageControlScreen';
import { PerformanceMetricsScreen } from '../screens/evaluator/PerformanceMetricsScreen';
import { useAuth } from '../context';

export type EvaluatorStackParamList = {
  ClientSelection: undefined;
  ImageControl: undefined;
  PerformanceMetrics: undefined;
};

const Stack = createNativeStackNavigator<EvaluatorStackParamList>();

export function EvaluatorStack() {
  const { logout } = useAuth();

  return (
    <Stack.Navigator screenOptions={{ headerShown: false, contentStyle: { backgroundColor: '#0f0f14' } }}>
      <Stack.Screen name="ClientSelection">
        {({ navigation }) => (
          <ClientSelectionScreen
            onBack={logout}
            onStartSession={() => navigation.navigate('ImageControl')}
          />
        )}
      </Stack.Screen>
      <Stack.Screen name="ImageControl">
        {({ navigation }) => (
          <ImageControlScreen
            onEndSession={() => navigation.navigate('PerformanceMetrics')}
          />
        )}
      </Stack.Screen>
      <Stack.Screen name="PerformanceMetrics">
        {({ navigation }) => (
          <PerformanceMetricsScreen
            onDone={() => navigation.navigate('ClientSelection')}
          />
        )}
      </Stack.Screen>
    </Stack.Navigator>
  );
}
