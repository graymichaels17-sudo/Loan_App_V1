import { store, nextId, nowIso, todayIso } from '../store.js';
import { roundCents } from '../money.js';
import * as accounting from './accounting.js';

export function writeOffLoan(
  loanId: number,
  reason: string | null = null,
  dateWrittenOff?: string,
  approvedBy: number | null = null,
  outstandingBalanceFn?: (loanId: number) => { principal: number; interest: number; penalty: number; total: number }
): number {
  const loan = store.loans.find((l) => l.id === loanId);
  if (!loan) throw new Error('Loan not found.');
  if (loan.status !== 'Active') {
    throw new Error(`Only Active loans can be written off (current status=${loan.status}).`);
  }
  if (store.bad_debts.some((bd) => bd.loan_id === loanId)) {
    throw new Error('This loan has already been written off.');
  }

  let principal = 0;
  let interest = 0;
  let penalty = 0;
  if (outstandingBalanceFn) {
    const bal = outstandingBalanceFn(loanId);
    principal = roundCents(bal.principal);
    interest = roundCents(bal.interest);
    penalty = roundCents(bal.penalty);
  } else {
    const rows = store.repayment_schedule.filter((rs) => rs.loan_id === loanId);
    for (const r of rows) {
      principal += r.principal_due - r.principal_paid;
      interest += r.interest_due - r.interest_paid;
      penalty += r.penalty_charged - r.penalty_paid;
    }
    principal = roundCents(principal);
    interest = roundCents(interest);
    penalty = roundCents(penalty);
  }

  const amount = principal + interest + penalty;
  const dt = dateWrittenOff || todayIso();
  const id = nextId('bad_debts');
  const bd = {
    id,
    loan_id: loanId,
    date_written_off: dt,
    principal_written_off: principal,
    interest_written_off: interest,
    amount_written_off: amount,
    reason,
    approved_by: approvedBy,
    status: 'WrittenOff' as const,
    created_at: nowIso(),
  };
  store.bad_debts.push(bd);
  loan.status = 'BadDebt';
  accounting.postBadDebtWriteoff(bd, approvedBy);
  return id;
}

export function recordRecovery(
  badDebtId: number,
  amount: number,
  recoveryDate?: string,
  method = 'Cash',
  reference: string | null = null,
  userId: number | null = null
): number {
  const bd = store.bad_debts.find((b) => b.id === badDebtId);
  if (!bd) throw new Error('Bad debt record not found.');
  const amt = roundCents(amount);
  if (amt <= 0) throw new Error('Recovery amount must be positive.');
  const dt = recoveryDate || todayIso();
  const id = nextId('bad_debt_recoveries');
  const rec = {
    id,
    bad_debt_id: badDebtId,
    recovery_date: dt,
    amount: amt,
    method,
    reference,
    received_by: userId,
    created_at: nowIso(),
  };
  store.bad_debt_recoveries.push(rec);
  accounting.postBadDebtRecovery(rec, userId);

  const totalRecovered = store.bad_debt_recoveries
    .filter((r) => r.bad_debt_id === badDebtId)
    .reduce((s, r) => s + r.amount, 0);
  bd.status = totalRecovered >= bd.amount_written_off ? 'FullyRecovered' : 'PartiallyRecovered';
  return id;
}

export function listBadDebts(status?: string) {
  const loanMap = new Map(store.loans.map((l) => [l.id, l]));
  const clientMap = new Map(store.clients.map((c) => [c.id, c]));

  return store.bad_debts
    .filter((bd) => !status || bd.status === status)
    .sort((a, b) => b.date_written_off.localeCompare(a.date_written_off))
    .map((bd) => {
      const loan = loanMap.get(bd.loan_id);
      const client = loan ? clientMap.get(loan.client_id) : undefined;
      const totalRecovered = store.bad_debt_recoveries
        .filter((r) => r.bad_debt_id === bd.id)
        .reduce((s, r) => s + r.amount, 0);
      return {
        ...bd,
        loan_no: loan?.loan_no || '',
        first_name: client?.first_name || '',
        last_name: client?.last_name || '',
        client_no: client?.client_no || '',
        location: client?.location || '',
        contact: client?.phone || '',
        total_recovered: totalRecovered,
      };
    });
}

export function listRecoveries(badDebtId?: number) {
  const bdMap = new Map(store.bad_debts.map((b) => [b.id, b]));
  const loanMap = new Map(store.loans.map((l) => [l.id, l]));
  return store.bad_debt_recoveries
    .filter((r) => !badDebtId || r.bad_debt_id === badDebtId)
    .sort((a, b) => b.recovery_date.localeCompare(a.recovery_date))
    .map((r) => {
      const bd = bdMap.get(r.bad_debt_id);
      const loan = bd ? loanMap.get(bd.loan_id) : undefined;
      return {
        ...r,
        loan_id: bd?.loan_id || null,
        loan_no: loan?.loan_no || '',
      };
    });
}
