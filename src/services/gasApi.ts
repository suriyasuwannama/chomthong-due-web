import type { UserRecord } from '../types/due';

const CONFIG_KEY_GAS_URL = 'cth_due_gas_api_url';
export const DEFAULT_SPREADSHEET_ID = '1npsfhQj-XztkkWlg32NCo0ztpJWUYS8t86vC9omD-L8';

// In-memory session token only (safe for shared hospital ward PCs)
let sessionToken: string | null = null;
let sessionUser: UserRecord | null = null;

export function getConfiguredGasUrl(): string {
  const envUrl = (import.meta.env?.VITE_GAS_API_URL || '').trim();
  if (envUrl && envUrl.startsWith('https://script.google.com/')) {
    return envUrl;
  }
  if (typeof window !== 'undefined') {
    const saved = window.localStorage.getItem(CONFIG_KEY_GAS_URL)?.trim();
    if (saved) return saved;
  }
  return '';
}

export function isGasUrlFromEnv(): boolean {
  const envUrl = (import.meta.env?.VITE_GAS_API_URL || '').trim();
  return Boolean(envUrl && envUrl.startsWith('https://script.google.com/'));
}

export function saveConfiguredGasUrl(url: string): void {
  const trimmed = url.trim();
  if (typeof window !== 'undefined') {
    if (trimmed) {
      window.localStorage.setItem(CONFIG_KEY_GAS_URL, trimmed);
    } else {
      window.localStorage.removeItem(CONFIG_KEY_GAS_URL);
    }
  }
}

export function getSessionToken(): string | null {
  return sessionToken;
}

export function getSessionUser(): UserRecord | null {
  return sessionUser;
}

export function clearSession(): void {
  sessionToken = null;
  sessionUser = null;
}

export interface GasResponseBase {
  ok: boolean;
  code?: string;
  error?: string;
}

/**
 * Calls Google Apps Script Web App using text/plain POST to avoid CORS preflight
 * (standard proven pattern for GitHub Pages -> Google Apps Script Web App).
 */
export async function callGasApi<T extends GasResponseBase>(
  payload: Record<string, unknown>,
  options: { requireAuth?: boolean } = { requireAuth: true }
): Promise<T> {
  const apiUrl = getConfiguredGasUrl();
  if (!apiUrl) {
    throw new Error('ยังไม่ได้ตั้งค่า Apps Script Web App URL กรุณาวาง URL ของ Web App ในช่องตั้งค่าก่อนเข้าสู่ระบบ');
  }

  const bodyObj: Record<string, unknown> = { ...payload };
  if (options.requireAuth !== false) {
    if (!sessionToken) {
      throw new Error('UNAUTHORIZED: กรุณาเข้าสู่ระบบก่อนใช้งาน');
    }
    bodyObj.token = sessionToken;
  }

  let res: Response;
  try {
    res = await fetch(apiUrl, {
      method: 'POST',
      redirect: 'follow',
      headers: {
        'Content-Type': 'text/plain;charset=utf-8',
      },
      body: JSON.stringify(bodyObj),
    });
  } catch (networkErr) {
    throw new Error(
      `ไม่สามารถเชื่อมต่อ Apps Script API ได้ (${networkErr instanceof Error ? networkErr.message : String(networkErr)}) กรุณาตรวจสอบว่า Deploy Web App ตั้งค่า "Who has access: Anyone" แล้ว`
    );
  }

  const text = await res.text();
  let json: T;
  try {
    json = JSON.parse(text) as T;
  } catch {
    throw new Error(
      'ได้รับการตอบกลับที่ไม่ใช่ JSON จาก Apps Script กรุณาตรวจสอบว่าวางโค้ด Code.gs ถูกต้องและเลือก "ผู้ที่มีสิทธิ์เข้าถึง: ทุกคน (Anyone)"'
    );
  }

  if (!json.ok) {
    if (json.code === 'UNAUTHORIZED') {
      clearSession();
    }
    throw new Error(json.error || 'เกิดข้อผิดพลาดในการเชื่อมต่อเซิร์ฟเวอร์');
  }

  return json;
}

export async function loginWithEmailPassword(
  email: string,
  password: string
): Promise<{ token: string; user: UserRecord }> {
  const res = await callGasApi<GasResponseBase & { token: string; user: UserRecord }>(
    {
      action: 'login',
      email: email.trim(),
      password,
    },
    { requireAuth: false }
  );
  sessionToken = res.token;
  sessionUser = res.user;
  return { token: res.token, user: res.user };
}

export async function logoutSession(): Promise<void> {
  const token = sessionToken;
  clearSession();
  if (token && getConfiguredGasUrl()) {
    try {
      await callGasApi({ action: 'logout', token }, { requireAuth: false });
    } catch {
      // ignore network error on logout
    }
  }
}
