import { AlertCircle, UserPlus, X } from 'lucide-react';
import { useState } from 'react';
import type {
  DatabaseSnapshot,
  PendingMutation,
  UserRecord,
  UserRole,
} from '../types/due';
import { appendSheetRows, serializeUser, updateSheetRow } from '../services/sheetsDb';

interface UsersViewProps {
  db: DatabaseSnapshot;
  onRequestMutation: (mutation: PendingMutation) => void;
}

const ROLE_LABELS: Record<UserRole, string> = {
  doctor: 'แพทย์ (Doctor)',
  nurse: 'พยาบาล (Nurse)',
  pharmacist: 'เภสัชกร / แอดมิน (Pharmacist)',
};

export function UsersView({ db, onRequestMutation }: UsersViewProps) {
  const [showAdd, setShowAdd] = useState(false);
  const [userId, setUserId] = useState('');
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [role, setRole] = useState<UserRole>('doctor');
  const [lineId, setLineId] = useState('');
  const [err, setErr] = useState('');

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
    const uid = userId.trim();
    const em = email.trim().toLowerCase();
    const nm = name.trim();
    if (!uid || !em || !nm) {
      setErr('กรุณากรอก รหัสผู้ใช้, อีเมล Google และชื่อ-นามสกุล ให้ครบถ้วน');
      return;
    }
    if (db.users.some((u) => u.user_id === uid)) {
      setErr(`รหัสผู้ใช้ ${uid} มีอยู่แล้วในระบบ`);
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
        'อย่าลืมแชร์สิทธิ์ Editor ของไฟล์ Google Sheet DUE databse ให้กับอีเมลนี้ด้วย (และเพิ่มใน OAuth Test users หากแอปยังอยู่ในโหมด Testing)',
      ],
      execute: async () => {
        await appendSheetRows('Users', [serializeUser(newUser)]);
        setShowAdd(false);
        setUserId('');
        setEmail('');
        setName('');
        setLineId('');
      },
    });
  };

  const toggleActive = (u: UserRecord) => {
    if (!u._rowIndex) return;
    const updated: UserRecord = { ...u, active: !u.active };
    onRequestMutation({
      title: updated.active ? 'ยืนยันเปิดใช้งานบัญชี' : 'ยืนยันปิดใช้งานบัญชี',
      actionDescription: `${updated.active ? 'เปิดใช้งาน' : 'ปิดใช้งาน'} บัญชี ${u.name} (${u.user_id})`,
      targetSheet: `Users (แถวที่ ${u._rowIndex})`,
      affectedCount: 1,
      danger: !updated.active,
      execute: async () => {
        await updateSheetRow('Users', u._rowIndex!, serializeUser(updated));
      },
    });
  };

  return (
    <div>
      <div className="toolbar">
        <div>
          <h2 style={{ fontSize: '1.05rem' }}>จัดการผู้ใช้งานและสิทธิ์ (Users)</h2>
          <p style={{ fontSize: '0.84rem', color: 'var(--text-muted)' }}>
            กำหนดสิทธิ์แพทย์ พยาบาล และเภสัชกร โดยจับคู่จากอีเมล Google ที่ใช้เข้าสู่ระบบ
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

      <div className="surface">
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>รหัสผู้ใช้ (user_id)</th>
                <th>ชื่อ-นามสกุล</th>
                <th>อีเมล Google</th>
                <th>บทบาท</th>
                <th>LINE ID</th>
                <th>สถานะ</th>
                <th style={{ width: 120 }}>จัดการ</th>
              </tr>
            </thead>
            <tbody>
              {db.users.map((u) => (
                <tr key={u.user_id}>
                  <td className="mono" style={{ fontWeight: 600 }}>
                    {u.user_id}
                  </td>
                  <td>{u.name}</td>
                  <td className="mono">{u.email}</td>
                  <td>
                    <span
                      className={`badge ${
                        u.role === 'pharmacist'
                          ? 'badge-info'
                          : u.role === 'doctor'
                          ? 'badge-success'
                          : 'badge-neutral'
                      }`}
                    >
                      {ROLE_LABELS[u.role]}
                    </span>
                  </td>
                  <td className="mono">{u.line_id || '-'}</td>
                  <td>
                    {u.active ? (
                      <span className="badge badge-success">ใช้งานอยู่</span>
                    ) : (
                      <span className="badge badge-danger">ปิดใช้งาน</span>
                    )}
                  </td>
                  <td>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => toggleActive(u)}
                    >
                      {u.active ? 'ปิดใช้งาน' : 'เปิดใช้งาน'}
                    </button>
                  </td>
                </tr>
              ))}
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
                      <option value="nurse">พยาบาล (กรอกแทนแพทย์ได้ทุกใบ)</option>
                      <option value="pharmacist">เภสัชกร (แอดมิน/ประเมินทุกใบ)</option>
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
                      อีเมล Google <span className="req-star">*</span>
                    </label>
                    <input
                      id="u-email"
                      className="input mono"
                      type="email"
                      placeholder="doctor@gmail.com"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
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
    </div>
  );
}
