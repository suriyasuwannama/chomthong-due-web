declare global {
  interface Window {
    google?: {
      accounts: {
        oauth2: {
          initTokenClient: (config: {
            client_id: string;
            scope: string;
            callback: (res: {
              access_token?: string;
              expires_in?: number;
              error?: string;
              error_description?: string;
            }) => void;
            error_callback?: (err: { type: string; message?: string }) => void;
          }) => { requestAccessToken: (cfg?: { prompt?: string }) => void };
          revoke: (token: string, done?: () => void) => void;
        };
      };
    };
  }
}

export const SCOPES: string[] = [
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/userinfo.profile',
];

export const DEFAULT_SPREADSHEET_ID = '1npsfhQj-XztkkWlg32NCo0ztpJWUYS8t86vC9omD-L8';

const CONFIG_KEY_CLIENT_ID = 'cth_due_google_client_id';
const CONFIG_KEY_SHEET_ID = 'cth_due_spreadsheet_id';

const DEFAULT_EXPIRY_S = 3599;
const EXPIRY_BUFFER_S = 300;
const AUTH_TIMEOUT_MS = 60_000;

let tokenClient: { requestAccessToken: (cfg?: { prompt?: string }) => void } | null = null;
let inFlightRequest: Promise<string> | null = null;
let authInitialized = false;
let activeClientId = '';

// In-memory only: NEVER localStorage, sessionStorage, or IndexedDB for access tokens.
let cachedAccessToken: string | null = null;
let tokenExpiryTime: number | null = null;
let pendingResolve: ((token: string) => void) | null = null;
let pendingReject: ((err: Error) => void) | null = null;

export function getConfiguredClientId(): string {
  const envId =
    (import.meta.env?.VITE_GOOGLE_CLIENT_ID || '').trim();
  if (envId && !envId.startsWith('YOUR_CLIENT_ID')) {
    return envId;
  }
  if (typeof window !== 'undefined') {
    const saved = window.localStorage.getItem(CONFIG_KEY_CLIENT_ID)?.trim();
    if (saved) return saved;
  }
  return '';
}

export function saveConfiguredClientId(clientId: string): void {
  const trimmed = clientId.trim();
  if (typeof window !== 'undefined') {
    if (trimmed) {
      window.localStorage.setItem(CONFIG_KEY_CLIENT_ID, trimmed);
    } else {
      window.localStorage.removeItem(CONFIG_KEY_CLIENT_ID);
    }
  }
  // Reset client so next auth uses updated client ID
  if (trimmed !== activeClientId) {
    authInitialized = false;
    tokenClient = null;
    activeClientId = '';
  }
}

export function getConfiguredSpreadsheetId(): string {
  if (typeof window !== 'undefined') {
    const saved = window.localStorage.getItem(CONFIG_KEY_SHEET_ID)?.trim();
    if (saved) return saved;
  }
  const envSheet = (import.meta.env?.VITE_SPREADSHEET_ID || '').trim();
  return envSheet || DEFAULT_SPREADSHEET_ID;
}

export function saveConfiguredSpreadsheetId(sheetId: string): void {
  const trimmed = sheetId.trim();
  if (typeof window !== 'undefined') {
    if (trimmed) {
      window.localStorage.setItem(CONFIG_KEY_SHEET_ID, trimmed);
    } else {
      window.localStorage.removeItem(CONFIG_KEY_SHEET_ID);
    }
  }
}

export function setAccessToken(token: string, expiresInSeconds = DEFAULT_EXPIRY_S): void {
  cachedAccessToken = token;
  tokenExpiryTime = Date.now() + (expiresInSeconds - EXPIRY_BUFFER_S) * 1000;
}

export function initGoogleAuth(clientId = getConfiguredClientId()): void {
  if (typeof window === 'undefined' || !window.google?.accounts?.oauth2) return;
  if (!clientId) return;
  if (authInitialized && activeClientId === clientId) return;

  tokenClient = window.google.accounts.oauth2.initTokenClient({
    client_id: clientId,
    scope: SCOPES.join(' '),
    callback: (res) => {
      const [resolve, reject] = [pendingResolve, pendingReject];
      pendingResolve = pendingReject = null;
      if (res.error) return reject?.(new Error(res.error_description || res.error));
      if (!res.access_token) return reject?.(new Error('No access_token returned by GSI.'));
      if (!resolve) return;
      setAccessToken(res.access_token, res.expires_in || DEFAULT_EXPIRY_S);
      resolve(res.access_token);
    },
    error_callback: (err) => {
      const reject = pendingReject;
      pendingResolve = pendingReject = null;
      reject?.(new Error(err.message || err.type || 'popup_closed_or_blocked'));
    },
  });
  authInitialized = true;
  activeClientId = clientId;
}

export function hasValidAccessToken(): boolean {
  return Boolean(cachedAccessToken && tokenExpiryTime && Date.now() < tokenExpiryTime);
}

export function clearAccessToken(): void {
  cachedAccessToken = tokenExpiryTime = null;
  const reject = pendingReject;
  pendingResolve = pendingReject = inFlightRequest = null;
  reject?.(new Error('Authentication cleared'));
}

export function revokeAccessToken(): void {
  const token = cachedAccessToken;
  clearAccessToken();
  if (token && typeof window !== 'undefined' && window.google?.accounts?.oauth2) {
    window.google.accounts.oauth2.revoke(token, () => {});
  }
}

export async function getAccessToken(
  options: { interactive?: boolean; prompt?: string } = { interactive: true }
): Promise<string> {
  if (hasValidAccessToken() && cachedAccessToken) return cachedAccessToken;
  if (!options.interactive) throw new Error('Not authenticated');

  const clientId = getConfiguredClientId();
  if (!clientId) {
    throw new Error('ยังไม่ได้ตั้งค่า Google OAuth Client ID กรุณากรอก Client ID ก่อนเข้าสู่ระบบ');
  }

  if (!authInitialized || activeClientId !== clientId) {
    initGoogleAuth(clientId);
  }
  if (!tokenClient) {
    throw new Error('กำลังโหลด Google Identity Services กรุณารอสักครู่แล้วกดเข้าสู่ระบบอีกครั้ง');
  }
  if (inFlightRequest) return inFlightRequest;

  const client = tokenClient;
  inFlightRequest = new Promise<string>((resolve, reject) => {
    const tid = window.setTimeout(() => {
      if (!pendingReject) return;
      pendingResolve = pendingReject = inFlightRequest = null;
      reject(new Error('timeout: หน้าต่างเข้าสู่ระบบ Google หมดเวลา กรุณาลองใหม่'));
    }, AUTH_TIMEOUT_MS);

    pendingResolve = (t) => {
      window.clearTimeout(tid);
      inFlightRequest = null;
      resolve(t);
    };
    pendingReject = (e) => {
      window.clearTimeout(tid);
      inFlightRequest = null;
      reject(e);
    };
    try {
      client.requestAccessToken(options.prompt !== undefined ? { prompt: options.prompt } : {});
    } catch (err) {
      window.clearTimeout(tid);
      pendingResolve = pendingReject = inFlightRequest = null;
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
  return inFlightRequest;
}

export async function fetchWorkspaceApi<T = unknown>(
  url: string,
  init: RequestInit = {},
  options: { interactive?: boolean } = { interactive: true }
): Promise<T> {
  const token = await getAccessToken({ interactive: options.interactive });
  const headers = new Headers(init.headers || {});
  headers.set('Authorization', `Bearer ${token}`);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(url, { ...init, headers });
  if (res.status === 401) {
    clearAccessToken();
    throw new Error('401 Unauthorized: เซสชัน Google หมดอายุ กรุณาเข้าสู่ระบบใหม่อีกครั้ง');
  }
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Google API Error (${res.status}): ${text || res.statusText}`);
  }
  return res.status === 204 ? (undefined as T) : ((await res.json()) as T);
}

export interface GoogleUserProfile {
  email: string;
  name: string;
  picture?: string;
}

export async function fetchGoogleUserProfile(): Promise<GoogleUserProfile> {
  return fetchWorkspaceApi<GoogleUserProfile>(
    'https://www.googleapis.com/oauth2/v3/userinfo',
    {},
    { interactive: false }
  );
}
