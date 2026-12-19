import { mergeProfiles } from './localStorageRepository';
import type { ProfilePayload, SyncStatus } from './types';

export interface SyncResult {
  status: SyncStatus;
  payload: ProfilePayload;
  error?: string;
}

export type FetchLike = typeof fetch;

function buildProfileUrl(name: string): string {
  return `/api/v1/profile/${encodeURIComponent(name.trim())}`;
}

export async function fetchRemoteProfile(
  name: string,
  fetchImpl: FetchLike = fetch,
): Promise<{ found: boolean; payload: ProfilePayload | null }> {
  const cleanName = name.trim();
  if (!cleanName) {
    return { found: false, payload: null };
  }

  const response = await fetchImpl(buildProfileUrl(cleanName), {
    method: 'GET',
    headers: { Accept: 'application/json' },
    cache: 'no-store',
  });

  if (response.status === 404) {
    return { found: false, payload: null };
  }
  if (!response.ok) {
    throw new Error(`Profile fetch failed (${response.status})`);
  }

  const payload = (await response.json()) as ProfilePayload;
  return { found: true, payload };
}

export async function putRemoteProfile(
  payload: ProfilePayload,
  fetchImpl: FetchLike = fetch,
): Promise<ProfilePayload> {
  const cleanName = (payload.name || payload.settings.profileName).trim();
  if (!cleanName) {
    return payload;
  }

  const body: ProfilePayload = {
    ...payload,
    name: cleanName,
  };

  const response = await fetchImpl(buildProfileUrl(cleanName), {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(body),
    cache: 'no-store',
  });

  if (!response.ok) {
    throw new Error(`Profile save failed (${response.status})`);
  }

  const text = await response.text();
  if (!text) {
    return body;
  }
  try {
    return JSON.parse(text) as ProfilePayload;
  } catch {
    return body;
  }
}

export interface AuthUser {
  authenticated: boolean;
  userId: string;
  displayName: string;
}

export async function fetchAuthMe(
  fetchImpl: FetchLike = fetch,
): Promise<AuthUser | null> {
  try {
    const response = await fetchImpl('/api/v1/auth/me', {
      method: 'GET',
      headers: { Accept: 'application/json' },
      credentials: 'same-origin',
      cache: 'no-store',
    });
    if (response.status === 401 || !response.ok) {
      return null;
    }
    return (await response.json()) as AuthUser;
  } catch {
    return null;
  }
}

async function submitAuth(
  endpoint: 'register' | 'login',
  name: string,
  pin: string,
  fetchImpl: FetchLike = fetch,
): Promise<AuthUser> {
  const response = await fetchImpl(`/api/v1/auth/${endpoint}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    credentials: 'same-origin',
    body: JSON.stringify({ name: name.trim(), pin: pin.trim() }),
    cache: 'no-store',
  });
  const data = (await response.json().catch(() => ({}))) as Partial<AuthUser> & {
    error?: string;
  };
  if (!response.ok) {
    throw new Error(data.error || `Request failed (${response.status})`);
  }
  return data as AuthUser;
}

export function registerAccount(
  name: string,
  pin: string,
  fetchImpl: FetchLike = fetch,
): Promise<AuthUser> {
  return submitAuth('register', name, pin, fetchImpl);
}

export function loginAccount(
  name: string,
  pin: string,
  fetchImpl: FetchLike = fetch,
): Promise<AuthUser> {
  return submitAuth('login', name, pin, fetchImpl);
}

export async function changeAccountPin(
  currentPin: string,
  newPin: string,
  fetchImpl: FetchLike = fetch,
): Promise<void> {
  const response = await fetchImpl('/api/v1/auth/pin', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    credentials: 'same-origin',
    body: JSON.stringify({
      currentPin: currentPin.trim(),
      newPin: newPin.trim(),
    }),
    cache: 'no-store',
  });
  if (!response.ok) {
    const data = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error || `PIN change failed (${response.status})`);
  }
}

export async function logoutAccount(
  fetchImpl: FetchLike = fetch,
): Promise<void> {
  await fetchImpl('/api/v1/auth/logout', {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
  });
}

export async function syncAccountWithServer(
  local: ProfilePayload,
  displayName: string,
  fetchImpl: FetchLike = fetch,
): Promise<SyncResult> {
  try {
    const getRes = await fetchImpl('/api/v1/progress', {
      method: 'GET',
      headers: { Accept: 'application/json' },
      credentials: 'same-origin',
      cache: 'no-store',
    });

    if (getRes.status === 401) {
      return { status: 'idle', payload: local, error: 'Not signed in' };
    }
    if (getRes.status !== 404 && !getRes.ok) {
      throw new Error(`Progress fetch failed (${getRes.status})`);
    }

    const remote =
      getRes.status === 404 ? null : ((await getRes.json()) as ProfilePayload);
    const merged = mergeProfiles({ ...local, name: displayName }, remote);

    const putRes = await fetchImpl('/api/v1/progress', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      credentials: 'same-origin',
      body: JSON.stringify(merged),
      cache: 'no-store',
    });
    if (!putRes.ok) {
      throw new Error(`Progress save failed (${putRes.status})`);
    }

    const saved = (await putRes.json()) as ProfilePayload;
    const finalMerged = mergeProfiles(merged, saved);
    return {
      status: 'synced',
      payload: finalMerged,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const isNetworkError =
      err instanceof TypeError || /network|failed to fetch|load failed/i.test(message);
    return {
      status: isNetworkError ? 'offline' : 'error',
      payload: local,
      error: message,
    };
  }
}

export async function syncProfileWithServer(
  local: ProfilePayload,
  fetchImpl: FetchLike = fetch,
): Promise<SyncResult> {
  const cleanName = (local.settings.profileName || local.name).trim();
  if (!cleanName) {
    return { status: 'idle', payload: local };
  }

  try {
    const { payload: remote } = await fetchRemoteProfile(cleanName, fetchImpl);
    const merged = mergeProfiles(
      { ...local, name: cleanName },
      remote,
    );
    const saved = await putRemoteProfile(merged, fetchImpl);
    const finalMerged = mergeProfiles(merged, saved);
    return {
      status: 'synced',
      payload: finalMerged,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const isNetworkError =
      err instanceof TypeError || /network|failed to fetch|load failed/i.test(message);
    return {
      status: isNetworkError ? 'offline' : 'error',
      payload: local,
      error: message,
    };
  }
}
