import React, { useEffect, useState } from 'react';
import { NavigationContainer } from '@react-navigation/native';
import { useAuth } from '../context';
import { useRealtime } from '../context';
import { AuthStack } from './AuthStack';
import { EvaluatorStack } from './EvaluatorStack';
import { ClientStack } from './ClientStack';

export function RootNavigator() {
  const { user, token } = useAuth();
  const { service } = useRealtime();
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    if (!user || !token) {
      setConnected(false);
      service.disconnect();
      return;
    }

    let mounted = true;
    service.connect(token, user.role).then(() => {
      if (mounted) setConnected(true);
    }).catch((err) => {
      console.warn('[RootNavigator] socket connect failed:', err?.message);
      if (mounted) setConnected(false);
    });

    return () => {
      mounted = false;
      service.disconnect();
    };
  }, [user?.id, token, service]);

  if (!user) {
    return (
      <NavigationContainer>
        <AuthStack />
      </NavigationContainer>
    );
  }

  if (user.role === 'evaluator') {
    return (
      <NavigationContainer>
        <EvaluatorStack />
      </NavigationContainer>
    );
  }

  // patient role
  return (
    <NavigationContainer>
      <ClientStack />
    </NavigationContainer>
  );
}
