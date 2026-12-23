import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  FlaskConical,
  Plus,
  Save,
  Send,
  Stethoscope,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  DIALYSIS_OPTIONS,
  DRUG_LIST,
  INFECTION_SITES,
  INDICATION_TYPE_LABELS,
  INTERVAL_OPTIONS,
  OUTCOME_OPTIONS,
  SPECIMEN_STATUS_OPTIONS,
  SPECIMEN_TYPES,
  WARD_LIST,
} from '../types/due';
import type {
  CultureRecord,
  DatabaseSnapshot,
  DeEscalateRecord,
  DialysisType,
  DoseUnit,
  DrugRoute,
  DueRecord,
  EvalResult,
  IndicationType,
  PendingMutation,
  UserRecord,
} from '../types/due';
import {
  appendSheetRows,
  batchUpdateRanges,
  serializeContinuation,
  serializeCulture,
  serializeDeEscalate,
  serializeDue,
  updateSheetRow,
} from '../services/sheetsDb';
import {
  addDays,
  computeDaysOfUse,
  defaultEvalDoseFromStatus,
  defaultEvalIndication,
  evaluateDoseAgainstRules,
  findSubFormsToCancelOnStop,
  formatThaiDate,
  generateNextId,
  isFilledLate,
  isOverdue,
  nowBkkIso,
  supportsDeEscalate,
  todayBkk,
} from '../utils/clinical';

interface DueDetailFormProps {
  due: DueRecord;
  db: DatabaseSnapshot;
  currentUser: UserRecord;
  onBack: () => void;
  onRequestMutation: (mutation: PendingMutation) => void;
}

export function DueDetailForm({
  due,
  db,
  currentUser,
  onBack,
  onRequestMutation,
}: DueDetailFormProps) {
  const [form, setForm] = useState<DueRecord>(due);
  const [validationError, setValidationError] = useState('');

  // Culture entry state (Pharmacist)
  const [specimenType, setSpecimenType] = useState<string>('Blood (H/C)');
  const [specimenOther, setSpecimenOther] = useState('');
  const [orgQuery, setOrgQuery] = useState('');
  const [selectedOrgs, setSelectedOrgs] = useState<string[]>([]);
  const [suscNote, setSuscNote] = useState('');

  const patient = useMemo(
    () => db.patients.find((p) => p.hn === due.hn),
    [db.patients, due.hn]
  );
  const doctor = useMemo(
    () => db.users.find((u) => u.user_id === due.doctor_id),
    [db.users, due.doctor_id]
  );
  const drugDef = useMemo(
    () => DRUG_LIST.find((d) => d.name === form.drug)!,
    [form.drug]
  );

  const dueCultures = useMemo(
    () => db.cultures.filter((c) => c.due_id === due.due_id),
    [db.cultures, due.due_id]
  );

  const availableSites = useMemo(
    () =>
      form.drug === 'Ertapenem'
        ? INFECTION_SITES.filter((s) => s !== 'CNS')
        : [...INFECTION_SITES],
    [form.drug]
  );

  const currentTypeOptions = useMemo(() => {
    if (!form.indication_type) return [];
    return db.indicationOptions
      .filter(
        (o) =>
          o.active &&
          o.drug === form.drug &&
          o.indication_type === form.indication_type
      )
      .sort((a, b) => a.sort_order - b.sort_order);
  }, [db.indicationOptions, form.drug, form.indication_type]);

  // Distinct dose categories available for this drug (for Pharmacist override)
  const availableDoseCategories = useMemo(() => {
    const age = Number(form.age_year);
    const pop: 'adult' | 'ped' = !Number.isNaN(age) && form.age_year !== '' && age < 18 ? 'ped' : 'adult';
    const cats = new Set(
      db.doseRules
        .filter((r) => r.drug === form.drug && r.population === pop)
        .map((r) => r.dose_category)
    );
    return Array.from(cats);
  }, [db.doseRules, form.drug, form.age_year]);

  // Live dose evaluation preview
  const doseEval = useMemo(
    () => evaluateDoseAgainstRules(form, db.doseRules, db.indicationOptions),
    [form, db.doseRules, db.indicationOptions]
  );

  const liveDaysOfUse = useMemo(
    () => computeDaysOfUse(form.start_date || form.order_date, form.stop_date),
    [form.start_date, form.order_date, form.stop_date]
  );

  const subFormsToCancel = useMemo(
    () =>
      findSubFormsToCancelOnStop(
        due.due_id,
        form.stop_date,
        db.deEscalates,
        db.continuations
      ),
    [due.due_id, form.stop_date, db.deEscalates, db.continuations]
  );

  const filteredOrganisms = useMemo(() => {
    const q = orgQuery.trim().toLowerCase();
    return db.organisms
      .filter((o) => o.active)
      .filter(
        (o) =>
          !q ||
          o.organism_name.toLowerCase().includes(q) ||
          o.classification.toLowerCase().includes(q)
      )
      .slice(0, 40);
  }, [db.organisms, orgQuery]);

  const canFillDoctorSection =
    currentUser.role === 'pharmacist' ||
    currentUser.role === 'nurse' ||
    (currentUser.role === 'doctor' && due.doctor_id === currentUser.user_id);

  const isPharmacist = currentUser.role === 'pharmacist';

  const toggleSite = (site: string) => {
    setForm((prev) => ({
      ...prev,
      infection_site: prev.infection_site.includes(site)
        ? prev.infection_site.filter((s) => s !== site)
        : [...prev.infection_site, site],
    }));
  };

  const toggleIndication = (optionId: string) => {
    setForm((prev) => ({
      ...prev,
      indications: prev.indications.includes(optionId)
        ? prev.indications.filter((id) => id !== optionId)
        : [...prev.indications, optionId],
    }));
  };

  const handleSaveClinical = (submitMode: 'draft' | 'filled') => {
    setValidationError('');

    if (submitMode === 'filled') {
      const missing: string[] = [];
      if (!form.age_year.trim()) missing.push('อายุ (ปี)');
      if (!form.weight_kg.trim()) missing.push('น้ำหนัก (kg)');
      if (!form.crcl_ml_min.trim()) missing.push('CrCl (ml/min)');
      if (!form.dialysis) missing.push('การฟอกไต');
      if (form.infection_site.length === 0) missing.push('ตำแหน่งติดเชื้อ');
      if (!form.indication_type) missing.push('ประเภทข้อบ่งใช้');
      if (form.indications.length === 0) missing.push('ข้อบ่งใช้ยาอย่างน้อย 1 ข้อ');
      if (!form.dose_value.trim()) missing.push('ขนาดยาต่อครั้ง');
      if (!form.interval) missing.push('ความถี่การให้ยา (interval)');

      if (missing.length > 0) {
        setValidationError(`กรุณากรอกข้อมูลบังคับให้ครบก่อนส่งใบ DUE: ${missing.join(', ')}`);
        return;
      }
    }

    const now = nowBkkIso();
    const evalIndDefault =
      form.eval_indication ||
      (submitMode === 'filled'
        ? defaultEvalIndication(form.indications, db.indicationOptions)
        : '');
    const evalDoseDefault =
      form.eval_dose ||
      (submitMode === 'filled' ? defaultEvalDoseFromStatus(doseEval.doseStatus) : '');

    const updatedDue: DueRecord = {
      ...form,
      daily_dose_mg: doseEval.dailyDoseMg !== null ? String(doseEval.dailyDoseMg) : '',
      dose_category: doseEval.doseCategory,
      dose_status: doseEval.doseStatus,
      days_of_use: liveDaysOfUse,
      eval_indication: evalIndDefault,
      eval_dose: evalDoseDefault,
      fill_status: submitMode,
      filled_by: submitMode === 'filled' ? currentUser.user_id : form.filled_by,
      filled_at: submitMode === 'filled' ? (form.filled_at || now) : form.filled_at,
      updated_by: currentUser.user_id,
      updated_at: now,
    };

    // Auto-create DeEscalate form when Empirical is submitted and drug supports it
    const existingDeEsc = db.deEscalates.find(
      (d) => d.due_id === due.due_id && d.status !== 'deleted'
    );
    const shouldCreateDeEsc =
      submitMode === 'filled' &&
      !form.stop_date &&
      supportsDeEscalate(form.drug, form.indication_type) &&
      !existingDeEsc;

    let newDeEsc: DeEscalateRecord | null = null;
    if (shouldCreateDeEsc) {
      const deescId = generateNextId(
        'DE',
        db.deEscalates.map((d) => d.deesc_id)
      );
      newDeEsc = {
        deesc_id: deescId,
        due_id: due.due_id,
        due_date: addDays(form.start_date || form.order_date, 6),
        action_type: '',
        deesc_drug: '',
        deesc_dose: '',
        confirm_reason: '',
        confirm_reason_other: '',
        new_drug: '',
        new_dose: '',
        status: 'pending',
        filled_by: '',
        filled_at: '',
        updated_by: currentUser.user_id,
        updated_at: now,
      };
    }

    onRequestMutation({
      title: submitMode === 'filled' ? 'ยืนยันส่งใบ DUE' : 'ยืนยันบันทึกร่างใบ DUE',
      actionDescription:
        submitMode === 'filled'
          ? `ส่งข้อมูลใบ DUE ${due.due_id} (${form.drug} — HN ${due.hn}) บันทึกผู้กรอกจริงคือ ${currentUser.name}`
          : `บันทึกร่างใบ DUE ${due.due_id} ลง Google Sheets`,
      targetSheet: newDeEsc ? `DUE (${due.due_id}), DeEscalate` : `DUE (${due.due_id})`,
      affectedCount: newDeEsc ? 2 : 1,
      detailLines: [
        ...(doseEval.dailyDoseMg !== null
          ? [`ขนาดยาต่อวัน: ${doseEval.dailyDoseMg.toLocaleString()} mg/day (${doseEval.doseStatus || 'รอตรวจสอบ'})`]
          : []),
        ...(newDeEsc
          ? [
              `สร้างใบ De-escalate (${newDeEsc.deesc_id}) อัตโนมัติเนื่องจากเป็น Empirical therapy (กำหนดวันที่ ${formatThaiDate(newDeEsc.due_date)})`,
            ]
          : []),
      ],
      execute: async () => {
        await updateSheetRow('DUE', due.due_id, serializeDue(updatedDue));
        if (newDeEsc) {
          await appendSheetRows('DeEscalate', [serializeDeEscalate(newDeEsc)]);
        }
      },
    });
  };

  const handleAddCulture = (e: React.FormEvent) => {
    e.preventDefault();
    if (!specimenType) return;
    const now = nowBkkIso();
    const cultureId = generateNextId(
      'CUL',
      db.cultures.map((c) => c.culture_id)
    );
    const newCulture: CultureRecord = {
      culture_id: cultureId,
      due_id: due.due_id,
      specimen_type: specimenType,
      specimen_other: specimenType === 'อื่นๆ' ? specimenOther.trim() : '',
      organisms: selectedOrgs,
      susceptibility_note: suscNote.trim(),
      entered_by: currentUser.user_id,
      entered_date: now.slice(0, 10),
    };

    onRequestMutation({
      title: 'ยืนยันเพิ่มผลเพาะเชื้อ',
      actionDescription: `บันทึกผลเพาะเชื้อ (${specimenType}) สำหรับใบ DUE ${due.due_id}`,
      targetSheet: 'Cultures',
      affectedCount: 1,
      detailLines: [
        `เชื้อที่พบ: ${selectedOrgs.length > 0 ? selectedOrgs.join(', ') : 'ยังไม่ระบุเชื้อ / รอผล'}`,
      ],
      execute: async () => {
        await appendSheetRows('Cultures', [serializeCulture(newCulture)]);
        setSelectedOrgs([]);
        setSuscNote('');
        setSpecimenOther('');
      },
    });
  };

  const handleSavePharmacistEval = () => {
    const now = nowBkkIso();
    const today = todayBkk();

    const evaluatedComplete = Boolean(
      form.eval_indication || form.eval_dose || form.eval_duration
    );

    const updatedDue: DueRecord = {
      ...form,
      daily_dose_mg: doseEval.dailyDoseMg !== null ? String(doseEval.dailyDoseMg) : form.daily_dose_mg,
      dose_category: doseEval.doseCategory,
      dose_status: doseEval.doseStatus,
      days_of_use: liveDaysOfUse,
      evaluator_id: evaluatedComplete ? currentUser.user_id : form.evaluator_id,
      eval_date: evaluatedComplete ? today : form.eval_date,
      eval_status: evaluatedComplete ? 'evaluated' : form.eval_status,
      updated_by: currentUser.user_id,
      updated_at: now,
    };

    const cascadeUpdates: Array<{
      tabName: 'DUE' | 'DeEscalate' | 'Continuation';
      keyValue: string;
      rowValues: string[];
    }> = [
      {
        tabName: 'DUE',
        keyValue: due.due_id,
        rowValues: serializeDue(updatedDue),
      },
    ];

    for (const de of subFormsToCancel.deEscalatesToCancel) {
      cascadeUpdates.push({
        tabName: 'DeEscalate',
        keyValue: de.deesc_id,
        rowValues: serializeDeEscalate({
          ...de,
          status: 'not_needed',
          updated_by: currentUser.user_id,
          updated_at: now,
        }),
      });
    }
    for (const ct of subFormsToCancel.continuationsToCancel) {
      cascadeUpdates.push({
        tabName: 'Continuation',
        keyValue: ct.cont_id,
        rowValues: serializeContinuation({
          ...ct,
          status: 'not_needed',
          updated_by: currentUser.user_id,
          updated_at: now,
        }),
      });
    }

    const cancelCount =
      subFormsToCancel.deEscalatesToCancel.length +
      subFormsToCancel.continuationsToCancel.length;

    onRequestMutation({
      title: 'ยืนยันบันทึกผลการประเมิน / วันหยุดยา (เภสัชกร)',
      actionDescription: `บันทึกผลการประเมินและติดตามการรักษาสำหรับใบ DUE ${due.due_id}`,
      targetSheet:
        cancelCount > 0 ? 'DUE, DeEscalate / Continuation' : `DUE (${due.due_id})`,
      affectedCount: cascadeUpdates.length,
      detailLines: [
        ...(form.stop_date
          ? [`วันหยุดยา: ${formatThaiDate(form.stop_date)} (ใช้ยา ${liveDaysOfUse || '-'} วัน)`]
          : []),
        ...(cancelCount > 0
          ? [`ปรับใบ De-escalate / ขอใช้ยาต่อที่ค้างอยู่ ${cancelCount} ใบ เป็น "ไม่ต้องทำ (not_needed)" อัตโนมัติ`]
          : []),
        `ประเมิน: ข้อบ่งใช้=${form.eval_indication || '-'} | ขนาดยา=${form.eval_dose || '-'} | ระยะเวลา=${form.eval_duration || '-'}`,
      ],
      execute: async () => {
        await batchUpdateRanges(cascadeUpdates);
      },
    });
  };

  const overdue = isOverdue(due.due_date, due.fill_status);
  const late = isFilledLate(due.due_date, due.filled_at, due.fill_status);

  return (
    <div>
      <div className="toolbar">
        <button id="btn-back-to-dues" type="button" className="btn" onClick={onBack}>
          <ArrowLeft size={16} />
          กลับหน้ารายการ DUE
        </button>

        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <span className="mono badge badge-info">{due.due_id}</span>
          {due.fill_status === 'filled' ? (
            <span className="badge badge-success">กรอกแล้ว</span>
          ) : overdue ? (
            <span className="badge badge-danger">เกินกำหนด</span>
          ) : (
            <span className="badge badge-warning">
              {due.fill_status === 'draft' ? 'บันทึกร่าง' : 'รอกรอก'}
            </span>
          )}
          {late && <span className="badge badge-warning">กรอกช้า</span>}
          {due.eval_status === 'evaluated' && (
            <span className="badge badge-success">เภสัชประเมินแล้ว</span>
          )}
        </div>
      </div>

      {/* Patient & Order Header */}
      <div className="section-block">
        <div className="section-head">
          <h2>ข้อมูลใบสั่งใช้ยา: {due.drug}</h2>
          <span style={{ fontSize: '0.84rem', color: 'var(--text-secondary)' }}>
            ครบกำหนดกรอกภายใน {formatThaiDate(due.due_date)}
          </span>
        </div>
        <div className="section-body">
          <div className="form-grid" style={{ fontSize: '0.9rem' }}>
            <div className="col-4">
              <div style={{ color: 'var(--text-muted)', fontSize: '0.8rem' }}>ผู้ป่วย</div>
              <div style={{ fontWeight: 700 }}>{patient?.full_name || '-'}</div>
              <div className="mono" style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                HN {due.hn} {patient?.sex ? `• ${patient.sex}` : ''}
              </div>
            </div>
            <div className="col-4">
              <div style={{ color: 'var(--text-muted)', fontSize: '0.8rem' }}>แพทย์เจ้าของใบ / VN-AN</div>
              <div style={{ fontWeight: 600 }}>{doctor?.name || due.doctor_id}</div>
              <div className="mono" style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                VN/AN: {due.vn_an || '-'}
              </div>
            </div>
            <div className="col-4">
              <div style={{ color: 'var(--text-muted)', fontSize: '0.8rem' }}>วันสั่งยา / วันเริ่มยา</div>
              <div>
                สั่งยา: <strong>{formatThaiDate(due.order_date)}</strong>
              </div>
              <div>
                เริ่มยา: <strong>{formatThaiDate(due.start_date || due.order_date)}</strong>
              </div>
            </div>
          </div>
          {drugDef?.doseNote && (
            <div className="alert alert-info" style={{ marginTop: 14, marginBottom: 0 }}>
              <AlertCircle size={17} style={{ flexShrink: 0, marginTop: 2 }} />
              <span>{drugDef.doseNote}</span>
            </div>
          )}
        </div>
      </div>

      {/* Section 1: Doctor / Nurse Clinical Form */}
      <div className="section-block">
        <div className="section-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Stethoscope size={18} color="#0f4c5c" />
            <h2>ส่วนที่ 1: ข้อมูลคลินิก ข้อบ่งใช้ และขนาดยา (แพทย์ / พยาบาลกรอกแทนได้)</h2>
          </div>
          {due.filled_by && (
            <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
              ผู้กรอกล่าสุด:{' '}
              {db.users.find((u) => u.user_id === due.filled_by)?.name || due.filled_by} (
              {due.filled_at})
            </span>
          )}
        </div>
        <div className="section-body">
          {validationError && (
            <div className="alert alert-danger" role="alert">
              <AlertCircle size={18} style={{ flexShrink: 0, marginTop: 2 }} />
              <span>{validationError}</span>
            </div>
          )}

          <div className="form-grid">
            <div className="field col-3">
              <label htmlFor="due-age">
                อายุ (ปี) <span className="req-star">*</span>
              </label>
              <input
                id="due-age"
                className="input"
                type="number"
                step="any"
                min="0"
                disabled={!canFillDoctorSection}
                value={form.age_year}
                onChange={(e) => setForm({ ...form, age_year: e.target.value })}
              />
              <span className="field-hint">
                {form.age_year !== '' && Number(form.age_year) < 18
                  ? 'เกณฑ์เด็ก (< 18 ปี)'
                  : 'เกณฑ์ผู้ใหญ่ (>= 18 ปี)'}
              </span>
            </div>

            <div className="field col-3">
              <label htmlFor="due-weight">
                น้ำหนัก (kg) <span className="req-star">*</span>
              </label>
              <input
                id="due-weight"
                className="input"
                type="number"
                step="0.1"
                min="0"
                disabled={!canFillDoctorSection}
                value={form.weight_kg}
                onChange={(e) => setForm({ ...form, weight_kg: e.target.value })}
              />
            </div>

            <div className="field col-3">
              <label htmlFor="due-height">ส่วนสูง (cm)</label>
              <input
                id="due-height"
                className="input"
                type="number"
                step="0.1"
                disabled={!canFillDoctorSection}
                value={form.height_cm}
                onChange={(e) => setForm({ ...form, height_cm: e.target.value })}
              />
            </div>

            <div className="field col-3">
              <label htmlFor="due-ward">หอผู้ป่วย / เตียง</label>
              <div style={{ display: 'flex', gap: 6 }}>
                <select
                  id="due-ward"
                  className="select"
                  disabled={!canFillDoctorSection}
                  value={form.ward}
                  onChange={(e) => setForm({ ...form, ward: e.target.value })}
                >
                  <option value="">-- เลือกหอผู้ป่วย --</option>
                  {WARD_LIST.map((w) => (
                    <option key={w} value={w}>
                      {w}
                    </option>
                  ))}
                  {form.ward && !WARD_LIST.includes(form.ward as (typeof WARD_LIST)[number]) && (
                    <option value={form.ward}>{form.ward}</option>
                  )}
                </select>
                <input
                  id="due-bed"
                  className="input"
                  style={{ width: 76, flexShrink: 0 }}
                  placeholder="เตียง"
                  disabled={!canFillDoctorSection}
                  value={form.bed}
                  onChange={(e) => setForm({ ...form, bed: e.target.value })}
                />
              </div>
            </div>

            <div className="field col-3">
              <label htmlFor="due-scr">SCr (mg/dL)</label>
              <input
                id="due-scr"
                className="input"
                type="number"
                step="0.01"
                disabled={!canFillDoctorSection}
                value={form.scr_mg_dl}
                onChange={(e) => setForm({ ...form, scr_mg_dl: e.target.value })}
              />
            </div>

            <div className="field col-3">
              <label htmlFor="due-crcl">
                CrCl (ml/min) <span className="req-star">*</span>
              </label>
              <input
                id="due-crcl"
                className="input"
                type="number"
                step="0.1"
                min="0"
                disabled={!canFillDoctorSection}
                value={form.crcl_ml_min}
                onChange={(e) => setForm({ ...form, crcl_ml_min: e.target.value })}
              />
              <span className="field-hint">กรอกค่า CrCl เองทั้งเด็กและผู้ใหญ่</span>
            </div>

            <div className="field col-3">
              <label htmlFor="due-dialysis">
                การฟอกไต <span className="req-star">*</span>
              </label>
              <select
                id="due-dialysis"
                className="select"
                disabled={!canFillDoctorSection}
                value={form.dialysis}
                onChange={(e) =>
                  setForm({ ...form, dialysis: e.target.value as DialysisType })
                }
              >
                {DIALYSIS_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="field col-3">
              <label htmlFor="due-specimen-status">การเก็บสิ่งส่งตรวจเพาะเชื้อ</label>
              <select
                id="due-specimen-status"
                className="select"
                disabled={!canFillDoctorSection}
                value={form.specimen_status}
                onChange={(e) => setForm({ ...form, specimen_status: e.target.value })}
              >
                <option value="">-- เลือก --</option>
                {SPECIMEN_STATUS_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="field col-6">
              <label htmlFor="due-allergy">ประวัติการแพ้ยา</label>
              <input
                id="due-allergy"
                className="input"
                placeholder="เช่น ปฏิเสธแพ้ยา หรือระบุชื่อยาและอาการ"
                disabled={!canFillDoctorSection}
                value={form.allergy}
                onChange={(e) => setForm({ ...form, allergy: e.target.value })}
              />
            </div>

            <div className="field col-6">
              <label htmlFor="due-comorb">โรคประจำตัว (Comorbidity)</label>
              <input
                id="due-comorb"
                className="input"
                placeholder="เช่น DM, HT, CKD, Cirrhosis"
                disabled={!canFillDoctorSection}
                value={form.comorbidity}
                onChange={(e) => setForm({ ...form, comorbidity: e.target.value })}
              />
            </div>

            <div className="field col-12">
              <label htmlFor="due-dx">การวินิจฉัยที่เลือกใช้ยานี้ (Diagnosis)</label>
              <input
                id="due-dx"
                className="input"
                placeholder="ระบุการวินิจฉัยโรค"
                disabled={!canFillDoctorSection}
                value={form.diagnosis}
                onChange={(e) => setForm({ ...form, diagnosis: e.target.value })}
              />
            </div>

            <div className="field col-12">
              <label>
                ตำแหน่งติดเชื้อ (เลือกได้หลายข้อ) <span className="req-star">*</span>
              </label>
              <div className="choice-grid">
                {availableSites.map((site) => {
                  const selected = form.infection_site.includes(site);
                  return (
                    <label
                      key={site}
                      className={`choice-pill ${selected ? 'selected' : ''}`}
                    >
                      <input
                        type="checkbox"
                        disabled={!canFillDoctorSection}
                        checked={selected}
                        onChange={() => toggleSite(site)}
                      />
                      <span>{site}</span>
                    </label>
                  );
                })}
              </div>
            </div>

            <div className="field col-12">
              <label>
                ประเภทข้อบ่งใช้ ({form.drug}) <span className="req-star">*</span>
              </label>
              <div className="choice-grid">
                {drugDef.allowedTypes.map((itype) => {
                  const selected = form.indication_type === itype;
                  return (
                    <label
                      key={itype}
                      className={`choice-pill ${selected ? 'selected' : ''}`}
                    >
                      <input
                        type="radio"
                        name="indication_type"
                        disabled={!canFillDoctorSection}
                        checked={selected}
                        onChange={() =>
                          setForm({
                            ...form,
                            indication_type: itype as IndicationType,
                            indications: [],
                          })
                        }
                      />
                      <span>{INDICATION_TYPE_LABELS[itype]}</span>
                    </label>
                  );
                })}
              </div>
            </div>

            {form.indication_type && (
              <div className="field col-12">
                <label>
                  ข้อบ่งใช้ตามแบบฟอร์ม {form.drug} ({INDICATION_TYPE_LABELS[form.indication_type]})
                  <span className="req-star">*</span>
                </label>
                <div className="choice-list">
                  {currentTypeOptions.map((opt) => {
                    const selected = form.indications.includes(opt.option_id);
                    return (
                      <label
                        key={opt.option_id}
                        className={`choice-row ${selected ? 'selected' : ''}`}
                      >
                        <input
                          type="checkbox"
                          disabled={!canFillDoctorSection}
                          checked={selected}
                          onChange={() => toggleIndication(opt.option_id)}
                        />
                        <span>{opt.text}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="field col-12">
              <label htmlFor="due-ind-other">รายละเอียดข้อบ่งใช้อื่นๆ (ถ้ามี)</label>
              <input
                id="due-ind-other"
                className="input"
                placeholder="ระบุเพิ่มเติมกรณีเลือก 'อื่นๆ' หรือมีหมายเหตุข้อบ่งใช้"
                disabled={!canFillDoctorSection}
                value={form.indication_other}
                onChange={(e) => setForm({ ...form, indication_other: e.target.value })}
              />
            </div>

            {/* Regimen / Dosing */}
            <div className="field col-3">
              <label htmlFor="due-dose-val">
                ขนาดยาต่อครั้ง <span className="req-star">*</span>
              </label>
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  id="due-dose-val"
                  className="input"
                  type="number"
                  step="any"
                  min="0"
                  disabled={!canFillDoctorSection}
                  value={form.dose_value}
                  onChange={(e) => setForm({ ...form, dose_value: e.target.value })}
                />
                <select
                  id="due-dose-unit"
                  className="select"
                  style={{ width: 80 }}
                  disabled={!canFillDoctorSection}
                  value={form.dose_unit}
                  onChange={(e) =>
                    setForm({ ...form, dose_unit: e.target.value as DoseUnit })
                  }
                >
                  <option value="mg">mg</option>
                  <option value="g">g</option>
                </select>
              </div>
            </div>

            <div className="field col-3">
              <label htmlFor="due-interval">
                ความถี่ (Interval) <span className="req-star">*</span>
              </label>
              <select
                id="due-interval"
                className="select"
                disabled={!canFillDoctorSection}
                value={form.interval}
                onChange={(e) => setForm({ ...form, interval: e.target.value })}
              >
                <option value="">-- เลือก --</option>
                {INTERVAL_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="field col-3">
              <label htmlFor="due-loading">Loading dose (ไม่นับในโดส/วัน)</label>
              <input
                id="due-loading"
                className="input"
                type="text"
                placeholder="เช่น 300 mg, 1 g"
                disabled={!canFillDoctorSection}
                value={form.loading_dose}
                onChange={(e) => setForm({ ...form, loading_dose: e.target.value })}
              />
            </div>

            <div className="field col-3">
              <label htmlFor="due-route">ช่องทางการให้ยา (Route)</label>
              <select
                id="due-route"
                className="select"
                disabled={!canFillDoctorSection}
                value={form.route}
                onChange={(e) =>
                  setForm({ ...form, route: e.target.value as DrugRoute })
                }
              >
                <option value="IV">IV (ฉีดเข้าหลอดเลือดดำ)</option>
                <option value="PO">PO (รับประทาน)</option>
                <option value="NB">NB (ยาพ่น Nebulization)</option>
              </select>
            </div>

            {/* Live Automatic Dose Calculation Banner */}
            <div className="col-12">
              <div className="dose-summary-box">
                <div>
                  <div style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>
                    ระบบคำนวณขนาดยาอัตโนมัติ (หมวดหมู่: <strong className="mono">{doseEval.doseCategory}</strong>)
                  </div>
                  <div style={{ fontSize: '1.05rem', fontWeight: 700, marginTop: 2 }}>
                    {doseEval.dailyDoseMg !== null
                      ? `${doseEval.dailyDoseMg.toLocaleString()} mg/day`
                      : 'รอข้อมูลขนาดยาและความถี่'}
                  </div>
                  <div style={{ fontSize: '0.84rem', color: 'var(--text-secondary)', marginTop: 3 }}>
                    {doseEval.explanation}
                  </div>
                  {doseEval.matchedRule?.needs_review && (
                    <div style={{ fontSize: '0.82rem', color: 'var(--warning-text)', marginTop: 4 }}>
                      <AlertTriangle size={14} style={{ verticalAlign: 'middle', marginRight: 4 }} />
                      {doseEval.matchedRule.notes}
                    </div>
                  )}
                </div>

                <div>
                  {doseEval.doseStatus === 'เหมาะสม' && (
                    <span className="badge badge-success" style={{ fontSize: '0.9rem', padding: '5px 12px' }}>
                      ขนาดยา: เหมาะสม
                    </span>
                  )}
                  {doseEval.doseStatus === 'สูงไป' && (
                    <span className="badge badge-danger" style={{ fontSize: '0.9rem', padding: '5px 12px' }}>
                      ขนาดยา: สูงกว่าเกณฑ์
                    </span>
                  )}
                  {doseEval.doseStatus === 'ต่ำไป' && (
                    <span className="badge badge-warning" style={{ fontSize: '0.9rem', padding: '5px 12px' }}>
                      ขนาดยา: ต่ำกว่าเกณฑ์
                    </span>
                  )}
                </div>
              </div>
            </div>
          </div>

          {canFillDoctorSection && (
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 18 }}>
              <button
                id="btn-save-due-draft"
                type="button"
                className="btn"
                onClick={() => handleSaveClinical('draft')}
              >
                <Save size={16} />
                บันทึกร่าง
              </button>
              <button
                id="btn-submit-due-filled"
                type="button"
                className="btn btn-primary"
                onClick={() => handleSaveClinical('filled')}
              >
                <Send size={16} />
                ส่งใบ DUE
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Section 2: Cultures (AMASS) */}
      <div className="section-block">
        <div className="section-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <FlaskConical size={18} color="#0f4c5c" />
            <h2>ส่วนที่ 2: ผลเพาะเชื้อ (Cultures — พจนานุกรม AMASS)</h2>
          </div>
          <span className="badge badge-neutral">{dueCultures.length} สิ่งส่งตรวจ</span>
        </div>
        <div className="section-body">
          {dueCultures.length === 0 ? (
            <p style={{ color: 'var(--text-muted)', fontSize: '0.9rem', marginBottom: isPharmacist ? 14 : 0 }}>
              ยังไม่มีบันทึกผลเพาะเชื้อสำหรับใบ DUE นี้
            </p>
          ) : (
            <div className="table-wrap" style={{ marginBottom: isPharmacist ? 18 : 0 }}>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>รหัส</th>
                    <th>สิ่งส่งตรวจ</th>
                    <th>เชื้อที่พบ</th>
                    <th>หมายเหตุความไวเชื้อ</th>
                    <th>วันที่ลงผล</th>
                  </tr>
                </thead>
                <tbody>
                  {dueCultures.map((c) => (
                    <tr key={c.culture_id}>
                      <td className="mono">{c.culture_id}</td>
                      <td>
                        {c.specimen_type}
                        {c.specimen_other ? ` (${c.specimen_other})` : ''}
                      </td>
                      <td>
                        {c.organisms.length === 0 ? (
                          <span style={{ color: 'var(--text-muted)' }}>-</span>
                        ) : (
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                            {c.organisms.map((orgName) => {
                              const rec = db.organisms.find((o) => o.organism_name === orgName);
                              return (
                                <span
                                  key={orgName}
                                  className={`badge ${rec?.is_contaminant ? 'badge-warning' : 'badge-info'}`}
                                >
                                  {orgName}
                                  {rec?.is_contaminant ? ' (Contaminant)' : ''}
                                </span>
                              );
                            })}
                          </div>
                        )}
                      </td>
                      <td>{c.susceptibility_note || '-'}</td>
                      <td>{formatThaiDate(c.entered_date)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {isPharmacist && (
            <form
              onSubmit={handleAddCulture}
              style={{
                borderTop: '1px solid var(--border-subtle)',
                paddingTop: 16,
              }}
            >
              <h3 style={{ fontSize: '0.92rem', marginBottom: 12 }}>เพิ่มสิ่งส่งตรวจ / ผลเพาะเชื้อ (เภสัชกร)</h3>
              <div className="form-grid">
                <div className="field col-4">
                  <label htmlFor="cul-specimen">ชนิดสิ่งส่งตรวจ (AMASS)</label>
                  <select
                    id="cul-specimen"
                    className="select"
                    value={specimenType}
                    onChange={(e) => setSpecimenType(e.target.value)}
                  >
                    {SPECIMEN_TYPES.map((s) => (
                      <option key={s.value} value={s.value}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                </div>

                {specimenType === 'อื่นๆ' && (
                  <div className="field col-4">
                    <label htmlFor="cul-specimen-other">ระบุสิ่งส่งตรวจอื่น</label>
                    <input
                      id="cul-specimen-other"
                      className="input"
                      value={specimenOther}
                      onChange={(e) => setSpecimenOther(e.target.value)}
                    />
                  </div>
                )}

                <div className="field col-8">
                  <label htmlFor="cul-susc">หมายเหตุความไวเชื้อ (เช่น ESBL+, CRAB, MRSA, MIC)</label>
                  <input
                    id="cul-susc"
                    className="input"
                    placeholder="เช่น ESBL producing, Susceptible to Meropenem"
                    value={suscNote}
                    onChange={(e) => setSuscNote(e.target.value)}
                  />
                </div>

                <div className="field col-12">
                  <label htmlFor="cul-org-search">
                    เลือกเชื้อที่พบ (ค้นหาจากรายการ AMASS 157 เชื้อ — เลือกแล้ว {selectedOrgs.length})
                  </label>
                  <input
                    id="cul-org-search"
                    className="input"
                    placeholder="พิมพ์ชื่อเชื้อ เช่น Acinetobacter, Escherichia, Klebsiella, MRSA, No growth..."
                    value={orgQuery}
                    onChange={(e) => setOrgQuery(e.target.value)}
                  />
                  {selectedOrgs.length > 0 && (
                    <div className="choice-grid" style={{ marginTop: 6 }}>
                      {selectedOrgs.map((name) => (
                        <button
                          key={name}
                          type="button"
                          className="badge badge-info"
                          style={{ cursor: 'pointer' }}
                          onClick={() =>
                            setSelectedOrgs((prev) => prev.filter((x) => x !== name))
                          }
                        >
                          {name} ×
                        </button>
                      ))}
                    </div>
                  )}
                  <div
                    style={{
                      maxHeight: 150,
                      overflowY: 'auto',
                      border: '1px solid var(--border-subtle)',
                      borderRadius: 'var(--radius-sm)',
                      padding: 8,
                      marginTop: 6,
                      display: 'flex',
                      flexWrap: 'wrap',
                      gap: 6,
                      background: 'var(--bg-muted)',
                    }}
                  >
                    {filteredOrganisms.map((org) => {
                      const picked = selectedOrgs.includes(org.organism_name);
                      return (
                        <button
                          key={org.organism_code}
                          type="button"
                          className={`choice-pill ${picked ? 'selected' : ''}`}
                          style={{ padding: '4px 9px', fontSize: '0.82rem' }}
                          onClick={() =>
                            setSelectedOrgs((prev) =>
                              prev.includes(org.organism_name)
                                ? prev.filter((x) => x !== org.organism_name)
                                : [...prev, org.organism_name]
                            )
                          }
                        >
                          <span>{org.organism_name}</span>
                          {org.is_contaminant && (
                            <span style={{ fontSize: '0.72rem', color: 'var(--warning-text)' }}>
                              (ปนเปื้อน)
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
              <div style={{ marginTop: 12 }}>
                <button id="btn-add-culture" type="submit" className="btn btn-primary btn-sm">
                  <Plus size={15} />
                  บันทึกผลเพาะเชื้อ
                </button>
              </div>
            </form>
          )}
        </div>
      </div>

      {/* Section 3: Pharmacist Outcome & Evaluation */}
      <div className="section-block">
        <div className="section-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <CheckCircle2 size={18} color="#0f4c5c" />
            <h2>ส่วนที่ 3: การหยุดยา ผลการรักษา และการประเมินความเหมาะสม (เภสัชกร)</h2>
          </div>
          {due.eval_date && (
            <span style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>
              ประเมินล่าสุด: {formatThaiDate(due.eval_date)}
            </span>
          )}
        </div>
        <div className="section-body">
          <div className="form-grid">
            <div className="field col-4">
              <label htmlFor="eval-stop-date">วันหยุดยา (stop_date)</label>
              <input
                id="eval-stop-date"
                className="input"
                type="date"
                disabled={!isPharmacist}
                value={form.stop_date}
                onChange={(e) => setForm({ ...form, stop_date: e.target.value })}
              />
              <span className="field-hint">
                ระยะเวลาใช้ยา: <strong>{liveDaysOfUse ? `${liveDaysOfUse} วัน` : 'ยังใช้ยาอยู่'}</strong>
              </span>
            </div>

            <div className="field col-4">
              <label htmlFor="eval-outcome">ผลการรักษา (Outcome)</label>
              <select
                id="eval-outcome"
                className="select"
                disabled={!isPharmacist}
                value={form.outcome}
                onChange={(e) => setForm({ ...form, outcome: e.target.value })}
              >
                <option value="">-- ยังไม่ระบุ --</option>
                {OUTCOME_OPTIONS.map((o) => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
              </select>
            </div>

            <div className="field col-4">
              <label htmlFor="eval-outcome-detail">รายละเอียดผลการรักษา / ชื่อยาที่เปลี่ยน</label>
              <input
                id="eval-outcome-detail"
                className="input"
                disabled={!isPharmacist}
                placeholder="เช่น เปลี่ยนเป็น Ceftriaxone 2g q24h"
                value={form.outcome_detail}
                onChange={(e) => setForm({ ...form, outcome_detail: e.target.value })}
              />
            </div>

            {isPharmacist && availableDoseCategories.length > 1 && (
              <div className="field col-4">
                <label htmlFor="eval-dose-cat">
                  หมวดหมู่ขนาดยา (dose_category — เภสัชปรับได้)
                </label>
                <select
                  id="eval-dose-cat"
                  className="select"
                  value={form.dose_category || doseEval.doseCategory}
                  onChange={(e) => {
                    const cat = e.target.value;
                    const reEval = evaluateDoseAgainstRules(
                      { ...form, dose_category: cat },
                      db.doseRules,
                      db.indicationOptions,
                      cat
                    );
                    setForm({
                      ...form,
                      dose_category: cat,
                      dose_status: reEval.doseStatus,
                      eval_dose: defaultEvalDoseFromStatus(reEval.doseStatus) || form.eval_dose,
                    });
                  }}
                >
                  {availableDoseCategories.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
                {form.drug === 'Sulbactam' && (
                  <span className="field-hint">
                    เลือกระดับความไวเชื้อ (susceptible / intermediate / resistant)
                  </span>
                )}
              </div>
            )}

            <div className="field col-4">
              <label htmlFor="eval-ind">1. ด้านข้อบ่งใช้ (eval_indication)</label>
              <select
                id="eval-ind"
                className="select"
                disabled={!isPharmacist}
                value={form.eval_indication}
                onChange={(e) =>
                  setForm({ ...form, eval_indication: e.target.value as EvalResult })
                }
              >
                <option value="">-- รอประเมิน --</option>
                <option value="เหมาะสม">เหมาะสม</option>
                <option value="ไม่เหมาะสม">ไม่เหมาะสม</option>
                <option value="ประเมินไม่ได้">ประเมินไม่ได้</option>
              </select>
            </div>

            <div className="field col-4">
              <label htmlFor="eval-dose">2. ด้านขนาดและแผนการใช้ยา (eval_dose)</label>
              <select
                id="eval-dose"
                className="select"
                disabled={!isPharmacist}
                value={form.eval_dose}
                onChange={(e) =>
                  setForm({ ...form, eval_dose: e.target.value as EvalResult })
                }
              >
                <option value="">-- รอประเมิน --</option>
                <option value="เหมาะสม">เหมาะสม</option>
                <option value="ไม่เหมาะสม">ไม่เหมาะสม</option>
                <option value="ประเมินไม่ได้">ประเมินไม่ได้</option>
              </select>
            </div>

            <div className="field col-4">
              <label htmlFor="eval-dur">3. ด้านระยะเวลาการใช้ยา (eval_duration)</label>
              <select
                id="eval-dur"
                className="select"
                disabled={!isPharmacist}
                value={form.eval_duration}
                onChange={(e) =>
                  setForm({ ...form, eval_duration: e.target.value as EvalResult })
                }
              >
                <option value="">-- รอประเมิน --</option>
                <option value="เหมาะสม">เหมาะสม</option>
                <option value="ไม่เหมาะสม">ไม่เหมาะสม</option>
                <option value="ประเมินไม่ได้">ประเมินไม่ได้</option>
              </select>
            </div>

            <div className="field col-12">
              <label htmlFor="eval-note">บันทึกเพิ่มเติมของเภสัชกร</label>
              <textarea
                id="eval-note"
                className="textarea"
                disabled={!isPharmacist}
                placeholder="บันทึกเหตุผลการประเมิน หรือคำแนะนำทางเภสัชกรรม"
                value={form.pharmacist_note}
                onChange={(e) => setForm({ ...form, pharmacist_note: e.target.value })}
              />
            </div>
          </div>

          {isPharmacist &&
            (subFormsToCancel.deEscalatesToCancel.length > 0 ||
              subFormsToCancel.continuationsToCancel.length > 0) && (
              <div className="alert alert-warning" style={{ marginTop: 14, marginBottom: 0 }}>
                <AlertTriangle size={17} style={{ flexShrink: 0, marginTop: 2 }} />
                <span>
                  เมื่อบันทึกวันหยุดยา ({formatThaiDate(form.stop_date)}) ระบบจะเปลี่ยนใบ De-escalate
                  ({subFormsToCancel.deEscalatesToCancel.length} ใบ) และใบขอใช้ยาต่อ (
                  {subFormsToCancel.continuationsToCancel.length} ใบ) ที่ค้างอยู่เป็น{' '}
                  <strong>ไม่ต้องทำ (not_needed)</strong> อัตโนมัติ
                </span>
              </div>
            )}

          {isPharmacist && (
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 16 }}>
              <button
                id="btn-save-pharmacist-eval"
                type="button"
                className="btn btn-primary"
                onClick={handleSavePharmacistEval}
              >
                <CheckCircle2 size={16} />
                บันทึกผลประเมิน / วันหยุดยา
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
