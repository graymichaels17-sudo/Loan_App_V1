import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, ExternalLink, AlertTriangle, CheckCircle2, Lock, Calculator } from 'lucide-react';
import { apiFetch, todayStr } from '../../lib/api';
import { fmtCur } from './glTypes';

interface FxHistoryItem {
  id: number;
  effective_date: string;
  currency_code: string;
  units_per_usd: number;
  base_per_unit: number;
  source: 'RBZ_PORTAL' | 'MANUAL';
  captured_at: string;
  notes: string | null;
}

interface FctrPosition {
  account_id: number;
  account_code: string;
  account_name: string;
  account_type: string;
  currency_code: string;
  tx_net_cents: number;
  carrying_base_cents: number;
  closing_rate: number;
  revalued_base_cents: number;
  translation_delta_cents: number;
}

interface FctrSim {
  as_of_date: string;
  period: { code: string; name: string; status: string } | null;
  functional_currency: string;
  target_mode: 'OCI_FCTR' | 'PNL_FX';
  target_account: string;
  closing_rates: Record<string, number>;
  positions: FctrPosition[];
  net_delta_cents: number;
  has_material_delta: boolean;
  period_locked: boolean;
}

interface FctrRun {
  id: number;
  period_code: string;
  as_of_date: string;
  target_mode: 'OCI_FCTR' | 'PNL_FX';
  net_reserve_delta_cents: number;
  journal_no: string;
  rate_source: string;
  created_at: string;
}

interface Props {
  canEdit: boolean;
  canApprove: boolean;
  onRefresh: () => Promise<void>;
  notify: (msg: string, error?: boolean) => void;
}

interface ParsedRbzRate {
  currency_code: string;
  units_per_usd: number;
  base_per_unit: number;
  bid?: number;
  ask?: number;
  mid?: number;
  pair?: string;
}

interface CachedRbzSnapshot {
  fetched_at: string;
  effective_date: string;
  source_url: string;
  parsed_rates: ParsedRbzRate[];
}

export const GLFxFctrPanel: React.FC<Props> = ({ canEdit, canApprove, onRefresh, notify }) => {
  const [portalUrl, setPortalUrl] = useState('https://www.rbz.co.zw/');
  const [baseCur, setBaseCur] = useState('USD');
  const [effectiveDate, setEffectiveDate] = useState(todayStr());
  const [unitsPerUsd, setUnitsPerUsd] = useState<Record<string, string>>({
    ZiG: '26.3381',
    ZAR: '17.8730',
    EUR: '0.9360',
    GBP: '0.7834',
  });
  const [rbzQuotes, setRbzQuotes] = useState<Record<string, ParsedRbzRate>>({});
  const [lastCached, setLastCached] = useState<CachedRbzSnapshot | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncNotice, setSyncNotice] = useState<{ status: 'fetched' | 'manual_required'; message: string } | null>(null);
  const [rateSourceLabel, setRateSourceLabel] = useState('MANUAL (RBZ Verified)');
  const [history, setHistory] = useState<FxHistoryItem[]>([]);
  const [runs, setRuns] = useState<FctrRun[]>([]);

  // FCTR close state
  const [asOfDate, setAsOfDate] = useState(() => {
    const now = new Date();
    const last = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0));
    return last.toISOString().slice(0, 10);
  });
  const [targetMode, setTargetMode] = useState<'OCI_FCTR' | 'PNL_FX'>('OCI_FCTR');
  const [autoRevDate, setAutoRevDate] = useState('');
  const [sim, setSim] = useState<FctrSim | null>(null);
  const [busy, setBusy] = useState(false);

  const loadData = useCallback(async () => {
    try {
      const [fx, fctrRuns] = await Promise.all([
        apiFetch<{ portal_url: string; current_rates: Record<string, number>; functional_currency: string; history: FxHistoryItem[] }>('/api/gl/fx/history'),
        apiFetch<FctrRun[]>('/api/gl/fctr/runs'),
      ]);
      setPortalUrl(fx.portal_url || 'https://www.rbz.co.zw/');
      setBaseCur(fx.functional_currency || 'USD');
      setHistory(fx.history || []);
      setRuns(fctrRuns || []);
      const nextUnits: Record<string, string> = {};
      for (const [cur, basePerUnit] of Object.entries(fx.current_rates || {})) {
        if (cur === fx.functional_currency || !basePerUnit || basePerUnit <= 0) continue;
        nextUnits[cur] = (1 / basePerUnit).toFixed(4);
      }
      if (Object.keys(nextUnits).length > 0) setUnitsPerUsd(nextUnits);
    } catch (err: any) {
      notify(err.message || 'Failed to load FX history.', true);
    }
  }, [notify]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const toClosingBaseRates = () => {
    const map: Record<string, number> = {};
    for (const [cur, val] of Object.entries(unitsPerUsd)) {
      const n = Number(val);
      if (Number.isFinite(n) && n > 0) {
        map[cur] = Math.round((1 / n) * 1_000_000) / 1_000_000;
      }
    }
    return map;
  };

  const applyParsedRates = (rates: ParsedRbzRate[], sourceLabel: string) => {
    const next = { ...unitsPerUsd };
    const quotes: Record<string, ParsedRbzRate> = {};
    for (const r of rates) {
      next[r.currency_code] = r.units_per_usd.toFixed(4);
      quotes[r.currency_code] = r;
    }
    setUnitsPerUsd(next);
    setRbzQuotes(quotes);
    setRateSourceLabel(sourceLabel);
  };

  const handleSyncRbz = async () => {
    try {
      setSyncing(true);
      setSyncNotice(null);
      const res = await apiFetch<{
        status: 'fetched' | 'manual_required';
        portal_url: string;
        parsed_rates: ParsedRbzRate[];
        last_cached?: CachedRbzSnapshot | null;
        message: string;
      }>('/api/gl/fx/sync-rbz', {
        method: 'POST',
        json: { apply: false },
      });
      setPortalUrl(res.portal_url || 'https://www.rbz.co.zw/');
      setLastCached(res.last_cached || null);
      setSyncNotice({ status: res.status, message: res.message });
      if (res.status === 'fetched' && res.parsed_rates.length > 0) {
        applyParsedRates(res.parsed_rates, 'RBZ_PORTAL');
      }
    } catch (err: any) {
      notify(err.message || 'RBZ sync check failed.', true);
    } finally {
      setSyncing(false);
    }
  };

  const handleSaveRates = async () => {
    try {
      setBusy(true);
      const rates = Object.entries(unitsPerUsd)
        .map(([currency_code, val]) => ({ currency_code, units_per_usd: Number(val) }))
        .filter((r) => Number.isFinite(r.units_per_usd) && r.units_per_usd > 0);
      await apiFetch('/api/gl/fx/rates', {
        method: 'POST',
        json: { effective_date: effectiveDate, rates, notes: 'Verified against RBZ official portal' },
      });
      setRateSourceLabel('RBZ Verified Closing');
      await Promise.all([loadData(), onRefresh()]);
      notify('Closing exchange rates saved and logged to FX rate history.');
    } catch (err: any) {
      notify(err.message, true);
    } finally {
      setBusy(false);
    }
  };

  const handlePreviewFctr = async () => {
    try {
      setBusy(true);
      const res = await apiFetch<FctrSim>('/api/gl/fctr/preview', {
        method: 'POST',
        json: {
          as_of_date: asOfDate,
          closing_rates: toClosingBaseRates(),
          target_mode: targetMode,
        },
      });
      setSim(res);
    } catch (err: any) {
      notify(err.message, true);
    } finally {
      setBusy(false);
    }
  };

  const handlePostFctr = async () => {
    try {
      setBusy(true);
      const res = await apiFetch<{ journal: { journal_no: string }; simulation: FctrSim }>('/api/gl/fctr/post', {
        method: 'POST',
        json: {
          as_of_date: asOfDate,
          closing_rates: toClosingBaseRates(),
          target_mode: targetMode,
          rate_source: rateSourceLabel,
          auto_reverse_date: autoRevDate || null,
        },
      });
      notify(`Posted month-end FCTR close journal ${res.journal.journal_no}.`);
      setSim(null);
      await Promise.all([loadData(), onRefresh()]);
    } catch (err: any) {
      notify(err.message, true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-2">
        {/* RBZ Official Portal Sync */}
        <div className="rounded-md border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-start justify-between gap-2 border-b border-slate-200 pb-2.5 dark:border-slate-800">
            <div>
              <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                RBZ Official Exchange Rates
              </h3>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                Fetch or verify interbank closing rates from the Reserve Bank of Zimbabwe portal.
              </p>
            </div>
            <a
              href={portalUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex shrink-0 items-center gap-1 rounded border border-slate-300 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              RBZ Portal <ExternalLink className="h-3 w-3" />
            </a>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!canEdit || syncing}
              onClick={handleSyncRbz}
              className="inline-flex items-center gap-1.5 rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-40 dark:bg-slate-100 dark:text-slate-900"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
              {syncing ? 'Checking RBZ...' : 'Fetch from RBZ Portal'}
            </button>
            <input
              type="date"
              value={effectiveDate}
              onChange={(e) => setEffectiveDate(e.target.value)}
              className="rounded border border-slate-300 bg-white px-2 py-1 font-mono text-xs dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </div>

          {syncNotice && (
            <div
              className={`mt-3 space-y-2 rounded border p-2.5 text-xs ${
                syncNotice.status === 'fetched'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300'
                  : 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300'
              }`}
            >
              <div className="flex items-start gap-2">
                {syncNotice.status === 'fetched' ? (
                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                ) : (
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                )}
                <span>{syncNotice.message}</span>
              </div>
              {syncNotice.status === 'manual_required' && lastCached && lastCached.parsed_rates.length > 0 && canEdit && (
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-amber-200/80 pt-2 dark:border-amber-800/60">
                  <span className="font-mono text-[11px]">
                    Last live snapshot: {new Date(lastCached.fetched_at).toLocaleString()} ({lastCached.parsed_rates.map((r) => `${r.currency_code}=${r.units_per_usd.toFixed(4)}`).join(', ')})
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      applyParsedRates(lastCached.parsed_rates, 'RBZ_PORTAL');
                      notify('Loaded last live RBZ snapshot into the table. Review and save.');
                    }}
                    className="rounded border border-amber-400 bg-white px-2.5 py-1 text-[11px] font-medium text-amber-900 hover:bg-amber-100/60 dark:border-amber-700 dark:bg-slate-900 dark:text-amber-200"
                  >
                    Load Last Snapshot
                  </button>
                </div>
              )}
            </div>
          )}

          <div className="mt-3 overflow-x-auto rounded border border-slate-200 dark:border-slate-800">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-[10px] uppercase tracking-wider text-slate-500 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-400">
                <tr>
                  <th className="px-3 py-1.5">Currency</th>
                  <th className="px-3 py-1.5 text-right">Units per 1 {baseCur}</th>
                  <th className="px-3 py-1.5 text-right">{baseCur} per 1 Unit</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                {Object.entries(unitsPerUsd).map(([cur, val]) => {
                  const num = Number(val);
                  const inv = Number.isFinite(num) && num > 0 ? (1 / num).toFixed(6) : '—';
                  const q = rbzQuotes[cur];
                  return (
                    <tr key={cur}>
                      <td className="px-3 py-1.5">
                        <div className="font-mono font-medium text-slate-900 dark:text-slate-100">{cur}</div>
                        {q?.bid && q?.ask && q?.mid && (
                          <div className="font-mono text-[10px] text-slate-400">
                            {q.pair} Bid {q.bid.toFixed(4)} · Ask {q.ask.toFixed(4)} · Mid {q.mid.toFixed(4)}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-1 text-right">
                        <input
                          type="number"
                          step="0.0001"
                          min="0.0001"
                          disabled={!canEdit}
                          value={val}
                          onChange={(e) => setUnitsPerUsd((prev) => ({ ...prev, [cur]: e.target.value }))}
                          className="w-28 rounded border border-slate-300 bg-white px-2 py-0.5 text-right font-mono tabular-nums disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                        />
                      </td>
                      <td className="px-3 py-1.5 text-right font-mono tabular-nums text-slate-500 dark:text-slate-400">
                        {inv}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {canEdit && (
            <div className="mt-3 flex justify-end">
              <button
                type="button"
                disabled={busy}
                onClick={handleSaveRates}
                className="rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700"
              >
                Save & Apply Closing Rates
              </button>
            </div>
          )}
        </div>

        {/* Month-End FCTR Close (IAS 21) */}
        <div className="rounded-md border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <div className="border-b border-slate-200 pb-2.5 dark:border-slate-800">
            <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
              Month-End FCTR Close (IAS 21)
            </h3>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Revalues foreign-currency monetary Asset &amp; Liability balances at closing rates and posts the net translation reserve movement.
            </p>
          </div>

          <div className="mt-3 grid gap-3 sm:grid-cols-2 text-xs">
            <div>
              <label className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500">Month-End As-Of Date</label>
              <input
                type="date"
                value={asOfDate}
                onChange={(e) => setAsOfDate(e.target.value)}
                className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>
            <div>
              <label className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500">Translation Target</label>
              <select
                value={targetMode}
                onChange={(e) => setTargetMode(e.target.value as 'OCI_FCTR' | 'PNL_FX')}
                className="mt-1 w-full rounded border border-slate-300 bg-white px-2 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              >
                <option value="OCI_FCTR">3300 — FCTR Equity Reserve (OCI)</option>
                <option value="PNL_FX">4700 / 5800 — P&amp;L FX Gain / Loss</option>
              </select>
            </div>
            <div className="sm:col-span-2">
              <label className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                Optional Auto-Reverse Date (Next Month Opening)
              </label>
              <input
                type="date"
                value={autoRevDate}
                onChange={(e) => setAutoRevDate(e.target.value)}
                className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={handlePreviewFctr}
              className="inline-flex items-center gap-1.5 rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            >
              <Calculator className="h-3.5 w-3.5" /> Simulate FCTR Revaluation
            </button>
            <button
              type="button"
              disabled={!canApprove || !sim || !sim.has_material_delta || sim.period_locked || busy}
              onClick={handlePostFctr}
              className="inline-flex items-center gap-1.5 rounded bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-slate-100 dark:text-slate-900"
            >
              <Lock className="h-3.5 w-3.5" /> Post Month-End FCTR Close
            </button>
          </div>
          {!canApprove && (
            <p className="mt-2 text-[11px] text-slate-400">Posting month-end FCTR close requires Accounting approval permission.</p>
          )}

          {sim && (
            <div className="mt-4 space-y-2 rounded border border-slate-200 bg-slate-50 p-3 text-xs dark:border-slate-800 dark:bg-slate-950/50">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-slate-800 dark:text-slate-200">
                  Target: {sim.target_account}
                </span>
                <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                  Net Delta: {fmtCur(sim.net_delta_cents, sim.functional_currency)}
                </span>
              </div>
              {sim.period_locked && (
                <p className="text-rose-600 dark:text-rose-400">Period {sim.period?.name} is CLOSED — unlock before posting FCTR close.</p>
              )}
              {sim.positions.length === 0 ? (
                <p className="text-slate-500 dark:text-slate-400">
                  No open foreign-currency monetary Asset or Liability balances dated on or before {sim.as_of_date}. Post foreign-currency journals (e.g. ZiG, ZAR, EUR) to calculate translation reserves.
                </p>
              ) : (
                <div className="overflow-x-auto rounded border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
                  <table className="w-full text-left text-[11px]">
                    <thead className="border-b border-slate-200 bg-slate-50 text-[10px] uppercase text-slate-500 dark:border-slate-800 dark:bg-slate-950">
                      <tr>
                        <th className="px-2 py-1">Account</th>
                        <th className="px-2 py-1">CCY</th>
                        <th className="px-2 py-1 text-right">Tx Net</th>
                        <th className="px-2 py-1 text-right">Carrying</th>
                        <th className="px-2 py-1 text-right">Revalued</th>
                        <th className="px-2 py-1 text-right">Delta</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                      {sim.positions.map((p) => (
                        <tr key={`${p.account_id}-${p.currency_code}`}>
                          <td className="px-2 py-1 font-mono">{p.account_code} {p.account_name}</td>
                          <td className="px-2 py-1 font-mono">{p.currency_code}</td>
                          <td className="px-2 py-1 text-right font-mono tabular-nums">{fmtCur(p.tx_net_cents, p.currency_code)}</td>
                          <td className="px-2 py-1 text-right font-mono tabular-nums">{fmtCur(p.carrying_base_cents, sim.functional_currency)}</td>
                          <td className="px-2 py-1 text-right font-mono tabular-nums">{fmtCur(p.revalued_base_cents, sim.functional_currency)}</td>
                          <td className={`px-2 py-1 text-right font-mono font-semibold tabular-nums ${p.translation_delta_cents >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
                            {fmtCur(p.translation_delta_cents, sim.functional_currency)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* History Tables */}
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-md border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <div className="border-b border-slate-200 px-3.5 py-2 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:border-slate-800">
            FCTR Close Run History
          </div>
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-100 text-[10px] uppercase text-slate-400 dark:border-slate-800">
              <tr>
                <th className="px-3 py-1.5">Period</th>
                <th className="px-3 py-1.5">Journal</th>
                <th className="px-3 py-1.5">Target</th>
                <th className="px-3 py-1.5 text-right">Net Delta</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
              {runs.length === 0 ? (
                <tr><td colSpan={4} className="px-3 py-6 text-center text-slate-400">No month-end FCTR runs posted yet.</td></tr>
              ) : (
                runs.map((r) => (
                  <tr key={r.id}>
                    <td className="px-3 py-1.5 font-mono">{r.period_code} ({r.as_of_date})</td>
                    <td className="px-3 py-1.5 font-mono font-semibold text-slate-900 dark:text-slate-100">{r.journal_no}</td>
                    <td className="px-3 py-1.5 font-mono text-slate-500">{r.target_mode}</td>
                    <td className="px-3 py-1.5 text-right font-mono tabular-nums">{fmtCur(r.net_reserve_delta_cents, baseCur)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="rounded-md border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <div className="border-b border-slate-200 px-3.5 py-2 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:border-slate-800">
            Recorded FX Rate Audit Log
          </div>
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-100 text-[10px] uppercase text-slate-400 dark:border-slate-800">
              <tr>
                <th className="px-3 py-1.5">Date</th>
                <th className="px-3 py-1.5">Pair</th>
                <th className="px-3 py-1.5 text-right">Units / {baseCur}</th>
                <th className="px-3 py-1.5">Source</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
              {history.length === 0 ? (
                <tr><td colSpan={4} className="px-3 py-6 text-center text-slate-400">No FX rates recorded yet.</td></tr>
              ) : (
                history.slice(0, 12).map((h) => (
                  <tr key={h.id}>
                    <td className="px-3 py-1.5 font-mono">{h.effective_date}</td>
                    <td className="px-3 py-1.5 font-mono">{baseCur}/{h.currency_code}</td>
                    <td className="px-3 py-1.5 text-right font-mono tabular-nums">{h.units_per_usd.toFixed(4)}</td>
                    <td className="px-3 py-1.5 font-mono text-[10px] text-slate-500">{h.source}</td>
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
