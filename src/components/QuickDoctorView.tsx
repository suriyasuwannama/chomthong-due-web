import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  CalendarClock,
  CheckCircle2,
  ClipboardCheck,
  ExternalLink,
  FilePlus2,
  FileText,
  MessageSquare,
  RefreshCw,
  Save,
  Send,
  ShieldCheck,
  ThumbsDown,
  ThumbsUp,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { QuickCreateDueForm } from './QuickCreateDueForm';
import { ThaiDateInput } from './ThaiDateInput';
import {
  appendSheetRows,
  batchUpdateRanges,
  serializeConsult,
  serializeContinuation,
  serializeDeEscalate,
  serializeDue,
  updateSheetRow,
} from '../services/sheetsDb';
import {
  DEESCALATE_CONFIRM_REASONS,
  DIALYSIS_OPTIONS,
  DRUG_LIST,
  INDICATION_TYPE_LABELS,
  INTERVAL_OPTIONS,
  SPECIMEN_STATUS_OPTIONS,
  WARD_LIST,
  isPharmacistLike,
} from '../types/due';
import type {
  ConsultRecord,
  ContinuationRecord,
  ContinuationReviewAction,
  ContinuationStatus,
  ContinuationTxType,
  DatabaseSnapshot,
  DeEscalateActionType,
  DeEscalateConfirmReason,
  DeEscalateRecord,
  DialysisType,
  DoseDecision,
  DoseUnit,
  DrugRoute,
  DueRecord,
  IndicationOptionRecord,
  IndicationType,
  PendingMutation,
  UserRecord,
} from '../types/due';
import {
  addDays,
  computeAgeFromBirthDate,
  computeCrCl,
  computeDaysOfUse,
  defaultEvalDoseFromStatus,
  defaultEvalIndication,
  diffDays,
  evaluateDoseAgainstRules,
  findSubFormsToCancelOnStop,
  formatRegimenSummary,
  formatThaiDate,
  generateNextId,
  getContinuationDayNumber,
  hasInitialDose,
  isDoseModifiedFromInitial,
  isOverdue,
  nowBkkIso,
  supportsDeEscalate,
  todayBkk,
} from '../utils/clinical';

export type QuickSection =
  | 'create-due'
  | 'due'
  | 'de-escalate'
  | 'continuation'
  | 'consults'
  | 'approvals';

interface QuickDoctorViewProps {
  section: QuickSection;
  db: DatabaseSnapshot;
  currentUser: UserRecord;
  loading: boolean;
  onChangeSection: (section: QuickSection) => void;
  onOpenFullApp: (tab?: 'due' | 'de-escalate' | 'continuation' | 'consults', dueId?: string) => void;
  onRefresh: () => void;
  onRequestMutation: (mutation: PendingMutation) => void;
}

const OTHER_SITES: Array<{ value: string; label: string }> = [
  { value: 'Intra-abdominal', label: 'Intra-abdominal' },
  { value: 'UTI', label: 'UTI' },
  { value: 'Skin/soft tissue', label: 'Skin / Soft tissue' },
  { value: 'Septicemia', label: 'Septicemia' },
  { value: 'Gynecological', label: 'Gynecological' },
  { value: 'Bone/joint', label: 'Bone / Joint' },
  { value: 'CNS', label: 'CNS' },
  { value: 'อื่นๆ', label: 'อื่นๆ' },
];

export function QuickDoctorView({
  section,
  db,
  currentUser,
  loading,
  onChangeSection,
  onOpenFullApp,
  onRefresh,
  onRequestMutation,
}: QuickDoctorViewProps) {
  const isDocLike = currentUser.role === 'doctor' || currentUser.role === 'approver';
  const isApprover = currentUser.role === 'approver';
  const isPharmacist = isPharmacistLike(currentUser.role);

  const dueMap = useMemo(() => new Map(db.dues.map((d) => [d.due_id, d])), [db.dues]);
  const patientMap = useMemo(() => new Map(db.patients.map((p) => [p.hn, p])), [db.patients]);
  const userMap = useMemo(() => new Map(db.users.map((u) => [u.user_id, u])), [db.users]);

  const pendingDues = useMemo(() => {
    return db.dues
      .filter((d) => {
        if (d.fill_status === 'deleted') return false;
        if (isDocLike && d.doctor_id !== currentUser.user_id) return false;
        return d.fill_status === 'pending' || d.fill_status === 'draft';
      })
      .sort((a, b) => {
        const aOv = isOverdue(a.due_date, a.fill_status) ? 0 : 1;
        const bOv = isOverdue(b.due_date, b.fill_status) ? 0 : 1;
        if (aOv !== bOv) return aOv - bOv;
        return (a.due_date || '').localeCompare(b.due_date || '');
      });
  }, [db.dues, isDocLike, currentUser.user_id]);

  const pendingDeEscalates = useMemo(() => {
    return db.deEscalates
      .filter((de) => {
        if (de.status !== 'pending' && de.status !== 'draft') return false;
        const p = dueMap.get(de.due_id);
        if (!p || p.fill_status === 'deleted') return false;
        if (isDocLike && p.doctor_id !== currentUser.user_id) return false;
        return true;
      })
      .sort((a, b) => (a.due_date || '').localeCompare(b.due_date || ''));
  }, [db.deEscalates, dueMap, isDocLike, currentUser.user_id]);

  const pendingContinuations = useMemo(() => {
    return db.continuations
      .filter((ct) => {
        if (ct.status !== 'pending' && ct.status !== 'draft') return false;
        const p = dueMap.get(ct.due_id);
        if (!p || p.fill_status === 'deleted') return false;
        if (isDocLike && p.doctor_id !== currentUser.user_id) return false;
        return true;
      })
      .sort((a, b) => (a.due_date || '').localeCompare(b.due_date || ''));
  }, [db.continuations, dueMap, isDocLike, currentUser.user_id]);

  const pendingApprovals = useMemo(() => {
    if (!isApprover && !isPharmacist) return [];
    return db.continuations
      .filter((ct) => {
        if (ct.status !== 'pending_approval') return false;
        const p = dueMap.get(ct.due_id);
        return Boolean(p && p.fill_status !== 'deleted');
      })
      .sort((a, b) => (a.due_date || '').localeCompare(b.due_date || ''));
  }, [db.continuations, dueMap, isApprover, isPharmacist]);

  const pendingConsults = useMemo(() => {
    return db.consults
      .filter((c) => {
        const p = dueMap.get(c.due_id);
        if (p && p.fill_status === 'deleted') return false;
        if (isDocLike) {
          return (
            c.status === 'open' &&
            (c.doctor_id === currentUser.user_id || p?.doctor_id === currentUser.user_id)
          );
        }
        if (isPharmacist) return c.status === 'replied';
        return c.status === 'open';
      })
      .sort((a, b) => (b.updated_at || b.created_at).localeCompare(a.updated_at || a.created_at));
  }, [db.consults, dueMap, isDocLike, isPharmacist, currentUser.user_id]);

  const getVisitCultures = (due: DueRecord | undefined) => {
    if (!due) return [];
    const ids = new Set<string>([due.due_id]);
    for (const d of db.dues) {
      if (d.fill_status === 'deleted' || d.hn !== due.hn) continue;
      if (due.vn_an && d.vn_an ? d.vn_an === due.vn_an : d.order_date === due.order_date) {
        ids.add(d.due_id);
      }
    }
    return db.cultures.filter((c) => ids.has(c.due_id));
  };

  // Selected item state for Quick DUE / De-escalate / Continuation
  const [selectedDueId, setSelectedDueId] = useState<string | null>(null);
  const [dueForm, setDueForm] = useState<DueRecord | null>(null);
  const [dueError, setDueError] = useState('');

  const [deDrafts, setDeDrafts] = useState<Record<string, DeEscalateRecord>>({});
  const [deError, setDeError] = useState<Record<string, string>>({});

  const [ctDrafts, setCtDrafts] = useState<Record<string, ContinuationRecord>>({});
  const [ctStopDates, setCtStopDates] = useState<Record<string, string>>({});
  const [ctError, setCtError] = useState<Record<string, string>>({});

  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [approvalNotes, setApprovalNotes] = useState<Record<string, string>>({});

  const openQuickDue = (d: DueRecord) => {
    const pt = patientMap.get(d.hn);
    const derivedAge = d.age_year || (pt?.birth_date ? computeAgeFromBirthDate(pt.birth_date) : pt?.age_year || '');
    const dDef = DRUG_LIST.find((x) => x.name === d.drug);
    setSelectedDueId(d.due_id);
    setDueForm({
      ...d,
      age_year: derivedAge,
      route: d.route || 'IV',
      dose_unit: d.dose_unit || dDef?.defaultUnit || 'g',
      indication_type: d.indication_type || (dDef?.allowedTypes.length === 1 ? dDef.allowedTypes[0] : ''),
    });
    setDueError('');
  };

  // ==================== Quick DUE Editor (Doctor Section Only) ====================
  const renderQuickDueEditor = () => {
    if (!selectedDueId || !dueForm) return null;
    const origDue = dueMap.get(selectedDueId);
    if (!origDue) return null;
    const pt = patientMap.get(dueForm.hn);
    const dDef = DRUG_LIST.find((x) => x.name === dueForm.drug);
    const allowedTypes = dDef?.allowedTypes || ['empirical', 'specific'];
    const initialDosePresent = hasInitialDose(origDue);

    const autoCrCl = computeCrCl({
      ageStr: dueForm.age_year,
      sex: pt?.sex || '',
      weightStr: dueForm.weight_kg,
      heightStr: dueForm.height_cm,
      scrStr: dueForm.scr_mg_dl,
    });

    const handleRenalChange = (patch: Partial<DueRecord>) => {
      setDueForm((prev) => {
        if (!prev) return prev;
        const next = { ...prev, ...patch };
        if (patch.crcl_ml_min === undefined) {
          const calc = computeCrCl({
            ageStr: next.age_year,
            sex: pt?.sex || '',
            weightStr: next.weight_kg,
            heightStr: next.height_cm,
            scrStr: next.scr_mg_dl,
          });
          if (calc) next.crcl_ml_min = String(calc.crcl);
        }
        return next;
      });
    };

    const doseEval = evaluateDoseAgainstRules(dueForm, db.doseRules, db.indicationOptions);
    const initEval = initialDosePresent
      ? evaluateDoseAgainstRules(
          {
            ...dueForm,
            dose_value: origDue.initial_dose_value,
            dose_unit: origDue.initial_dose_unit || dueForm.dose_unit,
            route: origDue.initial_route || 'IV',
            interval: origDue.initial_interval,
            loading_dose: origDue.initial_loading_dose,
          },
          db.doseRules,
          db.indicationOptions
        )
      : null;

    const availableOptions = db.indicationOptions.filter(
      (o) => o.active && o.drug === dueForm.drug && o.indication_type === dueForm.indication_type
    );
    const parentOpts = availableOptions.filter((o) => !o.parent_id);
    const childrenByParent = new Map<string, IndicationOptionRecord[]>();
    for (const o of availableOptions) {
      if (o.parent_id) {
        const list = childrenByParent.get(o.parent_id) || [];
        list.push(o);
        childrenByParent.set(o.parent_id, list);
      }
    }

    const emptyCls = (filled: boolean) => (!filled ? ' input-empty' : '');
    const emptyBoxCls = (filled: boolean) => (!filled ? ' choice-box-empty' : '');
    const emptyTag = (filled: boolean) =>
      !filled ? <span className="empty-tag">ยังไม่กรอก</span> : null;

    const toggleSite = (site: string) => {
      setDueForm((prev) =>
        prev
          ? {
              ...prev,
              infection_site: prev.infection_site.includes(site)
                ? prev.infection_site.filter((s) => s !== site)
                : [...prev.infection_site, site],
            }
          : prev
      );
    };

    const toggleLrtiParent = () => {
      setDueForm((prev) => {
        if (!prev) return prev;
        const hasAny =
          prev.infection_site.includes('LRTI') ||
          prev.infection_site.includes('Nosocomial') ||
          prev.infection_site.includes('CAP');
        return {
          ...prev,
          infection_site: hasAny
            ? prev.infection_site.filter((s) => s !== 'LRTI' && s !== 'Nosocomial' && s !== 'CAP')
            : [...prev.infection_site, 'LRTI'],
        };
      });
    };

    const toggleLrtiSub = (sub: 'Nosocomial' | 'CAP') => {
      setDueForm((prev) => {
        if (!prev) return prev;
        const next = new Set(prev.infection_site);
        if (next.has(sub)) next.delete(sub);
        else {
          next.add(sub);
          next.add('LRTI');
        }
        return { ...prev, infection_site: Array.from(next) };
      });
    };

    const toggleInd = (optId: string, parentId?: string, siblingIds?: string[]) => {
      setDueForm((prev) => {
        if (!prev) return prev;
        const next = new Set(prev.indications);
        if (next.has(optId)) next.delete(optId);
        else next.add(optId);
        if (parentId && siblingIds) {
          if (siblingIds.some((sid) => next.has(sid))) next.add(parentId);
          else next.delete(parentId);
        }
        return { ...prev, indications: Array.from(next) };
      });
    };

    const handleQuickDueSubmit = (mode: 'draft' | 'filled') => {
      setDueError('');
      if (mode === 'filled') {
        const missing: string[] = [];
        if (!dueForm.age_year) missing.push('อายุ');
        if (!dueForm.ward) missing.push('หอผู้ป่วย');
        if (dueForm.dialysis === 'none' && !dueForm.aki_status && !dueForm.crcl_ml_min) {
          missing.push('CrCl (หรือติ๊ก AKI / ฟอกไต)');
        }
        if (!dueForm.diagnosis.trim()) missing.push('Diagnosis');
        if (!dueForm.specimen_status) missing.push('สถานะสิ่งส่งตรวจ');
        if (dueForm.infection_site.length === 0) missing.push('ตำแหน่งการติดเชื้อ');
        if (!dueForm.indication_type) missing.push('ประเภทการใช้ยา');
        if (dueForm.indications.length === 0 && !dueForm.indication_other.trim()) {
          missing.push('ข้อบ่งใช้');
        }
        if (!dueForm.dose_value || !dueForm.interval) missing.push('ขนาดยาและ Interval');
        if (missing.length > 0) {
          setDueError(`กรุณากรอกข้อมูลให้ครบก่อนส่ง: ${missing.join(', ')}`);
          return;
        }
      }

      const now = nowBkkIso();
      let resolvedDecision: DoseDecision = dueForm.dose_decision;
      if (initialDosePresent) {
        const modified = isDoseModifiedFromInitial(dueForm);
        if (modified) resolvedDecision = 'adjusted';
        else if (mode === 'filled' && !resolvedDecision) resolvedDecision = 'confirm_initial';
      }

      const doseOrDecisionChanged =
        dueForm.dose_value !== origDue.dose_value ||
        dueForm.dose_unit !== origDue.dose_unit ||
        dueForm.route !== origDue.route ||
        dueForm.interval !== origDue.interval ||
        dueForm.loading_dose !== origDue.loading_dose ||
        resolvedDecision !== origDue.dose_decision;

      const updatedDue: DueRecord = {
        ...dueForm,
        daily_dose_mg: doseEval.dailyDoseMg !== null ? String(doseEval.dailyDoseMg) : '',
        dose_category: doseEval.doseCategory,
        dose_status: doseEval.doseStatus,
        days_of_use: computeDaysOfUse(dueForm.start_date || dueForm.order_date, dueForm.stop_date),
        eval_indication:
          dueForm.eval_indication ||
          (mode === 'filled' ? defaultEvalIndication(dueForm.indications, db.indicationOptions) : ''),
        eval_dose:
          dueForm.eval_dose ||
          (mode === 'filled' ? defaultEvalDoseFromStatus(doseEval.doseStatus) : ''),
        fill_status: mode,
        filled_by: mode === 'filled' ? currentUser.user_id : dueForm.filled_by,
        filled_at: mode === 'filled' ? dueForm.filled_at || now : dueForm.filled_at,
        updated_by: currentUser.user_id,
        updated_at: now,
        initial_daily_dose_mg:
          initialDosePresent && initEval?.dailyDoseMg !== null && initEval?.dailyDoseMg !== undefined
            ? String(initEval.dailyDoseMg)
            : dueForm.initial_daily_dose_mg,
        initial_dose_status:
          initialDosePresent && initEval?.doseStatus
            ? initEval.doseStatus
            : dueForm.initial_dose_status,
        dose_decision: resolvedDecision,
        dose_decision_note: (dueForm.dose_decision_note || '').trim(),
        dose_ack_by: doseOrDecisionChanged ? '' : dueForm.dose_ack_by,
        dose_ack_at: doseOrDecisionChanged ? '' : dueForm.dose_ack_at,
      };

      const existingDeEsc = db.deEscalates.find(
        (de) => de.due_id === dueForm.due_id && de.status !== 'deleted'
      );
      const shouldCreateDeEsc =
        mode === 'filled' &&
        !dueForm.stop_date &&
        supportsDeEscalate(dueForm.drug, dueForm.indication_type) &&
        !existingDeEsc;

      const newDeEsc: DeEscalateRecord | null = shouldCreateDeEsc
        ? {
            deesc_id: generateNextId(
              'DE',
              db.deEscalates.map((x) => x.deesc_id)
            ),
            due_id: dueForm.due_id,
            due_date: addDays(dueForm.start_date || dueForm.order_date, 6),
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
          }
        : null;

      onRequestMutation({
        title: mode === 'filled' ? 'ยืนยันส่งใบ DUE' : 'ยืนยันบันทึกร่างใบ DUE',
        actionDescription: `บันทึกใบ DUE ${dueForm.due_id} (${dueForm.drug} — HN ${dueForm.hn})`,
        targetSheet: newDeEsc ? 'DUE, DeEscalate' : `DUE (${dueForm.due_id})`,
        affectedCount: newDeEsc ? 2 : 1,
        detailLines: [
          ...(doseEval.dailyDoseMg !== null
            ? [`ขนาดยาต่อวัน: ${doseEval.dailyDoseMg.toLocaleString()} mg/day (${doseEval.doseStatus || 'รอตรวจสอบ'})`]
            : []),
          ...(newDeEsc ? [`สร้างใบ De-escalate (${newDeEsc.deesc_id}) อัตโนมัติ`] : []),
        ],
        execute: async () => {
          await updateSheetRow('DUE', dueForm.due_id, serializeDue(updatedDue));
          if (newDeEsc) {
            await appendSheetRows('DeEscalate', [serializeDeEscalate(newDeEsc)]);
          }
          setSelectedDueId(null);
          setDueForm(null);
        },
      });
    };

    const hasLrti =
      dueForm.infection_site.includes('LRTI') ||
      dueForm.infection_site.includes('Nosocomial') ||
      dueForm.infection_site.includes('CAP');

    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              setSelectedDueId(null);
              setDueForm(null);
            }}
          >
            <ArrowLeft size={15} />
            กลับรายการ
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => onOpenFullApp('due', dueForm.due_id)}
          >
            <ExternalLink size={14} />
            เปิดหน้าเต็ม
          </button>
        </div>

        {/* Patient & Drug Compact Header */}
        <div className="card">
          <div className="card-header" style={{ background: '#f0fdfa' }}>
            <div>
              <div style={{ fontWeight: 700, fontSize: '1rem', color: 'var(--brand-primary)' }}>
                {dueForm.drug}
              </div>
              <div style={{ fontSize: '0.84rem' }}>
                <strong>{pt?.full_name || 'ผู้ป่วย'}</strong> • HN <span className="mono">{dueForm.hn}</span>{' '}
                {pt?.sex ? `(${pt.sex})` : ''}
              </div>
              <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                {dueForm.due_id} • เริ่ม {formatThaiDate(dueForm.start_date || dueForm.order_date)} • ครบกำหนด{' '}
                {formatThaiDate(dueForm.due_date)}
              </div>
            </div>
            {isOverdue(dueForm.due_date, dueForm.fill_status) && (
              <span className="badge badge-danger">เกินกำหนด</span>
            )}
          </div>

          <div className="card-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {dueError && (
              <div className="alert alert-danger" role="alert" style={{ marginBottom: 0 }}>
                <AlertCircle size={17} />
                <span>{dueError}</span>
              </div>
            )}

            {/* Demographics & Renal + Auto CrCl */}
            <div className="form-grid" style={{ gap: 10 }}>
              <div className="field col-4">
                <label>อายุ (ปี) {emptyTag(Boolean(dueForm.age_year))}</label>
                <input
                  className={`input${emptyCls(Boolean(dueForm.age_year))}`}
                  type="number"
                  value={dueForm.age_year}
                  onChange={(e) => handleRenalChange({ age_year: e.target.value })}
                />
              </div>
              <div className="field col-4">
                <label>น้ำหนัก (kg) {emptyTag(Boolean(dueForm.weight_kg))}</label>
                <input
                  className={`input${emptyCls(Boolean(dueForm.weight_kg))}`}
                  type="number"
                  step="any"
                  value={dueForm.weight_kg}
                  onChange={(e) => handleRenalChange({ weight_kg: e.target.value })}
                />
              </div>
              <div className="field col-4">
                <label>ส่วนสูง (cm) {emptyTag(Boolean(dueForm.height_cm))}</label>
                <input
                  className={`input${emptyCls(Boolean(dueForm.height_cm))}`}
                  type="number"
                  step="any"
                  value={dueForm.height_cm}
                  onChange={(e) => handleRenalChange({ height_cm: e.target.value })}
                />
              </div>

              <div className="field col-6">
                <label>หอผู้ป่วย {emptyTag(Boolean(dueForm.ward))}</label>
                <select
                  className={`select${emptyCls(Boolean(dueForm.ward))}`}
                  value={dueForm.ward}
                  onChange={(e) => setDueForm({ ...dueForm, ward: e.target.value })}
                >
                  <option value="">-- เลือกวอร์ด --</option>
                  {WARD_LIST.map((w) => (
                    <option key={w} value={w}>
                      {w}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field col-6">
                <label>เตียง {emptyTag(Boolean(dueForm.bed))}</label>
                <input
                  className={`input${emptyCls(Boolean(dueForm.bed))}`}
                  value={dueForm.bed}
                  onChange={(e) => setDueForm({ ...dueForm, bed: e.target.value })}
                />
              </div>

              <div className="field col-4">
                <label>SCr (mg/dL) {emptyTag(Boolean(dueForm.scr_mg_dl))}</label>
                <input
                  className={`input${emptyCls(Boolean(dueForm.scr_mg_dl))}`}
                  type="number"
                  step="any"
                  value={dueForm.scr_mg_dl}
                  onChange={(e) => handleRenalChange({ scr_mg_dl: e.target.value })}
                />
              </div>
              <div className="field col-4">
                <label>
                  CrCl (mL/min) {emptyTag(Boolean(dueForm.crcl_ml_min) || dueForm.dialysis !== 'none' || dueForm.aki_status)}
                </label>
                <input
                  className={`input${emptyCls(Boolean(dueForm.crcl_ml_min) || dueForm.dialysis !== 'none' || dueForm.aki_status)}`}
                  type="number"
                  step="any"
                  value={dueForm.crcl_ml_min}
                  onChange={(e) => setDueForm({ ...dueForm, crcl_ml_min: e.target.value })}
                />
              </div>
              <div className="field col-4">
                <label>การฟอกไต</label>
                <select
                  className="select"
                  value={dueForm.dialysis}
                  onChange={(e) =>
                    setDueForm({ ...dueForm, dialysis: e.target.value as DialysisType })
                  }
                >
                  {DIALYSIS_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {autoCrCl && (
              <div
                style={{
                  fontSize: '0.78rem',
                  color: 'var(--brand-primary)',
                  background: '#f0fdfa',
                  border: '1px solid #99f6e4',
                  borderRadius: 'var(--radius-sm)',
                  padding: '6px 10px',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 8,
                }}
              >
                <span>
                  คำนวณอัตโนมัติ: <strong>{autoCrCl.crcl} mL/min</strong> ({autoCrCl.summary})
                </span>
                {String(autoCrCl.crcl) !== dueForm.crcl_ml_min && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    style={{ padding: '2px 6px', fontSize: '0.74rem' }}
                    onClick={() => setDueForm({ ...dueForm, crcl_ml_min: String(autoCrCl.crcl) })}
                  >
                    ใช้ค่าสูตร
                  </button>
                )}
              </div>
            )}

            {/* AKI Checkbox */}
            <label
              className={`choice-pill ${dueForm.aki_status ? 'selected' : ''}`}
              style={{
                background: dueForm.aki_status ? '#fef2f2' : undefined,
                borderColor: dueForm.aki_status ? '#ef4444' : undefined,
              }}
            >
              <input
                type="checkbox"
                checked={dueForm.aki_status}
                onChange={(e) => setDueForm({ ...dueForm, aki_status: e.target.checked })}
              />
              <span>
                <strong>ภาวะ AKI (Acute Kidney Injury)</strong>{' '}
                <span style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                  {dueForm.dialysis !== 'none'
                    ? '(มีการฟอกไต — ใช้เกณฑ์ตามการฟอกไต)'
                    : '(ใช้ขนาดยาต่ำที่สุดที่แนะนำ ไม่คำนึงถึง CrCl)'}
                </span>
              </span>
            </label>

            {/* Clinical Info */}
            <div className="field">
              <label>การวินิจฉัย (Diagnosis) {emptyTag(Boolean(dueForm.diagnosis.trim()))}</label>
              <input
                className={`input${emptyCls(Boolean(dueForm.diagnosis.trim()))}`}
                placeholder="เช่น HAP, Septic shock, Complicated UTI"
                value={dueForm.diagnosis}
                onChange={(e) => setDueForm({ ...dueForm, diagnosis: e.target.value })}
              />
            </div>

            <div className="form-grid" style={{ gap: 10 }}>
              <div className="field col-6">
                <label>สิ่งส่งตรวจเพาะเชื้อ {emptyTag(Boolean(dueForm.specimen_status))}</label>
                <select
                  className={`select${emptyCls(Boolean(dueForm.specimen_status))}`}
                  value={dueForm.specimen_status}
                  onChange={(e) => setDueForm({ ...dueForm, specimen_status: e.target.value })}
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
                <label>ประวัติแพ้ยา {emptyTag(Boolean(dueForm.allergy.trim()))}</label>
                <input
                  className={`input${emptyCls(Boolean(dueForm.allergy.trim()))}`}
                  placeholder="NKDA หรือระบุชื่อยา"
                  value={dueForm.allergy}
                  onChange={(e) => setDueForm({ ...dueForm, allergy: e.target.value })}
                />
              </div>
            </div>

            {/* Infection Site Hierarchy */}
            <div className={`field${emptyBoxCls(dueForm.infection_site.length > 0)}`} style={{ padding: 10, borderRadius: 'var(--radius-sm)' }}>
              <label>ตำแหน่งการติดเชื้อ {emptyTag(dueForm.infection_site.length > 0)}</label>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 }}>
                <label className={`choice-pill ${hasLrti ? 'selected' : ''}`}>
                  <input type="checkbox" checked={hasLrti} onChange={toggleLrtiParent} />
                  <span><strong>Lower respiratory tract infection (LRTI)</strong></span>
                </label>
                <div style={{ display: 'flex', gap: 8, paddingLeft: 18, flexWrap: 'wrap' }}>
                  <label className={`choice-pill ${dueForm.infection_site.includes('Nosocomial') ? 'selected' : ''}`}>
                    <input
                      type="checkbox"
                      checked={dueForm.infection_site.includes('Nosocomial')}
                      onChange={() => toggleLrtiSub('Nosocomial')}
                    />
                    <span>Nosocomial infection</span>
                  </label>
                  <label className={`choice-pill ${dueForm.infection_site.includes('CAP') ? 'selected' : ''}`}>
                    <input
                      type="checkbox"
                      checked={dueForm.infection_site.includes('CAP')}
                      onChange={() => toggleLrtiSub('CAP')}
                    />
                    <span>CAP</span>
                  </label>
                </div>
                <div className="choice-grid" style={{ marginTop: 2 }}>
                  {OTHER_SITES.filter((s) => !(dueForm.drug === 'Ertapenem' && s.value === 'CNS')).map(
                    (s) => (
                      <label
                        key={s.value}
                        className={`choice-pill ${dueForm.infection_site.includes(s.value) ? 'selected' : ''}`}
                      >
                        <input
                          type="checkbox"
                          checked={dueForm.infection_site.includes(s.value)}
                          onChange={() => toggleSite(s.value)}
                        />
                        <span>{s.label}</span>
                      </label>
                    )
                  )}
                </div>
              </div>
            </div>

            {/* Indication Type & Sub-items */}
            <div className={`field${emptyBoxCls(Boolean(dueForm.indication_type))}`} style={{ padding: 10, borderRadius: 'var(--radius-sm)' }}>
              <label>ประเภทการใช้ยา {emptyTag(Boolean(dueForm.indication_type))}</label>
              <div className="choice-grid" style={{ marginTop: 4 }}>
                {allowedTypes.map((t) => (
                  <label
                    key={t}
                    className={`choice-pill ${dueForm.indication_type === t ? 'selected' : ''}`}
                  >
                    <input
                      type="radio"
                      name="quick-ind-type"
                      checked={dueForm.indication_type === t}
                      onChange={() =>
                        setDueForm({
                          ...dueForm,
                          indication_type: t as IndicationType,
                          indications: [],
                        })
                      }
                    />
                    <span>{INDICATION_TYPE_LABELS[t]}</span>
                  </label>
                ))}
              </div>
            </div>

            {dueForm.indication_type && (
              <div
                className={`field${emptyBoxCls(dueForm.indications.length > 0 || Boolean(dueForm.indication_other.trim()))}`}
                style={{ padding: 10, borderRadius: 'var(--radius-sm)' }}
              >
                <label>
                  ข้อบ่งใช้ (เลือกได้หลายข้อ) {emptyTag(dueForm.indications.length > 0 || Boolean(dueForm.indication_other.trim()))}
                </label>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 }}>
                  {parentOpts.map((pOpt) => {
                    const kids = childrenByParent.get(pOpt.option_id) || [];
                    const kidIds = kids.map((k) => k.option_id);
                    const pChecked = dueForm.indications.includes(pOpt.option_id);
                    return (
                      <div key={pOpt.option_id} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <label className={`choice-pill ${pChecked ? 'selected' : ''}`}>
                          <input
                            type="checkbox"
                            checked={pChecked}
                            onChange={() => {
                              if (kids.length === 0) {
                                toggleInd(pOpt.option_id);
                              } else if (pChecked) {
                                setDueForm((prev) =>
                                  prev
                                    ? {
                                        ...prev,
                                        indications: prev.indications.filter(
                                          (id) => id !== pOpt.option_id && !kidIds.includes(id)
                                        ),
                                      }
                                    : prev
                                );
                              }
                            }}
                          />
                          <span>
                            <strong>{pOpt.text}</strong>
                            {kids.length > 0 && (
                              <span style={{ fontSize: '0.74rem', color: 'var(--text-muted)', marginLeft: 4 }}>
                                (เลือกหัวข้อย่อยด้านล่าง)
                              </span>
                            )}
                          </span>
                        </label>
                        {kids.length > 0 && (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, paddingLeft: 18 }}>
                            {kids.map((k) => (
                              <label
                                key={k.option_id}
                                className={`choice-pill ${dueForm.indications.includes(k.option_id) ? 'selected' : ''}`}
                              >
                                <input
                                  type="checkbox"
                                  checked={dueForm.indications.includes(k.option_id)}
                                  onChange={() => toggleInd(k.option_id, pOpt.option_id, kidIds)}
                                />
                                <span>{k.text}</span>
                              </label>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
                <input
                  className="input"
                  style={{ marginTop: 8 }}
                  placeholder="ข้อบ่งใช้อื่นๆ (ถ้ามี)..."
                  value={dueForm.indication_other}
                  onChange={(e) => setDueForm({ ...dueForm, indication_other: e.target.value })}
                />
              </div>
            )}

            {/* Dose & Confirm/Adjust Box */}
            {initialDosePresent && (
              <div
                style={{
                  background: '#eff6ff',
                  border: '1px solid #bfdbfe',
                  borderRadius: 'var(--radius-sm)',
                  padding: '10px 12px',
                  fontSize: '0.84rem',
                }}
              >
                <div style={{ fontWeight: 700, color: '#1e40af', marginBottom: 4 }}>
                  ขนาดยาตามออเดอร์เดิม (เภสัชกรบันทึกไว้):
                </div>
                <div>
                  <strong>
                    {formatRegimenSummary(
                      origDue.initial_dose_value,
                      origDue.initial_dose_unit,
                      origDue.initial_route,
                      origDue.initial_interval,
                      origDue.initial_loading_dose
                    )}
                  </strong>
                  {initEval?.doseStatus && (
                    <span
                      className={`badge ${
                        initEval.doseStatus === 'เหมาะสม' ? 'badge-success' : 'badge-danger'
                      }`}
                      style={{ marginLeft: 8 }}
                    >
                      {initEval.doseStatus}
                    </span>
                  )}
                </div>
                <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className={`btn btn-sm ${
                      dueForm.dose_decision === 'confirm_initial' ? 'btn-primary' : ''
                    }`}
                    onClick={() =>
                      setDueForm({
                        ...dueForm,
                        dose_value: origDue.initial_dose_value,
                        dose_unit: origDue.initial_dose_unit || dueForm.dose_unit,
                        route: origDue.initial_route || 'IV',
                        interval: origDue.initial_interval,
                        loading_dose: origDue.initial_loading_dose,
                        dose_decision: 'confirm_initial',
                      })
                    }
                  >
                    ยืนยันใช้ขนาดเดิม
                  </button>
                  <button
                    type="button"
                    className={`btn btn-sm ${
                      dueForm.dose_decision === 'adjusted' ? 'btn-primary' : ''
                    }`}
                    onClick={() => setDueForm({ ...dueForm, dose_decision: 'adjusted' })}
                  >
                    ปรับเปลี่ยนขนาดยา
                  </button>
                </div>
              </div>
            )}

            <div className="form-grid" style={{ gap: 10 }}>
              <div className="field col-6">
                <label>ขนาดยาต่อครั้ง {emptyTag(Boolean(dueForm.dose_value))}</label>
                <div style={{ display: 'flex', gap: 6 }}>
                  <input
                    className={`input${emptyCls(Boolean(dueForm.dose_value))}`}
                    type="number"
                    step="any"
                    value={dueForm.dose_value}
                    onChange={(e) => setDueForm({ ...dueForm, dose_value: e.target.value })}
                  />
                  <select
                    className="select"
                    style={{ width: 72, flexShrink: 0 }}
                    value={dueForm.dose_unit}
                    onChange={(e) =>
                      setDueForm({ ...dueForm, dose_unit: e.target.value as DoseUnit })
                    }
                  >
                    <option value="mg">mg</option>
                    <option value="g">g</option>
                  </select>
                </div>
              </div>
              <div className="field col-3">
                <label>Route</label>
                <select
                  className="select"
                  value={dueForm.route}
                  onChange={(e) =>
                    setDueForm({ ...dueForm, route: e.target.value as DrugRoute })
                  }
                >
                  <option value="IV">IV</option>
                  <option value="PO">PO</option>
                  <option value="NB">NB</option>
                </select>
              </div>
              <div className="field col-3">
                <label>Interval {emptyTag(Boolean(dueForm.interval))}</label>
                <select
                  className={`select${emptyCls(Boolean(dueForm.interval))}`}
                  value={dueForm.interval}
                  onChange={(e) => setDueForm({ ...dueForm, interval: e.target.value })}
                >
                  <option value="">--</option>
                  {INTERVAL_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.value}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Live Dose Result */}
            <div
              className={`alert ${
                doseEval.doseStatus === 'เหมาะสม'
                  ? 'alert-success'
                  : doseEval.doseStatus
                  ? 'alert-warning'
                  : 'alert-info'
              }`}
              style={{ marginBottom: 0, fontSize: '0.84rem' }}
            >
              <div>
                <strong>ประเมินขนาดยาอัตโนมัติ:</strong>{' '}
                {doseEval.doseStatus ? (
                  <strong>{doseEval.doseStatus}</strong>
                ) : (
                  'รอข้อมูลครบ'
                )}
                {doseEval.usedAkiLowestRule && (
                  <span className="badge badge-danger" style={{ marginLeft: 6 }}>
                    AKI: เกณฑ์ต่ำสุด
                  </span>
                )}
                <div style={{ marginTop: 2 }}>{doseEval.explanation}</div>
              </div>
            </div>

            {initialDosePresent && (
              <div className="field">
                <label>หมายเหตุการยืนยัน / ปรับขนาดยา (ไม่บังคับ)</label>
                <input
                  className="input"
                  placeholder="เช่น ปรับตามค่า CrCl / ติดตามอาการ..."
                  value={dueForm.dose_decision_note}
                  onChange={(e) =>
                    setDueForm({ ...dueForm, dose_decision_note: e.target.value })
                  }
                />
              </div>
            )}

            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap', paddingTop: 6 }}>
              <button
                type="button"
                className="btn"
                onClick={() => handleQuickDueSubmit('draft')}
              >
                <Save size={15} />
                บันทึกร่าง
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => handleQuickDueSubmit('filled')}
              >
                <Send size={15} />
                ส่งใบ DUE
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  };

  // ==================== Section Renderers ====================

  const renderDueList = () => {
    if (selectedDueId && dueForm) return renderQuickDueEditor();
    if (pendingDues.length === 0) {
      return (
        <div className="card">
          <div className="card-body empty-state">
            <CheckCircle2 size={36} style={{ color: 'var(--success-text)', marginBottom: 8 }} />
            <div style={{ fontWeight: 600 }}>ไม่มีใบ DUE หลักค้างกรอกครับ</div>
          </div>
        </div>
      );
    }
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {pendingDues.map((d) => {
          const pt = patientMap.get(d.hn);
          const ov = isOverdue(d.due_date, d.fill_status);
          return (
            <div
              key={d.due_id}
              className="card"
              style={{
                borderColor: ov ? 'var(--danger-border)' : undefined,
                cursor: 'pointer',
              }}
              onClick={() => openQuickDue(d)}
            >
              <div className="card-body" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                    <span className="badge badge-info">{d.drug}</span>
                    {ov ? (
                      <span className="badge badge-danger">เกินกำหนด</span>
                    ) : (
                      <span className="badge badge-warning">
                        {d.fill_status === 'draft' ? 'ร่าง' : 'รอกรอก'}
                      </span>
                    )}
                    <span className="mono" style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>
                      {d.due_id}
                    </span>
                  </div>
                  <div style={{ fontWeight: 700, marginTop: 4 }}>
                    {pt?.full_name || 'ไม่พบชื่อ'} (HN {d.hn})
                  </div>
                  <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                    {d.ward || 'ยังไม่ระบุวอร์ด'} • ครบกำหนด {formatThaiDate(d.due_date)}
                  </div>
                  {hasInitialDose(d) && (
                    <div style={{ fontSize: '0.78rem', color: '#1d4ed8', marginTop: 2 }}>
                      ออเดอร์เดิม:{' '}
                      {formatRegimenSummary(
                        d.initial_dose_value,
                        d.initial_dose_unit,
                        d.initial_route,
                        d.initial_interval,
                        d.initial_loading_dose
                      )}
                    </div>
                  )}
                </div>
                <button type="button" className="btn btn-primary btn-sm" style={{ flexShrink: 0 }}>
                  ตอบ
                </button>
              </div>
            </div>
          );
        })}
      </div>
    );
  };

  const renderDeEscalateQuick = () => {
    if (pendingDeEscalates.length === 0) {
      return (
        <div className="card">
          <div className="card-body empty-state">
            <CheckCircle2 size={36} style={{ color: 'var(--success-text)', marginBottom: 8 }} />
            <div style={{ fontWeight: 600 }}>ไม่มีใบ De-escalate ค้างกรอกครับ</div>
          </div>
        </div>
      );
    }

    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {pendingDeEscalates.map((rec) => {
          const d = deDrafts[rec.deesc_id] || rec;
          const parent = dueMap.get(rec.due_id);
          const pt = parent ? patientMap.get(parent.hn) : undefined;
          const cultures = getVisitCultures(parent);
          const err = deError[rec.deesc_id] || '';
          const setRec = (patch: Partial<DeEscalateRecord>) =>
            setDeDrafts((prev) => ({ ...prev, [rec.deesc_id]: { ...d, ...patch } }));

          const setAction = (act: DeEscalateActionType) => {
            setRec({
              action_type: act,
              ...(act !== 'de_escalate' ? { deesc_drug: '', deesc_dose: '' } : {}),
              ...(act !== 'confirm_same' ? { confirm_reason: '', confirm_reason_other: '' } : {}),
              ...(act !== 'switch_drug' ? { new_drug: '', new_dose: '' } : {}),
            });
          };

          const submitDe = () => {
            setDeError((prev) => ({ ...prev, [rec.deesc_id]: '' }));
            if (!d.action_type) {
              setDeError((prev) => ({ ...prev, [rec.deesc_id]: 'กรุณาเลือกแนวทางการใช้ยา (1, 2 หรือ 3)' }));
              return;
            }
            if (d.action_type === 'de_escalate' && (!d.deesc_drug.trim() || !d.deesc_dose.trim())) {
              setDeError((prev) => ({ ...prev, [rec.deesc_id]: 'กรุณาระบุชื่อยาและขนาดยาที่ De-escalate' }));
              return;
            }
            if (d.action_type === 'confirm_same') {
              if (!d.confirm_reason) {
                setDeError((prev) => ({ ...prev, [rec.deesc_id]: 'กรุณาเลือกเหตุผลยืนยันยาเดิม 1 ข้อ' }));
                return;
              }
              if (d.confirm_reason === 'other' && !d.confirm_reason_other.trim()) {
                setDeError((prev) => ({ ...prev, [rec.deesc_id]: 'กรุณาระบุเหตุผลอื่น' }));
                return;
              }
            }
            if (d.action_type === 'switch_drug' && (!d.new_drug.trim() || !d.new_dose.trim())) {
              setDeError((prev) => ({ ...prev, [rec.deesc_id]: 'กรุณาระบุชื่อยาและขนาดยาใหม่' }));
              return;
            }
            const now = nowBkkIso();
            const updated: DeEscalateRecord = {
              ...d,
              status: 'filled',
              filled_by: currentUser.user_id,
              filled_at: d.filled_at || now,
              updated_by: currentUser.user_id,
              updated_at: now,
            };
            onRequestMutation({
              title: 'ยืนยันส่งใบ De-escalate',
              actionDescription: `บันทึกใบ De-escalate ${d.deesc_id} (${parent?.drug || ''} — HN ${parent?.hn || ''})`,
              targetSheet: `DeEscalate (${d.deesc_id})`,
              affectedCount: 1,
              execute: async () => {
                await updateSheetRow('DeEscalate', d.deesc_id, serializeDeEscalate(updated));
              },
            });
          };

          return (
            <div key={rec.deesc_id} className="card">
              <div className="card-header" style={{ background: '#fffbeb' }}>
                <div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                    <span className="badge badge-info">{parent?.drug || '-'}</span>
                    <span className="badge badge-warning">De-escalate (วันที่ 6)</span>
                    {isOverdue(rec.due_date, rec.status) && (
                      <span className="badge badge-danger">เกินกำหนด</span>
                    )}
                  </div>
                  <div style={{ fontWeight: 700, marginTop: 4 }}>
                    {pt?.full_name || '-'} (HN {parent?.hn || '-'})
                  </div>
                  <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                    {parent?.ward || '-'} • กำหนด {formatThaiDate(rec.due_date)}
                  </div>
                </div>
              </div>

              <div className="card-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {cultures.length > 0 && (
                  <div
                    style={{
                      background: 'var(--bg-muted)',
                      borderRadius: 'var(--radius-sm)',
                      padding: '8px 10px',
                      fontSize: '0.8rem',
                    }}
                  >
                    <strong>ผลเพาะเชื้อ ({cultures.length}):</strong>
                    {cultures.map((c) => (
                      <div key={c.culture_id} style={{ marginTop: 2 }}>
                        • {c.specimen_type}: <strong>{c.organisms.join(', ') || '-'}</strong>
                        {c.susceptible_drugs.length > 0 ? ` (S: ${c.susceptible_drugs.join(', ')})` : ''}
                        {c.resistant_drugs.length > 0 ? ` (R: ${c.resistant_drugs.join(', ')})` : ''}
                      </div>
                    ))}
                  </div>
                )}

                {err && (
                  <div className="alert alert-danger" style={{ marginBottom: 0 }}>
                    <AlertCircle size={16} />
                    <span>{err}</span>
                  </div>
                )}

                <label className={`choice-pill ${d.action_type === 'de_escalate' ? 'selected' : ''}`}>
                  <input
                    type="radio"
                    name={`de-act-${rec.deesc_id}`}
                    checked={d.action_type === 'de_escalate'}
                    onChange={() => setAction('de_escalate')}
                  />
                  <span><strong>1. สามารถ De-escalate ยาได้</strong></span>
                </label>
                {d.action_type === 'de_escalate' && (
                  <div className="form-grid" style={{ gap: 8, paddingLeft: 12 }}>
                    <div className="field col-6">
                      <input
                        className="input"
                        placeholder="ชื่อยาที่เปลี่ยน"
                        value={d.deesc_drug}
                        onChange={(e) => setRec({ deesc_drug: e.target.value })}
                      />
                    </div>
                    <div className="field col-6">
                      <input
                        className="input"
                        placeholder="ขนาดยา (เช่น 1 g q8h)"
                        value={d.deesc_dose}
                        onChange={(e) => setRec({ deesc_dose: e.target.value })}
                      />
                    </div>
                  </div>
                )}

                <label className={`choice-pill ${d.action_type === 'confirm_same' ? 'selected' : ''}`}>
                  <input
                    type="radio"
                    name={`de-act-${rec.deesc_id}`}
                    checked={d.action_type === 'confirm_same'}
                    onChange={() => setAction('confirm_same')}
                  />
                  <span><strong>2. ยืนยันการใช้ยาปฏิชีวนะเดิม (เลือก 1 เหตุผล)</strong></span>
                </label>
                {d.action_type === 'confirm_same' && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingLeft: 14 }}>
                    {DEESCALATE_CONFIRM_REASONS.map((r) => (
                      <label
                        key={r.value}
                        className={`choice-pill ${d.confirm_reason === r.value ? 'selected' : ''}`}
                      >
                        <input
                          type="radio"
                          name={`de-reason-${rec.deesc_id}`}
                          checked={d.confirm_reason === r.value}
                          onChange={() =>
                            setRec({
                              confirm_reason: r.value as DeEscalateConfirmReason,
                              ...(r.value !== 'other' ? { confirm_reason_other: '' } : {}),
                            })
                          }
                        />
                        <span style={{ fontSize: '0.84rem' }}>{r.label}</span>
                      </label>
                    ))}
                    {d.confirm_reason === 'other' && (
                      <input
                        className="input"
                        placeholder="ระบุเหตุผลอื่น..."
                        value={d.confirm_reason_other}
                        onChange={(e) => setRec({ confirm_reason_other: e.target.value })}
                      />
                    )}
                  </div>
                )}

                <label className={`choice-pill ${d.action_type === 'switch_drug' ? 'selected' : ''}`}>
                  <input
                    type="radio"
                    name={`de-act-${rec.deesc_id}`}
                    checked={d.action_type === 'switch_drug'}
                    onChange={() => setAction('switch_drug')}
                  />
                  <span><strong>3. เปลี่ยนยากลุ่มใหม่</strong></span>
                </label>
                {d.action_type === 'switch_drug' && (
                  <div className="form-grid" style={{ gap: 8, paddingLeft: 12 }}>
                    <div className="field col-6">
                      <input
                        className="input"
                        placeholder="ชื่อยาใหม่"
                        value={d.new_drug}
                        onChange={(e) => setRec({ new_drug: e.target.value })}
                      />
                    </div>
                    <div className="field col-6">
                      <input
                        className="input"
                        placeholder="ขนาดยาใหม่"
                        value={d.new_dose}
                        onChange={(e) => setRec({ new_dose: e.target.value })}
                      />
                    </div>
                  </div>
                )}

                <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                  <button type="button" className="btn btn-primary btn-sm" onClick={submitDe}>
                    <Send size={14} />
                    ส่งใบ De-escalate
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    );
  };

  const renderContinuationQuick = () => {
    if (pendingContinuations.length === 0) {
      return (
        <div className="card">
          <div className="card-body empty-state">
            <CheckCircle2 size={36} style={{ color: 'var(--success-text)', marginBottom: 8 }} />
            <div style={{ fontWeight: 600 }}>ไม่มีใบขอใช้ยาต่อเนื่องค้างกรอกครับ</div>
          </div>
        </div>
      );
    }

    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {pendingContinuations.map((rec) => {
          const parent = dueMap.get(rec.due_id);
          const scheduledDay = getContinuationDayNumber(rec.round_no);
          const elapsed =
            parent && (parent.start_date || parent.order_date)
              ? diffDays(parent.start_date || parent.order_date, todayBkk())
              : null;
          const defaultDay =
            rec.review_day ||
            (elapsed !== null && elapsed >= 0 ? String(elapsed + 1) : String(scheduledDay));
          const d = ctDrafts[rec.cont_id] || { ...rec, review_day: defaultDay };
          const pt = parent ? patientMap.get(parent.hn) : undefined;
          const cultures = getVisitCultures(parent);
          const err = ctError[rec.cont_id] || '';
          const isSelfApproving = isApprover && parent?.doctor_id === currentUser.user_id;
          const parentBaseStart = parent ? parent.start_date || parent.order_date : '';
          const isStopOrSwitch =
            d.review_action === 'stop' ||
            d.review_action === 'switch_iv' ||
            d.review_action === 'switch_po';
          const stopDateVal = ctStopDates[rec.cont_id] ?? parent?.stop_date ?? todayBkk();
          const liveStopDays =
            isStopOrSwitch && stopDateVal
              ? computeDaysOfUse(parentBaseStart, stopDateVal)
              : '';

          const setRec = (patch: Partial<ContinuationRecord>) =>
            setCtDrafts((prev) => ({ ...prev, [rec.cont_id]: { ...d, ...patch } }));

          const submitCt = () => {
            setCtError((prev) => ({ ...prev, [rec.cont_id]: '' }));
            if (!d.review_action) {
              setCtError((prev) => ({ ...prev, [rec.cont_id]: 'กรุณาเลือกแนวทางการรักษา' }));
              return;
            }
            if (d.review_action === 'confirm_continue' && !d.confirm_tx_type) {
              setCtError((prev) => ({
                ...prev,
                [rec.cont_id]: 'กรุณาเลือก Empirical Tx หรือ Specific Tx',
              }));
              return;
            }
            if (isStopOrSwitch) {
              if (!stopDateVal.trim()) {
                setCtError((prev) => ({ ...prev, [rec.cont_id]: 'กรุณาระบุวันที่หยุดยาเดิม' }));
                return;
              }
              if (parentBaseStart && stopDateVal < parentBaseStart) {
                setCtError((prev) => ({
                  ...prev,
                  [rec.cont_id]: `วันที่หยุดยาต้องไม่ก่อนวันเริ่มยา (${formatThaiDate(parentBaseStart)})`,
                }));
                return;
              }
            }
            const now = nowBkkIso();
            let nextStatus: ContinuationStatus = 'filled';
            let nextAppr: ContinuationRecord['approval_status'] = 'not_required';
            let nextApprBy = '';
            let nextApprAt = '';
            if (d.review_action === 'confirm_continue') {
              if (isSelfApproving) {
                nextStatus = 'approved';
                nextAppr = 'approved';
                nextApprBy = currentUser.user_id;
                nextApprAt = now;
              } else {
                nextStatus = 'pending_approval';
                nextAppr = 'pending';
              }
            }
            const updated: ContinuationRecord = {
              ...d,
              status: nextStatus,
              approval_status: nextAppr,
              approved_by: nextApprBy,
              approved_at: nextApprAt,
              filled_by: currentUser.user_id,
              filled_at: d.filled_at || now,
              updated_by: currentUser.user_id,
              updated_at: now,
            };

            const cascadeUpdates: Array<{
              tabName: 'DUE' | 'DeEscalate' | 'Continuation';
              keyValue: string;
              rowValues: string[];
            }> = [
              {
                tabName: 'Continuation',
                keyValue: d.cont_id,
                rowValues: serializeContinuation(updated),
              },
            ];

            let syncedDays = '';
            let canceledDe = 0;
            let canceledCont = 0;

            if (isStopOrSwitch && parent) {
              syncedDays = computeDaysOfUse(parentBaseStart, stopDateVal);
              cascadeUpdates.push({
                tabName: 'DUE',
                keyValue: parent.due_id,
                rowValues: serializeDue({
                  ...parent,
                  stop_date: stopDateVal,
                  days_of_use: syncedDays,
                  updated_by: currentUser.user_id,
                  updated_at: now,
                }),
              });

              const toCancel = findSubFormsToCancelOnStop(
                parent.due_id,
                stopDateVal,
                db.deEscalates,
                db.continuations,
                { startDate: parentBaseStart, excludeContId: d.cont_id }
              );
              for (const de of toCancel.deEscalatesToCancel) {
                canceledDe += 1;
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
              for (const ct of toCancel.continuationsToCancel) {
                canceledCont += 1;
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
            }

            const targetTabs = Array.from(new Set(cascadeUpdates.map((u) => u.tabName)));

            onRequestMutation({
              title:
                nextStatus === 'pending_approval'
                  ? 'ยืนยันส่งใบขอใช้ยาต่อให้ผู้อนุมัติ'
                  : isStopOrSwitch
                  ? 'ยืนยันบันทึกผลและหยุดยาในใบ DUE'
                  : 'ยืนยันบันทึกผล Review treatment',
              actionDescription: `Review treatment รอบ ${d.round_no} (Day ${d.review_day}) — ${parent?.drug || ''} (HN ${parent?.hn || ''})`,
              targetSheet: targetTabs.length > 1 ? targetTabs.join(', ') : `Continuation (${d.cont_id})`,
              affectedCount: cascadeUpdates.length,
              detailLines: [
                ...(isStopOrSwitch
                  ? [
                      `วันหยุดยา: ${formatThaiDate(stopDateVal)}${syncedDays ? ` (รวม ${syncedDays} วัน)` : ''} — บันทึกลงใบ DUE และสิ้นสุดการขอใช้ยาต่อเนื่อง`,
                    ]
                  : []),
                ...(canceledDe > 0
                  ? ['หยุดยาก่อน 6 วัน → ปิดใบ De-escalate เป็น "ไม่ต้องทำ" อัตโนมัติ']
                  : []),
                ...(canceledCont > 0
                  ? [`ปิดใบขอใช้ยาต่อเนื่องรอบอื่น ${canceledCont} ใบ เป็น "ไม่ต้องทำ"`]
                  : []),
              ],
              execute: async () => {
                if (cascadeUpdates.length > 1) {
                  await batchUpdateRanges(cascadeUpdates);
                } else {
                  await updateSheetRow('Continuation', d.cont_id, serializeContinuation(updated));
                }
              },
            });
          };

          return (
            <div key={rec.cont_id} className="card">
              <div className="card-header" style={{ background: '#eff6ff' }}>
                <div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                    <span className="badge badge-info">{parent?.drug || '-'}</span>
                    <span className="badge badge-warning">
                      รอบที่ {rec.round_no} (Day {d.review_day})
                    </span>
                    {isOverdue(rec.due_date, rec.status) && (
                      <span className="badge badge-danger">เกินกำหนด</span>
                    )}
                  </div>
                  <div style={{ fontWeight: 700, marginTop: 4 }}>
                    {pt?.full_name || '-'} (HN {parent?.hn || '-'})
                  </div>
                  <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                    {parent?.ward || '-'} • กำหนด {formatThaiDate(rec.due_date)}
                  </div>
                </div>
              </div>

              <div className="card-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {cultures.length > 0 && (
                  <div
                    style={{
                      background: 'var(--bg-muted)',
                      borderRadius: 'var(--radius-sm)',
                      padding: '8px 10px',
                      fontSize: '0.8rem',
                    }}
                  >
                    <strong>ผลเพาะเชื้อ ({cultures.length}):</strong>
                    {cultures.map((c) => (
                      <div key={c.culture_id} style={{ marginTop: 2 }}>
                        • {c.specimen_type}: <strong>{c.organisms.join(', ') || '-'}</strong>
                      </div>
                    ))}
                  </div>
                )}

                {err && (
                  <div className="alert alert-danger" style={{ marginBottom: 0 }}>
                    <AlertCircle size={16} />
                    <span>{err}</span>
                  </div>
                )}

                {(
                  [
                    { val: 'confirm_continue', label: 'ยืนยันใช้ยาเดิมต่อ (ส่งขออนุมัติ)' },
                    { val: 'switch_iv', label: 'เปลี่ยนเป็นยาฉีดอื่น' },
                    { val: 'switch_po', label: 'เปลี่ยนเป็นยารับประทาน (Step-down PO)' },
                    { val: 'stop', label: 'หยุดใช้ยา (Stop)' },
                  ] as Array<{ val: ContinuationReviewAction; label: string }>
                ).map((opt) => (
                  <label
                    key={opt.val}
                    className={`choice-pill ${d.review_action === opt.val ? 'selected' : ''}`}
                  >
                    <input
                      type="radio"
                      name={`ct-act-${rec.cont_id}`}
                      checked={d.review_action === opt.val}
                      onChange={() => {
                        if (
                          (opt.val === 'stop' || opt.val === 'switch_iv' || opt.val === 'switch_po') &&
                          !ctStopDates[rec.cont_id]
                        ) {
                          setCtStopDates((prev) => ({
                            ...prev,
                            [rec.cont_id]: parent?.stop_date || todayBkk(),
                          }));
                        }
                        setRec({
                          review_action: opt.val,
                          ...(opt.val !== 'confirm_continue' ? { confirm_tx_type: '' } : {}),
                        });
                      }}
                    />
                    <span>{opt.label}</span>
                  </label>
                ))}

                {d.review_action === 'confirm_continue' && (
                  <div style={{ display: 'flex', gap: 8, paddingLeft: 14, flexWrap: 'wrap' }}>
                    {(['empirical', 'specific'] as Array<Exclude<ContinuationTxType, ''>>).map(
                      (tx) => (
                        <label
                          key={tx}
                          className={`choice-pill ${d.confirm_tx_type === tx ? 'selected' : ''}`}
                        >
                          <input
                            type="radio"
                            name={`ct-tx-${rec.cont_id}`}
                            checked={d.confirm_tx_type === tx}
                            onChange={() => setRec({ confirm_tx_type: tx })}
                          />
                          <span>{tx === 'empirical' ? 'Empirical Tx' : 'Specific Tx'}</span>
                        </label>
                      )
                    )}
                  </div>
                )}

                {isStopOrSwitch && (
                  <div
                    style={{
                      background: '#fffbeb',
                      border: '1px solid #fde68a',
                      borderRadius: 'var(--radius-sm)',
                      padding: '10px 12px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                    }}
                  >
                    <div className="field" style={{ margin: 0 }}>
                      <label style={{ fontSize: '0.82rem', fontWeight: 700, color: '#92400e' }}>
                        วันที่หยุดยาเดิม ({parent?.drug || 'ยาควบคุม'}) <span className="req-star">*</span>
                      </label>
                      <ThaiDateInput
                        className="input"
                        min={parentBaseStart || undefined}
                        value={stopDateVal}
                        onChange={(val) =>
                          setCtStopDates((prev) => ({ ...prev, [rec.cont_id]: val }))
                        }
                      />
                    </div>
                    <div style={{ fontSize: '0.76rem', color: '#92400e' }}>
                      {liveStopDays ? `รวมใช้ยา ${liveStopDays} วัน • ` : ''}
                      จะบันทึกวันหยุดยาลงใบ DUE และสิ้นสุดการขอใช้ยาต่อเนื่องอัตโนมัติ
                    </div>
                  </div>
                )}

                <input
                  className="input"
                  placeholder="อาการทางคลินิก / ผลแล็บโดยสรุป (ถ้ามี)"
                  value={d.clinical_status}
                  onChange={(e) => setRec({ clinical_status: e.target.value })}
                />
                <input
                  className="input"
                  placeholder="เหตุผล / ชื่อยาที่เปลี่ยน / แผนระยะเวลา (ถ้ามี)"
                  value={d.continue_reason}
                  onChange={(e) => setRec({ continue_reason: e.target.value })}
                />

                <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                  <button type="button" className="btn btn-primary btn-sm" onClick={submitCt}>
                    <Send size={14} />
                    {d.review_action === 'confirm_continue' && !isSelfApproving
                      ? 'ส่งขออนุมัติใช้ยาต่อ'
                      : isStopOrSwitch
                      ? 'บันทึกและหยุดยา'
                      : 'บันทึก Review treatment'}
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    );
  };

  const renderConsultsQuick = () => {
    if (pendingConsults.length === 0) {
      return (
        <div className="card">
          <div className="card-body empty-state">
            <CheckCircle2 size={36} style={{ color: 'var(--success-text)', marginBottom: 8 }} />
            <div style={{ fontWeight: 600 }}>ไม่มี Consult รอตอบกลับครับ</div>
          </div>
        </div>
      );
    }

    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {pendingConsults.map((c: ConsultRecord) => {
          const due = dueMap.get(c.due_id);
          const pt = patientMap.get(c.hn || due?.hn || '');
          const pharmName = userMap.get(c.pharmacist_id)?.name || c.pharmacist_id;
          const replyText =
            replyDrafts[c.consult_id] !== undefined ? replyDrafts[c.consult_id] : c.doctor_reply;

          const sendReply = () => {
            if (!replyText.trim()) return;
            const now = nowBkkIso();
            const updated: ConsultRecord = {
              ...c,
              status: 'replied',
              doctor_reply: replyText.trim(),
              replied_by: currentUser.user_id,
              replied_at: now,
              updated_at: now,
            };
            onRequestMutation({
              title: 'ยืนยันส่งคำตอบกลับ Consult เภสัชกร',
              actionDescription: `ตอบกลับ Consult ${c.consult_id} (${due?.drug || ''} — HN ${c.hn})`,
              targetSheet: `Consults (${c.consult_id})`,
              affectedCount: 1,
              detailLines: [`คำตอบแพทย์: ${replyText.trim()}`],
              execute: async () => {
                await updateSheetRow('Consults', c.consult_id, serializeConsult(updated));
                setReplyDrafts((prev) => {
                  const next = { ...prev };
                  delete next[c.consult_id];
                  return next;
                });
              },
            });
          };

          const resolveConsult = () => {
            const now = nowBkkIso();
            onRequestMutation({
              title: 'ยืนยันรับทราบและปิด Consult',
              actionDescription: `ปิดเคส Consult ${c.consult_id}`,
              targetSheet: `Consults (${c.consult_id})`,
              affectedCount: 1,
              execute: async () => {
                await updateSheetRow(
                  'Consults',
                  c.consult_id,
                  serializeConsult({ ...c, status: 'resolved', updated_at: now })
                );
              },
            });
          };

          return (
            <div key={c.consult_id} className="card" style={{ borderColor: '#c4b5fd' }}>
              <div className="card-header" style={{ background: '#f5f3ff' }}>
                <div>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                    {due && <span className="badge badge-info">{due.drug}</span>}
                    <span className="mono badge badge-neutral">{c.consult_id}</span>
                  </div>
                  <div style={{ fontWeight: 700, marginTop: 4 }}>
                    {pt?.full_name || '-'} (HN {c.hn})
                  </div>
                  <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                    จากเภสัชกร: {pharmName} • {formatThaiDate(c.created_at)}
                  </div>
                </div>
                {due && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => onOpenFullApp('due', due.due_id)}
                  >
                    <ExternalLink size={14} />
                  </button>
                )}
              </div>

              <div className="card-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div
                  style={{
                    background: '#fffbeb',
                    border: '1px solid #fde68a',
                    borderRadius: 'var(--radius-sm)',
                    padding: '10px 12px',
                    fontSize: '0.9rem',
                    whiteSpace: 'pre-wrap',
                  }}
                >
                  {c.message}
                </div>

                {c.doctor_reply && (
                  <div
                    style={{
                      background: '#f0fdf4',
                      border: '1px solid var(--success-border)',
                      borderRadius: 'var(--radius-sm)',
                      padding: '8px 12px',
                      fontSize: '0.88rem',
                      whiteSpace: 'pre-wrap',
                    }}
                  >
                    <strong>คำตอบแพทย์:</strong> {c.doctor_reply}
                  </div>
                )}

                {c.status === 'open' ? (
                  <>
                    <textarea
                      className="textarea"
                      style={{ minHeight: 68 }}
                      placeholder="พิมพ์คำตอบกลับถึงเภสัชกร..."
                      value={replyText}
                      onChange={(e) =>
                        setReplyDrafts((prev) => ({ ...prev, [c.consult_id]: e.target.value }))
                      }
                    />
                    <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={!replyText.trim()}
                        onClick={sendReply}
                      >
                        <Send size={14} />
                        ส่งคำตอบกลับให้เภสัชกร
                      </button>
                    </div>
                  </>
                ) : (
                  isPharmacist && (
                    <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                      <button type="button" className="btn btn-sm" onClick={resolveConsult}>
                        <CheckCircle2 size={14} />
                        รับทราบ / ปิด Consult
                      </button>
                    </div>
                  )
                )}
              </div>
            </div>
          );
        })}
      </div>
    );
  };

  const renderApprovalsQuick = () => {
    if (pendingApprovals.length === 0) {
      return (
        <div className="card">
          <div className="card-body empty-state">
            <CheckCircle2 size={36} style={{ color: 'var(--success-text)', marginBottom: 8 }} />
            <div style={{ fontWeight: 600 }}>ไม่มีใบขอใช้ยาต่อเนื่องรออนุมัติครับ</div>
          </div>
        </div>
      );
    }

    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {pendingApprovals.map((ct) => {
          const parent = dueMap.get(ct.due_id);
          const pt = parent ? patientMap.get(parent.hn) : undefined;
          const doc = parent ? userMap.get(parent.doctor_id) : undefined;
          const cultures = getVisitCultures(parent);
          const note = approvalNotes[ct.cont_id] ?? ct.approval_note ?? '';

          const decide = (decision: 'approved' | 'rejected') => {
            const now = nowBkkIso();
            const updated: ContinuationRecord = {
              ...ct,
              status: decision,
              approval_status: decision,
              approval_note: note.trim(),
              approved_by: currentUser.user_id,
              approved_at: now,
              updated_by: currentUser.user_id,
              updated_at: now,
            };
            onRequestMutation({
              title: decision === 'approved' ? 'ยืนยันอนุมัติใช้ยาต่อเนื่อง' : 'ยืนยันไม่อนุมัติใช้ยาต่อเนื่อง',
              actionDescription: `${decision === 'approved' ? 'อนุมัติ' : 'ไม่อนุมัติ'} ${ct.cont_id} — ${parent?.drug || ''} (HN ${parent?.hn || ''})`,
              targetSheet: `Continuation (${ct.cont_id})`,
              affectedCount: 1,
              danger: decision === 'rejected',
              detailLines: note.trim() ? [`หมายเหตุผู้อนุมัติ: ${note.trim()}`] : undefined,
              execute: async () => {
                await updateSheetRow('Continuation', ct.cont_id, serializeContinuation(updated));
              },
            });
          };

          return (
            <div key={ct.cont_id} className="card" style={{ borderColor: 'var(--danger-border)' }}>
              <div className="card-header" style={{ background: '#fff5f5' }}>
                <div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                    <span className="badge badge-info">{parent?.drug || '-'}</span>
                    <span className="badge badge-danger">
                      รออนุมัติ • รอบ {ct.round_no} (Day {ct.review_day || getContinuationDayNumber(ct.round_no)})
                    </span>
                  </div>
                  <div style={{ fontWeight: 700, marginTop: 4 }}>
                    {pt?.full_name || '-'} (HN {parent?.hn || '-'})
                  </div>
                  <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                    แพทย์เจ้าของไข้: {doc?.name || parent?.doctor_id || '-'} • {parent?.ward || '-'}
                  </div>
                </div>
              </div>

              <div className="card-body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ fontSize: '0.84rem' }}>
                  <strong>แนวทางที่ขอ:</strong> ยืนยันใช้ยาต่อ (
                  {ct.confirm_tx_type === 'specific' ? 'Specific Tx' : 'Empirical Tx'})
                </div>
                {ct.clinical_status && (
                  <div style={{ fontSize: '0.84rem' }}>
                    <strong>อาการ/แล็บ:</strong> {ct.clinical_status}
                  </div>
                )}
                {ct.continue_reason && (
                  <div style={{ fontSize: '0.84rem' }}>
                    <strong>เหตุผล:</strong> {ct.continue_reason}
                  </div>
                )}
                {cultures.length > 0 && (
                  <div
                    style={{
                      background: 'var(--bg-muted)',
                      borderRadius: 'var(--radius-sm)',
                      padding: '8px 10px',
                      fontSize: '0.8rem',
                    }}
                  >
                    <strong>ผลเพาะเชื้อ:</strong>
                    {cultures.map((c) => (
                      <div key={c.culture_id}>
                        • {c.specimen_type}: <strong>{c.organisms.join(', ') || '-'}</strong>
                      </div>
                    ))}
                  </div>
                )}

                {isApprover ? (
                  <>
                    <input
                      className="input"
                      placeholder="หมายเหตุผู้อนุมัติ (ไม่บังคับ)..."
                      value={note}
                      onChange={(e) =>
                        setApprovalNotes((prev) => ({ ...prev, [ct.cont_id]: e.target.value }))
                      }
                    />
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                      <button
                        type="button"
                        className="btn btn-primary"
                        style={{ background: '#15803d', borderColor: '#15803d' }}
                        onClick={() => decide('approved')}
                      >
                        <ThumbsUp size={15} />
                        อนุมัติ
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger"
                        onClick={() => decide('rejected')}
                      >
                        <ThumbsDown size={15} />
                        ไม่อนุมัติ
                      </button>
                    </div>
                  </>
                ) : (
                  <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                    <AlertTriangle size={14} style={{ verticalAlign: 'middle', marginRight: 4 }} />
                    รอแพทย์ผู้อนุมัติพิจารณา
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    );
  };

  const tabs: Array<{
    id: QuickSection;
    label: string;
    count: number;
    icon: React.ReactNode;
    urgent?: boolean;
  }> = [
    ...(isPharmacist
      ? [
          {
            id: 'create-due' as QuickSection,
            label: '+ สร้าง DUE',
            count: 0,
            icon: <FilePlus2 size={15} />,
          },
        ]
      : []),
    {
      id: 'due',
      label: 'DUE หลัก',
      count: pendingDues.length,
      icon: <FileText size={15} />,
      urgent: pendingDues.some((d) => isOverdue(d.due_date, d.fill_status)),
    },
    {
      id: 'de-escalate',
      label: 'De-escalate',
      count: pendingDeEscalates.length,
      icon: <ClipboardCheck size={15} />,
    },
    {
      id: 'continuation',
      label: 'ขอใช้ยาต่อ',
      count: pendingContinuations.length,
      icon: <CalendarClock size={15} />,
    },
    {
      id: 'consults',
      label: 'Consult',
      count: pendingConsults.length,
      icon: <MessageSquare size={15} />,
      urgent: pendingConsults.length > 0,
    },
    ...(isApprover || isPharmacist
      ? [
          {
            id: 'approvals' as QuickSection,
            label: 'รออนุมัติ',
            count: pendingApprovals.length,
            icon: <ShieldCheck size={15} />,
            urgent: pendingApprovals.length > 0,
          },
        ]
      : []),
  ];

  return (
    <div style={{ minHeight: '100dvh', background: 'var(--bg-app)', paddingBottom: 32 }}>
      {/* Compact Sticky Mini App Header */}
      <header
        style={{
          position: 'sticky',
          top: 0,
          zIndex: 20,
          background: '#0f766e',
          color: '#ffffff',
          padding: '10px 14px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          boxShadow: '0 2px 6px rgba(15, 23, 42, 0.12)',
        }}
      >
        <div style={{ minWidth: 0 }}>
          <div style={{ fontWeight: 700, fontSize: '0.96rem', display: 'flex', alignItems: 'center', gap: 6 }}>
            <ShieldCheck size={18} />
            <span>DUE รพ.จอมทอง (ตอบด่วน)</span>
          </div>
          <div style={{ fontSize: '0.76rem', color: '#ccfbf1', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {currentUser.name} ({currentUser.user_id})
          </div>
        </div>

        <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
          <button
            type="button"
            className="btn btn-sm"
            style={{ background: 'rgba(255,255,255,0.16)', color: '#fff', borderColor: 'rgba(255,255,255,0.28)' }}
            onClick={onRefresh}
            disabled={loading}
            aria-label="รีเฟรชข้อมูล"
          >
            <RefreshCw size={14} />
          </button>
          <button
            type="button"
            className="btn btn-sm"
            style={{ background: '#ffffff', color: '#0f766e', borderColor: '#ffffff' }}
            onClick={() => onOpenFullApp()}
          >
            <ExternalLink size={14} />
            โหมดเต็ม
          </button>
        </div>
      </header>

      {/* Horizontal Section Pill Tabs */}
      <div
        style={{
          position: 'sticky',
          top: 56,
          zIndex: 15,
          background: '#ffffff',
          borderBottom: '1px solid var(--border-subtle)',
          padding: '8px 12px',
          display: 'flex',
          gap: 6,
          overflowX: 'auto',
          WebkitOverflowScrolling: 'touch',
        }}
      >
        {tabs.map((t) => {
          const active = section === t.id;
          return (
            <button
              key={t.id}
              type="button"
              className={`btn btn-sm ${active ? 'btn-primary' : ''}`}
              style={{ flexShrink: 0, whiteSpace: 'nowrap' }}
              onClick={() => {
                setSelectedDueId(null);
                setDueForm(null);
                onChangeSection(t.id);
              }}
            >
              {t.icon}
              <span>{t.label}</span>
              {t.count > 0 && (
                <span
                  className={`nav-badge ${t.urgent ? 'urgent' : ''}`}
                  style={{ marginLeft: 2 }}
                >
                  {t.count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Main Compact Mobile Content */}
      <main style={{ maxWidth: 680, margin: '0 auto', padding: '12px' }}>
        {section === 'create-due' && isPharmacist && (
          <QuickCreateDueForm
            db={db}
            currentUser={currentUser}
            onRequestMutation={onRequestMutation}
          />
        )}
        {section === 'create-due' && !isPharmacist && renderDueList()}
        {section === 'due' && renderDueList()}
        {section === 'de-escalate' && renderDeEscalateQuick()}
        {section === 'continuation' && renderContinuationQuick()}
        {section === 'consults' && renderConsultsQuick()}
        {section === 'approvals' && renderApprovalsQuick()}
      </main>
    </div>
  );
}
