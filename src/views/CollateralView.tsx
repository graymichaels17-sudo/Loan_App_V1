import React, { useEffect, useState } from 'react';
import { Shield, Plus } from 'lucide-react';
import { apiFetch, canPerm, fmtMoney, PermissionMatrix, todayStr, User } from '../lib/api';
import {
  DataTable,
  Modal,
  MoneyInput,
  SearchableSelect,
  SkeletonRows,
  StatusBadge,
  inputCls,
  labelCls,
} from '../components/ui/Common';

export function CollateralView({
  user,
  perms,
  onToast,
}: {
  user: User;
  perms: PermissionMatrix;
  onToast: (type: 'success' | 'error' | 'info', msg: string) => void;
}) {
  const canEdit = canPerm(perms, user.role, 'Collateral', 'edit');

  const [loading, setLoading] = useState(true);
  const [summary, setSummary] = useState<any>({});
  const [items, setItems] = useState<any[]>([]);
  const [clients, setClients] = useState<any[]>([]);
  const [loans, setLoans] = useState<any[]>([]);

  const [addModal, setAddModal] = useState(false);
  const [form, setForm] = useState({
    client_id: '',
    loan_id: '',
    collateral_type: 'Vehicle',
    description: '',
    appraised_value: '',
    valuation_date: todayStr(),
    custodian: 'Head Office Vault',
    serial_or_title_no: '',
    notes: '',
  });

  const loadAll = async () => {
    setLoading(true);
    try {
      const [res, cliRes, loanRes] = await Promise.all([
        apiFetch<{ summary: any; items: any[] }>('/api/collateral'),
        apiFetch<any[]>('/api/clients'),
        apiFetch<any[]>('/api/loans'),
      ]);
      setSummary(res.summary || {});
      setItems(res.items || []);
      setClients(cliRes || []);
      setLoans(loanRes || []);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to load collateral registry');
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
      await apiFetch('/api/collateral', {
        method: 'POST',
        json: {
          ...form,
          client_id: Number(form.client_id),
          loan_id: form.loan_id ? Number(form.loan_id) : null,
        },
      });
      setAddModal(false);
      setForm({
        client_id: '',
        loan_id: '',
        collateral_type: 'Vehicle',
        description: '',
        appraised_value: '',
        valuation_date: todayStr(),
        custodian: 'Head Office Vault',
        serial_or_title_no: '',
        notes: '',
      });
      onToast('success', 'Collateral item registered.');
      loadAll();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to register collateral');
    }
  };

  const handleStatusChange = async (id: number, status: string) => {
    try {
      await apiFetch(`/api/collateral/${id}`, {
        method: 'PUT',
        json: { status },
      });
      onToast('success', `Collateral status updated to ${status}.`);
      loadAll();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Update failed');
    }
  };

  const clientLoans = form.client_id
    ? loans.filter((l) => String(l.client_id) === String(form.client_id))
    : loans;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Shield className="w-5 h-5 text-blue-600 dark:text-[#38BDF8]" /> Collateral &amp; Guarantees Registry
          </h1>
          <p className="text-xs text-slate-500 dark:text-[#8DA6C4] mt-0.5">
            Pledged asset appraisals, Loan-to-Value (LTV) coverage monitoring, and custody release workflow
          </p>
        </div>
        {canEdit && (
          <button
            onClick={() => setAddModal(true)}
            className="flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" /> Register Collateral
          </button>
        )}
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="bg-white dark:bg-[#0E1C2E] border border-slate-200 dark:border-[#1E3552] rounded-xl p-4">
          <div className="text-xs font-medium text-slate-500 dark:text-[#8DA6C4]">Total Held Collateral Value</div>
          <div className="text-xl font-bold font-mono tabular-nums text-emerald-600 dark:text-emerald-400 mt-1">
            {fmtMoney(summary.total_held_value || 0)}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-[#8DA6C4] mt-0.5">{summary.held_count || 0} pledged items in custody</div>
        </div>
        <div className="bg-white dark:bg-[#0E1C2E] border border-slate-200 dark:border-[#1E3552] rounded-xl p-4">
          <div className="text-xs font-medium text-slate-500 dark:text-[#8DA6C4]">Registered Securities</div>
          <div className="text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-white mt-1">
            {summary.total_items || 0}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-[#8DA6C4] mt-0.5">Across all borrowers</div>
        </div>
        <div className="bg-white dark:bg-[#0E1C2E] border border-slate-200 dark:border-[#1E3552] rounded-xl p-4">
          <div className="text-xs font-medium text-slate-500 dark:text-[#8DA6C4]">Repossessed / Recovery Watch</div>
          <div className="text-xl font-bold font-mono tabular-nums text-rose-600 dark:text-rose-400 mt-1">
            {summary.repossessed_count || 0}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-[#8DA6C4] mt-0.5">Assets awaiting liquidation</div>
        </div>
      </div>

      {loading ? (
        <SkeletonRows rows={4} />
      ) : (
        <DataTable<any>
          rows={items}
          rowKey={(r) => r.id}
          searchPlaceholder="Search collateral #, client, loan #, serial/title..."
          exportName="collateral_registry"
          columns={[
            { key: 'collateral_no', label: 'Collateral #' },
            { key: 'client_name', label: 'Borrower' },
            { key: 'loan_no', label: 'Linked Loan', render: (r) => r.loan_no || '-' },
            { key: 'collateral_type', label: 'Category' },
            { key: 'description', label: 'Asset Description' },
            { key: 'serial_or_title_no', label: 'Serial / Title #' },
            {
              key: 'appraised_value',
              label: 'Appraised Value',
              align: 'right',
              render: (r) => fmtMoney(r.appraised_value),
              csvValue: (r) => (r.appraised_value / 100).toFixed(2),
            },
            {
              key: 'ltv_pct',
              label: 'LTV %',
              align: 'right',
              render: (r) =>
                r.loan_principal_outstanding > 0 ? (
                  <span
                    className={`font-semibold ${
                      r.ltv_pct > 80
                        ? 'text-rose-600 dark:text-rose-400'
                        : 'text-emerald-600 dark:text-emerald-400'
                    }`}
                  >
                    {r.ltv_pct}%
                  </span>
                ) : (
                  '-'
                ),
            },
            { key: 'custodian', label: 'Custodian' },
            { key: 'status', label: 'Status', render: (r) => <StatusBadge status={r.status} /> },
          ]}
          renderActions={
            canEdit
              ? (r) => (
                  <select
                    value={r.status}
                    onChange={(e) => handleStatusChange(r.id, e.target.value)}
                    className="px-2 py-1 text-xs bg-white dark:bg-[#09131F] border border-slate-300 dark:border-[#1E3552] rounded text-slate-800 dark:text-white"
                  >
                    <option value="Held">Held</option>
                    <option value="Released">Released</option>
                    <option value="Repossessed">Repossessed</option>
                    <option value="Liquidated">Liquidated</option>
                  </select>
                )
              : undefined
          }
        />
      )}

      <Modal open={addModal} title="Register Collateral / Security" onClose={() => setAddModal(false)}>
        <form onSubmit={handleCreate} className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>Borrower *</label>
              <SearchableSelect
                options={clients.map((c) => ({
                  value: c.id,
                  label: `${c.first_name} ${c.last_name}`,
                  sub: c.client_no,
                }))}
                value={form.client_id}
                onChange={(v) => setForm({ ...form, client_id: v, loan_id: '' })}
                placeholder="Select client..."
              />
            </div>
            <div>
              <label className={labelCls}>Link to Loan (Optional)</label>
              <select
                value={form.loan_id}
                onChange={(e) => setForm({ ...form, loan_id: e.target.value })}
                className={inputCls}
              >
                <option value="">Not linked yet</option>
                {clientLoans.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.loan_no} ({fmtMoney(l.principal)})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Collateral Type</label>
              <select
                value={form.collateral_type}
                onChange={(e) => setForm({ ...form, collateral_type: e.target.value })}
                className={inputCls}
              >
                <option value="Vehicle">Vehicle</option>
                <option value="Real Estate">Real Estate / Title Deed</option>
                <option value="Equipment">Equipment &amp; Machinery</option>
                <option value="Inventory">Business Inventory</option>
                <option value="Cash Deposit">Cash Deposit Pledge</option>
                <option value="Personal Guarantee">Personal Guarantee</option>
                <option value="Other">Other</option>
              </select>
            </div>
            <div>
              <label className={labelCls}>Appraised Value *</label>
              <MoneyInput
                value={form.appraised_value}
                onChange={(v) => setForm({ ...form, appraised_value: v })}
              />
            </div>
            <div>
              <label className={labelCls}>Valuation Date</label>
              <input
                type="date"
                value={form.valuation_date}
                onChange={(e) => setForm({ ...form, valuation_date: e.target.value })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Serial / Registration / Deed #</label>
              <input
                type="text"
                value={form.serial_or_title_no}
                onChange={(e) => setForm({ ...form, serial_or_title_no: e.target.value })}
                className={inputCls}
              />
            </div>
          </div>
          <div>
            <label className={labelCls}>Description *</label>
            <input
              type="text"
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              className={inputCls}
              placeholder="Detailed make, model, address, or asset condition"
              required
            />
          </div>
          <div>
            <label className={labelCls}>Custodian / Storage Location</label>
            <input
              type="text"
              value={form.custodian}
              onChange={(e) => setForm({ ...form, custodian: e.target.value })}
              className={inputCls}
            />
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
              Save Collateral
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
