import type {
  ConsultRecord,
  ConsultStatus,
  ContinuationApprovalStatus,
  ContinuationRecord,
  ContinuationReviewAction,
  ContinuationStatus,
  ContinuationTxType,
  CultureRecord,
  DatabaseSnapshot,
  DeEscalateActionType,
  DeEscalateConfirmReason,
  DeEscalateRecord,
  DialysisType,
  DoseDecision,
  DoseRuleRecord,
  DoseStatus,
  DoseUnit,
  DrugName,
  DrugRoute,
  DueRecord,
  EvalResult,
  EvalStatus,
  FillStatus,
  IndicationOptionRecord,
  IndicationType,
  OrganismRecord,
  PatientRecord,
  SubFormStatus,
  UserRecord,
  UserRole,
} from '../types/due';
import { callGasApi } from './gasApi';
import type { GasResponseBase } from './gasApi';

function splitList(val: string | undefined): string[] {
  if (!val) return [];
  return val
    .split('|')
    .map((s) => s.trim())
    .filter(Boolean);
}

function joinList(items: string[] | undefined): string {
  if (!items || items.length === 0) return '';
  return items.map((s) => s.trim()).filter(Boolean).join('|');
}

function toBool(val: string | undefined, defaultVal = false): boolean {
  if (!val) return defaultVal;
  return val.trim().toUpperCase() === 'TRUE';
}

function fromBool(val: boolean): string {
  return val ? 'TRUE' : 'FALSE';
}

export const SHEET_TABS = [
  'Users',
  'Patients',
  'DUE',
  'Cultures',
  'Organisms',
  'IndicationOptions',
  'DoseRules',
  'DeEscalate',
  'Continuation',
  'Consults',
] as const;

export function serializePatient(p: PatientRecord): string[] {
  return [
    p.hn,
    p.full_name,
    p.sex || '',
    p.birth_date || '',
    p.age_year || '',
    p.created_at || '',
    p.updated_at || '',
  ];
}

export function serializeDue(d: DueRecord): string[] {
  return [
    d.due_id,
    d.order_date,
    d.start_date,
    d.drug,
    d.hn,
    d.vn_an,
    d.doctor_id,
    d.due_date,
    d.age_year,
    d.ward,
    d.bed,
    d.allergy,
    d.comorbidity,
    d.weight_kg,
    d.height_cm,
    d.scr_mg_dl,
    d.crcl_ml_min,
    d.dialysis,
    d.diagnosis,
    d.specimen_status,
    joinList(d.infection_site),
    d.indication_type,
    joinList(d.indications),
    d.indication_other,
    d.dose_value,
    d.dose_unit,
    d.interval,
    d.loading_dose,
    d.route || 'IV',
    d.daily_dose_mg,
    d.dose_category,
    d.dose_status,
    d.days_of_use,
    d.stop_date,
    d.outcome,
    d.outcome_detail,
    d.eval_indication,
    d.eval_dose,
    d.eval_duration,
    d.evaluator_id,
    d.eval_date,
    d.pharmacist_note,
    d.fill_status,
    d.eval_status,
    d.created_by,
    d.created_at,
    d.filled_by,
    d.filled_at,
    d.updated_by,
    d.updated_at,
    d.initial_dose_value || '',
    d.initial_dose_unit || '',
    d.initial_route || '',
    d.initial_interval || '',
    d.initial_loading_dose || '',
    d.initial_daily_dose_mg || '',
    d.initial_dose_status || '',
    d.dose_decision || '',
    d.dose_decision_note || '',
    d.dose_ack_by || '',
    d.dose_ack_at || '',
    fromBool(Boolean(d.aki_status)),
  ];
}

export function serializeCulture(c: CultureRecord): string[] {
  return [
    c.culture_id,
    c.due_id,
    c.specimen_type,
    c.specimen_other,
    joinList(c.organisms),
    c.susceptibility_note,
    c.entered_by,
    c.entered_date,
    joinList(c.susceptible_drugs),
    joinList(c.resistant_drugs),
  ];
}

export function serializeDoseRule(r: DoseRuleRecord): string[] {
  return [
    r.rule_id,
    r.drug,
    r.population,
    String(r.crcl_min),
    String(r.crcl_max),
    r.dialysis,
    r.dose_category,
    String(r.min_daily),
    String(r.max_daily),
    r.unit,
    String(r.daily_cap_mg),
    r.recommended_regimen,
    fromBool(r.needs_review),
    r.notes,
    r.verified_by,
    r.verified_date,
  ];
}

export function serializeDeEscalate(de: DeEscalateRecord): string[] {
  return [
    de.deesc_id,
    de.due_id,
    de.due_date,
    de.action_type,
    de.deesc_drug,
    de.deesc_dose,
    de.confirm_reason,
    de.confirm_reason_other,
    de.new_drug,
    de.new_dose,
    de.status,
    de.filled_by,
    de.filled_at,
    de.updated_by,
    de.updated_at,
  ];
}

export function serializeContinuation(c: ContinuationRecord): string[] {
  return [
    c.cont_id,
    c.due_id,
    String(c.round_no),
    c.due_date,
    c.clinical_status,
    c.lab_culture_summary,
    c.continue_reason,
    c.planned_duration_days,
    c.status,
    c.filled_by,
    c.filled_at,
    c.updated_by,
    c.updated_at,
    c.review_action || '',
    c.confirm_tx_type || '',
    c.approval_status || '',
    c.approval_note || '',
    c.approved_by || '',
    c.approved_at || '',
    c.review_day || '',
  ];
}

export function serializeConsult(c: ConsultRecord): string[] {
  return [
    c.consult_id,
    c.due_id,
    c.hn,
    c.pharmacist_id,
    c.doctor_id,
    c.message,
    c.status,
    c.doctor_reply,
    c.replied_by,
    c.replied_at,
    c.created_at,
    c.updated_at,
  ];
}

function parseUsers(rows: string[][]): UserRecord[] {
  return rows.slice(1).reduce<UserRecord[]>((acc, r, i) => {
    if (!r[0] && !r[1]) return acc;
    acc.push({
      _rowIndex: i + 2,
      user_id: (r[0] || '').trim(),
      email: (r[1] || '').trim().toLowerCase(),
      name: (r[2] || '').trim(),
      role: (r[3] || 'doctor').trim() as UserRole,
      line_id: (r[4] || '').trim(),
      active: toBool(r[5], true),
    });
    return acc;
  }, []);
}

export function parsePatientRow(r: string[], rowIndex?: number): PatientRecord {
  // 7-column layout: hn, full_name, sex, birth_date, age_year, created_at, updated_at
  if (r.length >= 7) {
    return {
      _rowIndex: rowIndex,
      hn: (r[0] || '').trim(),
      full_name: (r[1] || '').trim(),
      sex: (r[2] || '').trim(),
      birth_date: (r[3] || '').trim(),
      age_year: (r[4] || '').trim(),
      created_at: (r[5] || '').trim(),
      updated_at: (r[6] || '').trim(),
    };
  }
  // Backward compatibility for legacy 6-column row
  const col3 = (r[3] || '').trim();
  const isIsoDate = /^\d{4}-\d{2}-\d{2}$/.test(col3);
  return {
    _rowIndex: rowIndex,
    hn: (r[0] || '').trim(),
    full_name: (r[1] || '').trim(),
    sex: (r[2] || '').trim(),
    birth_date: isIsoDate ? col3 : '',
    age_year: isIsoDate ? '' : col3,
    created_at: (r[4] || '').trim(),
    updated_at: (r[5] || '').trim(),
  };
}

function parsePatients(rows: string[][]): PatientRecord[] {
  return rows.slice(1).reduce<PatientRecord[]>((acc, r, i) => {
    if (!r[0]) return acc;
    acc.push(parsePatientRow(r, i + 2));
    return acc;
  }, []);
}

function parseDues(rows: string[][]): DueRecord[] {
  return rows.slice(1).reduce<DueRecord[]>((acc, r, i) => {
    if (!r[0]) return acc;
    acc.push({
      _rowIndex: i + 2,
      due_id: (r[0] || '').trim(),
      order_date: (r[1] || '').trim(),
      start_date: (r[2] || r[1] || '').trim(),
      drug: (r[3] || 'Meropenem').trim() as DrugName,
      hn: (r[4] || '').trim(),
      vn_an: (r[5] || '').trim(),
      doctor_id: (r[6] || '').trim(),
      due_date: (r[7] || '').trim(),
      age_year: (r[8] || '').trim(),
      ward: (r[9] || '').trim(),
      bed: (r[10] || '').trim(),
      allergy: (r[11] || '').trim(),
      comorbidity: (r[12] || '').trim(),
      weight_kg: (r[13] || '').trim(),
      height_cm: (r[14] || '').trim(),
      scr_mg_dl: (r[15] || '').trim(),
      crcl_ml_min: (r[16] || '').trim(),
      dialysis: (r[17] || 'none').trim() as DialysisType,
      diagnosis: (r[18] || '').trim(),
      specimen_status: (r[19] || '').trim(),
      infection_site: splitList(r[20]),
      indication_type: (r[21] || '').trim() as IndicationType | '',
      indications: splitList(r[22]),
      indication_other: (r[23] || '').trim(),
      dose_value: (r[24] || '').trim(),
      dose_unit: (r[25] || 'mg').trim() as DoseUnit,
      interval: (r[26] || '').trim(),
      loading_dose: (r[27] || '').trim(),
      route: (r[28] || 'IV').trim() as DrugRoute,
      daily_dose_mg: (r[29] || '').trim(),
      dose_category: (r[30] || '').trim(),
      dose_status: (r[31] || '').trim() as DoseStatus,
      days_of_use: (r[32] || '').trim(),
      stop_date: (r[33] || '').trim(),
      outcome: (r[34] || '').trim(),
      outcome_detail: (r[35] || '').trim(),
      eval_indication: (r[36] || '').trim() as EvalResult,
      eval_dose: (r[37] || '').trim() as EvalResult,
      eval_duration: (r[38] || '').trim() as EvalResult,
      evaluator_id: (r[39] || '').trim(),
      eval_date: (r[40] || '').trim(),
      pharmacist_note: (r[41] || '').trim(),
      fill_status: (r[42] || 'pending').trim() as FillStatus,
      eval_status: (r[43] || 'pending').trim() as EvalStatus,
      created_by: (r[44] || '').trim(),
      created_at: (r[45] || '').trim(),
      filled_by: (r[46] || '').trim(),
      filled_at: (r[47] || '').trim(),
      updated_by: (r[48] || '').trim(),
      updated_at: (r[49] || '').trim(),
      initial_dose_value: (r[50] || '').trim(),
      initial_dose_unit: ((r[51] || r[25] || 'mg').trim() as DoseUnit),
      initial_route: ((r[52] || r[28] || 'IV').trim() as DrugRoute),
      initial_interval: (r[53] || '').trim(),
      initial_loading_dose: (r[54] || '').trim(),
      initial_daily_dose_mg: (r[55] || '').trim(),
      initial_dose_status: ((r[56] || '').trim() as DoseStatus),
      dose_decision: ((r[57] || '').trim() as DoseDecision),
      dose_decision_note: (r[58] || '').trim(),
      dose_ack_by: (r[59] || '').trim(),
      dose_ack_at: (r[60] || '').trim(),
      aki_status: toBool(r[61], false),
    });
    return acc;
  }, []);
}

function parseCultures(rows: string[][]): CultureRecord[] {
  return rows.slice(1).reduce<CultureRecord[]>((acc, r, i) => {
    if (!r[0]) return acc;
    acc.push({
      _rowIndex: i + 2,
      culture_id: (r[0] || '').trim(),
      due_id: (r[1] || '').trim(),
      specimen_type: (r[2] || '').trim(),
      specimen_other: (r[3] || '').trim(),
      organisms: splitList(r[4]),
      susceptibility_note: (r[5] || '').trim(),
      entered_by: (r[6] || '').trim(),
      entered_date: (r[7] || '').trim(),
      susceptible_drugs: splitList(r[8]),
      resistant_drugs: splitList(r[9]),
    });
    return acc;
  }, []);
}

function parseOrganisms(rows: string[][]): OrganismRecord[] {
  return rows.slice(1).reduce<OrganismRecord[]>((acc, r, i) => {
    if (!r[0]) return acc;
    acc.push({
      _rowIndex: i + 2,
      organism_code: (r[0] || '').trim(),
      organism_name: (r[1] || '').trim(),
      classification: (r[2] || '').trim(),
      is_contaminant: toBool(r[3], false),
      active: toBool(r[4], true),
    });
    return acc;
  }, []);
}

function parseIndicationOptions(rows: string[][]): IndicationOptionRecord[] {
  return rows.slice(1).reduce<IndicationOptionRecord[]>((acc, r, i) => {
    if (!r[0]) return acc;
    acc.push({
      _rowIndex: i + 2,
      option_id: (r[0] || '').trim(),
      drug: (r[1] || '').trim() as DrugName,
      indication_type: (r[2] || 'empirical').trim() as IndicationType,
      text: (r[3] || '').trim(),
      sort_order: Number(r[4] || i + 1),
      active: toBool(r[5], true),
      parent_id: (r[6] || '').trim(),
    });
    return acc;
  }, []);
}

function parseDoseRules(rows: string[][]): DoseRuleRecord[] {
  return rows.slice(1).reduce<DoseRuleRecord[]>((acc, r, i) => {
    if (!r[0]) return acc;
    acc.push({
      _rowIndex: i + 2,
      rule_id: (r[0] || '').trim(),
      drug: (r[1] || '').trim() as DrugName,
      population: (r[2] || 'adult').trim() as 'adult' | 'ped',
      crcl_min: Number(r[3] || 0),
      crcl_max: Number(r[4] || 999),
      dialysis: (r[5] || 'none').trim() as DialysisType,
      dose_category: (r[6] || 'standard').trim(),
      min_daily: Number(r[7] || 0),
      max_daily: Number(r[8] || 0),
      unit: (r[9] || 'mg/day').trim() as 'mg/day' | 'mg/kg/day',
      daily_cap_mg: Number(r[10] || 0),
      recommended_regimen: (r[11] || '').trim(),
      needs_review: toBool(r[12], false),
      notes: (r[13] || '').trim(),
      verified_by: (r[14] || '').trim(),
      verified_date: (r[15] || '').trim(),
    });
    return acc;
  }, []);
}

function parseDeEscalates(rows: string[][]): DeEscalateRecord[] {
  return rows.slice(1).reduce<DeEscalateRecord[]>((acc, r, i) => {
    if (!r[0]) return acc;
    acc.push({
      _rowIndex: i + 2,
      deesc_id: (r[0] || '').trim(),
      due_id: (r[1] || '').trim(),
      due_date: (r[2] || '').trim(),
      action_type: (r[3] || '').trim() as DeEscalateActionType,
      deesc_drug: (r[4] || '').trim(),
      deesc_dose: (r[5] || '').trim(),
      confirm_reason: (r[6] || '').trim() as DeEscalateConfirmReason,
      confirm_reason_other: (r[7] || '').trim(),
      new_drug: (r[8] || '').trim(),
      new_dose: (r[9] || '').trim(),
      status: (r[10] || 'pending').trim() as SubFormStatus,
      filled_by: (r[11] || '').trim(),
      filled_at: (r[12] || '').trim(),
      updated_by: (r[13] || '').trim(),
      updated_at: (r[14] || '').trim(),
    });
    return acc;
  }, []);
}

function parseContinuations(rows: string[][]): ContinuationRecord[] {
  return rows.slice(1).reduce<ContinuationRecord[]>((acc, r, i) => {
    if (!r[0]) return acc;
    acc.push({
      _rowIndex: i + 2,
      cont_id: (r[0] || '').trim(),
      due_id: (r[1] || '').trim(),
      round_no: Number(r[2] || 1),
      due_date: (r[3] || '').trim(),
      clinical_status: (r[4] || '').trim(),
      lab_culture_summary: (r[5] || '').trim(),
      continue_reason: (r[6] || '').trim(),
      planned_duration_days: (r[7] || '').trim(),
      status: (r[8] || 'pending').trim() as ContinuationStatus,
      filled_by: (r[9] || '').trim(),
      filled_at: (r[10] || '').trim(),
      updated_by: (r[11] || '').trim(),
      updated_at: (r[12] || '').trim(),
      review_action: (r[13] || '').trim() as ContinuationReviewAction,
      confirm_tx_type: (r[14] || '').trim() as ContinuationTxType,
      approval_status: (r[15] || '').trim() as ContinuationApprovalStatus,
      approval_note: (r[16] || '').trim(),
      approved_by: (r[17] || '').trim(),
      approved_at: (r[18] || '').trim(),
      review_day: (r[19] || '').trim(),
    });
    return acc;
  }, []);
}

function parseConsults(rows: string[][]): ConsultRecord[] {
  return rows.slice(1).reduce<ConsultRecord[]>((acc, r, i) => {
    if (!r[0]) return acc;
    acc.push({
      _rowIndex: i + 2,
      consult_id: (r[0] || '').trim(),
      due_id: (r[1] || '').trim(),
      hn: (r[2] || '').trim(),
      pharmacist_id: (r[3] || '').trim(),
      doctor_id: (r[4] || '').trim(),
      message: (r[5] || '').trim(),
      status: ((r[6] || 'open').trim() as ConsultStatus),
      doctor_reply: (r[7] || '').trim(),
      replied_by: (r[8] || '').trim(),
      replied_at: (r[9] || '').trim(),
      created_at: (r[10] || '').trim(),
      updated_at: (r[11] || '').trim(),
    });
    return acc;
  }, []);
}

export function parseDatabaseTables(
  t: Record<string, string[][]>
): DatabaseSnapshot {
  return {
    users: parseUsers(t.Users || []),
    patients: parsePatients(t.Patients || []),
    dues: parseDues(t.DUE || []),
    cultures: parseCultures(t.Cultures || []),
    organisms: parseOrganisms(t.Organisms || []),
    indicationOptions: parseIndicationOptions(t.IndicationOptions || []),
    doseRules: parseDoseRules(t.DoseRules || []),
    deEscalates: parseDeEscalates(t.DeEscalate || []),
    continuations: parseContinuations(t.Continuation || []),
    consults: parseConsults(t.Consults || []),
  };
}

/**
 * Loads role-scoped database snapshot from Apps Script backend in a single request.
 */
export async function loadAllDatabaseTabs(): Promise<{
  user: UserRecord;
  snapshot: DatabaseSnapshot;
}> {
  const res = await callGasApi<
    GasResponseBase & {
      user: UserRecord;
      tables: Record<(typeof SHEET_TABS)[number], string[][]>;
    }
  >({ action: 'bootstrap' });

  return {
    user: res.user,
    snapshot: parseDatabaseTables(res.tables || {}),
  };
}

export async function lookupPatientByHn(hn: string): Promise<PatientRecord | null> {
  const clean = hn.trim();
  if (!clean) return null;
  const res = await callGasApi<
    GasResponseBase & {
      found: boolean;
      patient: string[] | null;
    }
  >({
    action: 'lookupPatient',
    hn: clean,
  });
  if (!res.found || !res.patient) return null;
  return parsePatientRow(res.patient);
}

export async function appendSheetRows(
  tabName: (typeof SHEET_TABS)[number],
  rows: string[][]
): Promise<void> {
  await callGasApi({
    action: 'appendRows',
    tabName,
    rows,
  });
}

export async function updateSheetRow(
  tabName: (typeof SHEET_TABS)[number],
  keyValue: string,
  rowValues: string[]
): Promise<void> {
  await callGasApi({
    action: 'updateRow',
    tabName,
    keyValue,
    rowValues,
  });
}

export async function batchUpdateRanges(
  updates: Array<{
    tabName: (typeof SHEET_TABS)[number];
    keyValue: string;
    rowValues: string[];
  }>
): Promise<void> {
  if (updates.length === 0) return;
  await callGasApi({
    action: 'batchUpdate',
    updates,
  });
}

export async function createUserAccount(user: UserRecord, password: string): Promise<void> {
  await callGasApi({
    action: 'createUser',
    user,
    password,
  });
}

export async function updateUserAccount(payload: {
  user_id: string;
  email?: string;
  name?: string;
  role?: UserRole;
  line_id?: string;
  active?: boolean;
  newPassword?: string;
}): Promise<void> {
  await callGasApi({
    action: 'updateUser',
    ...payload,
  });
}
