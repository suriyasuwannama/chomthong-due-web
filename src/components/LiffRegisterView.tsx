import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Link2,
  RefreshCw,
  ShieldCheck,
  UserPlus,
} from 'lucide-react';
import { useState } from 'react';
import { bindWithLiff, registerWithLiff } from '../services/gasApi';
import { closeLiffWindowIfInClient } from '../services/liff';
import type { UserRecord } from '../types/due';

interface LiffRegisterViewProps {
  idToken: string;
  lineDisplayName: string;
  linePictureUrl?: string;
  pendingUser?: UserRecord | null;
  onAuthenticated: (payload?: {
    user: UserRecord;
    tables?: Record<string, string[][]>;
  }) => Promise<void>;
  onRecheckStatus: () => Promise<void>;
  onGoToStandardLogin: () => void;
}

export function LiffRegisterView({
  idToken,
  lineDisplayName,
  linePictureUrl,
  pendingUser: initialPendingUser,
  onAuthenticated,
  onRecheckStatus,
  onGoToStandardLogin,
}: LiffRegisterViewProps) {
  const [mode, setMode] = useState<'register' | 'bind'>('register');
  const [pendingUser, setPendingUser] = useState<UserRecord | null>(initialPendingUser || null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Register form state
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [role, setRole] = useState<'doctor' | 'nurse' | 'pharmacist'>('doctor');

  // Bind existing account form state
  const [identifier, setIdentifier] = useState('');
  const [bindPassword, setBindPassword] = useState('');

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!name.trim() || !email.trim() || !password) {
      setError('กรุณากรอกข้อมูลให้ครบทุกช่อง');
      return;
    }
    if (password.length < 4) {
      setError('กรุณาตั้งรหัสผ่านอย่างน้อย 4 ตัวอักษร');
      return;
    }
    if (password !== confirmPassword) {
      setError('รหัสผ่านและยืนยันรหัสผ่านไม่ตรงกัน');
      return;
    }
    setBusy(true);
    try {
      const res = await registerWithLiff({
        idToken,
        name: name.trim(),
        email: email.trim(),
        password,
        role,
      });
      setPendingUser(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleBind = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!identifier.trim() || !bindPassword) {
      setError('กรุณากรอกอีเมล (หรือรหัสผู้ใช้) และรหัสผ่านเดิม');
      return;
    }
    setBusy(true);
    try {
      const res = await bindWithLiff({
        idToken,
        identifier: identifier.trim(),
        password: bindPassword,
      });
      if (res.pendingApproval) {
        setPendingUser(res.user);
      } else {
        await onAuthenticated({ user: res.user, tables: res.tables });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const roleThai = (r: string) =>
    r === 'admin'
      ? 'แอดมิน (Admin)'
      : r === 'pharmacist'
      ? 'เภสัชกร'
      : r === 'approver'
      ? 'แพทย์ผู้อนุมัติ'
      : r === 'nurse'
      ? 'พยาบาล'
      : 'แพทย์';

  if (pendingUser) {
    return (
      <div className="auth-shell">
        <div className="auth-card" style={{ maxWidth: 460 }}>
          <div style={{ textAlign: 'center', marginBottom: 16 }}>
            <div
              className="brand-mark"
              style={{
                margin: '0 auto 12px',
                background: 'var(--warning-bg)',
                color: 'var(--warning-text)',
                width: 52,
                height: 52,
              }}
            >
              <Clock size={28} />
            </div>
            <h1 style={{ fontSize: '1.18rem', marginBottom: 6 }}>
              ลงทะเบียนสำเร็จ — รอเภสัชกรอนุมัติ
            </h1>
            <p style={{ fontSize: '0.88rem', color: 'var(--text-secondary)' }}>
              บันทึกข้อมูลของท่านลงในระบบ DUE รพ.จอมทอง เรียบร้อยแล้ว เมื่อเภสัชกรกดเปิดใช้งาน ท่านจะได้รับแจ้งเตือนทาง LINE ทันทีครับ
            </p>
          </div>

          <div
            style={{
              background: 'var(--bg-muted)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-sm)',
              padding: '12px 14px',
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
              fontSize: '0.88rem',
              marginBottom: 16,
            }}
          >
            <div>
              <strong>รหัสผู้ใช้ (ออกให้อัตโนมัติ):</strong>{' '}
              <span className="mono badge badge-info">{pendingUser.user_id}</span>
            </div>
            <div>
              <strong>ชื่อ-นามสกุล:</strong> {pendingUser.name}
            </div>
            <div>
              <strong>บทบาท:</strong> {roleThai(pendingUser.role)}
            </div>
            <div>
              <strong>อีเมล:</strong> <span className="mono">{pendingUser.email}</span>
            </div>
            <div>
              <strong>สถานะ:</strong>{' '}
              <span className="badge badge-warning">รออนุมัติเปิดใช้งาน</span>
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <button
              type="button"
              className="btn btn-primary"
              onClick={onRecheckStatus}
              disabled={busy}
            >
              <RefreshCw size={16} />
              ตรวจสอบสถานะการอนุมัติอีกครั้ง
            </button>
            <button
              type="button"
              className="btn"
              onClick={closeLiffWindowIfInClient}
            >
              ปิดหน้าต่างกลับไปที่แชท LINE
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="auth-shell">
      <div className="auth-card" style={{ maxWidth: 480 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 14 }}>
          <div className="brand-mark">
            <ShieldCheck size={22} />
          </div>
          <div>
            <h1 style={{ fontSize: '1.15rem', margin: 0 }}>DUE รพ.จอมทอง (LINE)</h1>
            <p style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', margin: 0 }}>
              ลงทะเบียนผู้ใช้งานใหม่ หรือผูก LINE กับบัญชีเดิม
            </p>
          </div>
        </div>

        {/* Verified LINE Profile Banner */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            background: '#f0fdf4',
            border: '1px solid var(--success-border)',
            borderRadius: 'var(--radius-sm)',
            padding: '8px 12px',
            marginBottom: 14,
            fontSize: '0.84rem',
          }}
        >
          {linePictureUrl ? (
            <img
              src={linePictureUrl}
              alt=""
              style={{ width: 32, height: 32, borderRadius: '50%', objectFit: 'cover' }}
            />
          ) : (
            <CheckCircle2 size={20} style={{ color: 'var(--success-text)', flexShrink: 0 }} />
          )}
          <div style={{ minWidth: 0 }}>
            <div style={{ fontWeight: 600, color: 'var(--success-text)' }}>
              เชื่อมต่อ LINE: {lineDisplayName || 'ผู้ใช้งาน LINE'}
            </div>
            <div style={{ fontSize: '0.76rem', color: 'var(--text-secondary)' }}>
              ระบบจะบันทึก LINE User ID ให้อัตโนมัติเมื่อกดส่งข้อมูล
            </div>
          </div>
        </div>

        {/* Mode Switcher */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: '1fr 1fr',
            gap: 8,
            marginBottom: 14,
          }}
        >
          <button
            type="button"
            className={`btn btn-sm ${mode === 'register' ? 'btn-primary' : ''}`}
            onClick={() => {
              setMode('register');
              setError(null);
            }}
          >
            <UserPlus size={15} />
            ลงทะเบียนผู้ใช้ใหม่
          </button>
          <button
            type="button"
            className={`btn btn-sm ${mode === 'bind' ? 'btn-primary' : ''}`}
            onClick={() => {
              setMode('bind');
              setError(null);
            }}
          >
            <Link2 size={15} />
            ผูกกับบัญชีเดิม
          </button>
        </div>

        {error && (
          <div className="alert alert-danger" role="alert" style={{ marginBottom: 12 }}>
            <AlertCircle size={17} style={{ flexShrink: 0, marginTop: 2 }} />
            <span>{error}</span>
          </div>
        )}

        {mode === 'register' ? (
          <form
            onSubmit={handleRegister}
            style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
          >
            <div className="field">
              <label htmlFor="liff-reg-name">
                ชื่อ–นามสกุล (พร้อมคำนำหน้า) <span className="req-star">*</span>
              </label>
              <input
                id="liff-reg-name"
                className="input"
                required
                placeholder="เช่น นพ.สมชาย ใจดี / พญ.สมหญิง รักษา"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>

            <div className="field">
              <label htmlFor="liff-reg-role">
                บทบาทผู้ใช้งาน <span className="req-star">*</span>
              </label>
              <select
                id="liff-reg-role"
                className="select"
                value={role}
                onChange={(e) =>
                  setRole(e.target.value as 'doctor' | 'nurse' | 'pharmacist')
                }
              >
                <option value="doctor">แพทย์ (doctor) — ออกรหัส DOC-XX อัตโนมัติ</option>
                <option value="nurse">พยาบาล (nurse) — ออกรหัส NUR-XX อัตโนมัติ</option>
                <option value="pharmacist">เภสัชกร (pharmacist) — ออกรหัส PHARM-XX อัตโนมัติ</option>
              </select>
            </div>

            <div className="field">
              <label htmlFor="liff-reg-email">
                อีเมล (สำหรับล็อกอินบนคอมพิวเตอร์) <span className="req-star">*</span>
              </label>
              <input
                id="liff-reg-email"
                className="input"
                type="email"
                required
                autoComplete="email"
                placeholder="name@hospital.go.th"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>

            <div className="field">
              <label htmlFor="liff-reg-pass">
                ตั้งรหัสผ่าน (อย่างน้อย 4 ตัวอักษร) <span className="req-star">*</span>
              </label>
              <input
                id="liff-reg-pass"
                className="input"
                type="password"
                required
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>

            <div className="field">
              <label htmlFor="liff-reg-pass2">
                ยืนยันรหัสผ่าน <span className="req-star">*</span>
              </label>
              <input
                id="liff-reg-pass2"
                className="input"
                type="password"
                required
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
              />
            </div>

            <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
              หมายเหตุ: ระบบจะรันรหัสผู้ใช้อัตโนมัติและส่งให้เภสัชกรกดอนุมัติเปิดใช้งาน (เพื่อความปลอดภัยของข้อมูลผู้ป่วย)
            </div>

            <button
              type="submit"
              className="btn btn-primary"
              disabled={busy}
            >
              <UserPlus size={16} />
              {busy ? 'กำลังบันทึกข้อมูล...' : 'ส่งคำขอลงทะเบียนผู้ใช้งาน'}
            </button>
          </form>
        ) : (
          <form
            onSubmit={handleBind}
            style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
          >
            <div style={{ fontSize: '0.84rem', color: 'var(--text-secondary)' }}>
              สำหรับแพทย์/บุคลากรที่มีบัญชีอยู่ในชีต <strong>Users</strong> แล้ว กรอกอีเมล (หรือรหัสผู้ใช้ เช่น <span className="mono">DOC-01</span>) และรหัสผ่านเดิมเพื่อเชื่อม LINE นี้เข้ากับบัญชีเดิมทันที
            </div>

            <div className="field">
              <label htmlFor="liff-bind-id">
                อีเมล หรือ รหัสผู้ใช้เดิม <span className="req-star">*</span>
              </label>
              <input
                id="liff-bind-id"
                className="input"
                required
                placeholder="เช่น DOC-01 หรืออีเมลที่ใช้ล็อกอิน"
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
              />
            </div>

            <div className="field">
              <label htmlFor="liff-bind-pass">
                รหัสผ่านเดิม <span className="req-star">*</span>
              </label>
              <input
                id="liff-bind-pass"
                className="input"
                type="password"
                required
                autoComplete="current-password"
                value={bindPassword}
                onChange={(e) => setBindPassword(e.target.value)}
              />
            </div>

            <button
              type="submit"
              className="btn btn-primary"
              disabled={busy}
            >
              <Link2 size={16} />
              {busy ? 'กำลังผูกบัญชี...' : 'ผูก LINE กับบัญชีเดิมและเข้าใช้งาน'}
            </button>
          </form>
        )}

        <div style={{ marginTop: 14, textAlign: 'center' }}>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={onGoToStandardLogin}
          >
            สลับไปหน้าล็อกอินด้วยอีเมล/รหัสผ่านปกติ
          </button>
        </div>
      </div>
    </div>
  );
}
