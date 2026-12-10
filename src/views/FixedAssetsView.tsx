import React, { useEffect, useState } from 'react';
import { Building2, Plus, Calculator, Trash2 } from 'lucide-react';
import { apiFetch, canPerm, fmtMoney, PermissionMatrix, todayStr, User } from '../lib/api';
import {
  DataTable,
  Modal,
  MoneyInput,
  SkeletonRows,
  StatusBadge,
  TabBar,
  inputCls,
  labelCls,
} from '../components/ui/Common';

export function FixedAssetsView({
  user,
  perms,
  onToast,
}: {
  user: User;
  perms: PermissionMatrix;
  onToast: (type: 'success' | 'error' | 'info', msg: string) => void;
}) {
  const canEdit = canPerm(perms, user.role, 'Fixed Assets', 'edit');
  const canApprove = canPerm(perms, user.role, 'Fixed Assets', 'approve');

  const [tab, setTab] = useState('register');
  const [loading, setLoading] = useState(true);
  const [summary, setSummary] = useState<any>({});
  const [assets, setAssets] = useState<any[]>([]);
  const [runs, setRuns] = useState<any[]>([]);
  const [locations, setLocations] = useState<any[]>([]);

  const [addModal, setAddModal] = useState(false);
  const [form, setForm] = useState({
    name: '',
    category: 'IT Equipment',
    purchase_date: todayStr(),
    purchase_cost: '',
    salvage_value: '0.00',
    useful_life_months: '36',
    depreciation_method: 'straight_line',
    funding_account: '1010',
    location: '',
    serial_no: '',
    notes: '',
  });

  const [deprModal, setDeprModal] = useState(false);
  const [deprForm, setDeprForm] = useState({
    period_ym: todayStr().slice(0, 7),
    run_date: todayStr(),
  });

  const [disposeTarget, setDisposeTarget] = useState<any>(null);
  const [disposeForm, setDisposeForm] = useState({
    disposal_date: todayStr(),
    proceeds: '0.00',
    target_account: '1010',
    notes: '',
  });

  const loadAll = async () => {
    setLoading(true);
    try {
      const [res, locs] = await Promise.all([
        apiFetch<{ summary: any; assets: any[]; runs: any[] }>('/api/assets'),
        apiFetch<any[]>('/api/settings/locations?active_only=true'),
      ]);
      setSummary(res.summary || {});
      setAssets(res.assets || []);
      setRuns(res.runs || []);
      setLocations(locs || []);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to load fixed assets');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/api/assets', { method: 'POST', json: form });
      setAddModal(false);
      setForm({
        name: '',
        category: 'IT Equipment',
        purchase_date: todayStr(),
        purchase_cost: '',
        salvage_value: '0.00',
        useful_life_months: '36',
        depreciation_method: 'straight_line',
        funding_account: '1010',
        location: '',
        serial_no: '',
        notes: '',
      });
      onToast('success', 'Asset registered and capitalized to GL 1500.');
      loadAll();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to register asset');
    }
  };

  const handleRunDepr = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const run = await apiFetch<any>('/api/assets/depreciate', {
        method: 'POST',
        json: deprForm,
      });
      setDeprModal(false);
      onToast(
        'success',
        `Posted ${fmtMoney(run.total_amount)} depreciation across ${run.asset_count} assets.`
      );
      loadAll();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Depreciation run failed');
    }
  };

  const handleDispose = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!disposeTarget) return;
    try {
      await apiFetch(`/api/assets/${disposeTarget.id}/dispose`, {
        method: 'POST',
        json: disposeForm,
      });
      setDisposeTarget(null);
      onToast('success', 'Asset disposed and gain/loss posted to general ledger.');
      loadAll();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Disposal failed');
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Building2 className="w-5 h-5 text-blue-600 dark:text-[#38BDF8]" /> Fixed Assets &amp; Depreciation
          </h1>
          <p className="text-xs text-slate-500 dark:text-[#8DA6C4] mt-0.5">
            Institutional PPE register, straight-line &amp; declining-balance depreciation schedules, and asset disposals
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canApprove && (
            <button
              onClick={() => setDeprModal(true)}
              className="flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg bg-white dark:bg-[#0E1C2E] border border-slate-300 dark:border-[#1E3552] text-slate-700 dark:text-[#E6EEF8] hover:bg-slate-50 dark:hover:bg-[#14263D] whitespace-nowrap shrink-0"
            >
              <Calculator className="w-3.5 h-3.5 text-amber-500" /> Run Monthly Depreciation
            </button>
          )}
          {canEdit && (
            <button
              onClick={() => setAddModal(true)}
              className="flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" /> Register Asset
            </button>
          )}
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white dark:bg-[#0E1C2E] border border-slate-200 dark:border-[#1E3552] rounded-xl p-4">
          <div className="text-xs font-medium text-slate-500 dark:text-[#8DA6C4]">Gross Asset Cost (GL 1500)</div>
          <div className="text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-white mt-1">
            {fmtMoney(summary.gross_cost || 0)}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-[#8DA6C4] mt-0.5">
            {summary.active_assets || 0} active fixed assets
          </div>
        </div>
        <div className="bg-white dark:bg-[#0E1C2E] border border-slate-200 dark:border-[#1E3552] rounded-xl p-4">
          <div className="text-xs font-medium text-slate-500 dark:text-[#8DA6C4]">Accumulated Depreciation (1590)</div>
          <div className="text-xl font-bold font-mono tabular-nums text-amber-600 dark:text-amber-400 mt-1">
            {fmtMoney(summary.accumulated_depreciation || 0)}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-[#8DA6C4] mt-0.5">Contra-asset balance</div>
        </div>
        <div className="bg-white dark:bg-[#0E1C2E] border border-slate-200 dark:border-[#1E3552] rounded-xl p-4">
          <div className="text-xs font-medium text-slate-500 dark:text-[#8DA6C4]">Net Book Value</div>
          <div className="text-xl font-bold font-mono tabular-nums text-emerald-600 dark:text-emerald-400 mt-1">
            {fmtMoney(summary.net_book_value || 0)}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-[#8DA6C4] mt-0.5">Carrying value</div>
        </div>
        <div className="bg-white dark:bg-[#0E1C2E] border border-slate-200 dark:border-[#1E3552] rounded-xl p-4">
          <div className="text-xs font-medium text-slate-500 dark:text-[#8DA6C4]">Depreciation Runs</div>
          <div className="text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-white mt-1">
            {runs.length}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-[#8DA6C4] mt-0.5">Posted monthly batches</div>
        </div>
      </div>

      <TabBar
        tabs={[
          { id: 'register', label: 'Asset Register', badge: assets.length },
          { id: 'runs', label: 'Depreciation Runs' },
        ]}
        active={tab}
        onChange={setTab}
      />

      {loading ? (
        <SkeletonRows rows={5} />
      ) : tab === 'register' ? (
        <DataTable<any>
          rows={assets}
          rowKey={(r) => r.id}
          searchPlaceholder="Search by asset #, name, serial, branch..."
          exportName="fixed_asset_register"
          columns={[
            { key: 'asset_no', label: 'Asset #' },
            { key: 'name', label: 'Asset Description' },
            { key: 'category', label: 'Category' },
            { key: 'location', label: 'Branch' },
            { key: 'purchase_date', label: 'Acquired' },
            {
              key: 'purchase_cost',
              label: 'Cost',
              align: 'right',
              render: (r) => fmtMoney(r.purchase_cost),
              csvValue: (r) => (r.purchase_cost / 100).toFixed(2),
            },
            {
              key: 'accumulated_depreciation',
              label: 'Accum. Depr.',
              align: 'right',
              render: (r) => fmtMoney(r.accumulated_depreciation),
              csvValue: (r) => (r.accumulated_depreciation / 100).toFixed(2),
            },
            {
              key: 'net_book_value',
              label: 'Net Book Value',
              align: 'right',
              render: (r) => fmtMoney(r.net_book_value),
              csvValue: (r) => (r.net_book_value / 100).toFixed(2),
            },
            {
              key: 'estimated_monthly_depreciation',
              label: 'Monthly Charge',
              align: 'right',
              render: (r) => fmtMoney(r.estimated_monthly_depreciation),
            },
            {
              key: 'status',
              label: 'Status',
              render: (r) => <StatusBadge status={r.status} />,
            },
          ]}
          renderActions={
            canApprove
              ? (r) =>
                  r.status !== 'Disposed' ? (
                    <button
                      onClick={() => {
                        setDisposeForm({
                          disposal_date: todayStr(),
                          proceeds: '0.00',
                          target_account: '1010',
                          notes: '',
                        });
                        setDisposeTarget(r);
                      }}
                      className="inline-flex items-center gap-1 px-2 py-1 text-xs font-semibold rounded bg-rose-600/10 text-rose-600 dark:text-rose-400 hover:bg-rose-600/20"
                    >
                      <Trash2 className="w-3 h-3" /> Dispose
                    </button>
                  ) : null
              : undefined
          }
        />
      ) : (
        <DataTable<any>
          rows={runs}
          rowKey={(r) => r.id}
          exportName="depreciation_runs"
          columns={[
            { key: 'period_ym', label: 'Period' },
            { key: 'run_date', label: 'Posting Date' },
            { key: 'asset_count', label: 'Assets Depreciated', align: 'right' },
            {
              key: 'total_amount',
              label: 'Total Depreciation (GL 5300)',
              align: 'right',
              render: (r) => fmtMoney(r.total_amount),
              csvValue: (r) => (r.total_amount / 100).toFixed(2),
            },
            { key: 'journal_entry_id', label: 'Journal ID', align: 'right', render: (r) => `JE-${r.journal_entry_id}` },
          ]}
        />
      )}

      {/* Register Asset Modal */}
      <Modal open={addModal} title="Register & Capitalize Fixed Asset" onClose={() => setAddModal(false)}>
        <form onSubmit={handleCreate} className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>Asset Name *</label>
              <input
                type="text"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                className={inputCls}
                placeholder="e.g. Branch Teller Workstations (x4)"
                required
              />
            </div>
            <div>
              <label className={labelCls}>Category</label>
              <select
                value={form.category}
                onChange={(e) => setForm({ ...form, category: e.target.value })}
                className={inputCls}
              >
                <option value="IT Equipment">IT Equipment</option>
                <option value="Vehicles">Vehicles</option>
                <option value="Office Furniture">Office Furniture</option>
                <option value="Buildings">Buildings</option>
                <option value="Machinery">Machinery</option>
                <option value="Other">Other</option>
              </select>
            </div>
            <div>
              <label className={labelCls}>Purchase Cost *</label>
              <MoneyInput
                value={form.purchase_cost}
                onChange={(v) => setForm({ ...form, purchase_cost: v })}
              />
            </div>
            <div>
              <label className={labelCls}>Salvage / Residual Value</label>
              <MoneyInput
                value={form.salvage_value}
                onChange={(v) => setForm({ ...form, salvage_value: v })}
              />
            </div>
            <div>
              <label className={labelCls}>Useful Life (Months)</label>
              <input
                type="number"
                min={1}
                value={form.useful_life_months}
                onChange={(e) => setForm({ ...form, useful_life_months: e.target.value })}
                className={inputCls}
                required
              />
            </div>
            <div>
              <label className={labelCls}>Depreciation Method</label>
              <select
                value={form.depreciation_method}
                onChange={(e) => setForm({ ...form, depreciation_method: e.target.value })}
                className={inputCls}
              >
                <option value="straight_line">Straight Line</option>
                <option value="declining_balance">Double Declining Balance</option>
              </select>
            </div>
            <div>
              <label className={labelCls}>Acquisition Date</label>
              <input
                type="date"
                value={form.purchase_date}
                onChange={(e) => setForm({ ...form, purchase_date: e.target.value })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Paid From Account</label>
              <select
                value={form.funding_account}
                onChange={(e) => setForm({ ...form, funding_account: e.target.value })}
                className={inputCls}
              >
                <option value="1010">1010 - Operating Bank Account</option>
                <option value="1000">1000 - Cash and Bank</option>
                <option value="2000">2000 - Accounts Payable</option>
              </select>
            </div>
            <div>
              <label className={labelCls}>Branch Location</label>
              <select
                value={form.location}
                onChange={(e) => setForm({ ...form, location: e.target.value })}
                className={inputCls}
              >
                <option value="">Head Office</option>
                {locations.map((l) => (
                  <option key={l.id} value={l.name}>
                    {l.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Serial / Registration #</label>
              <input
                type="text"
                value={form.serial_no}
                onChange={(e) => setForm({ ...form, serial_no: e.target.value })}
                className={inputCls}
              />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setAddModal(false)}
              className="px-4 py-2 text-sm rounded-lg bg-slate-100 text-slate-700 dark:bg-[#14263D] dark:text-[#CBD5E1]"
            >
              Cancel
            </button>
            <button type="submit" className="px-4 py-2 text-sm font-semibold rounded-lg bg-blue-600 text-white">
              Capitalize Asset
            </button>
          </div>
        </form>
      </Modal>

      {/* Run Depreciation Modal */}
      <Modal
        open={deprModal}
        title="Run Monthly Depreciation"
        onClose={() => setDeprModal(false)}
        widthClass="max-w-md"
      >
        <form onSubmit={handleRunDepr} className="space-y-4">
          <p className="text-xs text-slate-600 dark:text-[#8DA6C4]">
            Posts monthly depreciation (Dr 5300 Depreciation Expense / Cr 1590 Accumulated Depreciation) for all eligible active assets. Each period can only be posted once.
          </p>
          <div>
            <label className={labelCls}>Accounting Period (YYYY-MM)</label>
            <input
              type="month"
              value={deprForm.period_ym}
              onChange={(e) => setDeprForm({ ...deprForm, period_ym: e.target.value })}
              className={inputCls}
              required
            />
          </div>
          <div>
            <label className={labelCls}>Journal Posting Date</label>
            <input
              type="date"
              value={deprForm.run_date}
              onChange={(e) => setDeprForm({ ...deprForm, run_date: e.target.value })}
              className={inputCls}
              required
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setDeprModal(false)}
              className="px-4 py-2 text-sm rounded-lg bg-slate-100 text-slate-700 dark:bg-[#14263D] dark:text-[#CBD5E1]"
            >
              Cancel
            </button>
            <button type="submit" className="px-4 py-2 text-sm font-semibold rounded-lg bg-amber-600 text-white">
              Post Depreciation Run
            </button>
          </div>
        </form>
      </Modal>

      {/* Dispose Asset Modal */}
      <Modal
        open={Boolean(disposeTarget)}
        title={disposeTarget ? `Dispose Asset ${disposeTarget.asset_no}` : ''}
        onClose={() => setDisposeTarget(null)}
        widthClass="max-w-md"
      >
        {disposeTarget && (
          <form onSubmit={handleDispose} className="space-y-4">
            <div className="p-3 rounded-lg bg-slate-50 dark:bg-[#09131F] border border-slate-200 dark:border-[#1E3552] text-xs space-y-1">
              <div className="font-semibold text-slate-900 dark:text-white">{disposeTarget.name}</div>
              <div className="flex justify-between text-slate-500 dark:text-[#8DA6C4]">
                <span>Current Net Book Value:</span>
                <span className="font-mono font-bold text-slate-900 dark:text-white">
                  {fmtMoney(disposeTarget.net_book_value)}
                </span>
              </div>
            </div>
            <div>
              <label className={labelCls}>Disposal Proceeds (Sale Amount)</label>
              <MoneyInput
                value={disposeForm.proceeds}
                onChange={(v) => setDisposeForm({ ...disposeForm, proceeds: v })}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Disposal Date</label>
                <input
                  type="date"
                  value={disposeForm.disposal_date}
                  onChange={(e) => setDisposeForm({ ...disposeForm, disposal_date: e.target.value })}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Deposit Proceeds To</label>
                <select
                  value={disposeForm.target_account}
                  onChange={(e) => setDisposeForm({ ...disposeForm, target_account: e.target.value })}
                  className={inputCls}
                >
                  <option value="1010">1010 - Operating Bank</option>
                  <option value="1000">1000 - Cash and Bank</option>
                </select>
              </div>
            </div>
            <div>
              <label className={labelCls}>Notes</label>
              <input
                type="text"
                value={disposeForm.notes}
                onChange={(e) => setDisposeForm({ ...disposeForm, notes: e.target.value })}
                className={inputCls}
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDisposeTarget(null)}
                className="px-4 py-2 text-sm rounded-lg bg-slate-100 text-slate-700 dark:bg-[#14263D] dark:text-[#CBD5E1]"
              >
                Cancel
              </button>
              <button type="submit" className="px-4 py-2 text-sm font-semibold rounded-lg bg-rose-600 text-white">
                Confirm Disposal
              </button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
