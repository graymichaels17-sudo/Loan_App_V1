import {
  store,
  SavingsProduct,
  SavingsAccount,
  SavingsTransaction,
  nextId,
  nextSequenceNumber,
  nowIso,
  todayIso,
} from '../store.js';
import { roundCents } from '../money.js';
import * as accounting from './accounting.js';

function cashAccountForMethod(method?: string | null): string {
  if (method === 'Bank Transfer' || method === 'Cheque') return '1010';
  if (method === 'Mobile Money') return '1020';
  return '1000';
}

export function listSavingsProducts(activeOnly = false): SavingsProduct[] {
  return store.savings_products
    .filter((p) => !activeOnly || p.active === 1)
    .sort((a, b) => a.id - b.id);
}

export function createSavingsProduct(data: {
  code: string;
  name: string;
  annual_interest_rate: number;
  min_balance: number;
  withdrawal_fee_pct?: number;
}): SavingsProduct {
  const code = (data.code || '').trim().toUpperCase();
  const name = (data.name || '').trim();
  if (!code || !name) throw new Error('Product code and name are required.');
  if (store.savings_products.some((p) => p.code.toUpperCase() === code)) {
    throw new Error(`Savings product '${code}' already exists.`);
  }
  const prod: SavingsProduct = {
    id: nextId('savings_products'),
    code,
    name,
    annual_interest_rate: Number(data.annual_interest_rate || 0),
    min_balance: roundCents(data.min_balance || 0),
    withdrawal_fee_pct: Number(data.withdrawal_fee_pct || 0),
    active: 1,
  };
  store.savings_products.push(prod);
  return prod;
}

export function updateSavingsProduct(id: number, updates: Partial<SavingsProduct>): SavingsProduct {
  const p = store.savings_products.find((x) => x.id === id);
  if (!p) throw new Error('Savings product not found.');
  if (updates.name !== undefined) p.name = String(updates.name).trim();
  if (updates.annual_interest_rate !== undefined) p.annual_interest_rate = Number(updates.annual_interest_rate);
  if (updates.min_balance !== undefined) p.min_balance = roundCents(updates.min_balance);
  if (updates.withdrawal_fee_pct !== undefined) p.withdrawal_fee_pct = Number(updates.withdrawal_fee_pct);
  if (updates.active !== undefined) p.active = updates.active ? 1 : 0;
  return p;
}

export function listSavingsAccounts(opts?: { status?: string; search?: string; client_id?: number }) {
  const clientMap = new Map(store.clients.map((c) => [c.id, c]));
  const prodMap = new Map(store.savings_products.map((p) => [p.id, p]));
  const s = (opts?.search || '').trim().toLowerCase();

  return store.savings_accounts
    .filter((a) => {
      if (opts?.status && a.status !== opts.status) return false;
      if (opts?.client_id && a.client_id !== opts.client_id) return false;
      if (s) {
        const c = clientMap.get(a.client_id);
        const p = prodMap.get(a.product_id);
        const hay = `${a.account_no} ${c ? `${c.first_name} ${c.last_name} ${c.client_no}` : ''} ${p?.name || ''}`.toLowerCase();
        if (!hay.includes(s)) return false;
      }
      return true;
    })
    .sort((a, b) => b.id - a.id)
    .map((a) => {
      const c = clientMap.get(a.client_id);
      const p = prodMap.get(a.product_id);
      return {
        ...a,
        client_name: c ? `${c.first_name} ${c.last_name}` : 'Unknown',
        client_no: c?.client_no || '',
        location: c?.location || '',
        product_name: p?.name || '',
        product_code: p?.code || '',
        annual_interest_rate: p?.annual_interest_rate || 0,
        min_balance: p?.min_balance || 0,
      };
    });
}

export function getSavingsAccount(accountId: number) {
  return listSavingsAccounts().find((a) => a.id === accountId);
}

export function openSavingsAccount(
  data: {
    client_id: number;
    product_id: number;
    opening_deposit?: number;
    opened_date?: string;
    method?: string;
    reference?: string | null;
    notes?: string | null;
  },
  userId: number | null = null
) {
  const client = store.clients.find((c) => c.id === data.client_id);
  if (!client) throw new Error('Client not found.');
  const prod = store.savings_products.find((p) => p.id === data.product_id);
  if (!prod) throw new Error('Savings product not found.');

  const openedDate = data.opened_date || todayIso();
  const accountNo = nextSequenceNumber(store.savings_accounts, 'account_no', 'SAV', 6);
  const acc: SavingsAccount = {
    id: nextId('savings_accounts'),
    account_no: accountNo,
    client_id: client.id,
    product_id: prod.id,
    balance: 0,
    accrued_interest: 0,
    opened_date: openedDate,
    last_interest_date: openedDate,
    status: 'Active',
    notes: data.notes ?? null,
    created_by: userId,
    created_at: nowIso(),
  };
  store.savings_accounts.push(acc);

  const openingDeposit = roundCents(data.opening_deposit || 0);
  if (openingDeposit > 0) {
    depositSavings({
      account_id: acc.id,
      amount: openingDeposit,
      tx_date: openedDate,
      method: data.method || 'Cash',
      reference: data.reference || `OPEN-${accountNo}`,
      notes: 'Opening deposit',
      user_id: userId,
    });
  }

  return getSavingsAccount(acc.id)!;
}

export function depositSavings(opts: {
  account_id: number;
  amount: number;
  tx_date?: string;
  method?: string;
  reference?: string | null;
  notes?: string | null;
  user_id?: number | null;
}) {
  const acc = store.savings_accounts.find((a) => a.id === opts.account_id);
  if (!acc) throw new Error('Savings account not found.');
  if (acc.status !== 'Active') throw new Error(`Account ${acc.account_no} is ${acc.status} and cannot accept deposits.`);
  const amount = roundCents(opts.amount);
  if (amount <= 0) throw new Error('Deposit amount must be positive.');

  const txDate = opts.tx_date || todayIso();
  const method = opts.method || 'Cash';
  acc.balance = roundCents(acc.balance + amount);

  const tx: SavingsTransaction = {
    id: nextId('savings_transactions'),
    account_id: acc.id,
    tx_type: 'Deposit',
    amount,
    balance_after: acc.balance,
    tx_date: txDate,
    method,
    reference: opts.reference ?? null,
    notes: opts.notes ?? null,
    created_by: opts.user_id ?? null,
    created_at: nowIso(),
  };
  store.savings_transactions.push(tx);

  accounting.postJournal({
    entry_date: txDate,
    description: `Client savings deposit - ${acc.account_no}`,
    lines: [
      { account: cashAccountForMethod(method), debit: amount, credit: 0 },
      { account: '2060', debit: 0, credit: amount },
    ],
    source_type: 'savings_deposit',
    source_id: tx.id,
    reference: opts.reference || `SAV-DEP-${tx.id}`,
    created_by: opts.user_id ?? null,
  });

  return { transaction: tx, account: getSavingsAccount(acc.id)! };
}

export function withdrawSavings(opts: {
  account_id: number;
  amount: number;
  tx_date?: string;
  method?: string;
  reference?: string | null;
  notes?: string | null;
  user_id?: number | null;
}) {
  const acc = store.savings_accounts.find((a) => a.id === opts.account_id);
  if (!acc) throw new Error('Savings account not found.');
  if (acc.status !== 'Active') throw new Error(`Account ${acc.account_no} is ${acc.status} and cannot process withdrawals.`);
  const amount = roundCents(opts.amount);
  if (amount <= 0) throw new Error('Withdrawal amount must be positive.');

  const prod = store.savings_products.find((p) => p.id === acc.product_id);
  const feePct = prod?.withdrawal_fee_pct || 0;
  const feeAmount = feePct > 0 ? roundCents(amount * (feePct / 100)) : 0;
  const totalDeduction = amount + feeAmount;

  if (totalDeduction > acc.balance) {
    throw new Error('Insufficient savings balance for withdrawal and applicable fee.');
  }

  const txDate = opts.tx_date || todayIso();
  const method = opts.method || 'Cash';
  acc.balance = roundCents(acc.balance - totalDeduction);

  const tx: SavingsTransaction = {
    id: nextId('savings_transactions'),
    account_id: acc.id,
    tx_type: 'Withdrawal',
    amount,
    balance_after: roundCents(acc.balance + feeAmount),
    tx_date: txDate,
    method,
    reference: opts.reference ?? null,
    notes: opts.notes ?? null,
    created_by: opts.user_id ?? null,
    created_at: nowIso(),
  };
  store.savings_transactions.push(tx);

  if (feeAmount > 0) {
    store.savings_transactions.push({
      id: nextId('savings_transactions'),
      account_id: acc.id,
      tx_type: 'Fee',
      amount: feeAmount,
      balance_after: acc.balance,
      tx_date: txDate,
      method,
      reference: opts.reference ?? null,
      notes: `Withdrawal fee (${feePct}%)`,
      created_by: opts.user_id ?? null,
      created_at: nowIso(),
    });
  }

  const lines: accounting.JournalLineInput[] = [
    { account: '2060', debit: totalDeduction, credit: 0 },
    { account: cashAccountForMethod(method), debit: 0, credit: amount },
  ];
  if (feeAmount > 0) {
    lines.push({ account: '4100', debit: 0, credit: feeAmount });
  }

  accounting.postJournal({
    entry_date: txDate,
    description: `Client savings withdrawal - ${acc.account_no}`,
    lines,
    source_type: 'savings_withdrawal',
    source_id: tx.id,
    reference: opts.reference || `SAV-WDR-${tx.id}`,
    created_by: opts.user_id ?? null,
  });

  return { transaction: tx, fee_charged: feeAmount, account: getSavingsAccount(acc.id)! };
}

export function postMonthlyInterestAll(postingDate?: string, userId: number | null = null) {
  const dt = postingDate || todayIso();
  const prodMap = new Map(store.savings_products.map((p) => [p.id, p]));
  let accountsCredited = 0;
  let totalInterest = 0;

  for (const acc of store.savings_accounts) {
    if (acc.status !== 'Active' || acc.balance <= 0) continue;
    const prod = prodMap.get(acc.product_id);
    if (!prod || prod.annual_interest_rate <= 0) continue;
    const monthlyRate = prod.annual_interest_rate / 100 / 12;
    const interestAmt = roundCents(acc.balance * monthlyRate);
    if (interestAmt <= 0) continue;

    acc.balance = roundCents(acc.balance + interestAmt);
    acc.accrued_interest = roundCents(acc.accrued_interest + interestAmt);
    acc.last_interest_date = dt;

    store.savings_transactions.push({
      id: nextId('savings_transactions'),
      account_id: acc.id,
      tx_type: 'Interest',
      amount: interestAmt,
      balance_after: acc.balance,
      tx_date: dt,
      method: 'System Accrual',
      reference: `INT-${dt.slice(0, 7)}`,
      notes: `Monthly interest @ ${prod.annual_interest_rate}% p.a.`,
      created_by: userId,
      created_at: nowIso(),
    });

    accountsCredited += 1;
    totalInterest += interestAmt;
  }

  if (totalInterest > 0) {
    accounting.postJournal({
      entry_date: dt,
      description: `Monthly savings interest capitalization (${accountsCredited} accounts)`,
      lines: [
        { account: '5200', debit: totalInterest, credit: 0 },
        { account: '2060', debit: 0, credit: totalInterest },
      ],
      source_type: 'savings_interest',
      reference: `SAV-INT-${dt.slice(0, 7)}`,
      created_by: userId,
    });
  }

  return { accounts_credited: accountsCredited, total_interest: totalInterest, posting_date: dt };
}

export function setSavingsStatus(accountId: number, status: 'Active' | 'Frozen' | 'Closed') {
  const acc = store.savings_accounts.find((a) => a.id === accountId);
  if (!acc) throw new Error('Savings account not found.');
  if (status === 'Closed' && acc.balance > 0) {
    throw new Error('Withdraw remaining balance before closing this savings account.');
  }
  acc.status = status;
  return getSavingsAccount(accountId)!;
}

export function listSavingsTransactions(accountId?: number) {
  const accMap = new Map(store.savings_accounts.map((a) => [a.id, a]));
  const clientMap = new Map(store.clients.map((c) => [c.id, c]));
  return store.savings_transactions
    .filter((t) => !accountId || t.account_id === accountId)
    .sort((a, b) => (b.tx_date !== a.tx_date ? b.tx_date.localeCompare(a.tx_date) : b.id - a.id))
    .map((t) => {
      const acc = accMap.get(t.account_id);
      const client = acc ? clientMap.get(acc.client_id) : undefined;
      return {
        ...t,
        account_no: acc?.account_no || '',
        client_name: client ? `${client.first_name} ${client.last_name}` : '',
      };
    });
}

export function savingsSummary() {
  const active = store.savings_accounts.filter((a) => a.status === 'Active');
  const totalBalance = store.savings_accounts.reduce((s, a) => s + a.balance, 0);
  const totalInterest = store.savings_accounts.reduce((s, a) => s + a.accrued_interest, 0);
  return {
    total_accounts: store.savings_accounts.length,
    active_accounts: active.length,
    total_deposits: totalBalance,
    total_interest_paid: totalInterest,
    average_balance: active.length > 0 ? roundCents(totalBalance / active.length) : 0,
  };
}
