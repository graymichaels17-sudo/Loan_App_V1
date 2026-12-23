-- =============================================================================
-- Enterprise General Ledger (GL) Schema — PostgreSQL / ANSI SQL Reference DDL
-- Supports: Dimensional Accounting (Lean CoA), Control Account Locking,
-- Automated Posting Groups, Maker-Checker Workflow, Multi-Currency Journals,
-- Period-Lock Enforcement, Auto-Reversing Accruals, Evidence Attachments,
-- Immutable Posted Ledger, and Complete Audit Trail.
-- Monetary amounts are stored as BIGINT integer minor units (cents).
-- =============================================================================

-- 1. Lean Chart of Accounts (no branch/department duplication)
CREATE TABLE chart_of_accounts (
    id                      BIGSERIAL PRIMARY KEY,
    code                    VARCHAR(32) NOT NULL UNIQUE,
    name                    VARCHAR(160) NOT NULL,
    account_type            VARCHAR(16) NOT NULL CHECK (account_type IN ('Asset', 'Liability', 'Equity', 'Income', 'Expense')),
    normal_balance          VARCHAR(8)  NOT NULL CHECK (normal_balance IN ('DEBIT', 'CREDIT')),
    parent_id               BIGINT REFERENCES chart_of_accounts(id),
    is_control_account      BOOLEAN NOT NULL DEFAULT FALSE,
    allow_manual_posting    BOOLEAN NOT NULL DEFAULT TRUE,
    subledger_type          VARCHAR(32), -- e.g., 'LOANS', 'SAVINGS', 'AP', 'AR', 'PAYROLL', 'FIXED_ASSETS', 'CASH'
    tax_applicable          BOOLEAN NOT NULL DEFAULT FALSE,
    default_tax_code        VARCHAR(16) DEFAULT 'NONE',
    active                  BOOLEAN NOT NULL DEFAULT TRUE,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_coa_type ON chart_of_accounts(account_type);
CREATE INDEX idx_coa_control ON chart_of_accounts(is_control_account);

-- 2. Dimensions & Dimension Values (Branch, Cost Center, Department, Project, Product)
CREATE TABLE dimensions (
    id                      BIGSERIAL PRIMARY KEY,
    key                     VARCHAR(32) NOT NULL UNIQUE, -- 'branch', 'cost_center', 'department', 'project', 'product'
    label                   VARCHAR(80) NOT NULL,
    is_required             BOOLEAN NOT NULL DEFAULT FALSE,
    sort_order              INT NOT NULL DEFAULT 0,
    active                  BOOLEAN NOT NULL DEFAULT TRUE,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE dimension_values (
    id                      BIGSERIAL PRIMARY KEY,
    dimension_id            BIGINT NOT NULL REFERENCES dimensions(id) ON DELETE CASCADE,
    code                    VARCHAR(32) NOT NULL,
    name                    VARCHAR(120) NOT NULL,
    parent_code             VARCHAR(32),
    active                  BOOLEAN NOT NULL DEFAULT TRUE,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (dimension_id, code)
);

CREATE INDEX idx_dim_values_dimension ON dimension_values(dimension_id);

-- 3. Accounting Periods & Period-Lock Control
CREATE TABLE accounting_periods (
    id                      BIGSERIAL PRIMARY KEY,
    period_code             VARCHAR(16) NOT NULL UNIQUE, -- e.g., '2026-12'
    period_name             VARCHAR(64) NOT NULL,        -- e.g., 'December 2026'
    fiscal_year             INT NOT NULL,
    period_number           INT NOT NULL CHECK (period_number BETWEEN 1 AND 13),
    start_date              DATE NOT NULL,
    end_date                DATE NOT NULL,
    status                  VARCHAR(16) NOT NULL DEFAULT 'OPEN'
                            CHECK (status IN ('OPEN', 'SOFT_CLOSED', 'CLOSED')),
    closed_by               BIGINT,
    closed_at               TIMESTAMPTZ,
    notes                   TEXT,
    CHECK (end_date >= start_date)
);

CREATE INDEX idx_periods_dates ON accounting_periods(start_date, end_date);

-- 4. GL Governance Settings
CREATE TABLE gl_settings (
    id                          SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    functional_currency         CHAR(3) NOT NULL DEFAULT 'USD',
    approval_threshold_cents    BIGINT NOT NULL DEFAULT 500000 CHECK (approval_threshold_cents >= 0),
    enforce_segregation_of_duties BOOLEAN NOT NULL DEFAULT TRUE,
    require_control_override_reason BOOLEAN NOT NULL DEFAULT TRUE,
    allow_soft_close_admin_post BOOLEAN NOT NULL DEFAULT TRUE,
    fx_rates_json               JSONB NOT NULL DEFAULT '{"USD":1,"ZiG":0.037,"ZAR":0.055,"EUR":1.08,"GBP":1.27}'::jsonb,
    tax_codes_json              JSONB NOT NULL DEFAULT '[]'::jsonb,
    updated_by                  BIGINT,
    updated_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 5. Automated Posting Groups (Subledger -> GL Mapping)
CREATE TABLE posting_groups (
    id                      BIGSERIAL PRIMARY KEY,
    code                    VARCHAR(40) NOT NULL UNIQUE,
    name                    VARCHAR(120) NOT NULL,
    module                  VARCHAR(40) NOT NULL, -- 'LOANS', 'SAVINGS', 'PAYROLL', 'EXPENSES', 'FIXED_ASSETS', 'TREASURY'
    description             TEXT,
    active                  BOOLEAN NOT NULL DEFAULT TRUE,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE posting_group_mappings (
    id                      BIGSERIAL PRIMARY KEY,
    posting_group_id        BIGINT NOT NULL REFERENCES posting_groups(id) ON DELETE CASCADE,
    role_key                VARCHAR(48) NOT NULL, -- e.g., 'PRINCIPAL_ASSET', 'INTEREST_INCOME', 'CONTROL_LIABILITY'
    account_id              BIGINT NOT NULL REFERENCES chart_of_accounts(id),
    default_side            VARCHAR(8) NOT NULL CHECK (default_side IN ('DEBIT', 'CREDIT')),
    description             VARCHAR(160),
    UNIQUE (posting_group_id, role_key)
);

-- 6. Journal Headers (Lifecycle: DRAFT -> PENDING_APPROVAL -> POSTED -> REVERSED | REJECTED)
CREATE TABLE journal_headers (
    id                      BIGSERIAL PRIMARY KEY,
    journal_no              VARCHAR(32) NOT NULL UNIQUE,
    entry_date              DATE NOT NULL,
    period_id               BIGINT REFERENCES accounting_periods(id),
    reference               VARCHAR(80),
    source_type             VARCHAR(40) NOT NULL DEFAULT 'manual',
    source_id               BIGINT,
    posting_group_id        BIGINT REFERENCES posting_groups(id),
    description             TEXT NOT NULL,
    currency_code           CHAR(3) NOT NULL DEFAULT 'USD',
    exchange_rate           NUMERIC(18, 6) NOT NULL DEFAULT 1.000000 CHECK (exchange_rate > 0),
    base_currency_code      CHAR(3) NOT NULL DEFAULT 'USD',
    total_tx_debit_cents    BIGINT NOT NULL DEFAULT 0 CHECK (total_tx_debit_cents >= 0),
    total_tx_credit_cents   BIGINT NOT NULL DEFAULT 0 CHECK (total_tx_credit_cents >= 0),
    total_base_debit_cents  BIGINT NOT NULL DEFAULT 0 CHECK (total_base_debit_cents >= 0),
    total_base_credit_cents BIGINT NOT NULL DEFAULT 0 CHECK (total_base_credit_cents >= 0),
    status                  VARCHAR(20) NOT NULL DEFAULT 'DRAFT'
                            CHECK (status IN ('DRAFT', 'PENDING_APPROVAL', 'POSTED', 'REVERSED', 'REJECTED')),
    auto_reverse_enabled    BOOLEAN NOT NULL DEFAULT FALSE,
    auto_reverse_date       DATE,
    reverses_journal_id     BIGINT REFERENCES journal_headers(id),
    reversed_by_journal_id  BIGINT REFERENCES journal_headers(id),
    control_override_used   BOOLEAN NOT NULL DEFAULT FALSE,
    control_override_reason TEXT,
    duplicate_acknowledged  BOOLEAN NOT NULL DEFAULT FALSE,
    created_by              BIGINT NOT NULL,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    submitted_by            BIGINT,
    submitted_at            TIMESTAMPTZ,
    approved_by             BIGINT,
    approved_at             TIMESTAMPTZ,
    posted_by               BIGINT,
    posted_at               TIMESTAMPTZ,
    rejected_by             BIGINT,
    rejected_at             TIMESTAMPTZ,
    rejection_reason        TEXT,
    reversal_reason         TEXT,
    CHECK (status <> 'POSTED' OR total_base_debit_cents = total_base_credit_cents),
    CHECK (NOT auto_reverse_enabled OR auto_reverse_date IS NOT NULL)
);

CREATE INDEX idx_jh_date ON journal_headers(entry_date);
CREATE INDEX idx_jh_status ON journal_headers(status);
CREATE INDEX idx_jh_reference ON journal_headers(reference);
CREATE INDEX idx_jh_reverses ON journal_headers(reverses_journal_id);

-- 7. Journal Lines (Multi-Currency + Tax + Dimensions JSONB)
CREATE TABLE journal_lines (
    id                      BIGSERIAL PRIMARY KEY,
    journal_header_id       BIGINT NOT NULL REFERENCES journal_headers(id) ON DELETE RESTRICT,
    line_no                 INT NOT NULL,
    tx_date                 DATE NOT NULL,
    account_id              BIGINT NOT NULL REFERENCES chart_of_accounts(id),
    currency_code           CHAR(3) NOT NULL DEFAULT 'USD',
    exchange_rate           NUMERIC(18, 6) NOT NULL DEFAULT 1.000000 CHECK (exchange_rate > 0),
    tx_debit_cents          BIGINT NOT NULL DEFAULT 0 CHECK (tx_debit_cents >= 0),
    tx_credit_cents         BIGINT NOT NULL DEFAULT 0 CHECK (tx_credit_cents >= 0),
    base_debit_cents        BIGINT NOT NULL DEFAULT 0 CHECK (base_debit_cents >= 0),
    base_credit_cents       BIGINT NOT NULL DEFAULT 0 CHECK (base_credit_cents >= 0),
    tax_code                VARCHAR(16) NOT NULL DEFAULT 'NONE',
    tax_rate_pct            NUMERIC(7, 4) NOT NULL DEFAULT 0,
    tax_amount_cents        BIGINT NOT NULL DEFAULT 0,
    dimensions              JSONB NOT NULL DEFAULT '{}'::jsonb, -- {"branch":"HRE","cost_center":"CC-100",...}
    subledger_type          VARCHAR(32),
    subledger_ref           VARCHAR(80),
    description             VARCHAR(240) NOT NULL DEFAULT '',
    memo                    VARCHAR(240),
    CHECK (NOT (tx_debit_cents > 0 AND tx_credit_cents > 0)),
    CHECK (NOT (base_debit_cents > 0 AND base_credit_cents > 0)),
    UNIQUE (journal_header_id, line_no)
);

CREATE TABLE fx_rate_history (
    id                      BIGSERIAL PRIMARY KEY,
    effective_date          DATE NOT NULL,
    currency_code           CHAR(3) NOT NULL,
    units_per_usd           NUMERIC(18, 6) NOT NULL CHECK (units_per_usd > 0),
    base_per_unit           NUMERIC(18, 6) NOT NULL CHECK (base_per_unit > 0),
    source                  VARCHAR(20) NOT NULL CHECK (source IN ('RBZ_PORTAL', 'MANUAL')),
    source_url              VARCHAR(255),
    captured_by             BIGINT,
    captured_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    notes                   TEXT
);

CREATE TABLE fctr_revaluation_runs (
    id                      BIGSERIAL PRIMARY KEY,
    period_code             VARCHAR(16) NOT NULL,
    as_of_date              DATE NOT NULL,
    target_mode             VARCHAR(16) NOT NULL CHECK (target_mode IN ('OCI_FCTR', 'PNL_FX')),
    closing_rates_json      JSONB NOT NULL,
    net_reserve_delta_cents BIGINT NOT NULL,
    journal_header_id       BIGINT NOT NULL REFERENCES journal_headers(id),
    journal_no              VARCHAR(32) NOT NULL,
    rate_source             VARCHAR(64) NOT NULL,
    created_by              BIGINT NOT NULL,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_jl_header ON journal_lines(journal_header_id);
CREATE INDEX idx_jl_account ON journal_lines(account_id);
CREATE INDEX idx_jl_dimensions ON journal_lines USING GIN (dimensions);

-- 8. Evidence Attachments (Header- or Line-Level)
CREATE TABLE journal_attachments (
    id                      BIGSERIAL PRIMARY KEY,
    journal_header_id       BIGINT NOT NULL REFERENCES journal_headers(id) ON DELETE RESTRICT,
    journal_line_id         BIGINT REFERENCES journal_lines(id) ON DELETE SET NULL,
    original_filename       VARCHAR(255) NOT NULL,
    mime_type               VARCHAR(120) NOT NULL,
    size_bytes              INT NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 5242880),
    sha256_checksum         CHAR(64) NOT NULL,
    storage_key             VARCHAR(255) NOT NULL,
    uploaded_by             BIGINT NOT NULL,
    uploaded_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 9. Immutable Audit Trail
CREATE TABLE audit_logs (
    id                      BIGSERIAL PRIMARY KEY,
    user_id                 BIGINT,
    username                VARCHAR(80) NOT NULL,
    module                  VARCHAR(40) NOT NULL,
    action                  VARCHAR(64) NOT NULL,
    entity_ref              VARCHAR(80),
    summary                 TEXT NOT NULL,
    metadata_json           JSONB,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_audit_module_created ON audit_logs(module, created_at DESC);
CREATE INDEX idx_audit_entity ON audit_logs(entity_ref);

-- 10. Immutability Trigger (Conceptual Guard — Zero Hard Deletes or Silent Edits on POSTED/REVERSED)
CREATE OR REPLACE FUNCTION enforce_immutable_posted_journal()
RETURNS TRIGGER AS $$
BEGIN
    IF TG_OP = 'DELETE' AND OLD.status IN ('POSTED', 'REVERSED') THEN
        RAISE EXCEPTION 'Immutable ledger violation: posted journal % cannot be deleted. Use reverseJournal().', OLD.journal_no;
    END IF;
    IF TG_OP = 'UPDATE' AND OLD.status = 'POSTED' THEN
        -- Allow ONLY status transition POSTED -> REVERSED setting reversed_by_journal_id
        IF NOT (NEW.status = 'REVERSED' AND NEW.reversed_by_journal_id IS NOT NULL
                AND NEW.entry_date = OLD.entry_date
                AND NEW.total_base_debit_cents = OLD.total_base_debit_cents
                AND NEW.total_base_credit_cents = OLD.total_base_credit_cents) THEN
            RAISE EXCEPTION 'Immutable ledger violation: posted journal % cannot be modified.', OLD.journal_no;
        END IF;
    END IF;
    IF TG_OP = 'UPDATE' AND OLD.status = 'REVERSED' THEN
        RAISE EXCEPTION 'Immutable ledger violation: reversed journal % is permanently sealed.', OLD.journal_no;
    END IF;
    RETURN COALESCE(NEW, OLD);
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_journal_headers_immutable
BEFORE UPDATE OR DELETE ON journal_headers
FOR EACH ROW EXECUTE FUNCTION enforce_immutable_posted_journal();
