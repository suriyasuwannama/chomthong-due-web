import liff from '@line/liff';

export const DEFAULT_LIFF_ID = '2013390469-q3FwnqrF';

export function getConfiguredLiffId(): string {
  const envVal = (import.meta.env?.VITE_LIFF_ID || '').trim();
  return envVal || DEFAULT_LIFF_ID;
}

export interface LiffContextResult {
  ready: boolean;
  inClient: boolean;
  loggedIn: boolean;
  idToken: string | null;
  displayName: string;
  pictureUrl: string;
  error?: string;
}

let initPromise: Promise<void> | null = null;

/**
 * Checks whether the current URL was launched via LINE LIFF (in-app browser, liff.state, or ?quick= / ?page=register).
 */
export function isLiffLaunchUrl(): boolean {
  if (typeof window === 'undefined') return false;
  const search = new URLSearchParams(window.location.search);
  const hash = window.location.hash || '';
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  return (
    ua.includes('Line/') ||
    search.has('liff.state') ||
    search.has('quick') ||
    search.get('page') === 'register' ||
    hash.startsWith('#/quick') ||
    hash.startsWith('#/liff-register')
  );
}

export async function initializeLiff(options?: {
  autoLogin?: boolean;
}): Promise<LiffContextResult> {
  const liffId = getConfiguredLiffId();
  if (!liffId) {
    return {
      ready: false,
      inClient: false,
      loggedIn: false,
      idToken: null,
      displayName: '',
      pictureUrl: '',
      error: 'ยังไม่ได้ตั้งค่า LIFF ID',
    };
  }

  try {
    if (!initPromise) {
      initPromise = liff.init({ liffId });
    }
    await initPromise;

    const inClient = liff.isInClient();
    const loggedIn = liff.isLoggedIn();

    if (!loggedIn) {
      if (options?.autoLogin) {
        liff.login({ redirectUri: window.location.href });
        return {
          ready: false,
          inClient,
          loggedIn: false,
          idToken: null,
          displayName: '',
          pictureUrl: '',
        };
      }
      return {
        ready: true,
        inClient,
        loggedIn: false,
        idToken: null,
        displayName: '',
        pictureUrl: '',
      };
    }

    const idToken = liff.getIDToken();
    // Read displayName & picture synchronously from decoded ID token (0ms vs extra LINE API network round-trip)
    let displayName = '';
    let pictureUrl = '';
    try {
      const decoded = liff.getDecodedIDToken();
      displayName = decoded?.name || '';
      pictureUrl = decoded?.picture || '';
    } catch {
      // ignore decode error
    }

    return {
      ready: true,
      inClient,
      loggedIn: true,
      idToken: idToken || null,
      displayName,
      pictureUrl,
    };
  } catch (err) {
    return {
      ready: false,
      inClient: false,
      loggedIn: false,
      idToken: null,
      displayName: '',
      pictureUrl: '',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function triggerLiffLogin(): void {
  try {
    liff.login({ redirectUri: window.location.href });
  } catch {
    // ignore if not initialized
  }
}

export function closeLiffWindowIfInClient(): void {
  try {
    if (liff.isInClient()) {
      liff.closeWindow();
    }
  } catch {
    // ignore
  }
}
