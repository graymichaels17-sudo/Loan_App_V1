import React, { useEffect, useState } from 'react';
import { PiggyBank, Plus, ArrowDownToLine, ArrowUpFromLine, Percent, Lock, Unlock } from 'lucide-react';
import { apiFetch, canPerm, fmtMoney, PermissionMatrix, todayStr, User } from '../lib/api';
import {
  DataTable,
  Modal,
  SearchableSelect,
  StatusBadge,
  TabBar,
  MoneyInput,
  inputCls,
  labelCls,
  SkeletonRows,
} from '../components/ui/Common';

export function SavingsView({
  user,
  perms,
  onToast,
}: {
  user: User;
  perms: PermissionMatrix;
  onToast: (type: 'success' | 'error' | 'info', msg: string) => void;
}) {
  const canEdit = canPerm(perms, user.role, 'Savings', 'edit');
  const canApprove = canPerm(perms, user.role, 'Savings', 'approve');
  const isAdmin = user.role === 'admin';

  const [tab, setTab] = useState('accounts');
  const [loading, setLoading] = useState(true);
  const [summary, setSummary] = useState<any>({});
  const [accounts, setAccounts] = useState<any[]>([]);
  const [transactions, setTransactions] = useState<any[]>([]);
  const [products, setProducts] = useState<any[]>([]);
  const [clients, setClients] = useState<any[]>([]);

  const [openModal, setOpenModal] = useState(false);
  const [openForm, setOpenForm] = useState({
    client_id: '',
    product_id: '',
    opening_deposit: '0.00',
    opened_date: todayStr(),
    method: 'Cash',
    reference: '',
    notes: '',
  });

  const [txModal, setTxModal] = useState<{ mode: 'deposit' | 'withdraw'; acc: any } | null>(null);
  const [txForm, setTxForm] = useState({
    amount: '',
    tx_date: todayStr(),
    method: 'Cash',
    reference: '',
    notes: '',
  });

  const [prodModal, setProdModal] = useState(false);
  const [prodForm, setProdForm] = useState({
    code: '',
    name: '',
    annual_interest_rate: '5.0',
    min_balance: '10.00',
    withdrawal_fee_pct: '0.0',
  });

  const [interestModal, setInterestModal] = useState(false);
  const [interestDate, setInterestDate] = useState(todayStr());

  const loadAll = async () => {
    setLoading(true);
    try {
      const [accRes, txRes, prodRes, cliRes] = await Promise.all([
        apiFetch<{ summary: any; accounts: any[] }>('/api/savings/accounts'),
        apiFetch<any[]>('/api/savings/transactions'),
        apiFetch<any[]>('/api/savings/products'),
        apiFetch<any[]>('/api/clients'),
      ]);
      setSummary(accRes.summary || {});
      setAccounts(accRes.accounts || []);
      setTransactions(txRes || []);
      setProducts(prodRes || []);
      setClients(cliRes || []);
      if (!openForm.product_id && prodRes?.length) {
        setOpenForm((f) => ({ ...f, product_id: String(prodRes[0].id) }));
      }
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to load savings module');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const handleOpenAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/api/savings/accounts', {
        method: 'POST',
        json: {
          ...openForm,
          client_id: Number(openForm.client_id),
          product_id: Number(openForm.product_id),
        },
      });
      setOpenModal(false);
      setOpenForm({
        client_id: '',
        product_id: products[0]?.id ? String(products[0].id) : '',
        opening_deposit: '0.00',
        opened_date: todayStr(),
        method: 'Cash',
        reference: '',
        notes: '',
      });
      onToast('success', 'Savings account opened.');
      loadAll();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to open savings account');
    }
  };

  const handleTxSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!txModal) return;
    try {
      const endpoint =
        txModal.mode === 'deposit'
          ? `/api/savings/accounts/${txModal.acc.id}/deposit`
          : `/api/savings/accounts/${txModal.acc.id}/withdraw`;
      await apiFetch(endpoint, { method: 'POST', json: txForm });
      setTxModal(null);
      setTxForm({ amount: '', tx_date: todayStr(), method: 'Cash', reference: '', notes: '' });
      onToast('success', txModal.mode === 'deposit' ? 'Deposit recorded.' : 'Withdrawal processed.');
      loadAll();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Transaction failed');
    }
  };

  const handleToggleStatus = async (acc: any) => {
    const nextStatus = acc.status === 'Active' ? 'Frozen' : 'Active';
    try {
      await apiFetch(`/api/savings/accounts/${acc.id}/status`, {
        method: 'POST',
        json: { status: nextStatus },
      });
      onToast('success', `Account ${acc.account_no} is now ${nextStatus}.`);
      loadAll();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to change status');
    }
  };

  const handlePostInterest = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await apiFetch<{ accounts_credited: number; total_interest: number }>(
        '/api/savings/post-interest',
        { method: 'POST', json: { posting_date: interestDate } }
      );
      setInterestModal(false);
      onToast(
        'success',
        `Credited ${fmtMoney(res.total_interest)} interest across ${res.accounts_credited} accounts.`
      );
      loadAll();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to post interest');
    }
  };

  const handleCreateProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/api/savings/products', { method: 'POST', json: prodForm });
      setProdModal(false);
      setProdForm({
        code: '',
        name: '',
        annual_interest_rate: '5.0',
        min_balance: '10.00',
        withdrawal_fee_pct: '0.0',
      });
      onToast('success', 'Savings product created.');
      loadAll();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to create product');
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <PiggyBank className="w-5 h-5 text-blue-600 dark:text-[#38BDF8]" /> Savings &amp; Client Deposits
          </h1>
          <p className="text-xs text-slate-500 dark:text-[#8DA6C4] mt-0.5">
            Client deposit mobilization, term deposits, compulsory loan collateral savings, and GL interest accrual
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canApprove && (
            <button
              onClick={() => setInterestModal(true)}
              className="flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg bg-white dark:bg-[#0E1C2E] border border-slate-300 dark:border-[#1E3552] text-slate-700 dark:text-[#E6EEF8] hover:bg-slate-50 dark:hover:bg-[#14263D] whitespace-nowrap shrink-0"
            >
              <Percent className="w-3.5 h-3.5 text-emerald-500" /> Post Monthly Interest
            </button>
          )}
          {canEdit && (
            <button
              onClick={() => setOpenModal(true)}
              className="flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" /> Open Account
            </button>
          )}
        </div>
      </div>

      {/* KPI Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white dark:bg-[#0E1C2E] border border-slate-200 dark:border-[#1E3552] rounded-xl p-4">
          <div className="text-xs font-medium text-slate-500 dark:text-[#8DA6C4]">Total Client Deposits</div>
          <div className="text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-white mt-1">
            {fmtMoney(summary.total_deposits || 0)}
          </div>
          <div className="text-[11px] text-emerald-600 dark:text-emerald-400 mt-0.5">GL Control 2060</div>
        </div>
        <div className="bg-white dark:bg-[#0E1C2E] border border-slate-200 dark:border-[#1E3552] rounded-xl p-4">
          <div className="text-xs font-medium text-slate-500 dark:text-[#8DA6C4]">Active Accounts</div>
          <div className="text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-white mt-1">
            {summary.active_accounts || 0} / {summary.total_accounts || 0}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-[#8DA6C4] mt-0.5">Active deposit holders</div>
        </div>
        <div className="bg-white dark:bg-[#0E1C2E] border border-slate-200 dark:border-[#1E3552] rounded-xl p-4">
          <div className="text-xs font-medium text-slate-500 dark:text-[#8DA6C4]">Average Account Balance</div>
          <div className="text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-white mt-1">
            {fmtMoney(summary.average_balance || 0)}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-[#8DA6C4] mt-0.5">Per active account</div>
        </div>
        <div className="bg-white dark:bg-[#0E1C2E] border border-slate-200 dark:border-[#1E3552] rounded-xl p-4">
          <div className="text-xs font-medium text-slate-500 dark:text-[#8DA6C4]">Interest Capitalized</div>
          <div className="text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-white mt-1">
            {fmtMoney(summary.total_interest_paid || 0)}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-[#8DA6C4] mt-0.5">Posted to GL 5200</div>
        </div>
      </div>

      <TabBar
        tabs={[
          { id: 'accounts', label: 'Savings Accounts', badge: accounts.length },
          { id: 'transactions', label: 'Transaction Ledger' },
          { id: 'products', label: 'Deposit Products' },
        ]}
        active={tab}
        onChange={setTab}
      />

      {loading ? (
        <SkeletonRows rows={5} />
      ) : (
        <>
          {tab === 'accounts' && (
            <DataTable<any>
              rows={accounts}
              rowKey={(r) => r.id}
              searchPlaceholder="Search by account #, client name, or product..."
              exportName="savings_accounts"
              columns={[
                { key: 'account_no', label: 'Account #' },
                { key: 'client_name', label: 'Client' },
                { key: 'location', label: 'Branch' },
                { key: 'product_name', label: 'Product' },
                {
                  key: 'annual_interest_rate',
                  label: 'Rate p.a.',
                  align: 'right',
                  render: (r) => `${r.annual_interest_rate}%`,
                },
                {
                  key: 'balance',
                  label: 'Balance',
                  align: 'right',
                  render: (r) => fmtMoney(r.balance),
                  csvValue: (r) => (r.balance / 100).toFixed(2),
                },
                {
                  key: 'accrued_interest',
                  label: 'Interest Earned',
                  align: 'right',
                  render: (r) => fmtMoney(r.accrued_interest),
                  csvValue: (r) => (r.accrued_interest / 100).toFixed(2),
                },
                { key: 'opened_date', label: 'Opened' },
                {
                  key: 'status',
                  label: 'Status',
                  render: (r) => <StatusBadge status={r.status} />,
                },
              ]}
              renderActions={
                canEdit
                  ? (r) => (
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          onClick={() => {
                            setTxForm({
                              amount: '',
                              tx_date: todayStr(),
                              method: 'Cash',
                              reference: '',
                              notes: '',
                            });
                            setTxModal({ mode: 'deposit', acc: r });
                          }}
                          disabled={r.status !== 'Active'}
                          className="inline-flex items-center gap-1 px-2 py-1 text-xs font-semibold rounded bg-emerald-600/10 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-600/20 disabled:opacity-40"
                        >
                          <ArrowDownToLine className="w-3 h-3" /> Deposit
                        </button>
                        <button
                          onClick={() => {
                            setTxForm({
                              amount: '',
                              tx_date: todayStr(),
                              method: 'Cash',
                              reference: '',
                              notes: '',
                            });
                            setTxModal({ mode: 'withdraw', acc: r });
                          }}
                          disabled={r.status !== 'Active' || r.balance <= 0}
                          className="inline-flex items-center gap-1 px-2 py-1 text-xs font-semibold rounded bg-amber-600/10 text-amber-700 dark:text-amber-400 hover:bg-amber-600/20 disabled:opacity-40"
                        >
                          <ArrowUpFromLine className="w-3 h-3" /> Withdraw
                        </button>
                        {canApprove && r.status !== 'Closed' && (
                          <button
                            onClick={() => handleToggleStatus(r)}
                            title={r.status === 'Active' ? 'Freeze account' : 'Unfreeze account'}
                            className="p-1.5 rounded text-slate-500 hover:text-slate-900 dark:text-[#8DA6C4] dark:hover:text-white hover:bg-slate-100 dark:hover:bg-[#14263D]"
                          >
                            {r.status === 'Active' ? (
                              <Lock className="w-3.5 h-3.5" />
                            ) : (
                              <Unlock className="w-3.5 h-3.5" />
                            )}
                          </button>
                        )}
                      </div>
                    )
                  : undefined
              }
            />
          )}

          {tab === 'transactions' && (
            <DataTable<any>
              rows={transactions}
              rowKey={(r) => r.id}
              searchPlaceholder="Search transactions by account #, client, reference..."
              exportName="savings_transactions"
              columns={[
                { key: 'tx_date', label: 'Date' },
                { key: 'account_no', label: 'Account #' },
                { key: 'client_name', label: 'Client' },
                {
                  key: 'tx_type',
                  label: 'Type',
                  render: (r) => <StatusBadge status={r.tx_type} />,
                },
                {
                  key: 'amount',
                  label: 'Amount',
                  align: 'right',
                  render: (r) => fmtMoney(r.amount),
                  csvValue: (r) => (r.amount / 100).toFixed(2),
                },
                {
                  key: 'balance_after',
                  label: 'Balance After',
                  align: 'right',
                  render: (r) => fmtMoney(r.balance_after),
                  csvValue: (r) => (r.balance_after / 100).toFixed(2),
                },
                { key: 'method', label: 'Method' },
                { key: 'reference', label: 'Reference' },
                { key: 'notes', label: 'Notes' },
              ]}
            />
          )}

          {tab === 'products' && (
            <div className="space-y-3">
              {isAdmin && (
                <div className="flex justify-end">
                  <button
                    onClick={() => setProdModal(true)}
                    className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white"
                  >
                    <Plus className="w-3.5 h-3.5" /> New Savings Product
                  </button>
                </div>
              )}
              <DataTable<any>
                rows={products}
                rowKey={(r) => r.id}
                columns={[
                  { key: 'code', label: 'Code' },
                  { key: 'name', label: 'Product Name' },
                  {
                    key: 'annual_interest_rate',
                    label: 'Annual Rate',
                    align: 'right',
                    render: (r) => `${r.annual_interest_rate}%`,
                  },
                  {
                    key: 'min_balance',
                    label: 'Min Balance',
                    align: 'right',
                    render: (r) => fmtMoney(r.min_balance),
                  },
                  {
                    key: 'withdrawal_fee_pct',
                    label: 'Withdrawal Fee',
                    align: 'right',
                    render: (r) => `${r.withdrawal_fee_pct}%`,
                  },
                  {
                    key: 'active',
                    label: 'Status',
                    render: (r) => <StatusBadge status={r.active ? 'Active' : 'Inactive'} />,
                  },
                ]}
              />
            </div>
          )}
        </>
      )}

      {/* Open Savings Account Modal */}
      <Modal open={openModal} title="Open Client Savings Account" onClose={() => setOpenModal(false)}>
        <form onSubmit={handleOpenAccount} className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>Client *</label>
              <SearchableSelect
                options={clients.map((c) => ({
                  value: c.id,
                  label: `${c.first_name} ${c.last_name}`,
                  sub: `${c.client_no} · ${c.location || ''}`,
                }))}
                value={openForm.client_id}
                onChange={(v) => setOpenForm({ ...openForm, client_id: v })}
                placeholder="Search client..."
              />
            </div>
            <div>
              <label className={labelCls}>Savings Product *</label>
              <select
                value={openForm.product_id}
                onChange={(e) => setOpenForm({ ...openForm, product_id: e.target.value })}
                className={inputCls}
                required
              >
                {products.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.annual_interest_rate}% p.a.)
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Opening Deposit</label>
              <MoneyInput
                value={openForm.opening_deposit}
                onChange={(v) => setOpenForm({ ...openForm, opening_deposit: v })}
              />
            </div>
            <div>
              <label className={labelCls}>Opened Date</label>
              <input
                type="date"
                value={openForm.opened_date}
                onChange={(e) => setOpenForm({ ...openForm, opened_date: e.target.value })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Payment Channel</label>
              <select
                value={openForm.method}
                onChange={(e) => setOpenForm({ ...openForm, method: e.target.value })}
                className={inputCls}
              >
                <option value="Cash">Cash (1000)</option>
                <option value="Bank Transfer">Bank Transfer (1010)</option>
                <option value="Mobile Money">Mobile Money (1020)</option>
              </select>
            </div>
            <div>
              <label className={labelCls}>Reference</label>
              <input
                type="text"
                value={openForm.reference}
                onChange={(e) => setOpenForm({ ...openForm, reference: e.target.value })}
                className={inputCls}
                placeholder="Receipt / slip ref"
              />
            </div>
          </div>
          <div>
            <label className={labelCls}>Notes</label>
            <input
              type="text"
              value={openForm.notes}
              onChange={(e) => setOpenForm({ ...openForm, notes: e.target.value })}
              className={inputCls}
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setOpenModal(false)}
              className="px-4 py-2 text-sm rounded-lg bg-slate-100 text-slate-700 dark:bg-[#14263D] dark:text-[#CBD5E1]"
            >
              Cancel
            </button>
            <button type="submit" className="px-4 py-2 text-sm font-semibold rounded-lg bg-blue-600 text-white">
              Open Savings Account
            </button>
          </div>
        </form>
      </Modal>

      {/* Deposit / Withdraw Modal */}
      <Modal
        open={Boolean(txModal)}
        title={
          txModal
            ? `${txModal.mode === 'deposit' ? 'Deposit to' : 'Withdraw from'} ${txModal.acc.account_no}`
            : ''
        }
        onClose={() => setTxModal(null)}
        widthClass="max-w-md"
      >
        {txModal && (
          <form onSubmit={handleTxSubmit} className="space-y-4">
            <div className="p-3 rounded-lg bg-slate-50 dark:bg-[#09131F] border border-slate-200 dark:border-[#1E3552] flex items-center justify-between text-xs">
              <div>
                <div className="font-semibold text-slate-900 dark:text-white">{txModal.acc.client_name}</div>
                <div className="text-slate-500 dark:text-[#8DA6C4]">{txModal.acc.product_name}</div>
              </div>
              <div className="text-right">
                <div className="text-slate-500 dark:text-[#8DA6C4]">Current Balance</div>
                <div className="font-mono font-bold text-sm text-slate-900 dark:text-white">
                  {fmtMoney(txModal.acc.balance)}
                </div>
              </div>
            </div>
            <div>
              <label className={labelCls}>Amount *</label>
              <MoneyInput
                value={txForm.amount}
                onChange={(v) => setTxForm({ ...txForm, amount: v })}
                placeholder="0.00"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Transaction Date</label>
                <input
                  type="date"
                  value={txForm.tx_date}
                  onChange={(e) => setTxForm({ ...txForm, tx_date: e.target.value })}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Channel</label>
                <select
                  value={txForm.method}
                  onChange={(e) => setTxForm({ ...txForm, method: e.target.value })}
                  className={inputCls}
                >
                  <option value="Cash">Cash (1000)</option>
                  <option value="Bank Transfer">Bank Transfer (1010)</option>
                  <option value="Mobile Money">Mobile Money (1020)</option>
                </select>
              </div>
            </div>
            <div>
              <label className={labelCls}>Reference</label>
              <input
                type="text"
                value={txForm.reference}
                onChange={(e) => setTxForm({ ...txForm, reference: e.target.value })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Notes</label>
              <input
                type="text"
                value={txForm.notes}
                onChange={(e) => setTxForm({ ...txForm, notes: e.target.value })}
                className={inputCls}
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setTxModal(null)}
                className="px-4 py-2 text-sm rounded-lg bg-slate-100 text-slate-700 dark:bg-[#14263D] dark:text-[#CBD5E1]"
              >
                Cancel
              </button>
              <button
                type="submit"
                className={`px-4 py-2 text-sm font-semibold rounded-lg text-white ${
                  txModal.mode === 'deposit' ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-amber-600 hover:bg-amber-700'
                }`}
              >
                {txModal.mode === 'deposit' ? 'Post Deposit' : 'Process Withdrawal'}
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* Post Monthly Interest Modal */}
      <Modal
        open={interestModal}
        title="Post Monthly Savings Interest"
        onClose={() => setInterestModal(false)}
        widthClass="max-w-md"
      >
        <form onSubmit={handlePostInterest} className="space-y-4">
          <p className="text-xs text-slate-600 dark:text-[#8DA6C4]">
            Credits 1/12th of the annual product rate to every active savings account with a positive balance and posts a double-entry accrual journal (Dr 5200 Savings Interest Expense / Cr 2060 Client Savings Deposits).
          </p>
          <div>
            <label className={labelCls}>Posting Date</label>
            <input
              type="date"
              value={interestDate}
              onChange={(e) => setInterestDate(e.target.value)}
              className={inputCls}
              required
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setInterestModal(false)}
              className="px-4 py-2 text-sm rounded-lg bg-slate-100 text-slate-700 dark:bg-[#14263D] dark:text-[#CBD5E1]"
            >
              Cancel
            </button>
            <button type="submit" className="px-4 py-2 text-sm font-semibold rounded-lg bg-emerald-600 text-white">
              Capitalize Interest
            </button>
          </div>
        </form>
      </Modal>

      {/* Create Product Modal */}
      <Modal
        open={prodModal}
        title="New Savings Product"
        onClose={() => setProdModal(false)}
        widthClass="max-w-md"
      >
        <form onSubmit={handleCreateProduct} className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelCls}>Product Code *</label>
              <input
                type="text"
                value={prodForm.code}
                onChange={(e) => setProdForm({ ...prodForm, code: e.target.value })}
                className={inputCls}
                placeholder="SAV-VIP"
                required
              />
            </div>
            <div>
              <label className={labelCls}>Annual Rate (%) *</label>
              <input
                type="number"
                step="0.1"
                value={prodForm.annual_interest_rate}
                onChange={(e) => setProdForm({ ...prodForm, annual_interest_rate: e.target.value })}
                className={inputCls}
                required
              />
            </div>
          </div>
          <div>
            <label className={labelCls}>Product Name *</label>
            <input
              type="text"
              value={prodForm.name}
              onChange={(e) => setProdForm({ ...prodForm, name: e.target.value })}
              className={inputCls}
              placeholder="High-Yield Notice Savings"
              required
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelCls}>Minimum Balance</label>
              <MoneyInput
                value={prodForm.min_balance}
                onChange={(v) => setProdForm({ ...prodForm, min_balance: v })}
              />
            </div>
            <div>
              <label className={labelCls}>Withdrawal Fee (%)</label>
              <input
                type="number"
                step="0.1"
                value={prodForm.withdrawal_fee_pct}
                onChange={(e) => setProdForm({ ...prodForm, withdrawal_fee_pct: e.target.value })}
                className={inputCls}
              />
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setProdModal(false)}
              className="px-4 py-2 text-sm rounded-lg bg-slate-100 text-slate-700 dark:bg-[#14263D] dark:text-[#CBD5E1]"
            >
              Cancel
            </button>
            <button type="submit" className="px-4 py-2 text-sm font-semibold rounded-lg bg-blue-600 text-white">
              Create Product
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
