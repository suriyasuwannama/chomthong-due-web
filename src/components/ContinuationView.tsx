import {
  AlertCircle,
  ArrowLeft,
  Bell,
  CheckCircle2,
  Clock,
  FlaskConical,
  RefreshCw,
  Save,
  Send,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { ThaiDateInput } from './ThaiDateInput';
import { isPharmacistLike } from '../types/due';
import type {
  ContinuationRecord,
  ContinuationReviewAction,
  ContinuationStatus,
  ContinuationTxType,
  DatabaseSnapshot,
  PendingMutation,
  UserRecord,
} from '../types/due';
import {
  appendSheetRows,
  batchUpdateRanges,
  serializeContinuation,
  serializeDeEscalate,
  serializeDue,
  updateSheetRow,
} from '../services/sheetsDb';
import {
  computeDaysOfUse,
  diffDays,
  findSubFormsToCancelOnStop,
  formatRegimenSummary,
  formatThaiDate,
  generateNextId,
  getContinuationDayNumber,
  getMissingContinuationRounds,
  isFilledLate,
  isOverdue,
  nowBkkIso,
  todayBkk,
} from '../utils/clinical';

interface ContinuationViewProps {
  db: DatabaseSnapshot;
  currentUser: UserRecord;
  onRequestMutation: (mutation: PendingMutation) => void;
}

const REVIEW_ACTION_LABELS: Record<Exclude<ContinuationReviewAction, ''>, string> = {
  confirm_continue: 'ยืนยันใช้ยาเดิมต่อ',
  switch_iv: 'เปลี่ยนเป็นยาฉีด',
  switch_po: 'เปลี่ยนเป็นยากิน',
  stop: 'หยุดยา',
};

export function ContinuationView({
  db,
  currentUser,
  onRequestMutation,
}: ContinuationViewProps) {
  const isApprover = currentUser.role === 'approver';
  const isPharmacist = isPharmacistLike(currentUser.role);
  const isNurse = currentUser.role === 'nurse';

  const [statusFilter, setStatusFilter] = useState(isApprover ? 'PENDING_APPROVAL' : 'ACTIVE');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<ContinuationRecord | null>(null);
  const [stopDateInput, setStopDateInput] = useState(todayBkk());
  const [error, setError] = useState('');

  const dueMap = useMemo(() => new Map(db.dues.map((d) => [d.due_id, d])), [db.dues]);
  const patientMap = useMemo(() => new Map(db.patients.map((p) => [p.hn, p])), [db.patients]);
  const userMap = useMemo(() => new Map(db.users.map((u) => [u.user_id, u])), [db.users]);

  const approverNames = useMemo(() => {
    const approvers = db.users.filter((u) => u.active && u.role === 'approver');
    return approvers.length > 0 ? approvers.map((u) => u.name).join(', ') : 'นพ.นพรัตน์ สัญญาเขื่อน';
  }, [db.users]);

  // Compute all due Continuation rounds (Day 8, 14, 21, 28...) not yet created for active orders
  const pendingToGenerate = useMemo(() => {
    const out: Array<{ due_id: string; drug: string; round_no: number; due_date: string; day_no: number }> = [];
    for (const due of db.dues) {
      const missing = getMissingContinuationRounds(due, db.continuations);
      for (const m of missing) {
        out.push({
          due_id: due.due_id,
          drug: due.drug,
          round_no: m.round_no,
          due_date: m.due_date,
          day_no: m.day_no,
        });
      }
    }
    return out;
  }, [db.dues, db.continuations]);

  const pendingApprovalList = useMemo(
    () =>
      db.continuations.filter((c) => {
        if (c.status !== 'pending_approval') return false;
        const parent = dueMap.get(c.due_id);
        return Boolean(parent && parent.fill_status !== 'deleted');
      }),
    [db.continuations, dueMap]
  );

  // Pharmacist alert: rejected continuations or switch/stop orders where parent DUE doesn't have stop_date yet
  const pharmacistFollowUpList = useMemo(() => {
    if (!isPharmacist) return [];
    return db.continuations.filter((c) => {
      const parent = dueMap.get(c.due_id);
      if (!parent || parent.fill_status === 'deleted' || parent.stop_date) return false;
      if (c.status === 'rejected') return true;
      if (
        c.status === 'filled' &&
        (c.review_action === 'switch_iv' || c.review_action === 'switch_po' || c.review_action === 'stop')
      ) {
        return true;
      }
      return false;
    });
  }, [isPharmacist, db.continuations, dueMap]);

  const visibleItems = useMemo(() => {
    return db.continuations
      .filter((c) => {
        if (c.status === 'deleted') return false;
        const parent = dueMap.get(c.due_id);
        if (!parent || parent.fill_status === 'deleted') return false;
        if (currentUser.role === 'doctor' && parent.doctor_id !== currentUser.user_id) {
          return false;
        }
        if (
          isApprover &&
          parent.doctor_id !== currentUser.user_id &&
          c.status !== 'pending_approval' &&
          c.status !== 'approved' &&
          c.status !== 'rejected'
        ) {
          return false;
        }
        if (statusFilter === 'PENDING_APPROVAL' && c.status !== 'pending_approval') return false;
        if (statusFilter === 'PENDING' && c.status !== 'pending' && c.status !== 'draft') {
          return false;
        }
        if (statusFilter === 'APPROVED' && c.status !== 'approved') return false;
        if (statusFilter === 'REJECTED' && c.status !== 'rejected') return false;
        if (
          statusFilter === 'SWITCH_STOP' &&
          !(
            c.status === 'filled' &&
            (c.review_action === 'switch_iv' ||
              c.review_action === 'switch_po' ||
              c.review_action === 'stop')
          )
        ) {
          return false;
        }
        if (statusFilter === 'OVERDUE' && !isOverdue(c.due_date, c.status)) return false;
        if (statusFilter === 'NOT_NEEDED' && c.status !== 'not_needed') return false;
        return true;
      })
      .sort((a, b) => {
        // Put pending_approval at the top for approver
        if (isApprover) {
          const aWait = a.status === 'pending_approval' ? 0 : 1;
          const bWait = b.status === 'pending_approval' ? 0 : 1;
          if (aWait !== bWait) return aWait - bWait;
        }
        return (a.due_date || '').localeCompare(b.due_date || '');
      });
  }, [db.continuations, dueMap, currentUser, isApprover, statusFilter]);

  const handleGenerateMissingRounds = () => {
    if (pendingToGenerate.length === 0) return;
    const now = nowBkkIso();
    const existingIds = db.continuations.map((c) => c.cont_id);
    const newRecords: ContinuationRecord[] = [];
    for (const item of pendingToGenerate) {
      const id = generateNextId('CNT', [...existingIds, ...newRecords.map((r) => r.cont_id)]);
      newRecords.push({
        cont_id: id,
        due_id: item.due_id,
        round_no: item.round_no,
        due_date: item.due_date,
        clinical_status: '',
        lab_culture_summary: '',
        continue_reason: '',
        planned_duration_days: '',
        status: 'pending',
        filled_by: '',
        filled_at: '',
        updated_by: currentUser.user_id,
        updated_at: now,
        review_action: '',
        confirm_tx_type: '',
        approval_status: '',
        approval_note: '',
        approved_by: '',
        approved_at: '',
        review_day: String(item.day_no),
      });
    }

    onRequestMutation({
      title: 'ยืนยันสร้างใบขอใช้ยาต่อที่ถึงรอบกำหนด',
      actionDescription: `สร้างใบ Review treatment จำนวน ${newRecords.length} ใบ สำหรับผู้ป่วยที่ยังไม่มีวันหยุดยา (รอบวันที่ 8, 14, 21, 28...)`,
      targetSheet: 'Continuation',
      affectedCount: newRecords.length,
      detailLines: pendingToGenerate
        .slice(0, 6)
        .map(
          (x) =>
            `${x.due_id} (${x.drug}) — Review treatment ${x.round_no} (Day ${x.day_no} • กำหนด ${formatThaiDate(x.due_date)})`
        ),
      execute: async () => {
        await appendSheetRows('Continuation', newRecords.map(serializeContinuation));
      },
    });
  };

  const openRecord = (rec: ContinuationRecord) => {
    const parent = dueMap.get(rec.due_id);
    const scheduledDay = getContinuationDayNumber(rec.round_no);
    let defaultDay = rec.review_day;
    if (!defaultDay && parent) {
      const baseDate = parent.start_date || parent.order_date;
      const elapsed = diffDays(baseDate, todayBkk());
      defaultDay = elapsed !== null && elapsed >= 0 ? String(elapsed + 1) : String(scheduledDay);
    }
    setSelectedId(rec.cont_id);
    setDraft({
      ...rec,
      review_day: defaultDay || String(scheduledDay),
    });
    setStopDateInput(parent?.stop_date || todayBkk());
    setError('');
  };

  if (selectedId && draft) {
    const parent = dueMap.get(draft.due_id);
    const patient = parent ? patientMap.get(parent.hn) : undefined;
    const doctor = parent ? userMap.get(parent.doctor_id) : undefined;
    const approverUser = draft.approved_by ? userMap.get(draft.approved_by) : undefined;
    const isOwnerDoctor = parent?.doctor_id === currentUser.user_id;
    const isSelfApproving = isApprover && isOwnerDoctor;

    // Shared Visit cultures (same HN + VN/AN or same order_date if VN/AN empty)
    const visitDueIds = new Set<string>([draft.due_id]);
    if (parent) {
      for (const d of db.dues) {
        if (d.fill_status === 'deleted' || d.hn !== parent.hn) continue;
        if (parent.vn_an && d.vn_an ? d.vn_an === parent.vn_an : d.order_date === parent.order_date) {
          visitDueIds.add(d.due_id);
        }
      }
    }
    const visitCultures = db.cultures.filter((c) => visitDueIds.has(c.due_id));

    const canEditRequest =
      draft.status !== 'not_needed' &&
      draft.status !== 'approved' &&
      (isPharmacist || isNurse || isOwnerDoctor);

    const canReviewApproval =
      draft.status !== 'not_needed' &&
      (isApprover || isPharmacist) &&
      (draft.status === 'pending_approval' ||
        draft.status === 'approved' ||
        draft.status === 'rejected' ||
        (isSelfApproving && draft.review_action === 'confirm_continue'));

    const scheduledDay = getContinuationDayNumber(draft.round_no);
    const isStopOrSwitch =
      draft.review_action === 'stop' ||
      draft.review_action === 'switch_iv' ||
      draft.review_action === 'switch_po';
    const parentBaseStart = parent ? parent.start_date || parent.order_date : '';
    const liveStopDays =
      isStopOrSwitch && stopDateInput
        ? computeDaysOfUse(parentBaseStart, stopDateInput)
        : '';
    const stopCascadePreview =
      isStopOrSwitch && stopDateInput
        ? findSubFormsToCancelOnStop(
            draft.due_id,
            stopDateInput,
            db.deEscalates,
            db.continuations,
            { startDate: parentBaseStart, excludeContId: draft.cont_id }
          )
        : { deEscalatesToCancel: [], continuationsToCancel: [] };
    const hasActiveDeEsc = db.deEscalates.some(
      (d) => d.due_id === draft.due_id && (d.status === 'pending' || d.status === 'draft')
    );

    const handleActionSelect = (action: Exclude<ContinuationReviewAction, ''>) => {
      if ((action === 'stop' || action === 'switch_iv' || action === 'switch_po') && !stopDateInput) {
        setStopDateInput(parent?.stop_date || todayBkk());
      }
      setDraft((prev) =>
        prev
          ? {
              ...prev,
              review_action: action,
              confirm_tx_type: action === 'confirm_continue' ? prev.confirm_tx_type : '',
              // If self-approving approver picks confirm_continue, default approval_status to approved
              approval_status:
                action === 'confirm_continue' && isSelfApproving
                  ? prev.approval_status === 'rejected'
                    ? 'rejected'
                    : 'approved'
                  : prev.approval_status,
            }
          : null
      );
    };

    const handleSaveRequest = (submitMode: 'draft' | 'submit') => {
      setError('');
      const willStopDrug =
        submitMode === 'submit' &&
        (draft.review_action === 'stop' ||
          draft.review_action === 'switch_iv' ||
          draft.review_action === 'switch_po');

      if (submitMode === 'submit') {
        if (!draft.review_action) {
          setError('กรุณาเลือกแนวทางการรักษา (ยืนยันใช้ยาต่อ / เปลี่ยนเป็นยาฉีด / เปลี่ยนเป็นยากิน / หยุด)');
          return;
        }
        if (draft.review_action === 'confirm_continue' && !draft.confirm_tx_type) {
          setError('กรณีเลือก "ยืนยัน โดยเห็นว่า" กรุณาเลือก Empirical Tx หรือ Specific Tx');
          return;
        }
        if (willStopDrug) {
          if (!stopDateInput.trim()) {
            setError('กรุณาระบุ "วันที่หยุดยาเดิม" ก่อนบันทึกผล');
            return;
          }
          if (parentBaseStart && stopDateInput < parentBaseStart) {
            setError(
              `วันที่หยุดยา (${formatThaiDate(stopDateInput)}) ต้องไม่ก่อนวันเริ่มใช้ยา (${formatThaiDate(parentBaseStart)})`
            );
            return;
          }
        }
      }

      const now = nowBkkIso();
      let nextStatus: ContinuationStatus = 'draft';
      let nextApprovalStatus = draft.approval_status;
      let nextApprovedBy = draft.approved_by;
      let nextApprovedAt = draft.approved_at;

      if (submitMode === 'submit') {
        if (draft.review_action === 'confirm_continue') {
          if (isSelfApproving) {
            const selfDecision = draft.approval_status === 'rejected' ? 'rejected' : 'approved';
            nextStatus = selfDecision;
            nextApprovalStatus = selfDecision;
            nextApprovedBy = currentUser.user_id;
            nextApprovedAt = now;
          } else {
            nextStatus = 'pending_approval';
            nextApprovalStatus = 'pending';
            nextApprovedBy = '';
            nextApprovedAt = '';
          }
        } else {
          // switch_iv / switch_po / stop -> no approver gate needed, ends parent DUE
          nextStatus = 'filled';
          nextApprovalStatus = 'not_required';
          nextApprovedBy = '';
          nextApprovedAt = '';
        }
      }

      const updated: ContinuationRecord = {
        ...draft,
        status: nextStatus,
        approval_status: nextApprovalStatus,
        approved_by: nextApprovedBy,
        approved_at: nextApprovedAt,
        filled_by: submitMode === 'submit' ? currentUser.user_id : draft.filled_by,
        filled_at: submitMode === 'submit' ? (draft.filled_at || now) : draft.filled_at,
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
          keyValue: draft.cont_id,
          rowValues: serializeContinuation(updated),
        },
      ];

      let canceledDeCount = 0;
      let canceledContCount = 0;
      let syncedDaysOfUse = '';

      if (willStopDrug && parent) {
        syncedDaysOfUse = computeDaysOfUse(parentBaseStart, stopDateInput);
        cascadeUpdates.push({
          tabName: 'DUE',
          keyValue: parent.due_id,
          rowValues: serializeDue({
            ...parent,
            stop_date: stopDateInput,
            days_of_use: syncedDaysOfUse,
            updated_by: currentUser.user_id,
            updated_at: now,
          }),
        });

        const toCancel = findSubFormsToCancelOnStop(
          parent.due_id,
          stopDateInput,
          db.deEscalates,
          db.continuations,
          { startDate: parentBaseStart, excludeContId: draft.cont_id }
        );
        for (const de of toCancel.deEscalatesToCancel) {
          canceledDeCount += 1;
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
          canceledContCount += 1;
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

      const actionLabel = draft.review_action ? REVIEW_ACTION_LABELS[draft.review_action] : '-';
      const txLabel =
        draft.review_action === 'confirm_continue' && draft.confirm_tx_type
          ? ` (${draft.confirm_tx_type === 'empirical' ? 'Empirical Tx' : 'Specific Tx'})`
          : '';

      const title =
        submitMode === 'draft'
          ? 'ยืนยันบันทึกร่างใบ Review treatment'
          : nextStatus === 'pending_approval'
          ? 'ยืนยันส่งใบขอใช้ยาต่อให้ผู้อนุมัติ'
          : isSelfApproving && draft.review_action === 'confirm_continue'
          ? `ยืนยันบันทึกและ${nextStatus === 'approved' ? 'อนุมัติ' : 'ไม่อนุมัติ'}การใช้ยาต่อ`
          : 'ยืนยันบันทึกผลและหยุดยาในใบ DUE';

      const targetTabs = Array.from(new Set(cascadeUpdates.map((u) => u.tabName)));

      onRequestMutation({
        title,
        actionDescription: `บันทึก Review treatment ${draft.round_no} (Day ${draft.review_day || scheduledDay}) — ${parent?.drug || ''} (HN ${parent?.hn || ''})`,
        targetSheet: targetTabs.length > 1 ? targetTabs.join(', ') : `Continuation (${draft.cont_id})`,
        affectedCount: cascadeUpdates.length,
        detailLines: [
          `แนวทางที่เลือก: ${actionLabel}${txLabel}`,
          ...(willStopDrug
            ? [
                `วันหยุดยา: ${formatThaiDate(stopDateInput)}${syncedDaysOfUse ? ` (รวมใช้ยา ${syncedDaysOfUse} วัน)` : ''} — บันทึกลงใบ DUE ${parent?.due_id || ''} และสิ้นสุดการขอใช้ยาต่อเนื่อง`,
              ]
            : []),
          ...(canceledDeCount > 0
            ? ['หยุดยาก่อนครบ 6 วัน → ปรับใบ De-escalate เป็น "ไม่ต้องทำ (not_needed)" อัตโนมัติ']
            : willStopDrug && hasActiveDeEsc
            ? ['หยุดยาหลังครบ 6 วัน → คงใบ De-escalate ของใบ DUE นี้ไว้ตามเกณฑ์']
            : []),
          ...(canceledContCount > 0
            ? [`ปิดใบขอใช้ยาต่อเนื่องรอบอื่นที่ค้างอยู่ ${canceledContCount} ใบ เป็น "ไม่ต้องทำ"`]
            : []),
          ...(draft.continue_reason.trim() ? [`หมายเหตุ: ${draft.continue_reason.trim()}`] : []),
          ...(nextStatus === 'pending_approval'
            ? [`ส่งต่อให้แพทย์ผู้อนุมัติ (${approverNames}) พิจารณาอนุมัติ`]
            : []),
          ...(nextStatus === 'approved' ? [`สถานะ: อนุมัติแล้วโดย ${currentUser.name}`] : []),
        ],
        execute: async () => {
          if (cascadeUpdates.length > 1) {
            await batchUpdateRanges(cascadeUpdates);
          } else {
            await updateSheetRow('Continuation', draft.cont_id, serializeContinuation(updated));
          }
          setSelectedId(null);
          setDraft(null);
        },
      });
    };

    const handleSubmitApproval = () => {
      setError('');
      if (draft.approval_status !== 'approved' && draft.approval_status !== 'rejected') {
        setError('กรุณาเลือก "อนุมัติ" หรือ "ไม่อนุมัติ" ก่อนบันทึกผลการพิจารณา');
        return;
      }

      const now = nowBkkIso();
      const decision = draft.approval_status;
      const updated: ContinuationRecord = {
        ...draft,
        status: decision,
        approval_status: decision,
        approval_note: draft.approval_note.trim(),
        approved_by: currentUser.user_id,
        approved_at: now,
        updated_by: currentUser.user_id,
        updated_at: now,
      };

      onRequestMutation({
        title:
          decision === 'approved'
            ? 'ยืนยัน "อนุมัติ" การใช้ยาต่อ'
            : 'ยืนยัน "ไม่อนุมัติ" การใช้ยาต่อ',
        actionDescription: `${currentUser.name} พิจารณา ${decision === 'approved' ? 'อนุมัติ' : 'ไม่อนุมัติ'} ใบ Review treatment ${draft.round_no} (${parent?.drug || ''} — HN ${parent?.hn || ''})`,
        targetSheet: `Continuation (${draft.cont_id})`,
        affectedCount: 1,
        danger: decision === 'rejected',
        detailLines: [
          `ผลการพิจารณา: ${decision === 'approved' ? 'อนุมัติ (approved)' : 'ไม่อนุมัติ (rejected)'}`,
          ...(draft.approval_note.trim() ? [`หมายเหตุผู้อนุมัติ: ${draft.approval_note.trim()}`] : []),
        ],
        execute: async () => {
          await updateSheetRow('Continuation', draft.cont_id, serializeContinuation(updated));
          setSelectedId(null);
          setDraft(null);
        },
      });
    };

    return (
      <div>
        <div className="toolbar">
          <button
            type="button"
            className="btn"
            onClick={() => {
              setSelectedId(null);
              setDraft(null);
            }}
          >
            <ArrowLeft size={16} />
            กลับรายการใบขอใช้ยาต่อ
          </button>
          <span className="mono badge badge-info">
            {draft.cont_id} • Review treatment {draft.round_no} (Day {draft.review_day || scheduledDay})
          </span>
        </div>

        {/* Approval Result Banner if already decided */}
        {draft.status === 'approved' && (
          <div className="alert alert-success">
            <CheckCircle2 size={18} style={{ flexShrink: 0, marginTop: 2 }} />
            <div>
              <strong>อนุมัติการใช้ยาต่อแล้ว</strong> โดย{' '}
              {approverUser?.name || draft.approved_by || approverNames} ({formatThaiDate(draft.approved_at)})
              {draft.approval_note && <div style={{ marginTop: 2 }}>หมายเหตุผู้อนุมัติ: {draft.approval_note}</div>}
            </div>
          </div>
        )}
        {draft.status === 'rejected' && (
          <div className="alert alert-danger" role="alert">
            <XCircle size={18} style={{ flexShrink: 0, marginTop: 2 }} />
            <div>
              <strong>ไม่อนุมัติการใช้ยาต่อ</strong> โดย{' '}
              {approverUser?.name || draft.approved_by || approverNames} ({formatThaiDate(draft.approved_at)})
              {draft.approval_note && (
                <div style={{ marginTop: 2 }}>
                  คำแนะนำ/หมายเหตุผู้อนุมัติ: <strong>{draft.approval_note}</strong>
                </div>
              )}
            </div>
          </div>
        )}
        {draft.status === 'pending_approval' && (
          <div className="alert alert-warning">
            <Clock size={18} style={{ flexShrink: 0, marginTop: 2 }} />
            <div>
              <strong>รอการอนุมัติจากแพทย์ผู้อนุมัติ ({approverNames})</strong>
              {isApprover && ' — กรุณาพิจารณาอนุมัติหรือไม่อนุมัติในส่วนด้านล่าง'}
            </div>
          </div>
        )}

        <div className="section-block">
          <div className="section-head">
            <h2>
              Review treatment {draft.round_no} : Day {draft.review_day || scheduledDay} (ใบขอใช้ยาต่อเนื่อง)
            </h2>
            <span style={{ fontSize: '0.84rem', color: 'var(--text-secondary)' }}>
              ครบกำหนด {formatThaiDate(draft.due_date)}
            </span>
          </div>

          <div className="section-body">
            {/* Reference Info Card */}
            <div
              className="form-grid"
              style={{
                background: 'var(--bg-muted)',
                border: '1px solid var(--border-subtle)',
                borderRadius: 'var(--radius-sm)',
                padding: 14,
                marginBottom: 16,
                fontSize: '0.9rem',
              }}
            >
              <div className="col-3">
                <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>ยาควบคุม / ขนาดยา</div>
                <div style={{ fontWeight: 700, color: 'var(--brand-primary)' }}>{parent?.drug || '-'}</div>
                <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                  {parent
                    ? formatRegimenSummary(
                        parent.dose_value,
                        parent.dose_unit,
                        parent.route,
                        parent.interval,
                        parent.loading_dose
                      )
                    : '-'}
                </div>
              </div>
              <div className="col-3">
                <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>ผู้ป่วย (HN)</div>
                <div style={{ fontWeight: 600 }}>{patient?.full_name || '-'}</div>
                <div className="mono" style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                  HN {parent?.hn || '-'} {parent?.ward ? `• ${parent.ward}` : ''}
                </div>
              </div>
              <div className="col-3">
                <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>Diagnosis / ค่าไต</div>
                <div style={{ fontWeight: 600 }}>{parent?.diagnosis || '-'}</div>
                <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                  CrCl: {parent?.crcl_ml_min ? `${parent.crcl_ml_min} ml/min` : '-'}
                </div>
              </div>
              <div className="col-3">
                <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>แพทย์เจ้าของใบ / วันเริ่มยา</div>
                <div>{doctor?.name || parent?.doctor_id || '-'}</div>
                <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                  เริ่มยา: {formatThaiDate(parent?.start_date || parent?.order_date || '')}
                </div>
              </div>
            </div>

            {/* Shared Visit Cultures Reference */}
            <div style={{ marginBottom: 18 }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 7,
                  fontWeight: 600,
                  fontSize: '0.9rem',
                  marginBottom: 6,
                }}
              >
                <FlaskConical size={16} color="#0f4c5c" />
                ผลเพาะเชื้อใน Visit นี้ ({visitCultures.length} รายการ)
              </div>
              {visitCultures.length === 0 ? (
                <p style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>
                  ยังไม่มีผลเพาะเชื้อที่เภสัชกรบันทึกในระบบ
                </p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {visitCultures.map((c) => (
                    <div
                      key={c.culture_id}
                      style={{
                        padding: '9px 12px',
                        borderRadius: 'var(--radius-sm)',
                        background: 'var(--info-bg)',
                        border: '1px solid var(--info-border)',
                        fontSize: '0.85rem',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 4,
                      }}
                    >
                      <div>
                        <strong>{c.specimen_type}:</strong>{' '}
                        {c.organisms.length > 0 ? c.organisms.join(', ') : 'รอผล / ไม่ระบุ'}
                        {c.susceptibility_note && <span> — {c.susceptibility_note}</span>}
                      </div>
                      {c.susceptible_drugs.length > 0 && (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center' }}>
                          <strong style={{ color: 'var(--success-text)', fontSize: '0.78rem' }}>ไว (S):</strong>
                          {c.susceptible_drugs.map((dr) => (
                            <span key={dr} className="badge badge-success">{dr}</span>
                          ))}
                        </div>
                      )}
                      {c.resistant_drugs.length > 0 && (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center' }}>
                          <strong style={{ color: 'var(--danger-text)', fontSize: '0.78rem' }}>ดื้อ (R):</strong>
                          {c.resistant_drugs.map((dr) => (
                            <span key={dr} className="badge badge-danger">{dr}</span>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {error && (
              <div className="alert alert-danger" role="alert">
                <AlertCircle size={18} />
                <span>{error}</span>
              </div>
            )}

            {/* Part 1: Review treatment form (matches hospital paper form) */}
            <div
              style={{
                border: '1px solid var(--border-strong)',
                borderRadius: 'var(--radius-md)',
                padding: 16,
                background: 'var(--bg-surface)',
                display: 'flex',
                flexDirection: 'column',
                gap: 14,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 12,
                  flexWrap: 'wrap',
                  paddingBottom: 10,
                  borderBottom: '1px solid var(--border-subtle)',
                }}
              >
                <strong style={{ fontSize: '1rem', textDecoration: 'underline' }}>
                  Review treatment {draft.round_no}
                </strong>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <label htmlFor="cont-review-day" style={{ fontWeight: 600, fontSize: '0.9rem' }}>
                    : Day
                  </label>
                  <input
                    id="cont-review-day"
                    className="input"
                    style={{ width: 82, padding: '5px 8px' }}
                    type="number"
                    min="1"
                    disabled={!canEditRequest}
                    value={draft.review_day}
                    onChange={(e) => setDraft({ ...draft, review_day: e.target.value })}
                  />
                </div>
                <span style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>
                  (แพทย์เจ้าของไข้กรอก)
                </span>
              </div>

              {/* Option 1: ยืนยัน โดยเห็นว่า (Empirical Tx / Specific Tx) */}
              <div
                className={`indication-group ${draft.review_action === 'confirm_continue' ? 'selected' : ''}`}
              >
                <label className="indication-parent-row">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <input
                      type="radio"
                      name="review_action"
                      disabled={!canEditRequest}
                      checked={draft.review_action === 'confirm_continue'}
                      onChange={() => handleActionSelect('confirm_continue')}
                    />
                    <span style={{ fontWeight: 700 }}>ยืนยัน โดยเห็นว่า (ขอใช้ยาควบคุมตัวเดิมต่อ)</span>
                  </div>
                  <span className="badge badge-warning">ส่งต่อให้ผู้อนุมัติ</span>
                </label>

                {draft.review_action === 'confirm_continue' && (
                  <div className="indication-sub-list" style={{ paddingLeft: 36 }}>
                    <div className="choice-grid">
                      <label
                        className={`choice-pill ${draft.confirm_tx_type === 'empirical' ? 'selected' : ''}`}
                      >
                        <input
                          type="radio"
                          name="confirm_tx_type"
                          disabled={!canEditRequest}
                          checked={draft.confirm_tx_type === 'empirical'}
                          onChange={() =>
                            setDraft({ ...draft, confirm_tx_type: 'empirical' as ContinuationTxType })
                          }
                        />
                        <span>Empirical Tx</span>
                      </label>
                      <label
                        className={`choice-pill ${draft.confirm_tx_type === 'specific' ? 'selected' : ''}`}
                      >
                        <input
                          type="radio"
                          name="confirm_tx_type"
                          disabled={!canEditRequest}
                          checked={draft.confirm_tx_type === 'specific'}
                          onChange={() =>
                            setDraft({ ...draft, confirm_tx_type: 'specific' as ContinuationTxType })
                          }
                        />
                        <span>Specific Tx</span>
                      </label>
                    </div>
                  </div>
                )}
              </div>

              {/* Options 2-4: เปลี่ยนเป็นยาฉีด / เปลี่ยนเป็นยากิน / หยุด */}
              <div className="choice-grid">
                {(
                  [
                    { value: 'switch_iv', label: 'เปลี่ยนเป็นยาฉีด' },
                    { value: 'switch_po', label: 'เปลี่ยนเป็นยากิน' },
                    { value: 'stop', label: 'หยุด' },
                  ] as const
                ).map((opt) => (
                  <label
                    key={opt.value}
                    className={`choice-pill ${draft.review_action === opt.value ? 'selected' : ''}`}
                    style={{ flex: '1 1 160px', justifyContent: 'flex-start', padding: '10px 14px' }}
                  >
                    <input
                      type="radio"
                      name="review_action"
                      disabled={!canEditRequest}
                      checked={draft.review_action === opt.value}
                      onChange={() => handleActionSelect(opt.value)}
                    />
                    <span style={{ fontWeight: 600 }}>{opt.label}</span>
                  </label>
                ))}
              </div>

              {isStopOrSwitch && (
                <div
                  style={{
                    background: '#fffbeb',
                    border: '1px solid #fde68a',
                    borderRadius: 'var(--radius-sm)',
                    padding: '12px 14px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                    <div className="field" style={{ flex: '0 1 220px', margin: 0 }}>
                      <label htmlFor="cont-stop-date" style={{ fontWeight: 700, color: '#92400e' }}>
                        วันที่หยุดยาเดิม ({parent?.drug || 'ยาควบคุม'}) <span className="req-star">*</span>
                      </label>
                      <ThaiDateInput
                        id="cont-stop-date"
                        className="input"
                        disabled={!canEditRequest}
                        min={parentBaseStart || undefined}
                        value={stopDateInput}
                        onChange={setStopDateInput}
                        required
                      />
                    </div>
                    {liveStopDays && (
                      <div style={{ fontSize: '0.86rem', color: '#78350f', paddingTop: 18 }}>
                        ระยะเวลาใช้ยาทั้งหมด: <strong>{liveStopDays} วัน</strong>{' '}
                        (เริ่ม {formatThaiDate(parentBaseStart)})
                      </div>
                    )}
                  </div>
                  <div style={{ fontSize: '0.8rem', color: '#92400e' }}>
                    • เมื่อบันทึก ระบบจะนำวันที่หยุดยานี้ไปใส่ในใบ DUE ({draft.due_id}) อัตโนมัติ ถือว่าใบ DUE นี้สิ้นสุดลง และไม่ต้องขอใช้ยาต่อเนื่องอีก
                    {stopCascadePreview.deEscalatesToCancel.length > 0 && (
                      <div>
                        • หยุดยาก่อนครบ 6 วัน → ระบบจะปิดใบ De-escalate ที่ค้างอยู่เป็น &ldquo;ไม่ต้องทำ&rdquo; อัตโนมัติ
                      </div>
                    )}
                    {stopCascadePreview.deEscalatesToCancel.length === 0 && hasActiveDeEsc && (
                      <div>
                        • หยุดยาตั้งแต่ครบ 6 วันขึ้นไป → ระบบจะยังคงใบ De-escalate ของใบ DUE นี้ไว้ให้ตามเกณฑ์
                      </div>
                    )}
                  </div>
                </div>
              )}

              <div className="field">
                <label htmlFor="cont-reason">หมายเหตุ</label>
                <textarea
                  id="cont-reason"
                  className="textarea"
                  disabled={!canEditRequest}
                  placeholder="ระบุรายละเอียดเพิ่มเติม เช่น ชื่อยาที่เปลี่ยน อาการทางคลินิก หรือเหตุผลการใช้ยาต่อ (ไม่บังคับ)"
                  value={draft.continue_reason}
                  onChange={(e) => setDraft({ ...draft, continue_reason: e.target.value })}
                />
              </div>

              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: 10,
                  fontSize: '0.84rem',
                  color: 'var(--text-secondary)',
                }}
              >
                <div>
                  วันที่ส่งแบบฟอร์ม:{' '}
                  <strong>{draft.filled_at ? formatThaiDate(draft.filled_at) : formatThaiDate(todayBkk())}</strong>
                </div>
                <div>
                  แพทย์เจ้าของไข้: <strong>{doctor?.name || parent?.doctor_id || '-'}</strong>
                </div>
              </div>

              {canEditRequest && !isSelfApproving && (
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, paddingTop: 6 }}>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => handleSaveRequest('draft')}
                  >
                    <Save size={16} />
                    บันทึกร่าง
                  </button>
                  <button
                    id="btn-submit-continuation"
                    type="button"
                    className="btn btn-primary"
                    onClick={() => handleSaveRequest('submit')}
                  >
                    <Send size={16} />
                    {draft.review_action === 'confirm_continue'
                      ? 'ส่งขออนุมัติ'
                      : 'บันทึกผล Review treatment'}
                  </button>
                </div>
              )}
            </div>

            {/* Part 2: Approver Decision Box (อนุมัติ / ไม่อนุมัติ — DOC-01 นพ.นพรัตน์) */}
            {(draft.review_action === 'confirm_continue' ||
              draft.status === 'pending_approval' ||
              draft.status === 'approved' ||
              draft.status === 'rejected') && (
              <div
                style={{
                  marginTop: 16,
                  border: '1px solid var(--brand-primary)',
                  borderRadius: 'var(--radius-md)',
                  padding: 16,
                  background: 'var(--brand-soft)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 12,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, color: 'var(--brand-primary)' }}>
                    <ShieldCheck size={18} />
                    <span>ส่วนการพิจารณาอนุมัติ (ผู้อนุมัติ: {approverNames})</span>
                  </div>
                  {draft.approved_at && (
                    <span style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                      พิจารณาเมื่อ {formatThaiDate(draft.approved_at)} โดย{' '}
                      <strong>{approverUser?.name || draft.approved_by}</strong>
                    </span>
                  )}
                </div>

                <div className="choice-grid">
                  <label
                    className={`choice-pill ${draft.approval_status === 'approved' ? 'selected' : ''}`}
                    style={{
                      padding: '10px 18px',
                      borderColor: draft.approval_status === 'approved' ? 'var(--success-text)' : undefined,
                      color: draft.approval_status === 'approved' ? 'var(--success-text)' : undefined,
                    }}
                  >
                    <input
                      type="radio"
                      name="approval_status"
                      disabled={!canReviewApproval}
                      checked={draft.approval_status === 'approved'}
                      onChange={() => setDraft({ ...draft, approval_status: 'approved' })}
                    />
                    <span style={{ fontWeight: 700 }}>อนุมัติ</span>
                  </label>

                  <label
                    className={`choice-pill ${draft.approval_status === 'rejected' ? 'selected' : ''}`}
                    style={{
                      padding: '10px 18px',
                      borderColor: draft.approval_status === 'rejected' ? 'var(--danger-text)' : undefined,
                      color: draft.approval_status === 'rejected' ? 'var(--danger-text)' : undefined,
                    }}
                  >
                    <input
                      type="radio"
                      name="approval_status"
                      disabled={!canReviewApproval}
                      checked={draft.approval_status === 'rejected'}
                      onChange={() => setDraft({ ...draft, approval_status: 'rejected' })}
                    />
                    <span style={{ fontWeight: 700 }}>ไม่อนุมัติ</span>
                  </label>
                </div>

                <div className="field">
                  <label htmlFor="cont-approval-note">หมายเหตุ / คำแนะนำจากผู้อนุมัติ (ไม่บังคับ)</label>
                  <input
                    id="cont-approval-note"
                    className="input"
                    disabled={!canReviewApproval}
                    placeholder="เช่น อนุมัติให้ครบ 14 วัน หรือ แนะนำเปลี่ยนเป็นยาอื่น / หยุดยา"
                    value={draft.approval_note}
                    onChange={(e) => setDraft({ ...draft, approval_note: e.target.value })}
                  />
                </div>

                {canReviewApproval && (
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
                    {isSelfApproving && canEditRequest ? (
                      <>
                        <button
                          type="button"
                          className="btn"
                          onClick={() => handleSaveRequest('draft')}
                        >
                          <Save size={16} />
                          บันทึกร่าง
                        </button>
                        <button
                          id="btn-self-approve-continuation"
                          type="button"
                          className="btn btn-primary"
                          onClick={() => handleSaveRequest('submit')}
                        >
                          <CheckCircle2 size={16} />
                          บันทึกและ{draft.approval_status === 'rejected' ? 'ไม่อนุมัติ' : 'อนุมัติ'}ในขั้นตอนเดียว
                        </button>
                      </>
                    ) : (
                      <button
                        id="btn-submit-approval"
                        type="button"
                        className="btn btn-primary"
                        onClick={handleSubmitApproval}
                      >
                        <ShieldCheck size={16} />
                        บันทึกผลการพิจารณา ({draft.approval_status === 'rejected' ? 'ไม่อนุมัติ' : 'อนุมัติ'})
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Self-approving doctor who chose switch/stop still needs submit button */}
            {isSelfApproving &&
              canEditRequest &&
              draft.review_action !== 'confirm_continue' && (
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 14 }}>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => handleSaveRequest('draft')}
                  >
                    <Save size={16} />
                    บันทึกร่าง
                  </button>
                  <button
                    id="btn-submit-continuation-self"
                    type="button"
                    className="btn btn-primary"
                    onClick={() => handleSaveRequest('submit')}
                  >
                    <Send size={16} />
                    บันทึกผล Review treatment
                  </button>
                </div>
              )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div>
      {/* Approver Pending Queue Banner */}
      {isApprover && pendingApprovalList.length > 0 && (
        <div
          className="alert alert-warning"
          role="alert"
          style={{ alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <Bell size={18} style={{ flexShrink: 0 }} />
            <span>
              <strong>มีใบขอใช้ยาต่อรอการอนุมัติจากท่าน {pendingApprovalList.length} รายการ</strong>{' '}
              — กดเปิดรายการเพื่อดูผลเพาะเชื้อและพิจารณาอนุมัติ / ไม่อนุมัติ
            </span>
          </div>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() =>
              setStatusFilter(statusFilter === 'PENDING_APPROVAL' ? 'ACTIVE' : 'PENDING_APPROVAL')
            }
          >
            {statusFilter === 'PENDING_APPROVAL'
              ? 'แสดงทั้งหมด'
              : `ดูเฉพาะรออนุมัติ (${pendingApprovalList.length})`}
          </button>
        </div>
      )}

      {/* Pharmacist Follow-up Alert Banner (Rejected or Switch/Stop without stop_date) */}
      {isPharmacist && pharmacistFollowUpList.length > 0 && (
        <div
          className="alert alert-danger"
          role="alert"
          style={{ alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <Bell size={18} style={{ flexShrink: 0 }} />
            <span>
              <strong>แจ้งเตือนเภสัชกร:</strong> มีใบ Review treatment ที่{' '}
              <strong>ไม่อนุมัติ หรือ แพทย์สั่งเปลี่ยน/หยุดยา</strong> จำนวน{' '}
              <strong>{pharmacistFollowUpList.length} รายการ</strong> (ยังไม่ได้ลงวันหยุดยาในใบ DUE)
            </span>
          </div>
        </div>
      )}

      <div className="toolbar">
        <div className="toolbar-group">
          <select
            id="filter-cont-status"
            className="select"
            style={{ width: 'auto', minWidth: 210 }}
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
          >
            <option value="ACTIVE">สถานะทั้งหมด</option>
            <option value="PENDING_APPROVAL">
              รออนุมัติจากผู้อนุมัติ ({pendingApprovalList.length})
            </option>
            <option value="PENDING">รอแพทย์กรอก / ร่าง</option>
            <option value="APPROVED">อนุมัติแล้ว</option>
            <option value="REJECTED">ไม่อนุมัติ</option>
            <option value="SWITCH_STOP">เปลี่ยนยา / หยุดยา</option>
            <option value="OVERDUE">เกินกำหนด</option>
            <option value="NOT_NEEDED">ไม่ต้องทำ (หยุดยาแล้ว)</option>
          </select>
        </div>

        {(isPharmacist || isNurse) && pendingToGenerate.length > 0 && (
          <button
            id="btn-generate-continuations"
            type="button"
            className="btn btn-primary"
            onClick={handleGenerateMissingRounds}
          >
            <RefreshCw size={16} />
            สร้างใบขอใช้ยาต่อที่ถึงรอบกำหนด ({pendingToGenerate.length} ใบ)
          </button>
        )}
      </div>

      <div className="surface">
        <div className="surface-header">
          <div>
            <strong>รายการใบขอใช้ยาต่อเนื่อง / Review treatment ({visibleItems.length} รายการ)</strong>
            <span style={{ marginLeft: 10, fontSize: '0.82rem', color: 'var(--text-muted)' }}>
              รอบวันที่ 8, 14, 21, 28... นับจากวันเริ่มยา • ผู้อนุมัติ: {approverNames}
            </span>
          </div>
        </div>

        {visibleItems.length === 0 ? (
          <div className="empty-state">
            <strong>ยังไม่มีรายการใบขอใช้ยาต่อตามเงื่อนไขที่เลือก</strong>
            <p>
              ระบบจะสร้างใบ Review treatment อัตโนมัติเมื่อผู้ป่วยใช้ยาถึงรอบวันที่ 8, 14, 21, 28... และยังไม่มีวันหยุดยา
            </p>
          </div>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>รหัส / รอบ</th>
                  <th>ยา</th>
                  <th>ผู้ป่วย (HN)</th>
                  <th>แพทย์เจ้าของใบ</th>
                  <th>กำหนดครบ</th>
                  <th>แนวทางที่แพทย์ระบุ</th>
                  <th>สถานะ / ผลอนุมัติ</th>
                </tr>
              </thead>
              <tbody>
                {visibleItems.map((c) => {
                  const parent = dueMap.get(c.due_id);
                  const pt = parent ? patientMap.get(parent.hn) : undefined;
                  const doc = parent ? userMap.get(parent.doctor_id) : undefined;
                  const overdue = isOverdue(c.due_date, c.status);
                  const late = isFilledLate(c.due_date, c.filled_at, c.status);
                  const dayNum = c.review_day || String(getContinuationDayNumber(c.round_no));

                  return (
                    <tr
                      key={c.cont_id}
                      className="clickable"
                      onClick={() => openRecord(c)}
                    >
                      <td>
                        <div className="mono" style={{ fontWeight: 600, color: 'var(--brand-primary)' }}>
                          {c.cont_id}
                        </div>
                        <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                          Review {c.round_no} (Day {dayNum})
                        </div>
                      </td>
                      <td style={{ fontWeight: 600 }}>{parent?.drug || '-'}</td>
                      <td>
                        <div>{pt?.full_name || '-'}</div>
                        <div className="mono" style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                          HN {parent?.hn || '-'}
                        </div>
                      </td>
                      <td>{doc?.name || parent?.doctor_id || '-'}</td>
                      <td>{formatThaiDate(c.due_date)}</td>
                      <td>
                        {c.review_action ? (
                          <div>
                            <div style={{ fontWeight: 600, fontSize: '0.86rem' }}>
                              {REVIEW_ACTION_LABELS[c.review_action]}
                              {c.review_action === 'confirm_continue' && c.confirm_tx_type && (
                                <span style={{ fontWeight: 500, color: 'var(--text-secondary)' }}>
                                  {' '}
                                  ({c.confirm_tx_type === 'empirical' ? 'Empirical Tx' : 'Specific Tx'})
                                </span>
                              )}
                            </div>
                            {c.continue_reason && (
                              <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>
                                {c.continue_reason.slice(0, 60)}
                                {c.continue_reason.length > 60 ? '...' : ''}
                              </div>
                            )}
                          </div>
                        ) : (
                          <span style={{ color: 'var(--text-muted)' }}>ยังไม่ระบุ</span>
                        )}
                      </td>
                      <td>
                        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                          {c.status === 'pending_approval' && (
                            <span className="badge badge-warning">รออนุมัติ</span>
                          )}
                          {c.status === 'approved' && (
                            <span className="badge badge-success">อนุมัติแล้ว</span>
                          )}
                          {c.status === 'rejected' && (
                            <span className="badge badge-danger">ไม่อนุมัติ</span>
                          )}
                          {c.status === 'filled' && (
                            <span className="badge badge-info">บันทึกแล้ว (เปลี่ยน/หยุดยา)</span>
                          )}
                          {c.status === 'not_needed' && (
                            <span className="badge badge-neutral">ไม่ต้องทำ</span>
                          )}
                          {c.status === 'draft' && (
                            <span className="badge badge-info">บันทึกร่าง</span>
                          )}
                          {c.status === 'pending' &&
                            (overdue ? (
                              <span className="badge badge-danger">
                                <Clock size={12} /> เกินกำหนด
                              </span>
                            ) : (
                              <span className="badge badge-warning">รอแพทย์กรอก</span>
                            ))}
                          {late && <span className="badge badge-warning">กรอกช้า</span>}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
