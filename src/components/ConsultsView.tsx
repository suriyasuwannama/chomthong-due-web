import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  MessageSquare,
  Plus,
  Search,
  Send,
  X,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { appendSheetRows, serializeConsult, updateSheetRow } from '../services/sheetsDb';
import { isPharmacistLike } from '../types/due';
import type {
  ConsultRecord,
  ConsultStatus,
  DatabaseSnapshot,
  PendingMutation,
  UserRecord,
} from '../types/due';
import { formatThaiDate, generateNextId, nowBkkIso } from '../utils/clinical';

interface ConsultsViewProps {
  db: DatabaseSnapshot;
  currentUser: UserRecord;
  onSelectDue: (dueId: string) => void;
  onRequestMutation: (mutation: PendingMutation) => void;
}

type StatusFilter = 'ALL' | ConsultStatus;

export function ConsultsView({
  db,
  currentUser,
  onSelectDue,
  onRequestMutation,
}: ConsultsViewProps) {
  const isDocLike = currentUser.role === 'doctor' || currentUser.role === 'approver';
  const isPharmacist = isPharmacistLike(currentUser.role);

  const dueMap = useMemo(() => new Map(db.dues.map((d) => [d.due_id, d])), [db.dues]);
  const patientMap = useMemo(() => new Map(db.patients.map((p) => [p.hn, p])), [db.patients]);
  const userMap = useMemo(() => new Map(db.users.map((u) => [u.user_id, u])), [db.users]);

  const activeDues = useMemo(
    () =>
      db.dues
        .filter((d) => d.fill_status !== 'deleted')
        .sort((a, b) => (b.order_date || b.created_at).localeCompare(a.order_date || a.created_at)),
    [db.dues]
  );

  const activePharmacists = useMemo(
    () => db.users.filter((u) => u.active && isPharmacistLike(u.role)),
    [db.users]
  );

  const activeDoctorsAndApprovers = useMemo(
    () => db.users.filter((u) => u.active && (u.role === 'doctor' || u.role === 'approver')),
    [db.users]
  );

  const scopedConsults = useMemo(() => {
    const rank: Record<ConsultStatus, number> = { open: 0, replied: 1, resolved: 2 };
    return db.consults
      .filter((c) => {
        const parentDue = dueMap.get(c.due_id);
        if (parentDue && parentDue.fill_status === 'deleted') return false;
        if (isDocLike) {
          return (
            c.doctor_id === currentUser.user_id ||
            parentDue?.doctor_id === currentUser.user_id
          );
        }
        return true;
      })
      .sort((a, b) => {
        if (rank[a.status] !== rank[b.status]) return rank[a.status] - rank[b.status];
        return (b.updated_at || b.created_at).localeCompare(a.updated_at || a.created_at);
      });
  }, [db.consults, dueMap, isDocLike, currentUser.user_id]);

  const counts = useMemo(() => {
    let open = 0;
    let replied = 0;
    let resolved = 0;
    for (const c of scopedConsults) {
      if (c.status === 'open') open += 1;
      else if (c.status === 'replied') replied += 1;
      else if (c.status === 'resolved') resolved += 1;
    }
    return { all: scopedConsults.length, open, replied, resolved };
  }, [scopedConsults]);

  const [statusFilter, setStatusFilter] = useState<StatusFilter>(() => {
    if (isDocLike && scopedConsults.some((c) => c.status === 'open')) return 'open';
    return 'ALL';
  });
  const [searchText, setSearchText] = useState('');
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});

  // New Consult Modal state (Pharmacist)
  const [showNewModal, setShowNewModal] = useState(false);
  const [selectedDueId, setSelectedDueId] = useState('');
  const [pharmacistId, setPharmacistId] = useState(
    isPharmacist ? currentUser.user_id : activePharmacists[0]?.user_id || ''
  );
  const [doctorId, setDoctorId] = useState('');
  const [messageText, setMessageText] = useState('');
  const [modalError, setModalError] = useState('');

  const openNewModal = () => {
    const firstDue = activeDues[0];
    setSelectedDueId(firstDue?.due_id || '');
    setPharmacistId(
      isPharmacist ? currentUser.user_id : activePharmacists[0]?.user_id || ''
    );
    setDoctorId(firstDue?.doctor_id || activeDoctorsAndApprovers[0]?.user_id || '');
    setMessageText('');
    setModalError('');
    setShowNewModal(true);
  };

  const handleDueSelectionChange = (newDueId: string) => {
    setSelectedDueId(newDueId);
    const matchedDue = dueMap.get(newDueId);
    if (matchedDue?.doctor_id) {
      setDoctorId(matchedDue.doctor_id);
    }
  };

  const filteredConsults = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return scopedConsults.filter((c) => {
      if (statusFilter !== 'ALL' && c.status !== statusFilter) return false;
      if (!q) return true;
      const due = dueMap.get(c.due_id);
      const patient = patientMap.get(c.hn || due?.hn || '');
      const pharm = userMap.get(c.pharmacist_id);
      const doc = userMap.get(c.doctor_id);
      const haystack = [
        c.consult_id,
        c.due_id,
        c.hn,
        due?.drug || '',
        due?.vn_an || '',
        due?.ward || '',
        patient?.full_name || '',
        pharm?.name || '',
        doc?.name || '',
        c.message,
        c.doctor_reply,
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [scopedConsults, statusFilter, searchText, dueMap, patientMap, userMap]);

  const handleCreateConsult = (e: React.FormEvent) => {
    e.preventDefault();
    setModalError('');
    const targetDue = dueMap.get(selectedDueId);
    if (!targetDue) {
      setModalError('กรุณาเลือกใบ DUE ที่ต้องการเชื่อมโยง');
      return;
    }
    if (!pharmacistId) {
      setModalError('กรุณาเลือกชื่อเภสัชกรผู้สอบถาม');
      return;
    }
    if (!doctorId) {
      setModalError('กรุณาเลือกแพทย์ที่ต้องการ Consult');
      return;
    }
    if (!messageText.trim()) {
      setModalError('กรุณากรอกข้อความสอบถาม / ข้อเสนอแนะถึงแพทย์');
      return;
    }

    const now = nowBkkIso();
    const consultId = generateNextId(
      'CNS',
      db.consults.map((c) => c.consult_id)
    );
    const newConsult: ConsultRecord = {
      consult_id: consultId,
      due_id: targetDue.due_id,
      hn: targetDue.hn,
      pharmacist_id: pharmacistId,
      doctor_id: doctorId,
      message: messageText.trim(),
      status: 'open',
      doctor_reply: '',
      replied_by: '',
      replied_at: '',
      created_at: now,
      updated_at: now,
    };

    const pharmName = userMap.get(pharmacistId)?.name || pharmacistId;
    const docName = userMap.get(doctorId)?.name || doctorId;

    onRequestMutation({
      title: 'ยืนยันส่ง Pharmacist Note / Consult ถึงแพทย์',
      actionDescription: `ส่ง Consult (${consultId}) จาก ${pharmName} ถึง ${docName} สำหรับใบ DUE ${targetDue.due_id} (${targetDue.drug})`,
      targetSheet: 'Consults',
      affectedCount: 1,
      detailLines: [`ข้อความ: ${messageText.trim()}`],
      execute: async () => {
        await appendSheetRows('Consults', [serializeConsult(newConsult)]);
        setShowNewModal(false);
        setMessageText('');
        setModalError('');
      },
    });
  };

  const handleReplyConsult = (c: ConsultRecord) => {
    const replyText = (replyDrafts[c.consult_id] ?? c.doctor_reply).trim();
    if (!replyText) return;
    const now = nowBkkIso();
    const due = dueMap.get(c.due_id);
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
      actionDescription: `ตอบกลับ Consult ${c.consult_id} (DUE ${c.due_id}${due ? ` — ${due.drug}` : ''}) โดย ${currentUser.name}`,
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

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* Summary KPIs */}
      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-label">Consult ทั้งหมด</div>
          <div className="kpi-value">{counts.all}</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">รอแพทย์ตอบกลับ</div>
          <div className="kpi-value" style={{ color: counts.open > 0 ? 'var(--danger-text)' : undefined }}>
            {counts.open}
          </div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">แพทย์ตอบกลับแล้ว (รอเภสัชปิดเคส)</div>
          <div className="kpi-value" style={{ color: counts.replied > 0 ? 'var(--brand-primary)' : undefined }}>
            {counts.replied}
          </div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">ปิดเคสแล้ว</div>
          <div className="kpi-value" style={{ color: 'var(--success-text)' }}>
            {counts.resolved}
          </div>
        </div>
      </div>

      {/* Filter & Actions Toolbar */}
      <div className="card">
        <div className="card-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="toolbar" style={{ marginBottom: 0 }}>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {(
                [
                  { id: 'ALL', label: `ทั้งหมด (${counts.all})` },
                  { id: 'open', label: `รอแพทย์ตอบกลับ (${counts.open})` },
                  { id: 'replied', label: `แพทย์ตอบกลับแล้ว (${counts.replied})` },
                  { id: 'resolved', label: `ปิดเคสแล้ว (${counts.resolved})` },
                ] as Array<{ id: StatusFilter; label: string }>
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  className={`btn btn-sm ${statusFilter === tab.id ? 'btn-primary' : ''}`}
                  onClick={() => setStatusFilter(tab.id)}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {isPharmacist && (
              <button
                id="btn-new-consult"
                type="button"
                className="btn btn-primary btn-sm"
                onClick={openNewModal}
                disabled={activeDues.length === 0}
              >
                <Plus size={16} />
                ส่ง Consult ใหม่
              </button>
            )}
          </div>

          <div style={{ position: 'relative' }}>
            <Search
              size={16}
              style={{
                position: 'absolute',
                left: 12,
                top: '50%',
                transform: 'translateY(-50%)',
                color: 'var(--text-muted)',
              }}
            />
            <input
              className="input"
              style={{ paddingLeft: 36 }}
              placeholder="ค้นหาตามรหัส Consult, DUE ID, HN, ชื่อผู้ป่วย, ชื่อยา, ชื่อแพทย์/เภสัช หรือข้อความ..."
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
            />
          </div>
        </div>
      </div>

      {/* Consult List */}
      {filteredConsults.length === 0 ? (
        <div className="card">
          <div className="card-body">
            <div className="empty-state">
              <MessageSquare size={36} style={{ opacity: 0.35, marginBottom: 8 }} />
              <div style={{ fontWeight: 600 }}>ไม่มีรายการ Pharmacist Note / Consult ตามเงื่อนไขที่เลือก</div>
              <div style={{ fontSize: '0.84rem', marginTop: 4 }}>
                {isPharmacist
                  ? 'กดปุ่ม "ส่ง Consult ใหม่" ด้านบน หรือส่งจากภายในใบ DUE ที่ต้องการสอบถามแพทย์'
                  : 'เมื่อเภสัชกรส่งข้อความสอบถามถึงท่าน รายการจะแสดงที่นี่เพื่อให้ตอบกลับได้ทันที'}
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {filteredConsults.map((c) => {
            const due = dueMap.get(c.due_id);
            const patient = patientMap.get(c.hn || due?.hn || '');
            const pharmName = userMap.get(c.pharmacist_id)?.name || c.pharmacist_id;
            const targetDocName = userMap.get(c.doctor_id)?.name || c.doctor_id;
            const repliedByName = c.replied_by
              ? userMap.get(c.replied_by)?.name || c.replied_by
              : '';
            const canReplyThis =
              c.status !== 'resolved' &&
              (c.doctor_id === currentUser.user_id ||
                due?.doctor_id === currentUser.user_id ||
                isPharmacist ||
                currentUser.role === 'nurse');
            const replyVal =
              replyDrafts[c.consult_id] !== undefined
                ? replyDrafts[c.consult_id]
                : c.doctor_reply;

            return (
              <div
                key={c.consult_id}
                className="card"
                style={{
                  borderColor:
                    c.status === 'open'
                      ? 'var(--danger-border)'
                      : c.status === 'replied'
                      ? 'var(--info-border)'
                      : undefined,
                }}
              >
                <div
                  className="card-header"
                  style={{
                    background:
                      c.status === 'open'
                        ? '#fff5f5'
                        : c.status === 'replied'
                        ? '#f0f9ff'
                        : 'var(--bg-muted)',
                  }}
                >
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <span className="mono badge badge-neutral">{c.consult_id}</span>
                    {c.status === 'open' && (
                      <span className="badge badge-danger">รอแพทย์ตอบกลับ</span>
                    )}
                    {c.status === 'replied' && (
                      <span className="badge badge-info">แพทย์ตอบกลับแล้ว</span>
                    )}
                    {c.status === 'resolved' && (
                      <span className="badge badge-success">ปิดเคสแล้ว</span>
                    )}
                    {due && <span className="badge badge-info">{due.drug}</span>}
                    <span className="mono" style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                      {c.due_id}
                    </span>
                    <span style={{ fontWeight: 600, fontSize: '0.9rem' }}>
                      {patient?.full_name || 'ไม่พบชื่อผู้ป่วย'} (HN {c.hn || due?.hn || '-'})
                    </span>
                    {due?.ward && (
                      <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                        • {due.ward}
                        {due.bed ? ` เตียง ${due.bed}` : ''}
                      </span>
                    )}
                  </div>

                  {due && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => onSelectDue(c.due_id)}
                    >
                      <ExternalLink size={14} />
                      เปิดดูใบ DUE
                    </button>
                  )}
                </div>

                <div className="card-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                    <strong>เภสัชกรผู้สอบถาม:</strong> {pharmName} → <strong>ส่งถึงแพทย์:</strong>{' '}
                    {targetDocName} • {formatThaiDate(c.created_at)}
                  </div>

                  {/* Pharmacist Note Bubble */}
                  <div
                    style={{
                      background: '#fffbeb',
                      border: '1px solid #fde68a',
                      borderRadius: 'var(--radius-sm)',
                      padding: '10px 12px',
                      fontSize: '0.92rem',
                      whiteSpace: 'pre-wrap',
                    }}
                  >
                    <div
                      style={{
                        fontSize: '0.76rem',
                        color: '#92400e',
                        fontWeight: 600,
                        marginBottom: 4,
                      }}
                    >
                      ข้อความจากเภสัชกร ({pharmName}):
                    </div>
                    {c.message}
                  </div>

                  {/* Doctor Reply Bubble */}
                  {c.doctor_reply && (
                    <div
                      style={{
                        background: '#f0fdf4',
                        border: '1px solid var(--success-border)',
                        borderRadius: 'var(--radius-sm)',
                        padding: '10px 12px',
                        fontSize: '0.92rem',
                        whiteSpace: 'pre-wrap',
                      }}
                    >
                      <div
                        style={{
                          fontSize: '0.76rem',
                          color: 'var(--success-text)',
                          fontWeight: 600,
                          marginBottom: 4,
                        }}
                      >
                        คำตอบจากแพทย์ ({repliedByName || targetDocName} •{' '}
                        {formatThaiDate(c.replied_at)}):
                      </div>
                      {c.doctor_reply}
                    </div>
                  )}

                  {/* Doctor Reply Mode */}
                  {canReplyThis && (c.status === 'open' || currentUser.user_id === c.doctor_id) && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 2 }}>
                      <textarea
                        className="textarea"
                        style={{ minHeight: 66 }}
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

                  {isPharmacist &&
                    c.status === 'replied' &&
                    currentUser.user_id !== c.doctor_id && (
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
              </div>
            );
          })}
        </div>
      )}

      {/* New Consult Modal (Pharmacist) */}
      {showNewModal && (
        <div className="modal-backdrop" onClick={() => setShowNewModal(false)}>
          <div
            className="modal-card"
            style={{ maxWidth: 580 }}
            role="dialog"
            aria-modal="true"
            aria-labelledby="new-consult-modal-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <div>
                <h2 id="new-consult-modal-title" style={{ fontSize: '1.05rem' }}>
                  ส่ง Pharmacist Note / Consult ถึงแพทย์
                </h2>
                <p style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', marginTop: 2 }}>
                  เชื่อมโยงกับใบ DUE และส่งแจ้งเตือนไปยังแพทย์ที่ระบุเพื่อให้ตอบกลับในระบบ
                </p>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                aria-label="ปิดหน้าต่าง"
                onClick={() => setShowNewModal(false)}
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleCreateConsult}>
              <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                {modalError && (
                  <div className="alert alert-danger" role="alert" style={{ marginBottom: 0 }}>
                    <AlertCircle size={17} />
                    <span>{modalError}</span>
                  </div>
                )}

                <div className="field">
                  <label htmlFor="modal-consult-due">
                    เลือกใบ DUE ที่ต้องการเชื่อมโยง <span className="req-star">*</span>
                  </label>
                  <select
                    id="modal-consult-due"
                    className="select"
                    required
                    value={selectedDueId}
                    onChange={(e) => handleDueSelectionChange(e.target.value)}
                  >
                    <option value="">-- เลือกใบ DUE --</option>
                    {activeDues.map((d) => {
                      const p = patientMap.get(d.hn);
                      const doc = userMap.get(d.doctor_id);
                      return (
                        <option key={d.due_id} value={d.due_id}>
                          {d.due_id} — {d.drug} | HN {d.hn} {p?.full_name || ''} ({doc?.name || d.doctor_id})
                        </option>
                      );
                    })}
                  </select>
                </div>

                <div className="form-grid">
                  <div className="field col-6">
                    <label htmlFor="modal-consult-pharm">
                      เภสัชกรผู้สอบถาม <span className="req-star">*</span>
                    </label>
                    <select
                      id="modal-consult-pharm"
                      className="select"
                      required
                      value={pharmacistId}
                      onChange={(e) => setPharmacistId(e.target.value)}
                    >
                      {activePharmacists.map((p) => (
                        <option key={p.user_id} value={p.user_id}>
                          {p.name} ({p.user_id})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="field col-6">
                    <label htmlFor="modal-consult-doc">
                      ส่งถึงแพทย์ <span className="req-star">*</span>
                    </label>
                    <select
                      id="modal-consult-doc"
                      className="select"
                      required
                      value={doctorId}
                      onChange={(e) => setDoctorId(e.target.value)}
                    >
                      <option value="">-- เลือกแพทย์ --</option>
                      {activeDoctorsAndApprovers.map((doc) => (
                        <option key={doc.user_id} value={doc.user_id}>
                          {doc.name} ({doc.user_id})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="field">
                  <label htmlFor="modal-consult-msg">
                    ข้อความสอบถาม / ข้อเสนอแนะถึงแพทย์ <span className="req-star">*</span>
                  </label>
                  <textarea
                    id="modal-consult-msg"
                    className="textarea"
                    style={{ minHeight: 110 }}
                    required
                    placeholder="เช่น ผู้ป่วยมีภาวะ AKI ค่า SCr สูงขึ้น แนะนำปรับขนาดยา Meropenem เป็น 500 mg q12h หรือไม่..."
                    value={messageText}
                    onChange={(e) => setMessageText(e.target.value)}
                  />
                </div>
              </div>

              <div className="modal-footer">
                <button
                  type="button"
                  className="btn"
                  onClick={() => setShowNewModal(false)}
                >
                  ยกเลิก
                </button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={!selectedDueId || !messageText.trim()}
                >
                  <Send size={15} />
                  ส่ง Consult ถึงแพทย์
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
