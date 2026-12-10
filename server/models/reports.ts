import { store, todayIso } from '../store.js';
import { roundCents, round2 } from '../money.js';
import { listBadDebts } from './badDebts.js';
import * as loanModel from './loans.js';
import * as rolloverModel from './rollovers.js';
import * as budgetModel from './budgets.js';

function agingBucket(daysOverdue: number): string {
  if (daysOverdue <= 30) return '1-30 days';
  if (daysOverdue <= 60) return '31-60 days';
  if (daysOverdue <= 90) return '61-90 days';
  return 'Over 90 days';
}

function diffDays(dateA: string, dateB: string): number {
  const a = new Date(`${dateA}T00:00:00Z`).getTime();
  const b = new Date(`${dateB}T00:00:00Z`).getTime();
  return Math.round((a - b) / 86400000);
}

export function pastMaturityReport(asOfDate?: string) {
  const asOf = asOfDate || todayIso();
  const clientMap = new Map(store.clients.map((c) => [c.id, c]));

  return store.loans
    .filter((l) => l.status === 'Active' && l.maturity_date && l.maturity_date < asOf)
    .sort((a, b) => (a.maturity_date || '').localeCompare(b.maturity_date || ''))
    .map((l) => {
      const c = clientMap.get(l.client_id);
      const daysPast = diffDays(asOf, l.maturity_date!);
      const bal = loanModel.outstandingBalance(l.id).total;
      return {
        loan_id: l.id,
        loan_no: l.loan_no,
        client: c ? `${c.first_name} ${c.last_name}` : '',
        maturity_date: l.maturity_date!,
        ageing_days: daysPast,
        location: c?.location || '-',
        balance: bal,
        contact: c?.phone || '-',
      };
    });
}

export function arrearsReport(asOfDate?: string) {
  const asOf = asOfDate || todayIso();
  const loanMap = new Map(store.loans.map((l) => [l.id, l]));
  const clientMap = new Map(store.clients.map((c) => [c.id, c]));

  const byLoan = new Map<
    number,
    {
      loan_id: number;
      loan_no: string;
      client_no: string;
      client_name: string;
      phone: string;
      location: string;
      max_days_overdue: number;
      amount_overdue: number;
    }
  >();

  for (const rs of store.repayment_schedule) {
    if (rs.status === 'Paid' || rs.due_date >= asOf) continue;
    const loan = loanMap.get(rs.loan_id);
    if (!loan || loan.status !== 'Active') continue;
    const outstanding =
      (rs.principal_due - rs.principal_paid) +
      (rs.interest_due - rs.interest_paid) +
      (rs.penalty_charged - rs.penalty_paid);
    if (outstanding <= 0) continue;

    const c = clientMap.get(loan.client_id);
    const daysOverdue = diffDays(asOf, rs.due_date);
    let agg = byLoan.get(loan.id);
    if (!agg) {
      agg = {
        loan_id: loan.id,
        loan_no: loan.loan_no,
        client_no: c?.client_no || '',
        client_name: c ? `${c.first_name} ${c.last_name}` : '',
        phone: c?.phone || '',
        location: c?.location || '',
        max_days_overdue: 0,
        amount_overdue: 0,
      };
      byLoan.set(loan.id, agg);
    }
    agg.max_days_overdue = Math.max(agg.max_days_overdue, daysOverdue);
    agg.amount_overdue += outstanding;
  }

  return Array.from(byLoan.values())
    .map((agg) => ({
      ...agg,
      amount_overdue: roundCents(agg.amount_overdue),
      outstanding_balance: loanModel.outstandingBalance(agg.loan_id).total,
      aging_bucket: agingBucket(agg.max_days_overdue),
    }))
    .sort((a, b) => b.max_days_overdue - a.max_days_overdue);
}

export function badDebtsReport(status?: string) {
  return listBadDebts(status);
}

export function disbursementReport(dateFrom?: string, dateTo?: string) {
  const loanMap = new Map(store.loans.map((l) => [l.id, l]));
  const clientMap = new Map(store.clients.map((c) => [c.id, c]));

  const rows: Array<{
    disbursement_date: string;
    loan_no: string;
    client_name: string;
    location: string;
    amount: number;
    method: string;
    is_rollover: boolean;
    reference: string;
    maturity_date: string;
    repayment_frequency: string;
    interest_method: string;
    term_months: number | string;
  }> = [];

  let cashTotal = 0;
  let rolloverTotal = 0;
  let cashCount = 0;

  const disbs = store.disbursements
    .filter((d) => {
      if (dateFrom && d.disbursement_date < dateFrom) return false;
      if (dateTo && d.disbursement_date > dateTo) return false;
      return true;
    })
    .sort((a, b) => b.disbursement_date.localeCompare(a.disbursement_date));

  for (const d of disbs) {
    const loan = loanMap.get(d.loan_id);
    if (!loan) continue;
    const c = clientMap.get(loan.client_id);
    const isRollover = loan.parent_loan_id !== null;
    const displayMethod = isRollover ? 'Rollover' : d.method;
    if (isRollover) rolloverTotal += d.amount;
    else {
      cashTotal += d.amount;
      cashCount += 1;
    }
    rows.push({
      disbursement_date: d.disbursement_date,
      loan_no: loan.loan_no,
      client_name: c ? `${c.first_name} ${c.last_name}` : '',
      location: c?.location || '',
      amount: d.amount,
      method: displayMethod,
      is_rollover: isRollover,
      reference: d.reference || '',
      maturity_date: loan.maturity_date || '-',
      repayment_frequency: loan.repayment_frequency || '-',
      interest_method: loan.interest_method || '-',
      term_months: loan.term_months || '-',
    });
  }

  return {
    rows,
    total_disbursed: roundCents(cashTotal),
    count: cashCount,
    rollover_total: roundCents(rolloverTotal),
    rollover_count: rows.length - cashCount,
  };
}

export function repaymentReport(dateFrom?: string, dateTo?: string) {
  const loanMap = new Map(store.loans.map((l) => [l.id, l]));
  const clientMap = new Map(store.clients.map((c) => [c.id, c]));

  const rows = store.repayments
    .filter((r) => {
      if (dateFrom && r.payment_date < dateFrom) return false;
      if (dateTo && r.payment_date > dateTo) return false;
      return true;
    })
    .sort((a, b) => (b.payment_date !== a.payment_date ? b.payment_date.localeCompare(a.payment_date) : b.id - a.id))
    .map((r) => {
      const loan = loanMap.get(r.loan_id);
      const c = loan ? clientMap.get(loan.client_id) : undefined;
      return {
        date: r.payment_date,
        loan_no: loan?.loan_no || '',
        client: c ? `${c.first_name} ${c.last_name}` : '',
        location: c?.location || '',
        amount: r.amount,
        reference: r.reference || '',
      };
    });

  const total = rows.reduce((s, r) => s + r.amount, 0);
  return { rows, total: roundCents(total), count: rows.length };
}

export function loanStatementsReport(status?: string) {
  const clientMap = new Map(store.clients.map((c) => [c.id, c]));
  return store.loans
    .filter((l) => !status || l.status === status)
    .sort((a, b) => b.id - a.id)
    .map((l) => {
      const c = clientMap.get(l.client_id);
      const sched = store.repayment_schedule.filter((rs) => rs.loan_id === l.id);
      const interest = sched.reduce((s, r) => s + r.interest_due, 0);
      const received = sched.reduce((s, r) => s + r.principal_paid + r.interest_paid + r.penalty_paid, 0);
      const outstanding = loanModel.outstandingBalance(l.id).total;
      return {
        loan_id: l.id,
        loan_no: l.loan_no,
        client_name: c ? `${c.first_name} ${c.last_name}` : '',
        location: c?.location || '',
        phone: c?.phone || '',
        principal: l.principal,
        interest: roundCents(interest),
        amount_received: roundCents(received),
        outstanding_balance: outstanding,
        status: l.status,
      };
    });
}

export function rolloverReport() {
  const loanMap = new Map(store.loans.map((l) => [l.id, l]));
  const clientMap = new Map(store.clients.map((c) => [c.id, c]));

  return [...store.rollovers]
    .filter((r) => r.status === 'Completed')
    .sort((a, b) => b.rollover_date.localeCompare(a.rollover_date))
    .map((r) => {
      const lo = loanMap.get(r.original_loan_id);
      const ln = loanMap.get(r.new_loan_id);
      const c = lo ? clientMap.get(lo.client_id) : undefined;
      const sched = lo ? store.repayment_schedule.filter((rs) => rs.loan_id === lo.id) : [];
      const interest = sched.reduce((s, srow) => s + srow.interest_due, 0);
      const received = sched.reduce(
        (s, srow) => s + srow.principal_paid + srow.interest_paid + srow.penalty_paid,
        0
      );
      return {
        client_name: c ? `${c.first_name} ${c.last_name}` : '',
        location: c?.location || '',
        phone: c?.phone || '',
        original_loan_no: lo?.loan_no || '',
        new_loan_no: ln?.loan_no || '',
        principal: lo?.principal || 0,
        interest: roundCents(interest),
        amount_received: roundCents(received),
        outstanding_balance: roundCents(r.outstanding_balance),
        rollover_date: r.rollover_date,
      };
    });
}

export function interestReceivedReport(dateFrom?: string, dateTo?: string) {
  const loanMap = new Map(store.loans.map((l) => [l.id, l]));
  const clientMap = new Map(store.clients.map((c) => [c.id, c]));
  const rows = store.repayments
    .filter((r) => {
      if (r.interest_paid <= 0) return false;
      if (dateFrom && r.payment_date < dateFrom) return false;
      if (dateTo && r.payment_date > dateTo) return false;
      return true;
    })
    .sort((a, b) => b.payment_date.localeCompare(a.payment_date))
    .map((r) => {
      const l = loanMap.get(r.loan_id);
      const c = l ? clientMap.get(l.client_id) : undefined;
      return {
        date: r.payment_date,
        loan_no: l?.loan_no || '',
        client: c ? `${c.first_name} ${c.last_name}` : '',
        location: c?.location || '-',
        amount: r.interest_paid,
      };
    });
  return {
    rows,
    total: roundCents(rows.reduce((s, r) => s + r.amount, 0)),
    count: rows.length,
  };
}

export function interestDueReport() {
  const clientMap = new Map(store.clients.map((c) => [c.id, c]));
  const rows: Array<{ loan_no: string; client: string; location: string; amount: number }> = [];
  for (const l of store.loans) {
    if (l.status !== 'Active') continue;
    const due = store.repayment_schedule
      .filter((rs) => rs.loan_id === l.id)
      .reduce((s, r) => s + (r.interest_due - r.interest_paid), 0);
    if (due > 0) {
      const c = clientMap.get(l.client_id);
      rows.push({
        loan_no: l.loan_no,
        client: c ? `${c.first_name} ${c.last_name}` : '',
        location: c?.location || '-',
        amount: roundCents(due),
      });
    }
  }
  rows.sort((a, b) => b.amount - a.amount);
  return {
    rows,
    total: roundCents(rows.reduce((s, r) => s + r.amount, 0)),
    count: rows.length,
  };
}

export function applicationFeesReport(dateFrom?: string, dateTo?: string) {
  const loanMap = new Map(store.loans.map((l) => [l.id, l]));
  const clientMap = new Map(store.clients.map((c) => [c.id, c]));
  const rows = store.fees
    .filter((f) => {
      if (f.fee_type !== 'Application') return false;
      if (dateFrom && f.date_charged < dateFrom) return false;
      if (dateTo && f.date_charged > dateTo) return false;
      return true;
    })
    .sort((a, b) => b.date_charged.localeCompare(a.date_charged))
    .map((f) => {
      const l = loanMap.get(f.loan_id);
      const c = l ? clientMap.get(l.client_id) : undefined;
      return {
        date: f.date_charged,
        loan_no: l?.loan_no || '',
        client: c ? `${c.first_name} ${c.last_name}` : '',
        location: c?.location || '-',
        amount: roundCents(f.amount),
        status: f.status,
      };
    });
  return {
    rows,
    total: roundCents(rows.reduce((s, r) => s + r.amount, 0)),
    count: rows.length,
  };
}

export function adminFeesReport(dateFrom?: string, dateTo?: string) {
  const clientMap = new Map(store.clients.map((c) => [c.id, c]));
  const rows = store.loans
    .filter((l) => {
      if (l.admin_fee <= 0) return false;
      const dt = l.disbursement_date || l.application_date;
      if (dateFrom && dt < dateFrom) return false;
      if (dateTo && dt > dateTo) return false;
      return true;
    })
    .sort((a, b) => {
      const da = a.disbursement_date || a.application_date;
      const db = b.disbursement_date || b.application_date;
      return db.localeCompare(da);
    })
    .map((l) => {
      const c = clientMap.get(l.client_id);
      return {
        date: l.disbursement_date || l.application_date,
        loan_no: l.loan_no,
        client: c ? `${c.first_name} ${c.last_name}` : '',
        location: c?.location || '-',
        amount: roundCents(l.admin_fee),
      };
    });
  return {
    rows,
    total: roundCents(rows.reduce((s, r) => s + r.amount, 0)),
    count: rows.length,
  };
}

export function clientsDuePerDayReport(dueDate: string) {
  const loanMap = new Map(store.loans.map((l) => [l.id, l]));
  const clientMap = new Map(store.clients.map((c) => [c.id, c]));
  const rows = store.repayment_schedule
    .filter((rs) => {
      if (rs.due_date !== dueDate || rs.status === 'Paid') return false;
      const loan = loanMap.get(rs.loan_id);
      return Boolean(loan && loan.status === 'Active');
    })
    .map((rs) => {
      const loan = loanMap.get(rs.loan_id)!;
      const c = clientMap.get(loan.client_id);
      return {
        date: rs.due_date,
        loan_no: loan.loan_no,
        client: c ? `${c.first_name} ${c.last_name}` : '',
        last_name: c?.last_name || '',
        location: c?.location || '-',
        amount: roundCents(rs.principal_due + rs.interest_due + rs.penalty_charged),
        installment_no: rs.installment_no,
        contact: c?.phone || '-',
      };
    })
    .sort((a, b) => a.last_name.localeCompare(b.last_name));

  return {
    rows,
    total: roundCents(rows.reduce((s, r) => s + r.amount, 0)),
    count: rows.length,
  };
}

export function expectedCollectionsReport(asOfDate?: string) {
  const asOf = asOfDate || todayIso();
  const loanMap = new Map(store.loans.map((l) => [l.id, l]));
  const clientMap = new Map(store.clients.map((c) => [c.id, c]));

  const byLoan = new Map<
    number,
    {
      loan_no: string;
      client: string;
      location: string;
      contact: string;
      oldest_due_date: string;
      installments_due: number;
      amount: number;
    }
  >();

  for (const rs of store.repayment_schedule) {
    if (rs.due_date > asOf || rs.status === 'Paid') continue;
    const loan = loanMap.get(rs.loan_id);
    if (!loan || loan.status !== 'Active') continue;
    const rem = roundCents(
      (rs.principal_due - rs.principal_paid) +
        (rs.interest_due - rs.interest_paid) +
        (rs.penalty_charged - rs.penalty_paid)
    );
    if (rem <= 0) continue;
    const c = clientMap.get(loan.client_id);
    let entry = byLoan.get(loan.id);
    if (!entry) {
      entry = {
        loan_no: loan.loan_no,
        client: c ? `${c.first_name} ${c.last_name}` : '',
        location: c?.location || '-',
        contact: c?.phone || '-',
        oldest_due_date: rs.due_date,
        installments_due: 0,
        amount: 0,
      };
      byLoan.set(loan.id, entry);
    }
    entry.installments_due += 1;
    entry.amount = roundCents(entry.amount + rem);
    if (rs.due_date < entry.oldest_due_date) entry.oldest_due_date = rs.due_date;
  }

  const rows = Array.from(byLoan.values()).sort((a, b) => a.client.localeCompare(b.client));
  return {
    rows,
    total: roundCents(rows.reduce((s, r) => s + r.amount, 0)),
    count: rows.length,
  };
}

export function rolloverFeeReport(dateFrom?: string, dateTo?: string) {
  const loanMap = new Map(store.loans.map((l) => [l.id, l]));
  const clientMap = new Map(store.clients.map((c) => [c.id, c]));
  const rows = store.fees
    .filter((f) => {
      if (f.fee_type !== 'Rollover') return false;
      if (dateFrom && f.date_charged < dateFrom) return false;
      if (dateTo && f.date_charged > dateTo) return false;
      return true;
    })
    .sort((a, b) => b.date_charged.localeCompare(a.date_charged))
    .map((f) => {
      const l = loanMap.get(f.loan_id);
      const c = l ? clientMap.get(l.client_id) : undefined;
      return {
        date: f.date_charged,
        loan_no: l?.loan_no || '',
        client: c ? `${c.first_name} ${c.last_name}` : '',
        location: c?.location || '-',
        amount: roundCents(f.amount),
        status: f.status,
        description: f.description || '',
      };
    });
  return {
    rows,
    total: roundCents(rows.reduce((s, r) => s + r.amount, 0)),
    count: rows.length,
  };
}

export function badDebtsRecoveryReport(dateFrom?: string, dateTo?: string) {
  const bdMap = new Map(store.bad_debts.map((b) => [b.id, b]));
  const loanMap = new Map(store.loans.map((l) => [l.id, l]));
  const clientMap = new Map(store.clients.map((c) => [c.id, c]));
  const rows = store.bad_debt_recoveries
    .filter((bdr) => {
      if (dateFrom && bdr.recovery_date < dateFrom) return false;
      if (dateTo && bdr.recovery_date > dateTo) return false;
      return true;
    })
    .sort((a, b) => b.recovery_date.localeCompare(a.recovery_date))
    .map((bdr) => {
      const bd = bdMap.get(bdr.bad_debt_id);
      const l = bd ? loanMap.get(bd.loan_id) : undefined;
      const c = l ? clientMap.get(l.client_id) : undefined;
      return {
        recovery_date: bdr.recovery_date,
        loan_no: l?.loan_no || '',
        client: c ? `${c.first_name} ${c.last_name}` : '',
        location: c?.location || '-',
        amount_recovered: roundCents(bdr.amount),
        reference: bdr.reference || '-',
        date_written_off: bd?.date_written_off || '',
        amount_written_off: roundCents(bd?.amount_written_off || 0),
      };
    });
  return {
    rows,
    total: roundCents(rows.reduce((s, r) => s + r.amount_recovered, 0)),
    count: rows.length,
  };
}

export function fundPositionReport(asOfDate?: string) {
  const asOf = asOfDate || todayIso();
  const cashIds = new Set(
    store.accounts
      .filter((a) => ['1000', '1010', '1020', '1030'].includes(a.code))
      .map((a) => a.id)
  );
  const loanAcc = store.accounts.find((a) => a.code === '1100');
  const jeMap = new Map(store.journal_entries.map((j) => [j.id, j]));

  let cashBalance = 0;
  let loanBalance = 0;
  for (const jl of store.journal_lines) {
    const je = jeMap.get(jl.journal_entry_id);
    if (!je || je.entry_date > asOf) continue;
    if (cashIds.has(jl.account_id)) cashBalance += jl.debit - jl.credit;
    if (loanAcc && jl.account_id === loanAcc.id) loanBalance += jl.debit - jl.credit;
  }

  let interestReceivable = 0;
  for (const l of store.loans) {
    if (l.status !== 'Active') continue;
    for (const rs of store.repayment_schedule) {
      if (rs.loan_id === l.id) interestReceivable += rs.interest_due - rs.interest_paid;
    }
  }

  const pendingDisbursements = store.loans
    .filter((l) => l.status === 'Pending' && l.approval_status !== 'Declined')
    .reduce((s, l) => s + l.principal, 0);

  const currentFundCapital = cashBalance + loanBalance;
  const projectedFundValue = currentFundCapital + interestReceivable;

  return {
    as_of_date: asOf,
    cash_balance: cashBalance,
    loan_balance: loanBalance,
    interest_receivable: roundCents(interestReceivable),
    current_fund_capital: currentFundCapital,
    projected_fund_value: roundCents(projectedFundValue),
    pending_disbursements: pendingDisbursements,
    available_liquidity: cashBalance,
    liquidity_after_pipeline: cashBalance - pendingDisbursements,
  };
}

export function portfolioSummary(asOfDate?: string) {
  const asOf = asOfDate || todayIso();
  let activeLoans = 0;
  let grossOutstandingPrincipal = 0;

  for (const l of store.loans) {
    if (l.status !== 'Active') continue;
    const bal = loanModel.outstandingBalance(l.id);
    if (bal.total > 1) activeLoans += 1;
    grossOutstandingPrincipal += bal.principal;
  }

  const activeClients = store.clients.filter((c) => c.status === 'Active').length;
  const arrears = arrearsReport(asOf);
  const parAmount = arrears.reduce((s, a) => s + a.amount_overdue, 0);
  const badDebtsTotal = store.bad_debts.reduce((s, b) => s + b.amount_written_off, 0);
  const recoveriesTotal = store.bad_debt_recoveries.reduce((s, r) => s + r.amount, 0);
  const pendingApproval = store.loans.filter((l) => l.approval_status === 'Pending').length;

  return {
    active_loans: activeLoans,
    active_clients: activeClients,
    gross_outstanding_principal: roundCents(grossOutstandingPrincipal),
    portfolio_at_risk: roundCents(parAmount),
    par_ratio_pct: grossOutstandingPrincipal > 0 ? round2((parAmount / grossOutstandingPrincipal) * 100) : 0,
    bad_debts_written_off: roundCents(badDebtsTotal),
    bad_debts_recovered: roundCents(recoveriesTotal),
    pending_approval: pendingApproval,
  };
}

export function locationPerformance(asOfDate?: string) {
  const asOf = asOfDate || todayIso();
  const clientMap = new Map(store.clients.map((c) => [c.id, c]));
  const arrears = arrearsReport(asOf);
  const overdueByLoan = new Map(arrears.map((a) => [a.loan_no, a.amount_overdue]));

  const locStats = new Map<
    string,
    { clientIds: Set<number>; activeLoans: number; outstanding: number; par: number }
  >();

  for (const l of store.loans) {
    if (l.status !== 'Active') continue;
    const bal = loanModel.outstandingBalance(l.id);
    if (bal.total <= 1) continue;
    const c = clientMap.get(l.client_id);
    const loc = c?.location || 'Unknown';
    let s = locStats.get(loc);
    if (!s) {
      s = { clientIds: new Set(), activeLoans: 0, outstanding: 0, par: 0 };
      locStats.set(loc, s);
    }
    s.clientIds.add(l.client_id);
    s.activeLoans += 1;
    s.outstanding += bal.total;
    s.par += overdueByLoan.get(l.loan_no) || 0;
  }

  return Array.from(locStats.entries())
    .map(([location, s]) => ({
      location,
      active_clients: s.clientIds.size,
      active_loans: s.activeLoans,
      outstanding_principal: roundCents(s.outstanding),
      par_amount: roundCents(s.par),
      par_ratio: s.outstanding > 0 ? round2((s.par / s.outstanding) * 100) : 0,
    }))
    .sort((a, b) => b.outstanding_principal - a.outstanding_principal);
}

// ---------------------------------------------------------------------
// Location x Period Pivot Reports
// ---------------------------------------------------------------------

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function periodBucket(dateStr: string, period: string): [string, string] {
  const [y, m, d] = dateStr.split('-').map(Number);
  if (period === 'daily') {
    return [dateStr, `${String(d).padStart(2, '0')} ${MONTHS_SHORT[m - 1]} ${y}`];
  }
  if (period === 'weekly') {
    const dt = new Date(`${dateStr}T00:00:00Z`);
    const day = dt.getUTCDay();
    const diffToMon = (day + 6) % 7;
    dt.setUTCDate(dt.getUTCDate() - diffToMon);
    const iso = dt.toISOString().slice(0, 10);
    const [wy, wm, wd] = iso.split('-').map(Number);
    return [iso, `Wk of ${String(wd).padStart(2, '0')} ${MONTHS_SHORT[wm - 1]} ${wy}`];
  }
  return [`${y}-${String(m).padStart(2, '0')}`, `${MONTHS_SHORT[m - 1]}-${String(y).slice(-2)}`];
}

function pivotByLocation(entries: Array<[string | null, string, number]>, period: string) {
  const bucketLabels = new Map<string, string>();
  const byLocation = new Map<string, Map<string, number>>();

  for (const [location, dateStr, amount] of entries) {
    if (!dateStr) continue;
    const loc = location || 'Unknown';
    const [key, label] = periodBucket(dateStr, period);
    bucketLabels.set(key, label);
    let m = byLocation.get(loc);
    if (!m) {
      m = new Map();
      byLocation.set(loc, m);
    }
    m.set(key, roundCents((m.get(key) || 0) + amount));
  }

  const sortedKeys = Array.from(bucketLabels.keys()).sort();
  const columns: Array<[string, string]> = [
    ['location', 'Location'],
    ...sortedKeys.map((k): [string, string] => [k, bucketLabels.get(k)!]),
    ['total', 'Total'],
  ];

  const totalsRow: Record<string, string | number> = { location: 'TOTAL', total: 0 };
  for (const k of sortedKeys) totalsRow[k] = 0;

  const rows: Array<Record<string, string | number>> = [];
  for (const loc of Array.from(byLocation.keys()).sort()) {
    const row: Record<string, string | number> = { location: loc };
    let rowTotal = 0;
    const m = byLocation.get(loc)!;
    for (const k of sortedKeys) {
      const v = roundCents(m.get(k) || 0);
      row[k] = v;
      rowTotal += v;
      totalsRow[k] = Number(totalsRow[k]) + v;
    }
    row.total = roundCents(rowTotal);
    totalsRow.total = Number(totalsRow.total) + rowTotal;
    rows.push(row);
  }

  return { columns, rows, totals_row: totalsRow };
}

function pivotByLocationSplit(
  entries: Array<[string | null, string, number, 'LN' | 'RN']>,
  period: string
) {
  const bucketLabels = new Map<string, string>();
  const byLocation = new Map<string, Map<string, number>>();

  for (const [location, dateStr, amount, category] of entries) {
    if (!dateStr) continue;
    const loc = location || 'Unknown';
    const [key, label] = periodBucket(dateStr, period);
    bucketLabels.set(key, label);
    let m = byLocation.get(loc);
    if (!m) {
      m = new Map();
      byLocation.set(loc, m);
    }
    const cellKey = `${key}__${category}`;
    m.set(cellKey, roundCents((m.get(cellKey) || 0) + amount));
  }

  const sortedKeys = Array.from(bucketLabels.keys()).sort();
  const columns: Array<[string, string]> = [['location', 'Location']];
  for (const k of sortedKeys) {
    columns.push([`${k}__LN`, `${bucketLabels.get(k)} (LN)`]);
    columns.push([`${k}__RN`, `${bucketLabels.get(k)} (RN)`]);
  }
  columns.push(['total_ln', 'Total (LN)'], ['total_rn', 'Total (RN)'], ['total', 'Total']);

  const totalsRow: Record<string, string | number> = {
    location: 'TOTAL',
    total_ln: 0,
    total_rn: 0,
    total: 0,
  };
  for (const k of sortedKeys) {
    totalsRow[`${k}__LN`] = 0;
    totalsRow[`${k}__RN`] = 0;
  }

  const rows: Array<Record<string, string | number>> = [];
  for (const loc of Array.from(byLocation.keys()).sort()) {
    const row: Record<string, string | number> = { location: loc };
    let rowTotalLn = 0;
    let rowTotalRn = 0;
    const m = byLocation.get(loc)!;
    for (const k of sortedKeys) {
      const vLn = roundCents(m.get(`${k}__LN`) || 0);
      const vRn = roundCents(m.get(`${k}__RN`) || 0);
      row[`${k}__LN`] = vLn;
      row[`${k}__RN`] = vRn;
      rowTotalLn += vLn;
      rowTotalRn += vRn;
      totalsRow[`${k}__LN`] = Number(totalsRow[`${k}__LN`]) + vLn;
      totalsRow[`${k}__RN`] = Number(totalsRow[`${k}__RN`]) + vRn;
    }
    row.total_ln = roundCents(rowTotalLn);
    row.total_rn = roundCents(rowTotalRn);
    row.total = roundCents(rowTotalLn + rowTotalRn);
    totalsRow.total_ln = Number(totalsRow.total_ln) + row.total_ln;
    totalsRow.total_rn = Number(totalsRow.total_rn) + row.total_rn;
    totalsRow.total = Number(totalsRow.total) + row.total;
    rows.push(row);
  }

  return { columns, rows, totals_row: totalsRow };
}

export function locationActivitySummary(period = 'monthly', dateFrom?: string, dateTo?: string) {
  const loanMap = new Map(store.loans.map((l) => [l.id, l]));
  const clientMap = new Map(store.clients.map((c) => [c.id, c]));
  const bdMap = new Map(store.bad_debts.map((b) => [b.id, b]));

  const disbEntries: Array<[string | null, string, number]> = [];
  for (const d of store.disbursements) {
    if (dateFrom && d.disbursement_date < dateFrom) continue;
    if (dateTo && d.disbursement_date > dateTo) continue;
    const l = loanMap.get(d.loan_id);
    if (!l || l.parent_loan_id !== null) continue;
    const c = clientMap.get(l.client_id);
    disbEntries.push([c?.location || null, d.disbursement_date, d.amount]);
  }

  const collEntries: Array<[string | null, string, number, 'LN' | 'RN']> = [];
  for (const r of store.repayments) {
    if (dateFrom && r.payment_date < dateFrom) continue;
    if (dateTo && r.payment_date > dateTo) continue;
    const l = loanMap.get(r.loan_id);
    const c = l ? clientMap.get(l.client_id) : undefined;
    const cat = l && l.parent_loan_id !== null ? 'RN' : 'LN';
    collEntries.push([c?.location || null, r.payment_date, r.amount, cat]);
  }

  const recEntries: Array<[string | null, string, number, 'LN' | 'RN']> = [];
  for (const bdr of store.bad_debt_recoveries) {
    if (dateFrom && bdr.recovery_date < dateFrom) continue;
    if (dateTo && bdr.recovery_date > dateTo) continue;
    const bd = bdMap.get(bdr.bad_debt_id);
    const l = bd ? loanMap.get(bd.loan_id) : undefined;
    const c = l ? clientMap.get(l.client_id) : undefined;
    const cat = l && l.parent_loan_id !== null ? 'RN' : 'LN';
    recEntries.push([c?.location || null, bdr.recovery_date, bdr.amount, cat]);
  }

  return {
    disbursements: pivotByLocation(disbEntries, period),
    loan_collections: pivotByLocationSplit(collEntries, period),
    bad_debt_recovery: pivotByLocationSplit(recEntries, period),
  };
}

export function dashboardTrends() {
  const now = new Date();
  const months: Array<{ year: number; month: number; ym: string; label: string }> = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    const y = d.getUTCFullYear();
    const m = d.getUTCMonth() + 1;
    months.push({
      year: y,
      month: m,
      ym: `${y}-${String(m).padStart(2, '0')}`,
      label: `${MONTHS_SHORT[m - 1]} ${String(y).slice(-2)}`,
    });
  }

  const loanMap = new Map(store.loans.map((l) => [l.id, l]));
  const budgetByYear = new Map<number, { disbursements: number[]; collections: number[] }>();

  return months.map((mo) => {
    let b = budgetByYear.get(mo.year);
    if (!b) {
      b = budgetModel.monthlyDisbursementsAndCollectionsBudget(mo.year);
      budgetByYear.set(mo.year, b);
    }
    const disbActual = store.disbursements
      .filter((d) => {
        if (!d.disbursement_date.startsWith(mo.ym)) return false;
        const l = loanMap.get(d.loan_id);
        return Boolean(l && l.parent_loan_id === null);
      })
      .reduce((s, d) => s + d.amount, 0);
    const collActual = store.repayments
      .filter((r) => r.payment_date.startsWith(mo.ym))
      .reduce((s, r) => s + r.amount, 0);

    return {
      label: mo.label,
      ym: mo.ym,
      disbursed: disbActual,
      collected: collActual,
      disbursed_budget: b.disbursements[mo.month - 1] || 0,
      collected_budget: b.collections[mo.month - 1] || 0,
    };
  });
}

export function consolidatedLoanStatement(searchLoanId: number) {
  const chain = rolloverModel.getRolloverChain(searchLoanId);
  const currentLoanId = chain[chain.length - 1];
  const loan = loanModel.getLoan(currentLoanId);
  if (!loan) throw new Error('Loan not found.');

  const bal = loanModel.outstandingBalance(currentLoanId);
  const schedule = loanModel.getAmortisationSchedule(currentLoanId);
  const todayStr = todayIso();

  const instAmtDue = (s: (typeof schedule)[number]) =>
    roundCents(
      (s.principal_due - s.principal_paid) +
        (s.interest_due - s.interest_paid) +
        (s.penalty_charged - s.penalty_paid)
    );

  const nextInst = schedule.find((s) => s.status !== 'Paid') || null;
  const overdueInst = schedule.filter((s) => s.status !== 'Paid' && s.due_date < todayStr);
  const arrearsAmt = overdueInst.reduce((acc, s) => acc + instAmtDue(s), 0);

  const rows: Array<{
    date: string;
    description: string;
    principal_charge: number | null;
    interest_charge: number | null;
    fee_charge: number | null;
    payment: number | null;
    balance: number | null;
    is_section_header?: boolean;
  }> = [];

  for (let idx = 0; idx < chain.length; idx++) {
    const lid = chain[idx];
    const secLoan = lid === currentLoanId ? loan : loanModel.getLoan(lid);
    if (!secLoan) continue;
    const secSchedule = lid === currentLoanId ? schedule : loanModel.getAmortisationSchedule(lid);
    const secData = loanModel.loanStatementLedger(lid);

    let runningBalance = 0;
    const disbDate = secLoan.disbursement_date || todayStr;

    if (chain.length > 1) {
      rows.push({
        date: disbDate,
        description: `=== Loan ${secLoan.loan_no} ===`,
        principal_charge: null,
        interest_charge: null,
        fee_charge: null,
        payment: null,
        balance: null,
        is_section_header: true,
      });
    }

    runningBalance += secLoan.principal;
    rows.push({
      date: disbDate,
      description: 'Loan Disbursement',
      principal_charge: secLoan.principal,
      interest_charge: null,
      fee_charge: null,
      payment: null,
      balance: runningBalance,
    });

    const totalInterest = secSchedule.reduce((s, r) => s + r.interest_due, 0);
    runningBalance += totalInterest;
    rows.push({
      date: disbDate,
      description: 'Total Interest Capitalized',
      principal_charge: null,
      interest_charge: totalInterest,
      fee_charge: null,
      payment: null,
      balance: runningBalance,
    });

    for (const r of secData.rows) {
      const descLower = r.description.toLowerCase();
      if (descLower.includes('disbursement') || (descLower.includes('interest') && !descLower.includes('penalty'))) {
        continue;
      }
      let fCharge: number | null = null;
      let paymentVal: number | null = null;
      let include = false;

      if (r.charge && (descLower.includes('penalty') || descLower.includes('fee'))) {
        fCharge = r.charge;
        runningBalance += r.charge;
        include = true;
      }
      if (r.payment) {
        paymentVal = r.payment;
        runningBalance -= r.payment;
        include = true;
      }
      if (include) {
        rows.push({
          date: r.date,
          description: r.description,
          principal_charge: null,
          interest_charge: null,
          fee_charge: fCharge,
          payment: paymentVal,
          balance: runningBalance,
        });
      }
    }

    if (idx < chain.length - 1) {
      const nextLid = chain[idx + 1];
      const ro = store.rollovers.find(
        (x) => x.original_loan_id === lid && x.new_loan_id === nextLid
      );
      const nextLoan = loanModel.getLoan(nextLid);
      if (ro && nextLoan) {
        rows.push({
          date: ro.rollover_date,
          description: `--- Rolled over into ${nextLoan.loan_no} - balance carried forward ---`,
          principal_charge: null,
          interest_charge: null,
          fee_charge: ro.outstanding_balance,
          payment: null,
          balance: null,
          is_section_header: true,
        });
      }
    }
  }

  return {
    loan,
    chain_length: chain.length,
    balance: bal,
    arrears_amount: arrearsAmt,
    overdue_installments: overdueInst.map((s) => ({
      installment_no: s.installment_no,
      due_date: s.due_date,
      amount_due: instAmtDue(s),
    })),
    next_installment: nextInst
      ? {
          installment_no: nextInst.installment_no,
          due_date: nextInst.due_date,
          amount_due: instAmtDue(nextInst),
        }
      : null,
    rows,
  };
}
