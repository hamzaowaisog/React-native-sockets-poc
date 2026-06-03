import React, { useEffect } from 'react';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { WaitingScreen } from '../screens/client/WaitingScreen';
import { ImageViewerScreen } from '../screens/client/ImageViewerScreen';
import { useRealtime, useAuth } from '../context';
import type { NavigateSessionResponseDto } from '../types/realtime.types';

export type ClientStackParamList = {
  Waiting: undefined;
  ImageViewer: {
    sessionUuid: string | null;
    initialPayload: NavigateSessionResponseDto;
  };
};

const Stack = createNativeStackNavigator<ClientStackParamList>();

export function ClientStack() {
  return (
    <Stack.Navigator
      screenOptions={{
        headerShown: false,
        contentStyle: { backgroundColor: '#0f0f14' },
      }}
    >
      <Stack.Screen name="Waiting" component={WaitingWrapper} />
      <Stack.Screen name="ImageViewer" component={ImageViewerWrapper} />
    </Stack.Navigator>
  );
}

function WaitingWrapper({ navigation }: any) {
  const { service } = useRealtime();
  const { logout } = useAuth();

  useEffect(() => {
    const goToViewer = (payload: NavigateSessionResponseDto) => {
      navigation.navigate('ImageViewer', {
        sessionUuid: payload.sessionUuid ?? null,
        initialPayload: payload,
      });
    };
    service.onSessionStart(goToViewer);
    service.onSessionResumed(goToViewer);
    return () => {
      service.onSessionStart(() => {});
      service.onSessionResumed(() => {});
    };
  }, [service, navigation]);

  return <WaitingScreen onLogout={logout} />;
}

function ImageViewerWrapper({ navigation, route }: any) {
  const sessionUuid: string | null = route.params?.sessionUuid ?? null;
  const initialPayload: NavigateSessionResponseDto | null =
    route.params?.initialPayload ?? null;
  const { logout } = useAuth();

  return (
    <ImageViewerScreen
      sessionUuid={sessionUuid}
      initialPayload={initialPayload}
      onSessionEnd={() => navigation.navigate('Waiting')}
      onSessionPaused={() => navigation.navigate('Waiting')}
      onLogout={logout}
    />
  );
}
