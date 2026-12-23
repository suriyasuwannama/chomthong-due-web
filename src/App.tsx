import {
  Activity,
  AlertCircle,
  BarChart3,
  Bell,
  CalendarClock,
  ClipboardCheck,
  FileText,
  LogOut,
  Menu,
  MessageSquare,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Users,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { AuthGate } from './components/AuthGate';
import { ConfirmMutationModal } from './components/ConfirmMutationModal';
import { ConsultsView } from './components/ConsultsView';
import { ContinuationView } from './components/ContinuationView';
import { DashboardView } from './components/DashboardView';
import { DeEscalateView } from './components/DeEscalateView';
import { DoseRulesView } from './components/DoseRulesView';
import { DueDetailForm } from './components/DueDetailForm';
import { DueListView } from './components/DueListView';
import { UsersView } from './components/UsersView';
import {
  DEFAULT_SPREADSHEET_ID,
  clearSession,
  getSessionToken,
  loginWithEmailPassword,
  logoutSession,
} from './services/gasApi';
import { loadAllDatabaseTabs } from './services/sheetsDb';
import type { DatabaseSnapshot, PendingMutation, UserRecord } from './types/due';
import { isOverdue, needsPharmacistDoseAck } from './utils/clinical';

type RouteTab =
  | 'due'
  | 'de-escalate'
  | 'continuation'
  | 'consults'
  | 'dashboard'
  | 'dose-rules'
  | 'users';

function parseHash(): { tab: RouteTab; dueId: string | null } {
  if (typeof window === 'undefined') return { tab: 'due', dueId: null };
  const raw = window.location.hash.replace(/^#\/?/, '');
  const parts = raw.split('/').filter(Boolean);
  const first = parts[0] as RouteTab | undefined;
  const validTabs: RouteTab[] = [
    'due',
    'de-escalate',
    'continuation',
    'consults',
    'dashboard',
    'dose-rules',
    'users',
  ];
  if (!first || !validTabs.includes(first)) return { tab: 'due', dueId: null };
  if (first === 'due' && parts[1]) return { tab: 'due', dueId: decodeURIComponent(parts[1]) };
  return { tab: first, dueId: null };
}

export default function App() {
  const [route, setRoute] = useState(parseHash);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [currentUser, setCurrentUser] = useState<UserRecord | null>(null);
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

  const refreshData = useCallback(async () => {
    if (!getSessionToken()) {
      setCurrentUser(null);
      setDb(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const { user, snapshot } = await loadAllDatabaseTabs();
      setCurrentUser(user);
      setDb(snapshot);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!getSessionToken() || msg.includes('UNAUTHORIZED') || msg.includes('เซสชันหมดอายุ')) {
        clearSession();
        setCurrentUser(null);
        setDb(null);
      }
      setError(msg);
    } finally {
      setLoading(false);
    }
  }, []);

  const handleLogin = async (email: string, password: string) => {
    setLoading(true);
    setError(null);
    try {
      const { user } = await loginWithEmailPassword(email, password);
      setCurrentUser(user);
      await refreshData();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      clearSession();
      setCurrentUser(null);
      setDb(null);
      setError(msg);
      setLoading(false);
    }
  };

  const handleSignOut = async () => {
    await logoutSession();
    setCurrentUser(null);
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
      if (!getSessionToken() || msg.includes('UNAUTHORIZED') || msg.includes('เซสชันหมดอายุ')) {
        clearSession();
        setCurrentUser(null);
        setDb(null);
      }
      setError(msg);
      setPendingMutation(null);
    } finally {
      setMutating(false);
    }
  };

  // Live pending/overdue counts for sidebar badges
  const badgeCounts = useMemo(() => {
    if (!db || !currentUser) {
      return {
        due: 0,
        dueOverdue: 0,
        doseAck: 0,
        deesc: 0,
        cont: 0,
        pendingApprovals: 0,
        openConsultsForDoc: 0,
        repliedConsultsForPharm: 0,
        consultBadge: 0,
        reviewRules: 0,
      };
    }
    const isDocLike = currentUser.role === 'doctor' || currentUser.role === 'approver';
    const isApprover = currentUser.role === 'approver';
    const isPharmacist = currentUser.role === 'pharmacist';
    const dueMap = new Map(db.dues.map((d) => [d.due_id, d]));

    let due = 0;
    let dueOverdue = 0;
    let doseAck = 0;
    for (const d of db.dues) {
      if (d.fill_status === 'deleted') continue;
      if (isDocLike && d.doctor_id !== currentUser.user_id) continue;
      if (d.fill_status === 'pending' || d.fill_status === 'draft') {
        due += 1;
        if (isOverdue(d.due_date, d.fill_status)) dueOverdue += 1;
      }
      if (isPharmacist && needsPharmacistDoseAck(d)) {
        doseAck += 1;
      }
    }

    let deesc = 0;
    for (const de of db.deEscalates) {
      if (de.status !== 'pending' && de.status !== 'draft') continue;
      const p = dueMap.get(de.due_id);
      if (!p || p.fill_status === 'deleted') continue;
      if (isDocLike && p.doctor_id !== currentUser.user_id) continue;
      deesc += 1;
    }

    let cont = 0;
    let pendingApprovals = 0;
    for (const ct of db.continuations) {
      const p = dueMap.get(ct.due_id);
      if (!p || p.fill_status === 'deleted') continue;
      if (ct.status === 'pending_approval') {
        if (isApprover || isPharmacist) {
          pendingApprovals += 1;
          cont += 1;
        }
        continue;
      }
      if (ct.status !== 'pending' && ct.status !== 'draft') continue;
      if (isDocLike && p.doctor_id !== currentUser.user_id) continue;
      cont += 1;
    }

    let openConsultsForDoc = 0;
    let repliedConsultsForPharm = 0;
    for (const c of db.consults) {
      const p = dueMap.get(c.due_id);
      if (p && p.fill_status === 'deleted') continue;
      if (
        isDocLike &&
        c.status === 'open' &&
        (c.doctor_id === currentUser.user_id || p?.doctor_id === currentUser.user_id)
      ) {
        openConsultsForDoc += 1;
      }
      if (isPharmacist && c.status === 'replied') {
        repliedConsultsForPharm += 1;
      }
    }
    const consultBadge = isPharmacist
      ? repliedConsultsForPharm
      : isDocLike
      ? openConsultsForDoc
      : 0;

    const reviewRules = db.doseRules.filter((r) => r.needs_review).length;
    return {
      due,
      dueOverdue,
      doseAck,
      deesc,
      cont,
      pendingApprovals,
      openConsultsForDoc,
      repliedConsultsForPharm,
      consultBadge,
      reviewRules,
    };
  }, [db, currentUser]);

  // Unauthenticated -> Email/Password Login Screen
  if (!currentUser || !db) {
    return <AuthGate loading={loading} error={error} onLogin={handleLogin} />;
  }

  const selectedDue =
    route.tab === 'due' && route.dueId
      ? db.dues.find((d) => d.due_id === route.dueId && d.fill_status !== 'deleted') || null
      : null;

  const pageTitles: Record<RouteTab, string> = {
    due: selectedDue ? `ใบ DUE: ${selectedDue.due_id}` : 'ใบประเมินการใช้ยา (DUE)',
    'de-escalate': 'ใบ De-escalate (วันที่ 6)',
    continuation: 'ใบขอใช้ยาต่อเนื่อง / Review treatment (วันที่ 8, 14, 21...)',
    consults: 'Pharmacist Note / Consult (เภสัชกร ↔ แพทย์)',
    dashboard: 'แดชบอร์ดสรุปผล DUE',
    'dose-rules': 'ตารางเกณฑ์ขนาดยา (DoseRules)',
    users: 'จัดการผู้ใช้งาน (Users)',
  };

  const roleThai =
    currentUser.role === 'pharmacist'
      ? 'เภสัชกร (แอดมิน)'
      : currentUser.role === 'approver'
      ? 'แพทย์ผู้อนุมัติ'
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
            {(badgeCounts.due > 0 || badgeCounts.doseAck > 0) && (
              <span
                className={`nav-badge ${
                  badgeCounts.dueOverdue > 0 || badgeCounts.doseAck > 0 ? 'urgent' : ''
                }`}
              >
                {badgeCounts.doseAck > 0 ? `${badgeCounts.due + badgeCounts.doseAck}` : badgeCounts.due}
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

          <button
            id="nav-consults"
            type="button"
            className={`nav-item ${route.tab === 'consults' ? 'active' : ''}`}
            onClick={() => navigate('consults')}
          >
            <span className="nav-item-left">
              <MessageSquare size={17} />
              <span>Consult เภสัช↔แพทย์</span>
            </span>
            {badgeCounts.consultBadge > 0 && (
              <span className="nav-badge urgent">{badgeCounts.consultBadge}</span>
            )}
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
            {currentUser.role === 'pharmacist' && (
              <a
                href={`https://docs.google.com/spreadsheets/d/${DEFAULT_SPREADSHEET_ID}/edit`}
                target="_blank"
                rel="noreferrer"
                className="btn btn-sm"
              >
                <Activity size={15} />
                เปิด Google Sheet
              </a>
            )}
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

          {currentUser.role === 'pharmacist' &&
            badgeCounts.doseAck > 0 &&
            route.tab !== 'due' && (
              <div
                className="alert alert-danger"
                role="alert"
                style={{
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: 10,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <Bell size={18} style={{ flexShrink: 0 }} />
                  <span>
                    <strong>แจ้งเตือนเภสัชกร:</strong> มีใบ DUE ที่แพทย์ปรับเปลี่ยน/ยืนยันขนาดยา รอรับทราบ{' '}
                    <strong>{badgeCounts.doseAck} รายการ</strong>
                  </span>
                </div>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => navigate('due')}
                >
                  ไปดูรายการใบ DUE
                </button>
              </div>
            )}

          {currentUser.role === 'approver' &&
            badgeCounts.pendingApprovals > 0 &&
            route.tab !== 'continuation' && (
              <div
                className="alert alert-warning"
                role="alert"
                style={{
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: 10,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <Bell size={18} style={{ flexShrink: 0 }} />
                  <span>
                    <strong>แจ้งเตือนผู้อนุมัติ:</strong> มีใบขอใช้ยาต่อเนื่อง (Review treatment) รอการพิจารณา{' '}
                    <strong>{badgeCounts.pendingApprovals} รายการ</strong>
                  </span>
                </div>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => navigate('continuation')}
                >
                  ไปพิจารณาอนุมัติ
                </button>
              </div>
            )}

          {(currentUser.role === 'doctor' || currentUser.role === 'approver') &&
            badgeCounts.openConsultsForDoc > 0 &&
            route.tab !== 'consults' && (
              <div
                className="alert alert-danger"
                role="alert"
                style={{
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: 10,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <MessageSquare size={18} style={{ flexShrink: 0 }} />
                  <span>
                    <strong>แจ้งเตือน Consult จากเภสัชกร:</strong> มีข้อความสอบถามรอท่านตอบกลับ{' '}
                    <strong>{badgeCounts.openConsultsForDoc} รายการ</strong>
                  </span>
                </div>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => navigate('consults')}
                >
                  ไปตอบ Consult
                </button>
              </div>
            )}

          {currentUser.role === 'pharmacist' &&
            badgeCounts.repliedConsultsForPharm > 0 &&
            route.tab !== 'consults' && (
              <div
                className="alert alert-info"
                role="status"
                style={{
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: 10,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <MessageSquare size={18} style={{ flexShrink: 0 }} />
                  <span>
                    <strong>แพทย์ตอบกลับ Consult แล้ว:</strong> มีคำตอบจากแพทย์รอเภสัชกรรับทราบ/ปิดเคส{' '}
                    <strong>{badgeCounts.repliedConsultsForPharm} รายการ</strong>
                  </span>
                </div>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => navigate('consults')}
                >
                  ไปดูคำตอบ
                </button>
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
              onSelectDue={(id) => navigate('due', id)}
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

          {route.tab === 'consults' && (
            <ConsultsView
              db={db}
              currentUser={currentUser}
              onSelectDue={(id) => navigate('due', id)}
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
