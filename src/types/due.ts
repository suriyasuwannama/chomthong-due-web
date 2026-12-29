export type UserRole = 'doctor' | 'approver' | 'nurse' | 'pharmacist' | 'admin';

export function isPharmacistLike(role: UserRole | string | undefined | null): boolean {
  return role === 'pharmacist' || role === 'admin';
}

export function isAdminRole(role: UserRole | string | undefined | null): boolean {
  return role === 'admin';
}

export type FillStatus = 'pending' | 'draft' | 'filled' | 'deleted';
export type SubFormStatus = 'pending' | 'draft' | 'filled' | 'not_needed' | 'deleted';
export type ContinuationStatus =
  | 'pending'
  | 'draft'
  | 'pending_approval'
  | 'approved'
  | 'rejected'
  | 'filled'
  | 'not_needed'
  | 'deleted';
export type ContinuationReviewAction = '' | 'confirm_continue' | 'switch_iv' | 'switch_po' | 'stop';
export type ContinuationTxType = '' | 'empirical' | 'specific';
export type ContinuationApprovalStatus = '' | 'pending' | 'approved' | 'rejected' | 'not_required';
export type ConsultStatus = 'open' | 'replied' | 'resolved';
export type EvalStatus = 'pending' | 'evaluated';
export type EvalResult = '' | 'เหมาะสม' | 'ไม่เหมาะสม' | 'ประเมินไม่ได้';
export type DoseStatus = '' | 'เหมาะสม' | 'สูงไป' | 'ต่ำไป';
export type DoseDecision = '' | 'confirm_initial' | 'adjusted';
export type DialysisType = 'none' | 'HD' | 'CAPD' | 'CRRT';
export type IndicationType = 'empirical' | 'specific' | 'alternative' | 'second-line';
export type DoseUnit = 'mg' | 'g';
export type DrugRoute = 'IV' | 'PO' | 'NB';

export type DrugName =
  | 'Meropenem'
  | 'Sulperazone'
  | 'Sulbactam'
  | 'Ertapenem'
  | 'Vancomycin'
  | 'Levofloxacin'
  | 'Colistin'
  | 'Piperacillin/Tazobactam';

export const DRUG_LIST: Array<{
  name: DrugName;
  abbr: string;
  shortLabel: string;
  allowedTypes: IndicationType[];
  supportsDeEscalate: boolean;
  defaultUnit: DoseUnit;
  doseNote?: string;
}> = [
  {
    name: 'Meropenem',
    abbr: 'MEM',
    shortLabel: 'Meropenem',
    allowedTypes: ['empirical', 'specific'],
    supportsDeEscalate: true,
    defaultUnit: 'g',
  },
  {
    name: 'Sulperazone',
    abbr: 'SPZ',
    shortLabel: 'Sulperazone',
    allowedTypes: ['empirical', 'specific'],
    supportsDeEscalate: true,
    defaultUnit: 'g',
    doseNote: 'ตรวจสอบหน่วยการกรอก (ยารวม vs Sulbactam) ให้ตรงตามเกณฑ์ รพ.',
  },
  {
    name: 'Sulbactam',
    abbr: 'SBT',
    shortLabel: 'Sulbactam',
    allowedTypes: ['specific'],
    supportsDeEscalate: false,
    defaultUnit: 'g',
    doseNote: 'Specific therapy เท่านั้น (เภสัชกรเลือกระดับความไวเชื้อในส่วนประเมิน)',
  },
  {
    name: 'Ertapenem',
    abbr: 'ETP',
    shortLabel: 'Ertapenem',
    allowedTypes: ['specific'],
    supportsDeEscalate: false,
    defaultUnit: 'g',
    doseNote: 'Specific therapy เท่านั้น (ไม่รวมตำแหน่งติดเชื้อ CNS)',
  },
  {
    name: 'Vancomycin',
    abbr: 'VAN',
    shortLabel: 'Vancomycin',
    allowedTypes: ['empirical', 'specific'],
    supportsDeEscalate: true,
    defaultUnit: 'mg',
    doseNote: 'หากเป็น Pseudomembranous enterocolitis ให้เลือก Route = PO (รับประทาน)',
  },
  {
    name: 'Levofloxacin',
    abbr: 'LEV',
    shortLabel: 'Levofloxacin',
    allowedTypes: ['empirical', 'alternative', 'specific', 'second-line'],
    supportsDeEscalate: true,
    defaultUnit: 'mg',
  },
  {
    name: 'Colistin',
    abbr: 'COL',
    shortLabel: 'Colistin',
    allowedTypes: ['empirical', 'specific'],
    supportsDeEscalate: true,
    defaultUnit: 'mg',
    doseNote: 'ระบุขนาดยาเป็น mg CBA (Colistin Base Activity) และระบุ Route IV หรือ NB (พ่น)',
  },
  {
    name: 'Piperacillin/Tazobactam',
    abbr: 'TZP',
    shortLabel: 'Tazocin (Pip/Tazo)',
    allowedTypes: ['empirical', 'specific'],
    supportsDeEscalate: true,
    defaultUnit: 'g',
    doseNote: 'ขนาดยาเด็กคิดเป็น mg ของ Piperacillin',
  },
];

export const DRUG_ABBR_MAP: Record<string, string> = Object.fromEntries(
  DRUG_LIST.map((d) => [d.name, d.abbr])
);

export const INFECTION_SITES = [
  'LRTI',
  'Nosocomial',
  'CAP',
  'Intra-abdominal',
  'UTI',
  'Skin/soft tissue',
  'Septicemia',
  'Gynecological',
  'Bone/joint',
  'CNS',
  'อื่นๆ',
] as const;

export const INTERVAL_OPTIONS: Array<{ value: string; label: string; hours: number | null }> = [
  { value: 'q4h', label: 'ทุก 4 ชั่วโมง (q4h)', hours: 4 },
  { value: 'q6h', label: 'ทุก 6 ชั่วโมง (q6h)', hours: 6 },
  { value: 'q8h', label: 'ทุก 8 ชั่วโมง (q8h)', hours: 8 },
  { value: 'q12h', label: 'ทุก 12 ชั่วโมง (q12h)', hours: 12 },
  { value: 'q24h', label: 'ทุก 24 ชั่วโมง (q24h)', hours: 24 },
  { value: 'q48h', label: 'ทุก 48 ชั่วโมง (q48h)', hours: 48 },
  { value: 'once', label: 'ครั้งเดียว (STAT / x1)', hours: null },
];

export const DIALYSIS_OPTIONS: Array<{ value: DialysisType; label: string }> = [
  { value: 'none', label: 'ไม่ฟอกไต' },
  { value: 'HD', label: 'Hemodialysis (HD)' },
  { value: 'CAPD', label: 'CAPD' },
  { value: 'CRRT', label: 'CRRT' },
];

export const SPECIMEN_STATUS_OPTIONS = [
  { value: 'ไม่ได้ส่ง', label: 'ไม่ได้ส่งเพาะเชื้อ' },
  { value: 'เก็บก่อนเริ่มยา', label: 'เก็บสิ่งส่งตรวจก่อนเริ่มยา' },
] as const;

// AMASS Section 03 + classic DUE form shortcuts
export const SPECIMEN_TYPES = [
  { value: 'Blood (H/C)', label: 'Blood (H/C)' },
  { value: 'Urine (U/C)', label: 'Urine (U/C)' },
  { value: 'Sputum', label: 'Sputum' },
  { value: 'Pus', label: 'Pus' },
  { value: 'CSF', label: 'CSF' },
  { value: 'BAL', label: 'BAL' },
  { value: 'Bile', label: 'Bile' },
  { value: 'Fluid', label: 'Fluid (ทั่วไป)' },
  { value: 'Abdominal fluid', label: 'Abdominal fluid' },
  { value: 'Ascitic fluid', label: 'Ascitic fluid' },
  { value: 'Pleural fluid', label: 'Pleural fluid' },
  { value: 'Synovial fluid', label: 'Synovial fluid' },
  { value: 'Dialysate', label: 'Dialysate' },
  { value: 'Stool', label: 'Stool' },
  { value: 'Stool for CRE', label: 'Stool for CRE' },
  { value: 'Stool for VRE', label: 'Stool for VRE' },
  { value: 'Genital swab', label: 'Genital swab' },
  { value: 'LN', label: 'Lymph node (LN)' },
  { value: 'RO', label: 'RO' },
  { value: 'อื่นๆ', label: 'อื่นๆ (ระบุ)' },
] as const;

export const OUTCOME_OPTIONS = [
  'cure',
  'improve-step down',
  'improve-ฉีดต่อ รพ.จอมทอง',
  'improve-ฉีดต่อ รพ.อื่น',
  'เปลี่ยนยาตามผลเพาะเชื้อ',
  'failure',
  'SE-ADR',
  'ประเมินไม่ได้ (refer, death)',
  'อื่นๆ',
] as const;

export const INDICATION_TYPE_LABELS: Record<IndicationType, string> = {
  empirical: 'Empirical therapy',
  specific: 'Specific therapy',
  alternative: 'Alternative therapy',
  'second-line': 'Second-line (TB)',
};

// De-escalate form (photo-1.jpg) — Section 2 strictly SINGLE CHOICE per user requirement
export type DeEscalateActionType = '' | 'de_escalate' | 'confirm_same' | 'switch_drug';

export type DeEscalateConfirmReason =
  | ''
  | 'only_option'
  | 'inconclusive_culture'
  | 'clinical_improve'
  | 'other';

export const DEESCALATE_CONFIRM_REASONS: Array<{
  value: Exclude<DeEscalateConfirmReason, ''>;
  label: string;
}> = [
  {
    value: 'only_option',
    label: 'ผลการเพาะเชื้อที่รายงาน สามารถรักษาได้ด้วยยาปฏิชีวนะเดิมเท่านั้น',
  },
  {
    value: 'inconclusive_culture',
    label:
      'ต้องการใช้ยาปฏิชีวนะเดิม ในการรักษาเชื้อแบคทีเรียที่ยังไม่รายงานผลเพาะเชื้อ หรือไม่สามารถสรุปผลเพาะเชื้อได้ (inconclusive culture)',
  },
  {
    value: 'clinical_improve',
    label: 'อาการของผู้ป่วยดีขึ้น (Clinical improve)',
  },
  {
    value: 'other',
    label: 'เหตุผลอื่นนอกเหนือจากเหตุผลข้างต้น',
  },
];

export const WARD_LIST = [
  'อายุรกรรมชายสิริภูมิชั้น 2',
  'อายุรกรรมหญิงสิริภูมิชั้น4',
  'ENT-IMC',
  'ฉุกเฉิน(Emergency)',
  'EXT',
  'ศัลยกรรม',
  'HD1',
  'HD2',
  'ห้องคลอด',
  'MICU',
  'ออร์โธปิดิกส์',
  'NICU',
  'OPD',
  'OR',
  'กุมารเวชกรรม',
  'PICU',
  'SICU',
  'พิเศษสิริภูมิชั้น5',
  'พิเศษสิริภูมิชั้น6',
  'พิเศษวชิรธารชั้น5',
  'หอผู้ป่วยพิเศษชั้น 5 อาคารเฉลิมพระเกียรติ 88 พรรษา',
  'HOME WARD',
  'ODS',
  'Stroke Units',
  'สูตินรีเวชกรรมและทารกแรกเกิด',
  'จิตเวช',
  'Others',
] as const;

export interface UserRecord {
  _rowIndex?: number;
  user_id: string;
  email: string;
  name: string;
  role: UserRole;
  line_id: string;
  active: boolean;
}

export interface PatientRecord {
  _rowIndex?: number;
  hn: string;
  full_name: string;
  sex: string;
  birth_date: string;
  age_year: string;
  created_at: string;
  updated_at: string;
}

export interface DueRecord {
  _rowIndex?: number;
  due_id: string;
  order_date: string;
  start_date: string;
  drug: DrugName;
  hn: string;
  vn_an: string;
  doctor_id: string;
  due_date: string;
  age_year: string;
  ward: string;
  bed: string;
  allergy: string;
  comorbidity: string;
  weight_kg: string;
  height_cm: string;
  scr_mg_dl: string;
  crcl_ml_min: string;
  dialysis: DialysisType;
  diagnosis: string;
  specimen_status: string;
  infection_site: string[];
  indication_type: IndicationType | '';
  indications: string[];
  indication_other: string;
  dose_value: string;
  dose_unit: DoseUnit;
  interval: string;
  loading_dose: string;
  route: DrugRoute;
  daily_dose_mg: string;
  dose_category: string;
  dose_status: DoseStatus;
  days_of_use: string;
  stop_date: string;
  outcome: string;
  outcome_detail: string;
  eval_indication: EvalResult;
  eval_dose: EvalResult;
  eval_duration: EvalResult;
  evaluator_id: string;
  eval_date: string;
  pharmacist_note: string;
  fill_status: FillStatus;
  eval_status: EvalStatus;
  created_by: string;
  created_at: string;
  filled_by: string;
  filled_at: string;
  updated_by: string;
  updated_at: string;
  initial_dose_value: string;
  initial_dose_unit: DoseUnit;
  initial_route: DrugRoute;
  initial_interval: string;
  initial_loading_dose: string;
  initial_daily_dose_mg: string;
  initial_dose_status: DoseStatus;
  dose_decision: DoseDecision;
  dose_decision_note: string;
  dose_ack_by: string;
  dose_ack_at: string;
  aki_status: boolean;
}

// Hospital antimicrobials from AMASS dictionary_for_drug_data.xlsx (Chomthong Hospital)
export const HOSPITAL_ANTIMICROBIALS: Array<{
  name: string;
  category: 'Antibiotic' | 'Antifungal';
}> = [
  // Antibiotics (51)
  { name: 'Amikacin', category: 'Antibiotic' },
  { name: 'Amoxicillin', category: 'Antibiotic' },
  { name: 'Amoxicillin/Clavulanic acid (Augmentin)', category: 'Antibiotic' },
  { name: 'Ampicillin', category: 'Antibiotic' },
  { name: 'Ampicillin/Sulbactam', category: 'Antibiotic' },
  { name: 'Azithromycin', category: 'Antibiotic' },
  { name: 'Benzylpenicillin', category: 'Antibiotic' },
  { name: 'Cefazolin', category: 'Antibiotic' },
  { name: 'Cefditoren', category: 'Antibiotic' },
  { name: 'Cefixime', category: 'Antibiotic' },
  { name: 'Cefoperazone', category: 'Antibiotic' },
  { name: 'Cefoperazone/Sulbactam (Sulperazone)', category: 'Antibiotic' },
  { name: 'Cefotaxime', category: 'Antibiotic' },
  { name: 'Cefoxitin', category: 'Antibiotic' },
  { name: 'Ceftazidime', category: 'Antibiotic' },
  { name: 'Ceftolozane/Tazobactam', category: 'Antibiotic' },
  { name: 'Ceftriaxone', category: 'Antibiotic' },
  { name: 'Chloramphenicol', category: 'Antibiotic' },
  { name: 'Chlortetracycline', category: 'Antibiotic' },
  { name: 'Ciprofloxacin', category: 'Antibiotic' },
  { name: 'Clarithromycin', category: 'Antibiotic' },
  { name: 'Clindamycin', category: 'Antibiotic' },
  { name: 'Cloxacillin', category: 'Antibiotic' },
  { name: 'Colistin', category: 'Antibiotic' },
  { name: 'Co-trimoxazole (TMP/SMX)', category: 'Antibiotic' },
  { name: 'Dicloxacillin', category: 'Antibiotic' },
  { name: 'Doripenem', category: 'Antibiotic' },
  { name: 'Doxycycline', category: 'Antibiotic' },
  { name: 'Ertapenem', category: 'Antibiotic' },
  { name: 'Erythromycin', category: 'Antibiotic' },
  { name: 'Fosfomycin', category: 'Antibiotic' },
  { name: 'Gentamicin', category: 'Antibiotic' },
  { name: 'Imipenem/Cilastatin', category: 'Antibiotic' },
  { name: 'Levofloxacin', category: 'Antibiotic' },
  { name: 'Linezolid', category: 'Antibiotic' },
  { name: 'Meropenem', category: 'Antibiotic' },
  { name: 'Metronidazole', category: 'Antibiotic' },
  { name: 'Moxifloxacin', category: 'Antibiotic' },
  { name: 'Nitrofurantoin', category: 'Antibiotic' },
  { name: 'Norfloxacin', category: 'Antibiotic' },
  { name: 'Ofloxacin', category: 'Antibiotic' },
  { name: 'Phenoxymethylpenicillin', category: 'Antibiotic' },
  { name: 'Piperacillin', category: 'Antibiotic' },
  { name: 'Piperacillin/Tazobactam (Tazocin)', category: 'Antibiotic' },
  { name: 'Rifampicin', category: 'Antibiotic' },
  { name: 'Roxithromycin', category: 'Antibiotic' },
  { name: 'Streptomycin', category: 'Antibiotic' },
  { name: 'Sulbactam', category: 'Antibiotic' },
  { name: 'Sulfadiazine', category: 'Antibiotic' },
  { name: 'Tetracycline', category: 'Antibiotic' },
  { name: 'Tigecycline', category: 'Antibiotic' },
  { name: 'Vancomycin', category: 'Antibiotic' },
  // Antifungals (8)
  { name: 'Amphotericin B', category: 'Antifungal' },
  { name: 'Clotrimazole', category: 'Antifungal' },
  { name: 'Fluconazole', category: 'Antifungal' },
  { name: 'Flucytosine', category: 'Antifungal' },
  { name: 'Itraconazole', category: 'Antifungal' },
  { name: 'Micafungin', category: 'Antifungal' },
  { name: 'Nystatin', category: 'Antifungal' },
  { name: 'Voriconazole', category: 'Antifungal' },
];

export interface CultureRecord {
  _rowIndex?: number;
  culture_id: string;
  due_id: string;
  specimen_type: string;
  specimen_other: string;
  organisms: string[];
  susceptibility_note: string;
  entered_by: string;
  entered_date: string;
  susceptible_drugs: string[];
  resistant_drugs: string[];
}

export interface OrganismRecord {
  _rowIndex?: number;
  organism_code: string;
  organism_name: string;
  classification: string;
  is_contaminant: boolean;
  active: boolean;
}

export interface IndicationOptionRecord {
  _rowIndex?: number;
  option_id: string;
  drug: DrugName;
  indication_type: IndicationType;
  text: string;
  sort_order: number;
  active: boolean;
  parent_id: string;
}

export interface DoseRuleRecord {
  _rowIndex?: number;
  rule_id: string;
  drug: DrugName;
  population: 'adult' | 'ped';
  crcl_min: number;
  crcl_max: number;
  dialysis: DialysisType;
  dose_category: string;
  min_daily: number;
  max_daily: number;
  unit: 'mg/day' | 'mg/kg/day';
  daily_cap_mg: number;
  recommended_regimen: string;
  needs_review: boolean;
  notes: string;
  verified_by: string;
  verified_date: string;
}

export interface DeEscalateRecord {
  _rowIndex?: number;
  deesc_id: string;
  due_id: string;
  due_date: string;
  action_type: DeEscalateActionType;
  deesc_drug: string;
  deesc_dose: string;
  confirm_reason: DeEscalateConfirmReason;
  confirm_reason_other: string;
  new_drug: string;
  new_dose: string;
  status: SubFormStatus;
  filled_by: string;
  filled_at: string;
  updated_by: string;
  updated_at: string;
}

export interface ContinuationRecord {
  _rowIndex?: number;
  cont_id: string;
  due_id: string;
  round_no: number;
  due_date: string;
  clinical_status: string;
  lab_culture_summary: string;
  continue_reason: string;
  planned_duration_days: string;
  status: ContinuationStatus;
  filled_by: string;
  filled_at: string;
  updated_by: string;
  updated_at: string;
  review_action: ContinuationReviewAction;
  confirm_tx_type: ContinuationTxType;
  approval_status: ContinuationApprovalStatus;
  approval_note: string;
  approved_by: string;
  approved_at: string;
  review_day: string;
}

export interface ConsultRecord {
  _rowIndex?: number;
  consult_id: string;
  due_id: string;
  hn: string;
  pharmacist_id: string;
  doctor_id: string;
  message: string;
  status: ConsultStatus;
  doctor_reply: string;
  replied_by: string;
  replied_at: string;
  created_at: string;
  updated_at: string;
}

export interface DatabaseSnapshot {
  users: UserRecord[];
  patients: PatientRecord[];
  dues: DueRecord[];
  cultures: CultureRecord[];
  organisms: OrganismRecord[];
  indicationOptions: IndicationOptionRecord[];
  doseRules: DoseRuleRecord[];
  deEscalates: DeEscalateRecord[];
  continuations: ContinuationRecord[];
  consults: ConsultRecord[];
}

export interface PendingMutation {
  title: string;
  actionDescription: string;
  targetSheet: string;
  affectedCount: number;
  detailLines?: string[];
  danger?: boolean;
  execute: () => Promise<void>;
}
