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
): Promise<{ token: string; user: UserRecord; tables?: Record<string, string[][]> }> {
  const res = await callGasApi<
    GasResponseBase & {
      token: string;
      user: UserRecord;
      tables?: Record<string, string[][]>;
    }
  >(
    {
      action: 'login',
      email: email.trim(),
      password,
      includeBootstrap: true,
    },
    { requireAuth: false }
  );
  sessionToken = res.token;
  sessionUser = res.user;
  return { token: res.token, user: res.user, tables: res.tables };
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

async function postGasRaw<T extends GasResponseBase>(
  payload: Record<string, unknown>
): Promise<T> {
  const apiUrl = getConfiguredGasUrl();
  if (!apiUrl) {
    throw new Error('ยังไม่ได้ตั้งค่า Apps Script Web App URL');
  }
  const res = await fetch(apiUrl, {
    method: 'POST',
    redirect: 'follow',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(payload),
  });
  const text = await res.text();
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error('ได้รับการตอบกลับที่ไม่ใช่ JSON จาก Apps Script');
  }
}

export type LiffLoginResult =
  | { status: 'ok'; token: string; user: UserRecord; tables?: Record<string, string[][]> }
  | { status: 'not_linked'; lineUserId: string; lineDisplayName: string }
  | { status: 'pending_approval'; user: UserRecord; message: string };

export async function loginWithLiff(
  idToken: string,
  options?: { forceFreshUsers?: boolean }
): Promise<LiffLoginResult> {
  const json = await postGasRaw<
    GasResponseBase & {
      token?: string;
      user?: UserRecord;
      tables?: Record<string, string[][]>;
      lineUserId?: string;
      lineDisplayName?: string;
    }
  >({
    action: 'liffLogin',
    idToken,
    includeBootstrap: true,
    forceFreshUsers: Boolean(options?.forceFreshUsers),
  });

  if (json.ok && json.token && json.user) {
    sessionToken = json.token;
    sessionUser = json.user;
    return { status: 'ok', token: json.token, user: json.user, tables: json.tables };
  }

  if (json.code === 'LINE_NOT_LINKED') {
    return {
      status: 'not_linked',
      lineUserId: json.lineUserId || '',
      lineDisplayName: json.lineDisplayName || '',
    };
  }

  if (json.code === 'PENDING_APPROVAL' && json.user) {
    return {
      status: 'pending_approval',
      user: json.user,
      message: json.error || 'บัญชีของท่านอยู่ระหว่างรอเภสัชกรอนุมัติเปิดใช้งาน',
    };
  }

  throw new Error(json.error || 'ไม่สามารถเข้าสู่ระบบด้วย LINE ได้');
}

export async function registerWithLiff(params: {
  idToken: string;
  name: string;
  email: string;
  password: string;
  role: 'doctor' | 'nurse' | 'pharmacist';
}): Promise<{ user: UserRecord; pendingApproval: boolean }> {
  const res = await callGasApi<
    GasResponseBase & { user: UserRecord; pendingApproval?: boolean }
  >(
    {
      action: 'liffRegister',
      idToken: params.idToken,
      name: params.name.trim(),
      email: params.email.trim(),
      password: params.password,
      role: params.role,
    },
    { requireAuth: false }
  );
  return { user: res.user, pendingApproval: Boolean(res.pendingApproval) };
}

export async function bindWithLiff(params: {
  idToken: string;
  identifier: string;
  password: string;
}): Promise<{
  token?: string;
  user: UserRecord;
  tables?: Record<string, string[][]>;
  pendingApproval?: boolean;
}> {
  const res = await callGasApi<
    GasResponseBase & {
      token?: string;
      user: UserRecord;
      tables?: Record<string, string[][]>;
      pendingApproval?: boolean;
    }
  >(
    {
      action: 'liffBind',
      idToken: params.idToken,
      identifier: params.identifier.trim(),
      password: params.password,
      includeBootstrap: true,
    },
    { requireAuth: false }
  );
  if (res.token && res.user) {
    sessionToken = res.token;
    sessionUser = res.user;
  }
  return {
    token: res.token,
    user: res.user,
    tables: res.tables,
    pendingApproval: res.pendingApproval,
  };
}

export async function sendTestLineToUser(
  userId: string
): Promise<{ sentTo: string; totalPending: number }> {
  const res = await callGasApi<
    GasResponseBase & { sentTo: string; totalPending: number }
  >({
    action: 'sendTestLine',
    user_id: userId,
  });
  return { sentTo: res.sentTo, totalPending: res.totalPending };
}

