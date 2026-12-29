import { AlertCircle, CheckCircle2, KeyRound, Send, ShieldCheck, UserPlus, X } from 'lucide-react';
import { useState } from 'react';
import { sendTestLineToUser } from '../services/gasApi';
import { createUserAccount, updateUserAccount } from '../services/sheetsDb';
import { isAdminRole } from '../types/due';
import type {
  DatabaseSnapshot,
  PendingMutation,
  UserRecord,
  UserRole,
} from '../types/due';

interface UsersViewProps {
  db: DatabaseSnapshot;
  currentUser: UserRecord;
  onRequestMutation: (mutation: PendingMutation) => void;
}

const ROLE_LABELS: Record<UserRole, string> = {
  doctor: 'แพทย์ (Doctor)',
  approver: 'แพทย์ผู้อนุมัติ (Approver)',
  nurse: 'พยาบาล (Nurse)',
  pharmacist: 'เภสัชกร (Pharmacist)',
  admin: 'แอดมิน (Admin)',
};

export function UsersView({ db, currentUser, onRequestMutation }: UsersViewProps) {
  const viewerIsAdmin = isAdminRole(currentUser.role);
  const [showAdd, setShowAdd] = useState(false);
  const [userId, setUserId] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [role, setRole] = useState<UserRole>('doctor');
  const [lineId, setLineId] = useState('');
  const [err, setErr] = useState('');

  // Reset password modal
  const [resetTarget, setResetTarget] = useState<UserRecord | null>(null);
  const [newPassword, setNewPassword] = useState('');

  // Test LINE push feedback
  const [testingLineId, setTestingLineId] = useState<string | null>(null);
  const [lineNotice, setLineNotice] = useState<{ kind: 'success' | 'danger'; text: string } | null>(
    null
  );

  const pendingLineUsers = db.users.filter((u) => !u.active && Boolean(u.line_id));

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
    const uid = userId.trim();
    const em = email.trim().toLowerCase();
    const nm = name.trim();
    const pw = password.trim();
    if (!uid || !em || !nm || !pw) {
      setErr('กรุณากรอก รหัสผู้ใช้, อีเมล, รหัสผ่าน และชื่อ-นามสกุล ให้ครบถ้วน');
      return;
    }
    if (pw.length < 6) {
      setErr('รหัสผ่านควรมีความยาวอย่างน้อย 6 ตัวอักษร');
      return;
    }
    if (db.users.some((u) => u.user_id === uid || u.email === em)) {
      setErr(`รหัสผู้ใช้ ${uid} หรืออีเมล ${em} มีอยู่แล้วในระบบ`);
      return;
    }

    const newUser: UserRecord = {
      user_id: uid,
      email: em,
      name: nm,
      role,
      line_id: lineId.trim(),
      active: true,
    };

    onRequestMutation({
      title: 'ยืนยันเพิ่มผู้ใช้งานใหม่',
      actionDescription: `เพิ่มผู้ใช้ ${nm} (${uid}) บทบาท ${ROLE_LABELS[role]} อีเมล ${em}`,
      targetSheet: 'Users',
      affectedCount: 1,
      detailLines: [
        'รหัสผ่านจะถูกเข้ารหัสแบบ SHA-256 อัตโนมัติก่อนบันทึกลง Google Sheets',
        'ผู้ใช้สามารถเข้าสู่ระบบด้วยอีเมลและรหัสผ่านนี้ได้ทันทีโดยไม่ต้องแชร์ไฟล์ Google Sheet',
      ],
      execute: async () => {
        await createUserAccount(newUser, pw);
        setShowAdd(false);
        setUserId('');
        setEmail('');
        setPassword('');
        setName('');
        setLineId('');
      },
    });
  };

  const toggleActive = (u: UserRecord) => {
    const nextActive = !u.active;
    const isApprovingLineUser = nextActive && Boolean(u.line_id && u.line_id.startsWith('U'));
    onRequestMutation({
      title: isApprovingLineUser
        ? 'ยืนยันอนุมัติผู้ใช้งานใหม่ (LINE)'
        : nextActive
        ? 'ยืนยันเปิดใช้งานบัญชี'
        : 'ยืนยันปิดใช้งานบัญชี',
      actionDescription: `${nextActive ? 'เปิดใช้งาน' : 'ปิดใช้งาน'} บัญชี ${u.name} (${u.user_id})`,
      targetSheet: `Users (${u.user_id})`,
      affectedCount: 1,
      danger: !nextActive,
      detailLines: isApprovingLineUser
        ? ['ระบบจะส่งข้อความแจ้งเตือนทาง LINE ให้ผู้ใช้งานทราบทันทีว่าบัญชีได้รับการอนุมัติแล้ว']
        : undefined,
      execute: async () => {
        await updateUserAccount({ user_id: u.user_id, active: nextActive });
      },
    });
  };

  const handleTestLinePush = async (u: UserRecord) => {
    setTestingLineId(u.user_id);
    setLineNotice(null);
    try {
      const res = await sendTestLineToUser(u.user_id);
      setLineNotice({
        kind: 'success',
        text: `ส่งการ์ดแจ้งเตือนทดสอบไปยัง LINE ของ ${res.sentTo} เรียบร้อยแล้ว (งานค้าง ${res.totalPending} รายการ)`,
      });
    } catch (e) {
      setLineNotice({
        kind: 'danger',
        text: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setTestingLineId(null);
    }
  };

  const handleResetPassword = (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetTarget) return;
    const pw = newPassword.trim();
    if (pw.length < 6) return;
    onRequestMutation({
      title: 'ยืนยันเปลี่ยนรหัสผ่านผู้ใช้งาน',
      actionDescription: `ตั้งรหัสผ่านใหม่ให้บัญชี ${resetTarget.name} (${resetTarget.user_id})`,
      targetSheet: `Users (${resetTarget.user_id})`,
      affectedCount: 1,
      detailLines: ['รหัสผ่านใหม่จะถูกเข้ารหัสแบบ SHA-256 ก่อนบันทึก'],
      execute: async () => {
        await updateUserAccount({ user_id: resetTarget.user_id, newPassword: pw });
        setResetTarget(null);
        setNewPassword('');
      },
    });
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div className="toolbar" style={{ marginBottom: 0 }}>
        <div>
          <h2 style={{ fontSize: '1.05rem' }}>จัดการผู้ใช้งานและสิทธิ์ (Users)</h2>
          <p style={{ fontSize: '0.84rem', color: 'var(--text-muted)' }}>
            กำหนดบัญชีแพทย์ พยาบาล เภสัชกร อนุมัติผู้สมัครใหม่จาก LINE และทดสอบส่งแจ้งเตือน LINE
          </p>
        </div>
        <button
          id="btn-open-add-user"
          type="button"
          className="btn btn-primary"
          onClick={() => {
            setErr('');
            setShowAdd(true);
          }}
        >
          <UserPlus size={16} />
          เพิ่มผู้ใช้งาน
        </button>
      </div>

      {lineNotice && (
        <div
          className={`alert ${lineNotice.kind === 'success' ? 'alert-success' : 'alert-danger'}`}
          role="status"
          style={{ marginBottom: 0 }}
        >
          {lineNotice.kind === 'success' ? (
            <CheckCircle2 size={17} style={{ flexShrink: 0 }} />
          ) : (
            <AlertCircle size={17} style={{ flexShrink: 0 }} />
          )}
          <span>{lineNotice.text}</span>
        </div>
      )}

      {/* Pending LINE Registrations (Option A: Pharmacist Approval) */}
      {pendingLineUsers.length > 0 && (
        <div className="card" style={{ borderColor: 'var(--warning-border)' }}>
          <div className="card-header" style={{ background: '#fffbeb' }}>
            <div style={{ fontWeight: 700, color: '#92400e' }}>
              ผู้ใช้งานใหม่ลงทะเบียนผ่าน LINE รอเภสัชกรอนุมัติ ({pendingLineUsers.length} คน)
            </div>
          </div>
          <div className="card-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {pendingLineUsers.map((u) => (
              <div
                key={u.user_id}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: 10,
                  padding: '10px 12px',
                  background: 'var(--bg-muted)',
                  borderRadius: 'var(--radius-sm)',
                  border: '1px solid var(--border-subtle)',
                }}
              >
                <div>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <span className="mono badge badge-info">{u.user_id}</span>
                    <strong>{u.name}</strong>
                    <span className="badge badge-warning">{ROLE_LABELS[u.role]}</span>
                  </div>
                  <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: 3 }}>
                    อีเมล: <span className="mono">{u.email}</span> • เชื่อม LINE แล้ว
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  style={{ background: '#15803d', borderColor: '#15803d' }}
                  onClick={() => toggleActive(u)}
                >
                  <CheckCircle2 size={15} />
                  อนุมัติเปิดใช้งาน (+ แจ้ง LINE)
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="surface">
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>รหัสผู้ใช้ (user_id)</th>
                <th>ชื่อ-นามสกุล</th>
                <th>อีเมล</th>
                <th>บทบาท</th>
                <th>LINE</th>
                <th>สถานะ</th>
                <th style={{ width: 280 }}>จัดการ</th>
              </tr>
            </thead>
            <tbody>
              {db.users.map((u) => {
                const hasLine = Boolean(u.line_id && u.line_id.startsWith('U'));
                const targetIsAdmin = isAdminRole(u.role);
                const canManageAccount = !targetIsAdmin || viewerIsAdmin;
                const isSelf = u.user_id === currentUser.user_id;
                return (
                  <tr key={u.user_id}>
                    <td className="mono" style={{ fontWeight: 600 }}>
                      {u.user_id}
                    </td>
                    <td>{u.name}</td>
                    <td className="mono">{u.email}</td>
                    <td>
                      <span
                        className={`badge ${
                          u.role === 'admin'
                            ? 'badge-danger'
                            : u.role === 'pharmacist'
                            ? 'badge-info'
                            : u.role === 'approver'
                            ? 'badge-warning'
                            : u.role === 'doctor'
                            ? 'badge-success'
                            : 'badge-neutral'
                        }`}
                        style={
                          u.role === 'admin'
                            ? {
                                background: '#1e1b4b',
                                color: '#fff',
                                borderColor: '#1e1b4b',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 4,
                              }
                            : undefined
                        }
                      >
                        {u.role === 'admin' && <ShieldCheck size={12} />}
                        {ROLE_LABELS[u.role] || u.role}
                      </span>
                    </td>
                    <td>
                      {hasLine ? (
                        <span className="badge badge-success" title={u.line_id}>
                          เชื่อม LINE แล้ว
                        </span>
                      ) : (
                        <span style={{ color: 'var(--text-muted)', fontSize: '0.82rem' }}>
                          {u.line_id || 'ยังไม่ผูก'}
                        </span>
                      )}
                    </td>
                    <td>
                      {u.active ? (
                        <span className="badge badge-success">ใช้งานอยู่</span>
                      ) : (
                        <span className="badge badge-danger">
                          {hasLine ? 'รออนุมัติ' : 'ปิดใช้งาน'}
                        </span>
                      )}
                    </td>
                    <td>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        {hasLine && u.active && (
                          <button
                            type="button"
                            className="btn btn-sm"
                            disabled={testingLineId === u.user_id}
                            onClick={() => handleTestLinePush(u)}
                          >
                            <Send size={13} />
                            {testingLineId === u.user_id ? 'กำลังส่ง...' : 'ทดสอบ LINE'}
                          </button>
                        )}
                        {(u.role === 'doctor' || u.role === 'approver') && (
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => {
                              const nextRole: UserRole = u.role === 'approver' ? 'doctor' : 'approver';
                              onRequestMutation({
                                title:
                                  nextRole === 'approver'
                                    ? 'ตั้งเป็นแพทย์ผู้อนุมัติ'
                                    : 'เปลี่ยนกลับเป็นแพทย์ทั่วไป',
                                actionDescription: `เปลี่ยนบทบาทของ ${u.name} (${u.user_id}) เป็น ${ROLE_LABELS[nextRole]}`,
                                targetSheet: `Users (${u.user_id})`,
                                affectedCount: 1,
                                execute: async () => {
                                  await updateUserAccount({
                                    user_id: u.user_id,
                                    role: nextRole,
                                  });
                                },
                              });
                            }}
                          >
                            {u.role === 'approver' ? 'ยกเลิกผู้อนุมัติ' : 'ตั้งเป็นผู้อนุมัติ'}
                          </button>
                        )}
                        {viewerIsAdmin && (u.role === 'pharmacist' || u.role === 'admin') && !isSelf && (
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => {
                              const nextRole: UserRole = u.role === 'admin' ? 'pharmacist' : 'admin';
                              onRequestMutation({
                                title:
                                  nextRole === 'admin'
                                    ? 'ตั้งเป็นแอดมิน (Admin)'
                                    : 'ลดสิทธิ์เป็นเภสัชกรทั่วไป',
                                actionDescription: `เปลี่ยนบทบาทของ ${u.name} (${u.user_id}) เป็น ${ROLE_LABELS[nextRole]}`,
                                targetSheet: `Users (${u.user_id})`,
                                affectedCount: 1,
                                detailLines:
                                  nextRole === 'admin'
                                    ? ['สิทธิ์แอดมินจะสามารถมองเห็นปุ่มเปิด Google Sheet และจัดการสิทธิ์แอดมินได้']
                                    : ['จะซ่อนปุ่มเปิด Google Sheet จากบัญชีนี้'],
                                execute: async () => {
                                  await updateUserAccount({
                                    user_id: u.user_id,
                                    role: nextRole,
                                  });
                                },
                              });
                            }}
                          >
                            {u.role === 'admin' ? 'ยกเลิกแอดมิน' : 'ตั้งเป็นแอดมิน'}
                          </button>
                        )}
                        {canManageAccount && (
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => {
                              setResetTarget(u);
                              setNewPassword('');
                            }}
                          >
                            <KeyRound size={14} /> รหัสผ่าน
                          </button>
                        )}
                        {canManageAccount && !isSelf && (
                          <button
                            type="button"
                            className={`btn btn-sm ${!u.active && hasLine ? 'btn-primary' : ''}`}
                            onClick={() => toggleActive(u)}
                          >
                            {u.active ? 'ปิดใช้งาน' : hasLine ? 'อนุมัติ' : 'เปิดใช้งาน'}
                          </button>
                        )}
                        {!canManageAccount && (
                          <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                            จัดการได้เฉพาะแอดมิน
                          </span>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {showAdd && (
        <div className="modal-backdrop" onClick={() => setShowAdd(false)}>
          <div
            className="modal-card"
            role="dialog"
            aria-modal="true"
            aria-labelledby="add-user-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <h3 id="add-user-title">เพิ่มผู้ใช้งานใหม่</h3>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setShowAdd(false)}
              >
                <X size={18} />
              </button>
            </div>
            <form onSubmit={handleCreate}>
              <div className="modal-body">
                {err && (
                  <div className="alert alert-danger" role="alert">
                    <AlertCircle size={17} />
                    <span>{err}</span>
                  </div>
                )}
                <div className="form-grid">
                  <div className="field col-6">
                    <label htmlFor="u-id">
                      รหัสผู้ใช้ (user_id) <span className="req-star">*</span>
                    </label>
                    <input
                      id="u-id"
                      className="input mono"
                      placeholder="เช่น DOC-001, NURSE-01"
                      value={userId}
                      onChange={(e) => setUserId(e.target.value)}
                      required
                    />
                  </div>
                  <div className="field col-6">
                    <label htmlFor="u-role">
                      บทบาท <span className="req-star">*</span>
                    </label>
                    <select
                      id="u-role"
                      className="select"
                      value={role}
                      onChange={(e) => setRole(e.target.value as UserRole)}
                    >
                      <option value="doctor">แพทย์ (เห็นเฉพาะใบของตัวเอง)</option>
                      <option value="approver">แพทย์ผู้อนุมัติ (อนุมัติใบขอใช้ยาต่อทุกใบ)</option>
                      <option value="nurse">พยาบาล (กรอกแทนแพทย์ได้ทุกใบ)</option>
                      <option value="pharmacist">เภสัชกร (สร้าง/ประเมินทุกใบ)</option>
                      {viewerIsAdmin && (
                        <option value="admin">แอดมิน (สิทธิ์เต็ม + เปิด Google Sheet)</option>
                      )}
                    </select>
                  </div>
                  <div className="field col-12">
                    <label htmlFor="u-name">
                      ชื่อ-นามสกุล <span className="req-star">*</span>
                    </label>
                    <input
                      id="u-name"
                      className="input"
                      placeholder="เช่น นพ.สมชาย ใจดี"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      required
                    />
                  </div>
                  <div className="field col-12">
                    <label htmlFor="u-email">
                      อีเมลสำหรับเข้าสู่ระบบ <span className="req-star">*</span>
                    </label>
                    <input
                      id="u-email"
                      className="input mono"
                      type="email"
                      placeholder="doctor@chomthong.go.th หรือ Gmail"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      required
                    />
                  </div>
                  <div className="field col-12">
                    <label htmlFor="u-pass">
                      รหัสผ่านตั้งต้น (อย่างน้อย 6 ตัวอักษร) <span className="req-star">*</span>
                    </label>
                    <input
                      id="u-pass"
                      className="input"
                      type="password"
                      placeholder="กำหนดรหัสผ่าน (เข้ารหัส SHA-256 อัตโนมัติ)"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      required
                    />
                  </div>
                  <div className="field col-12">
                    <label htmlFor="u-line">LINE User ID (สำหรับแจ้งเตือนเฟส 2 — เว้นว่างได้)</label>
                    <input
                      id="u-line"
                      className="input mono"
                      value={lineId}
                      onChange={(e) => setLineId(e.target.value)}
                    />
                  </div>
                </div>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn" onClick={() => setShowAdd(false)}>
                  ยกเลิก
                </button>
                <button id="btn-submit-add-user" type="submit" className="btn btn-primary">
                  เพิ่มผู้ใช้งาน
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {resetTarget && (
        <div className="modal-backdrop" onClick={() => setResetTarget(null)}>
          <div
            className="modal-card"
            role="dialog"
            aria-modal="true"
            aria-labelledby="reset-pass-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <h3 id="reset-pass-title">เปลี่ยนรหัสผ่าน: {resetTarget.name}</h3>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setResetTarget(null)}
              >
                <X size={18} />
              </button>
            </div>
            <form onSubmit={handleResetPassword}>
              <div className="modal-body">
                <div className="field">
                  <label htmlFor="u-new-pass">
                    รหัสผ่านใหม่ (อย่างน้อย 6 ตัวอักษร) <span className="req-star">*</span>
                  </label>
                  <input
                    id="u-new-pass"
                    className="input"
                    type="password"
                    minLength={6}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    required
                  />
                </div>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn" onClick={() => setResetTarget(null)}>
                  ยกเลิก
                </button>
                <button type="submit" className="btn btn-primary">
                  บันทึกรหัสผ่านใหม่
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
