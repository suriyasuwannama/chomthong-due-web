import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  Bell,
  CheckCircle2,
  FlaskConical,
  MessageSquare,
  Plus,
  Save,
  Send,
  Stethoscope,
  Trash2,
  X,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  DIALYSIS_OPTIONS,
  DRUG_LIST,
  HOSPITAL_ANTIMICROBIALS,
  INFECTION_SITES,
  INDICATION_TYPE_LABELS,
  INTERVAL_OPTIONS,
  OUTCOME_OPTIONS,
  SPECIMEN_STATUS_OPTIONS,
  SPECIMEN_TYPES,
  WARD_LIST,
} from '../types/due';
import type {
  ConsultRecord,
  CultureRecord,
  DatabaseSnapshot,
  DeEscalateRecord,
  DialysisType,
  DoseDecision,
  DoseUnit,
  DrugName,
  DrugRoute,
  DueRecord,
  EvalResult,
  IndicationOptionRecord,
  IndicationType,
  PendingMutation,
  UserRecord,
} from '../types/due';
import {
  appendSheetRows,
  batchUpdateRanges,
  serializeConsult,
  serializeContinuation,
  serializeCulture,
  serializeDeEscalate,
  serializeDue,
  updateSheetRow,
} from '../services/sheetsDb';
import {
  addDays,
  computeCrCl,
  computeDailyDoseMg,
  computeDaysOfUse,
  defaultEvalDoseFromStatus,
  defaultEvalIndication,
  evaluateDoseAgainstRules,
  findSubFormsToCancelOnStop,
  formatRegimenSummary,
  formatThaiDate,
  generateDueId,
  generateNextId,
  getContinuationDayNumber,
  hasInitialDose,
  isDoseModifiedFromInitial,
  isFilledLate,
  isOverdue,
  nowBkkIso,
  supportsDeEscalate,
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

interface OrganismEntryDraft {
  uid: string;
  organismName: string;
  orgSearch: string;
  susceptibleDrugs: string[];
  resistantDrugs: string[];
  drugSearch: string;
  note: string;
}

function makeEmptyOrganismDraft(): OrganismEntryDraft {
  return {
    uid: `org-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    organismName: '',
    orgSearch: '',
    susceptibleDrugs: [],
    resistantDrugs: [],
    drugSearch: '',
    note: '',
  };
}

function findAllVisitSiblings(due: DueRecord, allDues: DueRecord[]): DueRecord[] {
  return allDues
    .filter((d) => {
      if (d.due_id === due.due_id || d.fill_status === 'deleted') return false;
      if (d.hn !== due.hn) return false;
      if (due.vn_an && d.vn_an) return d.vn_an === due.vn_an;
      return d.order_date === due.order_date;
    })
    .sort((a, b) => (a.order_date || '').localeCompare(b.order_date || '') || a.due_id.localeCompare(b.due_id));
}

function findPrefillSource(due: DueRecord, siblings: DueRecord[]): DueRecord | null {
  if (due.fill_status !== 'pending') return null;
  const candidates = siblings
    .filter(
      (s) =>
        s.fill_status === 'filled' ||
        s.fill_status === 'draft' ||
        Boolean(s.weight_kg || s.crcl_ml_min || s.diagnosis || s.infection_site.length > 0)
    )
    .sort((a, b) => (b.filled_at || b.updated_at || '').localeCompare(a.filled_at || a.updated_at || ''));
  return candidates[0] || null;
}

function buildInitialDueForm(due: DueRecord, source: DueRecord | null): DueRecord {
  if (!source) return due;
  return {
    ...due,
    age_year: due.age_year || source.age_year,
    ward: due.ward || source.ward,
    bed: due.bed || source.bed,
    allergy: due.allergy || source.allergy,
    comorbidity: due.comorbidity || source.comorbidity,
    weight_kg: due.weight_kg || source.weight_kg,
    height_cm: due.height_cm || source.height_cm,
    scr_mg_dl: due.scr_mg_dl || source.scr_mg_dl,
    crcl_ml_min: due.crcl_ml_min || source.crcl_ml_min,
    dialysis: due.dialysis && due.dialysis !== 'none' ? due.dialysis : source.dialysis,
    aki_status: due.aki_status || source.aki_status,
    diagnosis: due.diagnosis || source.diagnosis,
    specimen_status: due.specimen_status || source.specimen_status,
    infection_site:
      due.infection_site.length > 0
        ? due.infection_site
        : due.drug === 'Ertapenem'
        ? source.infection_site.filter((s) => s !== 'CNS')
        : [...source.infection_site],
  };
}

interface DueDetailFormProps {
  due: DueRecord;
  db: DatabaseSnapshot;
  currentUser: UserRecord;
  onBack: () => void;
  onSelectDue: (dueId: string) => void;
  onRequestMutation: (mutation: PendingMutation) => void;
}

export function DueDetailForm({
  due,
  db,
  currentUser,
  onBack,
  onSelectDue,
  onRequestMutation,
}: DueDetailFormProps) {
  const allVisitSiblings = useMemo(
    () => findAllVisitSiblings(due, db.dues),
    [due, db.dues]
  );

  const visitSiblings = useMemo(
    () =>
      currentUser.role === 'doctor' || currentUser.role === 'approver'
        ? allVisitSiblings.filter((s) => s.doctor_id === currentUser.user_id)
        : allVisitSiblings,
    [allVisitSiblings, currentUser]
  );

  const prefillSource = useMemo(
    () => findPrefillSource(due, allVisitSiblings),
    [due, allVisitSiblings]
  );

  const [form, setForm] = useState<DueRecord>(() =>
    buildInitialDueForm(due, prefillSource)
  );
  const [validationError, setValidationError] = useState('');
  const [parentHintId, setParentHintId] = useState<string | null>(null);

  // Add another drug in same Visit modal (Pharmacist)
  const [showAddVisitModal, setShowAddVisitModal] = useState(false);
  const [addVisitDrugs, setAddVisitDrugs] = useState<DrugName[]>([]);
  const [addVisitDoses, setAddVisitDoses] = useState<Partial<Record<DrugName, InitialDoseDraft>>>({});
  const [addVisitOrderDate, setAddVisitOrderDate] = useState(todayBkk());
  const [addVisitStartDate, setAddVisitStartDate] = useState(todayBkk());
  const [addVisitError, setAddVisitError] = useState('');

  // Culture entry state (Pharmacist — supports multiple organisms, each with S / R drugs)
  const [specimenType, setSpecimenType] = useState<string>('Blood (H/C)');
  const [specimenOther, setSpecimenOther] = useState('');
  const [organismEntries, setOrganismEntries] = useState<OrganismEntryDraft[]>([
    makeEmptyOrganismDraft(),
  ]);
  const [cultureError, setCultureError] = useState('');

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

  // Share cultures across all DUE forms in the same Visit (HN + VN/AN)
  const visitCultures = useMemo(() => {
    const visitDueIds = new Set([due.due_id, ...allVisitSiblings.map((s) => s.due_id)]);
    return db.cultures.filter((c) => visitDueIds.has(c.due_id));
  }, [db.cultures, due.due_id, allVisitSiblings]);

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

  // Group currentTypeOptions into parent headings + their sub-items
  const indicationGroups = useMemo(() => {
    const parents = currentTypeOptions.filter((o) => !o.parent_id);
    const byParent = new Map<string, IndicationOptionRecord[]>();
    for (const opt of currentTypeOptions) {
      if (opt.parent_id) {
        const arr = byParent.get(opt.parent_id) || [];
        arr.push(opt);
        byParent.set(opt.parent_id, arr);
      }
    }
    return parents.map((parent) => ({
      parent,
      children: byParent.get(parent.option_id) || [],
    }));
  }, [currentTypeOptions]);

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

  // Live dose evaluation preview (active/final dose)
  const doseEval = useMemo(
    () => evaluateDoseAgainstRules(form, db.doseRules, db.indicationOptions),
    [form, db.doseRules, db.indicationOptions]
  );

  // Initial ordered dose evaluation (when pharmacist pre-entered ordered dose at creation)
  const initialDosePresent = hasInitialDose(form);
  const initialDoseEval = useMemo(() => {
    if (!initialDosePresent) return null;
    return evaluateDoseAgainstRules(
      {
        ...form,
        dose_value: form.initial_dose_value,
        dose_unit: form.initial_dose_unit,
        route: form.initial_route,
        interval: form.initial_interval,
        loading_dose: form.initial_loading_dose,
      },
      db.doseRules,
      db.indicationOptions
    );
  }, [initialDosePresent, form, db.doseRules, db.indicationOptions]);

  const doseModifiedFromInitial = isDoseModifiedFromInitial(form);

  const handleDoseFieldChange = (
    patch: Partial<Pick<DueRecord, 'dose_value' | 'dose_unit' | 'route' | 'interval' | 'loading_dose'>>
  ) => {
    setForm((prev) => {
      const next: DueRecord = { ...prev, ...patch };
      if (hasInitialDose(next)) {
        if (isDoseModifiedFromInitial(next)) {
          next.dose_decision = 'adjusted';
        } else if (next.dose_decision === 'adjusted') {
          next.dose_decision = 'confirm_initial';
        }
      }
      return next;
    });
  };

  const handleSelectDoseDecision = (decision: Exclude<DoseDecision, ''>) => {
    setForm((prev) => {
      if (decision === 'confirm_initial' && hasInitialDose(prev)) {
        return {
          ...prev,
          dose_decision: 'confirm_initial',
          dose_value: prev.initial_dose_value,
          dose_unit: prev.initial_dose_unit,
          route: prev.initial_route,
          interval: prev.initial_interval,
          loading_dose: prev.initial_loading_dose,
        };
      }
      return {
        ...prev,
        dose_decision: decision,
      };
    });
  };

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
        db.continuations,
        { startDate: form.start_date || form.order_date }
      ),
    [due.due_id, form.stop_date, form.start_date, form.order_date, db.deEscalates, db.continuations]
  );

  const activeOrganisms = useMemo(
    () => db.organisms.filter((o) => o.active),
    [db.organisms]
  );

  const canFillDoctorSection =
    currentUser.role === 'pharmacist' ||
    currentUser.role === 'nurse' ||
    ((currentUser.role === 'doctor' || currentUser.role === 'approver') &&
      due.doctor_id === currentUser.user_id);

  const isPharmacist = currentUser.role === 'pharmacist';

  // Automatic CrCl calculation (Cockcroft-Gault with IBW/AdjBW or Bedside Schwartz for ped)
  const autoCrCl = useMemo(
    () =>
      computeCrCl({
        ageStr: form.age_year,
        sex: patient?.sex || '',
        weightStr: form.weight_kg,
        heightStr: form.height_cm,
        scrStr: form.scr_mg_dl,
      }),
    [form.age_year, patient?.sex, form.weight_kg, form.height_cm, form.scr_mg_dl]
  );

  const handleRenalInputChange = (
    patch: Partial<Pick<DueRecord, 'age_year' | 'weight_kg' | 'height_cm' | 'scr_mg_dl'>>
  ) => {
    setForm((prev) => {
      const next: DueRecord = { ...prev, ...patch };
      const calc = computeCrCl({
        ageStr: next.age_year,
        sex: patient?.sex || '',
        weightStr: next.weight_kg,
        heightStr: next.height_cm,
        scrStr: next.scr_mg_dl,
      });
      if (calc) {
        next.crcl_ml_min = String(calc.crcl);
      }
      return next;
    });
  };

  // Pharmacist Note / Consult 2-way state
  const activePharmacists = useMemo(
    () => db.users.filter((u) => u.active && u.role === 'pharmacist'),
    [db.users]
  );
  const activeDoctorsAndApprovers = useMemo(
    () => db.users.filter((u) => u.active && (u.role === 'doctor' || u.role === 'approver')),
    [db.users]
  );
  const dueConsults = useMemo(
    () =>
      db.consults
        .filter((c) => c.due_id === due.due_id)
        .sort((a, b) => (b.created_at || '').localeCompare(a.created_at || '')),
    [db.consults, due.due_id]
  );
  const [consultPharmacistId, setConsultPharmacistId] = useState(
    currentUser.role === 'pharmacist' ? currentUser.user_id : activePharmacists[0]?.user_id || ''
  );
  const [consultDoctorId, setConsultDoctorId] = useState(due.doctor_id);
  const [consultMessage, setConsultMessage] = useState('');
  const [consultError, setConsultError] = useState('');
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});

  const handleCreateConsult = (e: React.FormEvent) => {
    e.preventDefault();
    setConsultError('');
    if (!consultPharmacistId || !consultDoctorId || !consultMessage.trim()) {
      setConsultError('กรุณาเลือกเภสัชกร แพทย์ผู้รับ และกรอกข้อความสอบถาม/ข้อเสนอแนะ');
      return;
    }
    const now = nowBkkIso();
    const consultId = generateNextId(
      'CNS',
      db.consults.map((c) => c.consult_id)
    );
    const newConsult: ConsultRecord = {
      consult_id: consultId,
      due_id: due.due_id,
      hn: due.hn,
      pharmacist_id: consultPharmacistId,
      doctor_id: consultDoctorId,
      message: consultMessage.trim(),
      status: 'open',
      doctor_reply: '',
      replied_by: '',
      replied_at: '',
      created_at: now,
      updated_at: now,
    };
    const pharmName = db.users.find((u) => u.user_id === consultPharmacistId)?.name || consultPharmacistId;
    const docName = db.users.find((u) => u.user_id === consultDoctorId)?.name || consultDoctorId;

    onRequestMutation({
      title: 'ยืนยันส่ง Pharmacist Note / Consult ถึงแพทย์',
      actionDescription: `ส่ง Consult (${consultId}) จาก ${pharmName} ถึง ${docName} สำหรับใบ DUE ${due.due_id} (${due.drug})`,
      targetSheet: 'Consults',
      affectedCount: 1,
      detailLines: [`ข้อความ: ${consultMessage.trim()}`],
      execute: async () => {
        await appendSheetRows('Consults', [serializeConsult(newConsult)]);
        setConsultMessage('');
        setConsultError('');
      },
    });
  };

  const handleReplyConsult = (c: ConsultRecord) => {
    const replyText = (replyDrafts[c.consult_id] ?? c.doctor_reply).trim();
    if (!replyText) return;
    const now = nowBkkIso();
    const updated: ConsultRecord = {
      ...c,
      status: 'replied',
      doctor_reply: replyText,
      replied_by: currentUser.user_id,
      replied_at: now,
      updated_at: now,
    };
    onRequestMutation({
      title: 'ยืนยันส่งคำตอบกลับ Consult เภสัชกร',
      actionDescription: `ตอบกลับ Consult ${c.consult_id} (DUE ${due.due_id} — ${due.drug}) โดย ${currentUser.name}`,
      targetSheet: `Consults (${c.consult_id})`,
      affectedCount: 1,
      detailLines: [`คำตอบแพทย์: ${replyText}`],
      execute: async () => {
        await updateSheetRow('Consults', c.consult_id, serializeConsult(updated));
        setReplyDrafts((prev) => {
          const copy = { ...prev };
          delete copy[c.consult_id];
          return copy;
        });
      },
    });
  };

  const handleResolveConsult = (c: ConsultRecord) => {
    const now = nowBkkIso();
    const updated: ConsultRecord = {
      ...c,
      status: 'resolved',
      updated_at: now,
    };
    onRequestMutation({
      title: 'ยืนยันรับทราบและปิด Consult',
      actionDescription: `เปลี่ยนสถานะ Consult ${c.consult_id} เป็น "ปิดเคสแล้ว (resolved)"`,
      targetSheet: `Consults (${c.consult_id})`,
      affectedCount: 1,
      execute: async () => {
        await updateSheetRow('Consults', c.consult_id, serializeConsult(updated));
      },
    });
  };

  const toggleSite = (site: string) => {
    setForm((prev) => ({
      ...prev,
      infection_site: prev.infection_site.includes(site)
        ? prev.infection_site.filter((s) => s !== site)
        : [...prev.infection_site, site],
    }));
  };

  const toggleLrtiParent = () => {
    setForm((prev) => {
      const hasLrti =
        prev.infection_site.includes('LRTI') ||
        prev.infection_site.includes('Nosocomial') ||
        prev.infection_site.includes('CAP');
      if (hasLrti) {
        return {
          ...prev,
          infection_site: prev.infection_site.filter(
            (s) => s !== 'LRTI' && s !== 'Nosocomial' && s !== 'CAP'
          ),
        };
      }
      return {
        ...prev,
        infection_site: [...prev.infection_site, 'LRTI'],
      };
    });
  };

  const toggleLrtiSubSite = (sub: 'Nosocomial' | 'CAP') => {
    setForm((prev) => {
      const next = new Set(prev.infection_site);
      if (next.has(sub)) {
        next.delete(sub);
      } else {
        next.add(sub);
        next.add('LRTI');
      }
      return { ...prev, infection_site: Array.from(next) };
    });
  };

  const toggleStandaloneIndication = (optionId: string) => {
    setParentHintId(null);
    setForm((prev) => ({
      ...prev,
      indications: prev.indications.includes(optionId)
        ? prev.indications.filter((id) => id !== optionId)
        : [...prev.indications, optionId],
    }));
  };

  /**
   * Toggle a sub-item under a parent heading:
   * - Multiple sub-items can be selected.
   * - Whenever >= 1 sub-item is selected, the parent heading is automatically checked.
   * - When all sub-items under that parent are unchecked, the parent heading is automatically unchecked.
   */
  const toggleChildIndication = (parentId: string, childId: string, allChildIds: string[]) => {
    setParentHintId(null);
    setForm((prev) => {
      const next = new Set(prev.indications);
      if (next.has(childId)) {
        next.delete(childId);
      } else {
        next.add(childId);
      }
      const anyChildChecked = allChildIds.some((cid) => next.has(cid));
      if (anyChildChecked) {
        next.add(parentId);
      } else {
        next.delete(parentId);
      }
      return { ...prev, indications: Array.from(next) };
    });
  };

  /** Clicking a parent that has sub-items: if already checked, clears parent+children; if unchecked, prompts user to pick sub-items */
  const handleParentWithChildrenClick = (parentId: string, allChildIds: string[]) => {
    const anyChildChecked = allChildIds.some((cid) => form.indications.includes(cid));
    if (anyChildChecked || form.indications.includes(parentId)) {
      setParentHintId(null);
      setForm((prev) => ({
        ...prev,
        indications: prev.indications.filter(
          (id) => id !== parentId && !allChildIds.includes(id)
        ),
      }));
    } else {
      setParentHintId(parentId);
    }
  };

  const updateOrganismEntry = (
    uid: string,
    updater: (prev: OrganismEntryDraft) => OrganismEntryDraft
  ) => {
    setOrganismEntries((list) => list.map((e) => (e.uid === uid ? updater(e) : e)));
  };

  const toggleDrugSR = (uid: string, drugName: string, mode: 'S' | 'R') => {
    updateOrganismEntry(uid, (entry) => {
      const sSet = new Set(entry.susceptibleDrugs);
      const rSet = new Set(entry.resistantDrugs);
      if (mode === 'S') {
        if (sSet.has(drugName)) {
          sSet.delete(drugName);
        } else {
          sSet.add(drugName);
          rSet.delete(drugName);
        }
      } else {
        if (rSet.has(drugName)) {
          rSet.delete(drugName);
        } else {
          rSet.add(drugName);
          sSet.delete(drugName);
        }
      }
      return {
        ...entry,
        susceptibleDrugs: Array.from(sSet),
        resistantDrugs: Array.from(rSet),
      };
    });
  };

  const handleSaveClinical = (submitMode: 'draft' | 'filled') => {
    setValidationError('');

    let resolvedDecision: DoseDecision = form.dose_decision;
    if (initialDosePresent) {
      if (doseModifiedFromInitial) {
        resolvedDecision = 'adjusted';
      } else if (form.dose_decision === 'confirm_initial') {
        resolvedDecision = 'confirm_initial';
      } else if (
        submitMode === 'filled' &&
        initialDoseEval &&
        (initialDoseEval.doseStatus === 'สูงไป' || initialDoseEval.doseStatus === 'ต่ำไป')
      ) {
        if (form.dose_decision === 'adjusted') {
          setValidationError(
            'ท่านเลือก "ปรับเปลี่ยนขนาดยา" กรุณาแก้ไขขนาดยา/ความถี่ด้านล่างให้ต่างจากขนาดเดิม หรือเลือก "ยืนยันใช้ขนาดยาเดิม"'
          );
          return;
        }
        setValidationError(
          `ขนาดยาเดิมตามออเดอร์คำนวณได้ว่า "${initialDoseEval.doseStatus}" กรุณาเลือกว่าจะ "ยืนยันใช้ขนาดยาเดิม" หรือ "ปรับเปลี่ยนขนาดยา" ก่อนส่งใบ DUE`
        );
        return;
      } else if (submitMode === 'filled') {
        if (form.dose_decision === 'adjusted') {
          setValidationError(
            'ท่านเลือก "ปรับเปลี่ยนขนาดยา" กรุณาแก้ไขขนาดยา/ความถี่ด้านล่างให้ต่างจากขนาดเดิม หรือเลือก "ยืนยันใช้ขนาดยาเดิม"'
          );
          return;
        }
        resolvedDecision = 'confirm_initial';
      }
    }

    if (submitMode === 'filled') {
      const missing: string[] = [];
      if (!form.age_year.trim()) missing.push('อายุ (ปี)');
      if (!form.weight_kg.trim()) missing.push('น้ำหนัก (kg)');
      if (!form.crcl_ml_min.trim() && !(form.aki_status && form.dialysis === 'none')) {
        missing.push('CrCl (ml/min)');
      }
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

    // If doctor modified dose or decision compared to saved record, clear old pharmacist acknowledgement so pharmacist gets notified again
    const doseOrDecisionChanged =
      form.dose_value !== due.dose_value ||
      form.dose_unit !== due.dose_unit ||
      form.route !== due.route ||
      form.interval !== due.interval ||
      form.loading_dose !== due.loading_dose ||
      resolvedDecision !== due.dose_decision;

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
      initial_daily_dose_mg:
        initialDosePresent && initialDoseEval?.dailyDoseMg !== null && initialDoseEval?.dailyDoseMg !== undefined
          ? String(initialDoseEval.dailyDoseMg)
          : form.initial_daily_dose_mg,
      initial_dose_status:
        initialDosePresent && initialDoseEval?.doseStatus
          ? initialDoseEval.doseStatus
          : form.initial_dose_status,
      dose_decision: resolvedDecision,
      dose_decision_note: (form.dose_decision_note || '').trim(),
      dose_ack_by: doseOrDecisionChanged ? '' : form.dose_ack_by,
      dose_ack_at: doseOrDecisionChanged ? '' : form.dose_ack_at,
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

    const initSummary = initialDosePresent
      ? formatRegimenSummary(
          form.initial_dose_value,
          form.initial_dose_unit,
          form.initial_route,
          form.initial_interval,
          form.initial_loading_dose
        )
      : '';
    const finalSummary = formatRegimenSummary(
      form.dose_value,
      form.dose_unit,
      form.route,
      form.interval,
      form.loading_dose
    );

    onRequestMutation({
      title: submitMode === 'filled' ? 'ยืนยันส่งใบ DUE' : 'ยืนยันบันทึกร่างใบ DUE',
      actionDescription:
        submitMode === 'filled'
          ? `ส่งข้อมูลใบ DUE ${due.due_id} (${form.drug} — HN ${due.hn}) บันทึกผู้กรอกจริงคือ ${currentUser.name}`
          : `บันทึกร่างใบ DUE ${due.due_id} ลง Google Sheets`,
      targetSheet: newDeEsc ? `DUE (${due.due_id}), DeEscalate` : `DUE (${due.due_id})`,
      affectedCount: newDeEsc ? 2 : 1,
      detailLines: [
        ...(initialDosePresent && resolvedDecision === 'adjusted'
          ? [
              `แพทย์ปรับเปลี่ยนขนาดยา: เดิม ${initSummary} → ใหม่ ${finalSummary} (ระบบจะแจ้งเตือนเภสัชกร)`,
            ]
          : initialDosePresent && resolvedDecision === 'confirm_initial'
          ? [
              `แพทย์ยืนยันใช้ขนาดยาเดิม: ${initSummary} (${doseEval.doseStatus || 'รอตรวจสอบ'})`,
            ]
          : []),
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

  const handleAcknowledgeDose = () => {
    const now = nowBkkIso();
    const updatedDue: DueRecord = {
      ...due,
      dose_ack_by: currentUser.user_id,
      dose_ack_at: now,
      updated_by: currentUser.user_id,
      updated_at: now,
    };
    const initSummary = formatRegimenSummary(
      due.initial_dose_value,
      due.initial_dose_unit,
      due.initial_route,
      due.initial_interval,
      due.initial_loading_dose
    );
    const finalSummary = formatRegimenSummary(
      due.dose_value,
      due.dose_unit,
      due.route,
      due.interval,
      due.loading_dose
    );
    onRequestMutation({
      title: 'ยืนยันรับทราบการปรับ / ยืนยันขนาดยา (เภสัชกร)',
      actionDescription: `เภสัชกร (${currentUser.name}) รับทราบคำสั่งขนาดยาใบ DUE ${due.due_id} (${due.drug} — HN ${due.hn}) เพื่อนำไปปรับจ่ายยาเรียบร้อยแล้ว`,
      targetSheet: `DUE (${due.due_id})`,
      affectedCount: 1,
      detailLines: [
        due.dose_decision === 'adjusted'
          ? `ปรับขนาดยา: เดิม ${initSummary} → ใหม่ ${finalSummary}`
          : `แพทย์ยืนยันขนาดยาเดิม: ${finalSummary} (${due.dose_status || '-'})`,
        ...(due.dose_decision_note ? [`หมายเหตุแพทย์: ${due.dose_decision_note}`] : []),
      ],
      execute: async () => {
        await updateSheetRow('DUE', due.due_id, serializeDue(updatedDue));
      },
    });
  };

  const handleAddCulture = (e: React.FormEvent) => {
    e.preventDefault();
    setCultureError('');
    if (!specimenType) return;

    const missingOrg = organismEntries.some((entry) => !entry.organismName.trim());
    if (missingOrg) {
      setCultureError('กรุณาเลือกชื่อเชื้อให้ครบทุกช่อง (หากไม่พบเชื้อให้เลือก "No growth")');
      return;
    }

    const now = nowBkkIso();
    const existingIds = db.cultures.map((c) => c.culture_id);
    const newCultures: CultureRecord[] = [];

    for (const entry of organismEntries) {
      const cultureId = generateNextId('CUL', [
        ...existingIds,
        ...newCultures.map((c) => c.culture_id),
      ]);
      newCultures.push({
        culture_id: cultureId,
        due_id: due.due_id,
        specimen_type: specimenType,
        specimen_other: specimenType === 'อื่นๆ' ? specimenOther.trim() : '',
        organisms: [entry.organismName.trim()],
        susceptibility_note: entry.note.trim(),
        entered_by: currentUser.user_id,
        entered_date: now.slice(0, 10),
        susceptible_drugs: entry.susceptibleDrugs,
        resistant_drugs: entry.resistantDrugs,
      });
    }

    onRequestMutation({
      title: 'ยืนยันเพิ่มผลเพาะเชื้อ',
      actionDescription: `บันทึกผลเพาะเชื้อ (${specimenType}) จำนวน ${newCultures.length} เชื้อ สำหรับใบ DUE ${due.due_id}`,
      targetSheet: 'Cultures',
      affectedCount: newCultures.length,
      detailLines: newCultures.map((c) => {
        const sText = c.susceptible_drugs.length > 0 ? ` | ไว (S): ${c.susceptible_drugs.join(', ')}` : '';
        const rText = c.resistant_drugs.length > 0 ? ` | ดื้อ (R): ${c.resistant_drugs.join(', ')}` : '';
        return `${c.organisms.join(', ')}${sText}${rText}`;
      }),
      execute: async () => {
        await appendSheetRows('Cultures', newCultures.map(serializeCulture));
        setOrganismEntries([makeEmptyOrganismDraft()]);
        setSpecimenOther('');
        setCultureError('');
      },
    });
  };

  const buildStartDateCascadeUpdates = (newStartDate: string, now: string) => {
    const newDeEscDue = addDays(newStartDate, 6);
    const deEscUpdates: Array<{
      tabName: 'DeEscalate' | 'Continuation';
      keyValue: string;
      rowValues: string[];
    }> = db.deEscalates
      .filter(
        (d) =>
          d.due_id === due.due_id &&
          (d.status === 'pending' || d.status === 'draft') &&
          d.due_date !== newDeEscDue
      )
      .map((de) => ({
        tabName: 'DeEscalate' as const,
        keyValue: de.deesc_id,
        rowValues: serializeDeEscalate({
          ...de,
          due_date: newDeEscDue,
          updated_by: currentUser.user_id,
          updated_at: now,
        }),
      }));

    const contUpdates: Array<{
      tabName: 'DeEscalate' | 'Continuation';
      keyValue: string;
      rowValues: string[];
    }> = db.continuations
      .filter((ct) => ct.due_id === due.due_id && (ct.status === 'pending' || ct.status === 'draft'))
      .reduce<Array<{ tabName: 'DeEscalate' | 'Continuation'; keyValue: string; rowValues: string[] }>>(
        (acc, ct) => {
          const newContDue = addDays(newStartDate, getContinuationDayNumber(ct.round_no));
          if (ct.due_date !== newContDue) {
            acc.push({
              tabName: 'Continuation' as const,
              keyValue: ct.cont_id,
              rowValues: serializeContinuation({
                ...ct,
                due_date: newContDue,
                updated_by: currentUser.user_id,
                updated_at: now,
              }),
            });
          }
          return acc;
        },
        []
      );

    return { deEscUpdates, contUpdates };
  };

  const handleSaveStartDate = () => {
    const newStart = (form.start_date || '').trim();
    if (!newStart) return;
    const now = nowBkkIso();
    const newDueDate = addDays(newStart, 3);
    const updatedDue: DueRecord = {
      ...due,
      start_date: newStart,
      due_date: newDueDate,
      days_of_use: computeDaysOfUse(newStart, form.stop_date || due.stop_date),
      updated_by: currentUser.user_id,
      updated_at: now,
    };
    const { deEscUpdates, contUpdates } = buildStartDateCascadeUpdates(newStart, now);
    const updates: Array<{
      tabName: 'DUE' | 'DeEscalate' | 'Continuation';
      keyValue: string;
      rowValues: string[];
    }> = [
      { tabName: 'DUE', keyValue: due.due_id, rowValues: serializeDue(updatedDue) },
      ...deEscUpdates,
      ...contUpdates,
    ];

    const targetTabs = ['DUE'];
    if (deEscUpdates.length > 0) targetTabs.push('DeEscalate');
    if (contUpdates.length > 0) targetTabs.push('Continuation');

    onRequestMutation({
      title: 'ยืนยันแก้ไขวันเริ่มใช้ยา (start_date)',
      actionDescription: `เปลี่ยนวันเริ่มใช้ยาของใบ DUE ${due.due_id} (${due.drug}) เป็นวันที่ ${formatThaiDate(newStart)}`,
      targetSheet: targetTabs.length > 1 ? targetTabs.join(', ') : `DUE (${due.due_id})`,
      affectedCount: updates.length,
      detailLines: [
        `อัปเดตวันครบกำหนดใบ DUE (+3 วัน) เป็น ${formatThaiDate(newDueDate)}`,
        ...(updatedDue.days_of_use ? [`คำนวณระยะเวลาใช้ยาใหม่: ${updatedDue.days_of_use} วัน`] : []),
        ...(deEscUpdates.length > 0
          ? [`อัปเดตวันครบกำหนดใบ De-escalate (+6 วัน) เป็น ${formatThaiDate(addDays(newStart, 6))}`]
          : []),
        ...(contUpdates.length > 0
          ? [`อัปเดตวันครบกำหนดใบขอใช้ยาต่อเนื่อง ${contUpdates.length} รอบ ตามวันเริ่มยาใหม่`]
          : []),
      ],
      execute: async () => {
        await batchUpdateRanges(updates);
      },
    });
  };

  const handleAddSiblingDues = (e: React.FormEvent) => {
    e.preventDefault();
    setAddVisitError('');
    if (addVisitDrugs.length === 0 || !addVisitOrderDate) return;

    for (const drugName of addVisitDrugs) {
      const draft = addVisitDoses[drugName];
      const hasVal = Boolean(draft?.dose_value?.trim());
      const hasIntv = Boolean(draft?.interval?.trim());
      if (hasVal !== hasIntv) {
        setAddVisitError(
          `ยา ${drugName}: หากระบุขนาดยาตามออเดอร์ กรุณากรอกทั้ง "ขนาดยาต่อครั้ง" และ "ความถี่ (Interval)" ให้ครบ`
        );
        return;
      }
    }

    const now = nowBkkIso();
    const effectiveStart = addVisitStartDate || addVisitOrderDate;
    const dueDate = addDays(effectiveStart, 3);
    const newDues: DueRecord[] = [];

    for (const drugName of addVisitDrugs) {
      const dueId = generateDueId(addVisitOrderDate, drugName, [...db.dues, ...newDues]);
      const dDef = DRUG_LIST.find((d) => d.name === drugName);
      const draft = addVisitDoses[drugName] || makeDefaultDoseDraft(drugName);
      const initVal = draft.dose_value.trim();
      const initIntv = draft.interval.trim();
      const hasInit = Boolean(initVal && initIntv);
      const initUnit: DoseUnit = draft.dose_unit || dDef?.defaultUnit || 'mg';
      const initRoute: DrugRoute = draft.route || 'IV';
      const initLd = draft.loading_dose.trim();
      const initDaily = hasInit ? computeDailyDoseMg(initVal, initUnit, initIntv) : null;

      newDues.push({
        due_id: dueId,
        order_date: addVisitOrderDate,
        start_date: addVisitStartDate || addVisitOrderDate,
        drug: drugName,
        hn: due.hn,
        vn_an: due.vn_an,
        doctor_id: due.doctor_id,
        due_date: dueDate,
        age_year: form.age_year,
        ward: form.ward,
        bed: form.bed,
        allergy: form.allergy,
        comorbidity: form.comorbidity,
        weight_kg: form.weight_kg,
        height_cm: form.height_cm,
        scr_mg_dl: form.scr_mg_dl,
        crcl_ml_min: form.crcl_ml_min,
        dialysis: form.dialysis,
        diagnosis: form.diagnosis,
        specimen_status: form.specimen_status,
        infection_site:
          drugName === 'Ertapenem'
            ? form.infection_site.filter((s) => s !== 'CNS')
            : [...form.infection_site],
        indication_type: dDef?.allowedTypes.length === 1 ? dDef.allowedTypes[0] : '',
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
        aki_status: form.aki_status,
      });
    }

    onRequestMutation({
      title: `ยืนยันเพิ่มใบ DUE ใน Visit เดียวกัน (${newDues.length} ใบ)`,
      actionDescription: `สร้างใบ DUE เพิ่มสำหรับผู้ป่วย HN ${due.hn} (${patient?.full_name || '-'}) VN/AN ${due.vn_an || '-'} ยา: ${addVisitDrugs.join(', ')}`,
      targetSheet: 'DUE',
      affectedCount: newDues.length,
      detailLines: [
        ...newDues.map((d) => {
          const doseText = d.initial_dose_value
            ? ` • ออเดอร์เดิม: ${formatRegimenSummary(d.initial_dose_value, d.initial_dose_unit, d.initial_route, d.initial_interval, d.initial_loading_dose)}`
            : '';
          return `${d.due_id} — ${d.drug}${doseText} (ครบกำหนด ${formatThaiDate(dueDate)})`;
        }),
        'Prefill ข้อมูลผู้ป่วยและข้อมูลคลินิก (น้ำหนัก ส่วนสูง ค่าไต วอร์ด แพ้ยา โรคประจำตัว Diagnosis ตำแหน่งติดเชื้อ) ให้เรียบร้อย สามารถแก้ไขได้',
      ],
      execute: async () => {
        await appendSheetRows('DUE', newDues.map(serializeDue));
        setShowAddVisitModal(false);
        setAddVisitDrugs([]);
        setAddVisitDoses({});
        setAddVisitError('');
      },
    });
  };

  const handleSavePharmacistEval = () => {
    const now = nowBkkIso();
    const today = todayBkk();

    const evaluatedComplete = Boolean(
      form.eval_indication || form.eval_dose || form.eval_duration
    );

    const startWasModified =
      Boolean(form.start_date) && form.start_date !== (due.start_date || due.order_date);

    const updatedDue: DueRecord = {
      ...form,
      due_date: startWasModified ? addDays(form.start_date, 3) : form.due_date,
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

    const canceledDeEscIds = new Set<string>();
    for (const de of subFormsToCancel.deEscalatesToCancel) {
      canceledDeEscIds.add(de.deesc_id);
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
    const canceledContIds = new Set<string>();
    for (const ct of subFormsToCancel.continuationsToCancel) {
      canceledContIds.add(ct.cont_id);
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
    // Also sync start_date -> DeEscalate & Continuation due_date if start_date was modified and sub-forms weren't canceled
    if (startWasModified) {
      const { deEscUpdates, contUpdates } = buildStartDateCascadeUpdates(form.start_date, now);
      for (const u of deEscUpdates) {
        if (!canceledDeEscIds.has(u.keyValue)) {
          cascadeUpdates.push(u);
        }
      }
      for (const u of contUpdates) {
        if (!canceledContIds.has(u.keyValue)) {
          cascadeUpdates.push(u);
        }
      }
    }

    const cancelCount =
      subFormsToCancel.deEscalatesToCancel.length +
      subFormsToCancel.continuationsToCancel.length;

    onRequestMutation({
      title: 'ยืนยันบันทึกผลการประเมิน / วันหยุดยา (เภสัชกร)',
      actionDescription: `บันทึกผลการประเมินและติดตามการรักษาสำหรับใบ DUE ${due.due_id}`,
      targetSheet:
        cascadeUpdates.length > 1 ? 'DUE, DeEscalate / Continuation' : `DUE (${due.due_id})`,
      affectedCount: cascadeUpdates.length,
      detailLines: [
        ...(startWasModified
          ? [
              `อัปเดตวันเริ่มใช้ยา: ${formatThaiDate(form.start_date)} (ครบกำหนด DUE ใหม่: ${formatThaiDate(addDays(form.start_date, 3))})`,
            ]
          : []),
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
  const startDateDirty =
    Boolean(form.start_date) && form.start_date !== (due.start_date || due.order_date);

  const emptyCls = (filled: boolean) => (canFillDoctorSection && !filled ? ' input-empty' : '');
  const emptyBoxCls = (filled: boolean) =>
    canFillDoctorSection && !filled ? ' choice-box-empty' : '';
  const emptyTag = (filled: boolean) =>
    canFillDoctorSection && !filled ? <span className="empty-tag">ยังไม่กรอก</span> : null;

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

      {/* Pharmacist Dose Decision Alert / Audit Trail Banner */}
      {due.fill_status === 'filled' &&
        hasInitialDose(due) &&
        (due.dose_decision === 'adjusted' ||
          (due.dose_decision === 'confirm_initial' &&
            (due.dose_status === 'สูงไป' || due.dose_status === 'ต่ำไป'))) && (() => {
          const initSummary = formatRegimenSummary(
            due.initial_dose_value,
            due.initial_dose_unit,
            due.initial_route,
            due.initial_interval,
            due.initial_loading_dose
          );
          const finalSummary = formatRegimenSummary(
            due.dose_value,
            due.dose_unit,
            due.route,
            due.interval,
            due.loading_dose
          );
          const ackUser = due.dose_ack_by
            ? db.users.find((u) => u.user_id === due.dose_ack_by)?.name || due.dose_ack_by
            : '';

          if (due.dose_ack_at) {
            return (
              <div
                className="alert alert-success"
                style={{ alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}
              >
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
                  <CheckCircle2 size={18} style={{ flexShrink: 0, marginTop: 2 }} />
                  <div>
                    <strong>
                      เภสัชกรรับทราบการ{due.dose_decision === 'adjusted' ? 'ปรับขนาดยา' : 'ยืนยันขนาดยาเดิม'}แล้ว
                    </strong>{' '}
                    ({ackUser} • {formatThaiDate(due.dose_ack_at)})
                    <div style={{ fontSize: '0.84rem', marginTop: 2 }}>
                      {due.dose_decision === 'adjusted' ? (
                        <>
                          เดิม: <strong>{initSummary}</strong> → ใหม่ (แพทย์ปรับ):{' '}
                          <strong>{finalSummary}</strong>
                        </>
                      ) : (
                        <>
                          ยืนยันใช้ขนาดเดิม: <strong>{finalSummary}</strong> ({due.dose_status})
                        </>
                      )}
                      {due.dose_decision_note && <> • หมายเหตุแพทย์: {due.dose_decision_note}</>}
                    </div>
                  </div>
                </div>
              </div>
            );
          }

          const isAdjusted = due.dose_decision === 'adjusted';
          return (
            <div
              className={`alert ${isAdjusted ? 'alert-danger' : 'alert-warning'}`}
              role="alert"
              style={{ alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}
            >
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
                <Bell size={19} style={{ flexShrink: 0, marginTop: 2 }} />
                <div>
                  <div style={{ fontWeight: 700 }}>
                    {isAdjusted
                      ? 'แจ้งเตือนเภสัชกร: แพทย์ปรับเปลี่ยนขนาดยา (รอรับทราบและปรับจ่ายยา)'
                      : `แจ้งเตือนเภสัชกร: แพทย์ยืนยันใช้ขนาดยาเดิม แม้คำนวณได้ว่า "${due.dose_status}" (รอรับทราบ)`}
                  </div>
                  <div style={{ fontSize: '0.86rem', marginTop: 3 }}>
                    {isAdjusted ? (
                      <>
                        ขนาดยาเดิม (ออเดอร์): <strong>{initSummary}</strong>
                        {due.initial_dose_status ? ` (${due.initial_dose_status})` : ''} →{' '}
                        ขนาดยาใหม่ (แพทย์ปรับ): <strong>{finalSummary}</strong>
                        {due.dose_status ? ` (${due.dose_status})` : ''}
                      </>
                    ) : (
                      <>
                        ขนาดยาที่ยืนยันใช้: <strong>{finalSummary}</strong> ({due.dose_status})
                      </>
                    )}
                  </div>
                  {due.dose_decision_note && (
                    <div style={{ fontSize: '0.84rem', marginTop: 2 }}>
                      หมายเหตุแพทย์: <strong>{due.dose_decision_note}</strong>
                    </div>
                  )}
                </div>
              </div>

              {isPharmacist && (
                <button
                  id="btn-acknowledge-dose"
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={handleAcknowledgeDose}
                >
                  <CheckCircle2 size={15} />
                  รับทราบ / ปรับจ่ายยาแล้ว
                </button>
              )}
            </div>
          );
        })()}

      {/* Patient & Order Header */}
      <div className="section-block">
        <div className="section-head">
          <h2>ข้อมูลใบสั่งใช้ยา: {due.drug}</h2>
          <span style={{ fontSize: '0.84rem', color: 'var(--text-secondary)' }}>
            ครบกำหนดกรอกภายใน{' '}
            {formatThaiDate(
              startDateDirty && form.start_date ? addDays(form.start_date, 3) : due.due_date
            )}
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
              {isPharmacist ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 4, flexWrap: 'wrap' }}>
                  <label htmlFor="due-start-date-edit" style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                    เริ่มยา:
                  </label>
                  <input
                    id="due-start-date-edit"
                    className="input"
                    style={{ width: 155, padding: '4px 8px', fontSize: '0.84rem' }}
                    type="date"
                    value={form.start_date || form.order_date}
                    onChange={(e) => setForm({ ...form, start_date: e.target.value })}
                  />
                  {startDateDirty && (
                    <button
                      id="btn-save-start-date"
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={handleSaveStartDate}
                    >
                      บันทึกวันเริ่มยา
                    </button>
                  )}
                </div>
              ) : (
                <div>
                  เริ่มยา: <strong>{formatThaiDate(due.start_date || due.order_date)}</strong>
                </div>
              )}
            </div>
          </div>

          {/* Sibling DUEs in same Visit + Pharmacist "+ เพิ่มยาอื่นใน Visit นี้" */}
          {(visitSiblings.length > 0 || isPharmacist) && (
            <div
              style={{
                marginTop: 14,
                paddingTop: 12,
                borderTop: '1px solid var(--border-subtle)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                flexWrap: 'wrap',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: '0.84rem' }}>
                <span style={{ color: 'var(--text-muted)', fontWeight: 600 }}>
                  ใบ DUE ใน Visit นี้{due.vn_an ? ` (${due.vn_an})` : ''}:
                </span>
                <span className="badge badge-info">{due.drug} (กำลังดู)</span>
                {visitSiblings.map((sib) => (
                  <button
                    key={sib.due_id}
                    type="button"
                    className="btn btn-sm"
                    style={{ padding: '3px 9px', fontSize: '0.8rem' }}
                    onClick={() => onSelectDue(sib.due_id)}
                  >
                    <span>{sib.drug}</span>
                    <span
                      className={`badge ${
                        sib.fill_status === 'filled' ? 'badge-success' : 'badge-warning'
                      }`}
                      style={{ fontSize: '0.7rem', padding: '0 5px' }}
                    >
                      {sib.fill_status === 'filled' ? 'กรอกแล้ว' : 'รอกรอก'}
                    </span>
                  </button>
                ))}
              </div>

              {isPharmacist && (
                <button
                  id="btn-add-drug-same-visit"
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    setAddVisitDrugs([]);
                    setAddVisitDoses({});
                    setAddVisitError('');
                    setAddVisitOrderDate(todayBkk());
                    setAddVisitStartDate(todayBkk());
                    setShowAddVisitModal(true);
                  }}
                >
                  <Plus size={14} />
                  เพิ่มใบ DUE ยาอื่นใน Visit นี้
                </button>
              )}
            </div>
          )}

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
          {prefillSource && (
            <div className="alert alert-info">
              <CheckCircle2 size={18} style={{ flexShrink: 0, marginTop: 2 }} />
              <div>
                <strong>Prefill ข้อมูลคลินิกจากใบ {prefillSource.due_id} ({prefillSource.drug}) ใน Visit เดียวกันแล้ว</strong>{' '}
                — สามารถตรวจสอบและแก้ไขข้อมูลได้ทุกช่อง (โดยเฉพาะค่า SCr / CrCl ล่าสุด) แล้วเลือกข้อบ่งใช้และขนาดยาของ{' '}
                <strong>{due.drug}</strong> เพื่อส่งใบ DUE ได้เลย
              </div>
            </div>
          )}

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
                {emptyTag(Boolean(form.age_year.trim()))}
              </label>
              <input
                id="due-age"
                className={`input${emptyCls(Boolean(form.age_year.trim()))}`}
                type="number"
                step="any"
                min="0"
                disabled={!canFillDoctorSection}
                value={form.age_year}
                onChange={(e) => handleRenalInputChange({ age_year: e.target.value })}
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
                {emptyTag(Boolean(form.weight_kg.trim()))}
              </label>
              <input
                id="due-weight"
                className={`input${emptyCls(Boolean(form.weight_kg.trim()))}`}
                type="number"
                step="0.1"
                min="0"
                disabled={!canFillDoctorSection}
                value={form.weight_kg}
                onChange={(e) => handleRenalInputChange({ weight_kg: e.target.value })}
              />
            </div>

            <div className="field col-3">
              <label htmlFor="due-height">
                ส่วนสูง (cm)
                {emptyTag(Boolean(form.height_cm.trim()))}
              </label>
              <input
                id="due-height"
                className={`input${emptyCls(Boolean(form.height_cm.trim()))}`}
                type="number"
                step="0.1"
                disabled={!canFillDoctorSection}
                value={form.height_cm}
                onChange={(e) => handleRenalInputChange({ height_cm: e.target.value })}
              />
              <span className="field-hint">กรอกเพื่อปรับ IBW / AdjBW อัตโนมัติ</span>
            </div>

            <div className="field col-3">
              <label htmlFor="due-ward">
                หอผู้ป่วย / เตียง
                {emptyTag(Boolean(form.ward.trim() && form.bed.trim()))}
              </label>
              <div style={{ display: 'flex', gap: 6 }}>
                <select
                  id="due-ward"
                  className={`select${emptyCls(Boolean(form.ward.trim()))}`}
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
                  className={`input${emptyCls(Boolean(form.bed.trim()))}`}
                  style={{ width: 76, flexShrink: 0 }}
                  placeholder="เตียง"
                  disabled={!canFillDoctorSection}
                  value={form.bed}
                  onChange={(e) => setForm({ ...form, bed: e.target.value })}
                />
              </div>
            </div>

            <div className="field col-3">
              <label htmlFor="due-scr">
                SCr (mg/dL)
                {emptyTag(Boolean(form.scr_mg_dl.trim()))}
              </label>
              <input
                id="due-scr"
                className={`input${emptyCls(Boolean(form.scr_mg_dl.trim()))}`}
                type="number"
                step="0.01"
                disabled={!canFillDoctorSection}
                value={form.scr_mg_dl}
                onChange={(e) => handleRenalInputChange({ scr_mg_dl: e.target.value })}
              />
            </div>

            <div className="field col-3">
              <label htmlFor="due-crcl">
                CrCl (ml/min) {!form.aki_status && <span className="req-star">*</span>}
                {emptyTag(Boolean(form.crcl_ml_min.trim()))}
              </label>
              <input
                id="due-crcl"
                className={`input${emptyCls(Boolean(form.crcl_ml_min.trim()))}`}
                type="number"
                step="0.1"
                min="0"
                disabled={!canFillDoctorSection}
                value={form.crcl_ml_min}
                onChange={(e) => setForm({ ...form, crcl_ml_min: e.target.value })}
              />
              {autoCrCl ? (
                <span className="field-hint" style={{ color: 'var(--brand-primary)' }}>
                  {autoCrCl.summary}
                  {form.crcl_ml_min !== String(autoCrCl.crcl) && canFillDoctorSection && (
                    <>
                      {' '}
                      <button
                        type="button"
                        style={{
                          border: 'none',
                          background: 'none',
                          color: 'var(--brand-primary)',
                          textDecoration: 'underline',
                          cursor: 'pointer',
                          padding: 0,
                          fontSize: 'inherit',
                          fontWeight: 600,
                        }}
                        onClick={() =>
                          setForm((prev) => ({ ...prev, crcl_ml_min: String(autoCrCl.crcl) }))
                        }
                      >
                        ใช้ค่าสูตร ({autoCrCl.crcl})
                      </button>
                    </>
                  )}
                </span>
              ) : (
                <span className="field-hint">
                  คำนวณอัตโนมัติเมื่อกรอก อายุ น้ำหนัก SCr (แก้ไขทับเองได้)
                </span>
              )}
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
              <label htmlFor="due-specimen-status">
                การเก็บสิ่งส่งตรวจเพาะเชื้อ
                {emptyTag(Boolean(form.specimen_status.trim()))}
              </label>
              <select
                id="due-specimen-status"
                className={`select${emptyCls(Boolean(form.specimen_status.trim()))}`}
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

            {/* AKI Status Card */}
            <div className="col-12">
              <label
                className={`choice-row ${form.aki_status ? 'selected' : ''}`}
                style={{
                  borderColor: form.aki_status && form.dialysis === 'none' ? 'var(--warning-border)' : undefined,
                  background: form.aki_status && form.dialysis === 'none' ? 'var(--warning-bg)' : undefined,
                }}
              >
                <input
                  id="due-aki-status"
                  type="checkbox"
                  disabled={!canFillDoctorSection}
                  checked={Boolean(form.aki_status)}
                  onChange={(e) => setForm({ ...form, aki_status: e.target.checked })}
                />
                <div>
                  <div style={{ fontWeight: 700, fontSize: '0.9rem' }}>
                    ผู้ป่วยมีภาวะ AKI (Acute Kidney Injury)
                  </div>
                  <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: 2 }}>
                    {form.dialysis !== 'none'
                      ? `ผู้ป่วยกำลังฟอกไต (${form.dialysis}) — ระบบจะใช้เกณฑ์ขนาดยาตามการฟอกไตโดยไม่คำนึงถึง AKI`
                      : form.aki_status
                      ? 'โหมด AKI เปิดอยู่ — ระบบจะประเมินโดยใช้ขนาดยาต่ำที่สุดที่แนะนำ (ไม่คำนึงถึงค่า CrCl)'
                      : 'ติ๊กเลือกหากผู้ป่วยมีภาวะไตวายเฉียบพลัน (กรณีไม่ได้ฟอกไต ระบบจะใช้เกณฑ์ขนาดยาต่ำที่สุดที่แนะนำ)'}
                  </div>
                </div>
              </label>
            </div>

            <div className="field col-6">
              <label htmlFor="due-allergy">
                ประวัติการแพ้ยา
                {emptyTag(Boolean(form.allergy.trim()))}
              </label>
              <input
                id="due-allergy"
                className={`input${emptyCls(Boolean(form.allergy.trim()))}`}
                placeholder="เช่น ปฏิเสธแพ้ยา หรือระบุชื่อยาและอาการ"
                disabled={!canFillDoctorSection}
                value={form.allergy}
                onChange={(e) => setForm({ ...form, allergy: e.target.value })}
              />
            </div>

            <div className="field col-6">
              <label htmlFor="due-comorb">
                โรคประจำตัว (Comorbidity)
                {emptyTag(Boolean(form.comorbidity.trim()))}
              </label>
              <input
                id="due-comorb"
                className={`input${emptyCls(Boolean(form.comorbidity.trim()))}`}
                placeholder="เช่น DM, HT, CKD, Cirrhosis"
                disabled={!canFillDoctorSection}
                value={form.comorbidity}
                onChange={(e) => setForm({ ...form, comorbidity: e.target.value })}
              />
            </div>

            <div className="field col-12">
              <label htmlFor="due-dx">
                การวินิจฉัยที่เลือกใช้ยานี้ (Diagnosis)
                {emptyTag(Boolean(form.diagnosis.trim()))}
              </label>
              <input
                id="due-dx"
                className={`input${emptyCls(Boolean(form.diagnosis.trim()))}`}
                placeholder="ระบุการวินิจฉัยโรค"
                disabled={!canFillDoctorSection}
                value={form.diagnosis}
                onChange={(e) => setForm({ ...form, diagnosis: e.target.value })}
              />
            </div>

            {/* Hierarchical Infection Sites: Lower respiratory tract infection -> Nosocomial infection, CAP */}
            <div className="field col-12">
              <label>
                ตำแหน่งการติดเชื้อ (เลือกได้หลายข้อ) <span className="req-star">*</span>
                {emptyTag(form.infection_site.length > 0)}
              </label>
              <div
                className={emptyBoxCls(form.infection_site.length > 0)}
                style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
              >
                {(() => {
                  const nosoChecked = form.infection_site.includes('Nosocomial');
                  const capChecked = form.infection_site.includes('CAP');
                  const lrtiChecked = form.infection_site.includes('LRTI') || nosoChecked || capChecked;
                  const otherSites: Array<{ value: string; label: string }> = [
                    { value: 'Intra-abdominal', label: 'Intra-abdominal infection' },
                    { value: 'UTI', label: 'UTI' },
                    { value: 'Skin/soft tissue', label: 'Skin and skin structure infection' },
                    { value: 'Septicemia', label: 'Bacterial septicemia' },
                    { value: 'Gynecological', label: 'Gynecological infection' },
                    { value: 'Bone/joint', label: 'Bone and joint infection' },
                    { value: 'CNS', label: 'CNS infection' },
                    { value: 'อื่นๆ', label: 'อื่นๆ (ระบุ)' },
                  ].filter((s) => availableSites.includes(s.value as (typeof INFECTION_SITES)[number]));

                  return (
                    <>
                      <div className={`indication-group ${lrtiChecked ? 'selected' : ''}`}>
                        <label className="indication-parent-row">
                          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                            <input
                              type="checkbox"
                              disabled={!canFillDoctorSection}
                              checked={lrtiChecked}
                              onChange={toggleLrtiParent}
                            />
                            <span style={{ fontWeight: 600 }}>Lower respiratory tract infection (LRTI)</span>
                          </div>
                          {(nosoChecked || capChecked) && (
                            <span className="badge badge-info">
                              เลือกหัวข้อย่อย {(nosoChecked ? 1 : 0) + (capChecked ? 1 : 0)} ข้อ
                            </span>
                          )}
                        </label>
                        <div className="indication-sub-list" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                          <label className={`choice-pill ${nosoChecked ? 'selected' : ''}`}>
                            <input
                              type="checkbox"
                              disabled={!canFillDoctorSection}
                              checked={nosoChecked}
                              onChange={() => toggleLrtiSubSite('Nosocomial')}
                            />
                            <span>Nosocomial infection</span>
                          </label>
                          <label className={`choice-pill ${capChecked ? 'selected' : ''}`}>
                            <input
                              type="checkbox"
                              disabled={!canFillDoctorSection}
                              checked={capChecked}
                              onChange={() => toggleLrtiSubSite('CAP')}
                            />
                            <span>CAP</span>
                          </label>
                        </div>
                      </div>

                      <div className="choice-grid">
                        {otherSites.map((site) => {
                          const selected = form.infection_site.includes(site.value);
                          return (
                            <label
                              key={site.value}
                              className={`choice-pill ${selected ? 'selected' : ''}`}
                            >
                              <input
                                type="checkbox"
                                disabled={!canFillDoctorSection}
                                checked={selected}
                                onChange={() => toggleSite(site.value)}
                              />
                              <span>{site.label}</span>
                            </label>
                          );
                        })}
                      </div>
                    </>
                  );
                })()}
              </div>
            </div>

            <div className="field col-12">
              <label>
                ประเภทข้อบ่งใช้ ({form.drug}) <span className="req-star">*</span>
                {emptyTag(Boolean(form.indication_type))}
              </label>
              <div className={`choice-grid${emptyBoxCls(Boolean(form.indication_type))}`}>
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
                  {emptyTag(form.indications.length > 0)}
                </label>
                <div className={`choice-list${emptyBoxCls(form.indications.length > 0)}`}>
                  {indicationGroups.map(({ parent, children }) => {
                    if (children.length === 0) {
                      const selected = form.indications.includes(parent.option_id);
                      return (
                        <label
                          key={parent.option_id}
                          className={`choice-row ${selected ? 'selected' : ''}`}
                        >
                          <input
                            type="checkbox"
                            disabled={!canFillDoctorSection}
                            checked={selected}
                            onChange={() => toggleStandaloneIndication(parent.option_id)}
                          />
                          <span>{parent.text}</span>
                        </label>
                      );
                    }

                    const childIds = children.map((c) => c.option_id);
                    const selectedChildCount = childIds.filter((cid) =>
                      form.indications.includes(cid)
                    ).length;
                    const parentSelected =
                      selectedChildCount > 0 || form.indications.includes(parent.option_id);

                    return (
                      <div
                        key={parent.option_id}
                        className={`indication-group ${parentSelected ? 'selected' : ''}`}
                      >
                        <label className="indication-parent-row">
                          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
                            <input
                              type="checkbox"
                              disabled={!canFillDoctorSection}
                              checked={parentSelected}
                              onChange={() =>
                                handleParentWithChildrenClick(parent.option_id, childIds)
                              }
                              style={{ marginTop: 3, flexShrink: 0 }}
                            />
                            <span style={{ fontWeight: 600 }}>{parent.text}</span>
                          </div>
                          {selectedChildCount > 0 ? (
                            <span className="badge badge-info">
                              เลือกแล้ว {selectedChildCount} ข้อ
                            </span>
                          ) : (
                            <span className="badge badge-neutral">เลือกหัวข้อย่อย</span>
                          )}
                        </label>

                        {parentHintId === parent.option_id && (
                          <div
                            style={{
                              padding: '0 12px 8px 36px',
                              fontSize: '0.82rem',
                              color: 'var(--warning-text)',
                              fontWeight: 600,
                            }}
                          >
                            กรุณาติ๊กเลือกหัวข้อย่อยด้านล่างอย่างน้อย 1 ข้อ (ระบบจะติ๊กหัวข้อใหญ่ให้โดยอัตโนมัติ)
                          </div>
                        )}

                        <div className="indication-sub-list">
                          {children.map((child) => {
                            const childChecked = form.indications.includes(child.option_id);
                            return (
                              <label
                                key={child.option_id}
                                className={`indication-sub-item ${childChecked ? 'selected' : ''}`}
                              >
                                <input
                                  type="checkbox"
                                  disabled={!canFillDoctorSection}
                                  checked={childChecked}
                                  onChange={() =>
                                    toggleChildIndication(
                                      parent.option_id,
                                      child.option_id,
                                      childIds
                                    )
                                  }
                                />
                                <span>{child.text}</span>
                              </label>
                            );
                          })}
                        </div>
                      </div>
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

            {/* Initial Ordered Dose Comparison & Doctor Decision Card */}
            {initialDosePresent && (
              <div className="col-12">
                <div
                  style={{
                    border:
                      initialDoseEval?.doseStatus === 'สูงไป'
                        ? '1px solid var(--danger-border)'
                        : initialDoseEval?.doseStatus === 'ต่ำไป'
                        ? '1px solid var(--warning-border)'
                        : '1px solid var(--info-border)',
                    background:
                      initialDoseEval?.doseStatus === 'สูงไป'
                        ? 'var(--danger-bg)'
                        : initialDoseEval?.doseStatus === 'ต่ำไป'
                        ? 'var(--warning-bg)'
                        : 'var(--info-bg)',
                    borderRadius: 'var(--radius-md)',
                    padding: '14px 16px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      justifyContent: 'space-between',
                      gap: 10,
                      flexWrap: 'wrap',
                    }}
                  >
                    <div>
                      <div style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
                        ขนาดยาเริ่มต้นตามออเดอร์ (เภสัชกรบันทึกตอนสร้างใบ DUE)
                      </div>
                      <div style={{ fontSize: '1.02rem', fontWeight: 700, marginTop: 2 }}>
                        {form.drug}{' '}
                        {formatRegimenSummary(
                          form.initial_dose_value,
                          form.initial_dose_unit,
                          form.initial_route,
                          form.initial_interval,
                          form.initial_loading_dose
                        )}
                        {initialDoseEval?.dailyDoseMg !== null && initialDoseEval?.dailyDoseMg !== undefined && (
                          <span style={{ fontWeight: 500, fontSize: '0.88rem', marginLeft: 8 }}>
                            ({initialDoseEval.dailyDoseMg.toLocaleString()} mg/day)
                          </span>
                        )}
                      </div>
                      {initialDoseEval && (
                        <div style={{ fontSize: '0.83rem', color: 'var(--text-secondary)', marginTop: 2 }}>
                          {initialDoseEval.explanation}
                        </div>
                      )}
                    </div>

                    <div>
                      {initialDoseEval?.doseStatus === 'เหมาะสม' && (
                        <span className="badge badge-success" style={{ fontSize: '0.86rem', padding: '4px 10px' }}>
                          ขนาดเดิม: เหมาะสม
                        </span>
                      )}
                      {initialDoseEval?.doseStatus === 'สูงไป' && (
                        <span className="badge badge-danger" style={{ fontSize: '0.86rem', padding: '4px 10px' }}>
                          ขนาดเดิม: สูงกว่าเกณฑ์
                        </span>
                      )}
                      {initialDoseEval?.doseStatus === 'ต่ำไป' && (
                        <span className="badge badge-warning" style={{ fontSize: '0.86rem', padding: '4px 10px' }}>
                          ขนาดเดิม: ต่ำกว่าเกณฑ์
                        </span>
                      )}
                    </div>
                  </div>

                  <div
                    style={{
                      borderTop: '1px solid rgba(15, 34, 43, 0.12)',
                      paddingTop: 10,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                    }}
                  >
                    <div style={{ fontSize: '0.84rem', fontWeight: 600 }}>
                      การตัดสินใจของแพทย์ต่อขนาดยา:
                    </div>
                    <div className="choice-grid">
                      <label
                        className={`choice-pill ${
                          (form.dose_decision === 'confirm_initial' ||
                            (!form.dose_decision &&
                              !doseModifiedFromInitial &&
                              initialDoseEval?.doseStatus === 'เหมาะสม'))
                            ? 'selected'
                            : ''
                        }`}
                      >
                        <input
                          type="radio"
                          name="dose_decision"
                          disabled={!canFillDoctorSection}
                          checked={
                            form.dose_decision === 'confirm_initial' ||
                            (!form.dose_decision &&
                              !doseModifiedFromInitial &&
                              initialDoseEval?.doseStatus === 'เหมาะสม')
                          }
                          onChange={() => handleSelectDoseDecision('confirm_initial')}
                        />
                        <span>ยืนยันใช้ขนาดยาเดิมตามออเดอร์</span>
                      </label>

                      <label
                        className={`choice-pill ${
                          form.dose_decision === 'adjusted' || doseModifiedFromInitial
                            ? 'selected'
                            : ''
                        }`}
                      >
                        <input
                          type="radio"
                          name="dose_decision"
                          disabled={!canFillDoctorSection}
                          checked={form.dose_decision === 'adjusted' || doseModifiedFromInitial}
                          onChange={() => handleSelectDoseDecision('adjusted')}
                        />
                        <span>ปรับเปลี่ยนขนาดยา (แก้ไขในช่องด้านล่าง)</span>
                      </label>
                    </div>

                    <div className="field" style={{ marginTop: 2 }}>
                      <label htmlFor="due-dose-decision-note" style={{ fontSize: '0.8rem' }}>
                        หมายเหตุการยืนยัน / ปรับขนาดยา (ไม่บังคับ — แสดงให้เภสัชกรเห็นเพื่อปรับจ่ายยา)
                      </label>
                      <input
                        id="due-dose-decision-note"
                        className="input"
                        disabled={!canFillDoctorSection}
                        placeholder="เช่น ปรับลดตามค่า CrCl หรือ เหตุผลทางคลินิกที่ยืนยันใช้ขนาดเดิม"
                        value={form.dose_decision_note}
                        onChange={(e) =>
                          setForm({ ...form, dose_decision_note: e.target.value })
                        }
                      />
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Regimen / Dosing: Dose -> Route -> Interval -> Loading Dose */}
            <div className="field col-3">
              <label htmlFor="due-dose-val">
                ขนาดยาต่อครั้ง{initialDosePresent && (form.dose_decision === 'adjusted' || doseModifiedFromInitial) ? ' (ขนาดใหม่)' : ''}{' '}
                <span className="req-star">*</span>
                {emptyTag(Boolean(form.dose_value.trim()))}
              </label>
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  id="due-dose-val"
                  className={`input${emptyCls(Boolean(form.dose_value.trim()))}`}
                  type="number"
                  step="any"
                  min="0"
                  disabled={!canFillDoctorSection}
                  value={form.dose_value}
                  onChange={(e) => handleDoseFieldChange({ dose_value: e.target.value })}
                />
                <select
                  id="due-dose-unit"
                  className="select"
                  style={{ width: 80, flexShrink: 0 }}
                  disabled={!canFillDoctorSection}
                  value={form.dose_unit}
                  onChange={(e) =>
                    handleDoseFieldChange({ dose_unit: e.target.value as DoseUnit })
                  }
                >
                  <option value="mg">mg</option>
                  <option value="g">g</option>
                </select>
              </div>
            </div>

            <div className="field col-3">
              <label htmlFor="due-route">ช่องทางการให้ยา (Route)</label>
              <select
                id="due-route"
                className="select"
                disabled={!canFillDoctorSection}
                value={form.route}
                onChange={(e) =>
                  handleDoseFieldChange({ route: e.target.value as DrugRoute })
                }
              >
                <option value="IV">IV (ฉีดเข้าหลอดเลือดดำ)</option>
                <option value="PO">PO (รับประทาน)</option>
                <option value="NB">NB (ยาพ่น Nebulization)</option>
              </select>
            </div>

            <div className="field col-3">
              <label htmlFor="due-interval">
                ความถี่ (Interval) <span className="req-star">*</span>
                {emptyTag(Boolean(form.interval))}
              </label>
              <select
                id="due-interval"
                className={`select${emptyCls(Boolean(form.interval))}`}
                disabled={!canFillDoctorSection}
                value={form.interval}
                onChange={(e) => handleDoseFieldChange({ interval: e.target.value })}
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
              <label htmlFor="due-loading">
                Loading dose (ไม่นับในโดส/วัน)
                {emptyTag(Boolean(form.loading_dose.trim()))}
              </label>
              <input
                id="due-loading"
                className={`input${emptyCls(Boolean(form.loading_dose.trim()))}`}
                type="text"
                placeholder="เช่น 300 mg, 1 g"
                disabled={!canFillDoctorSection}
                value={form.loading_dose}
                onChange={(e) => handleDoseFieldChange({ loading_dose: e.target.value })}
              />
            </div>

            {/* Live Automatic Dose Calculation Banner */}
            <div className="col-12">
              <div className="dose-summary-box">
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: '0.82rem', color: 'var(--text-muted)' }}>
                    <span>
                      ระบบคำนวณขนาดยาอัตโนมัติ (หมวดหมู่: <strong className="mono">{doseEval.doseCategory}</strong>)
                    </span>
                    {doseEval.usedAkiLowestRule && (
                      <span className="badge badge-warning">โหมด AKI (เกณฑ์ต่ำสุด)</span>
                    )}
                  </div>
                  <div style={{ fontSize: '1.05rem', fontWeight: 700, marginTop: 2 }}>
                    {doseEval.dailyDoseMg !== null
                      ? `${doseEval.dailyDoseMg.toLocaleString()} mg/day`
                      : 'รอข้อมูลขนาดยาและความถี่'}
                  </div>
                  {initialDosePresent && doseModifiedFromInitial && (
                    <div
                      style={{
                        fontSize: '0.84rem',
                        color: 'var(--brand-primary)',
                        fontWeight: 600,
                        marginTop: 3,
                      }}
                    >
                      เทียบการปรับขนาดยา: เดิม{' '}
                      {formatRegimenSummary(
                        form.initial_dose_value,
                        form.initial_dose_unit,
                        form.initial_route,
                        form.initial_interval,
                        form.initial_loading_dose
                      )}{' '}
                      → ใหม่{' '}
                      {formatRegimenSummary(
                        form.dose_value,
                        form.dose_unit,
                        form.route,
                        form.interval,
                        form.loading_dose
                      )}
                    </div>
                  )}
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

      {/* Section 2: Cultures (AMASS + Hospital Drugs Susceptible / Resistant) */}
      <div className="section-block">
        <div className="section-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <FlaskConical size={18} color="#0f4c5c" />
            <h2>ส่วนที่ 2: ผลเพาะเชื้อและความไวต่อยา (Cultures — AMASS)</h2>
          </div>
          <span className="badge badge-neutral">
            {visitCultures.length} รายการเชื้อ{allVisitSiblings.length > 0 ? ' (รวมใน Visit นี้)' : ''}
          </span>
        </div>
        <div className="section-body">
          {visitCultures.length === 0 ? (
            <p style={{ color: 'var(--text-muted)', fontSize: '0.9rem', marginBottom: isPharmacist ? 14 : 0 }}>
              ยังไม่มีบันทึกผลเพาะเชื้อสำหรับผู้ป่วยใน Visit นี้
            </p>
          ) : (
            <div className="table-wrap" style={{ marginBottom: isPharmacist ? 18 : 0 }}>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>สิ่งส่งตรวจ</th>
                    <th>เชื้อที่พบ</th>
                    <th>ยาที่ไว (Susceptible)</th>
                    <th>ยาที่ดื้อ (Resistant)</th>
                    <th>หมายเหตุ</th>
                    <th>วันที่ลงผล</th>
                  </tr>
                </thead>
                <tbody>
                  {visitCultures.map((c) => {
                    const sourceSibling =
                      c.due_id !== due.due_id
                        ? allVisitSiblings.find((s) => s.due_id === c.due_id)
                        : undefined;
                    return (
                      <tr key={c.culture_id}>
                        <td>
                          <div style={{ fontWeight: 600 }}>
                            {c.specimen_type}
                            {c.specimen_other ? ` (${c.specimen_other})` : ''}
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginTop: 2 }}>
                            <span className="mono" style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                              {c.culture_id}
                            </span>
                            {c.due_id !== due.due_id && (
                              <span className="badge badge-neutral" style={{ fontSize: '0.72rem' }}>
                                ร่วม Visit ({sourceSibling ? sourceSibling.drug : c.due_id})
                              </span>
                            )}
                          </div>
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
                      <td>
                        {c.susceptible_drugs.length === 0 ? (
                          <span style={{ color: 'var(--text-muted)' }}>-</span>
                        ) : (
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                            {c.susceptible_drugs.map((dr) => (
                              <span key={dr} className="badge badge-success">
                                {dr}
                              </span>
                            ))}
                          </div>
                        )}
                      </td>
                      <td>
                        {c.resistant_drugs.length === 0 ? (
                          <span style={{ color: 'var(--text-muted)' }}>-</span>
                        ) : (
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                            {c.resistant_drugs.map((dr) => (
                              <span key={dr} className="badge badge-danger">
                                {dr}
                              </span>
                            ))}
                          </div>
                        )}
                      </td>
                      <td>{c.susceptibility_note || '-'}</td>
                      <td>{formatThaiDate(c.entered_date)}</td>
                    </tr>
                    );
                  })}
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
                display: 'flex',
                flexDirection: 'column',
                gap: 14,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                <h3 style={{ fontSize: '0.94rem' }}>เพิ่มสิ่งส่งตรวจ / ผลเพาะเชื้อ (ลงได้มากกว่า 1 เชื้อ พร้อมระบุยาที่ไว/ดื้อ)</h3>
                <button
                  id="btn-add-organism-card"
                  type="button"
                  className="btn btn-sm"
                  onClick={() =>
                    setOrganismEntries((prev) => [...prev, makeEmptyOrganismDraft()])
                  }
                >
                  <Plus size={14} />
                  เพิ่มเชื้ออีก 1 ชนิด
                </button>
              </div>

              {cultureError && (
                <div className="alert alert-danger" role="alert" style={{ marginBottom: 0 }}>
                  <AlertCircle size={17} />
                  <span>{cultureError}</span>
                </div>
              )}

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
              </div>

              {/* Per-organism cards */}
              {organismEntries.map((entry, idx) => {
                const orgQ = entry.orgSearch.trim().toLowerCase();
                const matchingOrgs = activeOrganisms
                  .filter(
                    (o) =>
                      !orgQ ||
                      o.organism_name.toLowerCase().includes(orgQ) ||
                      o.classification.toLowerCase().includes(orgQ)
                  )
                  .slice(0, 30);

                const drugQ = entry.drugSearch.trim().toLowerCase();
                const matchingDrugs = HOSPITAL_ANTIMICROBIALS.filter(
                  (d) =>
                    !drugQ ||
                    d.name.toLowerCase().includes(drugQ) ||
                    d.category.toLowerCase().includes(drugQ)
                );

                return (
                  <div key={entry.uid} className="organism-entry-card">
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <strong style={{ color: 'var(--brand-primary)' }}>
                        เชื้อที่ {idx + 1}
                        {entry.organismName ? `: ${entry.organismName}` : ''}
                      </strong>
                      {organismEntries.length > 1 && (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() =>
                            setOrganismEntries((prev) =>
                              prev.filter((item) => item.uid !== entry.uid)
                            )
                          }
                        >
                          <Trash2 size={14} color="#b41d38" /> ลบเชื้อนี้
                        </button>
                      )}
                    </div>

                    {/* Organism selector */}
                    <div className="field">
                      <label>
                        เลือกเชื้อที่พบ (AMASS 157 เชื้อ) <span className="req-star">*</span>
                      </label>
                      {entry.organismName ? (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <span className="badge badge-info" style={{ fontSize: '0.88rem', padding: '4px 10px' }}>
                            {entry.organismName}
                          </span>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() =>
                              updateOrganismEntry(entry.uid, (prev) => ({
                                ...prev,
                                organismName: '',
                              }))
                            }
                          >
                            เปลี่ยนเชื้อ
                          </button>
                        </div>
                      ) : (
                        <>
                          <input
                            className="input"
                            placeholder="พิมพ์ค้นหาชื่อเชื้อ เช่น Acinetobacter, Escherichia, Klebsiella, MRSA, No growth..."
                            value={entry.orgSearch}
                            onChange={(e) =>
                              updateOrganismEntry(entry.uid, (prev) => ({
                                ...prev,
                                orgSearch: e.target.value,
                              }))
                            }
                          />
                          <div
                            style={{
                              maxHeight: 74,
                              overflowY: 'auto',
                              border: '1px solid var(--border-subtle)',
                              borderRadius: 'var(--radius-sm)',
                              padding: 6,
                              marginTop: 5,
                              display: 'flex',
                              flexWrap: 'wrap',
                              gap: 5,
                              background: 'var(--bg-muted)',
                            }}
                          >
                            {matchingOrgs.map((org) => (
                              <button
                                key={org.organism_code}
                                type="button"
                                className="choice-pill"
                                style={{ padding: '4px 9px', fontSize: '0.82rem' }}
                                onClick={() =>
                                  updateOrganismEntry(entry.uid, (prev) => ({
                                    ...prev,
                                    organismName: org.organism_name,
                                    orgSearch: '',
                                  }))
                                }
                              >
                                <span>{org.organism_name}</span>
                                {org.is_contaminant && (
                                  <span style={{ fontSize: '0.72rem', color: 'var(--warning-text)' }}>
                                    (ปนเปื้อน)
                                  </span>
                                )}
                              </button>
                            ))}
                          </div>
                        </>
                      )}
                    </div>

                    {/* Susceptible (S) & Resistant (R) Hospital Drug Picker */}
                    <div className="field">
                      <label>
                        ระบุความไวต่อยาของ รพ. (กดปุ่ม <strong>S</strong> = ไว / <strong>R</strong> = ดื้อ — จาก AMASS {HOSPITAL_ANTIMICROBIALS.length} รายการ)
                      </label>

                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 6 }}>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, alignItems: 'center' }}>
                          <span style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--success-text)', minWidth: 92 }}>
                            Susceptible (S):
                          </span>
                          {entry.susceptibleDrugs.length === 0 ? (
                            <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>ยังไม่ระบุ</span>
                          ) : (
                            entry.susceptibleDrugs.map((dr) => (
                              <button
                                key={dr}
                                type="button"
                                className="badge badge-success"
                                style={{ cursor: 'pointer' }}
                                onClick={() => toggleDrugSR(entry.uid, dr, 'S')}
                              >
                                {dr} ×
                              </button>
                            ))
                          )}
                        </div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, alignItems: 'center' }}>
                          <span style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--danger-text)', minWidth: 92 }}>
                            Resistant (R):
                          </span>
                          {entry.resistantDrugs.length === 0 ? (
                            <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>ยังไม่ระบุ</span>
                          ) : (
                            entry.resistantDrugs.map((dr) => (
                              <button
                                key={dr}
                                type="button"
                                className="badge badge-danger"
                                style={{ cursor: 'pointer' }}
                                onClick={() => toggleDrugSR(entry.uid, dr, 'R')}
                              >
                                {dr} ×
                              </button>
                            ))
                          )}
                        </div>
                      </div>

                      <input
                        className="input"
                        placeholder="ค้นหายาใน รพ. เช่น Meropenem, Ceftriaxone, Colistin, Amikacin, Vancomycin..."
                        value={entry.drugSearch}
                        onChange={(e) =>
                          updateOrganismEntry(entry.uid, (prev) => ({
                            ...prev,
                            drugSearch: e.target.value,
                          }))
                        }
                      />

                      <div className="drug-sr-grid" style={{ marginTop: 6 }}>
                        {matchingDrugs.map((dr) => {
                          const isS = entry.susceptibleDrugs.includes(dr.name);
                          const isR = entry.resistantDrugs.includes(dr.name);
                          return (
                            <div key={dr.name} className="drug-sr-row">
                              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {dr.name}
                              </span>
                              <div className="drug-sr-btns">
                                <button
                                  type="button"
                                  className={`sr-btn ${isS ? 's-active' : ''}`}
                                  title="ไวต่อยานี้ (Susceptible)"
                                  onClick={() => toggleDrugSR(entry.uid, dr.name, 'S')}
                                >
                                  S
                                </button>
                                <button
                                  type="button"
                                  className={`sr-btn ${isR ? 'r-active' : ''}`}
                                  title="ดื้อต่อยานี้ (Resistant)"
                                  onClick={() => toggleDrugSR(entry.uid, dr.name, 'R')}
                                >
                                  R
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    <div className="field">
                      <label>หมายเหตุเพิ่มเติมของเชื้อนี้ (เช่น ESBL+, CRAB, MRSA, MIC)</label>
                      <input
                        className="input"
                        placeholder="ระบุเพิ่มเติม (ถ้ามี)"
                        value={entry.note}
                        onChange={(e) =>
                          updateOrganismEntry(entry.uid, (prev) => ({
                            ...prev,
                            note: e.target.value,
                          }))
                        }
                      />
                    </div>
                  </div>
                );
              })}

              <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                <button id="btn-add-culture" type="submit" className="btn btn-primary btn-sm">
                  <Plus size={15} />
                  บันทึกผลเพาะเชื้อ ({organismEntries.length} เชื้อ)
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() =>
                    setOrganismEntries((prev) => [...prev, makeEmptyOrganismDraft()])
                  }
                >
                  <Plus size={14} />
                  เพิ่มเชื้ออีก 1 ชนิด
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

      {/* Section 4: Pharmacist Note / Consult (2-Way Pharmacist <-> Doctor) */}
      <div className="section-block">
        <div className="section-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <MessageSquare size={18} color="#0f4c5c" />
            <h2>ส่วนที่ 4: Pharmacist Note / Consult แพทย์ (สื่อสาร 2 ทาง)</h2>
          </div>
          <span className="badge badge-neutral">{dueConsults.length} รายการ</span>
        </div>
        <div className="section-body">
          {dueConsults.length === 0 ? (
            <p style={{ color: 'var(--text-muted)', fontSize: '0.9rem', marginBottom: isPharmacist ? 14 : 0 }}>
              ยังไม่มีรายการ Consult หรือข้อความสอบถามจากเภสัชกรสำหรับใบ DUE นี้
            </p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginBottom: isPharmacist ? 18 : 0 }}>
              {dueConsults.map((c) => {
                const pharmName = db.users.find((u) => u.user_id === c.pharmacist_id)?.name || c.pharmacist_id;
                const targetDocName = db.users.find((u) => u.user_id === c.doctor_id)?.name || c.doctor_id;
                const repliedByName = c.replied_by
                  ? db.users.find((u) => u.user_id === c.replied_by)?.name || c.replied_by
                  : '';
                const canReplyThis =
                  c.status !== 'resolved' &&
                  (currentUser.user_id === c.doctor_id ||
                    due.doctor_id === currentUser.user_id ||
                    currentUser.role === 'nurse' ||
                    isPharmacist);
                const replyVal = replyDrafts[c.consult_id] ?? c.doctor_reply;

                return (
                  <div
                    key={c.consult_id}
                    style={{
                      border:
                        c.status === 'open'
                          ? '1px solid var(--warning-border)'
                          : c.status === 'replied'
                          ? '1px solid var(--info-border)'
                          : '1px solid var(--border-subtle)',
                      background:
                        c.status === 'open'
                          ? 'var(--warning-bg)'
                          : c.status === 'replied'
                          ? 'var(--info-bg)'
                          : 'var(--bg-muted)',
                      borderRadius: 'var(--radius-md)',
                      padding: '12px 14px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        flexWrap: 'wrap',
                        gap: 8,
                        fontSize: '0.82rem',
                      }}
                    >
                      <div>
                        <span className="mono" style={{ fontWeight: 700, color: 'var(--brand-primary)' }}>
                          {c.consult_id}
                        </span>{' '}
                        • จาก <strong>{pharmName}</strong> ถึง <strong>{targetDocName}</strong> ({formatThaiDate(c.created_at)})
                      </div>
                      <div>
                        {c.status === 'open' && <span className="badge badge-warning">รอแพทย์ตอบกลับ</span>}
                        {c.status === 'replied' && <span className="badge badge-info">แพทย์ตอบกลับแล้ว</span>}
                        {c.status === 'resolved' && <span className="badge badge-success">รับทราบ/ปิดเคสแล้ว</span>}
                      </div>
                    </div>

                    <div
                      style={{
                        background: 'var(--bg-surface)',
                        border: '1px solid var(--border-subtle)',
                        borderRadius: 'var(--radius-sm)',
                        padding: '9px 12px',
                        fontSize: '0.9rem',
                        whiteSpace: 'pre-wrap',
                      }}
                    >
                      <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)', marginBottom: 3 }}>
                        ข้อความจากเภสัชกร:
                      </div>
                      {c.message}
                    </div>

                    {c.doctor_reply && (
                      <div
                        style={{
                          background: '#f0fdf4',
                          border: '1px solid var(--success-border)',
                          borderRadius: 'var(--radius-sm)',
                          padding: '9px 12px',
                          fontSize: '0.9rem',
                          whiteSpace: 'pre-wrap',
                        }}
                      >
                        <div style={{ fontSize: '0.76rem', color: 'var(--success-text)', fontWeight: 600, marginBottom: 3 }}>
                          คำตอบจากแพทย์ ({repliedByName || targetDocName} • {formatThaiDate(c.replied_at)}):
                        </div>
                        {c.doctor_reply}
                      </div>
                    )}

                    {/* Doctor Reply Mode */}
                    {canReplyThis && (c.status === 'open' || currentUser.user_id === c.doctor_id) && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 2 }}>
                        <textarea
                          className="textarea"
                          style={{ minHeight: 62 }}
                          placeholder="พิมพ์คำตอบกลับ / แผนการรักษาถึงเภสัชกร..."
                          value={replyVal}
                          onChange={(e) =>
                            setReplyDrafts((prev) => ({
                              ...prev,
                              [c.consult_id]: e.target.value,
                            }))
                          }
                        />
                        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            disabled={!replyVal.trim()}
                            onClick={() => handleReplyConsult(c)}
                          >
                            <Send size={14} />
                            {c.doctor_reply ? 'แก้ไขคำตอบกลับ' : 'ส่งคำตอบกลับให้เภสัชกร'}
                          </button>
                          {isPharmacist && c.status === 'replied' && (
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() => handleResolveConsult(c)}
                            >
                              <CheckCircle2 size={14} />
                              รับทราบ / ปิด Consult
                            </button>
                          )}
                        </div>
                      </div>
                    )}

                    {isPharmacist && c.status === 'replied' && !(currentUser.user_id === c.doctor_id) && (
                      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => handleResolveConsult(c)}
                        >
                          <CheckCircle2 size={14} />
                          รับทราบ / ปิด Consult
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* Pharmacist Composer to send new Consult */}
          {isPharmacist && (
            <form
              onSubmit={handleCreateConsult}
              style={{
                borderTop: dueConsults.length > 0 ? '1px solid var(--border-subtle)' : undefined,
                paddingTop: dueConsults.length > 0 ? 16 : 0,
                display: 'flex',
                flexDirection: 'column',
                gap: 12,
              }}
            >
              <h3 style={{ fontSize: '0.94rem' }}>ส่ง Pharmacist Note / Consult ไปยังแพทย์</h3>

              {consultError && (
                <div className="alert alert-danger" role="alert" style={{ marginBottom: 0 }}>
                  <AlertCircle size={17} />
                  <span>{consultError}</span>
                </div>
              )}

              <div className="form-grid">
                <div className="field col-6">
                  <label htmlFor="consult-pharmacist">เภสัชกรผู้สอบถาม</label>
                  <select
                    id="consult-pharmacist"
                    className="select"
                    value={consultPharmacistId}
                    onChange={(e) => setConsultPharmacistId(e.target.value)}
                  >
                    {activePharmacists.map((p) => (
                      <option key={p.user_id} value={p.user_id}>
                        {p.name} ({p.user_id})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="field col-6">
                  <label htmlFor="consult-doctor">ส่งถึงแพทย์</label>
                  <select
                    id="consult-doctor"
                    className="select"
                    value={consultDoctorId}
                    onChange={(e) => setConsultDoctorId(e.target.value)}
                  >
                    {activeDoctorsAndApprovers.map((doc) => (
                      <option key={doc.user_id} value={doc.user_id}>
                        {doc.name} ({doc.user_id})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="field col-12">
                  <label htmlFor="consult-message">ข้อความสอบถาม / ข้อเสนอแนะถึงแพทย์</label>
                  <textarea
                    id="consult-message"
                    className="textarea"
                    placeholder="เช่น ผู้ป่วยมีภาวะ AKI ค่า SCr สูงขึ้น แนะนำปรับขนาดยา Meropenem เป็น 500 mg q12h หรือไม่..."
                    value={consultMessage}
                    onChange={(e) => setConsultMessage(e.target.value)}
                  />
                </div>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <button
                  id="btn-send-consult"
                  type="submit"
                  className="btn btn-primary btn-sm"
                  disabled={!consultMessage.trim()}
                >
                  <Send size={15} />
                  ส่ง Consult ถึงแพทย์
                </button>
              </div>
            </form>
          )}
        </div>
      </div>

      {/* Modal: Add another drug DUE in the same Visit (Pharmacist) */}
      {showAddVisitModal && (
        <div
          className="modal-backdrop"
          onClick={() => setShowAddVisitModal(false)}
        >
          <div
            className="modal-card"
            style={{ maxWidth: 600 }}
            role="dialog"
            aria-modal="true"
            aria-labelledby="add-visit-due-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <div>
                <h2 id="add-visit-due-title" style={{ fontSize: '1.05rem' }}>
                  เพิ่มใบ DUE ยาอื่นใน Visit นี้
                </h2>
                <p style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', marginTop: 2 }}>
                  ระบบจะ Prefill ข้อมูลผู้ป่วยและข้อมูลคลินิกจาก Visit นี้ให้โดยอัตโนมัติ (สามารถแก้ไขได้ทุกช่อง)
                </p>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                aria-label="ปิดหน้าต่าง"
                onClick={() => setShowAddVisitModal(false)}
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleAddSiblingDues}>
              <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                {addVisitError && (
                  <div className="alert alert-danger" role="alert" style={{ marginBottom: 0 }}>
                    <AlertCircle size={17} />
                    <span>{addVisitError}</span>
                  </div>
                )}

                <div
                  style={{
                    background: 'var(--bg-muted)',
                    border: '1px solid var(--border-subtle)',
                    borderRadius: 'var(--radius-sm)',
                    padding: '10px 12px',
                    fontSize: '0.86rem',
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
                    gap: 8,
                  }}
                >
                  <div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>ผู้ป่วย</div>
                    <div style={{ fontWeight: 600 }}>{patient?.full_name || '-'}</div>
                  </div>
                  <div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>HN / VN-AN</div>
                    <div className="mono" style={{ fontWeight: 600 }}>
                      {due.hn} {due.vn_an ? `/ ${due.vn_an}` : ''}
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>แพทย์ผู้สั่ง</div>
                    <div style={{ fontWeight: 600 }}>{doctor?.name || due.doctor_id}</div>
                  </div>
                </div>

                <div className="field">
                  <label>
                    เลือกยาควบคุมที่ต้องการเพิ่ม (เลือกได้มากกว่า 1 ตัว) <span className="req-star">*</span>
                  </label>
                  <div className="choice-grid">
                    {DRUG_LIST.map((d) => {
                      const alreadyInVisit =
                        due.drug === d.name || allVisitSiblings.some((s) => s.drug === d.name);
                      const checked = addVisitDrugs.includes(d.name);
                      return (
                        <label
                          key={d.name}
                          className={`choice-pill ${checked ? 'selected' : ''}`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setAddVisitDrugs((prev) => {
                                if (prev.includes(d.name)) {
                                  return prev.filter((item) => item !== d.name);
                                }
                                setAddVisitDoses((curr) =>
                                  curr[d.name]
                                    ? curr
                                    : { ...curr, [d.name]: makeDefaultDoseDraft(d.name) }
                                );
                                return [...prev, d.name];
                              })
                            }
                          />
                          <span>
                            {d.name}
                            {alreadyInVisit && (
                              <span
                                style={{
                                  fontSize: '0.74rem',
                                  color: 'var(--text-muted)',
                                  marginLeft: 4,
                                }}
                              >
                                (มีแล้วใน Visit)
                              </span>
                            )}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>

                {addVisitDrugs.length > 0 && (
                  <div className="field">
                    <label>ขนาดยาตามออเดอร์ที่แพทย์สั่ง (ระบุได้ทันที — ไม่บังคับ)</label>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      {addVisitDrugs.map((drugName) => {
                        const draft = addVisitDoses[drugName] || makeDefaultDoseDraft(drugName);
                        const patchDose = (patch: Partial<InitialDoseDraft>) =>
                          setAddVisitDoses((prev) => ({
                            ...prev,
                            [drugName]: {
                              ...(prev[drugName] || makeDefaultDoseDraft(drugName)),
                              ...patch,
                            },
                          }));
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
                                    onChange={(e) => patchDose({ dose_value: e.target.value })}
                                  />
                                  <select
                                    className="select"
                                    style={{ width: 74, flexShrink: 0 }}
                                    value={draft.dose_unit}
                                    onChange={(e) =>
                                      patchDose({ dose_unit: e.target.value as DoseUnit })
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
                                    patchDose({ route: e.target.value as DrugRoute })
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
                                  onChange={(e) => patchDose({ interval: e.target.value })}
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
                                  onChange={(e) => patchDose({ loading_dose: e.target.value })}
                                />
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="form-grid">
                  <div className="field col-6">
                    <label htmlFor="add-visit-order-date">วันที่สั่งยา (order_date)</label>
                    <input
                      id="add-visit-order-date"
                      className="input"
                      type="date"
                      required
                      value={addVisitOrderDate}
                      onChange={(e) => {
                        setAddVisitOrderDate(e.target.value);
                        setAddVisitStartDate(e.target.value);
                      }}
                    />
                  </div>
                  <div className="field col-6">
                    <label htmlFor="add-visit-start-date">วันเริ่มใช้ยา (start_date)</label>
                    <input
                      id="add-visit-start-date"
                      className="input"
                      type="date"
                      required
                      value={addVisitStartDate}
                      onChange={(e) => setAddVisitStartDate(e.target.value)}
                    />
                  </div>
                </div>
              </div>

              <div className="modal-footer">
                <button
                  type="button"
                  className="btn"
                  onClick={() => setShowAddVisitModal(false)}
                >
                  ยกเลิก
                </button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={addVisitDrugs.length === 0}
                >
                  <Plus size={16} />
                  สร้างใบ DUE เพิ่ม ({addVisitDrugs.length} ใบ)
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
