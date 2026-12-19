export const BASE_URL = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/+$/, '');

export const getAuthToken = (): string | null => {
  return localStorage.getItem('admin_access_token');
};

export const setAuthToken = (token: string) => {
  localStorage.setItem('admin_access_token', token);
};

export const getRefreshToken = (): string | null => {
  return localStorage.getItem('admin_refresh_token');
};

export const setRefreshToken = (token: string) => {
  localStorage.setItem('admin_refresh_token', token);
};

export const removeAuthToken = () => {
  localStorage.removeItem('admin_access_token');
  localStorage.removeItem('admin_refresh_token');
  localStorage.removeItem('admin_selected_community');
};

export const getSelectedCommunity = (): string | null => {
  return localStorage.getItem('admin_selected_community');
};

export const setSelectedCommunity = (communityId: string) => {
  localStorage.setItem('admin_selected_community', communityId);
};

let refreshPromise: Promise<string | null> | null = null;
let lastRefreshRejected = false;

export const refreshAccessToken = async (): Promise<string | null> => {
  const refreshToken = getRefreshToken();
  if (!refreshToken) {
    lastRefreshRejected = true;
    return null;
  }

  if (refreshPromise) {
    return refreshPromise;
  }

  lastRefreshRejected = false;
  refreshPromise = (async () => {
    try {
      const response = await fetch(`${BASE_URL}/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken }),
      });

      const data = await response.json().catch(() => ({}));
      const nextAccessToken =
        data.data?.accessToken || data.data?.access_token || data.accessToken || data.access_token;
      const nextRefreshToken =
        data.data?.refreshToken || data.data?.refresh_token || data.refreshToken || data.refresh_token;

      if (response.ok && data.success !== false && nextAccessToken) {
        setAuthToken(nextAccessToken);
        if (nextRefreshToken) {
          setRefreshToken(nextRefreshToken);
        }
        lastRefreshRejected = false;
        return nextAccessToken as string;
      }

      if (response.status === 401 || response.status === 403) {
        lastRefreshRejected = true;
      }
      return null;
    } catch {
      // Transient network error: keep tokens so user isn't logged out unexpectedly
      return null;
    } finally {
      refreshPromise = null;
    }
  })();

  return refreshPromise;
};

export const isTokenExpiringSoon = (token: string | null, bufferSeconds = 120): boolean => {
  if (!token) return true;
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return false;
    const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
    if (!payload.exp) return false;
    const now = Math.floor(Date.now() / 1000);
    // Cap buffer to 25% of token TTL (min 30s) so short-lived tokens don't trigger immediate refresh loops
    const effectiveBuffer =
      typeof payload.iat === 'number' && payload.exp > payload.iat
        ? Math.min(bufferSeconds, Math.max(30, Math.floor((payload.exp - payload.iat) * 0.25)))
        : bufferSeconds;
    return payload.exp - now < effectiveBuffer;
  } catch {
    return false;
  }
};

interface RequestOptions {
  body?: any;
  headers?: Record<string, string>;
  skipAuthRefresh?: boolean;
}

const makeRequest = async (endpoint: string, method: string, options: RequestOptions = {}): Promise<any> => {
  const cleanEndpoint = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  const isAuthEndpoint = cleanEndpoint.includes('/auth/login') ||
                         cleanEndpoint.includes('/auth/verify-otp') ||
                         cleanEndpoint.includes('/auth/refresh');

  let token = getAuthToken();
  if (!isAuthEndpoint && !options.skipAuthRefresh && token && isTokenExpiringSoon(token, 30) && getRefreshToken()) {
    const refreshed = await refreshAccessToken();
    if (refreshed) {
      token = refreshed;
    }
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...options.headers,
  };

  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const response = await fetch(`${BASE_URL}${cleanEndpoint}`, {
    method,
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });

  const data = await response.json().catch(() => ({}));

  if (response.status === 401) {
    if (!isAuthEndpoint && !options.skipAuthRefresh) {
      const newToken = await refreshAccessToken();
      if (newToken) {
        // Retry the request with the refreshed token
        return makeRequest(endpoint, method, { ...options, skipAuthRefresh: true });
      }
      if (!lastRefreshRejected && getRefreshToken()) {
        throw new Error('Unable to refresh session due to a network or server error. Please try again.');
      }
    }

    removeAuthToken();
    window.location.reload();
    throw new Error('Session expired. Please log in again.');
  }

  if (!response.ok) {
    if (data.errors && Array.isArray(data.errors) && data.errors.length > 0) {
      const errorMsg = data.errors.map((e: any) => e.message).join(' | ');
      throw new Error(errorMsg);
    }
    throw new Error(data.message || 'Something went wrong');
  }

  return data;
};

export const apiGet = (endpoint: string) => makeRequest(endpoint, 'GET');
export const apiPost = (endpoint: string, body: any) => makeRequest(endpoint, 'POST', { body });
export const apiPut = (endpoint: string, body: any) => makeRequest(endpoint, 'PUT', { body });
export const apiDelete = (endpoint: string) => makeRequest(endpoint, 'DELETE');

