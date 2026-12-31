import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info, Loader2, X } from 'lucide-react';
import { initials, initialsColor } from '../api.js';

// ---------------------------------------------------------------------------
// Toasts
// ---------------------------------------------------------------------------

const ToastContext = createContext(() => {});
export function useToast() {
  return useContext(ToastContext);
}

export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const idRef = useRef(0);
  const notify = useCallback((message, type = 'info') => {
    idRef.current += 1;
    const id = idRef.current;
    setToasts((prev) => [...prev, { id, message, type }]);
    setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), type === 'error' ? 6500 : 4200);
  }, []);
  const dismiss = (id) => setToasts((prev) => prev.filter((t) => t.id !== id));
  const value = useMemo(() => notify, [notify]);
  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="toast-stack" aria-live="polite">
        {toasts.map((t) => {
          const Icon = t.type === 'error' ? AlertTriangle : t.type === 'success' ? CheckCircle2 : Info;
          return (
            <div key={t.id} className={`toast toast-${t.type}`}>
              <Icon size={18} />
              <span>{t.message}</span>
              <button type="button" onClick={() => dismiss(t.id)} aria-label="Dismiss notification"><X size={15} /></button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}

// ---------------------------------------------------------------------------
// Buttons / pills / avatars
// ---------------------------------------------------------------------------

export function Button({ variant = 'primary', size = 'md', icon: Icon, children, className = '', loading = false, ...props }) {
  return (
    <button type="button" className={`btn btn-${variant} btn-${size} ${className}`} {...props} disabled={props.disabled || loading}>
      {loading ? <Loader2 size={size === 'sm' ? 15 : 18} className="spin" /> : Icon ? <Icon size={size === 'sm' ? 15 : 18} /> : null}
      {children ? <span>{children}</span> : null}
    </button>
  );
}

export function Pill({ tone = 'neutral', children, className = '', ...props }) {
  return <span className={`pill pill-${tone} ${className}`} {...props}>{children}</span>;
}

export function Avatar({ name, size = 'md' }) {
  return (
    <span className={`avatar avatar-${size}`} style={{ background: initialsColor(name) }} aria-hidden="true">
      {initials(name)}
    </span>
  );
}

export function Spinner({ label = 'Loading…' }) {
  return (
    <div className="loading-row">
      <Loader2 className="spin" size={20} />
      <span>{label}</span>
    </div>
  );
}

export function EmptyState({ icon: Icon, title, text, action }) {
  return (
    <div className="empty-state">
      {Icon ? <div className="empty-icon"><Icon size={26} /></div> : null}
      <h3>{title}</h3>
      {text ? <p>{text}</p> : null}
      {action ? <div className="empty-action">{action}</div> : null}
    </div>
  );
}

export function ScoreBadge({ score = 0, kind = 'job' }) {
  if (kind === 'reply') {
    const tone = score >= 8 ? 'good' : score >= 6 ? 'ok' : 'low';
    return <span className={`reply-score reply-score-${tone}`}>{score}<small>/10</small></span>;
  }
  const s = Number(score) || 0;
  const tone = s >= 80 ? 'strong' : s >= 65 ? 'good' : s >= 50 ? 'stretch' : 'low';
  const label = s >= 80 ? 'Strong fit' : s >= 65 ? 'Good fit' : s >= 50 ? 'Stretch' : 'Low fit';
  return (
    <span className={`fit-badge fit-${tone}`}>
      <strong>{s}</strong>
      <span>{label}</span>
    </span>
  );
}

// ---------------------------------------------------------------------------
// Layout helpers
// ---------------------------------------------------------------------------

export function PageHeader({ eyebrow, title, text, actions, children }) {
  return (
    <div className="page-header">
      <div className="page-header-copy">
        {eyebrow ? <div className="eyebrow">{eyebrow}</div> : null}
        <h1>{title}</h1>
        {text ? <p>{text}</p> : null}
        {children}
      </div>
      {actions ? <div className="page-header-actions">{actions}</div> : null}
    </div>
  );
}

export function Card({ children, className = '', ...props }) {
  return <div className={`card ${className}`} {...props}>{children}</div>;
}

export function Field({ label, hint, error, children, className = '' }) {
  return (
    <label className={`field ${className}`}>
      {label ? <span className="field-label">{label}</span> : null}
      {children}
      {hint ? <span className="field-hint">{hint}</span> : null}
      {error ? <span className="field-error">{error}</span> : null}
    </label>
  );
}

// ---------------------------------------------------------------------------
// Modal
// ---------------------------------------------------------------------------

export function Modal({ open, onClose, title, subtitle, children, footer, size = 'md' }) {
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    document.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose?.(); }}>
      <div className={`modal modal-${size}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <div>
            <h2>{title}</h2>
            {subtitle ? <p>{subtitle}</p> : null}
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close dialog"><X size={20} /></button>
        </div>
        <div className="modal-body">{children}</div>
        {footer ? <div className="modal-foot">{footer}</div> : null}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Email type / labels
// ---------------------------------------------------------------------------

export function ConfirmDialog({ open, title, text, confirmLabel = 'Confirm', danger = false, onConfirm, onClose, loading = false }) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      size="sm"
      footer={(
        <>
          <Button variant="ghost" onClick={onClose} disabled={loading}>Cancel</Button>
          <Button variant={danger ? 'danger' : 'primary'} onClick={onConfirm} loading={loading}>{confirmLabel}</Button>
        </>
      )}
    >
      <p className="confirm-text">{text}</p>
    </Modal>
  );
}

export function Collapse({ open, children }) {
  if (!open) return null;
  return <div className="collapse">{children}</div>;
}
