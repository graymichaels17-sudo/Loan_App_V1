import {
  store,
  BankStatementLine,
  FundingFacility,
  FundingTransaction,
  nextId,
  nextSequenceNumber,
  nowIso,
  todayIso,
} from '../store.js';
import { roundCents } from '../money.js';
import * as accounting from './accounting.js';

export const TREASURY_ACCOUNT_CODES = ['1000', '1010', '1020', '1030'] as const;

export function listTreasuryAccounts() {
  const accounts = store.accounts.filter((a) =>
    TREASURY_ACCOUNT_CODES.includes(a.code as (typeof TREASURY_ACCOUNT_CODES)[number])
  );
  return accounts.map((acc) => {
    const ledger = accounting.accountLedger(acc.code);
    const unreconciled = store.bank_statement_lines.filter(
      (b) => b.account_code === acc.code && !b.reconciled
    ).length;
    return {
      ...acc,
      balance: ledger.closing_balance,
      tx_count: ledger.rows.length,
      unreconciled_lines: unreconciled,
    };
  });
}

export function transferFunds(
  opts: {
    from_account: string;
    to_account: string;
    amount: number;
    transfer_date?: string;
    reference?: string | null;
    description?: string | null;
  },
  userId: number | null = null
) {
  if (opts.from_account === opts.to_account) {
    throw new Error('Source and destination accounts must be different.');
  }
  const amount = roundCents(opts.amount);
  if (amount <= 0) throw new Error('Transfer amount must be positive.');
  const fromAcc = accounting.resolveAccount(opts.from_account);
  const toAcc = accounting.resolveAccount(opts.to_account);
  const dt = opts.transfer_date || todayIso();

  const journalId = accounting.postJournal({
    entry_date: dt,
    description:
      opts.description || `Treasury transfer: ${fromAcc.code} (${fromAcc.name}) -> ${toAcc.code} (${toAcc.name})`,
    lines: [
      { account: toAcc.code, debit: amount, credit: 0 },
      { account: fromAcc.code, debit: 0, credit: amount },
    ],
    source_type: 'treasury_transfer',
    reference: opts.reference || `TRF-${dt.replace(/-/g, '')}`,
    created_by: userId,
  });

  return { journal_id: journalId };
}

export function listBankStatements(accountCode?: string) {
  const jeMap = new Map(store.journal_entries.map((j) => [j.id, j]));
  return store.bank_statement_lines
    .filter((b) => !accountCode || b.account_code === accountCode)
    .sort((a, b) => (b.tx_date !== a.tx_date ? b.tx_date.localeCompare(a.tx_date) : b.id - a.id))
    .map((b) => {
      const je = b.matched_journal_entry_id ? jeMap.get(b.matched_journal_entry_id) : undefined;
      return {
        ...b,
        matched_reference: je?.reference || null,
        matched_description: je?.description || null,
      };
    });
}

export function addBankStatementLine(
  opts: {
    account_code: string;
    tx_date: string;
    description: string;
    reference?: string | null;
    amount: number;
    direction: 'inflow' | 'outflow';
  },
  userId: number | null = null
) {
  const amt = roundCents(opts.amount);
  if (amt <= 0) throw new Error('Statement line amount must be positive.');
  accounting.resolveAccount(opts.account_code);
  const line: BankStatementLine = {
    id: nextId('bank_statement_lines'),
    account_code: opts.account_code,
    tx_date: opts.tx_date || todayIso(),
    description: (opts.description || '').trim() || 'Bank statement item',
    reference: opts.reference ?? null,
    amount: amt,
    direction: opts.direction,
    reconciled: 0,
    matched_journal_entry_id: null,
    matched_at: null,
    created_by: userId,
    created_at: nowIso(),
  };
  store.bank_statement_lines.push(line);
  return line;
}

export function autoReconcile(accountCode?: string) {
  const matchedIds = new Set(
    store.bank_statement_lines
      .filter((b) => b.reconciled === 1 && b.matched_journal_entry_id !== null)
      .map((b) => b.matched_journal_entry_id!)
  );

  let matchedCount = 0;
  const targets = store.bank_statement_lines.filter(
    (b) => b.reconciled === 0 && (!accountCode || b.account_code === accountCode)
  );

  for (const stmt of targets) {
    const ledger = accounting.accountLedger(stmt.account_code);
    const candidate = ledger.rows.find((row) => {
      if (matchedIds.has(row.journal_id)) return false;
      const amtMatches =
        stmt.direction === 'inflow' ? row.debit === stmt.amount : row.credit === stmt.amount;
      if (!amtMatches) return false;
      const d1 = new Date(`${stmt.tx_date}T00:00:00Z`).getTime();
      const d2 = new Date(`${row.entry_date}T00:00:00Z`).getTime();
      return Math.abs(d1 - d2) <= 3 * 86400000;
    });
    if (candidate) {
      stmt.reconciled = 1;
      stmt.matched_journal_entry_id = candidate.journal_id;
      stmt.matched_at = nowIso();
      matchedIds.add(candidate.journal_id);
      matchedCount += 1;
    }
  }

  return { matched_count: matchedCount };
}

export function manualMatchStatementLine(lineId: number, journalEntryId: number | null) {
  const line = store.bank_statement_lines.find((b) => b.id === lineId);
  if (!line) throw new Error('Statement line not found.');
  if (journalEntryId === null) {
    line.reconciled = 0;
    line.matched_journal_entry_id = null;
    line.matched_at = null;
  } else {
    const je = store.journal_entries.find((j) => j.id === journalEntryId);
    if (!je) throw new Error('Journal entry not found.');
    line.reconciled = 1;
    line.matched_journal_entry_id = journalEntryId;
    line.matched_at = nowIso();
  }
  return line;
}

export function listFundingFacilities() {
  return [...store.funding_facilities]
    .sort((a, b) => b.id - a.id)
    .map((f) => ({
      ...f,
      outstanding_principal: roundCents(f.drawn_amount - f.repaid_principal),
      available_to_draw: Math.max(0, roundCents(f.committed_amount - f.drawn_amount)),
    }));
}

export function createFundingFacility(
  data: {
    lender_name: string;
    facility_type: FundingFacility['facility_type'];
    committed_amount: number;
    initial_drawdown?: number;
    interest_rate?: number;
    start_date?: string;
    maturity_date?: string | null;
    target_account_code?: string;
    notes?: string | null;
  },
  userId: number | null = null
) {
  const lender = (data.lender_name || '').trim();
  if (!lender) throw new Error('Lender / investor name is required.');
  const committed = roundCents(data.committed_amount);
  if (committed <= 0) throw new Error('Committed amount must be positive.');

  const facNo = nextSequenceNumber(store.funding_facilities, 'facility_no', 'FND', 5);
  const startDate = data.start_date || todayIso();
  const targetAcc = data.target_account_code || '1010';
  accounting.resolveAccount(targetAcc);

  const fac: FundingFacility = {
    id: nextId('funding_facilities'),
    facility_no: facNo,
    lender_name: lender,
    facility_type: data.facility_type || 'Term Loan',
    committed_amount: committed,
    drawn_amount: 0,
    repaid_principal: 0,
    interest_rate: Number(data.interest_rate || 0),
    start_date: startDate,
    maturity_date: data.maturity_date ?? null,
    target_account_code: targetAcc,
    status: 'Active',
    notes: data.notes ?? null,
    created_by: userId,
    created_at: nowIso(),
  };
  store.funding_facilities.push(fac);

  const initialDraw = roundCents(data.initial_drawdown || 0);
  if (initialDraw > 0) {
    drawdownFacility(
      fac.id,
      {
        amount: initialDraw,
        tx_date: startDate,
        account_code: targetAcc,
        reference: `DRAW-${facNo}`,
        notes: 'Initial drawdown / capital injection',
      },
      userId
    );
  }

  return listFundingFacilities().find((f) => f.id === fac.id)!;
}

export function drawdownFacility(
  facilityId: number,
  opts: { amount: number; tx_date?: string; account_code?: string; reference?: string; notes?: string },
  userId: number | null = null
) {
  const fac = store.funding_facilities.find((f) => f.id === facilityId);
  if (!fac) throw new Error('Funding facility not found.');
  const amount = roundCents(opts.amount);
  if (amount <= 0) throw new Error('Drawdown amount must be positive.');
  if (fac.drawn_amount + amount > fac.committed_amount) {
    throw new Error('Drawdown exceeds committed facility limit.');
  }
  const dt = opts.tx_date || todayIso();
  const accCode = opts.account_code || fac.target_account_code || '1010';
  const creditAcc = fac.facility_type === 'Equity Injection' ? '3000' : '2200';
  const txType: FundingTransaction['tx_type'] =
    fac.facility_type === 'Equity Injection' ? 'EquityInjection' : 'Drawdown';

  fac.drawn_amount = roundCents(fac.drawn_amount + amount);

  const tx: FundingTransaction = {
    id: nextId('funding_transactions'),
    facility_id: fac.id,
    tx_type: txType,
    principal_amount: amount,
    interest_amount: 0,
    tx_date: dt,
    account_code: accCode,
    reference: opts.reference ?? null,
    notes: opts.notes ?? null,
    created_by: userId,
    created_at: nowIso(),
  };
  store.funding_transactions.push(tx);

  accounting.postJournal({
    entry_date: dt,
    description: `${fac.facility_type} receipt - ${fac.facility_no} (${fac.lender_name})`,
    lines: [
      { account: accCode, debit: amount, credit: 0 },
      { account: creditAcc, debit: 0, credit: amount },
    ],
    source_type: 'funding_drawdown',
    source_id: tx.id,
    reference: opts.reference || fac.facility_no,
    created_by: userId,
  });

  return listFundingFacilities().find((f) => f.id === fac.id)!;
}

export function repayFacility(
  facilityId: number,
  opts: {
    principal_amount: number;
    interest_amount?: number;
    tx_date?: string;
    account_code?: string;
    reference?: string;
    notes?: string;
  },
  userId: number | null = null
) {
  const fac = store.funding_facilities.find((f) => f.id === facilityId);
  if (!fac) throw new Error('Funding facility not found.');
  if (fac.facility_type === 'Equity Injection') {
    throw new Error('Equity injections cannot be repaid as debt.');
  }
  const prin = roundCents(opts.principal_amount || 0);
  const intr = roundCents(opts.interest_amount || 0);
  const total = roundCents(prin + intr);
  if (total <= 0) throw new Error('Repayment amount must be positive.');

  const outstanding = roundCents(fac.drawn_amount - fac.repaid_principal);
  if (prin > outstanding) {
    throw new Error('Principal repayment exceeds outstanding facility debt.');
  }

  const dt = opts.tx_date || todayIso();
  const accCode = opts.account_code || fac.target_account_code || '1010';
  fac.repaid_principal = roundCents(fac.repaid_principal + prin);
  if (fac.repaid_principal >= fac.drawn_amount && fac.drawn_amount >= fac.committed_amount) {
    fac.status = 'Repaid';
  }

  const tx: FundingTransaction = {
    id: nextId('funding_transactions'),
    facility_id: fac.id,
    tx_type: 'Repayment',
    principal_amount: prin,
    interest_amount: intr,
    tx_date: dt,
    account_code: accCode,
    reference: opts.reference ?? null,
    notes: opts.notes ?? null,
    created_by: userId,
    created_at: nowIso(),
  };
  store.funding_transactions.push(tx);

  const lines: accounting.JournalLineInput[] = [];
  if (prin > 0) lines.push({ account: '2200', debit: prin, credit: 0 });
  if (intr > 0) lines.push({ account: '5210', debit: intr, credit: 0 });
  lines.push({ account: accCode, debit: 0, credit: total });

  accounting.postJournal({
    entry_date: dt,
    description: `Facility debt service - ${fac.facility_no} (${fac.lender_name})`,
    lines,
    source_type: 'funding_repayment',
    source_id: tx.id,
    reference: opts.reference || `REP-${fac.facility_no}`,
    created_by: userId,
  });

  return listFundingFacilities().find((f) => f.id === fac.id)!;
}
