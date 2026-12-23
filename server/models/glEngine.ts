import crypto from 'crypto';
import {
  store,
  nextId,
  nextSequenceNumber,
  nowIso,
  todayIso,
  User,
  Account,
  JournalHeader,
  JournalLineExtended,
  JournalAttachment,
  JournalStatus,
  PeriodStatus,
  AccountingPeriod,
  Dimension,
  DimensionValue,
  PostingGroup,
  GlSettings,
} from '../store.js';
import { roundCents } from '../money.js';
import { hasPermission } from '../auth.js';
import * as audit from './audit.js';

export class GlValidationError extends Error {
  status: number;
  code: string;
  details?: unknown;
  constructor(message: string, status = 400, code = 'GL_VALIDATION_ERROR', details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface JournalLineInput {
  line_no?: number;
  tx_date?: string;
  reference?: string | null;
  account_id?: number;
  account_code?: string;
  currency_code?: string;
  exchange_rate?: number;
  tx_debit_cents?: number;
  tx_credit_cents?: number;
  /** Convenience decimal inputs if not sending integer cents */
  debit?: number | string;
  credit?: number | string;
  tax_code?: string;
  dimensions?: Record<string, string>;
  subledger_type?: string | null;
  subledger_ref?: string | null;
  description?: string | null;
  memo?: string | null;
}

export interface JournalDraftInput {
  id?: number;
  entry_date: string;
  reference?: string | null;
  description: string;
  currency_code?: string;
  exchange_rate?: number;
  posting_group_id?: number | null;
  auto_reverse_enabled?: boolean;
  auto_reverse_date?: string | null;
  control_override_requested?: boolean;
  control_override_reason?: string | null;
  duplicate_acknowledged?: boolean;
  source_type?: string;
  lines: JournalLineInput[];
}

export interface ValidationIssue {
  code: string;
  severity: 'error' | 'warning';
  field?: string;
  line_no?: number;
  message: string;
}

export interface AccountImpact {
  account_id: number;
  code: string;
  name: string;
  type: Account['type'];
  is_control_account: boolean;
  subledger_type: string | null;
  normal_balance: 'DEBIT' | 'CREDIT';
  before_balance_cents: number;
  debit_delta_cents: number;
  credit_delta_cents: number;
  after_balance_cents: number;
}

export interface TaxImpact {
  tax_code: string;
  label: string;
  rate_pct: number;
  tax_account_code: string | null;
  base_amount_cents: number;
  tax_amount_cents: number;
}

export interface DuplicateMatch {
  id: number;
  journal_no: string;
  entry_date: string;
  reference: string | null;
  total_base_debit_cents: number;
  status: JournalStatus;
  description: string;
}

const ALLOWED_ATTACHMENT_MIMES = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
  'text/csv',
  'text/plain',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel',
]);
const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024; // 5 MB
const MAX_ATTACHMENTS_PER_JOURNAL = 5;

/**
 * Snapshot-based atomic transaction wrapper for the in-memory store.
 * Guarantees all-or-nothing writes across journal headers, lines, legacy ledger sync, and counters.
 */
export function withTransaction<T>(fn: () => T): T {
  const snap = {
    journal_headers: store.journal_headers.map((r) => ({ ...r })),
    gl_journal_lines: store.gl_journal_lines.map((r) => ({ ...r, dimensions: { ...r.dimensions } })),
    journal_entries: store.journal_entries.map((r) => ({ ...r })),
    journal_lines: store.journal_lines.map((r) => ({ ...r })),
    fctr_runs: store.fctr_runs.map((r) => ({ ...r, closing_rates: { ...r.closing_rates } })),
    audit_logs: store.audit_logs.map((r) => ({ ...r })),
    counters: { ...store.counters },
  };
  try {
    return fn();
  } catch (err) {
    store.journal_headers = snap.journal_headers;
    store.gl_journal_lines = snap.gl_journal_lines;
    store.journal_entries = snap.journal_entries;
    store.journal_lines = snap.journal_lines;
    store.fctr_runs = snap.fctr_runs;
    store.audit_logs = snap.audit_logs;
    store.counters = snap.counters;
    throw err;
  }
}

export function isControlAccount(acc: Account): boolean {
  return Boolean(acc.is_control_account ?? acc.is_control === 1);
}

export function canOverrideControlAccount(user: User | null | undefined): boolean {
  if (!user) return false;
  if (user.role === 'admin') return true;
  return hasPermission(user, 'Accounting', 'approve');
}

export function getGlSettings(): GlSettings {
  return {
    ...store.gl_settings,
    fx_rates: { ...store.gl_settings.fx_rates },
    tax_codes: store.gl_settings.tax_codes.map((t) => ({ ...t })),
  };
}

export function updateGlSettings(patch: Partial<GlSettings>, user: User): GlSettings {
  if (patch.functional_currency !== undefined) {
    const cur = String(patch.functional_currency).trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(cur)) {
      throw new GlValidationError('Functional currency must be a 3-letter ISO code.', 400);
    }
    store.gl_settings.functional_currency = cur;
  }
  if (patch.approval_threshold_cents !== undefined) {
    const thr = Math.round(Number(patch.approval_threshold_cents));
    if (!Number.isFinite(thr) || thr < 0) {
      throw new GlValidationError('Approval threshold must be a non-negative amount.', 400);
    }
    store.gl_settings.approval_threshold_cents = thr;
  }
  if (patch.enforce_segregation_of_duties !== undefined) {
    store.gl_settings.enforce_segregation_of_duties = Boolean(patch.enforce_segregation_of_duties);
  }
  if (patch.require_control_override_reason !== undefined) {
    store.gl_settings.require_control_override_reason = Boolean(patch.require_control_override_reason);
  }
  if (patch.allow_soft_close_admin_post !== undefined) {
    store.gl_settings.allow_soft_close_admin_post = Boolean(patch.allow_soft_close_admin_post);
  }
  if (patch.fx_rates && typeof patch.fx_rates === 'object') {
    const nextRates: Record<string, number> = { ...store.gl_settings.fx_rates };
    for (const [code, val] of Object.entries(patch.fx_rates)) {
      const c = code.trim().toUpperCase();
      const num = Number(val);
      if (c && Number.isFinite(num) && num > 0) {
        nextRates[c] = num;
      }
    }
    nextRates[store.gl_settings.functional_currency] = 1;
    store.gl_settings.fx_rates = nextRates;
  }
  store.gl_settings.updated_by = user.id;
  store.gl_settings.updated_at = nowIso();
  audit.logAudit({
    user_id: user.id,
    module: 'Accounting',
    action: 'UPDATE_GL_SETTINGS',
    entity_ref: 'GL-SETTINGS',
    summary: `Updated GL settings (threshold: ${(store.gl_settings.approval_threshold_cents / 100).toFixed(2)}, SoD: ${store.gl_settings.enforce_segregation_of_duties})`,
  });
  return getGlSettings();
}

export function findPeriodForDate(dateStr: string): AccountingPeriod | null {
  if (!dateStr) return null;
  return (
    store.accounting_periods.find((p) => dateStr >= p.start_date && dateStr <= p.end_date) || null
  );
}

export function listPeriods(): AccountingPeriod[] {
  return [...store.accounting_periods].sort((a, b) => a.start_date.localeCompare(b.start_date));
}

export function createPeriod(
  input: { fiscal_year: number; period_number: number; period_name?: string; start_date: string; end_date: string; notes?: string },
  user: User
): AccountingPeriod {
  if (!input.start_date || !input.end_date || input.end_date < input.start_date) {
    throw new GlValidationError('Valid start_date and end_date are required.', 400);
  }
  const code = `${input.fiscal_year}-${String(input.period_number).padStart(2, '0')}`;
  if (store.accounting_periods.some((p) => p.period_code === code)) {
    throw new GlValidationError(`Period ${code} already exists.`, 409);
  }
  const p: AccountingPeriod = {
    id: nextId('accounting_periods'),
    period_code: code,
    period_name: (input.period_name || code).trim(),
    fiscal_year: Number(input.fiscal_year),
    period_number: Number(input.period_number),
    start_date: input.start_date,
    end_date: input.end_date,
    status: 'OPEN',
    closed_by: null,
    closed_at: null,
    notes: input.notes?.trim() || null,
  };
  store.accounting_periods.push(p);
  audit.logAudit({
    user_id: user.id,
    module: 'Accounting',
    action: 'CREATE_PERIOD',
    entity_ref: p.period_code,
    summary: `Created accounting period ${p.period_name} (${p.start_date} to ${p.end_date})`,
  });
  return p;
}

export function updatePeriodStatus(
  periodId: number,
  status: PeriodStatus,
  notes: string | undefined,
  user: User
): AccountingPeriod {
  const period = store.accounting_periods.find((p) => p.id === periodId);
  if (!period) throw new GlValidationError('Accounting period not found.', 404);
  if (!['OPEN', 'SOFT_CLOSED', 'CLOSED'].includes(status)) {
    throw new GlValidationError('Invalid period status.', 400);
  }
  const prev = period.status;
  period.status = status;
  if (status === 'CLOSED' || status === 'SOFT_CLOSED') {
    period.closed_by = user.id;
    period.closed_at = nowIso();
  } else {
    period.closed_by = null;
    period.closed_at = null;
  }
  if (notes !== undefined) period.notes = notes.trim() || null;
  audit.logAudit({
    user_id: user.id,
    module: 'Accounting',
    action: `PERIOD_${status}`,
    entity_ref: period.period_code,
    summary: `Changed period ${period.period_name} from ${prev} to ${status}`,
  });
  return { ...period };
}

export function listDimensionsWithValues(): Array<Dimension & { values: DimensionValue[] }> {
  return [...store.dimensions]
    .sort((a, b) => a.sort_order - b.sort_order)
    .map((d) => ({
      ...d,
      values: store.dimension_values
        .filter((v) => v.dimension_id === d.id)
        .sort((a, b) => a.code.localeCompare(b.code)),
    }));
}

export function createDimension(
  input: { key: string; label: string; is_required?: boolean },
  user: User
): Dimension {
  const key = String(input.key || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '_');
  const label = String(input.label || '').trim();
  if (!key || !label) throw new GlValidationError('Dimension key and label are required.', 400);
  if (store.dimensions.some((d) => d.key === key)) {
    throw new GlValidationError(`Dimension key "${key}" already exists.`, 409);
  }
  const dim: Dimension = {
    id: nextId('dimensions'),
    key,
    label,
    is_required: Boolean(input.is_required),
    sort_order: store.dimensions.length + 1,
    active: true,
    created_at: nowIso(),
  };
  store.dimensions.push(dim);
  audit.logAudit({
    user_id: user.id,
    module: 'Accounting',
    action: 'CREATE_DIMENSION',
    entity_ref: key,
    summary: `Created accounting dimension ${label}`,
  });
  return dim;
}

export function addDimensionValue(
  dimensionId: number,
  input: { code: string; name: string },
  user: User
): DimensionValue {
  const dim = store.dimensions.find((d) => d.id === dimensionId);
  if (!dim) throw new GlValidationError('Dimension not found.', 404);
  const code = String(input.code || '').trim().toUpperCase();
  const name = String(input.name || '').trim();
  if (!code || !name) throw new GlValidationError('Value code and name are required.', 400);
  if (store.dimension_values.some((v) => v.dimension_id === dimensionId && v.code === code)) {
    throw new GlValidationError(`Value "${code}" already exists for ${dim.label}.`, 409);
  }
  const val: DimensionValue = {
    id: nextId('dimension_values'),
    dimension_id: dimensionId,
    code,
    name,
    active: true,
    created_at: nowIso(),
  };
  store.dimension_values.push(val);
  audit.logAudit({
    user_id: user.id,
    module: 'Accounting',
    action: 'ADD_DIMENSION_VALUE',
    entity_ref: `${dim.key}:${code}`,
    summary: `Added dimension value ${code} — ${name} under ${dim.label}`,
  });
  return val;
}

export function toggleDimensionValue(valueId: number, active: boolean, user: User): DimensionValue {
  const val = store.dimension_values.find((v) => v.id === valueId);
  if (!val) throw new GlValidationError('Dimension value not found.', 404);
  val.active = Boolean(active);
  audit.logAudit({
    user_id: user.id,
    module: 'Accounting',
    action: 'UPDATE_DIMENSION_VALUE',
    entity_ref: val.code,
    summary: `${val.active ? 'Activated' : 'Deactivated'} dimension value ${val.code} (${val.name})`,
  });
  return { ...val };
}

export function listPostingGroups(): PostingGroup[] {
  return store.posting_groups.map((pg) => ({
    ...pg,
    mappings: pg.mappings.map((m) => ({ ...m })),
  }));
}

export function savePostingGroup(
  input: {
    id?: number;
    code: string;
    name: string;
    module: string;
    description?: string;
    active?: boolean;
    mappings: Array<{
      role_key: string;
      account_id?: number;
      account_code?: string;
      default_side: 'DEBIT' | 'CREDIT';
      description?: string;
    }>;
  },
  user: User
): PostingGroup {
  const code = String(input.code || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '_');
  const name = String(input.name || '').trim();
  const moduleName = String(input.module || 'GENERAL').trim().toUpperCase();
  if (!code || !name) throw new GlValidationError('Posting group code and name are required.', 400);

  const resolvedMappings = (input.mappings || []).map((m) => {
    const acc = m.account_id
      ? store.accounts.find((a) => a.id === Number(m.account_id))
      : store.accounts.find((a) => a.code === String(m.account_code || '').trim());
    if (!acc) {
      throw new GlValidationError(`Mapped account not found for role "${m.role_key}".`, 400);
    }
    return {
      role_key: String(m.role_key || '').trim().toUpperCase(),
      account_id: acc.id,
      account_code: acc.code,
      default_side: m.default_side === 'CREDIT' ? ('CREDIT' as const) : ('DEBIT' as const),
      description: String(m.description || '').trim(),
    };
  });

  if (resolvedMappings.length === 0) {
    throw new GlValidationError('At least one account mapping is required.', 400);
  }

  if (input.id) {
    const existing = store.posting_groups.find((pg) => pg.id === input.id);
    if (!existing) throw new GlValidationError('Posting group not found.', 404);
    existing.code = code;
    existing.name = name;
    existing.module = moduleName;
    existing.description = input.description?.trim() || null;
    existing.active = input.active !== undefined ? Boolean(input.active) : existing.active;
    existing.mappings = resolvedMappings;
    existing.updated_at = nowIso();
    audit.logAudit({
      user_id: user.id,
      module: 'Accounting',
      action: 'UPDATE_POSTING_GROUP',
      entity_ref: code,
      summary: `Updated posting group ${code} (${resolvedMappings.length} mappings)`,
    });
    return { ...existing, mappings: existing.mappings.map((m) => ({ ...m })) };
  }

  if (store.posting_groups.some((pg) => pg.code === code)) {
    throw new GlValidationError(`Posting group "${code}" already exists.`, 409);
  }
  const pg: PostingGroup = {
    id: nextId('posting_groups'),
    code,
    name,
    module: moduleName,
    description: input.description?.trim() || null,
    active: input.active !== false,
    mappings: resolvedMappings,
    created_at: nowIso(),
    updated_at: nowIso(),
  };
  store.posting_groups.push(pg);
  audit.logAudit({
    user_id: user.id,
    module: 'Accounting',
    action: 'CREATE_POSTING_GROUP',
    entity_ref: code,
    summary: `Created posting group ${code} (${resolvedMappings.length} mappings)`,
  });
  return { ...pg, mappings: pg.mappings.map((m) => ({ ...m })) };
}

export function resolvePostingGroupAccount(groupCode: string, roleKey: string) {
  const pg = store.posting_groups.find((p) => p.code === groupCode.toUpperCase() && p.active);
  if (!pg) throw new GlValidationError(`Active posting group "${groupCode}" not found.`, 404);
  const mapping = pg.mappings.find((m) => m.role_key === roleKey.toUpperCase());
  if (!mapping) {
    throw new GlValidationError(`Role "${roleKey}" not mapped in posting group "${groupCode}".`, 404);
  }
  const acc = store.accounts.find((a) => a.id === mapping.account_id);
  if (!acc) throw new GlValidationError(`Mapped GL account ${mapping.account_code} missing.`, 500);
  return { posting_group: pg.code, role_key: mapping.role_key, default_side: mapping.default_side, account: acc };
}

function resolveAccount(line: JournalLineInput): Account | null {
  if (line.account_id) return store.accounts.find((a) => a.id === Number(line.account_id)) || null;
  if (line.account_code) {
    return store.accounts.find((a) => a.code === String(line.account_code).trim()) || null;
  }
  return null;
}

function toLineCents(line: JournalLineInput, field: 'debit' | 'credit'): number {
  const centsField = field === 'debit' ? line.tx_debit_cents : line.tx_credit_cents;
  if (centsField !== undefined && centsField !== null) {
    return roundCents(Number(centsField) || 0);
  }
  const decVal = field === 'debit' ? line.debit : line.credit;
  if (decVal === undefined || decVal === null || decVal === '') return 0;
  const parsed = Number(decVal);
  if (!Number.isFinite(parsed)) return 0;
  return roundCents(parsed * 100);
}

function getCurrentAccountBalanceCents(account: Account): number {
  let dr = 0;
  let cr = 0;
  for (const jl of store.journal_lines) {
    if (jl.account_id === account.id) {
      dr += jl.debit;
      cr += jl.credit;
    }
  }
  const isDebitNormal = account.type === 'Asset' || account.type === 'Expense';
  return isDebitNormal ? dr - cr : cr - dr;
}

export function validateJournalDraft(
  input: JournalDraftInput,
  user: User | null | undefined,
  opts?: { isReversal?: boolean; excludeHeaderId?: number }
) {
  const settings = store.gl_settings;
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  const entryDate = String(input.entry_date || '').trim();
  const reference = input.reference ? String(input.reference).trim() : null;
  const description = String(input.description || '').trim();
  const currencyCode = String(input.currency_code || settings.functional_currency).trim().toUpperCase();
  const fxRate =
    currencyCode === settings.functional_currency
      ? 1
      : Number(input.exchange_rate ?? settings.fx_rates[currencyCode] ?? 0);

  if (!/^\d{4}-\d{2}-\d{2}$/.test(entryDate)) {
    errors.push({ code: 'INVALID_DATE', severity: 'error', field: 'entry_date', message: 'Valid posting date (YYYY-MM-DD) is required.' });
  }
  const hasLineDesc =
    Array.isArray(input.lines) &&
    input.lines.some((l) => String(l.description || l.memo || '').trim().length > 0);
  if (!description && !hasLineDesc) {
    errors.push({ code: 'MISSING_DESCRIPTION', severity: 'error', field: 'description', message: 'Journal narration/description is required.' });
  }
  if (!Number.isFinite(fxRate) || fxRate <= 0) {
    errors.push({ code: 'INVALID_FX_RATE', severity: 'error', field: 'exchange_rate', message: `A positive exchange rate is required for ${currencyCode}.` });
  }

  // Period-lock enforcement
  const period = findPeriodForDate(entryDate);
  if (entryDate && !period) {
    warnings.push({
      code: 'PERIOD_NOT_DEFINED',
      severity: 'warning',
      field: 'entry_date',
      message: `No accounting period is defined covering ${entryDate}.`,
    });
  } else if (period) {
    if (period.status === 'CLOSED') {
      errors.push({
        code: 'PERIOD_CLOSED',
        severity: 'error',
        field: 'entry_date',
        message: `Accounting period ${period.period_name} (${period.period_code}) is CLOSED. Postings dated inside closed periods are blocked.`,
      });
    } else if (period.status === 'SOFT_CLOSED') {
      const canSoftPost = user?.role === 'admin' && settings.allow_soft_close_admin_post;
      if (!canSoftPost) {
        errors.push({
          code: 'PERIOD_SOFT_CLOSED',
          severity: 'error',
          field: 'entry_date',
          message: `Accounting period ${period.period_name} is SOFT-CLOSED. Only administrators can post adjustments.`,
        });
      } else {
        warnings.push({
          code: 'PERIOD_SOFT_CLOSED_ADMIN',
          severity: 'warning',
          field: 'entry_date',
          message: `Posting into soft-closed period ${period.period_name} using administrator privileges.`,
        });
      }
    }
  }

  // Auto-reverse date validation
  const autoRevEnabled = Boolean(input.auto_reverse_enabled);
  const autoRevDate = input.auto_reverse_date ? String(input.auto_reverse_date).trim() : null;
  if (autoRevEnabled) {
    if (!autoRevDate || !/^\d{4}-\d{2}-\d{2}$/.test(autoRevDate)) {
      errors.push({ code: 'AUTO_REV_DATE_REQUIRED', severity: 'error', field: 'auto_reverse_date', message: 'Auto-reverse date is required when auto-reverse is enabled.' });
    } else if (entryDate && autoRevDate <= entryDate) {
      errors.push({ code: 'AUTO_REV_DATE_ORDER', severity: 'error', field: 'auto_reverse_date', message: 'Auto-reverse date must be after the posting date.' });
    } else {
      const revPeriod = findPeriodForDate(autoRevDate);
      if (revPeriod && revPeriod.status === 'CLOSED') {
        errors.push({
          code: 'AUTO_REV_PERIOD_CLOSED',
          severity: 'error',
          field: 'auto_reverse_date',
          message: `Auto-reverse date falls inside CLOSED period ${revPeriod.period_name}.`,
        });
      }
    }
  }

  const rawLines = Array.isArray(input.lines) ? input.lines : [];
  const activeDims = store.dimensions.filter((d) => d.active);
  const taxMap = new Map(settings.tax_codes.map((t) => [t.code, t]));

  const previewLines: Array<{
    line_no: number;
    tx_date: string;
    reference: string | null;
    account_id: number;
    account_code: string;
    account_name: string;
    account_type: Account['type'];
    is_control_account: boolean;
    subledger_type: string | null;
    currency_code: string;
    exchange_rate: number;
    tx_debit_cents: number;
    tx_credit_cents: number;
    base_debit_cents: number;
    base_credit_cents: number;
    tax_code: string;
    tax_rate_pct: number;
    tax_amount_cents: number;
    dimensions: Record<string, string>;
    description: string | null;
    memo: string | null;
  }> = [];

  let txTotalDebit = 0;
  let txTotalCredit = 0;
  let baseTotalDebit = 0;
  let baseTotalCredit = 0;
  const controlHits: Array<{ line_no: number; account_code: string; account_name: string; subledger_type: string | null }> = [];
  const taxAgg = new Map<string, TaxImpact>();
  const impactMap = new Map<number, AccountImpact>();
  const dimAgg = new Map<string, { dimension: string; value: string; debit_cents: number; credit_cents: number }>();

  rawLines.forEach((raw, idx) => {
    const lineNo = raw.line_no ?? idx + 1;
    const txDr = toLineCents(raw, 'debit');
    const txCr = toLineCents(raw, 'credit');
    // Skip completely empty trailing rows in interactive grids
    if (!raw.account_id && !raw.account_code && txDr === 0 && txCr === 0 && !(raw.memo || '').trim()) {
      return;
    }

    const acc = resolveAccount(raw);
    if (!acc) {
      errors.push({ code: 'INVALID_ACCOUNT', severity: 'error', line_no: lineNo, message: `Line ${lineNo}: Select a valid GL account.` });
      return;
    }
    if (txDr < 0 || txCr < 0) {
      errors.push({ code: 'NEGATIVE_AMOUNT', severity: 'error', line_no: lineNo, message: `Line ${lineNo}: Debit and credit amounts cannot be negative.` });
    }
    if (txDr > 0 && txCr > 0) {
      errors.push({ code: 'BOTH_SIDES_ENTERED', severity: 'error', line_no: lineNo, message: `Line ${lineNo}: Enter either a debit or a credit, not both.` });
    }
    if (txDr === 0 && txCr === 0) {
      errors.push({ code: 'ZERO_LINE', severity: 'error', line_no: lineNo, message: `Line ${lineNo}: Amount must be greater than 0.00.` });
    }

    // Check required dimensions
    const dims: Record<string, string> = {};
    if (raw.dimensions && typeof raw.dimensions === 'object') {
      for (const [k, v] of Object.entries(raw.dimensions)) {
        const cleanVal = String(v || '').trim();
        if (cleanVal) dims[k] = cleanVal;
      }
    }
    for (const d of activeDims) {
      if (d.is_required && !dims[d.key]) {
        errors.push({
          code: 'MISSING_DIMENSION',
          severity: 'error',
          line_no: lineNo,
          message: `Line ${lineNo}: Required dimension "${d.label}" is missing.`,
        });
      }
    }

    // Control account guard
    const ctrl = isControlAccount(acc);
    if (ctrl && !opts?.isReversal) {
      controlHits.push({
        line_no: lineNo,
        account_code: acc.code,
        account_name: acc.name,
        subledger_type: acc.subledger_type || null,
      });
    }

    const lineDate = raw.tx_date && /^\d{4}-\d{2}-\d{2}$/.test(String(raw.tx_date).trim())
      ? String(raw.tx_date).trim()
      : entryDate;
    const linePeriod = findPeriodForDate(lineDate);
    if (raw.tx_date && !/^\d{4}-\d{2}-\d{2}$/.test(String(raw.tx_date).trim())) {
      errors.push({ code: 'INVALID_LINE_DATE', severity: 'error', line_no: lineNo, message: `Line ${lineNo}: Enter a valid transaction date (YYYY-MM-DD).` });
    } else if (lineDate !== entryDate && linePeriod) {
      if (linePeriod.status === 'CLOSED') {
        errors.push({
          code: 'LINE_PERIOD_CLOSED',
          severity: 'error',
          line_no: lineNo,
          message: `Line ${lineNo} date ${lineDate} falls inside CLOSED period ${linePeriod.period_name}.`,
        });
      } else if (linePeriod.status === 'SOFT_CLOSED' && !(user?.role === 'admin' && settings.allow_soft_close_admin_post)) {
        errors.push({
          code: 'LINE_PERIOD_SOFT_CLOSED',
          severity: 'error',
          line_no: lineNo,
          message: `Line ${lineNo} date ${lineDate} falls inside SOFT-CLOSED period ${linePeriod.period_name}.`,
        });
      }
    }

    const lineCurRaw = raw.currency_code ? String(raw.currency_code).trim() : currencyCode;
    const lineCur = lineCurRaw.toUpperCase() === 'ZWG' || lineCurRaw.toUpperCase() === 'ZIG' ? 'ZiG' : lineCurRaw.toUpperCase();
    const lineFx =
      lineCur === settings.functional_currency
        ? 1
        : Number(raw.exchange_rate ?? (lineCur === currencyCode ? fxRate : settings.fx_rates[lineCur] ?? 0));
    if (!Number.isFinite(lineFx) || lineFx <= 0) {
      errors.push({
        code: 'INVALID_LINE_FX',
        severity: 'error',
        line_no: lineNo,
        message: `Line ${lineNo}: Positive exchange rate required for ${lineCur}.`,
      });
    }

    const baseDr = lineFx > 0 ? roundCents(txDr * lineFx) : 0;
    const baseCr = lineFx > 0 ? roundCents(txCr * lineFx) : 0;

    // Tax calculation (informational / preview impact)
    const taxCodeKey = String(raw.tax_code || 'NONE').toUpperCase();
    const taxDef = taxMap.get(taxCodeKey) || { code: 'NONE', label: 'No Tax', rate_pct: 0, tax_account_code: null };
    const baseAmt = Math.max(baseDr, baseCr);
    const taxAmt = taxDef.rate_pct > 0 ? roundCents((baseAmt * taxDef.rate_pct) / 100) : 0;
    if (taxDef.rate_pct > 0 && baseAmt > 0) {
      const existing = taxAgg.get(taxDef.code) || {
        tax_code: taxDef.code,
        label: taxDef.label,
        rate_pct: taxDef.rate_pct,
        tax_account_code: taxDef.tax_account_code,
        base_amount_cents: 0,
        tax_amount_cents: 0,
      };
      existing.base_amount_cents += baseAmt;
      existing.tax_amount_cents += taxAmt;
      taxAgg.set(taxDef.code, existing);
    }

    const lineDesc = raw.description
      ? String(raw.description).trim()
      : raw.memo
        ? String(raw.memo).trim()
        : null;
    const lineRef = raw.reference
      ? String(raw.reference).trim()
      : reference || null;

    txTotalDebit += txDr;
    txTotalCredit += txCr;
    baseTotalDebit += baseDr;
    baseTotalCredit += baseCr;

    previewLines.push({
      line_no: lineNo,
      tx_date: lineDate,
      reference: lineRef,
      account_id: acc.id,
      account_code: acc.code,
      account_name: acc.name,
      account_type: acc.type,
      is_control_account: ctrl,
      subledger_type: acc.subledger_type || null,
      currency_code: lineCur,
      exchange_rate: lineFx > 0 ? lineFx : 1,
      tx_debit_cents: txDr,
      tx_credit_cents: txCr,
      base_debit_cents: baseDr,
      base_credit_cents: baseCr,
      tax_code: taxDef.code,
      tax_rate_pct: taxDef.rate_pct,
      tax_amount_cents: taxAmt,
      dimensions: dims,
      description: lineDesc,
      memo: raw.memo ? String(raw.memo).trim() : lineDesc,
    });

    // Account impact aggregation
    let imp = impactMap.get(acc.id);
    if (!imp) {
      const before = getCurrentAccountBalanceCents(acc);
      imp = {
        account_id: acc.id,
        code: acc.code,
        name: acc.name,
        type: acc.type,
        is_control_account: ctrl,
        subledger_type: acc.subledger_type || null,
        normal_balance: acc.type === 'Asset' || acc.type === 'Expense' ? 'DEBIT' : 'CREDIT',
        before_balance_cents: before,
        debit_delta_cents: 0,
        credit_delta_cents: 0,
        after_balance_cents: before,
      };
      impactMap.set(acc.id, imp);
    }
    imp.debit_delta_cents += baseDr;
    imp.credit_delta_cents += baseCr;
    const signDelta = imp.normal_balance === 'DEBIT' ? imp.debit_delta_cents - imp.credit_delta_cents : imp.credit_delta_cents - imp.debit_delta_cents;
    imp.after_balance_cents = imp.before_balance_cents + signDelta;

    for (const [dKey, dVal] of Object.entries(dims)) {
      const k = `${dKey}::${dVal}`;
      const cur = dimAgg.get(k) || { dimension: dKey, value: dVal, debit_cents: 0, credit_cents: 0 };
      cur.debit_cents += baseDr;
      cur.credit_cents += baseCr;
      dimAgg.set(k, cur);
    }
  });

  if (previewLines.length < 2) {
    errors.push({ code: 'MIN_LINES', severity: 'error', message: 'At least two balanced journal lines are required.' });
  }

  // Control account locking enforcement
  const overrideAllowed = canOverrideControlAccount(user);
  const overrideRequested = Boolean(input.control_override_requested);
  const overrideReason = String(input.control_override_reason || '').trim();
  if (controlHits.length > 0 && !opts?.isReversal) {
    const names = Array.from(new Set(controlHits.map((c) => `${c.account_code} ${c.account_name}`))).join(', ');
    if (!overrideAllowed) {
      errors.push({
        code: 'CONTROL_ACCOUNT_LOCKED',
        severity: 'error',
        message: `Direct manual posting to control account(s) [${names}] is blocked. Subledger control accounts require override permission.`,
      });
    } else if (!overrideRequested) {
      errors.push({
        code: 'CONTROL_OVERRIDE_REQUIRED',
        severity: 'error',
        message: `Line targets control account(s) [${names}]. Enable "Control Account Override" and supply a justification to proceed.`,
      });
    } else if (settings.require_control_override_reason && overrideReason.length < 5) {
      errors.push({
        code: 'CONTROL_OVERRIDE_REASON_REQUIRED',
        severity: 'error',
        field: 'control_override_reason',
        message: 'A justification (at least 5 characters) is required when overriding a locked control account.',
      });
    } else {
      warnings.push({
        code: 'CONTROL_OVERRIDE_ACTIVE',
        severity: 'warning',
        message: `Control account override active for [${names}] — this action will be recorded in the audit trail.`,
      });
    }
  }

  // Strict per-transaction integrity check:
  // Group lines sharing the same Reference number (or Posting Date + Narration if no reference).
  // Every transaction MUST share identical narration and posting date, AND MUST balance individually.
  const txGroups = new Map<string, typeof previewLines>();
  for (const pl of previewLines) {
    const refNorm = (pl.reference || '').trim().toLowerCase();
    const descNorm = (pl.description || '').trim().toLowerCase();
    const groupKey = refNorm ? `ref:${refNorm}` : `anon:${pl.tx_date}::${descNorm}`;
    const arr = txGroups.get(groupKey) || [];
    arr.push(pl);
    txGroups.set(groupKey, arr);
  }

  const transactionSummaries: Array<{
    key: string;
    reference: string | null;
    posting_date: string;
    description: string | null;
    line_nos: number[];
    base_debit_cents: number;
    base_credit_cents: number;
    out_of_balance_cents: number;
    narration_consistent: boolean;
    date_consistent: boolean;
    balanced: boolean;
  }> = [];

  for (const [key, grp] of txGroups.entries()) {
    const grpRef = grp[0]?.reference || null;
    const grpDate = grp[0]?.tx_date || entryDate;
    const grpDesc = grp[0]?.description || null;
    const grpDr = grp.reduce((s, l) => s + l.base_debit_cents, 0);
    const grpCr = grp.reduce((s, l) => s + l.base_credit_cents, 0);
    const grpOob = grpDr - grpCr;
    const uniqueDescs = new Set(grp.map((l) => (l.description || '').trim().toLowerCase()));
    const uniqueDates = new Set(grp.map((l) => l.tx_date));
    const narrationConsistent = uniqueDescs.size <= 1;
    const dateConsistent = uniqueDates.size <= 1;
    const balanced = grpOob === 0 && grpDr > 0;
    const label = grpRef ? `[${grpRef}]` : `[${grpDate}${grpDesc ? ` · ${grpDesc}` : ''}]`;

    transactionSummaries.push({
      key,
      reference: grpRef,
      posting_date: grpDate,
      description: grpDesc,
      line_nos: grp.map((l) => l.line_no),
      base_debit_cents: grpDr,
      base_credit_cents: grpCr,
      out_of_balance_cents: grpOob,
      narration_consistent: narrationConsistent,
      date_consistent: dateConsistent,
      balanced,
    });

    if (grpRef && !narrationConsistent) {
      errors.push({
        code: 'TXN_NARRATION_MISMATCH',
        severity: 'error',
        line_no: grp[0].line_no,
        message: `Transaction ${label} has different narrations across lines (${grp.map((l) => `L${l.line_no}`).join(', ')}). All lines sharing a reference must have the exact same narration.`,
      });
    }
    if (grpRef && !dateConsistent) {
      errors.push({
        code: 'TXN_DATE_MISMATCH',
        severity: 'error',
        line_no: grp[0].line_no,
        message: `Transaction ${label} has different posting dates across lines (${Array.from(uniqueDates).join(', ')}). All lines in a transaction must share one posting date.`,
      });
    }
    if (grpOob !== 0) {
      errors.push({
        code: 'TXN_OUT_OF_BALANCE',
        severity: 'error',
        line_no: grp[0].line_no,
        message: `Transaction ${label} is out of balance by ${(Math.abs(grpOob) / 100).toFixed(2)} ${settings.functional_currency} (Dr ${(grpDr / 100).toFixed(2)} / Cr ${(grpCr / 100).toFixed(2)}). A transaction cannot close until it is balanced.`,
      });
    }
  }

  // Strict double-entry check (batch total)
  const outOfBalanceTx = txTotalDebit - txTotalCredit;
  const outOfBalanceBase = baseTotalDebit - baseTotalCredit;
  if (outOfBalanceBase !== 0 && !errors.some((e) => e.code === 'TXN_OUT_OF_BALANCE')) {
    errors.push({
      code: 'OUT_OF_BALANCE',
      severity: 'error',
      message: `Journal is out of balance by ${(Math.abs(outOfBalanceBase) / 100).toFixed(2)} ${settings.functional_currency}. Debits must equal Credits.`,
    });
  } else if (previewLines.length >= 2 && baseTotalDebit === 0) {
    errors.push({ code: 'ZERO_JOURNAL', severity: 'error', message: 'Total journal value must be greater than zero.' });
  }

  // Duplicate detection warning (same entry_date, base total, and non-empty reference)
  const duplicateMatches: DuplicateMatch[] = [];
  if (entryDate && baseTotalDebit > 0) {
    for (const h of store.journal_headers) {
      if (opts?.excludeHeaderId && h.id === opts.excludeHeaderId) continue;
      if (h.status === 'REJECTED' || h.status === 'REVERSED') continue;
      const sameDate = h.entry_date === entryDate;
      const sameAmount = h.total_base_debit_cents === baseTotalDebit;
      const sameRef = Boolean(reference) && (h.reference || '').toLowerCase() === reference!.toLowerCase();
      if (sameDate && sameAmount && sameRef) {
        duplicateMatches.push({
          id: h.id,
          journal_no: h.journal_no,
          entry_date: h.entry_date,
          reference: h.reference,
          total_base_debit_cents: h.total_base_debit_cents,
          status: h.status,
          description: h.description,
        });
      }
    }
    if (duplicateMatches.length > 0) {
      warnings.push({
        code: 'DUPLICATE_DETECTED',
        severity: 'warning',
        message: `Possible duplicate: matches ${duplicateMatches.map((d) => d.journal_no).join(', ')} (same date, amount, and reference).`,
      });
    }
  }

  const requiresApproval = !opts?.isReversal && settings.approval_threshold_cents > 0 && baseTotalDebit >= settings.approval_threshold_cents;
  if (requiresApproval) {
    warnings.push({
      code: 'APPROVAL_REQUIRED',
      severity: 'warning',
      message: `Entry value exceeds approval threshold (${(settings.approval_threshold_cents / 100).toFixed(2)} ${settings.functional_currency}). Requires maker-checker approval before posting.`,
    });
  }

  const valid = errors.length === 0;
  return {
    valid,
    can_post_directly: valid && !requiresApproval,
    requires_approval: requiresApproval,
    errors,
    warnings,
    period: period ? { id: period.id, period_code: period.period_code, period_name: period.period_name, status: period.status } : null,
    currency_code: currencyCode,
    base_currency_code: settings.functional_currency,
    exchange_rate: fxRate,
    tx_total_debit_cents: txTotalDebit,
    tx_total_credit_cents: txTotalCredit,
    base_total_debit_cents: baseTotalDebit,
    base_total_credit_cents: baseTotalCredit,
    out_of_balance_tx_cents: outOfBalanceTx,
    out_of_balance_cents: outOfBalanceBase,
    control_account_hits: controlHits,
    control_override_allowed: overrideAllowed,
    control_override_required: controlHits.length > 0 && !opts?.isReversal,
    duplicate_matches: duplicateMatches,
    preview_lines: previewLines,
    account_impacts: Array.from(impactMap.values()).sort((a, b) => a.code.localeCompare(b.code)),
    control_account_impacts: Array.from(impactMap.values()).filter((i) => i.is_control_account),
    tax_summary: Array.from(taxAgg.values()),
    dimension_summary: Array.from(dimAgg.values()),
    transaction_summaries: transactionSummaries,
    approval_threshold_cents: settings.approval_threshold_cents,
  };
}

function hydrateHeader(h: JournalHeader) {
  const userMap = new Map(store.users.map((u) => [u.id, u]));
  const accMap = new Map(store.accounts.map((a) => [a.id, a]));
  const lines = store.gl_journal_lines
    .filter((l) => l.journal_header_id === h.id)
    .sort((a, b) => a.line_no - b.line_no)
    .map((l) => {
      const acc = accMap.get(l.account_id);
      return {
        ...l,
        account_code: acc?.code || '?',
        account_name: acc?.name || 'Unknown',
        account_type: acc?.type || 'Asset',
        is_control_account: acc ? isControlAccount(acc) : false,
      };
    });
  const attachments = store.journal_attachments
    .filter((a) => a.journal_header_id === h.id)
    .map(({ content_base64: _drop, ...meta }) => ({
      ...meta,
      uploaded_by_name: userMap.get(meta.uploaded_by)?.username || 'unknown',
    }));
  const period = h.period_id ? store.accounting_periods.find((p) => p.id === h.period_id) || null : null;
  const revOf = h.reverses_journal_id
    ? store.journal_headers.find((x) => x.id === h.reverses_journal_id)?.journal_no || null
    : null;
  const revBy = h.reversed_by_journal_id
    ? store.journal_headers.find((x) => x.id === h.reversed_by_journal_id)?.journal_no || null
    : null;
  return {
    ...h,
    period_code: period?.period_code || null,
    period_name: period?.period_name || null,
    created_by_name: userMap.get(h.created_by)?.full_name || userMap.get(h.created_by)?.username || 'System',
    submitted_by_name: h.submitted_by ? userMap.get(h.submitted_by)?.username || null : null,
    approved_by_name: h.approved_by ? userMap.get(h.approved_by)?.username || null : null,
    posted_by_name: h.posted_by ? userMap.get(h.posted_by)?.username || null : null,
    rejected_by_name: h.rejected_by ? userMap.get(h.rejected_by)?.username || null : null,
    reverses_journal_no: revOf,
    reversed_by_journal_no: revBy,
    lines,
    attachments,
  };
}

function syncPostedToLegacyLedger(header: JournalHeader, lines: JournalLineExtended[]): number {
  const byTxn = new Map<string, JournalLineExtended[]>();
  for (const l of lines) {
    const d = l.tx_date || header.entry_date;
    const refKey = (l.reference || header.reference || header.journal_no).trim();
    const k = `${refKey}::${d}`;
    const arr = byTxn.get(k) || [];
    arr.push(l);
    byTxn.set(k, arr);
  }
  const allTxnsBalanced =
    byTxn.size > 1 &&
    Array.from(byTxn.values()).every(
      (grp) => grp.reduce((s, x) => s + x.base_debit_cents, 0) === grp.reduce((s, x) => s + x.base_credit_cents, 0)
    );

  let firstEntryId = 0;
  if (allTxnsBalanced) {
    for (const grp of byTxn.values()) {
      const entryId = nextId('journal_entries');
      if (!firstEntryId) firstEntryId = entryId;
      const firstBranch = grp.find((l) => l.dimensions?.branch)?.dimensions?.branch || null;
      const txDate = grp[0]?.tx_date || header.entry_date;
      const txRef = grp[0]?.reference || header.reference || header.journal_no;
      store.journal_entries.push({
        id: entryId,
        entry_date: txDate,
        reference: txRef,
        source_type: header.reverses_journal_id ? 'gl_reversal' : header.source_type || 'gl_journal',
        source_id: header.id,
        description: grp[0]?.description || header.description,
        location: firstBranch,
        created_by: header.posted_by ?? header.created_by,
        created_at: header.posted_at || nowIso(),
      });
      for (const l of grp) {
        store.journal_lines.push({
          id: nextId('journal_lines'),
          journal_entry_id: entryId,
          account_id: l.account_id,
          debit: l.base_debit_cents,
          credit: l.base_credit_cents,
          memo: l.description || l.memo,
        });
      }
    }
    return firstEntryId;
  }

  const entryId = nextId('journal_entries');
  const firstBranch = lines.find((l) => l.dimensions?.branch)?.dimensions?.branch || null;
  store.journal_entries.push({
    id: entryId,
    entry_date: header.entry_date,
    reference: header.reference || header.journal_no,
    source_type: header.reverses_journal_id ? 'gl_reversal' : header.source_type || 'gl_journal',
    source_id: header.id,
    description: header.description,
    location: firstBranch,
    created_by: header.posted_by ?? header.created_by,
    created_at: header.posted_at || nowIso(),
  });
  for (const l of lines) {
    const lineLabel = l.tx_date && l.tx_date !== header.entry_date
      ? `[${l.tx_date}] ${l.description || l.memo || ''}`.trim()
      : l.description || l.memo;
    store.journal_lines.push({
      id: nextId('journal_lines'),
      journal_entry_id: entryId,
      account_id: l.account_id,
      debit: l.base_debit_cents,
      credit: l.base_credit_cents,
      memo: lineLabel || null,
    });
  }
  return entryId;
}

function persistLinesFromValidation(headerId: number, previewLines: ReturnType<typeof validateJournalDraft>['preview_lines']) {
  store.gl_journal_lines = store.gl_journal_lines.filter((l) => l.journal_header_id !== headerId);
  const saved: JournalLineExtended[] = [];
  for (const pl of previewLines) {
    const line: JournalLineExtended = {
      id: nextId('gl_journal_lines'),
      journal_header_id: headerId,
      line_no: pl.line_no,
      tx_date: pl.tx_date,
      reference: pl.reference || null,
      account_id: pl.account_id,
      currency_code: pl.currency_code,
      exchange_rate: pl.exchange_rate,
      tx_debit_cents: pl.tx_debit_cents,
      tx_credit_cents: pl.tx_credit_cents,
      base_debit_cents: pl.base_debit_cents,
      base_credit_cents: pl.base_credit_cents,
      tax_code: pl.tax_code,
      tax_rate_pct: pl.tax_rate_pct,
      tax_amount_cents: pl.tax_amount_cents,
      dimensions: { ...pl.dimensions },
      subledger_type: pl.subledger_type,
      subledger_ref: null,
      description: pl.description,
      memo: pl.memo,
    };
    store.gl_journal_lines.push(line);
    saved.push(line);
  }
  return saved;
}

export function saveJournalDraft(input: JournalDraftInput, user: User) {
  return withTransaction(() => {
    const entryDate = String(input.entry_date || todayIso()).trim();
    const settings = store.gl_settings;
    const currencyCode = String(input.currency_code || settings.functional_currency).trim().toUpperCase();
    const fxRate = currencyCode === settings.functional_currency ? 1 : Number(input.exchange_rate ?? settings.fx_rates[currencyCode] ?? 1);
    const period = findPeriodForDate(entryDate);

    // Allow drafts to save even if currently out of balance or missing minor items, as long as accounts/lines parse
    const val = validateJournalDraft(input, user, { excludeHeaderId: input.id });

    let header: JournalHeader;
    if (input.id) {
      const existing = store.journal_headers.find((h) => h.id === input.id);
      if (!existing) throw new GlValidationError('Journal draft not found.', 404);
      if (existing.status === 'POSTED' || existing.status === 'REVERSED') {
        throw new GlValidationError(
          `Immutable ledger violation: journal ${existing.journal_no} is ${existing.status} and cannot be edited. Use Reverse & Re-post instead.`,
          403,
          'IMMUTABLE_JOURNAL'
        );
      }
      if (existing.status === 'PENDING_APPROVAL') {
        throw new GlValidationError(
          `Journal ${existing.journal_no} is awaiting approval. Reject it back to draft before editing.`,
          409
        );
      }
      existing.entry_date = entryDate;
      existing.period_id = period?.id ?? null;
      existing.reference = input.reference ? String(input.reference).trim() : null;
      existing.description = String(input.description || '').trim() || 'Draft Journal Entry';
      existing.currency_code = currencyCode;
      existing.exchange_rate = fxRate > 0 ? fxRate : 1;
      existing.total_tx_debit_cents = val.tx_total_debit_cents;
      existing.total_tx_credit_cents = val.tx_total_credit_cents;
      existing.total_base_debit_cents = val.base_total_debit_cents;
      existing.total_base_credit_cents = val.base_total_credit_cents;
      existing.auto_reverse_enabled = Boolean(input.auto_reverse_enabled);
      existing.auto_reverse_date = input.auto_reverse_enabled ? input.auto_reverse_date || null : null;
      existing.control_override_used = Boolean(input.control_override_requested && val.control_account_hits.length > 0);
      existing.control_override_reason = input.control_override_reason?.trim() || null;
      existing.duplicate_acknowledged = Boolean(input.duplicate_acknowledged);
      existing.posting_group_id = input.posting_group_id ?? null;
      existing.status = 'DRAFT';
      existing.rejection_reason = null;
      header = existing;
    } else {
      const journalNo = nextSequenceNumber(store.journal_headers, 'journal_no', 'JE', 6);
      header = {
        id: nextId('journal_headers'),
        journal_no: journalNo,
        entry_date: entryDate,
        period_id: period?.id ?? null,
        reference: input.reference ? String(input.reference).trim() : null,
        source_type: input.source_type || 'manual',
        source_id: null,
        posting_group_id: input.posting_group_id ?? null,
        description: String(input.description || '').trim() || 'Draft Journal Entry',
        currency_code: currencyCode,
        exchange_rate: fxRate > 0 ? fxRate : 1,
        base_currency_code: settings.functional_currency,
        total_tx_debit_cents: val.tx_total_debit_cents,
        total_tx_credit_cents: val.tx_total_credit_cents,
        total_base_debit_cents: val.base_total_debit_cents,
        total_base_credit_cents: val.base_total_credit_cents,
        status: 'DRAFT',
        auto_reverse_enabled: Boolean(input.auto_reverse_enabled),
        auto_reverse_date: input.auto_reverse_enabled ? input.auto_reverse_date || null : null,
        auto_generated: false,
        reverses_journal_id: null,
        reversed_by_journal_id: null,
        control_override_used: Boolean(input.control_override_requested && val.control_account_hits.length > 0),
        control_override_reason: input.control_override_reason?.trim() || null,
        duplicate_acknowledged: Boolean(input.duplicate_acknowledged),
        linked_legacy_entry_id: null,
        created_by: user.id,
        created_at: nowIso(),
        submitted_by: null,
        submitted_at: null,
        approved_by: null,
        approved_at: null,
        posted_by: null,
        posted_at: null,
        rejected_by: null,
        rejected_at: null,
        rejection_reason: null,
        reversal_reason: null,
      };
      store.journal_headers.push(header);
    }

    persistLinesFromValidation(header.id, val.preview_lines);
    audit.logAudit({
      user_id: user.id,
      module: 'Accounting',
      action: input.id ? 'UPDATE_JOURNAL_DRAFT' : 'CREATE_JOURNAL_DRAFT',
      entity_ref: header.journal_no,
      summary: `Saved draft ${header.journal_no}: ${header.description} (${(header.total_base_debit_cents / 100).toFixed(2)} ${header.base_currency_code})`,
    });
    return { journal: hydrateHeader(header), validation: val };
  });
}

export function deleteJournalDraft(id: number, user: User) {
  const header = store.journal_headers.find((h) => h.id === id);
  if (!header) throw new GlValidationError('Journal not found.', 404);
  if (header.status === 'POSTED' || header.status === 'REVERSED') {
    throw new GlValidationError(
      `Immutable ledger violation: journal ${header.journal_no} is ${header.status} and cannot be deleted. Use Reverse & Re-post instead.`,
      403,
      'IMMUTABLE_JOURNAL'
    );
  }
  store.gl_journal_lines = store.gl_journal_lines.filter((l) => l.journal_header_id !== id);
  store.journal_attachments = store.journal_attachments.filter((a) => a.journal_header_id !== id);
  store.journal_headers = store.journal_headers.filter((h) => h.id !== id);
  audit.logAudit({
    user_id: user.id,
    module: 'Accounting',
    action: 'DELETE_JOURNAL_DRAFT',
    entity_ref: header.journal_no,
    summary: `Deleted ${header.status.toLowerCase()} journal ${header.journal_no}`,
  });
  return { ok: true, journal_no: header.journal_no };
}

function finalizePostHeader(header: JournalHeader, user: User, approvedBy?: number | null) {
  const lines = store.gl_journal_lines.filter((l) => l.journal_header_id === header.id);
  const totalDr = lines.reduce((s, l) => s + l.base_debit_cents, 0);
  const totalCr = lines.reduce((s, l) => s + l.base_credit_cents, 0);
  if (lines.length < 2 || totalDr !== totalCr || totalDr <= 0) {
    throw new GlValidationError('Atomic double-entry invariant failed before posting.', 400, 'OUT_OF_BALANCE');
  }
  header.status = 'POSTED';
  header.posted_by = user.id;
  header.posted_at = nowIso();
  if (approvedBy) {
    header.approved_by = approvedBy;
    header.approved_at = nowIso();
  }
  header.linked_legacy_entry_id = syncPostedToLegacyLedger(header, lines);

  audit.logAudit({
    user_id: user.id,
    module: 'Accounting',
    action: 'POST_JOURNAL',
    entity_ref: header.journal_no,
    summary: `Posted ${header.journal_no} (${header.currency_code} @ ${header.exchange_rate}, ${(totalDr / 100).toFixed(2)} ${header.base_currency_code})${header.control_override_used ? ` [CTRL OVERRIDE: ${header.control_override_reason}]` : ''}`,
  });

  // Auto-generate linked reversing entry when toggled for accruals/prepayments
  let autoReversalHeader: JournalHeader | null = null;
  if (header.auto_reverse_enabled && header.auto_reverse_date && !header.auto_generated) {
    const revPeriod = findPeriodForDate(header.auto_reverse_date);
    if (revPeriod && revPeriod.status === 'CLOSED') {
      throw new GlValidationError(`Cannot post auto-reversing journal into closed period ${revPeriod.period_name}.`, 400);
    }
    const revNo = nextSequenceNumber(store.journal_headers, 'journal_no', 'JE', 6);
    autoReversalHeader = {
      id: nextId('journal_headers'),
      journal_no: revNo,
      entry_date: header.auto_reverse_date,
      period_id: revPeriod?.id ?? null,
      reference: header.reference ? `${header.reference}-REV` : `${header.journal_no}-REV`,
      source_type: 'auto_reversal',
      source_id: header.id,
      posting_group_id: header.posting_group_id,
      description: `Auto-reversal of ${header.journal_no}: ${header.description}`,
      currency_code: header.currency_code,
      exchange_rate: header.exchange_rate,
      base_currency_code: header.base_currency_code,
      total_tx_debit_cents: header.total_tx_credit_cents,
      total_tx_credit_cents: header.total_tx_debit_cents,
      total_base_debit_cents: header.total_base_credit_cents,
      total_base_credit_cents: header.total_base_debit_cents,
      status: 'POSTED',
      auto_reverse_enabled: false,
      auto_reverse_date: null,
      auto_generated: true,
      reverses_journal_id: header.id,
      reversed_by_journal_id: null,
      control_override_used: header.control_override_used,
      control_override_reason: header.control_override_used ? `Auto-reversal of ${header.journal_no}` : null,
      duplicate_acknowledged: true,
      linked_legacy_entry_id: null,
      created_by: user.id,
      created_at: nowIso(),
      submitted_by: null,
      submitted_at: null,
      approved_by: approvedBy ?? null,
      approved_at: approvedBy ? nowIso() : null,
      posted_by: user.id,
      posted_at: nowIso(),
      rejected_by: null,
      rejected_at: null,
      rejection_reason: null,
      reversal_reason: 'Scheduled accrual/prepayment auto-reversal',
    };
    store.journal_headers.push(autoReversalHeader);
    const revLines: JournalLineExtended[] = lines.map((l) => {
      const rl: JournalLineExtended = {
        id: nextId('gl_journal_lines'),
        journal_header_id: autoReversalHeader!.id,
        line_no: l.line_no,
        tx_date: autoReversalHeader!.entry_date,
        account_id: l.account_id,
        currency_code: l.currency_code,
        exchange_rate: l.exchange_rate,
        tx_debit_cents: l.tx_credit_cents,
        tx_credit_cents: l.tx_debit_cents,
        base_debit_cents: l.base_credit_cents,
        base_credit_cents: l.base_debit_cents,
        tax_code: l.tax_code,
        tax_rate_pct: l.tax_rate_pct,
        tax_amount_cents: l.tax_amount_cents,
        dimensions: { ...l.dimensions },
        subledger_type: l.subledger_type,
        subledger_ref: l.subledger_ref,
        description: l.description ? `[Auto-Rev] ${l.description}` : `[Auto-Rev of ${header.journal_no}]`,
        memo: l.memo ? `[Auto-Rev] ${l.memo}` : `[Auto-Rev of ${header.journal_no}]`,
      };
      store.gl_journal_lines.push(rl);
      return rl;
    });
    autoReversalHeader.linked_legacy_entry_id = syncPostedToLegacyLedger(autoReversalHeader, revLines);
    audit.logAudit({
      user_id: user.id,
      module: 'Accounting',
      action: 'AUTO_REVERSE_SCHEDULED',
      entity_ref: autoReversalHeader.journal_no,
      summary: `Generated auto-reversing journal ${autoReversalHeader.journal_no} for ${header.journal_no} dated ${header.auto_reverse_date}`,
    });
  }

  return { autoReversalHeader };
}

export function postJournalAtomic(input: JournalDraftInput, user: User) {
  return withTransaction(() => {
    const val = validateJournalDraft(input, user, { excludeHeaderId: input.id });
    if (!val.valid) {
      throw new GlValidationError(
        val.errors.map((e) => e.message).join(' '),
        400,
        val.errors[0]?.code || 'GL_VALIDATION_ERROR',
        val
      );
    }

    const saved = saveJournalDraft(input, user);
    const header = store.journal_headers.find((h) => h.id === saved.journal.id)!;

    if (val.requires_approval) {
      header.status = 'PENDING_APPROVAL';
      header.submitted_by = user.id;
      header.submitted_at = nowIso();
      audit.logAudit({
        user_id: user.id,
        module: 'Accounting',
        action: 'SUBMIT_JOURNAL_APPROVAL',
        entity_ref: header.journal_no,
        summary: `Submitted ${header.journal_no} for maker-checker approval (value ${(header.total_base_debit_cents / 100).toFixed(2)} ${header.base_currency_code})`,
      });
      return {
        outcome: 'PENDING_APPROVAL' as const,
        journal: hydrateHeader(header),
        auto_reversal: null,
        validation: val,
      };
    }

    const { autoReversalHeader } = finalizePostHeader(header, user);
    return {
      outcome: 'POSTED' as const,
      journal: hydrateHeader(header),
      auto_reversal: autoReversalHeader ? hydrateHeader(autoReversalHeader) : null,
      validation: val,
    };
  });
}

export function submitJournalForApproval(id: number, user: User) {
  return withTransaction(() => {
    const header = store.journal_headers.find((h) => h.id === id);
    if (!header) throw new GlValidationError('Journal not found.', 404);
    if (header.status !== 'DRAFT' && header.status !== 'REJECTED') {
      throw new GlValidationError(`Only DRAFT or REJECTED journals can be submitted (current: ${header.status}).`, 400);
    }
    const lines = store.gl_journal_lines.filter((l) => l.journal_header_id === id);
    const val = validateJournalDraft(
      {
        id: header.id,
        entry_date: header.entry_date,
        reference: header.reference,
        description: header.description,
        currency_code: header.currency_code,
        exchange_rate: header.exchange_rate,
        auto_reverse_enabled: header.auto_reverse_enabled,
        auto_reverse_date: header.auto_reverse_date,
        control_override_requested: header.control_override_used,
        control_override_reason: header.control_override_reason,
        lines: lines.map((l) => ({
          line_no: l.line_no,
          account_id: l.account_id,
          tx_debit_cents: l.tx_debit_cents,
          tx_credit_cents: l.tx_credit_cents,
          tax_code: l.tax_code,
          dimensions: l.dimensions,
          memo: l.memo,
        })),
      },
      user,
      { excludeHeaderId: id }
    );
    if (!val.valid) {
      throw new GlValidationError(val.errors.map((e) => e.message).join(' '), 400, val.errors[0]?.code, val);
    }
    header.status = 'PENDING_APPROVAL';
    header.submitted_by = user.id;
    header.submitted_at = nowIso();
    audit.logAudit({
      user_id: user.id,
      module: 'Accounting',
      action: 'SUBMIT_JOURNAL_APPROVAL',
      entity_ref: header.journal_no,
      summary: `Submitted ${header.journal_no} for approval`,
    });
    return { journal: hydrateHeader(header), validation: val };
  });
}

export function approveAndPostJournal(id: number, user: User) {
  if (!hasPermission(user, 'Accounting', 'approve')) {
    throw new GlValidationError('Approver permission on Accounting is required to approve and post journals.', 403, 'FORBIDDEN');
  }
  return withTransaction(() => {
    const header = store.journal_headers.find((h) => h.id === id);
    if (!header) throw new GlValidationError('Journal not found.', 404);
    if (header.status !== 'PENDING_APPROVAL') {
      throw new GlValidationError(`Journal ${header.journal_no} is ${header.status}, not PENDING_APPROVAL.`, 400);
    }
    const settings = store.gl_settings;
    if (settings.enforce_segregation_of_duties && header.created_by === user.id) {
      throw new GlValidationError(
        'Segregation of duties: the preparer (maker) cannot approve and post their own journal entry.',
        403,
        'SEGREGATION_OF_DUTIES'
      );
    }
    const lines = store.gl_journal_lines.filter((l) => l.journal_header_id === id);
    const val = validateJournalDraft(
      {
        id: header.id,
        entry_date: header.entry_date,
        reference: header.reference,
        description: header.description,
        currency_code: header.currency_code,
        exchange_rate: header.exchange_rate,
        auto_reverse_enabled: header.auto_reverse_enabled,
        auto_reverse_date: header.auto_reverse_date,
        control_override_requested: header.control_override_used,
        control_override_reason: header.control_override_reason,
        lines: lines.map((l) => ({
          line_no: l.line_no,
          account_id: l.account_id,
          tx_debit_cents: l.tx_debit_cents,
          tx_credit_cents: l.tx_credit_cents,
          tax_code: l.tax_code,
          dimensions: l.dimensions,
          memo: l.memo,
        })),
      },
      user,
      { excludeHeaderId: id }
    );
    if (!val.valid) {
      throw new GlValidationError(val.errors.map((e) => e.message).join(' '), 400, val.errors[0]?.code, val);
    }
    const { autoReversalHeader } = finalizePostHeader(header, user, user.id);
    return {
      journal: hydrateHeader(header),
      auto_reversal: autoReversalHeader ? hydrateHeader(autoReversalHeader) : null,
    };
  });
}

export function rejectJournal(id: number, reason: string, user: User) {
  if (!hasPermission(user, 'Accounting', 'approve')) {
    throw new GlValidationError('Approver permission on Accounting is required to reject journals.', 403, 'FORBIDDEN');
  }
  const header = store.journal_headers.find((h) => h.id === id);
  if (!header) throw new GlValidationError('Journal not found.', 404);
  if (header.status !== 'PENDING_APPROVAL') {
    throw new GlValidationError(`Only PENDING_APPROVAL journals can be rejected.`, 400);
  }
  const cleanReason = String(reason || '').trim();
  if (!cleanReason) throw new GlValidationError('A rejection reason is required.', 400);
  header.status = 'REJECTED';
  header.rejected_by = user.id;
  header.rejected_at = nowIso();
  header.rejection_reason = cleanReason;
  audit.logAudit({
    user_id: user.id,
    module: 'Accounting',
    action: 'REJECT_JOURNAL',
    entity_ref: header.journal_no,
    summary: `Rejected ${header.journal_no}: ${cleanReason}`,
  });
  return hydrateHeader(header);
}

/**
 * Immutable ledger reversal engine.
 * Never edits or deletes the original posted journal — generates a mirrored offsetting journal
 * linked via reverses_journal_id / reversed_by_journal_id, seals the original as REVERSED,
 * and optionally clones a fresh DRAFT for "Reverse & Re-post".
 */
export function reverseJournal(
  journalId: number,
  opts: { reversal_date?: string; reason: string; repost_draft?: boolean },
  user: User
) {
  return withTransaction(() => {
    const original = store.journal_headers.find((h) => h.id === journalId);
    if (!original) throw new GlValidationError('Journal not found.', 404);
    if (original.status === 'REVERSED') {
      throw new GlValidationError(`Journal ${original.journal_no} has already been reversed.`, 409, 'ALREADY_REVERSED');
    }
    if (original.status !== 'POSTED') {
      throw new GlValidationError(`Only POSTED journals can be reversed (current: ${original.status}).`, 400);
    }
    const reason = String(opts.reason || '').trim();
    if (reason.length < 3) {
      throw new GlValidationError('Please enter a reason for reversing this journal.', 400);
    }
    const revDate = String(opts.reversal_date || todayIso()).trim();
    const revPeriod = findPeriodForDate(revDate);
    if (revPeriod && revPeriod.status === 'CLOSED') {
      throw new GlValidationError(
        `Reversal date ${revDate} falls inside CLOSED period ${revPeriod.period_name}. Choose an open period date.`,
        400,
        'PERIOD_CLOSED'
      );
    }

    const origLines = store.gl_journal_lines
      .filter((l) => l.journal_header_id === original.id)
      .sort((a, b) => a.line_no - b.line_no);

    const revNo = nextSequenceNumber(store.journal_headers, 'journal_no', 'JE', 6);
    const reversalHeader: JournalHeader = {
      id: nextId('journal_headers'),
      journal_no: revNo,
      entry_date: revDate,
      period_id: revPeriod?.id ?? null,
      reference: original.reference ? `${original.reference}-REV` : `${original.journal_no}-REV`,
      source_type: 'gl_reversal',
      source_id: original.id,
      posting_group_id: original.posting_group_id,
      description: `Reversal of ${original.journal_no}: ${reason}`,
      currency_code: original.currency_code,
      exchange_rate: original.exchange_rate,
      base_currency_code: original.base_currency_code,
      total_tx_debit_cents: original.total_tx_credit_cents,
      total_tx_credit_cents: original.total_tx_debit_cents,
      total_base_debit_cents: original.total_base_credit_cents,
      total_base_credit_cents: original.total_base_debit_cents,
      status: 'POSTED',
      auto_reverse_enabled: false,
      auto_reverse_date: null,
      auto_generated: false,
      reverses_journal_id: original.id,
      reversed_by_journal_id: null,
      control_override_used: original.control_override_used,
      control_override_reason: original.control_override_used ? `Reversal of ${original.journal_no}` : null,
      duplicate_acknowledged: true,
      linked_legacy_entry_id: null,
      created_by: user.id,
      created_at: nowIso(),
      submitted_by: null,
      submitted_at: null,
      approved_by: null,
      approved_at: null,
      posted_by: user.id,
      posted_at: nowIso(),
      rejected_by: null,
      rejected_at: null,
      rejection_reason: null,
      reversal_reason: reason,
    };
    store.journal_headers.push(reversalHeader);

    const revLines: JournalLineExtended[] = origLines.map((l) => {
      const rl: JournalLineExtended = {
        id: nextId('gl_journal_lines'),
        journal_header_id: reversalHeader.id,
        line_no: l.line_no,
        tx_date: revDate,
        account_id: l.account_id,
        currency_code: l.currency_code,
        exchange_rate: l.exchange_rate,
        tx_debit_cents: l.tx_credit_cents,
        tx_credit_cents: l.tx_debit_cents,
        base_debit_cents: l.base_credit_cents,
        base_credit_cents: l.base_debit_cents,
        tax_code: l.tax_code,
        tax_rate_pct: l.tax_rate_pct,
        tax_amount_cents: l.tax_amount_cents,
        dimensions: { ...l.dimensions },
        subledger_type: l.subledger_type,
        subledger_ref: l.subledger_ref,
        description: l.description ? `[Reversal] ${l.description}` : `[Reversal of ${original.journal_no}]`,
        memo: l.memo ? `[Reversal] ${l.memo}` : `[Reversal of ${original.journal_no}]`,
      };
      store.gl_journal_lines.push(rl);
      return rl;
    });

    reversalHeader.linked_legacy_entry_id = syncPostedToLegacyLedger(reversalHeader, revLines);

    // Seal original journal as REVERSED
    original.status = 'REVERSED';
    original.reversed_by_journal_id = reversalHeader.id;
    original.reversal_reason = reason;

    audit.logAudit({
      user_id: user.id,
      module: 'Accounting',
      action: 'REVERSE_JOURNAL',
      entity_ref: original.journal_no,
      summary: `Reversed ${original.journal_no} via ${reversalHeader.journal_no} dated ${revDate}. Reason: ${reason}`,
    });

    let repostDraft: ReturnType<typeof hydrateHeader> | null = null;
    if (opts.repost_draft) {
      const draftRes = saveJournalDraft(
        {
          entry_date: revDate,
          reference: original.reference ? `${original.reference}-REPOST` : `${original.journal_no}-R`,
          description: `[Re-post of ${original.journal_no}] ${original.description}`,
          currency_code: original.currency_code,
          exchange_rate: original.exchange_rate,
          posting_group_id: original.posting_group_id,
          control_override_requested: original.control_override_used,
          control_override_reason: original.control_override_reason,
          lines: origLines.map((l) => ({
            line_no: l.line_no,
            account_id: l.account_id,
            tx_debit_cents: l.tx_debit_cents,
            tx_credit_cents: l.tx_credit_cents,
            tax_code: l.tax_code,
            dimensions: { ...l.dimensions },
            memo: l.memo,
          })),
        },
        user
      );
      repostDraft = draftRes.journal;
    }

    return {
      original: hydrateHeader(original),
      reversal: hydrateHeader(reversalHeader),
      repost_draft: repostDraft,
    };
  });
}

export function listJournals(filters?: { status?: string; search?: string; branch?: string; cost_center?: string }) {
  const s = (filters?.search || '').trim().toLowerCase();
  return store.journal_headers
    .filter((h) => {
      if (filters?.status && filters.status !== 'ALL' && h.status !== filters.status) return false;
      if (s) {
        const hay = `${h.journal_no} ${h.reference || ''} ${h.description} ${h.currency_code}`.toLowerCase();
        if (!hay.includes(s)) return false;
      }
      if (filters?.branch || filters?.cost_center) {
        const lines = store.gl_journal_lines.filter((l) => l.journal_header_id === h.id);
        const matchBranch = !filters.branch || lines.some((l) => l.dimensions?.branch === filters.branch);
        const matchCc = !filters.cost_center || lines.some((l) => l.dimensions?.cost_center === filters.cost_center);
        if (!matchBranch || !matchCc) return false;
      }
      return true;
    })
    .sort((a, b) => b.id - a.id)
    .map(hydrateHeader);
}

export function getJournal(id: number) {
  const h = store.journal_headers.find((x) => x.id === id);
  if (!h) throw new GlValidationError('Journal not found.', 404);
  return hydrateHeader(h);
}

function sanitizeFilename(name: string): string {
  const base = String(name || 'attachment').split(/[/\\]/).pop() || 'attachment';
  const cleaned = base.replace(/[\x00-\x1f\x7f<>:"|?*]/g, '_').trim();
  return cleaned.slice(0, 120) || 'attachment';
}

export function addAttachment(
  journalId: number,
  input: { filename: string; mime_type: string; content_base64: string; line_no?: number | null },
  user: User
) {
  const header = store.journal_headers.find((h) => h.id === journalId);
  if (!header) throw new GlValidationError('Journal not found.', 404);
  const existingCount = store.journal_attachments.filter((a) => a.journal_header_id === journalId).length;
  if (existingCount >= MAX_ATTACHMENTS_PER_JOURNAL) {
    throw new GlValidationError(`Maximum of ${MAX_ATTACHMENTS_PER_JOURNAL} attachments allowed per journal.`, 400);
  }
  const mime = String(input.mime_type || '').toLowerCase().trim();
  if (!ALLOWED_ATTACHMENT_MIMES.has(mime)) {
    throw new GlValidationError(
      'Unsupported file type. Allowed: PDF, PNG, JPG, WEBP, CSV, TXT, XLS, XLSX.',
      400,
      'UNSUPPORTED_MIME'
    );
  }
  const rawB64 = String(input.content_base64 || '').replace(/^data:[^;]+;base64,/, '');
  const buf = Buffer.from(rawB64, 'base64');
  if (buf.length === 0) throw new GlValidationError('Attachment file is empty.', 400);
  if (buf.length > MAX_ATTACHMENT_BYTES) {
    throw new GlValidationError('Attachment exceeds the 5 MB size limit.', 413, 'FILE_TOO_LARGE');
  }
  const safeName = sanitizeFilename(input.filename);
  const checksum = crypto.createHash('sha256').update(buf).digest('hex');
  const att: JournalAttachment = {
    id: nextId('journal_attachments'),
    journal_header_id: journalId,
    line_no: input.line_no ?? null,
    original_filename: safeName,
    mime_type: mime,
    size_bytes: buf.length,
    sha256_checksum: checksum,
    content_base64: buf.toString('base64'),
    uploaded_by: user.id,
    uploaded_at: nowIso(),
  };
  store.journal_attachments.push(att);
  audit.logAudit({
    user_id: user.id,
    module: 'Accounting',
    action: 'UPLOAD_ATTACHMENT',
    entity_ref: header.journal_no,
    summary: `Attached evidence "${safeName}" (${(buf.length / 1024).toFixed(1)} KB) to ${header.journal_no}`,
  });
  const { content_base64: _drop, ...meta } = att;
  return meta;
}

export function getAttachmentBinary(attachmentId: number) {
  const att = store.journal_attachments.find((a) => a.id === attachmentId);
  if (!att) throw new GlValidationError('Attachment not found.', 404);
  return {
    filename: att.original_filename,
    mime_type: att.mime_type,
    buffer: Buffer.from(att.content_base64, 'base64'),
  };
}

export function deleteAttachment(attachmentId: number, user: User) {
  const att = store.journal_attachments.find((a) => a.id === attachmentId);
  if (!att) throw new GlValidationError('Attachment not found.', 404);
  const header = store.journal_headers.find((h) => h.id === att.journal_header_id);
  if (header && (header.status === 'POSTED' || header.status === 'REVERSED')) {
    throw new GlValidationError('Cannot remove supporting evidence from a posted or reversed journal.', 403);
  }
  store.journal_attachments = store.journal_attachments.filter((a) => a.id !== attachmentId);
  audit.logAudit({
    user_id: user.id,
    module: 'Accounting',
    action: 'DELETE_ATTACHMENT',
    entity_ref: header?.journal_no || String(att.journal_header_id),
    summary: `Removed draft attachment "${att.original_filename}"`,
  });
  return { ok: true };
}

export function dimensionalSummary(filters: {
  dimension_key?: string;
  dimension_value?: string;
  branch?: string;
  cost_center?: string;
  department?: string;
  project?: string;
  product?: string;
  from_date?: string;
  to_date?: string;
}) {
  const postedHeaderMap = new Map(
    store.journal_headers
      .filter((h) => h.status === 'POSTED' || h.status === 'REVERSED')
      .map((h) => [h.id, h])
  );
  const accMap = new Map(store.accounts.map((a) => [a.id, a]));
  const rows = new Map<
    string,
    { account_id: number; code: string; name: string; type: Account['type']; debit_cents: number; credit_cents: number; net_cents: number }
  >();
  const byDim = new Map<string, { dimension_value: string; debit_cents: number; credit_cents: number; line_count: number }>();
  const groupKey = filters.dimension_key || 'branch';

  for (const l of store.gl_journal_lines) {
    const h = postedHeaderMap.get(l.journal_header_id);
    if (!h) continue;
    if (filters.from_date && h.entry_date < filters.from_date) continue;
    if (filters.to_date && h.entry_date > filters.to_date) continue;
    if (filters.branch && l.dimensions?.branch !== filters.branch) continue;
    if (filters.cost_center && l.dimensions?.cost_center !== filters.cost_center) continue;
    if (filters.department && l.dimensions?.department !== filters.department) continue;
    if (filters.project && l.dimensions?.project !== filters.project) continue;
    if (filters.product && l.dimensions?.product !== filters.product) continue;
    if (filters.dimension_key && filters.dimension_value && l.dimensions?.[filters.dimension_key] !== filters.dimension_value) {
      continue;
    }

    const acc = accMap.get(l.account_id);
    if (!acc) continue;
    let r = rows.get(acc.code);
    if (!r) {
      r = { account_id: acc.id, code: acc.code, name: acc.name, type: acc.type, debit_cents: 0, credit_cents: 0, net_cents: 0 };
      rows.set(acc.code, r);
    }
    r.debit_cents += l.base_debit_cents;
    r.credit_cents += l.base_credit_cents;
    r.net_cents = acc.type === 'Asset' || acc.type === 'Expense' ? r.debit_cents - r.credit_cents : r.credit_cents - r.debit_cents;

    const dv = l.dimensions?.[groupKey] || 'UNASSIGNED';
    const dEntry = byDim.get(dv) || { dimension_value: dv, debit_cents: 0, credit_cents: 0, line_count: 0 };
    dEntry.debit_cents += l.base_debit_cents;
    dEntry.credit_cents += l.base_credit_cents;
    dEntry.line_count += 1;
    byDim.set(dv, dEntry);
  }

  return {
    group_by: groupKey,
    accounts: Array.from(rows.values()).sort((a, b) => a.code.localeCompare(b.code)),
    by_dimension: Array.from(byDim.values()).sort((a, b) => a.dimension_value.localeCompare(b.dimension_value)),
  };
}

// ==================== Month-End Foreign Currency Translation Reserve (FCTR / IAS 21) ====================

export interface FctrPositionLine {
  account_id: number;
  account_code: string;
  account_name: string;
  account_type: Account['type'];
  currency_code: string;
  tx_net_cents: number;
  carrying_base_cents: number;
  closing_rate: number;
  revalued_base_cents: number;
  translation_delta_cents: number;
}

export function listFctrRuns() {
  return [...store.fctr_runs].sort((a, b) => b.id - a.id);
}

/**
 * Simulates month-end IAS 21 revaluation of foreign-currency monetary Asset & Liability balances
 * against closing FX rates (e.g. from the RBZ portal).
 */
export function previewFctrClose(
  asOfDate: string,
  closingRatesInput?: Record<string, number>,
  targetMode: 'OCI_FCTR' | 'PNL_FX' = 'OCI_FCTR'
) {
  const dateStr = /^\d{4}-\d{2}-\d{2}$/.test(String(asOfDate || '').trim())
    ? String(asOfDate).trim()
    : todayIso();
  const baseCur = store.gl_settings.functional_currency;
  const effectiveRates: Record<string, number> = { ...store.gl_settings.fx_rates };
  if (closingRatesInput && typeof closingRatesInput === 'object') {
    for (const [k, v] of Object.entries(closingRatesInput)) {
      const code = k.toUpperCase() === 'ZWG' || k.toUpperCase() === 'ZIG' ? 'ZiG' : k.toUpperCase();
      const num = Number(v);
      if (code && code !== baseCur && Number.isFinite(num) && num > 0) {
        effectiveRates[code] = num;
      }
    }
  }
  effectiveRates[baseCur] = 1;

  const activeHeaders = new Map(
    store.journal_headers
      .filter((h) => h.status === 'POSTED' || h.status === 'REVERSED')
      .map((h) => [h.id, h])
  );
  const accMap = new Map(store.accounts.map((a) => [a.id, a]));
  const bucketMap = new Map<string, { acc: Account; cur: string; txNet: number; baseNet: number }>();

  for (const l of store.gl_journal_lines) {
    const h = activeHeaders.get(l.journal_header_id);
    if (!h) continue;
    const txDate = l.tx_date || h.entry_date;
    if (txDate > dateStr) continue;
    if (l.currency_code === baseCur) continue;
    const acc = accMap.get(l.account_id);
    if (!acc) continue;
    // IAS 21: Monetary assets & liabilities revalue at closing rate
    if (acc.type !== 'Asset' && acc.type !== 'Liability') continue;

    const key = `${acc.id}::${l.currency_code}`;
    const cur = bucketMap.get(key) || { acc, cur: l.currency_code, txNet: 0, baseNet: 0 };
    cur.txNet += l.tx_debit_cents - l.tx_credit_cents;
    cur.baseNet += l.base_debit_cents - l.base_credit_cents;
    bucketMap.set(key, cur);
  }

  const positions: FctrPositionLine[] = [];
  let netDeltaCents = 0;
  for (const item of bucketMap.values()) {
    if (item.txNet === 0 && item.baseNet === 0) continue;
    const rate = effectiveRates[item.cur] || 1;
    const revalued = roundCents(item.txNet * rate);
    const delta = revalued - item.baseNet;
    positions.push({
      account_id: item.acc.id,
      account_code: item.acc.code,
      account_name: item.acc.name,
      account_type: item.acc.type,
      currency_code: item.cur,
      tx_net_cents: item.txNet,
      carrying_base_cents: item.baseNet,
      closing_rate: rate,
      revalued_base_cents: revalued,
      translation_delta_cents: delta,
    });
    netDeltaCents += delta;
  }

  const period = findPeriodForDate(dateStr);
  const reserveAcc = store.accounts.find((a) => a.code === '3300');
  const gainAcc = store.accounts.find((a) => a.code === '4700');
  const lossAcc = store.accounts.find((a) => a.code === '5800');

  return {
    as_of_date: dateStr,
    period: period ? { code: period.period_code, name: period.period_name, status: period.status } : null,
    functional_currency: baseCur,
    target_mode: targetMode,
    target_account:
      targetMode === 'OCI_FCTR'
        ? reserveAcc ? `${reserveAcc.code} ${reserveAcc.name}` : '3300 FCTR'
        : netDeltaCents >= 0
          ? gainAcc ? `${gainAcc.code} ${gainAcc.name}` : '4700 FX Gain'
          : lossAcc ? `${lossAcc.code} ${lossAcc.name}` : '5800 FX Loss',
    closing_rates: effectiveRates,
    positions: positions.sort((a, b) => a.account_code.localeCompare(b.account_code) || a.currency_code.localeCompare(b.currency_code)),
    net_delta_cents: netDeltaCents,
    has_material_delta: positions.some((p) => p.translation_delta_cents !== 0),
    period_locked: period?.status === 'CLOSED',
  };
}

export function postFctrCloseJournal(
  opts: {
    as_of_date: string;
    closing_rates?: Record<string, number>;
    target_mode?: 'OCI_FCTR' | 'PNL_FX';
    rate_source?: string;
    auto_reverse_date?: string | null;
  },
  user: User
) {
  const targetMode: 'OCI_FCTR' | 'PNL_FX' = opts.target_mode === 'PNL_FX' ? 'PNL_FX' : 'OCI_FCTR';
  const sim = previewFctrClose(opts.as_of_date, opts.closing_rates, targetMode);
  if (sim.period_locked) {
    throw new GlValidationError(`Accounting period ${sim.period?.name} is CLOSED. Cannot post month-end FCTR close.`, 400, 'PERIOD_CLOSED');
  }
  const nonZero = sim.positions.filter((p) => p.translation_delta_cents !== 0);
  if (nonZero.length === 0) {
    throw new GlValidationError('No unrealized foreign currency translation difference to post for the selected date and rates.', 400);
  }

  return withTransaction(() => {
    const reserveAcc = store.accounts.find((a) => a.code === '3300');
    const gainAcc = store.accounts.find((a) => a.code === '4700');
    const lossAcc = store.accounts.find((a) => a.code === '5800');
    if (!reserveAcc || !gainAcc || !lossAcc) {
      throw new GlValidationError('FCTR / FX accounts (3300, 4700, 5800) are missing from the Chart of Accounts.', 500);
    }

    const baseCur = store.gl_settings.functional_currency;
    const journalLines: JournalLineExtended[] = [];
    const journalNo = nextSequenceNumber(store.journal_headers, 'journal_no', 'JE', 6);
    const period = findPeriodForDate(sim.as_of_date);
    const totalDr = nonZero.reduce((s, p) => s + (p.translation_delta_cents > 0 ? p.translation_delta_cents : 0), 0)
      + (sim.net_delta_cents < 0 ? Math.abs(sim.net_delta_cents) : 0);
    const totalCr = nonZero.reduce((s, p) => s + (p.translation_delta_cents < 0 ? Math.abs(p.translation_delta_cents) : 0), 0)
      + (sim.net_delta_cents > 0 ? sim.net_delta_cents : 0);

    const header: JournalHeader = {
      id: nextId('journal_headers'),
      journal_no: journalNo,
      entry_date: sim.as_of_date,
      period_id: period?.id ?? null,
      reference: `FCTR-${period?.period_code || sim.as_of_date}`,
      source_type: 'fctr_close',
      source_id: null,
      posting_group_id: null,
      description: `Month-end ${targetMode === 'OCI_FCTR' ? 'FCTR (OCI Reserve)' : 'IAS 21 FX Revaluation'} as of ${sim.as_of_date} (${opts.rate_source || 'MANUAL'})`,
      currency_code: baseCur,
      exchange_rate: 1,
      base_currency_code: baseCur,
      total_tx_debit_cents: totalDr,
      total_tx_credit_cents: totalCr,
      total_base_debit_cents: totalDr,
      total_base_credit_cents: totalCr,
      status: 'POSTED',
      auto_reverse_enabled: Boolean(opts.auto_reverse_date),
      auto_reverse_date: opts.auto_reverse_date || null,
      auto_generated: false,
      reverses_journal_id: null,
      reversed_by_journal_id: null,
      control_override_used: true,
      control_override_reason: 'Automated month-end FCTR revaluation close (IAS 21)',
      duplicate_acknowledged: true,
      linked_legacy_entry_id: null,
      created_by: user.id,
      created_at: nowIso(),
      submitted_by: null,
      submitted_at: null,
      approved_by: user.id,
      approved_at: nowIso(),
      posted_by: user.id,
      posted_at: nowIso(),
      rejected_by: null,
      rejected_at: null,
      rejection_reason: null,
      reversal_reason: null,
    };
    store.journal_headers.push(header);

    let lineNo = 1;
    for (const p of nonZero) {
      const dr = p.translation_delta_cents > 0 ? p.translation_delta_cents : 0;
      const cr = p.translation_delta_cents < 0 ? Math.abs(p.translation_delta_cents) : 0;
      const desc = `Revalue ${p.currency_code} balance @ ${p.closing_rate} (${baseCur})`;
      const jl: JournalLineExtended = {
        id: nextId('gl_journal_lines'),
        journal_header_id: header.id,
        line_no: lineNo++,
        tx_date: sim.as_of_date,
        account_id: p.account_id,
        currency_code: baseCur,
        exchange_rate: 1,
        tx_debit_cents: dr,
        tx_credit_cents: cr,
        base_debit_cents: dr,
        base_credit_cents: cr,
        tax_code: 'NONE',
        tax_rate_pct: 0,
        tax_amount_cents: 0,
        dimensions: {},
        subledger_type: 'FCTR',
        subledger_ref: period?.period_code || sim.as_of_date,
        description: desc,
        memo: desc,
      };
      store.gl_journal_lines.push(jl);
      journalLines.push(jl);
    }

    if (sim.net_delta_cents !== 0) {
      const offsetAcc =
        targetMode === 'OCI_FCTR'
          ? reserveAcc
          : sim.net_delta_cents > 0
            ? gainAcc
            : lossAcc;
      const dr = sim.net_delta_cents < 0 ? Math.abs(sim.net_delta_cents) : 0;
      const cr = sim.net_delta_cents > 0 ? sim.net_delta_cents : 0;
      const desc =
        targetMode === 'OCI_FCTR'
          ? `Net FCTR equity reserve translation (${period?.period_code || sim.as_of_date})`
          : `Net unrealized FX ${cr > 0 ? 'gain' : 'loss'} (${period?.period_code || sim.as_of_date})`;
      const offsetLine: JournalLineExtended = {
        id: nextId('gl_journal_lines'),
        journal_header_id: header.id,
        line_no: lineNo++,
        tx_date: sim.as_of_date,
        account_id: offsetAcc.id,
        currency_code: baseCur,
        exchange_rate: 1,
        tx_debit_cents: dr,
        tx_credit_cents: cr,
        base_debit_cents: dr,
        base_credit_cents: cr,
        tax_code: 'NONE',
        tax_rate_pct: 0,
        tax_amount_cents: 0,
        dimensions: {},
        subledger_type: 'FCTR',
        subledger_ref: period?.period_code || sim.as_of_date,
        description: desc,
        memo: desc,
      };
      store.gl_journal_lines.push(offsetLine);
      journalLines.push(offsetLine);
    }

    header.linked_legacy_entry_id = syncPostedToLegacyLedger(header, journalLines);
    const run = {
      id: nextId('fctr_runs'),
      period_code: period?.period_code || sim.as_of_date.slice(0, 7),
      as_of_date: sim.as_of_date,
      target_mode: targetMode,
      closing_rates: sim.closing_rates,
      net_reserve_delta_cents: sim.net_delta_cents,
      journal_header_id: header.id,
      journal_no: header.journal_no,
      rate_source: opts.rate_source || 'MANUAL',
      created_by: user.id,
      created_at: nowIso(),
    };
    store.fctr_runs.push(run);

    audit.logAudit({
      user_id: user.id,
      module: 'Accounting',
      action: 'POST_FCTR_CLOSE',
      entity_ref: header.journal_no,
      summary: `Posted month-end FCTR close (${targetMode}) as of ${sim.as_of_date}. Net reserve movement: ${(sim.net_delta_cents / 100).toFixed(2)} ${baseCur}`,
    });

    return {
      run,
      journal: hydrateHeader(header),
      simulation: sim,
    };
  });
}
