import { store, todayIso } from '../store.js';
import { toCents } from '../money.js';
import * as clients from './clients.js';
import * as loans from './loans.js';
import * as savings from './savings.js';
import * as assets from './assets.js';
import * as treasury from './treasury.js';
import * as collateral from './collateral.js';
import * as accounting from './accounting.js';
import * as payroll from './payroll.js';
import * as audit from './audit.js';

function offsetDays(baseIso: string, deltaDays: number): string {
  const d = new Date(`${baseIso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}

export function seedDemoFinancialData(userId: number) {
  if (store.clients.length > 0 || store.loans.length > 0) {
    throw new Error('Sample data can only be loaded into a fresh workspace with no existing clients or loans.');
  }

  const today = todayIso();
  const d90 = offsetDays(today, -90);
  const d60 = offsetDays(today, -60);
  const d35 = offsetDays(today, -35);
  const d20 = offsetDays(today, -20);
  const d10 = offsetDays(today, -10);
  const d3 = offsetDays(today, -3);

  // 1. Capital & Wholesale Funding
  treasury.createFundingFacility(
    {
      lender_name: 'Founding Partners Equity',
      facility_type: 'Equity Injection',
      committed_amount: toCents(60000),
      initial_drawdown: toCents(60000),
      interest_rate: 0,
      start_date: d90,
      target_account_code: '1010',
      notes: 'Initial institutional capital injection',
    },
    userId
  );

  const debtFac = treasury.createFundingFacility(
    {
      lender_name: 'Impact MFI Wholesale Facility',
      facility_type: 'Credit Line',
      committed_amount: toCents(40000),
      initial_drawdown: toCents(20000),
      interest_rate: 8.5,
      start_date: d60,
      maturity_date: offsetDays(today, 365),
      target_account_code: '1010',
      notes: 'Wholesale SME lending credit line',
    },
    userId
  );

  // Move operating float into teller cash (1000) & mobile money float (1020) & reserve vault (1030)
  treasury.transferFunds(
    {
      from_account: '1010',
      to_account: '1000',
      amount: toCents(42000),
      transfer_date: d90,
      reference: 'FLT-CASH-01',
      description: 'Fund primary teller disbursement float',
    },
    userId
  );
  treasury.transferFunds(
    {
      from_account: '1010',
      to_account: '1020',
      amount: toCents(9500),
      transfer_date: d60,
      reference: 'FLT-MOB-01',
      description: 'Fund EcoCash / Mobile Money collection float',
    },
    userId
  );
  treasury.transferFunds(
    {
      from_account: '1010',
      to_account: '1030',
      amount: toCents(8000),
      transfer_date: d60,
      reference: 'FLT-VLT-01',
      description: 'Statutory vault liquidity reserve',
    },
    userId
  );

  // 2. Clients across 3 branches
  const c1Id = clients.createClient(
    {
      first_name: 'Tendai',
      last_name: 'Moyo',
      national_id: '63-184290-A-42',
      gender: 'Female',
      location: 'Harare CBD',
      phone: '+263 77 241 8810',
      address: '42 Samora Machel Ave, Harare',
      occupation: 'Retail Boutique Owner',
      average_income: toCents(2200),
      guarantor: 'Rudo Moyo',
      guarantor_phone: '+263 71 390 1120',
    },
    userId
  );
  const c2Id = clients.createClient(
    {
      first_name: 'Farai',
      last_name: 'Ndlovu',
      national_id: '08-492011-B-19',
      gender: 'Male',
      location: 'Bulawayo',
      phone: '+263 77 519 4402',
      address: '19 Fife Street, Bulawayo',
      occupation: 'Cross-Border Trader',
      average_income: toCents(3100),
      guarantor: 'Sipho Ndlovu',
      guarantor_phone: '+263 78 201 9912',
    },
    userId
  );
  const c3Id = clients.createClient(
    {
      first_name: 'Chiedza',
      last_name: 'Mutasa',
      national_id: '75-330188-C-24',
      gender: 'Female',
      location: 'Mutare',
      phone: '+263 71 802 3311',
      address: '88 Herbert Chitepo St, Mutare',
      occupation: 'Agro-Inputs Supplier',
      average_income: toCents(1750),
      guarantor: 'Tafadzwa Mutasa',
      guarantor_phone: '+263 77 440 8821',
    },
    userId
  );
  const c4Id = clients.createClient(
    {
      first_name: 'Kudzai',
      last_name: 'Chikwanda',
      national_id: '63-774120-D-08',
      gender: 'Male',
      location: 'Harare CBD',
      phone: '+263 78 612 7704',
      address: '15 Nelson Mandela Ave, Harare',
      occupation: 'Solar & Hardware Installer',
      average_income: toCents(2850),
      guarantor: 'Nyasha Chikwanda',
      guarantor_phone: '+263 77 901 3340',
    },
    userId
  );

  // 3. Loans (Performing, Overdue/Arrears, Closed, Pending Approval)
  const l1Id = loans.createLoan(
    {
      client_id: c1Id,
      product_id: 1,
      principal: toCents(4500),
      interest_rate: 8,
      interest_method: 'reducing_balance',
      rate_period: 'month',
      term_months: 6,
      repayment_frequency: 'monthly',
      admin_fee: toCents(90),
      purpose: 'Boutique seasonal inventory expansion',
      collateral: '2018 Honda Fit & Shop Inventory',
    },
    userId
  );
  loans.setApprovalStatus(l1Id, 'Approved', userId);
  loans.disburseLoan({
    loan_id: l1Id,
    amount: toCents(4500),
    disbursement_date: d60,
    method: 'Bank Transfer',
    reference: 'DISB-HAR-001',
    user_id: userId,
  });
  loans.recordRepayment({
    loan_id: l1Id,
    amount: toCents(975),
    payment_date: d35,
    method: 'Bank Transfer',
    reference: 'RPY-HAR-101',
    user_id: userId,
  });

  // Arrears loan (disbursed 60 days ago, 1st installment missed)
  const l2Id = loans.createLoan(
    {
      client_id: c2Id,
      product_id: 1,
      principal: toCents(6000),
      interest_rate: 10,
      interest_method: 'flat',
      rate_period: 'month',
      term_months: 4,
      repayment_frequency: 'monthly',
      admin_fee: toCents(120),
      purpose: 'Wholesale transit stock',
      collateral: 'Commercial Freezer Units',
    },
    userId
  );
  loans.setApprovalStatus(l2Id, 'Approved', userId);
  loans.disburseLoan({
    loan_id: l2Id,
    amount: toCents(6000),
    disbursement_date: d60,
    method: 'Cash',
    reference: 'DISB-BYO-002',
    user_id: userId,
  });
  loans.recordRepayment({
    loan_id: l2Id,
    amount: toCents(1000),
    payment_date: d10,
    method: 'Mobile Money',
    reference: 'RPY-BYO-201',
    user_id: userId,
  });

  // Paid & Closed short-term loan
  const l3Id = loans.createLoan(
    {
      client_id: c3Id,
      product_id: 2,
      principal: toCents(1800),
      interest_rate: 15,
      interest_method: 'flat',
      rate_period: 'loan_term',
      term_months: 2,
      repayment_frequency: 'monthly',
      admin_fee: toCents(36),
      purpose: 'Agro-inputs working capital',
    },
    userId
  );
  loans.setApprovalStatus(l3Id, 'Approved', userId);
  loans.disburseLoan({
    loan_id: l3Id,
    amount: toCents(1800),
    disbursement_date: d90,
    method: 'Mobile Money',
    reference: 'DISB-MUT-003',
    user_id: userId,
  });
  const l3Bal = loans.outstandingBalance(l3Id);
  loans.recordRepayment({
    loan_id: l3Id,
    amount: l3Bal.total,
    payment_date: d20,
    method: 'Bank Transfer',
    reference: 'RPY-MUT-301',
    user_id: userId,
  });

  // Pending loan in approval pipeline
  loans.createLoan(
    {
      client_id: c4Id,
      product_id: 1,
      principal: toCents(3500),
      interest_rate: 10,
      interest_method: 'flat',
      rate_period: 'month',
      term_months: 6,
      repayment_frequency: 'monthly',
      admin_fee: toCents(70),
      purpose: 'Lithium battery & inverter stock',
      collateral: 'Title Deed Escrow Plot 14',
    },
    userId
  );

  // 4. Savings Accounts & Deposits
  const sav1 = savings.openSavingsAccount(
    {
      client_id: c1Id,
      product_id: 1,
      opening_deposit: toCents(1250),
      opened_date: d60,
      method: 'Cash',
      notes: 'Regular business reserve savings',
    },
    userId
  );
  savings.depositSavings({
    account_id: sav1.id,
    amount: toCents(450),
    tx_date: d20,
    method: 'Mobile Money',
    reference: 'EC-88192',
    user_id: userId,
  });
  savings.openSavingsAccount(
    {
      client_id: c3Id,
      product_id: 2,
      opening_deposit: toCents(3200),
      opened_date: d35,
      method: 'Bank Transfer',
      notes: '90-day fixed term deposit',
    },
    userId
  );
  savings.openSavingsAccount(
    {
      client_id: c4Id,
      product_id: 3,
      opening_deposit: toCents(700),
      opened_date: d10,
      method: 'Cash',
      notes: '20% compulsory loan security deposit',
    },
    userId
  );
  savings.postMonthlyInterestAll(d3, userId);

  // 5. Collateral Registry
  collateral.createCollateral(
    {
      client_id: c1Id,
      loan_id: l1Id,
      collateral_type: 'Vehicle',
      description: '2018 Honda Fit Hatchback - Reg AFA 4412',
      appraised_value: toCents(6800),
      valuation_date: d60,
      custodian: 'Harare CBD Vault (Registration Book)',
      serial_or_title_no: 'AFA-4412-ZIM',
    },
    userId
  );
  collateral.createCollateral(
    {
      client_id: c2Id,
      loan_id: l2Id,
      collateral_type: 'Equipment',
      description: '2x Industrial Cold-Room Freezers (1200L)',
      appraised_value: toCents(7400),
      valuation_date: d60,
      custodian: 'Bulawayo Branch Inspection',
      serial_or_title_no: 'FRZ-99021',
    },
    userId
  );

  // 6. Fixed Assets & Depreciation Run
  assets.registerAsset(
    {
      name: 'Dell PowerEdge Core Banking Server & UPS',
      category: 'IT Equipment',
      purchase_date: d90,
      purchase_cost: toCents(4200),
      salvage_value: toCents(400),
      useful_life_months: 48,
      depreciation_method: 'straight_line',
      funding_account: '1010',
      location: 'Harare CBD',
      serial_no: 'DL-PE-99210',
    },
    userId
  );
  assets.registerAsset(
    {
      name: 'Field Operations Toyota Hilux Utility',
      category: 'Vehicles',
      purchase_date: d90,
      purchase_cost: toCents(14500),
      salvage_value: toCents(2500),
      useful_life_months: 60,
      depreciation_method: 'straight_line',
      funding_account: '1010',
      location: 'Harare CBD',
      serial_no: 'AFK-7710',
    },
    userId
  );
  assets.runMonthlyDepreciation(d35.slice(0, 7), d35, userId);

  // 7. Bank Statement Lines for Reconciliation Workbench
  treasury.addBankStatementLine(
    {
      account_code: '1010',
      tx_date: d60,
      description: 'Impact MFI Wholesale Facility Drawdown',
      reference: `DRAW-${debtFac.facility_no}`,
      amount: toCents(20000),
      direction: 'inflow',
    },
    userId
  );
  treasury.addBankStatementLine(
    {
      account_code: '1010',
      tx_date: d35,
      description: 'Tendai Moyo Repayment EFT',
      reference: 'RPY-HAR-101',
      amount: toCents(975),
      direction: 'inflow',
    },
    userId
  );
  treasury.addBankStatementLine(
    {
      account_code: '1010',
      tx_date: d3,
      description: 'Monthly Bank Service Charge (Unposted)',
      reference: 'CHG-0091',
      amount: toCents(45),
      direction: 'outflow',
    },
    userId
  );
  treasury.autoReconcile('1010');

  // 8. Operating Expenses & Payroll Employees
  const rentCat = store.expense_categories.find((c) => c.name === 'Rent') || store.expense_categories[0];
  const utilCat = store.expense_categories.find((c) => c.name === 'Utilities') || store.expense_categories[0];
  accounting.recordExpense({
    category_id: rentCat.id,
    amount: toCents(950),
    expense_date: d35,
    paid_to: 'Meikles Commercial Properties',
    description: 'Head office monthly lease',
    reference: 'EXP-RENT-01',
    user_id: userId,
  });
  accounting.recordExpense({
    category_id: utilCat.id,
    amount: toCents(210),
    expense_date: d10,
    paid_to: 'ZESA & Fiber Telecom',
    description: 'Branch power and fiber connectivity',
    reference: 'EXP-UTL-02',
    user_id: userId,
  });

  const emp1 = payroll.createEmployee({
    first_name: 'Tatenda',
    last_name: 'Gumede',
    job_title: 'Senior Credit Officer',
    department: 'Credit & Lending',
    hire_date: d90,
    basic_salary: toCents(1450),
    bank_name: 'CBZ Bank',
    user_id: userId,
  });
  const emp2 = payroll.createEmployee({
    first_name: 'Rumbidzai',
    last_name: 'Dube',
    job_title: 'Branch Accountant',
    department: 'Finance & Treasury',
    hire_date: d90,
    basic_salary: toCents(1650),
    bank_name: 'Stanbic Bank',
    user_id: userId,
  });
  payroll.addEarning(emp1, 'Field Transport Allowance', toCents(150), true, false);
  payroll.addEarning(emp2, 'Professional Responsibility Allowance', toCents(200), true, false);

  const periodId = payroll.createPayrollPeriod(
    `${d35.slice(0, 7)} Monthly Payroll`,
    `${d35.slice(0, 7)}-01`,
    `${d35.slice(0, 7)}-28`,
    d35,
    userId
  );
  payroll.generatePayslips(periodId);
  payroll.postPayrollToGl(periodId, userId);

  audit.logAudit({
    user_id: userId,
    module: 'System',
    action: 'SEED_DEMO',
    entity_ref: 'DEMO-DATASET',
    summary: 'Loaded sample multi-branch institutional dataset (clients, loans, savings, assets, treasury, payroll).',
  });

  return {
    clients: store.clients.length,
    loans: store.loans.length,
    savings_accounts: store.savings_accounts.length,
    fixed_assets: store.fixed_assets.length,
    collaterals: store.collaterals.length,
    journal_entries: store.journal_entries.length,
  };
}
