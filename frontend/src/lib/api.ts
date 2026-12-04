import type { AdminState, PublicStatus, Settings } from '@shared/protocol';

export interface SessionInfoResponse {
  viewerId: string;
  nickname: string | null;
  admin: boolean;
  mode: 'dev' | 'live';
  version: string;
  protocol: number;
}

async function parse<T>(response: Response): Promise<T> {
  const text = await response.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  if (!response.ok) {
    const message =
      body && typeof body === 'object' && 'error' in body
        ? String((body as { error: unknown }).error)
        : body && typeof body === 'object' && 'message' in body
          ? String((body as { message: unknown }).message)
          : `Request failed (${response.status})`;
    throw new Error(message);
  }
  return body as T;
}

export async function getSession(): Promise<SessionInfoResponse> {
  return parse<SessionInfoResponse>(await fetch('/api/session', { credentials: 'same-origin' }));
}

export async function getPublicStatus(): Promise<PublicStatus> {
  return parse<PublicStatus>(await fetch('/api/status', { credentials: 'same-origin' }));
}

export async function getAdminState(): Promise<AdminState> {
  return parse<AdminState>(
    await fetch('/api/admin/state', { credentials: 'same-origin', cache: 'no-store' }),
  );
}

export async function adminLogin(password: string): Promise<void> {
  await parse(
    await fetch('/api/admin/login', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    }),
  );
}

export async function adminLogout(): Promise<void> {
  await parse(
    await fetch('/api/admin/logout', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    }),
  );
}

export async function adminAction<T = { ok: boolean; message?: string }>(
  path: string,
  body: Record<string, unknown> = {},
): Promise<T> {
  return parse<T>(
    await fetch(path, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );
}

export async function saveSettings(patch: Partial<Settings>): Promise<{ ok: boolean; settings: Settings }> {
  return adminAction<{ ok: boolean; settings: Settings }>('/api/admin/settings', patch);
}
