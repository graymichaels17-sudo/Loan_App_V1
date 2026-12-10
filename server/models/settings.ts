import { store, LoanProduct, nextId } from '../store.js';

export function listLocations(activeOnly = false) {
  return store.locations
    .filter((l) => !activeOnly || l.active === 1)
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function createLocation(name: string): number {
  const n = (name || '').trim();
  if (!n) throw new Error('Location name is required.');
  if (store.locations.some((l) => l.name.toLowerCase() === n.toLowerCase())) {
    throw new Error(`Location '${n}' already exists.`);
  }
  const id = nextId('locations');
  store.locations.push({ id, name: n, active: 1 });
  return id;
}

export function updateLocation(locationId: number, updates: { name?: string; active?: boolean }) {
  const loc = store.locations.find((l) => l.id === locationId);
  if (!loc) throw new Error('Location not found.');
  if (updates.name !== undefined) {
    const n = updates.name.trim();
    if (!n) throw new Error('Location name is required.');
    if (store.locations.some((l) => l.name.toLowerCase() === n.toLowerCase() && l.id !== locationId)) {
      throw new Error(`Location '${n}' already exists.`);
    }
    loc.name = n;
  }
  if (updates.active !== undefined) {
    loc.active = updates.active ? 1 : 0;
  }
}

export function deleteLocation(locationId: number) {
  store.locations = store.locations.filter((l) => l.id !== locationId);
}

export function listLoanProducts(activeOnly = false): LoanProduct[] {
  return store.loan_products
    .filter((p) => !activeOnly || p.active === 1)
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function getLoanProduct(productId: number): LoanProduct | undefined {
  return store.loan_products.find((p) => p.id === productId);
}

export function createLoanProduct(data: Partial<LoanProduct>): number {
  const name = (data.name || '').trim();
  if (!name) throw new Error('Product name is required.');
  if (store.loan_products.some((p) => p.name.toLowerCase() === name.toLowerCase())) {
    throw new Error(`A loan product named '${name}' already exists.`);
  }
  const id = nextId('loan_products');
  store.loan_products.push({
    id,
    name,
    interest_method: data.interest_method || 'flat',
    interest_rate: Number(data.interest_rate ?? 0),
    rate_period: data.rate_period || 'month',
    admin_fee_pct: Number(data.admin_fee_pct ?? 0),
    application_fee_pct: Number(data.application_fee_pct ?? 0),
    penalty_pct: Number(data.penalty_pct ?? 0),
    grace_period_days: Number(data.grace_period_days ?? 0),
    repayment_frequency: data.repayment_frequency || 'monthly',
    term_unit_label: data.term_unit_label || 'months',
    phase2_term_months: data.phase2_term_months ?? null,
    phase2_frequency: data.phase2_frequency ?? null,
    active: 1,
  });
  return id;
}

export function updateLoanProduct(productId: number, data: Partial<LoanProduct>) {
  const prod = store.loan_products.find((p) => p.id === productId);
  if (!prod) throw new Error('Loan product not found.');
  if (data.name !== undefined) {
    const name = data.name.trim();
    if (!name) throw new Error('Product name is required.');
    if (store.loan_products.some((p) => p.name.toLowerCase() === name.toLowerCase() && p.id !== productId)) {
      throw new Error(`A loan product named '${name}' already exists.`);
    }
    prod.name = name;
  }
  if (data.interest_method !== undefined) prod.interest_method = data.interest_method;
  if (data.interest_rate !== undefined) prod.interest_rate = Number(data.interest_rate);
  if (data.rate_period !== undefined) prod.rate_period = data.rate_period;
  if (data.admin_fee_pct !== undefined) prod.admin_fee_pct = Number(data.admin_fee_pct);
  if (data.application_fee_pct !== undefined) prod.application_fee_pct = Number(data.application_fee_pct);
  if (data.penalty_pct !== undefined) prod.penalty_pct = Number(data.penalty_pct);
  if (data.grace_period_days !== undefined) prod.grace_period_days = Number(data.grace_period_days);
  if (data.repayment_frequency !== undefined) prod.repayment_frequency = data.repayment_frequency;
  if (data.term_unit_label !== undefined) prod.term_unit_label = data.term_unit_label;
  if (data.phase2_term_months !== undefined) prod.phase2_term_months = data.phase2_term_months;
  if (data.phase2_frequency !== undefined) prod.phase2_frequency = data.phase2_frequency;
  if (data.active !== undefined) prod.active = data.active ? 1 : 0;
}

export function listRatePresets(activeOnly = false) {
  return store.interest_rate_presets
    .filter((r) => !activeOnly || r.active === 1)
    .sort((a, b) => a.rate - b.rate);
}

export function createRatePreset(label: string, rate: number): number {
  const lbl = (label || '').trim();
  if (!lbl) throw new Error('Preset label is required.');
  const num = Number(rate);
  if (!Number.isFinite(num) || num <= 0) throw new Error('Rate must be a positive number.');
  if (store.interest_rate_presets.some((r) => r.label.toLowerCase() === lbl.toLowerCase())) {
    throw new Error(`Preset '${lbl}' already exists.`);
  }
  const id = nextId('interest_rate_presets');
  store.interest_rate_presets.push({ id, label: lbl, rate: num, active: 1 });
  return id;
}

export function updateRatePreset(
  presetId: number,
  updates: { label?: string; rate?: number; active?: boolean }
) {
  const row = store.interest_rate_presets.find((r) => r.id === presetId);
  if (!row) throw new Error('Rate preset not found.');
  if (updates.label !== undefined) {
    const lbl = updates.label.trim();
    if (!lbl) throw new Error('Preset label is required.');
    if (store.interest_rate_presets.some((r) => r.label.toLowerCase() === lbl.toLowerCase() && r.id !== presetId)) {
      throw new Error(`Preset '${lbl}' already exists.`);
    }
    row.label = lbl;
  }
  if (updates.rate !== undefined) {
    const num = Number(updates.rate);
    if (!Number.isFinite(num) || num <= 0) throw new Error('Rate must be a positive number.');
    row.rate = num;
  }
  if (updates.active !== undefined) {
    row.active = updates.active ? 1 : 0;
  }
}

export function deleteRatePreset(presetId: number) {
  store.interest_rate_presets = store.interest_rate_presets.filter((r) => r.id !== presetId);
}

export function getCompanyDetails(): Record<string, string> {
  return { ...store.company_details };
}

export function saveCompanyDetails(details: Record<string, string>) {
  for (const [k, v] of Object.entries(details)) {
    store.company_details[k] = v ?? '';
  }
}
