import { store, nextId, todayIso } from '../store.js';
import { roundCents } from '../money.js';
import * as accounting from './accounting.js';

export const MONTH_LABELS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export const RECON_SOURCES: Record<string, { description: string }> = {
  disbursements: { description: 'All disbursements in the period' },
  rollover_disbursements: { description: 'Disbursements made via rollover' },
  repayments: { description: 'Loan repayments received' },
};

export function monthBounds(year: number, month: number): [string, string] {
  const m = Math.max(1, Math.min(12, month));
  const lastDay = new Date(Date.UTC(year, m, 0)).getUTCDate();
  const mm = String(m).padStart(2, '0');
  return [`${year}-${mm}-01`, `${year}-${mm}-${String(lastDay).padStart(2, '0')}`];
}

function getExtraValue(extra: Record<string, string> | undefined, fieldName: string): string | null {
  if (!extra) return null;
  const target = fieldName.trim().toLowerCase();
  for (const [k, v] of Object.entries(extra)) {
    if (k.trim().toLowerCase() === target) return v;
  }
  return null;
}

export interface BudgetLineInput {
  section?: string | null;
  label: string;
  account_id?: number | null;
  monthly: number[];
  extra?: Record<string, string>;
}

export function getBudget(budgetId: number) {
  const b = store.budgets.find((x) => x.id === budgetId);
  if (!b) return null;
  const accMap = new Map(store.accounts.map((a) => [a.id, a]));
  const lineItems = store.budget_line_items
    .filter((li) => li.budget_id === budgetId)
    .sort((a, b2) => (a.sort_order !== b2.sort_order ? a.sort_order - b2.sort_order : a.id - b2.id));

  const extraColumns: string[] = [];
  const items = lineItems.map((li) => {
    const acc = li.account_id ? accMap.get(li.account_id) : undefined;
    const monthly = new Array<number>(12).fill(0);
    let fullYear = 0;
    for (const ma of store.budget_monthly_amounts) {
      if (ma.line_item_id === li.id && ma.month >= 1 && ma.month <= 12) {
        monthly[ma.month - 1] = ma.amount;
        fullYear += ma.amount;
      }
    }
    const extra: Record<string, string> = {};
    for (const ex of store.budget_line_item_extras) {
      if (ex.line_item_id === li.id) {
        extra[ex.field_name] = ex.field_value;
        if (!extraColumns.includes(ex.field_name)) extraColumns.push(ex.field_name);
      }
    }
    return {
      id: li.id,
      section: li.section || 'General',
      label: li.label,
      account_id: li.account_id,
      account_type: acc?.type || null,
      account_code: acc?.code || null,
      monthly,
      full_year: fullYear,
      extra,
    };
  });

  return { budget: { ...b }, items, extra_columns: extraColumns };
}

export function listBudgets() {
  const accMap = new Map(store.accounts.map((a) => [a.id, a]));
  return [...store.budgets]
    .sort((a, b) => (b.year !== a.year ? b.year - a.year : a.name.localeCompare(b.name)))
    .map((b) => {
      let totalIncome = 0;
      let totalExpense = 0;
      const items = store.budget_line_items.filter((li) => li.budget_id === b.id);
      for (const item of items) {
        const total = store.budget_monthly_amounts
          .filter((ma) => ma.line_item_id === item.id)
          .reduce((s, m) => s + m.amount, 0);
        const sec = (item.section || '').toLowerCase();
        if (sec === 'revenue' || sec === 'other income' || sec === 'income') {
          totalIncome += total;
        } else if (sec === 'expenditure' || sec === 'expense' || sec === 'expenses') {
          totalExpense += total;
        } else if (item.account_id) {
          const acc = accMap.get(item.account_id);
          const t = acc?.type.toLowerCase();
          if (t === 'income') totalIncome += total;
          else if (t === 'expense') totalExpense += total;
        }
      }
      return {
        id: b.id,
        name: b.name,
        year: b.year,
        notes: b.notes,
        total_income_budget: totalIncome,
        total_expense_budget: totalExpense,
      };
    });
}

export function createBudget(
  name: string,
  year: number,
  sections: BudgetLineInput[],
  notes: string | null = null,
  userId: number | null = null
): number {
  const n = (name || '').trim();
  if (!n) throw new Error('Budget name is required.');
  const budgetId = nextId('budgets');
  store.budgets.push({
    id: budgetId,
    name: n,
    year: Number(year),
    notes,
    created_by: userId,
    created_at: todayIso(),
  });
  insertBudgetSections(budgetId, sections);
  return budgetId;
}

function insertBudgetSections(budgetId: number, sections: BudgetLineInput[]) {
  let sortOrder = 0;
  for (const sec of sections) {
    sortOrder += 1;
    const lineItemId = nextId('budget_line_items');
    store.budget_line_items.push({
      id: lineItemId,
      budget_id: budgetId,
      section: sec.section || 'General',
      label: sec.label || '',
      account_id: sec.account_id ?? null,
      sort_order: sortOrder,
    });
    const monthly = sec.monthly || new Array(12).fill(0);
    for (let i = 0; i < 12; i++) {
      const amt = roundCents(monthly[i] ?? 0);
      if (amt !== 0) {
        store.budget_monthly_amounts.push({
          id: nextId('budget_monthly_amounts'),
          line_item_id: lineItemId,
          month: i + 1,
          amount: amt,
        });
      }
    }
    if (sec.extra) {
      for (const [k, v] of Object.entries(sec.extra)) {
        if (!k) continue;
        store.budget_line_item_extras.push({
          line_item_id: lineItemId,
          field_name: k,
          field_value: v ?? '',
        });
      }
    }
  }
}

export function updateBudget(
  budgetId: number,
  name: string,
  year: number,
  sections: BudgetLineInput[],
  notes: string | null = null
) {
  const b = store.budgets.find((x) => x.id === budgetId);
  if (!b) throw new Error('Budget not found.');
  b.name = name.trim();
  b.year = Number(year);
  b.notes = notes;

  const oldIds = new Set(store.budget_line_items.filter((li) => li.budget_id === budgetId).map((li) => li.id));
  store.budget_line_item_extras = store.budget_line_item_extras.filter((ex) => !oldIds.has(ex.line_item_id));
  store.budget_monthly_amounts = store.budget_monthly_amounts.filter((ma) => !oldIds.has(ma.line_item_id));
  store.budget_line_items = store.budget_line_items.filter((li) => li.budget_id !== budgetId);

  insertBudgetSections(budgetId, sections);
}

export function deleteBudget(budgetId: number) {
  const oldIds = new Set(store.budget_line_items.filter((li) => li.budget_id === budgetId).map((li) => li.id));
  store.budget_line_item_extras = store.budget_line_item_extras.filter((ex) => !oldIds.has(ex.line_item_id));
  store.budget_monthly_amounts = store.budget_monthly_amounts.filter((ma) => !oldIds.has(ma.line_item_id));
  store.budget_line_items = store.budget_line_items.filter((li) => li.budget_id !== budgetId);
  store.budgets = store.budgets.filter((b) => b.id !== budgetId);
}

function accountActual(accountId: number, accountType: string | null, dFrom: string, dTo: string): number {
  const jeMap = new Map(store.journal_entries.map((j) => [j.id, j]));
  let dr = 0;
  let cr = 0;
  for (const jl of store.journal_lines) {
    if (jl.account_id !== accountId) continue;
    const je = jeMap.get(jl.journal_entry_id);
    if (!je) continue;
    if (je.entry_date < dFrom || je.entry_date > dTo) continue;
    if (je.source_type === 'period_close') continue;
    dr += jl.debit;
    cr += jl.credit;
  }
  const t = (accountType || '').toLowerCase();
  if (t === 'revenue' || t === 'income' || t === 'liability' || t === 'equity') {
    return cr - dr;
  }
  return dr - cr;
}

function runReconQuery(source: string, dFrom: string, dTo: string): number {
  if (source === 'disbursements') {
    return store.disbursements
      .filter((d) => d.disbursement_date >= dFrom && d.disbursement_date <= dTo)
      .reduce((s, d) => s + d.amount, 0);
  }
  if (source === 'rollover_disbursements') {
    return store.disbursements
      .filter((d) => d.method === 'Rollover' && d.disbursement_date >= dFrom && d.disbursement_date <= dTo)
      .reduce((s, d) => s + d.amount, 0);
  }
  if (source === 'repayments') {
    return store.repayments
      .filter((r) => r.payment_date >= dFrom && r.payment_date <= dTo)
      .reduce((s, r) => s + r.amount, 0);
  }
  return 0;
}

function classifySection(it: { account_type: string | null; section: string | null }): 'income' | 'expense' | null {
  const accType = (it.account_type || '').trim().toLowerCase();
  if (accType === 'income') return 'income';
  if (accType === 'expense') return 'expense';
  const sec = (it.section || '').trim().toLowerCase();
  if (sec.includes('income') || sec.includes('revenue')) return 'income';
  if (sec.includes('expense') || sec.includes('expenditure')) return 'expense';
  return null;
}

export function periodBounds(year: number, periodType: string, periodValue: number) {
  const pt = (periodType || 'ytd').trim().toLowerCase();
  if (pt === 'monthly') {
    const month = Math.max(1, Math.min(12, Math.trunc(periodValue || 1)));
    const [dFrom, dTo] = monthBounds(year, month);
    return { dFrom, dTo, mStart: month - 1, mEnd: month, periodType: 'monthly' as const };
  }
  if (pt === 'quarterly') {
    const quarter = Math.max(1, Math.min(4, Math.trunc(periodValue || 1)));
    const startMonth = (quarter - 1) * 3 + 1;
    const endMonth = startMonth + 2;
    const [dFrom] = monthBounds(year, startMonth);
    const [, dTo] = monthBounds(year, endMonth);
    return { dFrom, dTo, mStart: startMonth - 1, mEnd: endMonth, periodType: 'quarterly' as const };
  }
  const uptoMonth = Math.max(1, Math.min(12, Math.trunc(periodValue || 12)));
  const [dFrom] = monthBounds(year, 1);
  const [, dTo] = monthBounds(year, uptoMonth);
  return { dFrom, dTo, mStart: 0, mEnd: uptoMonth, periodType: 'ytd' as const };
}

export function budgetVsActual(budgetId: number, periodType = 'ytd', periodValue = 12) {
  const data = getBudget(budgetId);
  if (!data) throw new Error('Budget not found.');
  const { budget, items } = data;
  const year = budget.year;
  const { dFrom, dTo, mStart, mEnd, periodType: normType } = periodBounds(year, periodType, periodValue);

  let totalIncomeBudget = 0;
  let totalIncomeActual = 0;
  let totalExpenseBudget = 0;
  let totalExpenseActual = 0;

  const resultItems = items.map((it) => {
    const budgetedToDate = it.monthly.slice(mStart, mEnd).reduce((s, v) => s + v, 0);
    let actualToDate: number | null = null;

    const reconRaw = getExtraValue(it.extra, 'Recon Source');
    let reconSource = (reconRaw || '').trim().toLowerCase() || null;
    if (reconSource === '(auto)') reconSource = null;

    if (it.account_id) {
      actualToDate = accountActual(it.account_id, it.account_type, dFrom, dTo);
    } else if (reconSource) {
      if (RECON_SOURCES[reconSource]) {
        actualToDate = runReconQuery(reconSource, dFrom, dTo);
      }
    } else {
      const labelLower = (it.label || '').toLowerCase();
      const sectionLower = (it.section || '').toLowerCase();
      if (labelLower.includes('disbursement') || sectionLower.includes('disbursement')) {
        actualToDate = runReconQuery('disbursements', dFrom, dTo);
      } else if (
        sectionLower.includes('collection') ||
        labelLower.includes('receipt') ||
        labelLower.includes('repayment')
      ) {
        if (labelLower.includes('rollover')) {
          actualToDate = runReconQuery('rollover_disbursements', dFrom, dTo);
        } else {
          actualToDate = runReconQuery('repayments', dFrom, dTo);
        }
      }
    }

    const bucket = classifySection(it);
    let variance: number | null = null;
    if (actualToDate !== null) {
      variance = bucket === 'expense' ? budgetedToDate - actualToDate : actualToDate - budgetedToDate;
    }

    if (bucket === 'income') {
      totalIncomeBudget += budgetedToDate;
      if (actualToDate !== null) totalIncomeActual += actualToDate;
    } else if (bucket === 'expense') {
      totalExpenseBudget += budgetedToDate;
      if (actualToDate !== null) totalExpenseActual += actualToDate;
    }

    return {
      section: it.section,
      label: it.label,
      account_code: it.account_code,
      recon_source: reconSource,
      budgeted_full_year: it.full_year,
      budgeted_to_date: budgetedToDate,
      actual_to_date: actualToDate,
      variance,
    };
  });

  let periodLabel = '';
  if (normType === 'monthly') {
    periodLabel = `${MONTH_LABELS[mStart]} ${year}`;
  } else if (normType === 'quarterly') {
    const quarter = Math.floor(mStart / 3) + 1;
    periodLabel = `Q${quarter} ${year} (${MONTH_LABELS[mStart]}-${MONTH_LABELS[mEnd - 1]})`;
  } else {
    periodLabel = `Year to Date ${year} (Jan-${MONTH_LABELS[mEnd - 1]})`;
  }

  return {
    budget,
    period_type: normType,
    period_label: periodLabel,
    date_from: dFrom,
    date_to: dTo,
    items: resultItems,
    total_income_budget: totalIncomeBudget,
    total_income_actual: totalIncomeActual,
    total_expense_budget: totalExpenseBudget,
    total_expense_actual: totalExpenseActual,
    net_budgeted: totalIncomeBudget - totalExpenseBudget,
    net_actual: totalIncomeActual - totalExpenseActual,
  };
}

function lineItemReconKind(it: {
  extra: Record<string, string>;
  label: string;
  section: string;
}): 'disbursements' | 'collections' | null {
  const reconRaw = getExtraValue(it.extra, 'Recon Source');
  let reconSource = (reconRaw || '').trim().toLowerCase() || null;
  if (reconSource === '(auto)') reconSource = null;

  if (reconSource === 'disbursements' || reconSource === 'rollover_disbursements') return 'disbursements';
  if (reconSource === 'repayments') return 'collections';
  if (reconSource) return null;

  const labelLower = (it.label || '').toLowerCase();
  const sectionLower = (it.section || '').toLowerCase();
  if (labelLower.includes('disbursement') || sectionLower.includes('disbursement')) return 'disbursements';
  if (sectionLower.includes('collection') || labelLower.includes('receipt') || labelLower.includes('repayment')) {
    return 'collections';
  }
  return null;
}

export function monthlyDisbursementsAndCollectionsBudget(year: number): {
  disbursements: number[];
  collections: number[];
} {
  const disb = new Array<number>(12).fill(0);
  const coll = new Array<number>(12).fill(0);

  for (const b of store.budgets.filter((x) => x.year === year)) {
    const data = getBudget(b.id);
    if (!data) continue;
    for (const it of data.items) {
      const kind = lineItemReconKind(it);
      if (kind === 'disbursements') {
        for (let i = 0; i < 12; i++) disb[i] += it.monthly[i];
      } else if (kind === 'collections') {
        for (let i = 0; i < 12; i++) coll[i] += it.monthly[i];
      }
    }
  }
  return { disbursements: disb, collections: coll };
}

export function matchAccountByLabel(label: string): number | null {
  const lower = label.trim().toLowerCase();
  const acc = store.accounts.find((a) => a.name.toLowerCase() === lower);
  return acc ? acc.id : null;
}
