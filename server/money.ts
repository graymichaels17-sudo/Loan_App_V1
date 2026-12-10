/**
 * Integer-cents money helpers replicating app/money.py (ROUND_HALF_UP).
 * All monetary amounts in the store are integer cents ($12.34 => 1234).
 * Percentages/rates remain plain numbers.
 */

export function roundHalfUp(val: number): number {
  if (!Number.isFinite(val)) return 0;
  // Add small epsilon only when exact half boundary could have binary float drift
  if (val >= 0) {
    return Math.floor(val + 0.5 + 1e-9);
  }
  return -Math.floor(-val + 0.5 + 1e-9);
}

export function toCents(value: unknown): number {
  if (value === null || value === undefined || value === '') return 0;
  if (typeof value === 'boolean') {
    throw new TypeError('Refusing to treat a bool as a money value.');
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error(`Not a valid money amount: ${value}`);
    return roundHalfUp(value * 100);
  }
  const cleaned = String(value).trim().replace(/[$,\s]/g, '');
  if (!cleaned || cleaned === '-') return 0;
  const num = Number(cleaned);
  if (!Number.isFinite(num)) {
    throw new Error(`Not a valid money amount: ${String(value)}`);
  }
  return roundHalfUp(num * 100);
}

export function toDollars(cents: number | null | undefined): number {
  if (cents === null || cents === undefined) return 0;
  return Math.trunc(cents) / 100;
}

export function fmtCents(cents: number | null | undefined, symbol = ''): string {
  const c = roundCents(cents ?? 0);
  const sign = c < 0 ? '-' : '';
  const abs = Math.abs(c);
  const dollars = Math.floor(abs / 100);
  const rem = abs % 100;
  return `${sign}${symbol}${dollars.toLocaleString('en-US')}.${String(rem).padStart(2, '0')}`;
}

export function roundCents(cents: number | null | undefined): number {
  if (cents === null || cents === undefined) return 0;
  return roundHalfUp(Number(cents));
}

export function allocateProRata(totalCents: number, weights: number[]): number[] {
  const totalWeight = weights.reduce((acc, w) => acc + w, 0);
  if (totalWeight <= 0) return weights.map(() => 0);
  const raw = weights.map((w) => (totalCents * w) / totalWeight);
  const base = raw.map((r) => Math.floor(r));
  const remainder = totalCents - base.reduce((a, b) => a + b, 0);
  const order = weights
    .map((_, i) => i)
    .sort((a, b) => raw[b] - base[b] - (raw[a] - base[a]));
  for (let i = 0; i < remainder; i++) {
    base[order[i % order.length]] += 1;
  }
  return base;
}

export function round2(val: number): number {
  return Math.round((val + Number.EPSILON) * 100) / 100;
}
