import { AlertCircle, CheckCircle2, FilePlus2, Loader2, RotateCcw, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  appendSheetRows,
  lookupPatientByHn,
  serializeDue,
  serializePatient,
  updateSheetRow,
} from '../services/sheetsDb';
import { DRUG_LIST, INTERVAL_OPTIONS, WARD_LIST } from '../types/due';
import type {
  DatabaseSnapshot,
  DoseUnit,
  DrugName,
  DrugRoute,
  DueRecord,
  PatientRecord,
  PendingMutation,
  UserRecord,
} from '../types/due';
import {
  addDays,
  computeAgeFromBirthDate,
  computeDailyDoseMg,
  formatRegimenSummary,
  formatThaiDate,
  generateDueId,
  nowBkkIso,
  todayBkk,
} from '../utils/clinical';

interface InitialDoseDraft {
  dose_value: string;
  dose_unit: DoseUnit;
  route: DrugRoute;
  interval: string;
  loading_dose: string;
}

function makeDefaultDoseDraft(drugName: DrugName): InitialDoseDraft {
  const def = DRUG_LIST.find((d) => d.name === drugName);
  return {
    dose_value: '',
    dose_unit: def?.defaultUnit || 'mg',
    route: 'IV',
    interval: '',
    loading_dose: '',
  };
}

interface QuickCreateDueFormProps {
  db: DatabaseSnapshot;
  currentUser: UserRecord;
  onRequestMutation: (mutation: PendingMutation) => void;
  onCreatedSuccess?: () => void;
}

export function QuickCreateDueForm({
  db,
  currentUser,
  onRequestMutation,
  onCreatedSuccess,
}: QuickCreateDueFormProps) {
  const activeDoctors = useMemo(
    () => db.users.filter((u) => u.active && (u.role === 'doctor' || u.role === 'approver')),
    [db.users]
  );
  const patientMap = useMemo(
    () => new Map(db.patients.map((p) => [p.hn, p])),
    [db.patients]
  );

  const [orderDate, setOrderDate] = useState(todayBkk());
  const [startDate, setStartDate] = useState(todayBkk());
  const [selectedDrugs, setSelectedDrugs] = useState<DrugName[]>(['Meropenem']);
  const [initialDoses, setInitialDoses] = useState<Partial<Record<DrugName, InitialDoseDraft>>>({
    Meropenem: makeDefaultDoseDraft('Meropenem'),
  });
  const [hn, setHn] = useState('');
  const [fullName, setFullName] = useState('');
  const [sex, setSex] = useState('');
  const [ageYear, setAgeYear] = useState('');
  const [vnAn, setVnAn] = useState('');
  const [doctorId, setDoctorId] = useState(activeDoctors[0]?.user_id || '');
  const [ward, setWard] = useState('');
  const [bed, setBed] = useState('');
  const [carriedAllergy, setCarriedAllergy] = useState('');
  const [carriedComorb, setCarriedComorb] = useState('');
  const [lookupStatus, setLookupStatus] = useState<
    'idle' | 'searching' | 'found' | 'not_found' | 'error'
  >('idle');
  const [lastLookedUpHn, setLastLookedUpHn] = useState('');
  const [matchedPatient, setMatchedPatient] = useState<PatientRecord | null>(null);
  const [formError, setFormError] = useState('');

  const resetForm = () => {
    const t = todayBkk();
    setOrderDate(t);
    setStartDate(t);
    setSelectedDrugs(['Meropenem']);
    setInitialDoses({ Meropenem: makeDefaultDoseDraft('Meropenem') });
    setHn('');
    setFullName('');
    setSex('');
    setAgeYear('');
    setVnAn('');
    setDoctorId(activeDoctors[0]?.user_id || '');
    setWard('');
    setBed('');
    setCarriedAllergy('');
    setCarriedComorb('');
    setMatchedPatient(null);
    setLookupStatus('idle');
    setLastLookedUpHn('');
    setFormError('');
  };

  const applyPatientAutofill = (found: PatientRecord) => {
    setMatchedPatient(found);
    setFullName(found.full_name || '');
    setSex(found.sex || '');
    const rawBirth = (found.birth_date || '').trim();
    const rawAge = (found.age_year || '').trim();
    const resolvedAge = rawBirth
      ? computeAgeFromBirthDate(rawBirth)
      : /^\d{4}-\d{2}-\d{2}$/.test(rawAge)
      ? computeAgeFromBirthDate(rawAge)
      : rawAge;

    const priorDue = db.dues
      .filter((d) => d.hn === found.hn && d.fill_status !== 'deleted')
      .sort((a, b) => (b.order_date || '').localeCompare(a.order_date || ''))[0];

    setAgeYear(resolvedAge || priorDue?.age_year || '');
    if (!ward && priorDue?.ward) setWard(priorDue.ward);
    if (!bed && priorDue?.bed) setBed(priorDue.bed);
    if (!vnAn && priorDue?.vn_an) setVnAn(priorDue.vn_an);
    setCarriedAllergy(priorDue?.allergy || '');
    setCarriedComorb(priorDue?.comorbidity || '');
    setLastLookedUpHn(found.hn);
    setLookupStatus('found');
  };

  const handleHnChange = (val: string) => {
    setHn(val);
    const key = val.trim();
    if (!key) {
      setMatchedPatient(null);
      setLookupStatus('idle');
      setLastLookedUpHn('');
      return;
    }
    const localFound = patientMap.get(key);
    if (localFound) {
      applyPatientAutofill(localFound);
    } else {
      setMatchedPatient(null);
      setLookupStatus('idle');
    }
  };

  const handleLookupHn = async () => {
    const key = hn.trim();
    if (!key) return;
    const localFound = patientMap.get(key);
    if (localFound) {
      applyPatientAutofill(localFound);
      return;
    }
    setLookupStatus('searching');
    try {
      const freshFound = await lookupPatientByHn(key);
      setLastLookedUpHn(key);
      if (freshFound) {
        applyPatientAutofill(freshFound);
      } else {
        setMatchedPatient(null);
        setCarriedAllergy('');
        setCarriedComorb('');
        setLookupStatus('not_found');
      }
    } catch {
      setLookupStatus('error');
    }
  };

  const toggleDrug = (drugName: DrugName) => {
    setSelectedDrugs((prev) => {
      if (prev.includes(drugName)) {
        return prev.filter((d) => d !== drugName);
      }
      setInitialDoses((curr) =>
        curr[drugName] ? curr : { ...curr, [drugName]: makeDefaultDoseDraft(drugName) }
      );
      return [...prev, drugName];
    });
  };

  const patchDose = (drugName: DrugName, patch: Partial<InitialDoseDraft>) => {
    setInitialDoses((prev) => ({
      ...prev,
      [drugName]: {
        ...(prev[drugName] || makeDefaultDoseDraft(drugName)),
        ...patch,
      },
    }));
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');
    const cleanHn = hn.trim();
    const cleanName = fullName.trim();
    const cleanAge = ageYear.trim();
    const cleanVnAn = vnAn.trim();

    if (!orderDate || !cleanHn || !cleanName || !doctorId) {
      setFormError('กรุณากรอก วันสั่งยา, HN, ชื่อ-นามสกุลผู้ป่วย และเลือกแพทย์เจ้าของไข้');
      return;
    }
    if (selectedDrugs.length === 0) {
      setFormError('กรุณาเลือกยาต้านจุลชีพควบคุมอย่างน้อย 1 ตัว');
      return;
    }

    for (const drugName of selectedDrugs) {
      const draft = initialDoses[drugName];
      const hasVal = Boolean(draft?.dose_value?.trim());
      const hasIntv = Boolean(draft?.interval?.trim());
      if (hasVal !== hasIntv) {
        setFormError(
          `ยา ${drugName}: หากระบุขนาดยาตามออเดอร์ กรุณากรอกทั้ง "ขนาดยา" และ "Interval" ให้ครบ (หรือเว้นว่างทั้งคู่)`
        );
        return;
      }
    }

    const effectiveStart = startDate || orderDate;
    const dueDate = addDays(effectiveStart, 3);
    const now = nowBkkIso();
    const existingPatient = matchedPatient || patientMap.get(cleanHn) || null;

    const siblingSource = db.dues
      .filter((d) => {
        if (d.fill_status === 'deleted' || d.hn !== cleanHn) return false;
        if (cleanVnAn) return d.vn_an === cleanVnAn;
        return d.order_date === orderDate;
      })
      .sort((a, b) =>
        (b.filled_at || b.updated_at || '').localeCompare(a.filled_at || a.updated_at || '')
      )[0];

    const newDues: DueRecord[] = [];
    for (const drugName of selectedDrugs) {
      const dueId = generateDueId(orderDate, drugName, [...db.dues, ...newDues]);
      const drugDef = DRUG_LIST.find((d) => d.name === drugName);
      const draft = initialDoses[drugName] || makeDefaultDoseDraft(drugName);
      const initVal = draft.dose_value.trim();
      const initIntv = draft.interval.trim();
      const hasInit = Boolean(initVal && initIntv);
      const initUnit: DoseUnit = draft.dose_unit || drugDef?.defaultUnit || 'mg';
      const initRoute: DrugRoute = draft.route || 'IV';
      const initLd = draft.loading_dose.trim();
      const initDaily = hasInit ? computeDailyDoseMg(initVal, initUnit, initIntv) : null;

      newDues.push({
        due_id: dueId,
        order_date: orderDate,
        start_date: startDate || orderDate,
        drug: drugName,
        hn: cleanHn,
        vn_an: cleanVnAn,
        doctor_id: doctorId,
        due_date: dueDate,
        age_year: cleanAge || siblingSource?.age_year || '',
        ward: ward.trim() || siblingSource?.ward || '',
        bed: bed.trim() || siblingSource?.bed || '',
        allergy: carriedAllergy || siblingSource?.allergy || '',
        comorbidity: carriedComorb || siblingSource?.comorbidity || '',
        weight_kg: siblingSource?.weight_kg || '',
        height_cm: siblingSource?.height_cm || '',
        scr_mg_dl: siblingSource?.scr_mg_dl || '',
        crcl_ml_min: siblingSource?.crcl_ml_min || '',
        dialysis: siblingSource?.dialysis || 'none',
        diagnosis: siblingSource?.diagnosis || '',
        specimen_status: siblingSource?.specimen_status || '',
        infection_site: siblingSource?.infection_site ? [...siblingSource.infection_site] : [],
        indication_type: drugDef?.allowedTypes.length === 1 ? drugDef.allowedTypes[0] : '',
        indications: [],
        indication_other: '',
        dose_value: hasInit ? initVal : '',
        dose_unit: initUnit,
        interval: hasInit ? initIntv : '',
        loading_dose: hasInit ? initLd : '',
        route: initRoute,
        daily_dose_mg: initDaily !== null ? String(initDaily) : '',
        dose_category: '',
        dose_status: '',
        days_of_use: '',
        stop_date: '',
        outcome: '',
        outcome_detail: '',
        eval_indication: '',
        eval_dose: '',
        eval_duration: '',
        evaluator_id: '',
        eval_date: '',
        pharmacist_note: '',
        fill_status: 'pending',
        eval_status: 'pending',
        created_by: currentUser.user_id,
        created_at: now,
        filled_by: '',
        filled_at: '',
        updated_by: currentUser.user_id,
        updated_at: now,
        initial_dose_value: hasInit ? initVal : '',
        initial_dose_unit: initUnit,
        initial_route: initRoute,
        initial_interval: hasInit ? initIntv : '',
        initial_loading_dose: hasInit ? initLd : '',
        initial_daily_dose_mg: initDaily !== null ? String(initDaily) : '',
        initial_dose_status: '',
        dose_decision: '',
        dose_decision_note: '',
        dose_ack_by: '',
        dose_ack_at: '',
        aki_status: Boolean(siblingSource?.aki_status),
      });
    }

    const newPatient: PatientRecord | null = existingPatient
      ? null
      : {
          hn: cleanHn,
          full_name: cleanName,
          sex,
          birth_date: '',
          age_year: cleanAge,
          created_at: now,
          updated_at: now,
        };

    const existingAgeNeedsUpdate =
      Boolean(existingPatient) &&
      !existingPatient?.birth_date &&
      existingPatient?.age_year !== cleanAge;

    const updatedExistingPatient: PatientRecord | null =
      existingPatient && existingAgeNeedsUpdate
        ? {
            ...existingPatient,
            age_year: cleanAge,
            sex: sex || existingPatient.sex,
            updated_at: now,
          }
        : null;

    const docName = activeDoctors.find((d) => d.user_id === doctorId)?.name || doctorId;

    onRequestMutation({
      title: `ยืนยันสร้างใบ DUE (${newDues.length} ใบ)`,
      actionDescription: `สร้างใบ DUE ให้ผู้ป่วย ${cleanName} (HN ${cleanHn}) แพทย์เจ้าของไข้: ${docName}`,
      targetSheet: newPatient ? 'Patients, DUE' : 'DUE',
      affectedCount: newDues.length + (newPatient ? 1 : 0),
      detailLines: [
        ...newDues.map((d) => {
          const doseTxt = d.initial_dose_value
            ? ` • ออเดอร์: ${formatRegimenSummary(
                d.initial_dose_value,
                d.initial_dose_unit,
                d.initial_route,
                d.initial_interval,
                d.initial_loading_dose
              )}`
            : '';
          return `${d.due_id} — ${d.drug}${doseTxt} (ครบกำหนด ${formatThaiDate(dueDate)})`;
        }),
        ...(newPatient ? [`เพิ่มข้อมูลผู้ป่วยใหม่ HN ${cleanHn} ลงแท็บ Patients`] : []),
      ],
      execute: async () => {
        if (newPatient) {
          await appendSheetRows('Patients', [serializePatient(newPatient)]);
        } else if (updatedExistingPatient) {
          await updateSheetRow('Patients', updatedExistingPatient.hn, serializePatient(updatedExistingPatient));
        }
        await appendSheetRows('DUE', newDues.map(serializeDue));
        resetForm();
        onCreatedSuccess?.();
      },
    });
  };

  return (
    <form onSubmit={handleSubmit} className="card">
      <div className="card-header" style={{ background: '#f0fdfa' }}>
        <div>
          <div style={{ fontWeight: 700, color: 'var(--brand-primary)', display: 'flex', alignItems: 'center', gap: 6 }}>
            <FilePlus2 size={18} />
            <span>สร้างใบ DUE ใหม่ (สำหรับเภสัชกร)</span>
          </div>
          <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginTop: 2 }}>
            พิมพ์ HN เพื่อดึงชื่อ-อายุผู้ป่วยอัตโนมัติ และเลือกยาพร้อมขนาดยาตามออเดอร์ได้หลายตัวใน 1 Visit
          </div>
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={resetForm}
          title="ล้างฟอร์ม"
        >
          <RotateCcw size={14} />
          ล้าง
        </button>
      </div>

      <div className="card-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {formError && (
          <div className="alert alert-danger" role="alert" style={{ marginBottom: 0 }}>
            <AlertCircle size={17} style={{ flexShrink: 0 }} />
            <span>{formError}</span>
          </div>
        )}

        {/* HN Search */}
        <div className="field">
          <label htmlFor="quick-create-hn">
            HN ผู้ป่วย <span className="req-star">*</span>
          </label>
          <div style={{ display: 'flex', gap: 8 }}>
            <input
              id="quick-create-hn"
              className="input mono"
              required
              placeholder="พิมพ์ HN แล้วกดค้นหา..."
              value={hn}
              onChange={(e) => handleHnChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && hn.trim()) {
                  e.preventDefault();
                  void handleLookupHn();
                }
              }}
              onBlur={() => {
                const key = hn.trim();
                if (key && key !== lastLookedUpHn && lookupStatus !== 'searching') {
                  void handleLookupHn();
                }
              }}
            />
            <button
              type="button"
              className="btn btn-primary btn-sm"
              style={{ flexShrink: 0 }}
              disabled={!hn.trim() || lookupStatus === 'searching'}
              onClick={() => void handleLookupHn()}
            >
              {lookupStatus === 'searching' ? (
                <Loader2 size={15} className="spin-icon" />
              ) : (
                <Search size={15} />
              )}
              {lookupStatus === 'searching' ? 'กำลังค้นหา...' : 'ค้นหา'}
            </button>
          </div>
          {lookupStatus === 'searching' && (
            <div className="hn-status-pill searching" role="status" aria-live="polite">
              <Loader2 size={14} className="spin-icon" />
              <span>กำลังค้นหารายชื่อผู้ป่วยในตาราง Patients...</span>
            </div>
          )}
          {lookupStatus === 'found' && (
            <div className="hn-status-pill found" role="status" aria-live="polite">
              <CheckCircle2 size={14} style={{ flexShrink: 0 }} />
              <span>พบผู้ป่วย (เติมชื่อ เพศ อายุ ให้อัตโนมัติแล้ว)</span>
            </div>
          )}
          {lookupStatus === 'not_found' && (
            <div className="hn-status-pill not-found" role="status" aria-live="polite">
              <AlertCircle size={14} style={{ flexShrink: 0 }} />
              <span>ไม่พบผู้ป่วย กรุณากรอกข้อมูลเอง</span>
            </div>
          )}
          {lookupStatus === 'error' && (
            <div className="hn-status-pill error" role="alert">
              <AlertCircle size={14} style={{ flexShrink: 0 }} />
              <span>ค้นหาไม่สำเร็จ กรุณากดค้นหาใหม่หรือกรอกข้อมูลเอง</span>
            </div>
          )}
        </div>

        {/* Patient Details */}
        <div className="form-grid" style={{ gap: 10 }}>
          <div className="field col-12">
            <label htmlFor="quick-create-name">
              ชื่อ–นามสกุลผู้ป่วย <span className="req-star">*</span>
            </label>
            <input
              id="quick-create-name"
              className="input"
              required
              placeholder="เช่น นายสมชาย ใจดี"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
            />
          </div>

          <div className="field col-4">
            <label htmlFor="quick-create-sex">เพศ</label>
            <select
              id="quick-create-sex"
              className="select"
              value={sex}
              onChange={(e) => setSex(e.target.value)}
            >
              <option value="">--</option>
              <option value="ชาย">ชาย</option>
              <option value="หญิง">หญิง</option>
            </select>
          </div>

          <div className="field col-4">
            <label htmlFor="quick-create-age">อายุ (ปี)</label>
            <input
              id="quick-create-age"
              className="input"
              type="number"
              min="0"
              placeholder="ปี"
              value={ageYear}
              onChange={(e) => setAgeYear(e.target.value)}
            />
          </div>

          <div className="field col-4">
            <label htmlFor="quick-create-vn">VN / AN</label>
            <input
              id="quick-create-vn"
              className="input mono"
              placeholder="เลข Visit"
              value={vnAn}
              onChange={(e) => setVnAn(e.target.value)}
            />
          </div>

          <div className="field col-8">
            <label htmlFor="quick-create-ward">หอผู้ป่วย (Ward)</label>
            <select
              id="quick-create-ward"
              className="select"
              value={ward}
              onChange={(e) => setWard(e.target.value)}
            >
              <option value="">-- เลือกวอร์ด --</option>
              {WARD_LIST.map((w) => (
                <option key={w} value={w}>
                  {w}
                </option>
              ))}
            </select>
          </div>

          <div className="field col-4">
            <label htmlFor="quick-create-bed">เตียง</label>
            <input
              id="quick-create-bed"
              className="input"
              placeholder="เตียง"
              value={bed}
              onChange={(e) => setBed(e.target.value)}
            />
          </div>

          <div className="field col-12">
            <label htmlFor="quick-create-doc">
              แพทย์เจ้าของไข้ <span className="req-star">*</span>
            </label>
            <select
              id="quick-create-doc"
              className="select"
              required
              value={doctorId}
              onChange={(e) => setDoctorId(e.target.value)}
            >
              <option value="">-- เลือกแพทย์ --</option>
              {activeDoctors.map((doc) => (
                <option key={doc.user_id} value={doc.user_id}>
                  {doc.name} ({doc.user_id})
                </option>
              ))}
            </select>
          </div>

          <div className="field col-6">
            <label htmlFor="quick-create-odate">วันที่สั่งยา</label>
            <input
              id="quick-create-odate"
              className="input"
              type="date"
              required
              value={orderDate}
              onChange={(e) => {
                setOrderDate(e.target.value);
                setStartDate(e.target.value);
              }}
            />
          </div>

          <div className="field col-6">
            <label htmlFor="quick-create-sdate">วันเริ่มใช้ยา</label>
            <input
              id="quick-create-sdate"
              className="input"
              type="date"
              required
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
            />
          </div>
        </div>

        {/* Controlled Drug Multi-Select */}
        <div className="field">
          <label>
            เลือกยาควบคุม (เลือกได้มากกว่า 1 ตัว) <span className="req-star">*</span>
          </label>
          <div className="choice-grid" style={{ marginTop: 4 }}>
            {DRUG_LIST.map((d) => {
              const checked = selectedDrugs.includes(d.name);
              return (
                <label
                  key={d.name}
                  className={`choice-pill ${checked ? 'selected' : ''}`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleDrug(d.name)}
                  />
                  <span>{d.shortLabel}</span>
                </label>
              );
            })}
          </div>
        </div>

        {/* Initial Ordered Dose per Selected Drug */}
        {selectedDrugs.length > 0 && (
          <div className="field">
            <label>ขนาดยาตามออเดอร์ที่แพทย์สั่ง (ระบุได้ทันที — ไม่บังคับ)</label>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 4 }}>
              {selectedDrugs.map((drugName) => {
                const draft = initialDoses[drugName] || makeDefaultDoseDraft(drugName);
                return (
                  <div
                    key={drugName}
                    style={{
                      background: 'var(--bg-muted)',
                      border: '1px solid var(--border-subtle)',
                      borderRadius: 'var(--radius-sm)',
                      padding: '10px',
                    }}
                  >
                    <div
                      style={{
                        fontWeight: 700,
                        fontSize: '0.86rem',
                        color: 'var(--brand-primary)',
                        marginBottom: 6,
                      }}
                    >
                      {drugName}
                    </div>
                    <div className="form-grid" style={{ gap: 8 }}>
                      <div className="field col-6">
                        <label style={{ fontSize: '0.76rem' }}>ขนาดยาต่อครั้ง</label>
                        <div style={{ display: 'flex', gap: 6 }}>
                          <input
                            className="input"
                            type="number"
                            step="any"
                            min="0"
                            placeholder="เช่น 1, 500"
                            value={draft.dose_value}
                            onChange={(e) => patchDose(drugName, { dose_value: e.target.value })}
                          />
                          <select
                            className="select"
                            style={{ width: 68, flexShrink: 0 }}
                            value={draft.dose_unit}
                            onChange={(e) =>
                              patchDose(drugName, { dose_unit: e.target.value as DoseUnit })
                            }
                          >
                            <option value="mg">mg</option>
                            <option value="g">g</option>
                          </select>
                        </div>
                      </div>

                      <div className="field col-3">
                        <label style={{ fontSize: '0.76rem' }}>Route</label>
                        <select
                          className="select"
                          value={draft.route}
                          onChange={(e) =>
                            patchDose(drugName, { route: e.target.value as DrugRoute })
                          }
                        >
                          <option value="IV">IV</option>
                          <option value="PO">PO</option>
                          <option value="NB">NB</option>
                        </select>
                      </div>

                      <div className="field col-3">
                        <label style={{ fontSize: '0.76rem' }}>Interval</label>
                        <select
                          className="select"
                          value={draft.interval}
                          onChange={(e) => patchDose(drugName, { interval: e.target.value })}
                        >
                          <option value="">--</option>
                          {INTERVAL_OPTIONS.map((o) => (
                            <option key={o.value} value={o.value}>
                              {o.value}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="field col-12">
                        <label style={{ fontSize: '0.76rem' }}>Loading dose (ถ้ามี)</label>
                        <input
                          className="input"
                          placeholder="เช่น 1 g IV STAT หรือ 300 mg CBA"
                          value={draft.loading_dose}
                          onChange={(e) => patchDose(drugName, { loading_dose: e.target.value })}
                        />
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        <button
          type="submit"
          className="btn btn-primary"
          disabled={selectedDrugs.length === 0}
          style={{ marginTop: 4 }}
        >
          <FilePlus2 size={16} />
          สร้างใบ DUE ({selectedDrugs.length} ใบ)
        </button>
      </div>
    </form>
  );
}
