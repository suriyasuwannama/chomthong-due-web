import { AlertCircle, ArrowLeft, Clock, FlaskConical, Save, Send } from 'lucide-react';
import { useMemo, useState } from 'react';
import { DEESCALATE_CONFIRM_REASONS, isPharmacistLike } from '../types/due';
import type {
  DatabaseSnapshot,
  DeEscalateActionType,
  DeEscalateConfirmReason,
  DeEscalateRecord,
  PendingMutation,
  UserRecord,
} from '../types/due';
import { serializeDeEscalate, updateSheetRow } from '../services/sheetsDb';
import { formatThaiDate, isFilledLate, isOverdue, nowBkkIso } from '../utils/clinical';

interface DeEscalateViewProps {
  db: DatabaseSnapshot;
  currentUser: UserRecord;
  onRequestMutation: (mutation: PendingMutation) => void;
}

export function DeEscalateView({
  db,
  currentUser,
  onRequestMutation,
}: DeEscalateViewProps) {
  const [statusFilter, setStatusFilter] = useState('ACTIVE');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<DeEscalateRecord | null>(null);
  const [error, setError] = useState('');

  const dueMap = useMemo(() => new Map(db.dues.map((d) => [d.due_id, d])), [db.dues]);
  const patientMap = useMemo(() => new Map(db.patients.map((p) => [p.hn, p])), [db.patients]);
  const userMap = useMemo(() => new Map(db.users.map((u) => [u.user_id, u])), [db.users]);

  const visibleItems = useMemo(() => {
    return db.deEscalates
      .filter((de) => {
        if (de.status === 'deleted') return false;
        const parent = dueMap.get(de.due_id);
        if (!parent || parent.fill_status === 'deleted') return false;
        if (
          (currentUser.role === 'doctor' || currentUser.role === 'approver') &&
          parent.doctor_id !== currentUser.user_id
        ) {
          return false;
        }
        if (statusFilter === 'PENDING' && de.status !== 'pending' && de.status !== 'draft') {
          return false;
        }
        if (statusFilter === 'OVERDUE' && !isOverdue(de.due_date, de.status)) {
          return false;
        }
        if (statusFilter === 'FILLED' && de.status !== 'filled') return false;
        if (statusFilter === 'NOT_NEEDED' && de.status !== 'not_needed') return false;
        return true;
      })
      .sort((a, b) => (a.due_date || '').localeCompare(b.due_date || ''));
  }, [db.deEscalates, dueMap, currentUser, statusFilter]);

  const openRecord = (rec: DeEscalateRecord) => {
    setSelectedId(rec.deesc_id);
    setDraft({ ...rec });
    setError('');
  };

  if (selectedId && draft) {
    const parent = dueMap.get(draft.due_id);
    const patient = parent ? patientMap.get(parent.hn) : undefined;
    const doctor = parent ? userMap.get(parent.doctor_id) : undefined;
    const visitDueIds = new Set<string>([draft.due_id]);
    if (parent) {
      for (const d of db.dues) {
        if (d.fill_status === 'deleted' || d.hn !== parent.hn) continue;
        if (parent.vn_an && d.vn_an ? d.vn_an === parent.vn_an : d.order_date === parent.order_date) {
          visitDueIds.add(d.due_id);
        }
      }
    }
    const cultures = db.cultures.filter((c) => visitDueIds.has(c.due_id));
    const canEdit =
      draft.status !== 'not_needed' &&
      (isPharmacistLike(currentUser.role) ||
        currentUser.role === 'nurse' ||
        ((currentUser.role === 'doctor' || currentUser.role === 'approver') &&
          parent?.doctor_id === currentUser.user_id));

    const handleActionChange = (action: DeEscalateActionType) => {
      setDraft({
        ...draft,
        action_type: action,
        // Clear unrelated fields cleanly when switching main option
        ...(action !== 'de_escalate' ? { deesc_drug: '', deesc_dose: '' } : {}),
        ...(action !== 'confirm_same' ? { confirm_reason: '', confirm_reason_other: '' } : {}),
        ...(action !== 'switch_drug' ? { new_drug: '', new_dose: '' } : {}),
      });
    };

    const handleSave = (submitMode: 'draft' | 'filled') => {
      setError('');

      if (submitMode === 'filled') {
        if (!draft.action_type) {
          setError('กรุณาเลือกแนวทางการใช้ยา (ข้อ 1, 2 หรือ 3)');
          return;
        }
        if (draft.action_type === 'de_escalate' && (!draft.deesc_drug.trim() || !draft.deesc_dose.trim())) {
          setError('กรณีเลือก De-escalate ยาได้ กรุณาระบุชื่อยาและขนาดยาที่ใช้');
          return;
        }
        if (draft.action_type === 'confirm_same') {
          if (!draft.confirm_reason) {
            setError('กรณีเลือกยืนยันการใช้ยาเดิม กรุณาเลือกเหตุผล 1 ข้อ');
            return;
          }
          if (draft.confirm_reason === 'other' && !draft.confirm_reason_other.trim()) {
            setError('กรุณาระบุรายละเอียดเหตุผลอื่น');
            return;
          }
        }
        if (draft.action_type === 'switch_drug' && (!draft.new_drug.trim() || !draft.new_dose.trim())) {
          setError('กรณีเลือกเปลี่ยนยากลุ่มใหม่ กรุณาระบุชื่อยาและขนาดยา');
          return;
        }
      }

      const now = nowBkkIso();
      const updated: DeEscalateRecord = {
        ...draft,
        status: submitMode,
        filled_by: submitMode === 'filled' ? currentUser.user_id : draft.filled_by,
        filled_at: submitMode === 'filled' ? (draft.filled_at || now) : draft.filled_at,
        updated_by: currentUser.user_id,
        updated_at: now,
      };

      onRequestMutation({
        title: submitMode === 'filled' ? 'ยืนยันส่งใบ De-escalate' : 'ยืนยันบันทึกร่างใบ De-escalate',
        actionDescription: `บันทึกใบ De-escalate ${draft.deesc_id} (อ้างอิง DUE ${draft.due_id} — ${parent?.drug || ''})`,
        targetSheet: `DeEscalate (${draft.deesc_id})`,
        affectedCount: 1,
        detailLines: [
          `ผู้กรอกจริง: ${currentUser.name}`,
          `สถานะใหม่: ${submitMode === 'filled' ? 'กรอกแล้ว (filled)' : 'ร่าง (draft)'}`,
        ],
        execute: async () => {
          await updateSheetRow('DeEscalate', draft.deesc_id, serializeDeEscalate(updated));
          setSelectedId(null);
          setDraft(null);
        },
      });
    };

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
            กลับรายการใบ De-escalate
          </button>
          <span className="mono badge badge-info">{draft.deesc_id}</span>
        </div>

        <div className="section-block">
          <div className="section-head">
            <div>
              <h2>แบบรายงานผลการใช้ยาปฏิชีวนะอย่างสมเหตุผล หลังรายงานผลเพาะเชื้อแล้ว (De-escalate form ส่งห้องยา IPD)</h2>
              <p style={{ fontSize: '0.84rem', color: 'var(--text-secondary)', marginTop: 3 }}>
                แพทย์กรอกข้อมูลในส่วนนี้ หลังจาก Empiric ด้วยยาควบคุม (Ertapenem และ Sulbactam ใช้เป็น Specific therapy เท่านั้น)
              </p>
            </div>
          </div>

          <div className="section-body">
            {/* Reference Info from parent DUE */}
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
              <div className="col-3">
                <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>ยาเดิมที่ผู้ป่วยใช้อยู่</div>
                <div style={{ fontWeight: 700, color: 'var(--brand-primary)' }}>{parent?.drug || '-'}</div>
              </div>
              <div className="col-3">
                <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>ผู้ป่วย / HN</div>
                <div style={{ fontWeight: 600 }}>{patient?.full_name || '-'}</div>
                <div className="mono" style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                  HN {parent?.hn || '-'}
                </div>
              </div>
              <div className="col-3">
                <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>แพทย์เจ้าของใบ / วันเริ่มยา</div>
                <div>{doctor?.name || parent?.doctor_id || '-'}</div>
                <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                  เริ่มยา: {formatThaiDate(parent?.start_date || parent?.order_date || '')}
                </div>
              </div>
              <div className="col-3">
                <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>กำหนดกรอก (วันที่ 6)</div>
                <div style={{ fontWeight: 700 }}>{formatThaiDate(draft.due_date)}</div>
              </div>
            </div>

            {/* Culture results reference */}
            <div style={{ marginBottom: 18 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontWeight: 600, fontSize: '0.9rem', marginBottom: 6 }}>
                <FlaskConical size={16} color="#0f4c5c" />
                ผลเพาะเชื้อที่บันทึกในระบบ ({cultures.length} สิ่งส่งตรวจ)
              </div>
              {cultures.length === 0 ? (
                <p style={{ fontSize: '0.86rem', color: 'var(--text-muted)' }}>
                  ยังไม่มีผลเพาะเชื้อที่เภสัชกรบันทึกในระบบ
                </p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {cultures.map((c) => (
                    <div
                      key={c.culture_id}
                      style={{
                        padding: '10px 12px',
                        borderRadius: 'var(--radius-sm)',
                        background: 'var(--info-bg)',
                        border: '1px solid var(--info-border)',
                        fontSize: '0.86rem',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 5,
                      }}
                    >
                      <div>
                        <strong>{c.specimen_type}:</strong>{' '}
                        {c.organisms.length > 0 ? c.organisms.join(', ') : 'รอผล / ไม่ระบุ'}{' '}
                        {c.susceptibility_note && <span>— {c.susceptibility_note}</span>}
                      </div>
                      {c.susceptible_drugs.length > 0 && (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center' }}>
                          <strong style={{ color: 'var(--success-text)', fontSize: '0.8rem' }}>ไว (S):</strong>
                          {c.susceptible_drugs.map((dr) => (
                            <span key={dr} className="badge badge-success">{dr}</span>
                          ))}
                        </div>
                      )}
                      {c.resistant_drugs.length > 0 && (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center' }}>
                          <strong style={{ color: 'var(--danger-text)', fontSize: '0.8rem' }}>ดื้อ (R):</strong>
                          {c.resistant_drugs.map((dr) => (
                            <span key={dr} className="badge badge-danger">{dr}</span>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {error && (
              <div className="alert alert-danger" role="alert">
                <AlertCircle size={18} />
                <span>{error}</span>
              </div>
            )}

            {/* 3 Main Options matching photo-1.jpg */}
            <div className="choice-list" style={{ gap: 12 }}>
              {/* (1) De-escalate ยาได้ */}
              <div className={`choice-row ${draft.action_type === 'de_escalate' ? 'selected' : ''}`} style={{ flexDirection: 'column' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', width: '100%' }}>
                  <input
                    id="deesc-opt-1"
                    type="radio"
                    name="deesc_action"
                    disabled={!canEdit}
                    checked={draft.action_type === 'de_escalate'}
                    onChange={() => handleActionChange('de_escalate')}
                  />
                  <strong>(1) De-escalate ยาได้</strong>
                </label>
                {draft.action_type === 'de_escalate' && (
                  <div className="form-grid" style={{ width: '100%', marginTop: 10, paddingLeft: 24 }}>
                    <div className="field col-6">
                      <label htmlFor="deesc-drug">
                        ยาที่ใช้คือ <span className="req-star">*</span>
                      </label>
                      <input
                        id="deesc-drug"
                        className="input"
                        disabled={!canEdit}
                        placeholder="ระบุชื่อยาที่ปรับลดระดับ"
                        value={draft.deesc_drug}
                        onChange={(e) => setDraft({ ...draft, deesc_drug: e.target.value })}
                      />
                    </div>
                    <div className="field col-6">
                      <label htmlFor="deesc-dose">
                        ขนาดยา <span className="req-star">*</span>
                      </label>
                      <input
                        id="deesc-dose"
                        className="input"
                        disabled={!canEdit}
                        placeholder="เช่น 2 g IV q24h"
                        value={draft.deesc_dose}
                        onChange={(e) => setDraft({ ...draft, deesc_dose: e.target.value })}
                      />
                    </div>
                  </div>
                )}
              </div>

              {/* (2) ยืนยันการใช้ยาปฏิชีวนะเดิม — SINGLE CHOICE RADIO ONLY */}
              <div className={`choice-row ${draft.action_type === 'confirm_same' ? 'selected' : ''}`} style={{ flexDirection: 'column' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', width: '100%' }}>
                  <input
                    id="deesc-opt-2"
                    type="radio"
                    name="deesc_action"
                    disabled={!canEdit}
                    checked={draft.action_type === 'confirm_same'}
                    onChange={() => handleActionChange('confirm_same')}
                  />
                  <strong>(2) ยืนยันการใช้ยาปฏิชีวนะเดิม เนื่องจากเหตุผล (เลือกได้เพียง 1 ข้อ)</strong>
                </label>
                {draft.action_type === 'confirm_same' && (
                  <div className="choice-list" style={{ width: '100%', marginTop: 10, paddingLeft: 24 }}>
                    {DEESCALATE_CONFIRM_REASONS.map((reason) => (
                      <label
                        key={reason.value}
                        className={`choice-row ${draft.confirm_reason === reason.value ? 'selected' : ''}`}
                        style={{ background: 'var(--bg-surface)' }}
                      >
                        <input
                          type="radio"
                          name="deesc_confirm_reason"
                          disabled={!canEdit}
                          checked={draft.confirm_reason === reason.value}
                          onChange={() =>
                            setDraft({
                              ...draft,
                              confirm_reason: reason.value as DeEscalateConfirmReason,
                              confirm_reason_other:
                                reason.value === 'other' ? draft.confirm_reason_other : '',
                            })
                          }
                        />
                        <span>{reason.label}</span>
                      </label>
                    ))}
                    {draft.confirm_reason === 'other' && (
                      <div className="field" style={{ marginTop: 4 }}>
                        <label htmlFor="deesc-reason-other">
                          ระบุเหตุผลอื่น <span className="req-star">*</span>
                        </label>
                        <input
                          id="deesc-reason-other"
                          className="input"
                          disabled={!canEdit}
                          placeholder="กรอกเหตุผลเพิ่มเติม"
                          value={draft.confirm_reason_other}
                          onChange={(e) =>
                            setDraft({ ...draft, confirm_reason_other: e.target.value })
                          }
                        />
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* (3) เปลี่ยนยาปฏิชีวนะกลุ่มใหม่ตามความไวของผลเพาะเชื้อ */}
              <div className={`choice-row ${draft.action_type === 'switch_drug' ? 'selected' : ''}`} style={{ flexDirection: 'column' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', width: '100%' }}>
                  <input
                    id="deesc-opt-3"
                    type="radio"
                    name="deesc_action"
                    disabled={!canEdit}
                    checked={draft.action_type === 'switch_drug'}
                    onChange={() => handleActionChange('switch_drug')}
                  />
                  <strong>(3) เปลี่ยนยาปฏิชีวนะกลุ่มใหม่ ตามความไวของผลเพาะเชื้อ</strong>
                </label>
                {draft.action_type === 'switch_drug' && (
                  <div className="form-grid" style={{ width: '100%', marginTop: 10, paddingLeft: 24 }}>
                    <div className="field col-6">
                      <label htmlFor="deesc-new-drug">
                        เปลี่ยนยาปฏิชีวนะกลุ่มใหม่คือ <span className="req-star">*</span>
                      </label>
                      <input
                        id="deesc-new-drug"
                        className="input"
                        disabled={!canEdit}
                        placeholder="ระบุชื่อยากลุ่มใหม่"
                        value={draft.new_drug}
                        onChange={(e) => setDraft({ ...draft, new_drug: e.target.value })}
                      />
                    </div>
                    <div className="field col-6">
                      <label htmlFor="deesc-new-dose">
                        ขนาดยา <span className="req-star">*</span>
                      </label>
                      <input
                        id="deesc-new-dose"
                        className="input"
                        disabled={!canEdit}
                        placeholder="ระบุขนาดยาและความถี่"
                        value={draft.new_dose}
                        onChange={(e) => setDraft({ ...draft, new_dose: e.target.value })}
                      />
                    </div>
                  </div>
                )}
              </div>
            </div>

            {canEdit && (
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 18 }}>
                <button type="button" className="btn" onClick={() => handleSave('draft')}>
                  <Save size={16} />
                  บันทึกร่าง
                </button>
                <button
                  id="btn-submit-deescalate"
                  type="button"
                  className="btn btn-primary"
                  onClick={() => handleSave('filled')}
                >
                  <Send size={16} />
                  ส่งใบ De-escalate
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
            id="filter-deesc-status"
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
        <div style={{ fontSize: '0.84rem', color: 'var(--text-muted)' }}>
          ใบ De-escalate สร้างอัตโนมัติเมื่อส่งใบ DUE แบบ Empirical (กำหนดวันที่ 6 นับจากวันเริ่มยา)
        </div>
      </div>

      <div className="surface">
        <div className="surface-header">
          <strong>รายการใบ De-escalate ({visibleItems.length} รายการ)</strong>
        </div>
        {visibleItems.length === 0 ? (
          <div className="empty-state">
            <strong>ไม่มีรายการใบ De-escalate ในสถานะนี้</strong>
            <p>เมื่อมีการส่งใบ DUE ที่เป็น Empirical therapy (6 ยาที่รองรับ) ระบบจะสร้างใบ De-escalate ให้อัตโนมัติ</p>
          </div>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>รหัส De-escalate</th>
                  <th>อ้างอิง DUE / ยา</th>
                  <th>ผู้ป่วย (HN)</th>
                  <th>แพทย์เจ้าของใบ</th>
                  <th>กำหนดส่ง (วันที่ 6)</th>
                  <th>ผลการตัดสินใจ</th>
                  <th>สถานะ</th>
                </tr>
              </thead>
              <tbody>
                {visibleItems.map((de) => {
                  const parent = dueMap.get(de.due_id);
                  const pt = parent ? patientMap.get(parent.hn) : undefined;
                  const doc = parent ? userMap.get(parent.doctor_id) : undefined;
                  const overdue = isOverdue(de.due_date, de.status);
                  const late = isFilledLate(de.due_date, de.filled_at, de.status);

                  const actionSummary =
                    de.action_type === 'de_escalate'
                      ? `De-escalate → ${de.deesc_drug}`
                      : de.action_type === 'confirm_same'
                      ? 'ยืนยันใช้ยาเดิม'
                      : de.action_type === 'switch_drug'
                      ? `เปลี่ยนยา → ${de.new_drug}`
                      : '-';

                  return (
                    <tr key={de.deesc_id} className="clickable" onClick={() => openRecord(de)}>
                      <td className="mono" style={{ fontWeight: 600, color: 'var(--brand-primary)' }}>
                        {de.deesc_id}
                      </td>
                      <td>
                        <div style={{ fontWeight: 600 }}>{parent?.drug || '-'}</div>
                        <div className="mono" style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                          {de.due_id}
                        </div>
                      </td>
                      <td>
                        <div>{pt?.full_name || '-'}</div>
                        <div className="mono" style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                          HN {parent?.hn || '-'}
                        </div>
                      </td>
                      <td>{doc?.name || parent?.doctor_id || '-'}</td>
                      <td>{formatThaiDate(de.due_date)}</td>
                      <td>{actionSummary}</td>
                      <td>
                        {de.status === 'filled' ? (
                          <div style={{ display: 'flex', gap: 4 }}>
                            <span className="badge badge-success">กรอกแล้ว</span>
                            {late && <span className="badge badge-warning">กรอกช้า</span>}
                          </div>
                        ) : de.status === 'not_needed' ? (
                          <span className="badge badge-neutral">ไม่ต้องทำ</span>
                        ) : overdue ? (
                          <span className="badge badge-danger">
                            <Clock size={12} /> เกินกำหนด
                          </span>
                        ) : (
                          <span className="badge badge-warning">
                            {de.status === 'draft' ? 'ร่าง' : 'รอกรอก'}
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
