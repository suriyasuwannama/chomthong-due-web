import { AlertTriangle, CheckCircle2, Edit3, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { DRUG_LIST } from '../types/due';
import type {
  DatabaseSnapshot,
  DoseRuleRecord,
  PendingMutation,
  UserRecord,
} from '../types/due';
import { serializeDoseRule, updateSheetRow } from '../services/sheetsDb';
import { formatThaiDate, todayBkk } from '../utils/clinical';

interface DoseRulesViewProps {
  db: DatabaseSnapshot;
  currentUser: UserRecord;
  onRequestMutation: (mutation: PendingMutation) => void;
}

export function DoseRulesView({
  db,
  currentUser,
  onRequestMutation,
}: DoseRulesViewProps) {
  const [drugFilter, setDrugFilter] = useState('ALL');
  const [onlyReview, setOnlyReview] = useState(true);
  const [editing, setEditing] = useState<DoseRuleRecord | null>(null);

  const reviewCount = useMemo(
    () => db.doseRules.filter((r) => r.needs_review).length,
    [db.doseRules]
  );

  const visibleRules = useMemo(() => {
    return db.doseRules.filter((r) => {
      if (drugFilter !== 'ALL' && r.drug !== drugFilter) return false;
      if (onlyReview && !r.needs_review) return false;
      return true;
    });
  }, [db.doseRules, drugFilter, onlyReview]);

  const handleSaveRule = (markVerified: boolean) => {
    if (!editing || !editing._rowIndex) return;
    const updated: DoseRuleRecord = {
      ...editing,
      needs_review: markVerified ? false : editing.needs_review,
      verified_by: markVerified ? currentUser.user_id : editing.verified_by,
      verified_date: markVerified ? todayBkk() : editing.verified_date,
    };

    onRequestMutation({
      title: markVerified ? 'ยืนยันตรวจสอบและบันทึกตารางขนาดยา' : 'ยืนยันแก้ไขตารางขนาดยา',
      actionDescription: `อัปเดตกฎขนาดยา ${updated.rule_id} (${updated.drug} — ${updated.population} / ${updated.dose_category})`,
      targetSheet: `DoseRules (แถวที่ ${editing._rowIndex})`,
      affectedCount: 1,
      detailLines: [
        `ช่วงขนาดยา: ${updated.min_daily}–${updated.max_daily} ${updated.unit} (เพดาน ${updated.daily_cap_mg} mg/day)`,
        ...(markVerified ? [`บันทึกผู้ตรวจสอบ: ${currentUser.name} (${todayBkk()})`] : []),
      ],
      execute: async () => {
        await updateSheetRow('DoseRules', editing._rowIndex!, serializeDoseRule(updated));
        setEditing(null);
      },
    });
  };

  return (
    <div>
      {reviewCount > 0 && (
        <div className="alert alert-warning">
          <AlertTriangle size={18} style={{ flexShrink: 0, marginTop: 2 }} />
          <div>
            มีกฎขนาดยา <strong>{reviewCount} รายการ</strong> ที่ติดธงต้องตรวจสอบตามแบบฟอร์มเดิม
            (เช่น Meropenem เด็ก severe, หน่วยของ Sulperazone/Colistin/Tazocin, ช่วง CrCl ที่ซ้อน/แหว่ง)
            เภสัชกรสามารถกดแก้ไขและยืนยันทีละรายการเพื่อบันทึกผู้ตรวจสอบลงแท็บ{' '}
            <span className="mono">DoseRules</span> ได้ทันที
          </div>
        </div>
      )}

      <div className="toolbar">
        <div className="toolbar-group">
          <select
            id="filter-rules-drug"
            className="select"
            style={{ width: 'auto' }}
            value={drugFilter}
            onChange={(e) => setDrugFilter(e.target.value)}
          >
            <option value="ALL">ยาทุกตัว (8 รายการ)</option>
            {DRUG_LIST.map((d) => (
              <option key={d.name} value={d.name}>
                {d.shortLabel}
              </option>
            ))}
          </select>

          <label className={`choice-pill ${onlyReview ? 'selected' : ''}`}>
            <input
              type="checkbox"
              checked={onlyReview}
              onChange={(e) => setOnlyReview(e.target.checked)}
            />
            <span>แสดงเฉพาะรายการต้องตรวจสอบ ({reviewCount})</span>
          </label>
        </div>
        <span style={{ fontSize: '0.84rem', color: 'var(--text-muted)' }}>
          แสดง {visibleRules.length} จากทั้งหมด {db.doseRules.length} กฎ
        </span>
      </div>

      <div className="surface">
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>รหัส</th>
                <th>ยา / กลุ่ม</th>
                <th>CrCl / ฟอกไต</th>
                <th>หมวดหมู่</th>
                <th>เกณฑ์ต่อวัน</th>
                <th>แผนยาที่แนะนำ</th>
                <th>สถานะตรวจสอบ</th>
                <th style={{ width: 80 }}>แก้ไข</th>
              </tr>
            </thead>
            <tbody>
              {visibleRules.map((r) => (
                <tr key={r.rule_id}>
                  <td className="mono">{r.rule_id}</td>
                  <td>
                    <div style={{ fontWeight: 600 }}>{r.drug}</div>
                    <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                      {r.population === 'adult' ? 'ผู้ใหญ่' : 'เด็ก (<18 ปี)'}
                    </div>
                  </td>
                  <td>
                    {r.dialysis !== 'none'
                      ? r.dialysis
                      : `${r.crcl_min} – ${r.crcl_max >= 999 ? '∞' : r.crcl_max} ml/min`}
                  </td>
                  <td className="mono">{r.dose_category}</td>
                  <td>
                    <div>
                      <strong>
                        {r.min_daily}–{r.max_daily}
                      </strong>{' '}
                      {r.unit}
                    </div>
                    {r.daily_cap_mg > 0 && (
                      <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>
                        เพดาน {r.daily_cap_mg.toLocaleString()} mg/day
                      </div>
                    )}
                  </td>
                  <td style={{ maxWidth: 260 }}>
                    <div>{r.recommended_regimen}</div>
                    {r.notes && (
                      <div style={{ fontSize: '0.78rem', color: r.needs_review ? 'var(--warning-text)' : 'var(--text-muted)', marginTop: 2 }}>
                        {r.notes}
                      </div>
                    )}
                  </td>
                  <td>
                    {r.needs_review ? (
                      <span className="badge badge-warning">รอเภสัชตรวจ</span>
                    ) : r.verified_by ? (
                      <div>
                        <span className="badge badge-success">ยืนยันแล้ว</span>
                        <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: 2 }}>
                          {r.verified_by} ({formatThaiDate(r.verified_date)})
                        </div>
                      </div>
                    ) : (
                      <span className="badge badge-neutral">ร่างมาตรฐาน</span>
                    )}
                  </td>
                  <td>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setEditing({ ...r })}
                    >
                      <Edit3 size={14} /> แก้ไข
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {editing && (
        <div className="modal-backdrop" onClick={() => setEditing(null)}>
          <div
            className="modal-card wide"
            role="dialog"
            aria-modal="true"
            aria-labelledby="edit-rule-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <h3 id="edit-rule-title">
                ตรวจสอบ / แก้ไขตารางขนาดยา: {editing.rule_id} ({editing.drug})
              </h3>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setEditing(null)}
              >
                <X size={18} />
              </button>
            </div>
            <div className="modal-body">
              <div className="form-grid">
                <div className="field col-4">
                  <label>CrCl ต่ำสุด</label>
                  <input
                    className="input"
                    type="number"
                    step="0.01"
                    value={editing.crcl_min}
                    onChange={(e) => setEditing({ ...editing, crcl_min: Number(e.target.value) })}
                  />
                </div>
                <div className="field col-4">
                  <label>CrCl สูงสุด</label>
                  <input
                    className="input"
                    type="number"
                    step="0.01"
                    value={editing.crcl_max}
                    onChange={(e) => setEditing({ ...editing, crcl_max: Number(e.target.value) })}
                  />
                </div>
                <div className="field col-4">
                  <label>หน่วยเกณฑ์</label>
                  <select
                    className="select"
                    value={editing.unit}
                    onChange={(e) =>
                      setEditing({ ...editing, unit: e.target.value as 'mg/day' | 'mg/kg/day' })
                    }
                  >
                    <option value="mg/day">mg/day</option>
                    <option value="mg/kg/day">mg/kg/day</option>
                  </select>
                </div>

                <div className="field col-4">
                  <label>Min daily ({editing.unit})</label>
                  <input
                    className="input"
                    type="number"
                    step="any"
                    value={editing.min_daily}
                    onChange={(e) => setEditing({ ...editing, min_daily: Number(e.target.value) })}
                  />
                </div>
                <div className="field col-4">
                  <label>Max daily ({editing.unit})</label>
                  <input
                    className="input"
                    type="number"
                    step="any"
                    value={editing.max_daily}
                    onChange={(e) => setEditing({ ...editing, max_daily: Number(e.target.value) })}
                  />
                </div>
                <div className="field col-4">
                  <label>เพดานสูงสุดต่อวัน (mg/day)</label>
                  <input
                    className="input"
                    type="number"
                    step="any"
                    value={editing.daily_cap_mg}
                    onChange={(e) =>
                      setEditing({ ...editing, daily_cap_mg: Number(e.target.value) })
                    }
                  />
                </div>

                <div className="field col-12">
                  <label>แผนการใช้ยาที่แนะนำ (Recommended Regimen)</label>
                  <input
                    className="input"
                    value={editing.recommended_regimen}
                    onChange={(e) =>
                      setEditing({ ...editing, recommended_regimen: e.target.value })
                    }
                  />
                </div>

                <div className="field col-12">
                  <label>หมายเหตุ / เอกสารอ้างอิง</label>
                  <textarea
                    className="textarea"
                    value={editing.notes}
                    onChange={(e) => setEditing({ ...editing, notes: e.target.value })}
                  />
                </div>
              </div>
            </div>
            <div className="modal-footer">
              <button type="button" className="btn" onClick={() => setEditing(null)}>
                ยกเลิก
              </button>
              <button type="button" className="btn" onClick={() => handleSaveRule(false)}>
                บันทึกการแก้ไข
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => handleSaveRule(true)}
              >
                <CheckCircle2 size={16} />
                บันทึกและยืนยันตรวจสอบแล้ว
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
