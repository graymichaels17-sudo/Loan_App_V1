import React from 'react';
import { X, Lock, AlertTriangle, CheckCircle2, ArrowRight, ShieldAlert } from 'lucide-react';
import { GlPreviewResponse, fmtCur } from './glTypes';

interface GLPreviewModalProps {
  open: boolean;
  onClose: () => void;
  preview: GlPreviewResponse | null;
  entryDate: string;
  reference: string;
  description: string;
  autoReverseEnabled: boolean;
  autoReverseDate: string;
  canPost: boolean;
  posting: boolean;
  onConfirmPost: () => void;
}

export const GLPreviewModal: React.FC<GLPreviewModalProps> = ({
  open,
  onClose,
  preview,
  entryDate,
  reference,
  description,
  autoReverseEnabled,
  autoReverseDate,
  canPost,
  posting,
  onConfirmPost,
}) => {
  if (!open || !preview) return null;

  const base = preview.base_currency_code;
  const tx = preview.currency_code;
  const multiCur =
    tx !== base || preview.preview_lines.some((l) => l.currency_code && l.currency_code !== base);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-[2px]">
      <div className="flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-md border border-slate-200 bg-white shadow-xl dark:border-slate-800 dark:bg-slate-900">
        {/* Header */}
        <div className="flex items-start justify-between border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
          <div>
            <h2 className="font-display text-base font-semibold tracking-tight text-slate-900 dark:text-slate-100">
              Preview Posting Simulation
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Batch Ref: <span className="font-mono text-slate-700 dark:text-slate-300">{reference || '—'}</span>
              {' · '}
              Header Date: <span className="font-mono text-slate-700 dark:text-slate-300">{entryDate}</span>
              {' · '}
              Period:{' '}
              <span className="font-medium text-slate-700 dark:text-slate-300">
                {preview.period ? `${preview.period.period_name} (${preview.period.status})` : 'Unassigned'}
              </span>
              {tx !== base && (
                <>
                  {' · '}
                  FX: <span className="font-mono text-slate-700 dark:text-slate-300">1 {tx} = {preview.exchange_rate} {base}</span>
                </>
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close preview"
            className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
          {/* Status Summary Line */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3 dark:border-slate-800">
            <div className="flex items-center gap-2 text-xs">
              {preview.valid ? (
                <>
                  <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                  <span className="font-medium text-emerald-700 dark:text-emerald-300">
                    {preview.requires_approval
                      ? 'Pre-flight passed · Requires Maker-Checker Approval before GL commit'
                      : 'Pre-flight passed · Ready for atomic GL posting'}
                  </span>
                </>
              ) : (
                <>
                  <ShieldAlert className="h-4 w-4 text-rose-600 dark:text-rose-400" />
                  <span className="font-medium text-rose-700 dark:text-rose-300">
                    {preview.errors.length} blocking validation error{preview.errors.length === 1 ? '' : 's'}
                  </span>
                </>
              )}
            </div>
            <div className="flex items-center gap-4 font-mono text-xs tabular-nums">
              <span className="text-slate-500 dark:text-slate-400">
                Dr: <strong className="text-slate-900 dark:text-slate-100">{fmtCur(preview.base_total_debit_cents, base)}</strong>
              </span>
              <span className="text-slate-500 dark:text-slate-400">
                Cr: <strong className="text-slate-900 dark:text-slate-100">{fmtCur(preview.base_total_credit_cents, base)}</strong>
              </span>
              <span
                className={
                  preview.out_of_balance_cents === 0
                    ? 'font-semibold text-emerald-600 dark:text-emerald-400'
                    : 'font-semibold text-rose-600 dark:text-rose-400'
                }
              >
                OOB: {fmtCur(preview.out_of_balance_cents, base)}
              </span>
            </div>
          </div>

          {/* Errors / Warnings */}
          {(preview.errors.length > 0 || preview.warnings.length > 0) && (
            <div className="space-y-1.5 rounded border border-slate-200 bg-slate-50 p-3 text-xs dark:border-slate-800 dark:bg-slate-950/50">
              {preview.errors.map((e, i) => (
                <div key={`err-${i}`} className="flex items-start gap-2 text-rose-700 dark:text-rose-300">
                  <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{e.message}</span>
                </div>
              ))}
              {preview.warnings.map((w, i) => (
                <div key={`warn-${i}`} className="flex items-start gap-2 text-amber-700 dark:text-amber-300">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{w.message}</span>
                </div>
              ))}
            </div>
          )}

          {/* Simulated Ledger Impact (Exact GL Entries) */}
          <div>
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Simulated General Ledger Entry
              </h3>
              <span className="text-xs text-slate-500 dark:text-slate-400">{description || 'No description'}</span>
            </div>
            <div className="overflow-x-auto rounded border border-slate-200 dark:border-slate-800">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-[11px] uppercase tracking-wider text-slate-500 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-400">
                  <tr>
                    <th className="px-2.5 py-1.5">#</th>
                    <th className="px-2.5 py-1.5">Posting Date</th>
                    <th className="px-2.5 py-1.5">Ref</th>
                    <th className="px-2.5 py-1.5">Account</th>
                    <th className="px-2.5 py-1.5">Dimensions</th>
                    <th className="px-2.5 py-1.5">Tax</th>
                    {multiCur && (
                      <>
                        <th className="px-2.5 py-1.5">CCY / FX</th>
                        <th className="px-2.5 py-1.5 text-right">Dr (Tx)</th>
                        <th className="px-2.5 py-1.5 text-right">Cr (Tx)</th>
                      </>
                    )}
                    <th className="px-2.5 py-1.5 text-right">Dr ({base})</th>
                    <th className="px-2.5 py-1.5 text-right">Cr ({base})</th>
                    <th className="px-2.5 py-1.5">Description</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {preview.preview_lines.map((l) => {
                    const lineCur = l.currency_code || base;
                    return (
                    <tr key={l.line_no} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                      <td className="px-2.5 py-1.5 font-mono text-slate-400">{l.line_no}</td>
                      <td className="px-2.5 py-1.5 font-mono text-[11px] text-slate-600 dark:text-slate-300">{l.tx_date || entryDate}</td>
                      <td className="px-2.5 py-1.5 font-mono text-[11px] text-slate-700 dark:text-slate-300">{l.reference || reference || '—'}</td>
                      <td className="px-2.5 py-1.5">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono font-medium text-slate-900 dark:text-slate-100">{l.account_code}</span>
                          <span className="text-slate-600 dark:text-slate-300">{l.account_name}</span>
                          {l.is_control_account && (
                            <span title="Subledger Control Account" className="inline-flex items-center gap-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-400">
                              <Lock className="h-3 w-3" /> CTRL
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-2.5 py-1.5 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                        {Object.entries(l.dimensions || {}).length > 0
                          ? Object.entries(l.dimensions).map(([k, v]) => `${k}:${v}`).join(' · ')
                          : '—'}
                      </td>
                      <td className="px-2.5 py-1.5 font-mono text-[11px] text-slate-600 dark:text-slate-300">
                        {l.tax_code !== 'NONE' ? `${l.tax_code} (${fmtCur(l.tax_amount_cents, base)})` : '—'}
                      </td>
                      {multiCur && (
                        <>
                          <td className="px-2.5 py-1.5 font-mono text-[11px] text-slate-600 dark:text-slate-300">
                            {lineCur} {lineCur !== base ? `@ ${l.exchange_rate}` : ''}
                          </td>
                          <td className="px-2.5 py-1.5 text-right font-mono tabular-nums text-slate-500 dark:text-slate-400">
                            {l.tx_debit_cents > 0 ? fmtCur(l.tx_debit_cents, lineCur) : '—'}
                          </td>
                          <td className="px-2.5 py-1.5 text-right font-mono tabular-nums text-slate-500 dark:text-slate-400">
                            {l.tx_credit_cents > 0 ? fmtCur(l.tx_credit_cents, lineCur) : '—'}
                          </td>
                        </>
                      )}
                      <td className="px-2.5 py-1.5 text-right font-mono font-medium tabular-nums text-slate-900 dark:text-slate-100">
                        {l.base_debit_cents > 0 ? fmtCur(l.base_debit_cents, base) : '—'}
                      </td>
                      <td className="px-2.5 py-1.5 text-right font-mono font-medium tabular-nums text-slate-900 dark:text-slate-100">
                        {l.base_credit_cents > 0 ? fmtCur(l.base_credit_cents, base) : '—'}
                      </td>
                      <td className="max-w-[200px] truncate px-2.5 py-1.5 text-slate-500 dark:text-slate-400" title={l.description || l.memo || ''}>
                        {l.description || l.memo || '—'}
                      </td>
                    </tr>
                  );})}
                </tbody>
              </table>
            </div>
            {preview.transaction_summaries && preview.transaction_summaries.length > 0 && (
              <div className="mt-2.5 flex flex-wrap gap-2 text-[11px]">
                {preview.transaction_summaries.map((t) => (
                  <div
                    key={t.key}
                    className={`rounded border px-2 py-1 font-mono ${
                      t.balanced && t.narration_consistent && t.date_consistent
                        ? 'border-emerald-200 bg-emerald-50/70 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-300'
                        : 'border-rose-200 bg-rose-50/70 text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-300'
                    }`}
                  >
                    {t.reference || t.posting_date}: Dr {fmtCur(t.base_debit_cents, base)} / Cr {fmtCur(t.base_credit_cents, base)}
                    {!t.balanced ? ` · OOB ${fmtCur(Math.abs(t.out_of_balance_cents), base)}` : ''}
                    {!t.narration_consistent ? ' · Narration mismatch' : ''}
                    {!t.date_consistent ? ' · Date mismatch' : ''}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Account Balance Movements (Before -> After) & Control Account Impact */}
          <div className="grid gap-4 lg:grid-cols-3">
            <div className="lg:col-span-2">
              <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                GL Balance Movement (Before → After)
              </h3>
              <div className="overflow-x-auto rounded border border-slate-200 dark:border-slate-800">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 bg-slate-50 text-[11px] uppercase tracking-wider text-slate-500 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-400">
                    <tr>
                      <th className="px-2.5 py-1.5">Account</th>
                      <th className="px-2.5 py-1.5 text-right">Before</th>
                      <th className="px-2.5 py-1.5 text-right">Net Delta</th>
                      <th className="px-2.5 py-1.5 text-right">After</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                    {preview.account_impacts.map((imp) => {
                      const netDelta = imp.after_balance_cents - imp.before_balance_cents;
                      return (
                        <tr key={imp.account_id}>
                          <td className="px-2.5 py-1.5">
                            <span className="font-mono font-medium text-slate-900 dark:text-slate-100">{imp.code}</span>{' '}
                            <span className="text-slate-600 dark:text-slate-300">{imp.name}</span>
                            {imp.is_control_account && (
                              <span className="ml-1.5 text-[10px] font-medium text-amber-700 dark:text-amber-400">
                                {imp.subledger_type || 'CONTROL'}
                              </span>
                            )}
                          </td>
                          <td className="px-2.5 py-1.5 text-right font-mono tabular-nums text-slate-500 dark:text-slate-400">
                            {fmtCur(imp.before_balance_cents, base)}
                          </td>
                          <td className="px-2.5 py-1.5 text-right font-mono tabular-nums text-slate-700 dark:text-slate-200">
                            {netDelta >= 0 ? `+${fmtCur(netDelta, base)}` : fmtCur(netDelta, base)}
                          </td>
                          <td className="px-2.5 py-1.5 text-right font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                            <span className="inline-flex items-center gap-1">
                              <ArrowRight className="h-3 w-3 text-slate-400" />
                              {fmtCur(imp.after_balance_cents, base)}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Tax & Control Summary */}
            <div className="space-y-3">
              <div className="rounded border border-slate-200 p-3 dark:border-slate-800">
                <h4 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Subledger Control Movements
                </h4>
                {preview.control_account_impacts.length === 0 ? (
                  <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">No control accounts impacted.</p>
                ) : (
                  <ul className="mt-2 space-y-1.5 text-xs">
                    {preview.control_account_impacts.map((c) => (
                      <li key={c.account_id} className="flex items-center justify-between gap-2">
                        <span className="flex items-center gap-1 text-amber-800 dark:text-amber-300">
                          <Lock className="h-3 w-3" />
                          {c.code} ({c.subledger_type || 'Subledger'})
                        </span>
                        <span className="font-mono tabular-nums text-slate-800 dark:text-slate-200">
                          {fmtCur(c.after_balance_cents - c.before_balance_cents, base)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="rounded border border-slate-200 p-3 dark:border-slate-800">
                <h4 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Tax Impact Summary
                </h4>
                {preview.tax_summary.length === 0 ? (
                  <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">No taxable lines detected.</p>
                ) : (
                  <ul className="mt-2 space-y-1.5 text-xs">
                    {preview.tax_summary.map((t) => (
                      <li key={t.tax_code} className="flex items-center justify-between gap-2">
                        <span className="text-slate-700 dark:text-slate-300">
                          {t.label} <span className="text-slate-400">({t.tax_account_code || 'memo'})</span>
                        </span>
                        <span className="font-mono font-medium tabular-nums text-slate-900 dark:text-slate-100">
                          {fmtCur(t.tax_amount_cents, base)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {autoReverseEnabled && autoReverseDate && (
                <div className="rounded border border-slate-200 bg-slate-50 p-3 text-xs dark:border-slate-800 dark:bg-slate-950/60">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Auto-Reversing Accrual
                  </div>
                  <p className="mt-1 text-slate-700 dark:text-slate-300">
                    A mirrored offsetting journal will automatically be generated and posted dated{' '}
                    <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">{autoReverseDate}</span>.
                  </p>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-5 py-3 dark:border-slate-800 dark:bg-slate-950/60">
          <span className="text-xs text-slate-500 dark:text-slate-400">
            Posted entries are strictly immutable and audited.
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            >
              Back to Editor
            </button>
            <button
              type="button"
              disabled={!preview.valid || !canPost || posting}
              onClick={onConfirmPost}
              className="rounded bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white"
            >
              {posting
                ? 'Committing...'
                : preview.requires_approval
                  ? 'Submit for Approval'
                  : 'Commit & Post Journal'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
