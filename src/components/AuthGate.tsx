import { AlertCircle, ChevronDown, ChevronUp, Settings, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import {
  DEFAULT_SPREADSHEET_ID,
  getConfiguredClientId,
  getConfiguredSpreadsheetId,
  saveConfiguredClientId,
  saveConfiguredSpreadsheetId,
} from '../services/googleAuth';
import { GoogleAuthorizeButton } from './GoogleAuthorizeButton';

interface AuthGateProps {
  loading: boolean;
  error: string | null;
  onSignIn: () => void;
}

export function AuthGate({ loading, error, onSignIn }: AuthGateProps) {
  const [clientId, setClientId] = useState(getConfiguredClientId());
  const [sheetId, setSheetId] = useState(getConfiguredSpreadsheetId());
  const [showConfig, setShowConfig] = useState(!getConfiguredClientId());
  const [savedNotice, setSavedNotice] = useState(false);

  const currentOrigin = typeof window !== 'undefined' ? window.location.origin : '';

  const handleSaveConfig = (e: React.FormEvent) => {
    e.preventDefault();
    saveConfiguredClientId(clientId);
    saveConfiguredSpreadsheetId(sheetId || DEFAULT_SPREADSHEET_ID);
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 3000);
  };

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
              โรงพยาบาลจอมทอง — เชื่อมต่อฐานข้อมูล Google Sheets โดยตรง
            </p>
          </div>
        </div>

        <p style={{ fontSize: '0.92rem', color: 'var(--text-secondary)', marginBottom: 18 }}>
          กรุณาเข้าสู่ระบบด้วยบัญชี Google ที่ได้รับสิทธิ์เข้าถึงไฟล์ฐานข้อมูล{' '}
          <span className="mono">DUE databse</span> ระบบจะกำหนดสิทธิ์การใช้งาน (แพทย์ / พยาบาล /
          เภสัชกร) ตามอีเมลที่ลงทะเบียนไว้ในแท็บ <span className="mono">Users</span>
        </p>

        {error && (
          <div className="alert alert-danger" role="alert">
            <AlertCircle size={18} style={{ flexShrink: 0, marginTop: 2 }} />
            <div>{error}</div>
          </div>
        )}

        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <GoogleAuthorizeButton
            onClick={onSignIn}
            disabled={loading || !clientId.trim()}
            label={loading ? 'กำลังตรวจสอบสิทธิ์และโหลดข้อมูล...' : 'เข้าสู่ระบบด้วย Google'}
          />
          {!clientId.trim() && (
            <p className="field-hint" style={{ color: 'var(--warning-text)' }}>
              * กรุณากรอก Google OAuth 2.0 Web Client ID ด้านล่างก่อนกดเข้าสู่ระบบครั้งแรก
            </p>
          )}
        </div>

        <div className="setup-box">
          <button
            id="btn-toggle-oauth-config"
            type="button"
            className="btn btn-ghost btn-sm"
            style={{ width: '100%', justifyContent: 'space-between', padding: '4px 0' }}
            onClick={() => setShowConfig((v) => !v)}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontWeight: 600 }}>
              <Settings size={16} />
              ตั้งค่าการเชื่อมต่อ Google Sheets (OAuth Client ID &amp; Sheet ID)
            </span>
            {showConfig ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
          </button>

          {showConfig && (
            <form onSubmit={handleSaveConfig} style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div className="field">
                <label htmlFor="input-client-id">
                  Google OAuth 2.0 Web Client ID <span className="req-star">*</span>
                </label>
                <input
                  id="input-client-id"
                  className="input mono"
                  type="text"
                  placeholder="xxxxxxxxxxxx-xxxxxxxxxxxxxxxx.apps.googleusercontent.com"
                  value={clientId}
                  onChange={(e) => setClientId(e.target.value)}
                />
                <span className="field-hint">
                  เป็น Public Client ID เท่านั้น (ไม่ใช้ Client Secret และไม่ต้องผูกบัตรเครดิต)
                </span>
              </div>

              <div className="field">
                <label htmlFor="input-sheet-id">Google Spreadsheet ID</label>
                <input
                  id="input-sheet-id"
                  className="input mono"
                  type="text"
                  value={sheetId}
                  onChange={(e) => setSheetId(e.target.value)}
                />
                <span className="field-hint">
                  ค่าเริ่มต้นเชื่อมต่อกับไฟล์ DUE databse ของ รพ.จอมทอง เรียบร้อยแล้ว
                </span>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <button id="btn-save-oauth-config" type="submit" className="btn btn-primary btn-sm">
                  บันทึกการตั้งค่า
                </button>
                {savedNotice && (
                  <span style={{ fontSize: '0.84rem', color: 'var(--success-text)', fontWeight: 600 }}>
                    บันทึกแล้ว สามารถกดเข้าสู่ระบบได้เลย
                  </span>
                )}
              </div>

              <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 10 }}>
                <strong style={{ fontSize: '0.84rem' }}>วิธีสร้าง OAuth Client ID ฟรี (ทำครั้งเดียว ไม่ต้องผูกบัตร):</strong>
                <ol className="setup-steps">
                  <li>
                    เปิด{' '}
                    <a
                      href="https://console.cloud.google.com/apis/library/sheets.googleapis.com?utm_source=antigravity"
                      target="_blank"
                      rel="noreferrer"
                    >
                      Google Cloud Console — Google Sheets API
                    </a>{' '}
                    สร้างโปรเจกต์ใหม่ (ไม่ต้องผูก Billing) แล้วกด <strong>Enable</strong>
                  </li>
                  <li>
                    ไปที่{' '}
                    <a
                      href="https://console.cloud.google.com/auth/audience?utm_source=antigravity"
                      target="_blank"
                      rel="noreferrer"
                    >
                      Google Auth Platform → Audience
                    </a>{' '}
                    เลือก External แล้วเพิ่มอีเมลบุคลากรในช่อง <strong>Test users</strong> (หรือกด Publish)
                  </li>
                  <li>
                    ไปที่{' '}
                    <a
                      href="https://console.cloud.google.com/auth/clients?utm_source=antigravity"
                      target="_blank"
                      rel="noreferrer"
                    >
                      Clients → Create Client
                    </a>{' '}
                    เลือกชนิด <strong>Web application</strong> และเพิ่ม Authorized JavaScript origin:{' '}
                    <code className="mono">{currentOrigin || 'https://suriyasuwannama.github.io'}</code>
                  </li>
                  <li>คัดลอก Client ID มาวางด้านบน (หรือตั้งค่าใน GitHub Repository Variable ชื่อ <code className="mono">VITE_GOOGLE_CLIENT_ID</code> เพื่อให้ทุกคนไม่ต้องกรอกเอง)</li>
                </ol>
              </div>
            </form>
          )}
        </div>
      </div>
    </main>
  );
}
