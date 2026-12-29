import { DRUG_ABBR_MAP, DRUG_LIST, INTERVAL_OPTIONS } from '../types/due';
import type {
  ContinuationRecord,
  DeEscalateRecord,
  DoseRuleRecord,
  DoseStatus,
  DueRecord,
  EvalResult,
  IndicationOptionRecord,
} from '../types/due';

/** Current date in Asia/Bangkok as YYYY-MM-DD */
export function todayBkk(): string {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Bangkok',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return fmt.format(new Date());
}

/** Current ISO timestamp in Asia/Bangkok */
export function nowBkkIso(): string {
  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Bangkok',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value || '00';
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}:${get('second')}`;
}

export function addDays(isoDate: string, days: number): string {
  if (!isoDate) return '';
  const [y, m, d] = isoDate.split('-').map(Number);
  if (!y || !m || !d) return '';
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

export function diffDays(fromIso: string, toIso: string): number | null {
  if (!fromIso || !toIso) return null;
  const [y1, m1, d1] = fromIso.split('-').map(Number);
  const [y2, m2, d2] = toIso.split('-').map(Number);
  if (!y1 || !y2) return null;
  const t1 = Date.UTC(y1, m1 - 1, d1);
  const t2 = Date.UTC(y2, m2 - 1, d2);
  return Math.round((t2 - t1) / 86_400_000);
}

export function formatThaiDate(isoDate: string): string {
  if (!isoDate) return '-';
  const datePart = isoDate.slice(0, 10);
  const [y, m, d] = datePart.split('-').map(Number);
  if (!y || !m || !d) return isoDate;
  const months = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
  return `${d} ${months[m - 1]} ${y + 543}`;
}

export function computeAgeFromBirthDate(birthDate: string): string {
  if (!birthDate) return '';
  const days = diffDays(birthDate, todayBkk());
  if (days === null || days < 0) return '';
  return String(Math.floor(days / 365.25));
}

export function isOverdue(dueDate: string, status: string, today = todayBkk()): boolean {
  if (!dueDate) return false;
  if (
    status === 'filled' ||
    status === 'pending_approval' ||
    status === 'approved' ||
    status === 'rejected' ||
    status === 'not_needed' ||
    status === 'deleted'
  ) {
    return false;
  }
  return today > dueDate;
}

export function isFilledLate(dueDate: string, filledAt: string, status: string): boolean {
  const submitted =
    status === 'filled' ||
    status === 'pending_approval' ||
    status === 'approved' ||
    status === 'rejected';
  if (!submitted || !dueDate || !filledAt) return false;
  const filledDate = filledAt.slice(0, 10);
  return filledDate > dueDate;
}

export function generateDueId(orderDate: string, drug: string, existingDues: DueRecord[]): string {
  const ymd = orderDate.replace(/-/g, '');
  const abbr = DRUG_ABBR_MAP[drug] || 'DRG';
  const prefix = `${ymd}-${abbr}-`;
  let maxSeq = 0;
  for (const d of existingDues) {
    if (d.due_id.startsWith(prefix)) {
      const seq = Number(d.due_id.slice(prefix.length));
      if (!Number.isNaN(seq) && seq > maxSeq) maxSeq = seq;
    }
  }
  return `${prefix}${String(maxSeq + 1).padStart(3, '0')}`;
}

export function generateNextId(prefix: string, existingIds: string[]): string {
  const ymd = todayBkk().replace(/-/g, '');
  const fullPrefix = `${prefix}-${ymd}-`;
  let maxSeq = 0;
  for (const id of existingIds) {
    if (id.startsWith(fullPrefix)) {
      const seq = Number(id.slice(fullPrefix.length));
      if (!Number.isNaN(seq) && seq > maxSeq) maxSeq = seq;
    }
  }
  return `${fullPrefix}${String(maxSeq + 1).padStart(3, '0')}`;
}

export function computeDailyDoseMg(
  doseValueStr: string,
  doseUnit: 'mg' | 'g',
  interval: string
): number | null {
  const val = Number(doseValueStr);
  if (!doseValueStr || Number.isNaN(val) || val <= 0) return null;
  const doseMg = doseUnit === 'g' ? val * 1000 : val;
  const opt = INTERVAL_OPTIONS.find((o) => o.value === interval);
  if (!opt) return null;
  if (opt.hours === null) {
    // Single dose / STAT
    return Math.round(doseMg * 100) / 100;
  }
  return Math.round(((doseMg * 24) / opt.hours) * 100) / 100;
}

export function computeDaysOfUse(startDate: string, stopDate: string): string {
  if (!startDate || !stopDate) return '';
  const diff = diffDays(startDate, stopDate);
  if (diff === null || diff < 0) return '';
  // Inclusive day count (same day start & stop = 1 day)
  return String(diff + 1);
}

/** Infers dose category from clinical form inputs; pharmacist can always override */
export function inferDoseCategory(
  due: Pick<DueRecord, 'drug' | 'age_year' | 'infection_site' | 'indications' | 'route' | 'dialysis' | 'dose_category'>,
  indicationOptions: IndicationOptionRecord[]
): string {
  const age = Number(due.age_year);
  const isPed = !Number.isNaN(age) && due.age_year !== '' && age < 18;
  const selectedTexts = due.indications
    .map((id) => indicationOptions.find((o) => o.option_id === id)?.text || '')
    .join(' ')
    .toLowerCase();

  switch (due.drug) {
    case 'Meropenem':
      if (isPed) {
        return due.infection_site.includes('CNS') || selectedTexts.includes('sepsis')
          ? 'severe'
          : 'mild-moderate';
      }
      if (due.infection_site.includes('CNS')) return 'meningitis';
      return 'standard';
    case 'Piperacillin/Tazobactam':
      if (isPed) {
        return selectedTexts.includes('sepsis') || selectedTexts.includes('pseudomonas')
          ? 'severe'
          : 'mild-moderate';
      }
      if (selectedTexts.includes('pseudomonas') || selectedTexts.includes('p. aeruginosa')) {
        return 'pseudomonas';
      }
      return 'non-pseudomonas';
    case 'Colistin':
      if (due.route === 'NB') return 'nebulization';
      return 'iv';
    case 'Vancomycin':
      if (due.route === 'PO' || selectedTexts.includes('pseudomembranous')) return 'cdiff_po';
      if (due.dialysis === 'HD' && !isPed) return 'hd_manual';
      return 'standard';
    case 'Sulperazone':
      if (isPed) return 'usual';
      if (selectedTexts.includes('vap') || selectedTexts.includes('sepsis')) return 'severe';
      return 'usual';
    case 'Sulbactam':
      if (isPed) return 'combination';
      if (due.dialysis !== 'none') return 'standard';
      // Keep pharmacist-selected susceptibility if already chosen
      if (['susceptible', 'intermediate', 'resistant'].includes(due.dose_category)) {
        return due.dose_category;
      }
      return 'susceptible';
    default:
      return 'standard';
  }
}

export interface CrClCalcResult {
  crcl: number;
  formula: 'Cockcroft-Gault' | 'Bedside Schwartz';
  weightBasis?: 'ABW' | 'IBW' | 'AdjBW';
  weightUsedKg?: number;
  ibwKg?: number;
  summary: string;
}

/**
 * Calculates CrCl automatically:
 * - Adults (>= 18 y): Cockcroft-Gault using Devine IBW / AdjBW when height >= 152.4 cm & sex known:
 *     - ABW <= IBW -> ABW
 *     - IBW < ABW <= 1.2 * IBW -> IBW
 *     - ABW > 1.2 * IBW -> AdjBW = IBW + 0.4 * (ABW - IBW)
 * - Pediatrics (< 18 y): Bedside Schwartz (0.413 * height_cm / SCr)
 */
export function computeCrCl(params: {
  ageStr: string;
  sex: string;
  weightStr: string;
  heightStr: string;
  scrStr: string;
}): CrClCalcResult | null {
  const age = Number(params.ageStr);
  const scr = Number(params.scrStr);
  if (!params.ageStr.trim() || !params.scrStr.trim() || Number.isNaN(age) || Number.isNaN(scr) || scr <= 0) {
    return null;
  }

  const height = Number(params.heightStr);
  const hasHeight = Boolean(params.heightStr.trim()) && !Number.isNaN(height) && height > 0;

  if (age < 18) {
    if (!hasHeight) return null;
    const crcl = Math.round(((0.413 * height) / scr) * 10) / 10;
    if (crcl <= 0) return null;
    return {
      crcl,
      formula: 'Bedside Schwartz',
      summary: `Bedside Schwartz (ส่วนสูง ${height} cm, SCr ${scr})`,
    };
  }

  const weight = Number(params.weightStr);
  if (!params.weightStr.trim() || Number.isNaN(weight) || weight <= 0 || age >= 140) {
    return null;
  }

  const sexClean = (params.sex || '').trim();
  const isFemale = sexClean === 'หญิง' || sexClean.toLowerCase() === 'female' || sexClean.toLowerCase() === 'f';
  const isMale = sexClean === 'ชาย' || sexClean.toLowerCase() === 'male' || sexClean.toLowerCase() === 'm';

  let weightBasis: 'ABW' | 'IBW' | 'AdjBW' = 'ABW';
  let weightUsed = weight;
  let ibwKg: number | undefined;

  if (hasHeight && height >= 152.4 && (isMale || isFemale)) {
    const heightInches = height / 2.54;
    const rawIbw = (isMale ? 50 : 45.5) + 2.3 * (heightInches - 60);
    ibwKg = Math.round(rawIbw * 10) / 10;
    if (weight > 1.2 * rawIbw) {
      weightBasis = 'AdjBW';
      weightUsed = rawIbw + 0.4 * (weight - rawIbw);
    } else if (weight > rawIbw) {
      weightBasis = 'IBW';
      weightUsed = rawIbw;
    } else {
      weightBasis = 'ABW';
      weightUsed = weight;
    }
  }

  const sexFactor = isFemale ? 0.85 : 1;
  const rawCrCl = (((140 - age) * weightUsed) / (72 * scr)) * sexFactor;
  const crcl = Math.max(0, Math.round(rawCrCl * 10) / 10);
  const wRounded = Math.round(weightUsed * 10) / 10;

  const weightNote =
    weightBasis === 'AdjBW' && ibwKg !== undefined
      ? `ใช้ AdjBW ${wRounded} kg (IBW ${ibwKg} kg)`
      : weightBasis === 'IBW' && ibwKg !== undefined
      ? `ใช้ IBW ${wRounded} kg`
      : `ใช้ ABW ${wRounded} kg`;

  const sexNote = isFemale ? 'หญิง ×0.85' : isMale ? 'ชาย' : 'ไม่ระบุเพศ (ใช้ค่าชาย)';

  return {
    crcl,
    formula: 'Cockcroft-Gault',
    weightBasis,
    weightUsedKg: wRounded,
    ibwKg,
    summary: `Cockcroft–Gault (${weightNote}, ${sexNote})`,
  };
}

export interface DoseEvaluationMatch {
  dailyDoseMg: number | null;
  doseCategory: string;
  doseStatus: DoseStatus;
  matchedRule: DoseRuleRecord | null;
  explanation: string;
  usedAkiLowestRule?: boolean;
}

export function evaluateDoseAgainstRules(
  due: DueRecord,
  rules: DoseRuleRecord[],
  indicationOptions: IndicationOptionRecord[],
  overrideCategory?: string
): DoseEvaluationMatch {
  const dailyDoseMg = computeDailyDoseMg(due.dose_value, due.dose_unit, due.interval);
  const doseCategory = overrideCategory || due.dose_category || inferDoseCategory(due, indicationOptions);

  // Per clinical rule: if dialysis is active, follow dialysis rule regardless of AKI;
  // if AKI is active and NOT on dialysis, use lowest recommended dose regardless of CrCl!
  const useAkiMode = Boolean(due.aki_status) && due.dialysis === 'none';

  if (
    dailyDoseMg === null ||
    due.age_year === '' ||
    (!useAkiMode && due.dialysis === 'none' && due.crcl_ml_min === '')
  ) {
    return {
      dailyDoseMg,
      doseCategory,
      doseStatus: '',
      matchedRule: null,
      explanation: 'กรอกอายุ CrCl ขนาดยา และความถี่ให้ครบเพื่อประเมินขนาดยาอัตโนมัติ',
    };
  }

  const age = Number(due.age_year);
  const crcl = Number(due.crcl_ml_min);
  const weight = Number(due.weight_kg);
  const population: 'adult' | 'ped' = age < 18 ? 'ped' : 'adult';

  // Filter candidate rules by drug, population, dialysis
  const drugRules = rules.filter(
    (r) => r.drug === due.drug && r.population === population && r.dialysis === due.dialysis
  );

  let matchedRule: DoseRuleRecord | null = null;

  if (useAkiMode) {
    // Pick the lowest recommended daily dose rule (ignoring CrCl)
    const catPool = drugRules.filter(
      (r) =>
        r.dose_category === doseCategory ||
        (due.drug === 'Sulperazone' && r.dose_category === 'renal')
    );
    const pool = catPool.length > 0 ? catPool : drugRules;
    const sorted = [...pool].sort((a, b) => {
      const aMin = a.min_daily || a.max_daily || 999999;
      const bMin = b.min_daily || b.max_daily || 999999;
      if (aMin !== bMin) return aMin - bMin;
      if (a.max_daily !== b.max_daily) return a.max_daily - b.max_daily;
      return a.crcl_min - b.crcl_min;
    });
    matchedRule = sorted[0] || null;
  } else {
    // Match category first, fallback to any category for same renal band
    const matchCrcl = (r: DoseRuleRecord) =>
      due.dialysis !== 'none' || (crcl >= r.crcl_min && crcl <= r.crcl_max);

    matchedRule =
      drugRules.find((r) => r.dose_category === doseCategory && matchCrcl(r)) ||
      drugRules.find((r) => matchCrcl(r)) ||
      null;

    // Special case: Sulperazone adult renal impairment overrides usual/severe when CrCl <= 30
    if (!matchedRule && due.drug === 'Sulperazone' && population === 'adult' && crcl <= 30) {
      matchedRule =
        drugRules.find((r) => r.dose_category === 'renal' && matchCrcl(r)) || null;
    }
  }

  if (!matchedRule) {
    return {
      dailyDoseMg,
      doseCategory,
      doseStatus: '',
      matchedRule: null,
      explanation: `ไม่พบเกณฑ์ในตาราง DoseRules สำหรับ ${due.drug} (${population}, ${due.dialysis}, CrCl ${due.crcl_ml_min || '-'})`,
    };
  }

  // Tolerance of 5% for clinical rounding
  const tol = 0.05;
  let minTargetMg = matchedRule.min_daily;
  let maxTargetMg = matchedRule.max_daily;

  if (matchedRule.unit === 'mg/kg/day') {
    if (!weight || Number.isNaN(weight) || weight <= 0) {
      return {
        dailyDoseMg,
        doseCategory,
        doseStatus: '',
        matchedRule,
        explanation: 'เกณฑ์นี้คำนวณตามน้ำหนักตัว (mg/kg/day) กรุณากรอกน้ำหนักผู้ป่วย',
      };
    }
    minTargetMg = matchedRule.min_daily * weight;
    maxTargetMg = matchedRule.max_daily * weight;
  }

  if (matchedRule.daily_cap_mg > 0 && maxTargetMg > matchedRule.daily_cap_mg) {
    maxTargetMg = matchedRule.daily_cap_mg;
  }
  if (matchedRule.daily_cap_mg > 0 && minTargetMg > matchedRule.daily_cap_mg) {
    minTargetMg = matchedRule.daily_cap_mg;
  }

  let doseStatus: DoseStatus = 'เหมาะสม';
  if (dailyDoseMg < minTargetMg * (1 - tol)) {
    doseStatus = 'ต่ำไป';
  } else if (
    dailyDoseMg > maxTargetMg * (1 + tol) ||
    (matchedRule.daily_cap_mg > 0 && dailyDoseMg > matchedRule.daily_cap_mg * (1 + tol))
  ) {
    doseStatus = 'สูงไป';
  }

  const rangeText =
    Math.round(minTargetMg) === Math.round(maxTargetMg)
      ? `${Math.round(minTargetMg).toLocaleString()} mg/day`
      : `${Math.round(minTargetMg).toLocaleString()}–${Math.round(maxTargetMg).toLocaleString()} mg/day`;

  const prefix = useAkiMode
    ? 'โหมด AKI (ใช้ขนาดยาต่ำสุดที่แนะนำ ไม่คำนึงถึง CrCl) — '
    : '';

  return {
    dailyDoseMg,
    doseCategory,
    doseStatus,
    matchedRule,
    usedAkiLowestRule: useAkiMode,
    explanation: `${prefix}เกณฑ์อ้างอิง: ${matchedRule.recommended_regimen} (${rangeText}${
      matchedRule.daily_cap_mg > 0 ? `, เพดาน ${matchedRule.daily_cap_mg.toLocaleString()} mg/day` : ''
    })`,
  };
}

/** Auto default eval_indication per spec: if standard option chosen & not "อื่นๆ" => เหมาะสม */
export function defaultEvalIndication(
  selectedOptionIds: string[],
  options: IndicationOptionRecord[]
): EvalResult {
  if (selectedOptionIds.length === 0) return '';
  const hasOther = selectedOptionIds.some((id) => {
    const opt = options.find((o) => o.option_id === id);
    return opt?.text.trim() === 'อื่นๆ';
  });
  return hasOther ? '' : 'เหมาะสม';
}

export function defaultEvalDoseFromStatus(doseStatus: DoseStatus): EvalResult {
  if (doseStatus === 'เหมาะสม') return 'เหมาะสม';
  if (doseStatus === 'สูงไป' || doseStatus === 'ต่ำไป') return 'ไม่เหมาะสม';
  return '';
}

export function supportsDeEscalate(drug: string, indicationType: string): boolean {
  const def = DRUG_LIST.find((d) => d.name === drug);
  return Boolean(def?.supportsDeEscalate && indicationType === 'empirical');
}

/** Day schedule for Review treatment: Round 1 = Day 8, Round 2 = Day 14, Round 3 = Day 21, Round 4 = Day 28... */
export function getContinuationDayNumber(round: number): number {
  return round <= 1 ? 8 : round * 7;
}

/** Computes which Continuation rounds (Day 8, 14, 21, 28...) should exist as of today for an active DUE */
export function getMissingContinuationRounds(
  due: DueRecord,
  existingContinuations: ContinuationRecord[],
  today = todayBkk()
): Array<{ round_no: number; due_date: string; day_no: number }> {
  // Once a DUE has a stop_date (stopped or switched), the DUE is ended — never request further continuations
  if (due.fill_status === 'deleted' || Boolean(due.stop_date)) return [];
  const baseDate = due.start_date || due.order_date;
  if (!baseDate) return [];

  const forDue = existingContinuations.filter((c) => c.due_id === due.due_id && c.status !== 'deleted');
  const existingRounds = new Set(forDue.map((c) => c.round_no));

  const elapsed = diffDays(baseDate, today);
  if (elapsed === null) return [];

  // Rounds due at Day 8 (round 1), Day 14 (round 2), Day 21 (round 3), Day 28 (round 4)...
  // Create a round once we reach 1 day before its due date and drug is NOT stopped
  const missing: Array<{ round_no: number; due_date: string; day_no: number }> = [];
  for (let round = 1; round <= 12; round++) {
    const dayNo = getContinuationDayNumber(round);
    const roundDueDate = addDays(baseDate, dayNo);
    const triggerDate = addDays(roundDueDate, -1);
    if (today >= triggerDate) {
      if (!existingRounds.has(round)) {
        missing.push({ round_no: round, due_date: roundDueDate, day_no: dayNo });
      }
    } else {
      break;
    }
  }
  return missing;
}

/**
 * Determines which pending/draft sub-forms should be marked not_needed when a DUE is stopped:
 * - De-escalate: ONLY cancel if stopped strictly BEFORE Day 6 (stopDate < deDeadline);
 *   if stopped at or after Day 6, KEEP the De-escalate form active!
 * - Continuation: cancel all other pending/draft rounds (excluding excludeContId if submitted from a Continuation form).
 */
export function findSubFormsToCancelOnStop(
  dueId: string,
  stopDate: string,
  deEscalates: DeEscalateRecord[],
  continuations: ContinuationRecord[],
  options?: { startDate?: string; excludeContId?: string }
): {
  deEscalatesToCancel: DeEscalateRecord[];
  continuationsToCancel: ContinuationRecord[];
} {
  if (!stopDate) return { deEscalatesToCancel: [], continuationsToCancel: [] };
  const fallbackDeDeadline = options?.startDate ? addDays(options.startDate, 6) : '';
  const deEscalatesToCancel = deEscalates.filter((d) => {
    if (d.due_id !== dueId || (d.status !== 'pending' && d.status !== 'draft')) return false;
    const deDeadline = d.due_date || fallbackDeDeadline;
    // Cancel De-escalate ONLY if stopped before 6 days; keep if stopped on/after 6 days
    return Boolean(deDeadline) && stopDate < deDeadline;
  });
  const continuationsToCancel = continuations.filter(
    (c) =>
      c.due_id === dueId &&
      c.cont_id !== options?.excludeContId &&
      (c.status === 'pending' || c.status === 'draft')
  );
  return { deEscalatesToCancel, continuationsToCancel };
}

export function formatRegimenSummary(
  doseValue: string,
  doseUnit: string,
  route: string,
  interval: string,
  loadingDose = ''
): string {
  const val = (doseValue || '').trim();
  const intv = (interval || '').trim();
  if (!val && !intv) return '-';
  const parts = [
    val ? `${val} ${doseUnit || 'mg'}` : '',
    route || 'IV',
    intv,
  ].filter(Boolean);
  const base = parts.join(' ');
  const ld = (loadingDose || '').trim();
  return ld ? `${base} (LD: ${ld})` : base;
}

export function hasInitialDose(
  due: Pick<DueRecord, 'initial_dose_value' | 'initial_interval'>
): boolean {
  return Boolean((due.initial_dose_value || '').trim() && (due.initial_interval || '').trim());
}

export function isDoseModifiedFromInitial(
  due: Pick<
    DueRecord,
    | 'initial_dose_value'
    | 'initial_dose_unit'
    | 'initial_route'
    | 'initial_interval'
    | 'initial_loading_dose'
    | 'dose_value'
    | 'dose_unit'
    | 'route'
    | 'interval'
    | 'loading_dose'
  >
): boolean {
  if (!hasInitialDose(due)) return false;
  const initVal = Number(due.initial_dose_value);
  const currVal = Number(due.dose_value);
  const valChanged =
    !Number.isNaN(initVal) && !Number.isNaN(currVal)
      ? initVal !== currVal
      : (due.initial_dose_value || '').trim() !== (due.dose_value || '').trim();
  return (
    valChanged ||
    (due.initial_dose_unit || 'mg') !== (due.dose_unit || 'mg') ||
    (due.initial_route || 'IV') !== (due.route || 'IV') ||
    (due.initial_interval || '').trim() !== (due.interval || '').trim() ||
    (due.initial_loading_dose || '').trim() !== (due.loading_dose || '').trim()
  );
}

/** True when pharmacist needs to review / adjust dispensed drug after doctor's dose decision */
export function needsPharmacistDoseAck(due: DueRecord): boolean {
  if (due.fill_status !== 'filled' || Boolean(due.dose_ack_at)) return false;
  if (due.dose_decision === 'adjusted') return true;
  if (
    due.dose_decision === 'confirm_initial' &&
    (due.dose_status === 'สูงไป' || due.dose_status === 'ต่ำไป')
  ) {
    return true;
  }
  return false;
}
