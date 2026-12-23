import { AlertCircle, ChevronDown, ChevronUp, Lock, LogIn, Mail, Settings, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import {
  getConfiguredGasUrl,
  isGasUrlFromEnv,
  saveConfiguredGasUrl,
} from '../services/gasApi';

interface AuthGateProps {
  loading: boolean;
  error: string | null;
  onLogin: (email: string, password: string) => void;
}

export function AuthGate({ loading, error, onLogin }: AuthGateProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [gasUrl, setGasUrl] = useState(getConfiguredGasUrl());
  const [showConfig, setShowConfig] = useState(!getConfiguredGasUrl());
  const [savedNotice, setSavedNotice] = useState(false);

  const envConfigured = isGasUrlFromEnv();

  const handleSubmitLogin = (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password) return;
    onLogin(email.trim(), password);
  };

  const handleSaveConfig = (e: React.FormEvent) => {
    e.preventDefault();
    saveConfiguredGasUrl(gasUrl);
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 3000);
  };

  const hasApiUrl = Boolean(getConfiguredGasUrl() || gasUrl.trim());

  return (
    <main className="auth-page">
      <div className="auth-card">
        <div className="auth-header">
          <div className="auth-logo">
            <ShieldCheck size={26} />
          </div>
          <div>
            <h1 style={{ fontSize: '1.25rem' }}>ระบบประเมินการใช้ยาต้านจุลชีพ (DUE)</h1>
            <p style={{ fontSize: '0.88rem', color: 'var(--text-secondary)' }}>
              โรงพยาบาลจอมทอง — เข้าสู่ระบบสำหรับบุคลากร (แพทย์ / พยาบาล / เภสัชกร)
            </p>
          </div>
        </div>

        {error && (
          <div className="alert alert-danger" role="alert">
            <AlertCircle size={18} style={{ flexShrink: 0, marginTop: 2 }} />
            <div>{error}</div>
          </div>
        )}

        <form onSubmit={handleSubmitLogin} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="field">
            <label htmlFor="login-email">อีเมล หรือ รหัสผู้ใช้ (Email / User ID)</label>
            <div style={{ position: 'relative' }}>
              <Mail
                size={16}
                style={{
                  position: 'absolute',
                  left: 11,
                  top: '50%',
                  transform: 'translateY(-50%)',
                  color: 'var(--text-muted)',
                }}
              />
              <input
                id="login-email"
                className="input"
                style={{ paddingLeft: 35 }}
                type="text"
                autoComplete="username"
                placeholder="เช่น suriya.suwannama@gmail.com หรือ PHARM-001"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            </div>
          </div>

          <div className="field">
            <label htmlFor="login-password">รหัสผ่าน (Password)</label>
            <div style={{ position: 'relative' }}>
              <Lock
                size={16}
                style={{
                  position: 'absolute',
                  left: 11,
                  top: '50%',
                  transform: 'translateY(-50%)',
                  color: 'var(--text-muted)',
                }}
              />
              <input
                id="login-password"
                className="input"
                style={{ paddingLeft: 35 }}
                type="password"
                autoComplete="current-password"
                placeholder="กรอกรหัสผ่าน"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
            </div>
          </div>

          <button
            id="btn-login-submit"
            type="submit"
            className="btn btn-primary"
            style={{ width: '100%', padding: '11px 16px', fontSize: '0.96rem', fontWeight: 600 }}
            disabled={loading || !hasApiUrl}
          >
            <LogIn size={18} />
            {loading ? 'กำลังตรวจสอบสิทธิ์และโหลดข้อมูล...' : 'เข้าสู่ระบบ'}
          </button>

          {!hasApiUrl && (
            <p className="field-hint" style={{ color: 'var(--warning-text)' }}>
              * กรุณาวาง Apps Script Web App URL ด้านล่างก่อนเข้าสู่ระบบครั้งแรก (ทำครั้งเดียว)
            </p>
          )}
        </form>

        {!envConfigured && (
          <div className="setup-box">
            <button
              id="btn-toggle-gas-config"
              type="button"
              className="btn btn-ghost btn-sm"
              style={{ width: '100%', justifyContent: 'space-between', padding: '4px 0' }}
              onClick={() => setShowConfig((v) => !v)}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontWeight: 600 }}>
                <Settings size={16} />
                ตั้งค่า Apps Script Backend URL (สำหรับแอดมิน)
              </span>
              {showConfig ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
            </button>

            {showConfig && (
              <form
                onSubmit={handleSaveConfig}
                style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 10 }}
              >
                <div className="field">
                  <label htmlFor="input-gas-url">
                    Apps Script Web App URL <span className="req-star">*</span>
                  </label>
                  <input
                    id="input-gas-url"
                    className="input mono"
                    type="url"
                    placeholder="https://script.google.com/macros/s/.../exec"
                    value={gasUrl}
                    onChange={(e) => setGasUrl(e.target.value)}
                  />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <button id="btn-save-gas-url" type="submit" className="btn btn-primary btn-sm">
                    บันทึก URL
                  </button>
                  {savedNotice && (
                    <span style={{ fontSize: '0.84rem', color: 'var(--success-text)', fontWeight: 600 }}>
                      บันทึกแล้ว สามารถล็อกอินได้เลย
                    </span>
                  )}
                </div>
                <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 10 }}>
                  <strong style={{ fontSize: '0.84rem' }}>วิธี Deploy Apps Script Backend (ทำครั้งเดียว):</strong>
                  <ol className="setup-steps">
                    <li>
                      เปิดไฟล์ Google Sheet <strong>DUE databse</strong> → <strong>ส่วนขยาย → Apps Script</strong>
                    </li>
                    <li>
                      คัดลอกโค้ดจากไฟล์ <code className="mono">gas/Code.gs</code> ใน GitHub ไปวางทับใน{' '}
                      <code className="mono">Code.gs</code> แล้วกดบันทึก
                    </li>
                    <li>
                      กด <strong>ทำให้ใช้งานได้ (Deploy) → การทำให้ใช้งานได้รายการใหม่ → เว็บแอป</strong> ตั้งค่า{' '}
                      <strong>ดำเนินการในชื่อ: ฉัน (Me)</strong> และ <strong>ผู้ที่มีสิทธิ์เข้าถึง: ทุกคน (Anyone)</strong>
                    </li>
                    <li>
                      นำ Web App URL (<code className="mono">.../exec</code>) มาวางด้านบน หรือใส่ใน GitHub Variable{' '}
                      <code className="mono">VITE_GAS_API_URL</code> เพื่อให้บุคลากรทุกคนใช้งานได้ทันทีโดยไม่ต้องตั้งค่าเอง
                    </li>
                  </ol>
                </div>
              </form>
            )}
          </div>
        )}
      </div>
    </main>
  );
}
