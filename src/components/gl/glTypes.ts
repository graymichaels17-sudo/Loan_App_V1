export interface GlAccount {
  id: number;
  code: string;
  name: string;
  type: 'Asset' | 'Liability' | 'Equity' | 'Income' | 'Expense';
  parent_id: number | null;
  is_control: number;
  is_control_account?: boolean;
  allow_manual_posting?: boolean;
  subledger_type?: string | null;
  normal_balance?: 'DEBIT' | 'CREDIT';
}

export interface GlDimensionValue {
  id: number;
  dimension_id: number;
  code: string;
  name: string;
  active: boolean;
}

export interface GlDimension {
  id: number;
  key: string;
  label: string;
  is_required: boolean;
  sort_order: number;
  active: boolean;
  values: GlDimensionValue[];
}

export type PeriodStatus = 'OPEN' | 'SOFT_CLOSED' | 'CLOSED';

export interface GlPeriod {
  id: number;
  period_code: string;
  period_name: string;
  fiscal_year: number;
  period_number: number;
  start_date: string;
  end_date: string;
  status: PeriodStatus;
  closed_by: number | null;
  closed_at: string | null;
  notes: string | null;
}

export interface GlTaxCode {
  code: string;
  label: string;
  rate_pct: number;
  tax_account_code: string | null;
}

export interface GlSettings {
  functional_currency: string;
  approval_threshold_cents: number;
  enforce_segregation_of_duties: boolean;
  require_control_override_reason: boolean;
  allow_soft_close_admin_post: boolean;
  fx_rates: Record<string, number>;
  tax_codes: GlTaxCode[];
  can_override_control_account?: boolean;
  can_approve_journals?: boolean;
}

export interface GlPostingGroupMapping {
  role_key: string;
  account_id: number;
  account_code: string;
  default_side: 'DEBIT' | 'CREDIT';
  description: string;
}

export interface GlPostingGroup {
  id: number;
  code: string;
  name: string;
  module: string;
  description: string | null;
  active: boolean;
  mappings: GlPostingGroupMapping[];
}

export type JournalStatus = 'DRAFT' | 'PENDING_APPROVAL' | 'POSTED' | 'REVERSED' | 'REJECTED';

export interface GlJournalLineView {
  id?: number;
  line_no: number;
  tx_date?: string;
  reference?: string | null;
  account_id: number;
  account_code: string;
  account_name: string;
  account_type: string;
  is_control_account: boolean;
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
  description?: string | null;
  memo: string | null;
}

export interface GlAttachmentMeta {
  id: number;
  journal_header_id: number;
  line_no: number | null;
  original_filename: string;
  mime_type: string;
  size_bytes: number;
  sha256_checksum: string;
  uploaded_by_name?: string;
  uploaded_at: string;
}

export interface GlJournalHeader {
  id: number;
  journal_no: string;
  entry_date: string;
  period_code: string | null;
  period_name: string | null;
  reference: string | null;
  source_type: string;
  description: string;
  currency_code: string;
  exchange_rate: number;
  base_currency_code: string;
  total_tx_debit_cents: number;
  total_tx_credit_cents: number;
  total_base_debit_cents: number;
  total_base_credit_cents: number;
  status: JournalStatus;
  auto_reverse_enabled: boolean;
  auto_reverse_date: string | null;
  auto_generated: boolean;
  reverses_journal_id: number | null;
  reversed_by_journal_id: number | null;
  reverses_journal_no: string | null;
  reversed_by_journal_no: string | null;
  control_override_used: boolean;
  control_override_reason: string | null;
  created_by: number;
  created_by_name: string;
  created_at: string;
  submitted_by_name: string | null;
  approved_by_name: string | null;
  posted_by_name: string | null;
  posted_at: string | null;
  rejected_by_name: string | null;
  rejection_reason: string | null;
  reversal_reason: string | null;
  lines: GlJournalLineView[];
  attachments: GlAttachmentMeta[];
}

export interface GlValidationIssue {
  code: string;
  severity: 'error' | 'warning';
  field?: string;
  line_no?: number;
  message: string;
}

export interface GlAccountImpact {
  account_id: number;
  code: string;
  name: string;
  type: string;
  is_control_account: boolean;
  subledger_type: string | null;
  normal_balance: 'DEBIT' | 'CREDIT';
  before_balance_cents: number;
  debit_delta_cents: number;
  credit_delta_cents: number;
  after_balance_cents: number;
}

export interface GlTaxImpact {
  tax_code: string;
  label: string;
  rate_pct: number;
  tax_account_code: string | null;
  base_amount_cents: number;
  tax_amount_cents: number;
}

export interface GlPreviewResponse {
  valid: boolean;
  can_post_directly: boolean;
  requires_approval: boolean;
  errors: GlValidationIssue[];
  warnings: GlValidationIssue[];
  period: { id: number; period_code: string; period_name: string; status: PeriodStatus } | null;
  currency_code: string;
  base_currency_code: string;
  exchange_rate: number;
  tx_total_debit_cents: number;
  tx_total_credit_cents: number;
  base_total_debit_cents: number;
  base_total_credit_cents: number;
  out_of_balance_tx_cents: number;
  out_of_balance_cents: number;
  control_account_hits: Array<{ line_no: number; account_code: string; account_name: string; subledger_type: string | null }>;
  control_override_allowed: boolean;
  control_override_required: boolean;
  duplicate_matches: Array<{ id: number; journal_no: string; entry_date: string; reference: string | null; total_base_debit_cents: number; status: JournalStatus; description: string }>;
  preview_lines: GlJournalLineView[];
  account_impacts: GlAccountImpact[];
  control_account_impacts: GlAccountImpact[];
  tax_summary: GlTaxImpact[];
  dimension_summary: Array<{ dimension: string; value: string; debit_cents: number; credit_cents: number }>;
  transaction_summaries?: GlTransactionSummary[];
  approval_threshold_cents: number;
}

export interface GlTransactionSummary {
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
}

export interface GridLineDraft {
  key: string;
  tx_date: string;
  reference: string;
  account_code: string;
  description: string;
  debit: string;
  credit: string;
  currency_code?: string;
  exchange_rate?: string;
  tax_code: string;
  dimensions: Record<string, string>;
  memo: string;
}

export const JOURNAL_IMPORT_HEADERS = [
  'posting_date',
  'reference',
  'account_code',
  'description',
  'debit',
  'credit',
  'currency',
  'exchange_rate',
  'tax_code',
  'branch',
  'cost_center',
  'department',
];

export function buildJournalTemplateRows(todayIsoDate: string): Array<Array<string | number>> {
  const d = new Date(`${todayIsoDate}T00:00:00Z`);
  d.setUTCDate(Math.max(1, d.getUTCDate() - 1));
  const prevDay = d.toISOString().slice(0, 10);
  return [
    [prevDay, 'TXN-1001', '5400', 'Harare CBD office rent expense', '1200.00', '0.00', 'USD', '1', 'VAT15', 'HRE', 'CC-300', 'OPS'],
    [prevDay, 'TXN-1001', '2010', 'Harare CBD office rent expense', '0.00', '1200.00', 'USD', '1', 'NONE', 'HRE', 'CC-300', 'OPS'],
    [todayIsoDate, 'TXN-1002', '5500', 'Bulawayo fiber & connectivity bill', '2633.81', '0.00', 'ZiG', '0.037968', 'NONE', 'BYO', 'CC-400', 'OPS'],
    [todayIsoDate, 'TXN-1002', '2010', 'Bulawayo fiber & connectivity bill', '0.00', '2633.81', 'ZiG', '0.037968', 'NONE', 'BYO', 'CC-400', 'OPS'],
  ];
}

export function fmtCur(cents: number, code = 'USD'): string {
  const val = Number(cents || 0) / 100;
  const formatted = Math.abs(val).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const prefix = code === 'USD' ? '$' : `${code} `;
  return val < 0 ? `-${prefix}${formatted}` : `${prefix}${formatted}`;
}

export function parsePasteRows(text: string, fallbackDate = new Date().toISOString().slice(0, 10)): GridLineDraft[] {
  const rawLines = text
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0);
  if (rawLines.length === 0) return [];

  const splitRow = (line: string): string[] => {
    if (line.includes('\t')) return line.split('\t').map((c) => c.trim());
    const out: string[] = [];
    let cur = '';
    let inQ = false;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (inQ) {
        if (ch === '"' && line[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else if (ch === '"') {
          inQ = false;
        } else {
          cur += ch;
        }
      } else if (ch === '"') {
        inQ = true;
      } else if (ch === ',') {
        out.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    out.push(cur.trim());
    return out;
  };

  const firstCols = splitRow(rawLines[0]).map((c) => c.toLowerCase());
  const looksLikeHeader = firstCols.some(
    (c) =>
      c.includes('account') ||
      c.includes('debit') ||
      c.includes('credit') ||
      c.includes('date') ||
      c === 'dr' ||
      c === 'cr'
  );

  let startIdx = 0;
  let colMap = {
    date: -1,
    reference: -1,
    account: 0,
    description: -1,
    debit: 1,
    credit: 2,
    currency: -1,
    fx: -1,
    tax: 3,
    branch: 4,
    cost_center: 5,
    department: 6,
    memo: -1,
  };

  if (looksLikeHeader) {
    startIdx = 1;
    const find = (terms: string[]) => firstCols.findIndex((h) => terms.some((t) => h.includes(t)));
    colMap = {
      date: find(['posting_date', 'posting', 'tx_date', 'date']),
      reference: find(['reference', 'ref', 'txn', 'voucher']),
      account: Math.max(0, find(['account', 'acct', 'code'])),
      description: find(['description', 'narration', 'desc']),
      debit: find(['debit', 'dr']),
      credit: find(['credit', 'cr']),
      currency: find(['currency', 'cur', 'ccy']),
      fx: find(['exchange', 'fx', 'rate']),
      tax: find(['tax', 'vat']),
      branch: find(['branch', 'loc']),
      cost_center: find(['cost']),
      department: find(['dept', 'depart']),
      memo: find(['memo', 'note']),
    };
  } else if (/^\d{4}-\d{2}-\d{2}$/.test(firstCols[0] || '')) {
    // Headerless paste matching template order starting with YYYY-MM-DD
    colMap = {
      date: 0,
      reference: 1,
      account: 2,
      description: 3,
      debit: 4,
      credit: 5,
      currency: 6,
      fx: 7,
      tax: 8,
      branch: 9,
      cost_center: 10,
      department: 11,
      memo: -1,
    };
  }

  const parsed: GridLineDraft[] = [];
  for (let i = startIdx; i < rawLines.length; i += 1) {
    const cols = splitRow(rawLines[i]);
    const cleanNum = (s: string | undefined) => {
      if (!s) return '';
      const n = s.replace(/[$,\s]/g, '');
      const f = Number(n);
      return Number.isFinite(f) && f !== 0 ? f.toFixed(2) : '';
    };
    const acctRaw = cols[colMap.account] || '';
    const acctCode = acctRaw.split(/\s+/)[0] || '';
    if (!acctCode) continue;

    const rawDate = colMap.date >= 0 ? (cols[colMap.date] || '').trim() : '';
    const txDate = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : fallbackDate;
    const refVal = colMap.reference >= 0 ? (cols[colMap.reference] || '').trim() : '';

    const dims: Record<string, string> = {};
    if (colMap.branch >= 0 && cols[colMap.branch]) dims.branch = cols[colMap.branch].toUpperCase();
    if (colMap.cost_center >= 0 && cols[colMap.cost_center]) dims.cost_center = cols[colMap.cost_center].toUpperCase();
    if (colMap.department >= 0 && cols[colMap.department]) dims.department = cols[colMap.department].toUpperCase();

    const rawCur = colMap.currency >= 0 ? (cols[colMap.currency] || '').trim() : '';
    const normCur = rawCur
      ? rawCur.toUpperCase() === 'ZWG' || rawCur.toUpperCase() === 'ZIG'
        ? 'ZiG'
        : rawCur.toUpperCase()
      : 'USD';
    const rawFx = colMap.fx >= 0 ? (cols[colMap.fx] || '').trim() : '';
    const desc = colMap.description >= 0 ? cols[colMap.description] || '' : '';
    const memo = colMap.memo >= 0 ? cols[colMap.memo] || '' : '';

    parsed.push({
      key: `imp-${Date.now()}-${i}`,
      tx_date: txDate,
      reference: refVal,
      account_code: acctCode,
      description: desc || memo,
      debit: colMap.debit >= 0 ? cleanNum(cols[colMap.debit]) : '',
      credit: colMap.credit >= 0 ? cleanNum(cols[colMap.credit]) : '',
      currency_code: normCur,
      exchange_rate: normCur === 'USD' ? '1' : (rawFx && Number(rawFx) > 0 ? rawFx : undefined),
      tax_code: colMap.tax >= 0 && cols[colMap.tax] ? cols[colMap.tax].toUpperCase() : 'NONE',
      dimensions: dims,
      memo: desc || memo,
    });
  }
  return parsed;
}
