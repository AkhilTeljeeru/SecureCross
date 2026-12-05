const VERCEL_DEFAULT_BACKEND_ORIGIN = 'https://securecrosss.onrender.com';

function stripTrailingSlash(value: string): string {
  return value.replace(/\/+$/, '');
}

export function resolveApiBaseUrl(): string {
  const configured = import.meta.env.VITE_API_BASE_URL?.trim();
  if (configured) {
    const clean = stripTrailingSlash(configured);
    return clean.endsWith('/api/v1') ? clean : `${clean}/api/v1`;
  }
  return '/api/v1';
}

export const API_BASE_URL = resolveApiBaseUrl();

export function resolveNotificationsWsUrl(params?: {
  ticket?: string | null;
  clientId?: string | null;
}): string {
  const explicitWs = import.meta.env.VITE_WS_URL?.trim();
  let baseWsUrl: string;

  if (explicitWs) {
    const clean = stripTrailingSlash(explicitWs);
    baseWsUrl = clean.endsWith('/ws/notifications') ? clean : `${clean}/ws/notifications`;
  } else {
    const configuredApi = import.meta.env.VITE_API_BASE_URL?.trim();
    if (configuredApi && /^https?:\/\//i.test(configuredApi)) {
      const parsed = new URL(configuredApi);
      const wsProto = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
      baseWsUrl = `${wsProto}//${parsed.host}/ws/notifications`;
    } else if (
      typeof window !== 'undefined' &&
      (window.location.hostname === 'secure-cross.vercel.app' ||
        window.location.hostname.endsWith('.vercel.app'))
    ) {
      const backendUrl = new URL(VERCEL_DEFAULT_BACKEND_ORIGIN);
      const wsProto = backendUrl.protocol === 'https:' ? 'wss:' : 'ws:';
      baseWsUrl = `${wsProto}//${backendUrl.host}/ws/notifications`;
    } else if (typeof window !== 'undefined') {
      const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      baseWsUrl = `${wsProto}//${window.location.host}/ws/notifications`;
    } else {
      baseWsUrl = 'ws://localhost:3000/ws/notifications';
    }
  }

  const query = new URLSearchParams();
  if (params?.ticket) query.set('ticket', params.ticket);
  if (params?.clientId) query.set('client_id', params.clientId);
  const qs = query.toString();
  return qs ? `${baseWsUrl}?${qs}` : baseWsUrl;
}
