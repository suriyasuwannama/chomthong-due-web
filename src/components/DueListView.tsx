import { AlertCircle, Bell, CheckCircle2, Clock, FilePlus2, Loader2, Search, Trash2, X } from 'lucide-react';
import { useMemo, useState } from 'react';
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
  appendSheetRows,
  lookupPatientByHn,
  serializeDue,
  serializePatient,
  updateSheetRow,
} from '../services/sheetsDb';
import {
  addDays,
  computeAgeFromBirthDate,
  computeDailyDoseMg,
  formatRegimenSummary,
  formatThaiDate,
  generateDueId,
  isFilledLate,
  isOverdue,
  needsPharmacistDoseAck,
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

interface DueListViewProps {
  db: DatabaseSnapshot;
  currentUser: UserRecord;
  onSelectDue: (dueId: string) => void;
  onRequestMutation: (mutation: PendingMutation) => void;
}

export function DueListView({
  db,
  currentUser,
  onSelectDue,
  onRequestMutation,
}: DueListViewProps) {
  const [search, setSearch] = useState('');
  const [drugFilter, setDrugFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ACTIVE');
  const [evalFilter, setEvalFilter] = useState('ALL');
  const [showCreateModal, setShowCreateModal] = useState(false);

  // Create DUE modal state (supports selecting multiple drugs in one Visit + per-drug initial ordered dose)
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
  const [doctorId, setDoctorId] = useState('');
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

  const patientMap = useMemo(
    () => new Map(db.patients.map((p) => [p.hn, p])),
    [db.patients]
  );
  const userMap = useMemo(
    () => new Map(db.users.map((u) => [u.user_id, u])),
    [db.users]
  );

  const activeDoctors = useMemo(
    () => db.users.filter((u) => u.active && (u.role === 'doctor' || u.role === 'approver')),
    [db.users]
  );

  const pendingDoseAckDues = useMemo(
    () =>
      currentUser.role === 'pharmacist'
        ? db.dues.filter((d) => d.fill_status !== 'deleted' && needsPharmacistDoseAck(d))
        : [],
    [db.dues, currentUser.role]
  );

  // Role-based scoping
  const visibleDues = useMemo(() => {
    const today = todayBkk();
    return db.dues
      .filter((d) => {
        if (d.fill_status === 'deleted') return false;
        if (
          (currentUser.role === 'doctor' || currentUser.role === 'approver') &&
          d.doctor_id !== currentUser.user_id
        ) {
          return false;
        }
        if (drugFilter !== 'ALL' && d.drug !== drugFilter) return false;
        if (statusFilter === 'PENDING' && d.fill_status !== 'pending' && d.fill_status !== 'draft') {
          return false;
        }
        if (statusFilter === 'OVERDUE' && !isOverdue(d.due_date, d.fill_status, today)) {
          return false;
        }
        if (statusFilter === 'FILLED' && d.fill_status !== 'filled') return false;
        if (statusFilter === 'DOSE_ACK' && !needsPharmacistDoseAck(d)) return false;
        if (evalFilter === 'PENDING' && d.eval_status !== 'pending') return false;
        if (evalFilter === 'EVALUATED' && d.eval_status !== 'evaluated') return false;

        if (search.trim()) {
          const q = search.trim().toLowerCase();
          const pt = patientMap.get(d.hn);
          const doc = userMap.get(d.doctor_id);
          const hay = [d.due_id, d.hn, d.vn_an, d.drug, d.ward, pt?.full_name || '', doc?.name || '']
            .join(' ')
            .toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => (b.order_date || '').localeCompare(a.order_date || '') || b.due_id.localeCompare(a.due_id));
  }, [db.dues, currentUser, drugFilter, statusFilter, evalFilter, search, patientMap, userMap]);

  const applyPatientAutofill = (
    found: PatientRecord,
    duesSource: DueRecord[]
  ) => {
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

    const priorDue = duesSource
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
      applyPatientAutofill(localFound, db.dues);
    } else {
      setMatchedPatient(null);
      setLookupStatus('idle');
    }
  };

  const lookupPatientFromSheet = async (hnInput?: string) => {
    const key = (hnInput ?? hn).trim();
    if (!key) return;

    const localFound = patientMap.get(key);
    if (localFound) {
      applyPatientAutofill(localFound, db.dues);
      return;
    }

    setLookupStatus('searching');
    try {
      const freshFound = await lookupPatientByHn(key);
      setLastLookedUpHn(key);
      if (freshFound) {
        applyPatientAutofill(freshFound, db.dues);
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

  const handleOrderDateChange = (val: string) => {
    setOrderDate(val);
    setStartDate(val);
  };

  const toggleCreateDrug = (drugName: DrugName) => {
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

  const updateInitialDose = (
    drugName: DrugName,
    patch: Partial<InitialDoseDraft>
  ) => {
    setInitialDoses((prev) => ({
      ...prev,
      [drugName]: {
        ...(prev[drugName] || makeDefaultDoseDraft(drugName)),
        ...patch,
      },
    }));
  };

  const resetCreateForm = () => {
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

  const openCreate = () => {
    resetCreateForm();
    setShowCreateModal(true);
  };

  const handleSubmitCreate = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');
    const cleanHn = hn.trim();
    const cleanName = fullName.trim();
    const cleanAge = ageYear.trim();
    const cleanVnAn = vnAn.trim();

    if (!orderDate || !cleanHn || !cleanName || !doctorId) {
      setFormError('กรุณากรอก วันสั่งยา, HN, ชื่อ-นามสกุลผู้ป่วย และเลือกแพทย์เจ้าของใบ');
      return;
    }
    if (selectedDrugs.length === 0) {
      setFormError('กรุณาเลือกยาต้านจุลชีพควบคุมอย่างน้อย 1 รายการ');
      return;
    }

    // Validate partial initial dose input (if pharmacist typed dose_value without interval or vice versa)
    for (const drugName of selectedDrugs) {
      const draft = initialDoses[drugName];
      const hasVal = Boolean(draft?.dose_value?.trim());
      const hasIntv = Boolean(draft?.interval?.trim());
      if (hasVal !== hasIntv) {
        setFormError(
          `ยา ${drugName}: หากระบุขนาดยาตามออเดอร์ กรุณากรอกทั้ง "ขนาดยาต่อครั้ง" และ "ความถี่ (Interval)" ให้ครบ (หรือเว้นว่างทั้งคู่)`
        );
        return;
      }
    }

    const effectiveStart = startDate || orderDate;
    const dueDate = addDays(effectiveStart, 3);
    const now = nowBkkIso();
    const existingPatient = matchedPatient || patientMap.get(cleanHn) || null;

    // If a sibling DUE in the same Visit (same HN + VN/AN) already has clinical data, prefill it!
    const siblingSource = db.dues
      .filter((d) => {
        if (d.fill_status === 'deleted' || d.hn !== cleanHn) return false;
        if (cleanVnAn) return d.vn_an === cleanVnAn;
        return d.order_date === orderDate;
      })
      .sort((a, b) => (b.filled_at || b.updated_at || '').localeCompare(a.filled_at || a.updated_at || ''))[0];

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
      existingPatient &&
      (existingPatient.full_name !== cleanName ||
        existingPatient.sex !== sex ||
        existingAgeNeedsUpdate)
        ? {
            ...existingPatient,
            full_name: cleanName,
            sex,
            birth_date: existingPatient.birth_date || '',
            age_year: existingPatient.birth_date ? existingPatient.age_year : cleanAge,
            updated_at: now,
          }
        : null;

    const docName = userMap.get(doctorId)?.name || doctorId;
    const touchesPatients = Boolean(newPatient || updatedExistingPatient);
    onRequestMutation({
      title: `ยืนยันสร้างใบ DUE ใหม่ (${newDues.length} ใบ)`,
      actionDescription: `สร้างใบ DUE จำนวน ${newDues.length} ใบ (${selectedDrugs.join(', ')}) ผู้ป่วย HN ${cleanHn} (${cleanName}) มอบหมายให้ ${docName}`,
      targetSheet: touchesPatients ? 'Patients, DUE' : 'DUE',
      affectedCount: newDues.length + (touchesPatients ? 1 : 0),
      detailLines: [
        ...newDues.map((d) => {
          const doseText = d.initial_dose_value
            ? ` • ออเดอร์เดิม: ${formatRegimenSummary(d.initial_dose_value, d.initial_dose_unit, d.initial_route, d.initial_interval, d.initial_loading_dose)}`
            : '';
          return `${d.due_id} — ${d.drug}${doseText} (ครบกำหนด ${formatThaiDate(dueDate)})`;
        }),
        ...(siblingSource
          ? [`Prefill ข้อมูลคลินิกจากใบ ${siblingSource.due_id} ใน Visit เดียวกัน (แก้ไขได้ภายหลัง)`]
          : []),
        ...(newPatient ? [`เพิ่มทะเบียนผู้ป่วยใหม่ในชีต Patients (HN: ${cleanHn})`] : []),
        ...(updatedExistingPatient ? [`อัปเดตข้อมูลผู้ป่วยในชีต Patients (HN: ${cleanHn})`] : []),
      ],
      execute: async () => {
        if (newPatient) {
          await appendSheetRows('Patients', [serializePatient(newPatient)]);
        } else if (updatedExistingPatient) {
          await updateSheetRow('Patients', cleanHn, serializePatient(updatedExistingPatient));
        }
        await appendSheetRows('DUE', newDues.map(serializeDue));
        setShowCreateModal(false);
      },
    });
  };

  const handleSoftDelete = (due: DueRecord, e: React.MouseEvent) => {
    e.stopPropagation();
    const now = nowBkkIso();
    const updated: DueRecord = {
      ...due,
      fill_status: 'deleted',
      updated_by: currentUser.user_id,
      updated_at: now,
    };
    onRequestMutation({
      title: 'ยืนยันลบใบ DUE (Soft Delete)',
      actionDescription: `เปลี่ยนสถานะใบ DUE ${due.due_id} (${due.drug} — HN ${due.hn}) เป็น deleted (ไม่ลบแถวจริงใน Google Sheets)`,
      targetSheet: `DUE (${due.due_id})`,
      affectedCount: 1,
      danger: true,
      execute: async () => {
        await updateSheetRow('DUE', due.due_id, serializeDue(updated));
      },
    });
  };

  const renderFillBadge = (d: DueRecord) => {
    const overdue = isOverdue(d.due_date, d.fill_status);
    const late = isFilledLate(d.due_date, d.filled_at, d.fill_status);

    if (d.fill_status === 'filled') {
      return (
        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
          <span className="badge badge-success">กรอกแล้ว</span>
          {late && <span className="badge badge-warning">กรอกช้า</span>}
        </div>
      );
    }
    if (overdue) {
      return (
        <span className="badge badge-danger">
          <Clock size={12} /> เกินกำหนด
        </span>
      );
    }
    if (d.fill_status === 'draft') {
      return <span className="badge badge-info">บันทึกร่าง</span>;
    }
    return <span className="badge badge-warning">รอกรอก</span>;
  };

  return (
    <div>
      {currentUser.role === 'pharmacist' && pendingDoseAckDues.length > 0 && (() => {
        const adjustedCount = pendingDoseAckDues.filter((d) => d.dose_decision === 'adjusted').length;
        const confirmOutOfRangeCount = pendingDoseAckDues.length - adjustedCount;
        const showingOnlyAck = statusFilter === 'DOSE_ACK';
        return (
          <div
            className={`alert ${adjustedCount > 0 ? 'alert-danger' : 'alert-warning'}`}
            role="alert"
            style={{
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 10,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
              <Bell size={18} style={{ flexShrink: 0, marginTop: 2 }} />
              <div>
                <strong>
                  แจ้งเตือนเภสัชกร: มีคำสั่งขนาดยารอรับทราบ {pendingDoseAckDues.length} รายการ
                </strong>
                <div style={{ fontSize: '0.84rem', marginTop: 2 }}>
                  {adjustedCount > 0 && (
                    <span>แพทย์ปรับเปลี่ยนขนาดยา {adjustedCount} รายการ</span>
                  )}
                  {adjustedCount > 0 && confirmOutOfRangeCount > 0 && <span> • </span>}
                  {confirmOutOfRangeCount > 0 && (
                    <span>ยืนยันใช้ขนาดเดิม (สูง/ต่ำกว่าเกณฑ์) {confirmOutOfRangeCount} รายการ</span>
                  )}
                  <span> — กดเปิดใบ DUE เพื่อตรวจสอบและกดรับทราบหลังปรับจ่ายยา</span>
                </div>
              </div>
            </div>

            <button
              id="btn-filter-dose-ack"
              type="button"
              className="btn btn-sm"
              onClick={() => setStatusFilter(showingOnlyAck ? 'ACTIVE' : 'DOSE_ACK')}
            >
              {showingOnlyAck ? 'แสดงใบ DUE ทั้งหมด' : `ดูเฉพาะที่รอรับทราบ (${pendingDoseAckDues.length})`}
            </button>
          </div>
        );
      })()}

      <div className="toolbar">
        <div className="toolbar-group" style={{ flex: 1, minWidth: 240 }}>
          <div style={{ position: 'relative', flex: '1 1 220px', maxWidth: 320 }}>
            <Search
              size={16}
              style={{
                position: 'absolute',
                left: 10,
                top: '50%',
                transform: 'translateY(-50%)',
                color: 'var(--text-muted)',
              }}
            />
            <input
              id="input-search-due"
              className="input"
              style={{ paddingLeft: 34 }}
              type="text"
              placeholder="ค้นหา HN, ชื่อผู้ป่วย, DUE ID, วอร์ด..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>

          <select
            id="filter-due-drug"
            className="select"
            style={{ width: 'auto', minWidth: 155 }}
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

          <select
            id="filter-due-status"
            className="select"
            style={{ width: 'auto', minWidth: 145 }}
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
          >
            <option value="ACTIVE">สถานะกรอกทั้งหมด</option>
            <option value="PENDING">รอกรอก / ร่าง</option>
            <option value="OVERDUE">เกินกำหนด</option>
            <option value="FILLED">กรอกแล้ว</option>
            {currentUser.role === 'pharmacist' && (
              <option value="DOSE_ACK">
                รอเภสัชรับทราบขนาดยา ({pendingDoseAckDues.length})
              </option>
            )}
          </select>

          {currentUser.role === 'pharmacist' && (
            <select
              id="filter-due-eval"
              className="select"
              style={{ width: 'auto', minWidth: 145 }}
              value={evalFilter}
              onChange={(e) => setEvalFilter(e.target.value)}
            >
              <option value="ALL">การประเมินทั้งหมด</option>
              <option value="PENDING">รอเภสัชประเมิน</option>
              <option value="EVALUATED">ประเมินแล้ว</option>
            </select>
          )}
        </div>

        {currentUser.role === 'pharmacist' && (
          <button
            id="btn-open-create-due"
            type="button"
            className="btn btn-primary"
            onClick={openCreate}
          >
            <FilePlus2 size={17} />
            สร้างใบ DUE ใหม่
          </button>
        )}
      </div>

      <div className="surface">
        <div className="surface-header">
          <div>
            <strong>รายการใบ DUE ({visibleDues.length} รายการ)</strong>
            <span style={{ marginLeft: 10, fontSize: '0.83rem', color: 'var(--text-muted)' }}>
              {currentUser.role === 'doctor' || currentUser.role === 'approver'
                ? 'แสดงเฉพาะใบที่ระบุชื่อแพทย์ของท่าน'
                : currentUser.role === 'nurse'
                ? 'พยาบาลสามารถเปิดกรอกข้อมูลแทนแพทย์ได้ทุกใบ'
                : 'มุมมองเภสัชกร: จัดการ สร้าง ลงผลเพาะเชื้อ และประเมินทุกใบ'}
            </span>
          </div>
        </div>

        {visibleDues.length === 0 ? (
          <div className="empty-state">
            <strong>ไม่พบรายการใบ DUE ตามเงื่อนไขที่เลือก</strong>
            <p>
              {currentUser.role === 'pharmacist'
                ? 'กดปุ่ม "สร้างใบ DUE ใหม่" ด้านบนเพื่อเริ่มต้นบันทึกการสั่งใช้ยาควบคุม'
                : 'ยังไม่มีรายการใบ DUE ที่ค้างกรอกในขณะนี้'}
            </p>
          </div>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>รหัสใบ DUE</th>
                  <th>ยา</th>
                  <th>ผู้ป่วย (HN)</th>
                  <th>วอร์ด / VN-AN</th>
                  <th>แพทย์เจ้าของใบ</th>
                  <th>วันสั่ง / กำหนดกรอก</th>
                  <th>สถานะกรอก</th>
                  <th>ประเมิน (เภสัช)</th>
                  {currentUser.role === 'pharmacist' && <th style={{ width: 60 }}>จัดการ</th>}
                </tr>
              </thead>
              <tbody>
                {visibleDues.map((d) => {
                  const pt = patientMap.get(d.hn);
                  const doc = userMap.get(d.doctor_id);
                  const needsAck = needsPharmacistDoseAck(d);
                  const initDoseSummary = d.initial_dose_value
                    ? formatRegimenSummary(
                        d.initial_dose_value,
                        d.initial_dose_unit,
                        d.initial_route,
                        d.initial_interval,
                        d.initial_loading_dose
                      )
                    : '';
                  const finalDoseSummary = d.dose_value
                    ? formatRegimenSummary(
                        d.dose_value,
                        d.dose_unit,
                        d.route,
                        d.interval,
                        d.loading_dose
                      )
                    : '';
                  return (
                    <tr key={d.due_id} className="clickable" onClick={() => onSelectDue(d.due_id)}>
                      <td className="mono" style={{ fontWeight: 600, color: 'var(--brand-primary)' }}>
                        {d.due_id}
                      </td>
                      <td>
                        <div style={{ fontWeight: 600 }}>{d.drug}</div>
                        {d.indication_type && (
                          <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                            {d.indication_type}
                          </div>
                        )}
                        {d.dose_decision === 'adjusted' && initDoseSummary && (
                          <div style={{ marginTop: 4, display: 'flex', flexDirection: 'column', gap: 2 }}>
                            <span
                              className={`badge ${needsAck ? 'badge-danger' : 'badge-info'}`}
                              style={{ width: 'fit-content', fontSize: '0.72rem' }}
                            >
                              {needsAck ? 'แพทย์ปรับโดส (รอรับทราบ)' : 'ปรับโดสแล้ว'}
                            </span>
                            <span style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                              {initDoseSummary} → {finalDoseSummary}
                            </span>
                          </div>
                        )}
                        {d.dose_decision === 'confirm_initial' && needsAck && (
                          <div style={{ marginTop: 4 }}>
                            <span className="badge badge-warning" style={{ fontSize: '0.72rem' }}>
                              ยืนยันโดสเดิม ({d.dose_status}) รอรับทราบ
                            </span>
                          </div>
                        )}
                      </td>
                      <td>
                        <div style={{ fontWeight: 600 }}>{pt?.full_name || '-'}</div>
                        <div className="mono" style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                          HN {d.hn}
                        </div>
                      </td>
                      <td>
                        <div>{d.ward || '-'} {d.bed ? `(${d.bed})` : ''}</div>
                        <div className="mono" style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                          {d.vn_an || '-'}
                        </div>
                      </td>
                      <td>{doc?.name || d.doctor_id}</td>
                      <td>
                        <div>{formatThaiDate(d.order_date)}</div>
                        <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                          ครบกำหนด: {formatThaiDate(d.due_date)}
                        </div>
                      </td>
                      <td>{renderFillBadge(d)}</td>
                      <td>
                        {d.eval_status === 'evaluated' ? (
                          <span className="badge badge-success">ประเมินแล้ว</span>
                        ) : (
                          <span className="badge badge-neutral">รอประเมิน</span>
                        )}
                        {d.stop_date && (
                          <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: 3 }}>
                            หยุดยา {formatThaiDate(d.stop_date)}
                          </div>
                        )}
                      </td>
                      {currentUser.role === 'pharmacist' && (
                        <td>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            title="ลบแบบ Soft Delete"
                            onClick={(e) => handleSoftDelete(d, e)}
                          >
                            <Trash2 size={15} color="#b41d38" />
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {showCreateModal && (
        <div className="modal-backdrop" onClick={() => setShowCreateModal(false)}>
          <div
            className="modal-card wide"
            role="dialog"
            aria-modal="true"
            aria-labelledby="create-due-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <h3 id="create-due-title">สร้างใบ DUE ใหม่ (เภสัชกร)</h3>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setShowCreateModal(false)}
                aria-label="ปิด"
              >
                <X size={18} />
              </button>
            </div>
            <form onSubmit={handleSubmitCreate}>
              <div className="modal-body">
                {formError && (
                  <div className="alert alert-danger" role="alert">
                    <AlertCircle size={17} />
                    <span>{formError}</span>
                  </div>
                )}

                {activeDoctors.length === 0 && (
                  <div className="alert alert-warning">
                    <AlertCircle size={17} />
                    <span>
                      ยังไม่มีรายชื่อแพทย์ในแท็บ <strong>Users</strong> กรุณาไปเพิ่มรายชื่อแพทย์ในเมนู
                      &ldquo;จัดการผู้ใช้&rdquo; ก่อนสร้างใบ DUE
                    </span>
                  </div>
                )}

                <div className="form-grid">
                  <div className="field col-12">
                    <label>
                      ยาต้านจุลชีพควบคุม (เลือกได้มากกว่า 1 รายการเพื่อสร้างพร้อมกันใน Visit เดียวกัน){' '}
                      <span className="req-star">*</span>
                    </label>
                    <div className="choice-grid">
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
                              onChange={() => toggleCreateDrug(d.name)}
                            />
                            <span>
                              {d.shortLabel} ({d.abbr})
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </div>

                  {selectedDrugs.length > 0 && (
                    <div className="field col-12">
                      <label>
                        ขนาดยาตามออเดอร์ที่แพทย์สั่ง (ระบุได้ทันที — ไม่บังคับ)
                      </label>
                      <span className="field-hint" style={{ marginTop: -2, marginBottom: 4 }}>
                        เมื่อแพทย์กรอกค่า CrCl ระบบจะนำขนาดยานี้มาคำนวณเทียบเกณฑ์ให้แพทย์ยืนยันหรือปรับขนาดยาอัตโนมัติ
                      </span>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        {selectedDrugs.map((drugName) => {
                          const draft = initialDoses[drugName] || makeDefaultDoseDraft(drugName);
                          return (
                            <div
                              key={drugName}
                              style={{
                                background: 'var(--bg-muted)',
                                border: '1px solid var(--border-subtle)',
                                borderRadius: 'var(--radius-sm)',
                                padding: '10px 12px',
                              }}
                            >
                              <div
                                style={{
                                  fontWeight: 700,
                                  fontSize: '0.86rem',
                                  color: 'var(--brand-primary)',
                                  marginBottom: 8,
                                }}
                              >
                                {drugName}
                              </div>
                              <div className="form-grid" style={{ gap: 8 }}>
                                <div className="field col-4">
                                  <label style={{ fontSize: '0.78rem' }}>ขนาดยาต่อครั้ง</label>
                                  <div style={{ display: 'flex', gap: 6 }}>
                                    <input
                                      className="input"
                                      type="number"
                                      step="any"
                                      min="0"
                                      placeholder="เช่น 1, 500"
                                      value={draft.dose_value}
                                      onChange={(e) =>
                                        updateInitialDose(drugName, { dose_value: e.target.value })
                                      }
                                    />
                                    <select
                                      className="select"
                                      style={{ width: 74, flexShrink: 0 }}
                                      value={draft.dose_unit}
                                      onChange={(e) =>
                                        updateInitialDose(drugName, {
                                          dose_unit: e.target.value as DoseUnit,
                                        })
                                      }
                                    >
                                      <option value="mg">mg</option>
                                      <option value="g">g</option>
                                    </select>
                                  </div>
                                </div>

                                <div className="field col-3">
                                  <label style={{ fontSize: '0.78rem' }}>Route</label>
                                  <select
                                    className="select"
                                    value={draft.route}
                                    onChange={(e) =>
                                      updateInitialDose(drugName, {
                                        route: e.target.value as DrugRoute,
                                      })
                                    }
                                  >
                                    <option value="IV">IV</option>
                                    <option value="PO">PO</option>
                                    <option value="NB">NB</option>
                                  </select>
                                </div>

                                <div className="field col-3">
                                  <label style={{ fontSize: '0.78rem' }}>Interval</label>
                                  <select
                                    className="select"
                                    value={draft.interval}
                                    onChange={(e) =>
                                      updateInitialDose(drugName, { interval: e.target.value })
                                    }
                                  >
                                    <option value="">-- เลือก --</option>
                                    {INTERVAL_OPTIONS.map((o) => (
                                      <option key={o.value} value={o.value}>
                                        {o.value}
                                      </option>
                                    ))}
                                  </select>
                                </div>

                                <div className="field col-2">
                                  <label style={{ fontSize: '0.78rem' }}>Loading</label>
                                  <input
                                    className="input"
                                    type="text"
                                    placeholder="เช่น 1 g"
                                    value={draft.loading_dose}
                                    onChange={(e) =>
                                      updateInitialDose(drugName, {
                                        loading_dose: e.target.value,
                                      })
                                    }
                                  />
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <div className="field col-12">
                    <label htmlFor="create-doctor">
                      แพทย์เจ้าของใบ <span className="req-star">*</span>
                    </label>
                    <select
                      id="create-doctor"
                      className="select"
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
                    <label htmlFor="create-order-date">
                      วันสั่งยา (order_date) <span className="req-star">*</span>
                    </label>
                    <input
                      id="create-order-date"
                      className="input"
                      type="date"
                      value={orderDate}
                      onChange={(e) => handleOrderDateChange(e.target.value)}
                      required
                    />
                    <span className="field-hint">
                      วันที่แพทย์สั่งยาในออเดอร์ (ปรับวันเริ่มยาด้านขวาหากเริ่มฉีดคนละวัน)
                    </span>
                  </div>

                  <div className="field col-6">
                    <label htmlFor="create-start-date">วันเริ่มใช้ยา (start_date)</label>
                    <input
                      id="create-start-date"
                      className="input"
                      type="date"
                      value={startDate}
                      onChange={(e) => setStartDate(e.target.value)}
                    />
                    <span className="field-hint">
                      กำหนดส่งใบ DUE (+3 วัน): <strong>{formatThaiDate(addDays(startDate || orderDate, 3))}</strong> • De-escalate (+6 วัน) • ขอใช้ยาต่อ (วันที่ 8, 14, 21...)
                    </span>
                  </div>

                  <div className="field col-6">
                    <label htmlFor="create-hn">
                      HN (รักษาเลข 0 นำหน้า) <span className="req-star">*</span>
                    </label>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input
                        id="create-hn"
                        className="input mono"
                        type="text"
                        placeholder="เช่น 0012345"
                        value={hn}
                        onChange={(e) => handleHnChange(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && hn.trim()) {
                            e.preventDefault();
                            void lookupPatientFromSheet(hn);
                          }
                        }}
                        onBlur={() => {
                          const key = hn.trim();
                          if (key && key !== lastLookedUpHn && lookupStatus !== 'searching') {
                            void lookupPatientFromSheet(key);
                          }
                        }}
                        required
                      />
                      <button
                        id="btn-lookup-hn"
                        type="button"
                        className="btn btn-sm"
                        onClick={() => void lookupPatientFromSheet(hn)}
                        disabled={!hn.trim() || lookupStatus === 'searching'}
                      >
                        {lookupStatus === 'searching' ? (
                          <Loader2 size={14} className="spin-icon" />
                        ) : (
                          <Search size={14} />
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
                        <span>
                          {matchedPatient?.birth_date
                            ? `พบผู้ป่วย (คำนวณอายุจากวันเกิด ${formatThaiDate(matchedPatient.birth_date)} ให้อัตโนมัติ)`
                            : 'พบผู้ป่วย (เติมชื่อ เพศ อายุ ให้อัตโนมัติแล้ว)'}
                        </span>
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

                  <div className="field col-6">
                    <label htmlFor="create-fullname">
                      ชื่อ-นามสกุลผู้ป่วย <span className="req-star">*</span>
                    </label>
                    <input
                      id="create-fullname"
                      className="input"
                      type="text"
                      placeholder="ชื่อ นามสกุล"
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      required
                    />
                  </div>

                  <div className="field col-4">
                    <label htmlFor="create-sex">เพศ</label>
                    <select
                      id="create-sex"
                      className="select"
                      value={sex}
                      onChange={(e) => setSex(e.target.value)}
                    >
                      <option value="">ไม่ระบุ</option>
                      <option value="ชาย">ชาย</option>
                      <option value="หญิง">หญิง</option>
                    </select>
                  </div>

                  <div className="field col-4">
                    <label htmlFor="create-age">อายุ (ปี)</label>
                    <input
                      id="create-age"
                      className="input"
                      type="number"
                      min="0"
                      max="130"
                      step="1"
                      placeholder="เช่น 65"
                      value={ageYear}
                      onChange={(e) => setAgeYear(e.target.value)}
                    />
                  </div>

                  <div className="field col-4">
                    <label htmlFor="create-vnan">VN / AN</label>
                    <input
                      id="create-vnan"
                      className="input mono"
                      type="text"
                      placeholder="AN หรือ VN"
                      value={vnAn}
                      onChange={(e) => setVnAn(e.target.value)}
                    />
                  </div>

                  <div className="field col-8">
                    <label htmlFor="create-ward">หอผู้ป่วย / แผนก (Ward)</label>
                    <select
                      id="create-ward"
                      className="select"
                      value={ward}
                      onChange={(e) => setWard(e.target.value)}
                    >
                      <option value="">-- เลือกหอผู้ป่วย --</option>
                      {WARD_LIST.map((w) => (
                        <option key={w} value={w}>
                          {w}
                        </option>
                      ))}
                      {ward && !WARD_LIST.includes(ward as (typeof WARD_LIST)[number]) && (
                        <option value={ward}>{ward}</option>
                      )}
                    </select>
                  </div>

                  <div className="field col-4">
                    <label htmlFor="create-bed">เตียง (Bed)</label>
                    <input
                      id="create-bed"
                      className="input"
                      type="text"
                      placeholder="หมายเลขเตียง"
                      value={bed}
                      onChange={(e) => setBed(e.target.value)}
                    />
                  </div>
                </div>
              </div>

              <div className="modal-footer">
                <button
                  type="button"
                  className="btn"
                  onClick={() => setShowCreateModal(false)}
                >
                  ยกเลิก
                </button>
                <button
                  id="btn-submit-create-due"
                  type="submit"
                  className="btn btn-primary"
                  disabled={activeDoctors.length === 0 || selectedDrugs.length === 0}
                >
                  สร้างใบ DUE{selectedDrugs.length > 1 ? ` (${selectedDrugs.length} ใบ)` : ''}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
