import React, { useEffect, useState } from 'react';
import { Lock, Unlock, Plus, RefreshCw, ShieldCheck } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import {
  GlAccount,
  GlDimension,
  GlPeriod,
  GlPostingGroup,
  GlSettings,
  PeriodStatus,
  fmtCur,
} from './glTypes';

interface GovernanceProps {
  mode: 'dimensions' | 'posting_groups' | 'periods' | 'dimensional';
  accounts: GlAccount[];
  dimensions: GlDimension[];
  periods: GlPeriod[];
  postingGroups: GlPostingGroup[];
  settings: GlSettings | null;
  isAdmin: boolean;
  canEdit: boolean;
  onRefresh: () => Promise<void>;
  notify: (msg: string, isError?: boolean) => void;
}

export const GLGovernancePanels: React.FC<GovernanceProps> = ({
  mode,
  accounts,
  dimensions,
  periods,
  postingGroups,
  settings,
  isAdmin,
  canEdit,
  onRefresh,
  notify,
}) => {
  // Dimensions form state
  const [newValDimId, setNewValDimId] = useState<number>(dimensions[0]?.id || 0);
  const [newValCode, setNewValCode] = useState('');
  const [newValName, setNewValName] = useState('');
  const [newDimKey, setNewDimKey] = useState('');
  const [newDimLabel, setNewDimLabel] = useState('');

  // Posting group resolver
  const [resGroup, setResGroup] = useState(postingGroups[0]?.code || 'LOAN_STANDARD');
  const [resRole, setResRole] = useState(postingGroups[0]?.mappings[0]?.role_key || 'PRINCIPAL_CONTROL');
  const [resolvedResult, setResolvedResult] = useState<string>('');

  // Settings draft
  const [thresholdInput, setThresholdInput] = useState('');
  const [sodEnabled, setSodEnabled] = useState(true);
  const [fxDraft, setFxDraft] = useState<Record<string, string>>({});

  // Dimensional Summary state
  const [dimGroupBy, setDimGroupBy] = useState('branch');
  const [dimFilters, setDimFilters] = useState<Record<string, string>>({});
  const [dimData, setDimData] = useState<{
    group_by: string;
    accounts: Array<{ code: string; name: string; type: string; debit_cents: number; credit_cents: number; net_cents: number }>;
    by_dimension: Array<{ dimension_value: string; debit_cents: number; credit_cents: number; line_count: number }>;
  } | null>(null);

  useEffect(() => {
    if (dimensions.length > 0 && !newValDimId) setNewValDimId(dimensions[0].id);
  }, [dimensions, newValDimId]);

  useEffect(() => {
    if (settings) {
      setThresholdInput((settings.approval_threshold_cents / 100).toFixed(2));
      setSodEnabled(settings.enforce_segregation_of_duties);
      const nextFx: Record<string, string> = {};
      for (const [k, v] of Object.entries(settings.fx_rates || {})) {
        nextFx[k] = String(v);
      }
      setFxDraft(nextFx);
    }
  }, [settings]);

  const loadDimensionalSummary = async () => {
    const qs = new URLSearchParams({ dimension_key: dimGroupBy });
    for (const [k, v] of Object.entries(dimFilters)) {
      if (v) qs.set(k, v);
    }
    try {
      const data = await apiFetch(`/api/gl/dimensional-summary?${qs.toString()}`);
      setDimData(data);
    } catch (err: any) {
      notify(err.message || 'Failed to load dimensional summary.', true);
    }
  };

  useEffect(() => {
    if (mode === 'dimensional') {
      loadDimensionalSummary();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, dimGroupBy]);

  if (mode === 'dimensions') {
    const addValue = async (e: React.FormEvent) => {
      e.preventDefault();
      if (!newValDimId || !newValCode.trim() || !newValName.trim()) return;
      try {
        await apiFetch(`/api/gl/dimensions/${newValDimId}/values`, {
          method: 'POST',
          json: { code: newValCode.trim(), name: newValName.trim() },
        });
        setNewValCode('');
        setNewValName('');
        await onRefresh();
        notify('Dimension value added.');
      } catch (err: any) {
        notify(err.message, true);
      }
    };

    const addDimension = async (e: React.FormEvent) => {
      e.preventDefault();
      if (!newDimKey.trim() || !newDimLabel.trim()) return;
      try {
        await apiFetch('/api/gl/dimensions', {
          method: 'POST',
          json: { key: newDimKey.trim(), label: newDimLabel.trim(), is_required: false },
        });
        setNewDimKey('');
        setNewDimLabel('');
        await onRefresh();
        notify('Dimension created.');
      } catch (err: any) {
        notify(err.message, true);
      }
    };

    const toggleVal = async (valId: number, active: boolean) => {
      try {
        await apiFetch(`/api/gl/dimensions/values/${valId}`, { method: 'PUT', json: { active } });
        await onRefresh();
      } catch (err: any) {
        notify(err.message, true);
      }
    };

    return (
      <div className="space-y-4">
        <div className="grid gap-4 lg:grid-cols-2">
          {dimensions.map((d) => (
            <div key={d.id} className="rounded-md border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
              <div className="flex items-center justify-between border-b border-slate-200 px-3.5 py-2.5 dark:border-slate-800">
                <div>
                  <span className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">{d.label}</span>
                  <span className="ml-2 font-mono text-[11px] text-slate-400">{d.key}</span>
                </div>
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  {d.values.filter((v) => v.active).length} active values
                </span>
              </div>
              <div className="divide-y divide-slate-100 dark:divide-slate-800/70">
                {d.values.map((v) => (
                  <div key={v.id} className="flex items-center justify-between px-3.5 py-1.5 text-xs">
                    <div>
                      <span className="font-mono font-medium text-slate-800 dark:text-slate-200">{v.code}</span>
                      <span className="ml-2 text-slate-600 dark:text-slate-400">{v.name}</span>
                    </div>
                    {canEdit && (
                      <button
                        type="button"
                        onClick={() => toggleVal(v.id, !v.active)}
                        className="text-[11px] font-medium text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
                      >
                        {v.active ? 'Active' : 'Inactive'}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>

        {canEdit && (
          <div className="grid gap-4 lg:grid-cols-2">
            <form onSubmit={addValue} className="rounded-md border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
              <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Add Dimension Value
              </h4>
              <div className="mt-2.5 grid grid-cols-3 gap-2">
                <select
                  value={newValDimId}
                  onChange={(e) => setNewValDimId(Number(e.target.value))}
                  className="rounded border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                >
                  {dimensions.map((d) => (
                    <option key={d.id} value={d.id}>{d.label}</option>
                  ))}
                </select>
                <input
                  placeholder="Code (e.g. GWR)"
                  value={newValCode}
                  onChange={(e) => setNewValCode(e.target.value)}
                  className="rounded border border-slate-300 bg-white px-2 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
                <input
                  placeholder="Name (e.g. Gweru)"
                  value={newValName}
                  onChange={(e) => setNewValName(e.target.value)}
                  className="rounded border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <button
                type="submit"
                className="mt-2.5 inline-flex items-center gap-1.5 rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900"
              >
                <Plus className="h-3.5 w-3.5" /> Add Value
              </button>
            </form>

            {isAdmin && (
              <form onSubmit={addDimension} className="rounded-md border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Add Custom Dimension Tag
                </h4>
                <div className="mt-2.5 grid grid-cols-2 gap-2">
                  <input
                    placeholder="Key (e.g. funding_source)"
                    value={newDimKey}
                    onChange={(e) => setNewDimKey(e.target.value)}
                    className="rounded border border-slate-300 bg-white px-2 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                  <input
                    placeholder="Label (e.g. Funding Source)"
                    value={newDimLabel}
                    onChange={(e) => setNewDimLabel(e.target.value)}
                    className="rounded border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>
                <button
                  type="submit"
                  className="mt-2.5 inline-flex items-center gap-1.5 rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900"
                >
                  <Plus className="h-3.5 w-3.5" /> Create Dimension
                </button>
              </form>
            )}
          </div>
        )}
      </div>
    );
  }

  if (mode === 'posting_groups') {
    const testResolve = async () => {
      try {
        const res = await apiFetch('/api/gl/posting-groups/resolve', {
          method: 'POST',
          json: { group_code: resGroup, role_key: resRole },
        });
        setResolvedResult(`${res.account.code} — ${res.account.name} (${res.default_side})`);
      } catch (err: any) {
        setResolvedResult(`Error: ${err.message}`);
      }
    };

    const selectedPg = postingGroups.find((p) => p.code === resGroup);

    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-slate-200 bg-white p-3 text-xs dark:border-slate-800 dark:bg-slate-900">
          <span className="font-semibold text-slate-700 dark:text-slate-300">Auto-Routing Test:</span>
          <select
            value={resGroup}
            onChange={(e) => {
              const code = e.target.value;
              setResGroup(code);
              const pg = postingGroups.find((p) => p.code === code);
              if (pg?.mappings[0]) setResRole(pg.mappings[0].role_key);
              setResolvedResult('');
            }}
            className="rounded border border-slate-300 bg-white px-2 py-1 font-mono text-xs dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
          >
            {postingGroups.map((pg) => (
              <option key={pg.id} value={pg.code}>{pg.code} ({pg.module})</option>
            ))}
          </select>
          <select
            value={resRole}
            onChange={(e) => {
              setResRole(e.target.value);
              setResolvedResult('');
            }}
            className="rounded border border-slate-300 bg-white px-2 py-1 font-mono text-xs dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
          >
            {(selectedPg?.mappings || []).map((m) => (
              <option key={m.role_key} value={m.role_key}>{m.role_key}</option>
            ))}
          </select>
          <button
            type="button"
            onClick={testResolve}
            className="rounded bg-slate-900 px-2.5 py-1 text-xs font-medium text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900"
          >
            Resolve GL Account
          </button>
          {resolvedResult && (
            <span className="font-mono text-emerald-700 dark:text-emerald-400">→ {resolvedResult}</span>
          )}
        </div>

        <div className="grid gap-4 lg:grid-cols-2">
          {postingGroups.map((pg) => (
            <div key={pg.id} className="rounded-md border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
              <div className="border-b border-slate-200 px-3.5 py-2.5 dark:border-slate-800">
                <div className="flex items-center justify-between">
                  <span className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">{pg.name}</span>
                  <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">{pg.code} · {pg.module}</span>
                </div>
                {pg.description && <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{pg.description}</p>}
              </div>
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-100 bg-slate-50 text-[10px] uppercase tracking-wider text-slate-500 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-400">
                  <tr>
                    <th className="px-3 py-1.5">Role Key</th>
                    <th className="px-3 py-1.5">GL Account</th>
                    <th className="px-3 py-1.5">Side</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {pg.mappings.map((m) => {
                    const acc = accounts.find((a) => a.id === m.account_id);
                    const ctrl = Boolean(acc?.is_control_account ?? acc?.is_control === 1);
                    return (
                      <tr key={m.role_key}>
                        <td className="px-3 py-1.5 font-mono text-[11px] text-slate-700 dark:text-slate-300">{m.role_key}</td>
                        <td className="px-3 py-1.5">
                          <span className="font-mono font-medium text-slate-900 dark:text-slate-100">{m.account_code}</span>{' '}
                          <span className="text-slate-500 dark:text-slate-400">{acc?.name || ''}</span>
                          {ctrl && <Lock className="ml-1 inline h-3 w-3 text-amber-600 dark:text-amber-400" />}
                        </td>
                        <td className="px-3 py-1.5 font-mono text-[11px] text-slate-600 dark:text-slate-300">{m.default_side}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (mode === 'periods') {
    const changePeriod = async (id: number, status: PeriodStatus) => {
      try {
        await apiFetch(`/api/gl/periods/${id}/status`, { method: 'POST', json: { status } });
        await onRefresh();
        notify(`Period updated to ${status}.`);
      } catch (err: any) {
        notify(err.message, true);
      }
    };

    const saveSettings = async (e: React.FormEvent) => {
      e.preventDefault();
      try {
        const fx_rates: Record<string, number> = {};
        for (const [k, v] of Object.entries(fxDraft)) {
          const n = Number(v);
          if (Number.isFinite(n) && n > 0) fx_rates[k] = n;
        }
        await apiFetch('/api/gl/settings', {
          method: 'PUT',
          json: {
            approval_threshold_cents: Math.round((Number(thresholdInput) || 0) * 100),
            enforce_segregation_of_duties: sodEnabled,
            fx_rates,
          },
        });
        await onRefresh();
        notify('GL governance settings saved.');
      } catch (err: any) {
        notify(err.message, true);
      }
    };

    return (
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="lg:col-span-2 rounded-md border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center justify-between border-b border-slate-200 px-3.5 py-2.5 dark:border-slate-800">
            <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">Accounting Periods & Period-Lock Control</h3>
            <span className="text-[11px] text-slate-500 dark:text-slate-400">Closed periods reject all GL postings</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-[10px] uppercase tracking-wider text-slate-500 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-400">
                <tr>
                  <th className="px-3 py-1.5">Code</th>
                  <th className="px-3 py-1.5">Period</th>
                  <th className="px-3 py-1.5">Range</th>
                  <th className="px-3 py-1.5">Status</th>
                  <th className="px-3 py-1.5 text-right">Controls</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                {periods.map((p) => (
                  <tr key={p.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                    <td className="px-3 py-1.5 font-mono font-medium text-slate-900 dark:text-slate-100">{p.period_code}</td>
                    <td className="px-3 py-1.5 text-slate-700 dark:text-slate-300">{p.period_name}</td>
                    <td className="px-3 py-1.5 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                      {p.start_date} → {p.end_date}
                    </td>
                    <td className="px-3 py-1.5">
                      <span
                        className={
                          p.status === 'CLOSED'
                            ? 'inline-flex items-center gap-1 font-medium text-rose-700 dark:text-rose-400'
                            : p.status === 'SOFT_CLOSED'
                              ? 'inline-flex items-center gap-1 font-medium text-amber-700 dark:text-amber-400'
                              : 'inline-flex items-center gap-1 font-medium text-emerald-700 dark:text-emerald-400'
                        }
                      >
                        {p.status === 'CLOSED' ? <Lock className="h-3 w-3" /> : <Unlock className="h-3 w-3" />}
                        {p.status}
                      </span>
                    </td>
                    <td className="px-3 py-1.5 text-right">
                      {isAdmin ? (
                        <div className="inline-flex gap-2 text-[11px] font-medium">
                          {p.status !== 'OPEN' && (
                            <button
                              type="button"
                              onClick={() => changePeriod(p.id, 'OPEN')}
                              className="text-emerald-700 hover:underline dark:text-emerald-400"
                            >
                              Open
                            </button>
                          )}
                          {p.status !== 'SOFT_CLOSED' && (
                            <button
                              type="button"
                              onClick={() => changePeriod(p.id, 'SOFT_CLOSED')}
                              className="text-amber-700 hover:underline dark:text-amber-400"
                            >
                              Soft-Close
                            </button>
                          )}
                          {p.status !== 'CLOSED' && (
                            <button
                              type="button"
                              onClick={() => changePeriod(p.id, 'CLOSED')}
                              className="text-rose-700 hover:underline dark:text-rose-400"
                            >
                              Close
                            </button>
                          )}
                        </div>
                      ) : (
                        <span className="text-[11px] text-slate-400">Admin only</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <form onSubmit={saveSettings} className="space-y-4 rounded-md border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center gap-2 border-b border-slate-200 pb-2 dark:border-slate-800">
            <ShieldCheck className="h-4 w-4 text-slate-600 dark:text-slate-300" />
            <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">Governance & Thresholds</h3>
          </div>
          <div>
            <label className="block text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Maker-Checker Approval Threshold ({settings?.functional_currency || 'USD'})
            </label>
            <input
              type="number"
              step="0.01"
              min="0"
              disabled={!isAdmin}
              value={thresholdInput}
              onChange={(e) => setThresholdInput(e.target.value)}
              className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs tabular-nums text-slate-900 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
            <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
              Entries at or above this value require approval before posting. Set 0 to disable.
            </p>
          </div>
          <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
            <input
              type="checkbox"
              disabled={!isAdmin}
              checked={sodEnabled}
              onChange={(e) => setSodEnabled(e.target.checked)}
              className="rounded border-slate-300"
            />
            Enforce segregation of duties (maker cannot approve own journal)
          </label>
          <div className="border-t border-slate-200 pt-3 dark:border-slate-800">
            <h4 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Default Exchange Rates (to {settings?.functional_currency || 'USD'})
            </h4>
            <div className="space-y-1.5">
              {Object.entries(fxDraft).map(([cur, rate]) => (
                <div key={cur} className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-mono font-medium text-slate-700 dark:text-slate-300">{cur}</span>
                  <input
                    type="number"
                    step="0.0001"
                    min="0.0001"
                    disabled={!isAdmin || cur === settings?.functional_currency}
                    value={rate}
                    onChange={(e) => setFxDraft((p) => ({ ...p, [cur]: e.target.value }))}
                    className="w-28 rounded border border-slate-300 bg-white px-2 py-1 text-right font-mono tabular-nums disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>
              ))}
            </div>
          </div>
          {isAdmin && (
            <button
              type="submit"
              className="w-full rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900"
            >
              Save Governance Settings
            </button>
          )}
        </form>
      </div>
    );
  }

  // mode === 'dimensional'
  const baseCur = settings?.functional_currency || 'USD';
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3 rounded-md border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
        <div>
          <label className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Group By Dimension
          </label>
          <select
            value={dimGroupBy}
            onChange={(e) => setDimGroupBy(e.target.value)}
            className="mt-1 rounded border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
          >
            {dimensions.map((d) => (
              <option key={d.key} value={d.key}>{d.label}</option>
            ))}
          </select>
        </div>
        {dimensions.slice(0, 4).map((d) => (
          <div key={d.key}>
            <label className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              {d.label}
            </label>
            <select
              value={dimFilters[d.key] || ''}
              onChange={(e) => setDimFilters((prev) => ({ ...prev, [d.key]: e.target.value }))}
              className="mt-1 rounded border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
              <option value="">All</option>
              {d.values.filter((v) => v.active).map((v) => (
                <option key={v.code} value={v.code}>{v.code} — {v.name}</option>
              ))}
            </select>
          </div>
        ))}
        <button
          type="button"
          onClick={loadDimensionalSummary}
          className="inline-flex items-center gap-1.5 rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900"
        >
          <RefreshCw className="h-3.5 w-3.5" /> Apply Filter
        </button>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="rounded-md border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <div className="border-b border-slate-200 px-3.5 py-2.5 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:border-slate-800 dark:text-slate-400">
            Totals by {dimGroupBy}
          </div>
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-100 text-[10px] uppercase tracking-wider text-slate-500 dark:border-slate-800">
              <tr>
                <th className="px-3 py-1.5">Tag</th>
                <th className="px-3 py-1.5 text-right">Debits</th>
                <th className="px-3 py-1.5 text-right">Credits</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
              {!dimData || dimData.by_dimension.length === 0 ? (
                <tr><td colSpan={3} className="px-3 py-6 text-center text-slate-400">No posted GL journal lines yet.</td></tr>
              ) : (
                dimData.by_dimension.map((row) => (
                  <tr key={row.dimension_value}>
                    <td className="px-3 py-1.5 font-mono font-medium text-slate-800 dark:text-slate-200">{row.dimension_value}</td>
                    <td className="px-3 py-1.5 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">{fmtCur(row.debit_cents, baseCur)}</td>
                    <td className="px-3 py-1.5 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">{fmtCur(row.credit_cents, baseCur)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="lg:col-span-2 rounded-md border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <div className="border-b border-slate-200 px-3.5 py-2.5 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:border-slate-800 dark:text-slate-400">
            Consolidated Account Activity
          </div>
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-100 text-[10px] uppercase tracking-wider text-slate-500 dark:border-slate-800">
              <tr>
                <th className="px-3 py-1.5">Account</th>
                <th className="px-3 py-1.5">Type</th>
                <th className="px-3 py-1.5 text-right">Debits</th>
                <th className="px-3 py-1.5 text-right">Credits</th>
                <th className="px-3 py-1.5 text-right">Net Balance</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
              {!dimData || dimData.accounts.length === 0 ? (
                <tr><td colSpan={5} className="px-3 py-6 text-center text-slate-400">Post a GL journal with dimension tags to inspect consolidated balances.</td></tr>
              ) : (
                dimData.accounts.map((a) => (
                  <tr key={a.code}>
                    <td className="px-3 py-1.5">
                      <span className="font-mono font-medium text-slate-900 dark:text-slate-100">{a.code}</span>{' '}
                      <span className="text-slate-600 dark:text-slate-300">{a.name}</span>
                    </td>
                    <td className="px-3 py-1.5 text-slate-500 dark:text-slate-400">{a.type}</td>
                    <td className="px-3 py-1.5 text-right font-mono tabular-nums">{fmtCur(a.debit_cents, baseCur)}</td>
                    <td className="px-3 py-1.5 text-right font-mono tabular-nums">{fmtCur(a.credit_cents, baseCur)}</td>
                    <td className="px-3 py-1.5 text-right font-mono font-semibold tabular-nums">{fmtCur(a.net_cents, baseCur)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
