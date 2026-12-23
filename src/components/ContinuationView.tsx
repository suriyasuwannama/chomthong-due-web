import { AlertCircle, ArrowLeft, Clock, RefreshCw, Save, Send } from 'lucide-react';
import { useMemo, useState } from 'react';
import type {
  ContinuationRecord,
  DatabaseSnapshot,
  PendingMutation,
  UserRecord,
} from '../types/due';
import { appendSheetRows, serializeContinuation, updateSheetRow } from '../services/sheetsDb';
import {
  formatThaiDate,
  generateNextId,
  getMissingContinuationRounds,
  isFilledLate,
  isOverdue,
  nowBkkIso,
} from '../utils/clinical';

interface ContinuationViewProps {
  db: DatabaseSnapshot;
  currentUser: UserRecord;
  onRequestMutation: (mutation: PendingMutation) => void;
}

export function ContinuationView({
  db,
  currentUser,
  onRequestMutation,
}: ContinuationViewProps) {
  const [statusFilter, setStatusFilter] = useState('ACTIVE');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<ContinuationRecord | null>(null);
  const [error, setError] = useState('');

  const dueMap = useMemo(() => new Map(db.dues.map((d) => [d.due_id, d])), [db.dues]);
  const patientMap = useMemo(() => new Map(db.patients.map((p) => [p.hn, p])), [db.patients]);
  const userMap = useMemo(() => new Map(db.users.map((u) => [u.user_id, u])), [db.users]);

  // Compute all due Continuation rounds (Day 8, 15, 22, 29...) not yet created for active orders
  const pendingToGenerate = useMemo(() => {
    const out: Array<{ due_id: string; drug: string; round_no: number; due_date: string }> = [];
    for (const due of db.dues) {
      const missing = getMissingContinuationRounds(due, db.continuations);
      for (const m of missing) {
        out.push({ due_id: due.due_id, drug: due.drug, round_no: m.round_no, due_date: m.due_date });
      }
    }
    return out;
  }, [db.dues, db.continuations]);

  const visibleItems = useMemo(() => {
    return db.continuations
      .filter((c) => {
        if (c.status === 'deleted') return false;
        const parent = dueMap.get(c.due_id);
        if (!parent || parent.fill_status === 'deleted') return false;
        if (currentUser.role === 'doctor' && parent.doctor_id !== currentUser.user_id) {
          return false;
        }
        if (statusFilter === 'PENDING' && c.status !== 'pending' && c.status !== 'draft') {
          return false;
        }
        if (statusFilter === 'OVERDUE' && !isOverdue(c.due_date, c.status)) return false;
        if (statusFilter === 'FILLED' && c.status !== 'filled') return false;
        if (statusFilter === 'NOT_NEEDED' && c.status !== 'not_needed') return false;
        return true;
      })
      .sort((a, b) => (a.due_date || '').localeCompare(b.due_date || ''));
  }, [db.continuations, dueMap, currentUser, statusFilter]);

  const handleGenerateMissingRounds = () => {
    if (pendingToGenerate.length === 0) return;
    const now = nowBkkIso();
    const existingIds = db.continuations.map((c) => c.cont_id);
    const newRecords: ContinuationRecord[] = [];
    for (const item of pendingToGenerate) {
      const id = generateNextId('CNT', [...existingIds, ...newRecords.map((r) => r.cont_id)]);
      newRecords.push({
        cont_id: id,
        due_id: item.due_id,
        round_no: item.round_no,
        due_date: item.due_date,
        clinical_status: '',
        lab_culture_summary: '',
        continue_reason: '',
        planned_duration_days: '',
        status: 'pending',
        filled_by: '',
        filled_at: '',
        updated_by: currentUser.user_id,
        updated_at: now,
      });
    }

    onRequestMutation({
      title: 'ยืนยันสร้างใบขอใช้ยาต่อที่ถึงรอบกำหนด',
      actionDescription: `สร้างใบขอใช้ยาต่อจำนวน ${newRecords.length} ใบ สำหรับผู้ป่วยที่ยังไม่มีวันหยุดยา (รอบวันที่ 8, 15, 22...)`,
      targetSheet: 'Continuation',
      affectedCount: newRecords.length,
      detailLines: pendingToGenerate
        .slice(0, 6)
        .map((x) => `${x.due_id} (${x.drug}) — รอบที่ ${x.round_no} กำหนด ${formatThaiDate(x.due_date)}`),
      execute: async () => {
        await appendSheetRows('Continuation', newRecords.map(serializeContinuation));
      },
    });
  };

  if (selectedId && draft) {
    const parent = dueMap.get(draft.due_id);
    const patient = parent ? patientMap.get(parent.hn) : undefined;
    const doctor = parent ? userMap.get(parent.doctor_id) : undefined;
    const canEdit =
      draft.status !== 'not_needed' &&
      (currentUser.role === 'pharmacist' ||
        currentUser.role === 'nurse' ||
        (currentUser.role === 'doctor' && parent?.doctor_id === currentUser.user_id));

    const handleSave = (submitMode: 'draft' | 'filled') => {
      setError('');
      if (!draft._rowIndex) return;
      if (submitMode === 'filled') {
        if (!draft.clinical_status.trim() || !draft.continue_reason.trim()) {
          setError('กรุณากรอกอาการทางคลินิกปัจจุบัน และเหตุผลความจำเป็นในการใช้ยาต่อ');
          return;
        }
      }

      const now = nowBkkIso();
      const updated: ContinuationRecord = {
        ...draft,
        status: submitMode,
        filled_by: submitMode === 'filled' ? currentUser.user_id : draft.filled_by,
        filled_at: submitMode === 'filled' ? (draft.filled_at || now) : draft.filled_at,
        updated_by: currentUser.user_id,
        updated_at: now,
      };

      onRequestMutation({
        title: submitMode === 'filled' ? 'ยืนยันส่งใบขอใช้ยาต่อ' : 'ยืนยันบันทึกร่างใบขอใช้ยาต่อ',
        actionDescription: `บันทึกใบขอใช้ยาต่อ ${draft.cont_id} รอบที่ ${draft.round_no} (DUE ${draft.due_id})`,
        targetSheet: `Continuation (แถวที่ ${draft._rowIndex})`,
        affectedCount: 1,
        execute: async () => {
          await updateSheetRow('Continuation', draft._rowIndex!, serializeContinuation(updated));
          setSelectedId(null);
          setDraft(null);
        },
      });
    };

    const dayNumber = 8 + (draft.round_no - 1) * 7;

    return (
      <div>
        <div className="toolbar">
          <button
            type="button"
            className="btn"
            onClick={() => {
              setSelectedId(null);
              setDraft(null);
            }}
          >
            <ArrowLeft size={16} />
            กลับรายการใบขอใช้ยาต่อ
          </button>
          <span className="mono badge badge-info">
            {draft.cont_id} • รอบที่ {draft.round_no} (วันที่ {dayNumber})
          </span>
        </div>

        <div className="section-block">
          <div className="section-head">
            <h2>แบบขออนุมัติใช้ยาต้านจุลชีพควบคุมต่อเนื่อง (รอบที่ {draft.round_no} — วันที่ {dayNumber})</h2>
            <span style={{ fontSize: '0.84rem', color: 'var(--text-secondary)' }}>
              ครบกำหนด {formatThaiDate(draft.due_date)}
            </span>
          </div>
          <div className="section-body">
            <div
              className="form-grid"
              style={{
                background: 'var(--bg-muted)',
                border: '1px solid var(--border-subtle)',
                borderRadius: 'var(--radius-sm)',
                padding: 14,
                marginBottom: 18,
                fontSize: '0.9rem',
              }}
            >
              <div className="col-4">
                <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>ยาที่ขอใช้ต่อ</div>
                <div style={{ fontWeight: 700, color: 'var(--brand-primary)' }}>{parent?.drug || '-'}</div>
              </div>
              <div className="col-4">
                <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>ผู้ป่วย (HN)</div>
                <div style={{ fontWeight: 600 }}>{patient?.full_name || '-'}</div>
                <div className="mono" style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                  HN {parent?.hn || '-'}
                </div>
              </div>
              <div className="col-4">
                <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>แพทย์เจ้าของใบ / วันสั่งยา</div>
                <div>{doctor?.name || parent?.doctor_id || '-'}</div>
                <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                  วันสั่งยา: {formatThaiDate(parent?.order_date || '')}
                </div>
              </div>
            </div>

            {error && (
              <div className="alert alert-danger" role="alert">
                <AlertCircle size={18} />
                <span>{error}</span>
              </div>
            )}

            <div className="form-grid">
              <div className="field col-6">
                <label htmlFor="cont-clinical">
                  อาการทางคลินิกปัจจุบัน <span className="req-star">*</span>
                </label>
                <select
                  id="cont-clinical"
                  className="select"
                  disabled={!canEdit}
                  value={draft.clinical_status}
                  onChange={(e) => setDraft({ ...draft, clinical_status: e.target.value })}
                >
                  <option value="">-- เลือกอาการปัจจุบัน --</option>
                  <option value="อาการดีขึ้นแต่ยังไม่ครบคอร์ส">อาการดีขึ้น แต่ยังไม่ครบระยะเวลาการรักษา</option>
                  <option value="อาการคงที่ ยังมีไข้/ติดเชื้อ">อาการคงที่ ยังมีไข้หรือภาวะติดเชื้อ</option>
                  <option value="อาการยังไม่ดีขึ้น / รอประเมินเพิ่มเติม">อาการยังไม่ดีขึ้น / รอประเมินเพิ่มเติม</option>
                  <option value="ติดเชื้อตำแหน่งลึก (เช่น CNS, Bone/Joint, Endocarditis)">
                    ติดเชื้อตำแหน่งลึกที่ต้องใช้ยาระยะยาว (CNS, Bone/Joint, Endocarditis ฯลฯ)
                  </option>
                </select>
              </div>

              <div className="field col-6">
                <label htmlFor="cont-planned-days">แผนระยะเวลาที่คาดว่าจะใช้ต่อ (วัน)</label>
                <input
                  id="cont-planned-days"
                  className="input"
                  type="number"
                  min="1"
                  disabled={!canEdit}
                  placeholder="เช่น 7 หรือ 14 วัน"
                  value={draft.planned_duration_days}
                  onChange={(e) => setDraft({ ...draft, planned_duration_days: e.target.value })}
                />
              </div>

              <div className="field col-12">
                <label htmlFor="cont-lab">สรุปผลแล็บ / ผลเพาะเชื้อล่าสุด</label>
                <textarea
                  id="cont-lab"
                  className="textarea"
                  disabled={!canEdit}
                  placeholder="เช่น WBC, CRP, Procalcitonin, ผลเพาะเชื้อซ้ำ หรือภาพถ่ายรังสีล่าสุด"
                  value={draft.lab_culture_summary}
                  onChange={(e) => setDraft({ ...draft, lab_culture_summary: e.target.value })}
                />
              </div>

              <div className="field col-12">
                <label htmlFor="cont-reason">
                  เหตุผลความจำเป็นที่ต้องใช้ยาต่อ <span className="req-star">*</span>
                </label>
                <textarea
                  id="cont-reason"
                  className="textarea"
                  disabled={!canEdit}
                  placeholder="ระบุเหตุผลทางคลินิกในการขอใช้ยาต่อ"
                  value={draft.continue_reason}
                  onChange={(e) => setDraft({ ...draft, continue_reason: e.target.value })}
                />
              </div>
            </div>

            {canEdit && (
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 18 }}>
                <button type="button" className="btn" onClick={() => handleSave('draft')}>
                  <Save size={16} />
                  บันทึกร่าง
                </button>
                <button
                  id="btn-submit-continuation"
                  type="button"
                  className="btn btn-primary"
                  onClick={() => handleSave('filled')}
                >
                  <Send size={16} />
                  ส่งใบขอใช้ยาต่อ
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div>
      <div className="toolbar">
        <div className="toolbar-group">
          <select
            id="filter-cont-status"
            className="select"
            style={{ width: 'auto' }}
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
          >
            <option value="ACTIVE">ทุกสถานะ</option>
            <option value="PENDING">รอกรอก / ร่าง</option>
            <option value="OVERDUE">เกินกำหนด</option>
            <option value="FILLED">กรอกแล้ว</option>
            <option value="NOT_NEEDED">ไม่ต้องทำ (หยุดยาก่อน)</option>
          </select>
        </div>

        {currentUser.role === 'pharmacist' && pendingToGenerate.length > 0 && (
          <button
            id="btn-generate-continuations"
            type="button"
            className="btn btn-primary"
            onClick={handleGenerateMissingRounds}
          >
            <RefreshCw size={16} />
            สร้างใบขอใช้ยาต่อที่ถึงรอบอัตโนมัติ ({pendingToGenerate.length} ใบ)
          </button>
        )}
      </div>

      <div className="surface">
        <div className="surface-header">
          <strong>รายการใบขอใช้ยาต่อ ({visibleItems.length} รายการ)</strong>
          <span style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>
            กำหนดทุก 7 วัน นับจากวันสั่งยา (วันที่ 8, 15, 22, 29...) จนกว่าจะลงวันหยุดยา
          </span>
        </div>
        {visibleItems.length === 0 ? (
          <div className="empty-state">
            <strong>ไม่มีรายการใบขอใช้ยาต่อในสถานะนี้</strong>
            <p>เมื่อผู้ป่วยใช้ยาต่อเนื่องถึงวันที่ 8, 15, 22… โดยยังไม่ได้ลงวันหยุดยา ระบบจะแจ้งสร้างรอบให้อัตโนมัติ</p>
          </div>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>รหัสใบ</th>
                  <th>อ้างอิง DUE / ยา</th>
                  <th>ผู้ป่วย (HN)</th>
                  <th>แพทย์เจ้าของใบ</th>
                  <th>รอบที่ (วันที่)</th>
                  <th>กำหนดส่ง</th>
                  <th>สถานะ</th>
                </tr>
              </thead>
              <tbody>
                {visibleItems.map((c) => {
                  const parent = dueMap.get(c.due_id);
                  const pt = parent ? patientMap.get(parent.hn) : undefined;
                  const doc = parent ? userMap.get(parent.doctor_id) : undefined;
                  const overdue = isOverdue(c.due_date, c.status);
                  const late = isFilledLate(c.due_date, c.filled_at, c.status);
                  const dayNum = 8 + (c.round_no - 1) * 7;

                  return (
                    <tr
                      key={c.cont_id}
                      className="clickable"
                      onClick={() => {
                        setSelectedId(c.cont_id);
                        setDraft({ ...c });
                        setError('');
                      }}
                    >
                      <td className="mono" style={{ fontWeight: 600, color: 'var(--brand-primary)' }}>
                        {c.cont_id}
                      </td>
                      <td>
                        <div style={{ fontWeight: 600 }}>{parent?.drug || '-'}</div>
                        <div className="mono" style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                          {c.due_id}
                        </div>
                      </td>
                      <td>
                        <div>{pt?.full_name || '-'}</div>
                        <div className="mono" style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                          HN {parent?.hn || '-'}
                        </div>
                      </td>
                      <td>{doc?.name || parent?.doctor_id || '-'}</td>
                      <td>
                        รอบที่ {c.round_no} (วันที่ {dayNum})
                      </td>
                      <td>{formatThaiDate(c.due_date)}</td>
                      <td>
                        {c.status === 'filled' ? (
                          <div style={{ display: 'flex', gap: 4 }}>
                            <span className="badge badge-success">กรอกแล้ว</span>
                            {late && <span className="badge badge-warning">กรอกช้า</span>}
                          </div>
                        ) : c.status === 'not_needed' ? (
                          <span className="badge badge-neutral">ไม่ต้องทำ</span>
                        ) : overdue ? (
                          <span className="badge badge-danger">
                            <Clock size={12} /> เกินกำหนด
                          </span>
                        ) : (
                          <span className="badge badge-warning">
                            {c.status === 'draft' ? 'ร่าง' : 'รอกรอก'}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
