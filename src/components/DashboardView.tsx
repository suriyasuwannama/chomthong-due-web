import { useMemo, useState } from 'react';
import { DRUG_LIST } from '../types/due';
import type { DatabaseSnapshot, UserRecord } from '../types/due';
import { addDays, isFilledLate, isOverdue, todayBkk } from '../utils/clinical';

type PeriodFilter = 'week' | 'month' | 'year' | 'all';

interface DashboardViewProps {
  db: DatabaseSnapshot;
  currentUser: UserRecord;
}

export function DashboardView({ db, currentUser }: DashboardViewProps) {
  const [period, setPeriod] = useState<PeriodFilter>('month');
  const today = todayBkk();

  const startDateCutoff = useMemo(() => {
    if (period === 'week') return addDays(today, -7);
    if (period === 'month') return `${today.slice(0, 7)}-01`;
    if (period === 'year') return `${today.slice(0, 4)}-01-01`;
    return '';
  }, [period, today]);

  const userMap = useMemo(() => new Map(db.users.map((u) => [u.user_id, u])), [db.users]);

  const scopedDues = useMemo(() => {
    return db.dues.filter((d) => {
      if (d.fill_status === 'deleted') return false;
      if (
        (currentUser.role === 'doctor' || currentUser.role === 'approver') &&
        d.doctor_id !== currentUser.user_id
      ) {
        return false;
      }
      if (startDateCutoff && d.order_date < startDateCutoff) return false;
      return true;
    });
  }, [db.dues, currentUser, startDateCutoff]);

  const metrics = useMemo(() => {
    const total = scopedDues.length;
    const filled = scopedDues.filter((d) => d.fill_status === 'filled');
    const filledLate = filled.filter((d) => isFilledLate(d.due_date, d.filled_at, d.fill_status));
    const filledOnTime = filled.length - filledLate.length;
    const overdue = scopedDues.filter((d) => isOverdue(d.due_date, d.fill_status, today));
    const pending = scopedDues.filter(
      (d) => d.fill_status === 'pending' || d.fill_status === 'draft'
    );

    const evaluated = scopedDues.filter((d) => d.eval_status === 'evaluated');
    const indOk = evaluated.filter((d) => d.eval_indication === 'เหมาะสม').length;
    const doseOk = evaluated.filter((d) => d.eval_dose === 'เหมาะสม').length;
    const durOk = evaluated.filter((d) => d.eval_duration === 'เหมาะสม').length;

    const scopedDueIds = new Set(scopedDues.map((d) => d.due_id));
    const deEscs = db.deEscalates.filter(
      (de) => scopedDueIds.has(de.due_id) && de.status === 'filled'
    );
    const deEscDone = deEscs.filter((de) => de.action_type === 'de_escalate').length;

    const byDrug = DRUG_LIST.map((dr) => ({
      drug: dr.shortLabel,
      count: scopedDues.filter((d) => d.drug === dr.name).length,
    }));
    const maxDrugCount = Math.max(1, ...byDrug.map((x) => x.count));

    // Pending count per doctor
    const pendingByDoctorMap = new Map<string, { name: string; due: number; deesc: number; cont: number }>();
    const bump = (docId: string, key: 'due' | 'deesc' | 'cont') => {
      const cur = pendingByDoctorMap.get(docId) || {
        name: userMap.get(docId)?.name || docId,
        due: 0,
        deesc: 0,
        cont: 0,
      };
      cur[key] += 1;
      pendingByDoctorMap.set(docId, cur);
    };

    for (const d of pending) bump(d.doctor_id, 'due');
    for (const de of db.deEscalates) {
      if ((de.status === 'pending' || de.status === 'draft') && scopedDueIds.has(de.due_id)) {
        const p = scopedDues.find((x) => x.due_id === de.due_id);
        if (p) bump(p.doctor_id, 'deesc');
      }
    }
    for (const ct of db.continuations) {
      if ((ct.status === 'pending' || ct.status === 'draft') && scopedDueIds.has(ct.due_id)) {
        const p = scopedDues.find((x) => x.due_id === ct.due_id);
        if (p) bump(p.doctor_id, 'cont');
      }
    }

    const pct = (num: number, den: number) => (den > 0 ? Math.round((num / den) * 100) : 0);

    return {
      total,
      filledCount: filled.length,
      filledOnTime,
      filledLateCount: filledLate.length,
      onTimePct: pct(filledOnTime, filled.length),
      overdueCount: overdue.length,
      pendingCount: pending.length,
      evaluatedCount: evaluated.length,
      indOkPct: pct(indOk, evaluated.length),
      doseOkPct: pct(doseOk, evaluated.length),
      durOkPct: pct(durOk, evaluated.length),
      deEscFilledCount: deEscs.length,
      deEscRatePct: pct(deEscDone, deEscs.length),
      byDrug,
      maxDrugCount,
      pendingByDoctor: Array.from(pendingByDoctorMap.values()).sort(
        (a, b) => b.due + b.deesc + b.cont - (a.due + a.deesc + a.cont)
      ),
    };
  }, [scopedDues, db.deEscalates, db.continuations, today, userMap]);

  return (
    <div>
      <div className="toolbar">
        <div>
          <h2 style={{ fontSize: '1.05rem' }}>สรุปตัวชี้วัดการใช้ยาต้านจุลชีพควบคุม (DUE Dashboard)</h2>
          <p style={{ fontSize: '0.84rem', color: 'var(--text-muted)' }}>
            คำนวณข้อมูลสดจาก Google Sheets (
            {currentUser.role === 'doctor' || currentUser.role === 'approver'
              ? 'เฉพาะใบของท่าน'
              : 'ภาพรวมทั้งโรงพยาบาล'}
            )
          </p>
        </div>
        <div className="toolbar-group">
          {([
            ['week', '7 วันล่าสุด'],
            ['month', 'เดือนนี้'],
            ['year', 'ปีนี้'],
            ['all', 'ทั้งหมด'],
          ] as Array<[PeriodFilter, string]>).map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={`btn btn-sm ${period === key ? 'btn-primary' : ''}`}
              onClick={() => setPeriod(key)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* KPI Row */}
      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-label">จำนวนใบ DUE ทั้งหมด</div>
          <div className="kpi-value">{metrics.total}</div>
          <div className="kpi-sub">
            กรอกแล้ว {metrics.filledCount} • ค้างกรอก {metrics.pendingCount}
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">เกินกำหนดส่ง (Overdue)</div>
          <div className="kpi-value" style={{ color: metrics.overdueCount > 0 ? 'var(--danger-text)' : 'var(--success-text)' }}>
            {metrics.overdueCount}
          </div>
          <div className="kpi-sub">กรอกช้าสะสม {metrics.filledLateCount} ใบ</div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">อัตราการกรอกตรงเวลา</div>
          <div className="kpi-value">{metrics.onTimePct}%</div>
          <div className="kpi-sub">
            ตรงเวลา {metrics.filledOnTime} / {metrics.filledCount} ใบที่ส่งแล้ว
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">อัตราการ De-escalate</div>
          <div className="kpi-value">{metrics.deEscRatePct}%</div>
          <div className="kpi-sub">จากใบ De-escalate ที่กรอกแล้ว {metrics.deEscFilledCount} ใบ</div>
        </div>
      </div>

      <div className="form-grid">
        {/* Drug Distribution */}
        <div className="section-block col-6" style={{ marginBottom: 0 }}>
          <div className="section-head">
            <h3>จำนวนใบ DUE แยกตามรายการยา (8 รายการ)</h3>
          </div>
          <div className="section-body">
            <div className="bar-list">
              {metrics.byDrug.map((item) => (
                <div key={item.drug} className="bar-row">
                  <span style={{ fontWeight: 500 }}>{item.drug}</span>
                  <div className="bar-track">
                    <div
                      className="bar-fill"
                      style={{ width: `${(item.count / metrics.maxDrugCount) * 100}%` }}
                    />
                  </div>
                  <strong style={{ textAlign: 'right' }}>{item.count}</strong>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Appropriateness Breakdown */}
        <div className="section-block col-6" style={{ marginBottom: 0 }}>
          <div className="section-head">
            <h3>ความเหมาะสมการใช้ยา (ประเมินแล้ว {metrics.evaluatedCount} ใบ)</h3>
          </div>
          <div className="section-body">
            <div className="bar-list">
              {[
                { label: 'ด้านข้อบ่งใช้ (Indication)', pct: metrics.indOkPct },
                { label: 'ด้านขนาดยา (Dose)', pct: metrics.doseOkPct },
                { label: 'ด้านระยะเวลา (Duration)', pct: metrics.durOkPct },
              ].map((row) => (
                <div key={row.label} className="bar-row">
                  <span style={{ fontWeight: 500 }}>{row.label}</span>
                  <div className="bar-track">
                    <div
                      className="bar-fill"
                      style={{
                        width: `${row.pct}%`,
                        background: row.pct >= 80 ? 'var(--success-text)' : 'var(--warning-text)',
                      }}
                    />
                  </div>
                  <strong style={{ textAlign: 'right' }}>{row.pct}%</strong>
                </div>
              ))}
            </div>

            <div style={{ marginTop: 22, paddingTop: 14, borderTop: '1px solid var(--border-subtle)' }}>
              <h4 style={{ fontSize: '0.9rem', marginBottom: 10 }}>รายการค้างกรอกแยกตามแพทย์</h4>
              {metrics.pendingByDoctor.length === 0 ? (
                <p style={{ fontSize: '0.86rem', color: 'var(--text-muted)' }}>ไม่มีใบค้างกรอกในช่วงเวลานี้</p>
              ) : (
                <div className="table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>แพทย์</th>
                        <th>DUE</th>
                        <th>De-escalate</th>
                        <th>ขอใช้ยาต่อ</th>
                      </tr>
                    </thead>
                    <tbody>
                      {metrics.pendingByDoctor.map((row) => (
                        <tr key={row.name}>
                          <td>{row.name}</td>
                          <td>{row.due}</td>
                          <td>{row.deesc}</td>
                          <td>{row.cont}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
