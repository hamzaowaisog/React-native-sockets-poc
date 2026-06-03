import { CONFIG } from '../../constants/config';
import type { UserRole } from '../../types/realtime.types';

export interface AuthUser {
  id: string;
  name: string;
  role: UserRole;
  email: string;
}

export interface LoginCredentials {
  email: string;
  password: string;
  role: UserRole;
}

export interface AuthResult {
  user: AuthUser;
  token: string;
}

export async function login(credentials: LoginCredentials): Promise<AuthResult> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  let res: Response;
  try {
    res = await fetch(`${CONFIG.API_BASE_URL}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: credentials.email,
        password: credentials.password,
        role: credentials.role,
      }),
      signal: controller.signal,
    });
  } catch (err: any) {
    throw new Error(err?.name === 'AbortError' ? 'Server unreachable (timeout)' : 'Network error — is the server running?');
  } finally {
    clearTimeout(timeout);
  }
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err?.message || 'Login failed');
  }
  const json = await res.json();
  const data = json.data;
  return {
    token: data.access_token,
    user: {
      id: data.user.id,
      email: data.user.email,
      name: data.user.name || data.user.email,
      role: data.user.role as UserRole,
    },
  };
}

export async function navigateSession(
  token: string,
  action: 'start' | 'next' | 'resume' | 'end',
  sessionId?: string | null,
): Promise<any> {
  const body: Record<string, any> = { action };
  if (sessionId) body.sessionId = sessionId;

  const res = await fetch(`${CONFIG.API_BASE_URL}/api/v1/sessions/navigate`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err?.message || `Navigation action "${action}" failed`);
  }
  const json = await res.json();
  return json.data;
}
