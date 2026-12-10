import {
  store,
  FixedAsset,
  AssetDepreciationRun,
  nextId,
  nextSequenceNumber,
  nowIso,
  todayIso,
} from '../store.js';
import { roundCents } from '../money.js';
import * as accounting from './accounting.js';

export function listAssets(opts?: { status?: string; category?: string }) {
  return store.fixed_assets
    .filter((a) => {
      if (opts?.status && a.status !== opts.status) return false;
      if (opts?.category && a.category !== opts.category) return false;
      return true;
    })
    .sort((a, b) => b.id - a.id)
    .map((a) => {
      const nbv = Math.max(0, roundCents(a.purchase_cost - a.accumulated_depreciation));
      const depreciable = Math.max(0, roundCents(a.purchase_cost - a.salvage_value));
      const pct = depreciable > 0 ? Math.min(100, Math.round((a.accumulated_depreciation / depreciable) * 100)) : 100;
      const monthlyRate =
        a.status === 'Active' && a.useful_life_months > 0
          ? a.depreciation_method === 'straight_line'
            ? roundCents(depreciable / a.useful_life_months)
            : roundCents((nbv * 2) / a.useful_life_months)
          : 0;
      return {
        ...a,
        net_book_value: nbv,
        depreciated_pct: pct,
        estimated_monthly_depreciation: monthlyRate,
      };
    });
}

export function registerAsset(
  data: {
    name: string;
    category: FixedAsset['category'];
    purchase_date?: string;
    purchase_cost: number;
    salvage_value?: number;
    useful_life_months: number;
    depreciation_method?: 'straight_line' | 'declining_balance';
    funding_account?: string;
    location?: string | null;
    serial_no?: string | null;
    notes?: string | null;
  },
  userId: number | null = null
) {
  const name = (data.name || '').trim();
  if (!name) throw new Error('Asset name is required.');
  const cost = roundCents(data.purchase_cost);
  if (cost <= 0) throw new Error('Purchase cost must be positive.');
  const salvage = roundCents(data.salvage_value || 0);
  if (salvage >= cost) throw new Error('Salvage value must be less than purchase cost.');
  const life = Math.max(1, Math.trunc(Number(data.useful_life_months || 36)));
  const purchaseDate = data.purchase_date || todayIso();

  const assetNo = nextSequenceNumber(store.fixed_assets, 'asset_no', 'AST', 5);
  const asset: FixedAsset = {
    id: nextId('fixed_assets'),
    asset_no: assetNo,
    name,
    category: data.category || 'Other',
    purchase_date: purchaseDate,
    purchase_cost: cost,
    salvage_value: salvage,
    useful_life_months: life,
    depreciation_method: data.depreciation_method || 'straight_line',
    accumulated_depreciation: 0,
    location: data.location ?? null,
    serial_no: data.serial_no ?? null,
    status: 'Active',
    disposal_date: null,
    disposal_proceeds: null,
    notes: data.notes ?? null,
    created_by: userId,
    created_at: nowIso(),
  };
  store.fixed_assets.push(asset);

  const offsetAccount = data.funding_account || '1000';
  accounting.postJournal({
    entry_date: purchaseDate,
    description: `Fixed asset acquisition - ${assetNo} (${name})`,
    lines: [
      { account: '1500', debit: cost, credit: 0 },
      { account: offsetAccount, debit: 0, credit: cost },
    ],
    source_type: 'fixed_asset_purchase',
    source_id: asset.id,
    reference: assetNo,
    created_by: userId,
    location: data.location ?? null,
  });

  return listAssets().find((a) => a.id === asset.id)!;
}

export function runMonthlyDepreciation(periodYm?: string, runDate?: string, userId: number | null = null) {
  const dt = runDate || todayIso();
  const ym = periodYm || dt.slice(0, 7);

  if (store.asset_depreciation_runs.some((r) => r.period_ym === ym)) {
    throw new Error(`Depreciation for period ${ym} has already been posted.`);
  }

  let totalDepr = 0;
  let assetCount = 0;

  for (const a of store.fixed_assets) {
    if (a.status !== 'Active') continue;
    if (a.purchase_date.slice(0, 7) > ym) continue;
    const maxDepr = roundCents(a.purchase_cost - a.salvage_value);
    const remaining = roundCents(maxDepr - a.accumulated_depreciation);
    if (remaining <= 0) {
      a.status = 'FullyDepreciated';
      continue;
    }

    const nbv = roundCents(a.purchase_cost - a.accumulated_depreciation);
    let charge =
      a.depreciation_method === 'straight_line'
        ? roundCents(maxDepr / a.useful_life_months)
        : roundCents((nbv * 2) / a.useful_life_months);

    if (charge <= 0) charge = remaining;
    if (charge > remaining) charge = remaining;

    a.accumulated_depreciation = roundCents(a.accumulated_depreciation + charge);
    if (a.accumulated_depreciation >= maxDepr) {
      a.status = 'FullyDepreciated';
    }
    totalDepr += charge;
    assetCount += 1;
  }

  if (totalDepr <= 0) {
    throw new Error('No eligible active assets require depreciation for this period.');
  }

  const journalId = accounting.postJournal({
    entry_date: dt,
    description: `Monthly depreciation run (${ym}) - ${assetCount} assets`,
    lines: [
      { account: '5300', debit: totalDepr, credit: 0 },
      { account: '1590', debit: 0, credit: totalDepr },
    ],
    source_type: 'asset_depreciation',
    reference: `DEPR-${ym}`,
    created_by: userId,
  });

  const run: AssetDepreciationRun = {
    id: nextId('asset_depreciation_runs'),
    period_ym: ym,
    run_date: dt,
    asset_count: assetCount,
    total_amount: totalDepr,
    journal_entry_id: journalId,
    created_by: userId,
    created_at: nowIso(),
  };
  store.asset_depreciation_runs.push(run);
  return run;
}

export function disposeAsset(
  assetId: number,
  opts: { disposal_date?: string; proceeds: number; target_account?: string; notes?: string },
  userId: number | null = null
) {
  const a = store.fixed_assets.find((x) => x.id === assetId);
  if (!a) throw new Error('Asset not found.');
  if (a.status === 'Disposed') throw new Error('Asset is already disposed.');

  const dt = opts.disposal_date || todayIso();
  const proceeds = roundCents(opts.proceeds || 0);
  const accum = a.accumulated_depreciation;
  const nbv = roundCents(a.purchase_cost - accum);
  const gainOrLoss = roundCents(proceeds - nbv);

  const lines: accounting.JournalLineInput[] = [];
  if (proceeds > 0) {
    lines.push({ account: opts.target_account || '1000', debit: proceeds, credit: 0 });
  }
  if (accum > 0) {
    lines.push({ account: '1590', debit: accum, credit: 0 });
  }
  lines.push({ account: '1500', debit: 0, credit: a.purchase_cost });

  if (gainOrLoss > 0) {
    lines.push({ account: '4300', debit: 0, credit: gainOrLoss, memo: 'Gain on asset disposal' });
  } else if (gainOrLoss < 0) {
    lines.push({ account: '5900', debit: -gainOrLoss, credit: 0, memo: 'Loss on asset disposal' });
  }

  accounting.postJournal({
    entry_date: dt,
    description: `Fixed asset disposal - ${a.asset_no} (${a.name})`,
    lines,
    source_type: 'asset_disposal',
    source_id: a.id,
    reference: `DISP-${a.asset_no}`,
    created_by: userId,
  });

  a.status = 'Disposed';
  a.disposal_date = dt;
  a.disposal_proceeds = proceeds;
  if (opts.notes) a.notes = opts.notes;
  return { asset: listAssets().find((x) => x.id === a.id)!, gain_or_loss: gainOrLoss };
}

export function listDepreciationRuns() {
  return [...store.asset_depreciation_runs].sort((a, b) => b.id - a.id);
}

export function assetsSummary() {
  const nonDisposed = store.fixed_assets.filter((a) => a.status !== 'Disposed');
  const totalCost = nonDisposed.reduce((s, a) => s + a.purchase_cost, 0);
  const totalAccum = nonDisposed.reduce((s, a) => s + a.accumulated_depreciation, 0);
  return {
    total_assets: store.fixed_assets.length,
    active_assets: nonDisposed.length,
    gross_cost: totalCost,
    accumulated_depreciation: totalAccum,
    net_book_value: roundCents(totalCost - totalAccum),
  };
}
