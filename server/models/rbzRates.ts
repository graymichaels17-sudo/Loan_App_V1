import { store, nextId, nowIso, todayIso, User, FxRateHistoryRow } from '../store.js';
import * as audit from './audit.js';

export const RBZ_PORTAL_URL = 'https://www.rbz.co.zw/';
const ALLOWED_RBZ_HOSTS = new Set(['www.rbz.co.zw', 'rbz.co.zw']);

export interface ParsedRateEntry {
  currency_code: string;
  units_per_usd: number;
  base_per_unit: number;
  label: string;
  bid?: number;
  ask?: number;
  mid?: number;
  pair?: string;
}

interface CachedRbzSnapshot {
  fetched_at: string;
  effective_date: string;
  source_url: string;
  parsed_rates: ParsedRateEntry[];
}

// Holds only real rates successfully fetched from rbz.co.zw during this server run (never fabricated).
let lastRbzSnapshot: CachedRbzSnapshot | null = null;

function round6(n: number): number {
  return Math.round(n * 1_000_000) / 1_000_000;
}

function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}

function isBotChallengePage(html: string): boolean {
  const lower = html.toLowerCase();
  return (
    lower.includes('radware captcha') ||
    lower.includes('captcha.perfdrive.com') ||
    lower.includes('shieldsquare') ||
    lower.includes('cf-browser-verification')
  );
}

interface TripleQuote {
  bid: number;
  ask: number;
  mid: number;
}

/**
 * Safely extract RBZ's official interbank table quotes from tag-stripped HTML.
 * RBZ homepage publishes quotes against ZWG in Bid / Ask / Average (Mid) order:
 *   USD/ZWG  25.8113  26.8649  26.3381
 *   GBP/ZWG  32.9429  34.2984  33.6207
 *   EUR/ZWG  27.5742  28.7051  28.1397
 *   ZWG/ZAR   0.6649   0.6923   0.6786
 *   BWP/ZWG   1.7035   1.9584   1.8310
 */
function parseRbzHtmlRates(html: string): ParsedRateEntry[] {
  const text = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ');

  const matchTriple = (pairPattern: RegExp): TripleQuote | null => {
    const m = text.match(pairPattern);
    if (!m) return null;
    const bid = Number((m[1] || '').replace(/,/g, ''));
    const ask = Number((m[2] || '').replace(/,/g, ''));
    const mid = Number((m[3] || '').replace(/,/g, ''));
    if (!Number.isFinite(bid) || !Number.isFinite(ask) || !Number.isFinite(mid)) return null;
    if (bid <= 0 || ask <= 0 || mid <= 0) return null;
    return { bid, ask, mid };
  };

  const results: ParsedRateEntry[] = [];

  // 1. USD/ZWG (direct quote: ZWG units per 1 USD)
  const usdZwg = matchTriple(/USD\s*\/\s*(?:ZWG|ZiG)\s+(\d{1,4}\.\d{2,6})\s+(\d{1,4}\.\d{2,6})\s+(\d{1,4}\.\d{2,6})/i);
  if (usdZwg && usdZwg.mid >= 1 && usdZwg.mid <= 10_000) {
    results.push({
      currency_code: 'ZiG',
      units_per_usd: round4(usdZwg.mid),
      base_per_unit: round6(1 / usdZwg.mid),
      label: 'Zimbabwe Gold (ZiG / ZWG)',
      bid: round4(usdZwg.bid),
      ask: round4(usdZwg.ask),
      mid: round4(usdZwg.mid),
      pair: 'USD/ZWG',
    });

    // Derive USD cross-rates using RBZ mid quotes
    const gbpZwg = matchTriple(/GBP\s*\/\s*(?:ZWG|ZiG)\s+(\d{1,4}\.\d{2,6})\s+(\d{1,4}\.\d{2,6})\s+(\d{1,4}\.\d{2,6})/i);
    if (gbpZwg && gbpZwg.mid > 0) {
      const usdPerGbp = gbpZwg.mid / usdZwg.mid;
      if (usdPerGbp >= 0.5 && usdPerGbp <= 3.0) {
        results.push({
          currency_code: 'GBP',
          units_per_usd: round4(1 / usdPerGbp),
          base_per_unit: round6(usdPerGbp),
          label: 'British Pound (GBP)',
          bid: round4(gbpZwg.bid),
          ask: round4(gbpZwg.ask),
          mid: round4(gbpZwg.mid),
          pair: 'GBP/ZWG',
        });
      }
    }

    const eurZwg = matchTriple(/EUR\s*\/\s*(?:ZWG|ZiG)\s+(\d{1,4}\.\d{2,6})\s+(\d{1,4}\.\d{2,6})\s+(\d{1,4}\.\d{2,6})/i);
    if (eurZwg && eurZwg.mid > 0) {
      const usdPerEur = eurZwg.mid / usdZwg.mid;
      if (usdPerEur >= 0.5 && usdPerEur <= 2.5) {
        results.push({
          currency_code: 'EUR',
          units_per_usd: round4(1 / usdPerEur),
          base_per_unit: round6(usdPerEur),
          label: 'Euro (EUR)',
          bid: round4(eurZwg.bid),
          ask: round4(eurZwg.ask),
          mid: round4(eurZwg.mid),
          pair: 'EUR/ZWG',
        });
      }
    }

    const zwgZar = matchTriple(/(?:ZWG|ZiG)\s*\/\s*ZAR\s+(\d{1,3}\.\d{2,6})\s+(\d{1,3}\.\d{2,6})\s+(\d{1,3}\.\d{2,6})/i);
    if (zwgZar && zwgZar.mid > 0) {
      const zarPerUsd = usdZwg.mid * zwgZar.mid;
      if (zarPerUsd >= 5 && zarPerUsd <= 100) {
        results.push({
          currency_code: 'ZAR',
          units_per_usd: round4(zarPerUsd),
          base_per_unit: round6(1 / zarPerUsd),
          label: 'South African Rand (ZAR)',
          bid: round4(zwgZar.bid),
          ask: round4(zwgZar.ask),
          mid: round4(zwgZar.mid),
          pair: 'ZWG/ZAR',
        });
      }
    }

    const bwpZwg = matchTriple(/BWP\s*\/\s*(?:ZWG|ZiG)\s+(\d{1,4}\.\d{2,6})\s+(\d{1,4}\.\d{2,6})\s+(\d{1,4}\.\d{2,6})/i);
    if (bwpZwg && bwpZwg.mid > 0) {
      const bwpPerUsd = usdZwg.mid / bwpZwg.mid;
      if (bwpPerUsd >= 5 && bwpPerUsd <= 50) {
        results.push({
          currency_code: 'BWP',
          units_per_usd: round4(bwpPerUsd),
          base_per_unit: round6(1 / bwpPerUsd),
          label: 'Botswana Pula (BWP)',
          bid: round4(bwpZwg.bid),
          ask: round4(bwpZwg.ask),
          mid: round4(bwpZwg.mid),
          pair: 'BWP/ZWG',
        });
      }
    }
  } else {
    // Fallback if RBZ layout changes to single-rate USD/ZWG format
    const single = text.match(/(?:USD\s*\/\s*(?:ZWG|ZiG)|(?:ZWG|ZiG)\s*\/\s*USD)[^0-9]{0,45}(\d{1,4}\.\d{2,6})/i);
    if (single) {
      const val = Number(single[1]);
      if (Number.isFinite(val) && val >= 1 && val <= 10_000) {
        results.push({
          currency_code: 'ZiG',
          units_per_usd: round4(val),
          base_per_unit: round6(1 / val),
          label: 'Zimbabwe Gold (ZiG / ZWG)',
          mid: round4(val),
          pair: 'USD/ZWG',
        });
      }
    }
  }

  return results;
}

async function fetchAllowlistedRbz(urlStr: string): Promise<{ html: string; challenge: boolean }> {
  const parsed = new URL(urlStr);
  if (parsed.protocol !== 'https:' || !ALLOWED_RBZ_HOSTS.has(parsed.hostname)) {
    throw new Error('Blocked non-RBZ URL.');
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 9000);
  try {
    const res = await fetch(urlStr, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': 'MicrofinanceManager-TreasurySync/1.1 (+https://www.rbz.co.zw/)',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
        'Cache-Control': 'no-cache',
      },
    });
    if (!res.ok) {
      throw new Error(`RBZ portal responded with HTTP ${res.status}.`);
    }
    const finalUrl = new URL(res.url);
    if (!ALLOWED_RBZ_HOSTS.has(finalUrl.hostname)) {
      throw new Error('RBZ redirect left allowlisted domain.');
    }
    const buf = await res.arrayBuffer();
    if (buf.byteLength > 2_000_000) {
      throw new Error('RBZ response exceeded maximum size limit.');
    }
    const html = new TextDecoder('utf-8').decode(buf);
    return { html, challenge: isBotChallengePage(html) };
  } finally {
    clearTimeout(timeout);
  }
}

export function listFxRateHistory(): FxRateHistoryRow[] {
  return [...store.fx_rate_history].sort((a, b) => b.id - a.id).slice(0, 100);
}

export function getLastRbzSnapshot(): CachedRbzSnapshot | null {
  return lastRbzSnapshot;
}

const RBZ_SNAPSHOT_TTL_MS = 30 * 60 * 1000;
let inflightRbzPromise: Promise<Awaited<ReturnType<typeof syncRatesFromRbzPortalInternal>>> | null = null;

async function syncRatesFromRbzPortalInternal(user: User | null, apply = false) {
  const checkedAt = nowIso();
  const effectiveDate = todayIso();

  let parsedRates: ParsedRateEntry[] = [];
  let sourceUrl: string = RBZ_PORTAL_URL;
  let failureReason = '';

  try {
    const { html, challenge } = await fetchAllowlistedRbz(RBZ_PORTAL_URL);
    if (challenge) {
      failureReason = 'RBZ portal returned a Radware bot-verification challenge on this request';
    } else {
      parsedRates = parseRbzHtmlRates(html);
      if (parsedRates.length === 0) {
        failureReason = 'no inline exchange-rate table found on the RBZ page';
      }
    }
  } catch (err) {
    failureReason = err instanceof Error ? err.message : String(err);
  }

  if (parsedRates.length === 0) {
    return {
      status: 'manual_required' as const,
      portal_url: RBZ_PORTAL_URL,
      checked_at: checkedAt,
      effective_date: effectiveDate,
      parsed_rates: [],
      last_cached: lastRbzSnapshot,
      applied: false,
      current_rates: { ...store.gl_settings.fx_rates },
      message: `Live RBZ sync paused (${failureReason}). Open the official RBZ portal to verify today’s closing rates${
        lastRbzSnapshot ? ', or load the last live RBZ snapshot captured on this server below' : ' and enter them below'
      }.`,
    };
  }

  lastRbzSnapshot = {
    fetched_at: checkedAt,
    effective_date: effectiveDate,
    source_url: sourceUrl,
    parsed_rates: parsedRates,
  };

  if (apply && user) {
    recordFxRates(
      effectiveDate,
      parsedRates.map((r) => ({ currency_code: r.currency_code, units_per_usd: r.units_per_usd })),
      'RBZ_PORTAL',
      user,
      sourceUrl,
      'Fetched live Mid rates from official RBZ portal'
    );
  }

  return {
    status: 'fetched' as const,
    portal_url: sourceUrl,
    checked_at: checkedAt,
    effective_date: effectiveDate,
    parsed_rates: parsedRates,
    last_cached: lastRbzSnapshot,
    applied: apply && Boolean(user),
    current_rates: { ...store.gl_settings.fx_rates },
    message: `Fetched ${parsedRates.length} live Mid rate(s) (${parsedRates.map((r) => r.currency_code).join(', ')}) from RBZ${
      apply && user ? ' and applied to GL FX settings' : ''
    }. Review and click "Save & Apply Closing Rates" to log them.`,
  };
}

/**
 * Attempts a live fetch from the official Reserve Bank of Zimbabwe (RBZ) homepage
 * where the daily Bid / Ask / Mid table is published. Detects Radware bot-verification
 * challenges honestly and never fabricates rates.
 */
export async function syncRatesFromRbzPortal(user: User, apply = false) {
  if (!inflightRbzPromise) {
    inflightRbzPromise = syncRatesFromRbzPortalInternal(user, apply).finally(() => {
      inflightRbzPromise = null;
    });
  }
  return inflightRbzPromise;
}

export interface DateFxRateEntry {
  currency_code: string;
  base_per_unit: number;
  units_per_usd: number;
  rate_date: string;
  source: 'RBZ_PORTAL' | 'FX_HISTORY' | 'RBZ_LATEST_CACHED' | 'SYSTEM_DEFAULT';
  is_exact_date: boolean;
}

/**
 * Resolve FX rates for a specific posting date.
 * - Prefers exact-date entries recorded in fx_rate_history (RBZ_PORTAL over MANUAL).
 * - For today (or if no live snapshot exists yet), fetches live rates from rbz.co.zw
 *   (with deduplication & 30-min TTL to avoid Radware throttling).
 * - For historical dates without an exact recorded rate, transparently reports the
 *   closest prior recorded rate or latest live RBZ snapshot with its real date.
 */
export async function getRatesForDate(requestedDateRaw: string, user?: User) {
  const today = todayIso();
  const requestedDate = /^\d{4}-\d{2}-\d{2}$/.test(requestedDateRaw) ? requestedDateRaw : today;
  const baseCur = store.gl_settings.functional_currency;

  const isSnapshotFresh =
    lastRbzSnapshot &&
    Date.now() - new Date(lastRbzSnapshot.fetched_at).getTime() < RBZ_SNAPSHOT_TTL_MS &&
    lastRbzSnapshot.effective_date === today;

  // Attempt live RBZ fetch automatically if today's live quote isn't cached yet
  let liveStatus: 'cached' | 'fetched' | 'manual_required' | 'skipped' = 'skipped';
  let liveMessage = '';
  const hasExactTodayRbz = store.fx_rate_history.some(
    (h) => h.effective_date === requestedDate && h.source === 'RBZ_PORTAL'
  );
  if (!hasExactTodayRbz && (requestedDate === today || !lastRbzSnapshot) && !isSnapshotFresh) {
    if (!inflightRbzPromise) {
      inflightRbzPromise = syncRatesFromRbzPortalInternal(user || null, false).finally(() => {
        inflightRbzPromise = null;
      });
    }
    const res = await inflightRbzPromise;
    liveStatus = res.status;
    liveMessage = res.message;
  } else if (isSnapshotFresh) {
    liveStatus = 'cached';
  }

  const allCurrencies = new Set<string>(Object.keys(store.gl_settings.fx_rates || {}));
  allCurrencies.add('ZiG');
  allCurrencies.add('ZAR');
  allCurrencies.add('EUR');
  allCurrencies.add('GBP');
  allCurrencies.add('BWP');
  for (const h of store.fx_rate_history) allCurrencies.add(h.currency_code);
  if (lastRbzSnapshot) {
    for (const r of lastRbzSnapshot.parsed_rates) allCurrencies.add(r.currency_code);
  }
  allCurrencies.delete(baseCur);

  const rates: Record<string, DateFxRateEntry> = {};

  for (const cur of allCurrencies) {
    // 1. Exact date in fx_rate_history (prefer RBZ_PORTAL, then latest id)
    const exactHist = store.fx_rate_history
      .filter((h) => h.currency_code === cur && h.effective_date === requestedDate)
      .sort((a, b) => {
        if (a.source === 'RBZ_PORTAL' && b.source !== 'RBZ_PORTAL') return -1;
        if (b.source === 'RBZ_PORTAL' && a.source !== 'RBZ_PORTAL') return 1;
        return b.id - a.id;
      })[0];

    if (exactHist) {
      rates[cur] = {
        currency_code: cur,
        base_per_unit: exactHist.base_per_unit,
        units_per_usd: exactHist.units_per_usd,
        rate_date: exactHist.effective_date,
        source: exactHist.source === 'RBZ_PORTAL' ? 'RBZ_PORTAL' : 'FX_HISTORY',
        is_exact_date: true,
      };
      continue;
    }

    // 2. Live RBZ snapshot matching requestedDate
    const snapMatch = lastRbzSnapshot?.parsed_rates.find((r) => r.currency_code === cur);
    if (snapMatch && lastRbzSnapshot?.effective_date === requestedDate) {
      rates[cur] = {
        currency_code: cur,
        base_per_unit: snapMatch.base_per_unit,
        units_per_usd: snapMatch.units_per_usd,
        rate_date: lastRbzSnapshot.effective_date,
        source: 'RBZ_PORTAL',
        is_exact_date: true,
      };
      continue;
    }

    // 3. Most recent historical recorded rate <= requestedDate
    const priorHist = store.fx_rate_history
      .filter((h) => h.currency_code === cur && h.effective_date < requestedDate)
      .sort((a, b) => {
        if (a.effective_date !== b.effective_date) return b.effective_date.localeCompare(a.effective_date);
        return b.id - a.id;
      })[0];
    if (priorHist) {
      rates[cur] = {
        currency_code: cur,
        base_per_unit: priorHist.base_per_unit,
        units_per_usd: priorHist.units_per_usd,
        rate_date: priorHist.effective_date,
        source: 'FX_HISTORY',
        is_exact_date: false,
      };
      continue;
    }

    // 4. Latest cached RBZ snapshot (transparently flagged as non-exact if historical date)
    if (snapMatch && lastRbzSnapshot) {
      rates[cur] = {
        currency_code: cur,
        base_per_unit: snapMatch.base_per_unit,
        units_per_usd: snapMatch.units_per_usd,
        rate_date: lastRbzSnapshot.effective_date,
        source: lastRbzSnapshot.effective_date === requestedDate ? 'RBZ_PORTAL' : 'RBZ_LATEST_CACHED',
        is_exact_date: lastRbzSnapshot.effective_date === requestedDate,
      };
      continue;
    }

    // 5. System default rate fallback
    const defBase = store.gl_settings.fx_rates[cur];
    if (defBase && defBase > 0) {
      rates[cur] = {
        currency_code: cur,
        base_per_unit: defBase,
        units_per_usd: round4(1 / defBase),
        rate_date: today,
        source: 'SYSTEM_DEFAULT',
        is_exact_date: false,
      };
    }
  }

  return {
    requested_date: requestedDate,
    base_currency: baseCur,
    portal_url: RBZ_PORTAL_URL,
    live_status: liveStatus,
    message:
      liveMessage ||
      (requestedDate === today
        ? 'Loaded live RBZ exchange rates for today.'
        : 'Historical posting date: using closest recorded / latest RBZ rate (verify exact date rate on RBZ portal if needed).'),
    rates,
  };
}

export function recordFxRates(
  effectiveDate: string,
  entries: Array<{ currency_code: string; units_per_usd?: number; base_per_unit?: number }>,
  source: 'RBZ_PORTAL' | 'MANUAL',
  user: User,
  sourceUrl: string | null = null,
  notes: string | null = null
) {
  const dateStr = /^\d{4}-\d{2}-\d{2}$/.test(effectiveDate) ? effectiveDate : todayIso();
  const baseCur = store.gl_settings.functional_currency;
  const updated: FxRateHistoryRow[] = [];

  for (const e of entries) {
    const rawCode = String(e.currency_code || '').trim();
    const code = rawCode.toUpperCase() === 'ZWG' || rawCode.toUpperCase() === 'ZIG' ? 'ZiG' : rawCode.toUpperCase();
    if (!code || code === baseCur) continue;

    let unitsPerUsd = Number(e.units_per_usd || 0);
    let basePerUnit = Number(e.base_per_unit || 0);
    if (unitsPerUsd > 0 && basePerUnit <= 0) {
      basePerUnit = round6(1 / unitsPerUsd);
    } else if (basePerUnit > 0 && unitsPerUsd <= 0) {
      unitsPerUsd = round6(1 / basePerUnit);
    }
    if (!Number.isFinite(basePerUnit) || basePerUnit <= 0 || !Number.isFinite(unitsPerUsd) || unitsPerUsd <= 0) {
      continue;
    }

    store.gl_settings.fx_rates[code] = basePerUnit;
    const row: FxRateHistoryRow = {
      id: nextId('fx_rate_history'),
      effective_date: dateStr,
      currency_code: code,
      units_per_usd: round6(unitsPerUsd),
      base_per_unit: round6(basePerUnit),
      source,
      source_url: sourceUrl,
      captured_by: user.id,
      captured_at: nowIso(),
      notes: notes || null,
    };
    store.fx_rate_history.push(row);
    updated.push(row);
  }

  store.gl_settings.fx_rates[baseCur] = 1;
  store.gl_settings.updated_by = user.id;
  store.gl_settings.updated_at = nowIso();

  if (updated.length > 0) {
    audit.logAudit({
      user_id: user.id,
      module: 'Accounting',
      action: source === 'RBZ_PORTAL' ? 'SYNC_RBZ_FX_RATES' : 'RECORD_FX_RATES',
      entity_ref: dateStr,
      summary: `Recorded ${updated.map((r) => `${r.currency_code}: 1 USD = ${r.units_per_usd} (${r.source})`).join(', ')}`,
    });
  }

  return {
    effective_date: dateStr,
    recorded: updated,
    fx_rates: { ...store.gl_settings.fx_rates },
  };
}
