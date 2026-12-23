import {
  Activity,
  AlertCircle,
  BarChart3,
  CalendarClock,
  ClipboardCheck,
  FileText,
  LogOut,
  Menu,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Users,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { AuthGate } from './components/AuthGate';
import { ConfirmMutationModal } from './components/ConfirmMutationModal';
import { ContinuationView } from './components/ContinuationView';
import { DashboardView } from './components/DashboardView';
import { DeEscalateView } from './components/DeEscalateView';
import { DoseRulesView } from './components/DoseRulesView';
import { DueDetailForm } from './components/DueDetailForm';
import { DueListView } from './components/DueListView';
import { UsersView } from './components/UsersView';
import {
  clearAccessToken,
  fetchGoogleUserProfile,
  getAccessToken,
  getConfiguredSpreadsheetId,
  hasValidAccessToken,
  initGoogleAuth,
  revokeAccessToken,
} from './services/googleAuth';
import type { GoogleUserProfile } from './services/googleAuth';
import { loadAllDatabaseTabs } from './services/sheetsDb';
import type { DatabaseSnapshot, PendingMutation, UserRecord } from './types/due';
import { isOverdue } from './utils/clinical';

type RouteTab = 'due' | 'de-escalate' | 'continuation' | 'dashboard' | 'dose-rules' | 'users';

function parseHash(): { tab: RouteTab; dueId: string | null } {
  if (typeof window === 'undefined') return { tab: 'due', dueId: null };
  const raw = window.location.hash.replace(/^#\/?/, '');
  const parts = raw.split('/').filter(Boolean);
  const first = parts[0] as RouteTab | undefined;
  const validTabs: RouteTab[] = ['due', 'de-escalate', 'continuation', 'dashboard', 'dose-rules', 'users'];
  if (!first || !validTabs.includes(first)) return { tab: 'due', dueId: null };
  if (first === 'due' && parts[1]) return { tab: 'due', dueId: decodeURIComponent(parts[1]) };
  return { tab: first, dueId: null };
}

export default function App() {
  const [route, setRoute] = useState(parseHash);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [authReady, setAuthReady] = useState(false);
  const [profile, setProfile] = useState<GoogleUserProfile | null>(null);
  const [db, setDb] = useState<DatabaseSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [pendingMutation, setPendingMutation] = useState<PendingMutation | null>(null);
  const [mutating, setMutating] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  // Sync URL hash for deep links (GitHub Pages & LINE LIFF)
  useEffect(() => {
    const onHashChange = () => setRoute(parseHash());
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const navigate = (tab: RouteTab, dueId?: string) => {
    const hash = dueId ? `#/${tab}/${encodeURIComponent(dueId)}` : `#/${tab}`;
    window.location.hash = hash;
    setRoute({ tab, dueId: dueId || null });
    setMobileMenuOpen(false);
  };

  // Initialize GSI script once loaded
  useEffect(() => {
    const tryInit = () => {
      if (window.google?.accounts?.oauth2) {
        initGoogleAuth();
        return true;
      }
      return false;
    };
    if (tryInit()) return;
    const timer = window.setInterval(() => {
      if (tryInit()) window.clearInterval(timer);
    }, 300);
    return () => window.clearInterval(timer);
  }, []);

  const refreshData = useCallback(async () => {
    if (!hasValidAccessToken()) {
      setAuthReady(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [userProf, snapshot] = await Promise.all([
        fetchGoogleUserProfile(),
        loadAllDatabaseTabs(),
      ]);
      setProfile(userProf);
      setDb(snapshot);
      setAuthReady(true);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('401') || msg.includes('Not authenticated')) {
        clearAccessToken();
        setAuthReady(false);
        setDb(null);
      }
      setError(msg);
    } finally {
      setLoading(false);
    }
  }, []);

  const handleSignIn = async () => {
    setLoading(true);
    setError(null);
    try {
      await getAccessToken({ interactive: true });
      await refreshData();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      setLoading(false);
    }
  };

  const handleSignOut = () => {
    revokeAccessToken();
    setAuthReady(false);
    setProfile(null);
    setDb(null);
    setError(null);
  };

  const handleConfirmMutation = async () => {
    if (!pendingMutation) return;
    setMutating(true);
    setError(null);
    try {
      await pendingMutation.execute();
      setPendingMutation(null);
      setToast('บันทึกข้อมูลลง Google Sheets เรียบร้อยแล้ว');
      window.setTimeout(() => setToast(null), 4000);
      await refreshData();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('401')) {
        clearAccessToken();
        setAuthReady(false);
        setDb(null);
      }
      setError(msg);
      setPendingMutation(null);
    } finally {
      setMutating(false);
    }
  };

  // Match signed-in Google email to Users tab
  const currentUser: UserRecord | null = useMemo(() => {
    if (!db || !profile?.email) return null;
    const email = profile.email.trim().toLowerCase();
    return db.users.find((u) => u.active && u.email === email) || null;
  }, [db, profile]);

  // Live pending/overdue counts for sidebar badges
  const badgeCounts = useMemo(() => {
    if (!db || !currentUser) return { due: 0, dueOverdue: 0, deesc: 0, cont: 0, reviewRules: 0 };
    const isDoc = currentUser.role === 'doctor';
    const dueMap = new Map(db.dues.map((d) => [d.due_id, d]));

    let due = 0;
    let dueOverdue = 0;
    for (const d of db.dues) {
      if (d.fill_status === 'deleted') continue;
      if (isDoc && d.doctor_id !== currentUser.user_id) continue;
      if (d.fill_status === 'pending' || d.fill_status === 'draft') {
        due += 1;
        if (isOverdue(d.due_date, d.fill_status)) dueOverdue += 1;
      }
    }

    let deesc = 0;
    for (const de of db.deEscalates) {
      if (de.status !== 'pending' && de.status !== 'draft') continue;
      const p = dueMap.get(de.due_id);
      if (!p || p.fill_status === 'deleted') continue;
      if (isDoc && p.doctor_id !== currentUser.user_id) continue;
      deesc += 1;
    }

    let cont = 0;
    for (const ct of db.continuations) {
      if (ct.status !== 'pending' && ct.status !== 'draft') continue;
      const p = dueMap.get(ct.due_id);
      if (!p || p.fill_status === 'deleted') continue;
      if (isDoc && p.doctor_id !== currentUser.user_id) continue;
      cont += 1;
    }

    const reviewRules = db.doseRules.filter((r) => r.needs_review).length;
    return { due, dueOverdue, deesc, cont, reviewRules };
  }, [db, currentUser]);

  // Unauthenticated -> Auth Gate (never displays mock data)
  if (!authReady || !db) {
    return <AuthGate loading={loading} error={error} onSignIn={handleSignIn} />;
  }

  // Signed in to Google, but email not registered in Users tab
  if (!currentUser) {
    return (
      <main className="auth-page">
        <div className="auth-card">
          <div className="auth-header">
            <div className="auth-logo">
              <AlertCircle size={26} />
            </div>
            <div>
              <h1 style={{ fontSize: '1.2rem' }}>ยังไม่พบสิทธิ์การใช้งานในระบบ DUE</h1>
              <p style={{ fontSize: '0.88rem', color: 'var(--text-secondary)' }}>
                อีเมลที่เข้าสู่ระบบ: <strong className="mono">{profile?.email}</strong>
              </p>
            </div>
          </div>
          <p style={{ fontSize: '0.92rem', color: 'var(--text-secondary)', marginBottom: 18 }}>
            กรุณาติดต่อเภสัชกร (ผู้ดูแลระบบ) เพื่อเพิ่มอีเมล <strong className="mono">{profile?.email}</strong>{' '}
            ลงในแท็บ <span className="mono">Users</span> ของไฟล์ Google Sheet{' '}
            <a
              href={`https://docs.google.com/spreadsheets/d/${getConfiguredSpreadsheetId()}/edit`}
              target="_blank"
              rel="noreferrer"
            >
              DUE databse
            </a>{' '}
            แล้วกดโหลดข้อมูลใหม่
          </p>
          <div style={{ display: 'flex', gap: 10 }}>
            <button type="button" className="btn btn-primary" onClick={refreshData}>
              <RefreshCw size={16} /> ลองโหลดใหม่
            </button>
            <button type="button" className="btn" onClick={handleSignOut}>
              <LogOut size={16} /> ออกจากระบบ
            </button>
          </div>
        </div>
      </main>
    );
  }

  const selectedDue =
    route.tab === 'due' && route.dueId
      ? db.dues.find((d) => d.due_id === route.dueId && d.fill_status !== 'deleted') || null
      : null;

  const pageTitles: Record<RouteTab, string> = {
    due: selectedDue ? `ใบ DUE: ${selectedDue.due_id}` : 'ใบประเมินการใช้ยา (DUE)',
    'de-escalate': 'ใบ De-escalate (วันที่ 6)',
    continuation: 'ใบขอใช้ยาต่อเนื่อง (วันที่ 8, 15, 22...)',
    dashboard: 'แดชบอร์ดสรุปผล DUE',
    'dose-rules': 'ตารางเกณฑ์ขนาดยา (DoseRules)',
    users: 'จัดการผู้ใช้งาน (Users)',
  };

  const roleThai =
    currentUser.role === 'pharmacist'
      ? 'เภสัชกร (แอดมิน)'
      : currentUser.role === 'nurse'
      ? 'พยาบาล'
      : 'แพทย์';

  return (
    <div className="app-shell">
      <div
        className={`mobile-drawer-overlay ${mobileMenuOpen ? 'open' : ''}`}
        onClick={() => setMobileMenuOpen(false)}
      />

      <aside className={`sidebar ${mobileMenuOpen ? 'open' : ''}`}>
        <div className="sidebar-brand">
          <div className="brand-mark">
            <ShieldCheck size={22} />
          </div>
          <div>
            <div className="brand-title">DUE รพ.จอมทอง</div>
            <div className="brand-sub">Antimicrobial Stewardship</div>
          </div>
        </div>

        <nav className="sidebar-nav" aria-label="เมนูหลัก">
          <div className="nav-section-label">แบบฟอร์มและติดตามยา</div>

          <button
            id="nav-due"
            type="button"
            className={`nav-item ${route.tab === 'due' ? 'active' : ''}`}
            onClick={() => navigate('due')}
          >
            <span className="nav-item-left">
              <FileText size={17} />
              <span>ใบ DUE หลัก</span>
            </span>
            {badgeCounts.due > 0 && (
              <span className={`nav-badge ${badgeCounts.dueOverdue > 0 ? 'urgent' : ''}`}>
                {badgeCounts.due}
              </span>
            )}
          </button>

          <button
            id="nav-de-escalate"
            type="button"
            className={`nav-item ${route.tab === 'de-escalate' ? 'active' : ''}`}
            onClick={() => navigate('de-escalate')}
          >
            <span className="nav-item-left">
              <ClipboardCheck size={17} />
              <span>ใบ De-escalate</span>
            </span>
            {badgeCounts.deesc > 0 && <span className="nav-badge urgent">{badgeCounts.deesc}</span>}
          </button>

          <button
            id="nav-continuation"
            type="button"
            className={`nav-item ${route.tab === 'continuation' ? 'active' : ''}`}
            onClick={() => navigate('continuation')}
          >
            <span className="nav-item-left">
              <CalendarClock size={17} />
              <span>ใบขอใช้ยาต่อ</span>
            </span>
            {badgeCounts.cont > 0 && <span className="nav-badge urgent">{badgeCounts.cont}</span>}
          </button>

          <div className="nav-section-label">รายงานและการจัดการ</div>

          <button
            id="nav-dashboard"
            type="button"
            className={`nav-item ${route.tab === 'dashboard' ? 'active' : ''}`}
            onClick={() => navigate('dashboard')}
          >
            <span className="nav-item-left">
              <BarChart3 size={17} />
              <span>แดชบอร์ด</span>
            </span>
          </button>

          {currentUser.role === 'pharmacist' && (
            <>
              <button
                id="nav-dose-rules"
                type="button"
                className={`nav-item ${route.tab === 'dose-rules' ? 'active' : ''}`}
                onClick={() => navigate('dose-rules')}
              >
                <span className="nav-item-left">
                  <SlidersHorizontal size={17} />
                  <span>ตารางขนาดยา</span>
                </span>
                {badgeCounts.reviewRules > 0 && (
                  <span className="nav-badge urgent">{badgeCounts.reviewRules}</span>
                )}
              </button>

              <button
                id="nav-users"
                type="button"
                className={`nav-item ${route.tab === 'users' ? 'active' : ''}`}
                onClick={() => navigate('users')}
              >
                <span className="nav-item-left">
                  <Users size={17} />
                  <span>จัดการผู้ใช้</span>
                </span>
              </button>
            </>
          )}
        </nav>

        <div className="sidebar-footer">
          <div className="user-chip">
            <div style={{ minWidth: 0 }}>
              <div className="user-chip-name">{currentUser.name}</div>
              <div className="user-chip-role">
                {roleThai} • <span className="mono">{currentUser.user_id}</span>
              </div>
            </div>
            <button
              id="btn-sign-out"
              type="button"
              className="btn btn-ghost btn-sm"
              title="ออกจากระบบ"
              onClick={handleSignOut}
            >
              <LogOut size={16} />
            </button>
          </div>
        </div>
      </aside>

      <div className="main-area">
        <header className="topbar">
          <div className="topbar-left">
            <button
              type="button"
              className="btn btn-ghost btn-sm mobile-menu-btn"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="เปิดเมนู"
            >
              <Menu size={20} />
            </button>
            <h1 className="topbar-title">{pageTitles[route.tab]}</h1>
          </div>

          <div className="topbar-actions">
            <a
              href={`https://docs.google.com/spreadsheets/d/${getConfiguredSpreadsheetId()}/edit`}
              target="_blank"
              rel="noreferrer"
              className="btn btn-sm"
            >
              <Activity size={15} />
              เปิด Google Sheet
            </a>
            <button
              id="btn-refresh-data"
              type="button"
              className="btn btn-sm"
              onClick={refreshData}
              disabled={loading}
            >
              <RefreshCw size={15} />
              {loading ? 'กำลังซิงก์...' : 'รีเฟรช'}
            </button>
          </div>
        </header>

        <main className="page-content">
          {error && (
            <div className="alert alert-danger" role="alert">
              <AlertCircle size={18} style={{ flexShrink: 0, marginTop: 2 }} />
              <div>{error}</div>
            </div>
          )}

          {toast && (
            <div className="alert alert-success" role="status">
              <ShieldCheck size={18} style={{ flexShrink: 0, marginTop: 2 }} />
              <div>{toast}</div>
            </div>
          )}

          {route.tab === 'due' && !selectedDue && (
            <DueListView
              db={db}
              currentUser={currentUser}
              onSelectDue={(id) => navigate('due', id)}
              onRequestMutation={setPendingMutation}
            />
          )}

          {route.tab === 'due' && selectedDue && (
            <DueDetailForm
              key={`${selectedDue.due_id}-${selectedDue.updated_at}`}
              due={selectedDue}
              db={db}
              currentUser={currentUser}
              onBack={() => navigate('due')}
              onRequestMutation={setPendingMutation}
            />
          )}

          {route.tab === 'de-escalate' && (
            <DeEscalateView
              db={db}
              currentUser={currentUser}
              onRequestMutation={setPendingMutation}
            />
          )}

          {route.tab === 'continuation' && (
            <ContinuationView
              db={db}
              currentUser={currentUser}
              onRequestMutation={setPendingMutation}
            />
          )}

          {route.tab === 'dashboard' && <DashboardView db={db} currentUser={currentUser} />}

          {route.tab === 'dose-rules' && currentUser.role === 'pharmacist' && (
            <DoseRulesView
              db={db}
              currentUser={currentUser}
              onRequestMutation={setPendingMutation}
            />
          )}

          {route.tab === 'users' && currentUser.role === 'pharmacist' && (
            <UsersView db={db} onRequestMutation={setPendingMutation} />
          )}
        </main>
      </div>

      <ConfirmMutationModal
        mutation={pendingMutation}
        busy={mutating}
        onConfirm={handleConfirmMutation}
        onCancel={() => setPendingMutation(null)}
      />
    </div>
  );
}
