import { AlertTriangle, CheckCircle2, X } from 'lucide-react';
import type { PendingMutation } from '../types/due';

interface ConfirmMutationModalProps {
  mutation: PendingMutation | null;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmMutationModal({
  mutation,
  busy,
  onConfirm,
  onCancel,
}: ConfirmMutationModalProps) {
  if (!mutation) return null;

  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onCancel}>
      <div
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-mutation-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            {mutation.danger ? (
              <AlertTriangle size={20} color="#b41d38" />
            ) : (
              <CheckCircle2 size={20} color="#0f4c5c" />
            )}
            <h3 id="confirm-mutation-title">{mutation.title}</h3>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={onCancel}
            disabled={busy}
            aria-label="ปิดหน้าต่าง"
          >
            <X size={18} />
          </button>
        </div>

        <div className="modal-body">
          <p style={{ marginBottom: 14 }}>{mutation.actionDescription}</p>
          <div
            style={{
              background: 'var(--bg-muted)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-sm)',
              padding: '12px 14px',
              fontSize: '0.88rem',
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
            }}
          >
            <div>
              <strong>ชีตปลายทาง:</strong> <span className="mono">{mutation.targetSheet}</span>
            </div>
            <div>
              <strong>จำนวนรายการที่มีผล:</strong> {mutation.affectedCount} รายการ
            </div>
            {mutation.detailLines && mutation.detailLines.length > 0 && (
              <ul style={{ margin: '6px 0 0', paddingLeft: 18, color: 'var(--text-secondary)' }}>
                {mutation.detailLines.map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
              </ul>
            )}
          </div>
        </div>

        <div className="modal-footer">
          <button
            id="btn-confirm-cancel"
            type="button"
            className="btn"
            onClick={onCancel}
            disabled={busy}
          >
            ยกเลิก
          </button>
          <button
            id="btn-confirm-submit"
            type="button"
            className={mutation.danger ? 'btn btn-danger' : 'btn btn-primary'}
            onClick={onConfirm}
            disabled={busy}
          >
            {busy ? 'กำลังบันทึกข้อมูลลง Google Sheets...' : 'ยืนยันบันทึกข้อมูล'}
          </button>
        </div>
      </div>
    </div>
  );
}
