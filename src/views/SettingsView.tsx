import React, { useEffect, useState } from 'react';
import { Plus, Trash2, Save, Edit2 } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { DataTable, inputCls, labelCls, Modal, StatusBadge, TabBar } from '../components/ui/Common';

export function SettingsView({
  onToast,
  onCompanyUpdated,
}: {
  onToast: (t: 'success' | 'error', m: string) => void;
  onCompanyUpdated: () => void;
}) {
  const [tab, setTab] = useState('locations');

  // Locations
  const [locations, setLocations] = useState<Array<{ id: number; name: string; active: number }>>([]);
  const [newLoc, setNewLoc] = useState('');

  // Company profile
  const [company, setCompany] = useState<Record<string, string>>({});

  // Products
  const [products, setProducts] = useState<any[]>([]);
  const [prodModal, setProdModal] = useState(false);
  const [editProd, setEditProd] = useState<any | null>(null);
  const [prodForm, setProdForm] = useState({
    name: '',
    interest_method: 'flat',
    interest_rate: '10',
    rate_period: 'month',
    admin_fee_pct: '0',
    application_fee_pct: '0',
    penalty_pct: '5',
    grace_period_days: '3',
    repayment_frequency: 'monthly',
    term_unit_label: 'months',
    phase2_term_months: '',
    phase2_frequency: 'monthly',
    active: true,
  });

  // Rate presets
  const [presets, setPresets] = useState<Array<{ id: number; label: string; rate: number; active: number }>>([]);
  const [presetLabel, setPresetLabel] = useState('');
  const [presetRate, setPresetRate] = useState('');

  const loadAll = async () => {
    try {
      const [locs, comp, prods, rates] = await Promise.all([
        apiFetch('/api/settings/locations'),
        apiFetch<Record<string, string>>('/api/company'),
        apiFetch('/api/settings/products'),
        apiFetch('/api/settings/rate-presets'),
      ]);
      setLocations(locs);
      setCompany(comp);
      setProducts(prods);
      setPresets(rates);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to load settings.');
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const addLocation = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/api/settings/locations', { method: 'POST', json: { name: newLoc } });
      setNewLoc('');
      onToast('success', 'Location added.');
      loadAll();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed.');
    }
  };

  const toggleLoc = async (loc: { id: number; active: number }) => {
    await apiFetch(`/api/settings/locations/${loc.id}`, {
      method: 'PUT',
      json: { active: !loc.active },
    });
    loadAll();
  };

  const deleteLoc = async (id: number) => {
    await apiFetch(`/api/settings/locations/${id}`, { method: 'DELETE' });
    loadAll();
  };

  const saveCompany = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/api/company', { method: 'PUT', json: company });
      onToast('success', 'Company profile saved.');
      onCompanyUpdated();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Save failed.');
    }
  };

  const openProdModal = (p?: any) => {
    if (p) {
      setEditProd(p);
      setProdForm({
        name: p.name,
        interest_method: p.interest_method,
        interest_rate: String(p.interest_rate),
        rate_period: p.rate_period || 'month',
        admin_fee_pct: String(p.admin_fee_pct || 0),
        application_fee_pct: String(p.application_fee_pct || 0),
        penalty_pct: String(p.penalty_pct || 0),
        grace_period_days: String(p.grace_period_days || 0),
        repayment_frequency: p.repayment_frequency || 'monthly',
        term_unit_label: p.term_unit_label || 'months',
        phase2_term_months: p.phase2_term_months ? String(p.phase2_term_months) : '',
        phase2_frequency: p.phase2_frequency || 'monthly',
        active: Boolean(p.active),
      });
    } else {
      setEditProd(null);
      setProdForm({
        name: '',
        interest_method: 'flat',
        interest_rate: '10',
        rate_period: 'month',
        admin_fee_pct: '0',
        application_fee_pct: '0',
        penalty_pct: '5',
        grace_period_days: '3',
        repayment_frequency: 'monthly',
        term_unit_label: 'months',
        phase2_term_months: '',
        phase2_frequency: 'monthly',
        active: true,
      });
    }
    setProdModal(true);
  };

  const saveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const payload = {
        ...prodForm,
        interest_rate: Number(prodForm.interest_rate),
        admin_fee_pct: Number(prodForm.admin_fee_pct),
        application_fee_pct: Number(prodForm.application_fee_pct),
        penalty_pct: Number(prodForm.penalty_pct),
        grace_period_days: Number(prodForm.grace_period_days),
        phase2_term_months:
          prodForm.interest_method === 'interest_only_then_flat' && prodForm.phase2_term_months
            ? Number(prodForm.phase2_term_months)
            : null,
        phase2_frequency:
          prodForm.interest_method === 'interest_only_then_flat' ? prodForm.phase2_frequency : null,
      };
      if (editProd) {
        await apiFetch(`/api/settings/products/${editProd.id}`, { method: 'PUT', json: payload });
        onToast('success', 'Loan product updated.');
      } else {
        await apiFetch('/api/settings/products', { method: 'POST', json: payload });
        onToast('success', 'Loan product created.');
      }
      setProdModal(false);
      loadAll();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to save product.');
    }
  };

  const addPreset = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/api/settings/rate-presets', {
        method: 'POST',
        json: { label: presetLabel, rate: Number(presetRate) },
      });
      setPresetLabel('');
      setPresetRate('');
      onToast('success', 'Interest rate preset added.');
      loadAll();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed.');
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-xl font-bold text-slate-900 dark:text-white">System Settings</h2>
        <p className="text-xs text-slate-500 dark:text-[#8DA6C4]">Branch locations, company letterhead, loan product templates &amp; rate presets</p>
      </div>

      <TabBar
        active={tab}
        onChange={setTab}
        tabs={[
          { id: 'locations', label: 'Locations' },
          { id: 'company', label: 'Company Profile' },
          { id: 'products', label: 'Loan Products' },
          { id: 'presets', label: 'Interest Rate Presets' },
        ]}
      />

      {tab === 'locations' && (
        <div className="space-y-4">
          <form onSubmit={addLocation} className="bg-white dark:bg-[#0E1C2E] border border-slate-200 dark:border-[#1E3552] rounded-xl p-4 flex gap-3 items-end">
            <div className="flex-1 max-w-sm">
              <label className={labelCls}>New Branch / Location Name</label>
              <input
                required
                value={newLoc}
                onChange={(e) => setNewLoc(e.target.value)}
                placeholder="e.g. Harare CBD"
                className={inputCls}
              />
            </div>
            <button
              type="submit"
              className="flex items-center gap-1.5 px-4 py-2 text-sm font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white"
            >
              <Plus className="w-4 h-4" /> Add Location
            </button>
          </form>

          <DataTable<any>
            rowKey={(r) => r.id}
            rows={locations}
            columns={[
              { key: 'name', label: 'Location Name' },
              {
                key: 'active',
                label: 'Status',
                render: (r) => <StatusBadge status={r.active ? 'Active' : 'Inactive'} />,
              },
            ]}
            renderActions={(r) => (
              <div className="inline-flex gap-2">
                <button
                  onClick={() => toggleLoc(r)}
                  className="px-2.5 py-1 text-xs rounded bg-slate-100 dark:bg-[#14263D] text-slate-700 dark:text-[#CBD5E1] hover:bg-slate-200 dark:hover:bg-[#1E3A5F]"
                >
                  {r.active ? 'Deactivate' : 'Activate'}
                </button>
                <button
                  onClick={() => deleteLoc(r.id)}
                  className="p-1.5 rounded bg-rose-50 dark:bg-[#3E181E] text-rose-600 dark:text-[#F87171] hover:bg-rose-100 dark:hover:bg-[#55222B]"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          />
        </div>
      )}

      {tab === 'company' && (
        <form onSubmit={saveCompany} className="bg-white dark:bg-[#0E1C2E] border border-slate-200 dark:border-[#1E3552] rounded-xl p-5 grid grid-cols-1 md:grid-cols-2 gap-4">
          {[
            ['company_name', 'Company Name'],
            ['trading_name', 'Trading / Brand Name'],
            ['reg_no', 'Registration No'],
            ['tax_no', 'Tax / BP No'],
            ['nssa_employer_no', 'NSSA Employer No'],
            ['currency_symbol', 'Currency Symbol'],
            ['phone', 'Phone'],
            ['email', 'Email'],
            ['website', 'Website'],
            ['address', 'Address'],
            ['bank_name', 'Bank Name'],
            ['bank_account', 'Bank Account'],
          ].map(([key, label]) => (
            <div key={key}>
              <label className={labelCls}>{label}</label>
              <input
                value={company[key] || ''}
                onChange={(e) => setCompany({ ...company, [key]: e.target.value })}
                className={inputCls}
              />
            </div>
          ))}
          <div className="md:col-span-2 flex justify-end">
            <button
              type="submit"
              className="flex items-center gap-1.5 px-5 py-2 text-sm font-semibold rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white"
            >
              <Save className="w-4 h-4" /> Save Company Profile
            </button>
          </div>
        </form>
      )}

      {tab === 'products' && (
        <div className="space-y-4">
          <div className="flex justify-end">
            <button
              onClick={() => openProdModal()}
              className="flex items-center gap-1.5 px-4 py-2 text-sm font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white"
            >
              <Plus className="w-4 h-4" /> New Loan Product
            </button>
          </div>

          <DataTable<any>
            rowKey={(r) => r.id}
            rows={products}
            columns={[
              { key: 'name', label: 'Product Name', render: (r) => <span className="font-semibold text-slate-900 dark:text-white">{r.name}</span> },
              { key: 'interest_method', label: 'Method' },
              {
                key: 'interest_rate',
                label: 'Rate',
                align: 'right',
                render: (r) => `${r.interest_rate}% / ${r.rate_period}`,
              },
              { key: 'repayment_frequency', label: 'Frequency' },
              { key: 'admin_fee_pct', label: 'Admin %', align: 'right', render: (r) => `${r.admin_fee_pct}%` },
              { key: 'application_fee_pct', label: 'App Fee %', align: 'right', render: (r) => `${r.application_fee_pct}%` },
              { key: 'active', label: 'Status', render: (r) => <StatusBadge status={r.active ? 'Active' : 'Inactive'} /> },
            ]}
            renderActions={(p) => (
              <button
                onClick={() => openProdModal(p)}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs rounded bg-slate-100 dark:bg-[#14263D] text-slate-700 dark:text-[#CBD5E1] hover:bg-slate-200 dark:hover:bg-[#1E3A5F]"
              >
                <Edit2 className="w-3.5 h-3.5" /> Edit
              </button>
            )}
          />
        </div>
      )}

      {tab === 'presets' && (
        <div className="space-y-4">
          <form onSubmit={addPreset} className="bg-white dark:bg-[#0E1C2E] border border-slate-200 dark:border-[#1E3552] rounded-xl p-4 flex flex-wrap gap-3 items-end">
            <div>
              <label className={labelCls}>Preset Label</label>
              <input
                required
                value={presetLabel}
                onChange={(e) => setPresetLabel(e.target.value)}
                placeholder="e.g. 15% Standard"
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Rate (%)</label>
              <input
                required
                type="number"
                step="0.01"
                value={presetRate}
                onChange={(e) => setPresetRate(e.target.value)}
                className={inputCls}
              />
            </div>
            <button
              type="submit"
              className="flex items-center gap-1.5 px-4 py-2 text-sm font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white"
            >
              <Plus className="w-4 h-4" /> Add Preset
            </button>
          </form>

          <DataTable<any>
            rowKey={(r) => r.id}
            rows={presets}
            columns={[
              { key: 'label', label: 'Label' },
              { key: 'rate', label: 'Rate (%)', align: 'right', render: (r) => `${r.rate}%` },
              { key: 'active', label: 'Status', render: (r) => <StatusBadge status={r.active ? 'Active' : 'Inactive'} /> },
            ]}
            renderActions={(r) => (
              <button
                onClick={async () => {
                  await apiFetch(`/api/settings/rate-presets/${r.id}`, { method: 'DELETE' });
                  loadAll();
                }}
                className="p-1.5 rounded bg-rose-50 dark:bg-[#3E181E] text-rose-600 dark:text-[#F87171] hover:bg-rose-100 dark:hover:bg-[#55222B]"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
          />
        </div>
      )}

      <Modal
        open={prodModal}
        title={editProd ? `Edit Product: ${editProd.name}` : 'New Loan Product'}
        onClose={() => setProdModal(false)}
        widthClass="max-w-2xl"
      >
        <form onSubmit={saveProduct} className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="sm:col-span-2">
            <label className={labelCls}>Product Name *</label>
            <input
              required
              value={prodForm.name}
              onChange={(e) => setProdForm({ ...prodForm, name: e.target.value })}
              className={inputCls}
            />
          </div>
          <div>
            <label className={labelCls}>Interest Method</label>
            <select
              value={prodForm.interest_method}
              onChange={(e) => setProdForm({ ...prodForm, interest_method: e.target.value })}
              className={inputCls}
            >
              <option value="flat">flat</option>
              <option value="reducing_balance">reducing_balance</option>
              <option value="interest_only_balloon">interest_only_balloon</option>
              <option value="interest_only_then_flat">interest_only_then_flat</option>
            </select>
          </div>
          <div>
            <label className={labelCls}>Rate (%)</label>
            <input
              type="number"
              step="0.01"
              value={prodForm.interest_rate}
              onChange={(e) => setProdForm({ ...prodForm, interest_rate: e.target.value })}
              className={inputCls}
            />
          </div>
          <div>
            <label className={labelCls}>Rate Period</label>
            <select
              value={prodForm.rate_period}
              onChange={(e) => setProdForm({ ...prodForm, rate_period: e.target.value })}
              className={inputCls}
            >
              <option value="month">month</option>
              <option value="loan_term">loan_term</option>
              <option value="year">year</option>
            </select>
          </div>
          <div>
            <label className={labelCls}>Repayment Frequency</label>
            <select
              value={prodForm.repayment_frequency}
              onChange={(e) => setProdForm({ ...prodForm, repayment_frequency: e.target.value })}
              className={inputCls}
            >
              <option value="monthly">monthly</option>
              <option value="biweekly">biweekly</option>
              <option value="weekly">weekly</option>
            </select>
          </div>
          <div>
            <label className={labelCls}>Admin Fee (%)</label>
            <input
              type="number"
              step="0.01"
              value={prodForm.admin_fee_pct}
              onChange={(e) => setProdForm({ ...prodForm, admin_fee_pct: e.target.value })}
              className={inputCls}
            />
          </div>
          <div>
            <label className={labelCls}>New-Client Application Fee (%)</label>
            <input
              type="number"
              step="0.01"
              value={prodForm.application_fee_pct}
              onChange={(e) => setProdForm({ ...prodForm, application_fee_pct: e.target.value })}
              className={inputCls}
            />
          </div>
          {prodForm.interest_method === 'interest_only_then_flat' && (
            <>
              <div>
                <label className={labelCls}>Phase 2 Term (Installments)</label>
                <input
                  type="number"
                  min="1"
                  value={prodForm.phase2_term_months}
                  onChange={(e) => setProdForm({ ...prodForm, phase2_term_months: e.target.value })}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Phase 2 Frequency</label>
                <select
                  value={prodForm.phase2_frequency}
                  onChange={(e) => setProdForm({ ...prodForm, phase2_frequency: e.target.value })}
                  className={inputCls}
                >
                  <option value="monthly">monthly</option>
                  <option value="biweekly">biweekly</option>
                  <option value="weekly">weekly</option>
                </select>
              </div>
            </>
          )}
          <div className="sm:col-span-2 flex items-center justify-between pt-2">
            <label className="inline-flex items-center gap-2 text-sm text-slate-700 dark:text-[#CBD5E1]">
              <input
                type="checkbox"
                checked={prodForm.active}
                onChange={(e) => setProdForm({ ...prodForm, active: e.target.checked })}
              />
              Active Product
            </label>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setProdModal(false)}
                className="px-4 py-2 text-sm rounded-lg bg-slate-100 dark:bg-[#14263D] text-slate-700 dark:text-[#CBD5E1] hover:bg-slate-200 dark:hover:bg-[#1E3A5F]"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-5 py-2 text-sm font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white"
              >
                Save Product
              </button>
            </div>
          </div>
        </form>
      </Modal>
    </div>
  );
}
