const getEnv = (key: string, fallback: string): string => {
  if (typeof global !== 'undefined' && (global as any).__CONFIG__?.[key]) {
    return (global as any).__CONFIG__[key];
  }
  return fallback;
};

const HOST_IP = getEnv('HOST_IP', 'localhost');
const BASE = `http://${HOST_IP}:3001`;

export const CONFIG = {
  HOST_IP,
  API_BASE_URL: getEnv('API_BASE_URL', BASE),
  // Socket.IO path matches server: /ws/session
  SOCKET_IO_URL: getEnv('SOCKET_IO_URL', BASE),
  SOCKET_IO_PATH: '/ws/session',
} as const;
