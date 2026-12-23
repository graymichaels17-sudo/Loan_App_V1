import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Lock,
  Plus,
  Trash2,
  Copy,
  Upload,
  FileSpreadsheet,
  Eye,
  RotateCcw,
  CheckCircle2,
  AlertTriangle,
  ShieldAlert,
  Paperclip,
  Download,
  X,
  ArrowRightLeft,
  Search,
} from 'lucide-react';
import { apiFetch, downloadCsv, getAuthToken, todayStr } from '../../lib/api';
import {
  GlAccount,
  GlDimension,
  GlJournalHeader,
  GlPeriod,
  GlPostingGroup,
  GlPreviewResponse,
  GlSettings,
  GridLineDraft,
  JOURNAL_IMPORT_HEADERS,
  buildJournalTemplateRows,
  fmtCur,
  parsePasteRows,
} from './glTypes';
import { GLPreviewModal } from './GLPreviewModal';
import { GLGovernancePanels } from './GLGovernancePanels';
import { GLFxFctrPanel } from './GLFxFctrPanel';

interface WorkbenchProps {
  canEdit: boolean;
  canApprove: boolean;
  isAdmin: boolean;
  onJournalPosted?: () => void;
}

type SubTab = 'entry' | 'register' | 'fx_fctr' | 'dimensional' | 'dimensions' | 'posting_groups' | 'periods';

const makeEmptyLine = (seed?: Partial<GridLineDraft>): GridLineDraft => ({
  key: `ln-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
  tx_date: seed?.tx_date || todayStr(),
  reference: seed?.reference || '',
  account_code: seed?.account_code || '',
  description: seed?.description || '',
  debit: seed?.debit || '',
  credit: seed?.credit || '',
  currency_code: seed?.currency_code,
  exchange_rate: seed?.exchange_rate,
  tax_code: seed?.tax_code || 'NONE',
  dimensions: seed?.dimensions ? { ...seed.dimensions } : {},
  memo: seed?.memo || '',
});

const ALLOWED_EXT_LABEL = 'PDF, PNG, JPG, WEBP, CSV, TXT, XLS, XLSX (max 5 MB)';
const GRID_COL_ORDER = ['tx_date', 'reference', 'account', 'description', 'currency', 'fx_rate', 'debit', 'credit', 'tax', 'branch', 'cost_center', 'department'];

interface QueuedFile {
  id: string;
  filename: string;
  mime_type: string;
  size_bytes: number;
  content_base64: string;
  line_no: number | null;
}

export const GLPostingWorkbench: React.FC<WorkbenchProps> = ({
  canEdit,
  canApprove,
  isAdmin,
  onJournalPosted,
}) => {
  const [subTab, setSubTab] = useState<SubTab>('entry');
  const [toast, setToast] = useState<{ msg: string; error?: boolean } | null>(null);

  // Reference metadata
  const [accounts, setAccounts] = useState<GlAccount[]>([]);
  const [dimensions, setDimensions] = useState<GlDimension[]>([]);
  const [periods, setPeriods] = useState<GlPeriod[]>([]);
  const [postingGroups, setPostingGroups] = useState<GlPostingGroup[]>([]);
  const [settings, setSettings] = useState<GlSettings | null>(null);
  const [journals, setJournals] = useState<GlJournalHeader[]>([]);

  // Batch Editor State
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editingNo, setEditingNo] = useState<string | null>(null);
  const [entryDate, setEntryDate] = useState(todayStr());
  const [reference, setReference] = useState('');
  const [description, setDescription] = useState('');
  const [currencyCode, setCurrencyCode] = useState('USD');
  const [exchangeRate, setExchangeRate] = useState('1');
  const [autoReverseEnabled, setAutoReverseEnabled] = useState(false);
  const [autoReverseDate, setAutoReverseDate] = useState('');
  const [controlOverrideRequested, setControlOverrideRequested] = useState(false);
  const [controlOverrideReason, setControlOverrideReason] = useState('');
  const [lines, setLines] = useState<GridLineDraft[]>(() => [makeEmptyLine(), makeEmptyLine()]);
  const [queuedFiles, setQueuedFiles] = useState<QueuedFile[]>([]);
  const [existingAttachments, setExistingAttachments] = useState<GlJournalHeader['attachments']>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [attachLineNo, setAttachLineNo] = useState<string>('');
  const [lookupRow, setLookupRow] = useState<number | null>(null);
  const [lookupQuery, setLookupQuery] = useState('');

  // Live pre-flight validation
  const [preview, setPreview] = useState<GlPreviewResponse | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [validating, setValidating] = useState(false);
  const [busy, setBusy] = useState(false);

  // Paste modal
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState('');

  // Register filters & modals
  const [regStatus, setRegStatus] = useState('ALL');
  const [regSearch, setRegSearch] = useState('');
  const [regBranch, setRegBranch] = useState('');
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [reverseTarget, setReverseTarget] = useState<GlJournalHeader | null>(null);
  const [reverseDate, setReverseDate] = useState(todayStr());
  const [reverseReason, setReverseReason] = useState('');
  const [reverseRepost, setReverseRepost] = useState(true);
  const [rejectTarget, setRejectTarget] = useState<GlJournalHeader | null>(null);
  const [rejectReason, setRejectReason] = useState('');

  const cellRefs = useRef<Map<string, HTMLInputElement | HTMLSelectElement>>(new Map());
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const csvInputRef = useRef<HTMLInputElement | null>(null);
  const fxDateCacheRef = useRef<
    Map<
      string,
      Record<string, { base_per_unit: number; units_per_usd: number; rate_date: string; source: string; is_exact_date: boolean }>
    >
  >(new Map());
  const [fxRateMeta, setFxRateMeta] = useState<
    Record<string, { rate_date: string; source: string; is_exact_date: boolean }>
  >({});
  const [fxFetchingDate, setFxFetchingDate] = useState<string | null>(null);

  const notify = useCallback((msg: string, error = false) => {
    setToast({ msg, error });
    window.setTimeout(() => setToast((cur) => (cur?.msg === msg ? null : cur)), 4200);
  }, []);

  const loadAll = useCallback(async () => {
    try {
      const [accs, dims, pers, pgs, sets, jnls] = await Promise.all([
        apiFetch<GlAccount[]>('/api/accounting/accounts'),
        apiFetch<GlDimension[]>('/api/gl/dimensions'),
        apiFetch<GlPeriod[]>('/api/gl/periods'),
        apiFetch<GlPostingGroup[]>('/api/gl/posting-groups'),
        apiFetch<GlSettings>('/api/gl/settings'),
        apiFetch<GlJournalHeader[]>('/api/gl/journals'),
      ]);
      setAccounts(accs);
      setDimensions(dims);
      setPeriods(pers);
      setPostingGroups(pgs);
      setSettings(sets);
      setJournals(jnls);
    } catch (err: any) {
      notify(err.message || 'Failed to load GL engine metadata.', true);
    }
  }, [notify]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const baseCur = settings?.functional_currency || 'USD';
  const accByCode = useMemo(() => new Map(accounts.map((a) => [a.code, a])), [accounts]);
  const fxNum = useMemo(() => {
    if (currencyCode === baseCur) return 1;
    const n = Number(exchangeRate);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }, [currencyCode, baseCur, exchangeRate]);

  const deriveLineFx = useCallback(
    (l: GridLineDraft) => {
      const lineCur = l.currency_code || baseCur;
      if (lineCur === baseCur) return 1;
      const explicit = Number(l.exchange_rate);
      if (Number.isFinite(explicit) && explicit > 0) return explicit;
      return settings?.fx_rates?.[lineCur] ?? 1;
    },
    [baseCur, settings]
  );

  // Derive batch header date & date range directly from line posting dates
  const batchDateSummary = useMemo(() => {
    const validDates = lines
      .map((l) => l.tx_date)
      .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
      .sort();
    if (validDates.length === 0) {
      return { min: todayStr(), max: todayStr(), distinct: 1 };
    }
    const min = validDates[0];
    const max = validDates[validDates.length - 1];
    return { min, max, distinct: new Set(validDates).size };
  }, [lines]);

  // Derive header currency (shared currency if all lines match, otherwise baseCur)
  const batchCurrencySummary = useMemo(() => {
    const active = lines.filter((l) => l.account_code.trim() || l.debit || l.credit || l.description.trim());
    const source = active.length > 0 ? active : lines;
    const curs = Array.from(new Set(source.map((l) => l.currency_code || baseCur)));
    if (curs.length === 1 && curs[0] !== baseCur) {
      const firstLine = source.find((l) => (l.currency_code || baseCur) === curs[0]);
      return { code: curs[0], fx: firstLine ? deriveLineFx(firstLine) : (settings?.fx_rates?.[curs[0]] ?? 1), mixed: false };
    }
    return { code: baseCur, fx: 1, mixed: curs.length > 1 };
  }, [lines, baseCur, deriveLineFx, settings]);

  // Instant client-side totals (zero latency balance bar)
  const liveTotals = useMemo(() => {
    let txDr = 0;
    let txCr = 0;
    let baseDr = 0;
    let baseCr = 0;
    let hasControl = false;
    for (const l of lines) {
      const d = Math.round((Number(String(l.debit).replace(/[$,\s]/g, '')) || 0) * 100);
      const c = Math.round((Number(String(l.credit).replace(/[$,\s]/g, '')) || 0) * 100);
      const lineFx = deriveLineFx(l);
      txDr += d;
      txCr += c;
      baseDr += Math.round(d * lineFx);
      baseCr += Math.round(c * lineFx);
      const acc = accByCode.get(l.account_code.trim());
      if (acc && (acc.is_control_account ?? acc.is_control === 1)) {
        hasControl = true;
      }
    }
    return {
      txDr,
      txCr,
      baseDr,
      baseCr,
      oobBase: baseDr - baseCr,
      hasControl,
    };
  }, [lines, accByCode, deriveLineFx]);

  const effectiveEntryDate = batchDateSummary.max || entryDate || todayStr();

  const currentPeriod = useMemo(() => {
    return periods.find((p) => effectiveEntryDate >= p.start_date && effectiveEntryDate <= p.end_date) || null;
  }, [periods, effectiveEntryDate]);

  // Live per-transaction integrity check (group by reference, else posting_date + narration)
  const txIntegrity = useMemo(() => {
    const groups = new Map<
      string,
      {
        key: string;
        reference: string;
        posting_date: string;
        description: string;
        lineIdxs: number[];
        baseDr: number;
        baseCr: number;
        txCur: string;
        txFx: number;
        descs: Set<string>;
        dates: Set<string>;
      }
    >();

    lines.forEach((l, idx) => {
      const hasContent = Boolean(
        l.account_code.trim() ||
          l.debit.trim() ||
          l.credit.trim() ||
          l.reference.trim() ||
          l.description.trim()
      );
      if (!hasContent) return;
      const effRef = l.reference.trim() || reference.trim();
      const effDesc = l.description.trim() || description.trim();
      const effDate = l.tx_date || effectiveEntryDate;
      const key = effRef ? `ref:${effRef.toLowerCase()}` : `anon:${effDate}::${effDesc.toLowerCase()}`;
      const d = Math.round((Number(String(l.debit).replace(/[$,\s]/g, '')) || 0) * 100);
      const c = Math.round((Number(String(l.credit).replace(/[$,\s]/g, '')) || 0) * 100);
      const lineFx = deriveLineFx(l);
      const g = groups.get(key) || {
        key,
        reference: effRef,
        posting_date: effDate,
        description: effDesc,
        lineIdxs: [],
        baseDr: 0,
        baseCr: 0,
        txCur: l.currency_code || baseCur,
        txFx: lineFx,
        descs: new Set<string>(),
        dates: new Set<string>(),
      };
      g.lineIdxs.push(idx);
      g.baseDr += Math.round(d * lineFx);
      g.baseCr += Math.round(c * lineFx);
      g.descs.add(effDesc.toLowerCase());
      g.dates.add(effDate);
      groups.set(key, g);
    });

    const list = Array.from(groups.values()).map((g) => {
      const oob = g.baseDr - g.baseCr;
      const narrationOk = !g.reference || g.descs.size <= 1;
      const dateOk = !g.reference || g.dates.size <= 1;
      const balanced = oob === 0 && g.baseDr > 0;
      return {
        ...g,
        oob,
        narrationOk,
        dateOk,
        balanced,
        ok: balanced && narrationOk && dateOk,
      };
    });

    const badRowIdxs = new Set<number>();
    for (const g of list) {
      if (!g.ok) g.lineIdxs.forEach((i) => badRowIdxs.add(i));
    }
    return {
      groups: list,
      badRowIdxs,
      allOk: list.length > 0 && list.every((g) => g.ok),
    };
  }, [lines, reference, description, effectiveEntryDate, deriveLineFx, baseCur]);

  const buildPayload = useCallback(() => {
    return {
      id: editingId ?? undefined,
      entry_date: effectiveEntryDate,
      reference: reference.trim() || null,
      description: description.trim(),
      currency_code: batchCurrencySummary.code,
      exchange_rate: batchCurrencySummary.fx > 0 ? batchCurrencySummary.fx : 1,
      auto_reverse_enabled: autoReverseEnabled,
      auto_reverse_date: autoReverseEnabled ? autoReverseDate || null : null,
      control_override_requested: controlOverrideRequested,
      control_override_reason: controlOverrideReason.trim() || null,
      lines: lines
        .map((l, idx) => {
          const lineCur = l.currency_code || baseCur;
          const lineFx = deriveLineFx(l);
          const effRef = l.reference.trim() || reference.trim() || null;
          const effDesc = l.description.trim() || description.trim() || null;
          return {
            line_no: idx + 1,
            tx_date: l.tx_date || effectiveEntryDate,
            reference: effRef,
            account_code: l.account_code.trim().split(/\s+/)[0],
            description: effDesc,
            debit: Number(String(l.debit).replace(/[$,\s]/g, '')) || 0,
            credit: Number(String(l.credit).replace(/[$,\s]/g, '')) || 0,
            currency_code: lineCur,
            exchange_rate: lineFx > 0 ? lineFx : 1,
            tax_code: l.tax_code || 'NONE',
            dimensions: {
              ...(l.dimensions.branch ? { branch: l.dimensions.branch } : {}),
              ...(l.dimensions.cost_center ? { cost_center: l.dimensions.cost_center } : {}),
              ...(l.dimensions.department ? { department: l.dimensions.department } : {}),
            },
            memo: effDesc,
          };
        })
        .filter((l) => l.account_code || l.debit > 0 || l.credit > 0 || l.description),
    };
  }, [
    editingId,
    effectiveEntryDate,
    reference,
    description,
    batchCurrencySummary,
    autoReverseEnabled,
    autoReverseDate,
    controlOverrideRequested,
    controlOverrideReason,
    lines,
    baseCur,
    deriveLineFx,
  ]);

  // Debounced server-side pre-flight validation
  useEffect(() => {
    if (subTab !== 'entry') return;
    const timer = window.setTimeout(async () => {
      try {
        setValidating(true);
        const res = await apiFetch<GlPreviewResponse>('/api/gl/journals/preview', {
          method: 'POST',
          json: buildPayload(),
        });
        setPreview(res);
      } catch {
        // Keep last valid state on transient cancel
      } finally {
        setValidating(false);
      }
    }, 280);
    return () => window.clearTimeout(timer);
  }, [buildPayload, subTab]);

  const setCellRef = (rowIdx: number, colKey: string) => (el: HTMLInputElement | HTMLSelectElement | null) => {
    const k = `${rowIdx}:${colKey}`;
    if (el) cellRefs.current.set(k, el);
    else cellRefs.current.delete(k);
  };

  const focusCell = (rowIdx: number, colKey: string) => {
    window.setTimeout(() => {
      const target = cellRefs.current.get(`${rowIdx}:${colKey}`);
      target?.focus();
    }, 20);
  };

  const updateLine = (idx: number, patch: Partial<GridLineDraft>) => {
    setLines((prev) => prev.map((l, i) => (i === idx ? { ...l, ...patch } : l)));
  };

  const updateLineDim = (idx: number, dimKey: string, val: string) => {
    setLines((prev) =>
      prev.map((l, i) =>
        i === idx ? { ...l, dimensions: { ...l.dimensions, [dimKey]: val } } : l
      )
    );
  };

  const duplicateLine = (idx: number) => {
    setLines((prev) => {
      const src = prev[idx];
      const next = [...prev];
      next.splice(idx + 1, 0, makeEmptyLine({ ...src, dimensions: { ...src.dimensions } }));
      return next;
    });
  };

  const removeLine = (idx: number) => {
    setLines((prev) => (prev.length <= 2 ? [makeEmptyLine(), makeEmptyLine()] : prev.filter((_, i) => i !== idx)));
  };

  const copyDownField = (idx: number, colKey: string) => {
    if (idx <= 0) return;
    const above = lines[idx - 1];
    if (colKey === 'tx_date') updateLine(idx, { tx_date: above.tx_date });
    else if (colKey === 'reference') updateLine(idx, { reference: above.reference });
    else if (colKey === 'account') updateLine(idx, { account_code: above.account_code });
    else if (colKey === 'description') updateLine(idx, { description: above.description });
    else if (colKey === 'currency') updateLine(idx, { currency_code: above.currency_code || baseCur, exchange_rate: above.exchange_rate });
    else if (colKey === 'fx_rate') updateLine(idx, { exchange_rate: above.exchange_rate });
    else if (colKey === 'tax') updateLine(idx, { tax_code: above.tax_code });
    else if (colKey === 'debit') updateLine(idx, { debit: above.debit, credit: '' });
    else if (colKey === 'credit') updateLine(idx, { credit: above.credit, debit: '' });
    else updateLineDim(idx, colKey, above.dimensions[colKey] || '');
  };

  // Auto-carry forward posting date, reference, narration, and currency when last transaction is still unbalanced
  const makeNextLineFromContext = (prevRows: GridLineDraft[]): GridLineDraft => {
    const last = prevRows[prevRows.length - 1];
    if (!last) return makeEmptyLine({ tx_date: effectiveEntryDate, reference: reference.trim(), description: description.trim() });
    const lastKey = (last.reference.trim() || reference.trim())
      ? `ref:${(last.reference.trim() || reference.trim()).toLowerCase()}`
      : `anon:${last.tx_date || effectiveEntryDate}::${(last.description.trim() || description.trim()).toLowerCase()}`;
    const group = txIntegrity.groups.find((g) => g.key === lastKey);
    const keepTxn = Boolean(group && !group.balanced);
    return makeEmptyLine({
      tx_date: last.tx_date || effectiveEntryDate,
      reference: keepTxn ? (last.reference || reference.trim()) : reference.trim(),
      description: keepTxn ? (last.description || description.trim()) : description.trim(),
      currency_code: keepTxn ? (last.currency_code || baseCur) : baseCur,
      exchange_rate: keepTxn ? last.exchange_rate : '1',
    });
  };

  const handleGridKeyDown = (e: React.KeyboardEvent, rowIdx: number, colKey: string) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') {
      e.preventDefault();
      copyDownField(rowIdx, colKey);
      return;
    }
    if (e.altKey && e.key.toLowerCase() === 'n') {
      e.preventDefault();
      setLines((prev) => [...prev, makeNextLineFromContext(prev)]);
      focusCell(lines.length, 'tx_date');
      return;
    }
    if (e.key === 'F2' && colKey === 'account') {
      e.preventDefault();
      setLookupRow(rowIdx);
      setLookupQuery(lines[rowIdx]?.account_code || '');
      return;
    }
    if (e.key === 'ArrowRight') {
      const target = e.target as HTMLInputElement;
      const atEnd =
        target.tagName === 'SELECT' ||
        target.type === 'date' ||
        (typeof target.selectionStart === 'number' && target.selectionStart === target.value.length);
      if (atEnd) {
        const colIdx = GRID_COL_ORDER.indexOf(colKey);
        if (colIdx >= 0 && colIdx < GRID_COL_ORDER.length - 1) {
          e.preventDefault();
          focusCell(rowIdx, GRID_COL_ORDER[colIdx + 1]);
        }
      }
      return;
    }
    if (e.key === 'ArrowLeft') {
      const target = e.target as HTMLInputElement;
      const atStart =
        target.tagName === 'SELECT' ||
        target.type === 'date' ||
        (typeof target.selectionStart === 'number' && target.selectionStart === 0 && target.selectionEnd === 0);
      if (atStart) {
        const colIdx = GRID_COL_ORDER.indexOf(colKey);
        if (colIdx > 0) {
          e.preventDefault();
          focusCell(rowIdx, GRID_COL_ORDER[colIdx - 1]);
        }
      }
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (rowIdx + 1 < lines.length) focusCell(rowIdx + 1, colKey);
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (rowIdx - 1 >= 0) focusCell(rowIdx - 1, colKey);
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (rowIdx + 1 < lines.length) {
        focusCell(rowIdx + 1, colKey);
      } else {
        setLines((prev) => [...prev, makeNextLineFromContext(prev)]);
        focusCell(rowIdx + 1, 'tx_date');
      }
      return;
    }
    if (e.key === 'Tab' && !e.shiftKey && colKey === GRID_COL_ORDER[GRID_COL_ORDER.length - 1] && rowIdx === lines.length - 1) {
      e.preventDefault();
      setLines((prev) => [...prev, makeNextLineFromContext(prev)]);
      focusCell(rowIdx + 1, 'tx_date');
    }
  };

  const resetEditor = () => {
    setEditingId(null);
    setEditingNo(null);
    setEntryDate(todayStr());
    setReference('');
    setDescription('');
    setCurrencyCode(baseCur);
    setExchangeRate('1');
    setAutoReverseEnabled(false);
    setAutoReverseDate('');
    setControlOverrideRequested(false);
    setControlOverrideReason('');
    setLines([makeEmptyLine(), makeEmptyLine()]);
    setQueuedFiles([]);
    setExistingAttachments([]);
  };

  const loadJournalIntoEditor = (j: GlJournalHeader) => {
    setEditingId(j.id);
    setEditingNo(j.journal_no);
    setEntryDate(j.entry_date);
    setReference(j.reference || '');
    setDescription(j.description);
    setCurrencyCode(j.currency_code);
    setExchangeRate(String(j.exchange_rate));
    setAutoReverseEnabled(j.auto_reverse_enabled);
    setAutoReverseDate(j.auto_reverse_date || '');
    setControlOverrideRequested(j.control_override_used);
    setControlOverrideReason(j.control_override_reason || '');
    setLines(
      j.lines.length >= 2
        ? j.lines.map((l) => ({
            key: `ed-${l.line_no}-${Date.now()}`,
            tx_date: l.tx_date || j.entry_date,
            reference: l.reference || j.reference || '',
            account_code: l.account_code,
            description: l.description || l.memo || '',
            debit: l.tx_debit_cents > 0 ? (l.tx_debit_cents / 100).toFixed(2) : '',
            credit: l.tx_credit_cents > 0 ? (l.tx_credit_cents / 100).toFixed(2) : '',
            currency_code: l.currency_code,
            exchange_rate: String(l.exchange_rate),
            tax_code: l.tax_code || 'NONE',
            dimensions: { ...(l.dimensions || {}) },
            memo: l.memo || '',
          }))
        : [makeEmptyLine({ tx_date: j.entry_date, reference: j.reference || '' }), makeEmptyLine({ tx_date: j.entry_date, reference: j.reference || '' })]
    );
    setExistingAttachments(j.attachments || []);
    setQueuedFiles([]);
    setSubTab('entry');
  };

  const uploadQueuedAttachments = async (journalId: number) => {
    for (const f of queuedFiles) {
      await apiFetch(`/api/gl/journals/${journalId}/attachments`, {
        method: 'POST',
        json: {
          filename: f.filename,
          mime_type: f.mime_type,
          content_base64: f.content_base64,
          line_no: f.line_no,
        },
      });
    }
    setQueuedFiles([]);
  };

  const handleSaveDraft = async () => {
    try {
      setBusy(true);
      const url = editingId ? `/api/gl/journals/${editingId}/draft` : '/api/gl/journals/draft';
      const method = editingId ? 'PUT' : 'POST';
      const res = await apiFetch<{ journal: GlJournalHeader }>(url, { method, json: buildPayload() });
      await uploadQueuedAttachments(res.journal.id);
      setEditingId(res.journal.id);
      setEditingNo(res.journal.journal_no);
      setExistingAttachments(res.journal.attachments || []);
      await loadAll();
      notify(`Saved draft ${res.journal.journal_no}.`);
    } catch (err: any) {
      notify(err.message, true);
    } finally {
      setBusy(false);
    }
  };

  const handleOpenPreview = async () => {
    try {
      setValidating(true);
      const res = await apiFetch<GlPreviewResponse>('/api/gl/journals/preview', {
        method: 'POST',
        json: buildPayload(),
      });
      setPreview(res);
      setPreviewOpen(true);
    } catch (err: any) {
      notify(err.message, true);
    } finally {
      setValidating(false);
    }
  };

  const handlePost = async () => {
    try {
      setBusy(true);
      const res = await apiFetch<{ outcome: 'POSTED' | 'PENDING_APPROVAL'; journal: GlJournalHeader; auto_reversal: GlJournalHeader | null }>(
        '/api/gl/journals/post',
        { method: 'POST', json: buildPayload() }
      );
      await uploadQueuedAttachments(res.journal.id);
      await loadAll();
      setPreviewOpen(false);
      if (res.outcome === 'PENDING_APPROVAL') {
        notify(`${res.journal.journal_no} exceeds approval threshold and was submitted for Maker-Checker review.`);
      } else {
        const revNote = res.auto_reversal ? ` Auto-reversal ${res.auto_reversal.journal_no} scheduled for ${res.auto_reversal.entry_date}.` : '';
        notify(`Posted immutable journal ${res.journal.journal_no}.${revNote}`);
      }
      resetEditor();
      onJournalPosted?.();
    } catch (err: any) {
      notify(err.message, true);
    } finally {
      setBusy(false);
    }
  };

  const handleFilesSelected = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const lineNum = attachLineNo ? Number(attachLineNo) : null;
    for (const file of Array.from(files)) {
      if (file.size > 5 * 1024 * 1024) {
        notify(`"${file.name}" exceeds 5 MB limit.`, true);
        continue;
      }
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result || ''));
        r.onerror = () => reject(new Error('Failed to read file.'));
        r.readAsDataURL(file);
      });
      const mime = file.type || (file.name.toLowerCase().endsWith('.csv') ? 'text/csv' : 'application/octet-stream');
      setQueuedFiles((prev) => [
        ...prev,
        {
          id: `qf-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          filename: file.name,
          mime_type: mime,
          size_bytes: file.size,
          content_base64: dataUrl,
          line_no: lineNum,
        },
      ]);
    }
  };

  const handleDownloadAttachment = async (attId: number, filename: string) => {
    try {
      const token = getAuthToken();
      const res = await fetch(`/api/gl/attachments/${attId}/download`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        credentials: 'include',
      });
      if (!res.ok) throw new Error('Download failed.');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err: any) {
      notify(err.message, true);
    }
  };

  const handleApplyPaste = () => {
    const parsed = parsePasteRows(pasteText, entryDate);
    if (parsed.length === 0) {
      notify('No valid journal rows found in pasted text.', true);
      return;
    }
    setLines(parsed.length === 1 ? [parsed[0], makeEmptyLine({ tx_date: entryDate })] : parsed);
    setPasteOpen(false);
    setPasteText('');
    notify(`Imported ${parsed.length} row(s) into batch grid.`);
  };

  const handleCsvFileImport = async (files: FileList | null) => {
    if (!files || !files[0]) return;
    const text = await files[0].text();
    const parsed = parsePasteRows(text, entryDate);
    if (parsed.length === 0) {
      notify('CSV file contained no valid rows.', true);
      return;
    }
    setLines(parsed.length === 1 ? [parsed[0], makeEmptyLine({ tx_date: entryDate })] : parsed);
    notify(`Imported ${parsed.length} row(s) from ${files[0].name}.`);
    if (csvInputRef.current) csvInputRef.current.value = '';
  };

  const handleDownloadTemplate = () => {
    downloadCsv('journal_import_template.csv', JOURNAL_IMPORT_HEADERS, buildJournalTemplateRows(effectiveEntryDate || todayStr()));
    notify('Downloaded journal_import_template.csv with posting date & currency examples.');
  };

  const fetchRatesForDate = useCallback(
    async (dateStr: string, targetRowIdx?: number, targetCur?: string) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return;
      let rateMap = fxDateCacheRef.current.get(dateStr);
      if (!rateMap) {
        try {
          setFxFetchingDate(dateStr);
          const res = await apiFetch<{
            requested_date: string;
            live_status: string;
            rates: Record<
              string,
              { base_per_unit: number; units_per_usd: number; rate_date: string; source: string; is_exact_date: boolean }
            >;
          }>(`/api/gl/fx/rates-for-date?date=${encodeURIComponent(dateStr)}`);
          rateMap = res.rates || {};
          fxDateCacheRef.current.set(dateStr, rateMap);
          setFxRateMeta((prev) => {
            const next = { ...prev };
            for (const [c, info] of Object.entries(rateMap!)) {
              next[`${dateStr}::${c}`] = {
                rate_date: info.rate_date,
                source: info.source,
                is_exact_date: info.is_exact_date,
              };
            }
            return next;
          });
        } catch {
          return;
        } finally {
          setFxFetchingDate((cur) => (cur === dateStr ? null : cur));
        }
      }
      if (typeof targetRowIdx === 'number' && targetCur && targetCur !== baseCur) {
        const match = rateMap[targetCur];
        if (match && match.base_per_unit > 0) {
          setLines((prev) =>
            prev.map((l, i) =>
              i === targetRowIdx && (l.currency_code || baseCur) === targetCur
                ? { ...l, exchange_rate: String(match.base_per_unit) }
                : l
            )
          );
        }
      }
    },
    [baseCur]
  );

  const handleLineDateChange = (idx: number, nextDate: string) => {
    const row = lines[idx];
    const lineCur = row?.currency_code || baseCur;
    updateLine(idx, { tx_date: nextDate });
    if (/^\d{4}-\d{2}-\d{2}$/.test(nextDate)) {
      void fetchRatesForDate(nextDate, lineCur !== baseCur ? idx : undefined, lineCur !== baseCur ? lineCur : undefined);
    }
  };

  const handleLineCurrencyChange = (idx: number, nextCur: string) => {
    if (nextCur === baseCur) {
      updateLine(idx, { currency_code: baseCur, exchange_rate: '1' });
      return;
    }
    const rowDate = lines[idx]?.tx_date || effectiveEntryDate;
    const cached = fxDateCacheRef.current.get(rowDate)?.[nextCur];
    const fallbackRate = cached?.base_per_unit ?? settings?.fx_rates?.[nextCur];
    updateLine(idx, { currency_code: nextCur, exchange_rate: fallbackRate ? String(fallbackRate) : '' });
    void fetchRatesForDate(rowDate, idx, nextCur);
  };

  const handleBalanceTransaction = (g: (typeof txIntegrity.groups)[number]) => {
    if (g.oob === 0) return;
    const fx = g.txFx > 0 ? g.txFx : 1;
    const txAmt = (Math.abs(g.oob) / fx / 100).toFixed(2);
    setLines((prev) => [
      ...prev,
      makeEmptyLine({
        tx_date: g.posting_date,
        reference: g.reference,
        description: g.description,
        currency_code: g.txCur,
        exchange_rate: g.txCur === baseCur ? '1' : String(fx),
        debit: g.oob < 0 ? txAmt : '',
        credit: g.oob > 0 ? txAmt : '',
      }),
    ]);
  };

  const handleAutoBalance = () => {
    const firstUnbal = txIntegrity.groups.find((g) => g.oob !== 0);
    if (firstUnbal) {
      handleBalanceTransaction(firstUnbal);
      return;
    }
    const diff = liveTotals.oobBase;
    if (diff === 0) return;
    const abs = (Math.abs(diff) / 100).toFixed(2);
    setLines((prev) => [
      ...prev,
      makeEmptyLine({
        tx_date: effectiveEntryDate,
        reference: reference.trim(),
        currency_code: baseCur,
        exchange_rate: '1',
        debit: diff < 0 ? abs : '',
        credit: diff > 0 ? abs : '',
        description: description.trim() || 'Auto-balanced offset',
      }),
    ]);
  };

  const handleExecuteReverse = async () => {
    if (!reverseTarget) return;
    try {
      setBusy(true);
      const res = await apiFetch<{ original: GlJournalHeader; reversal: GlJournalHeader; repost_draft: GlJournalHeader | null }>(
        `/api/gl/journals/${reverseTarget.id}/reverse`,
        {
          method: 'POST',
          json: {
            reversal_date: reverseDate,
            reason: reverseReason.trim(),
            repost_draft: reverseRepost,
          },
        }
      );
      await loadAll();
      setReverseTarget(null);
      setReverseReason('');
      if (res.repost_draft) {
        loadJournalIntoEditor(res.repost_draft);
        notify(`Reversed ${res.original.journal_no} via ${res.reversal.journal_no}. Draft ${res.repost_draft.journal_no} loaded for correction.`);
      } else {
        notify(`Reversed ${res.original.journal_no} via immutable offset ${res.reversal.journal_no}.`);
      }
      onJournalPosted?.();
    } catch (err: any) {
      notify(err.message, true);
    } finally {
      setBusy(false);
    }
  };

  const handleApproveJournal = async (j: GlJournalHeader) => {
    try {
      setBusy(true);
      const res = await apiFetch<{ journal: GlJournalHeader }>(`/api/gl/journals/${j.id}/approve`, { method: 'POST' });
      await loadAll();
      notify(`Approved and posted ${res.journal.journal_no}.`);
      onJournalPosted?.();
    } catch (err: any) {
      notify(err.message, true);
    } finally {
      setBusy(false);
    }
  };

  const handleRejectJournal = async () => {
    if (!rejectTarget) return;
    try {
      setBusy(true);
      await apiFetch(`/api/gl/journals/${rejectTarget.id}/reject`, {
        method: 'POST',
        json: { reason: rejectReason.trim() },
      });
      setRejectTarget(null);
      setRejectReason('');
      await loadAll();
      notify(`Rejected ${rejectTarget.journal_no} back to maker.`);
    } catch (err: any) {
      notify(err.message, true);
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteDraft = async (j: GlJournalHeader) => {
    try {
      await apiFetch(`/api/gl/journals/${j.id}/draft`, { method: 'DELETE' });
      if (editingId === j.id) resetEditor();
      await loadAll();
      notify(`Deleted draft ${j.journal_no}.`);
    } catch (err: any) {
      notify(err.message, true);
    }
  };

  const filteredJournals = useMemo(() => {
    const q = regSearch.trim().toLowerCase();
    return journals.filter((j) => {
      if (regStatus !== 'ALL' && j.status !== regStatus) return false;
      if (q && !`${j.journal_no} ${j.reference || ''} ${j.description}`.toLowerCase().includes(q)) return false;
      if (regBranch && !j.lines.some((l) => l.dimensions?.branch === regBranch)) return false;
      return true;
    });
  }, [journals, regStatus, regSearch, regBranch]);

  const pendingCount = journals.filter((j) => j.status === 'PENDING_APPROVAL').length;
  const dimByKey = useMemo(() => new Map(dimensions.map((d) => [d.key, d])), [dimensions]);
  const currencyList = useMemo(() => {
    const keys = Object.keys(settings?.fx_rates || { USD: 1 });
    if (!keys.includes(baseCur)) keys.unshift(baseCur);
    return keys;
  }, [settings, baseCur]);

  const preflightValid =
    Boolean(preview?.valid) &&
    liveTotals.oobBase === 0 &&
    liveTotals.baseDr > 0 &&
    txIntegrity.allOk;
  const multiCur = currencyCode !== baseCur;

  const statusTextClass = (s: GlJournalHeader['status']) => {
    if (s === 'POSTED') return 'text-emerald-700 dark:text-emerald-400';
    if (s === 'PENDING_APPROVAL') return 'text-amber-700 dark:text-amber-400';
    if (s === 'REVERSED') return 'text-slate-500 dark:text-slate-400 line-through';
    if (s === 'REJECTED') return 'text-rose-700 dark:text-rose-400';
    return 'text-slate-600 dark:text-slate-300';
  };

  return (
    <div className="space-y-4">
      {/* Sub-navigation Bar (underline style, zero-pill) */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800">
        <nav className="flex flex-wrap items-center gap-5 text-xs font-medium">
          {(
            [
              ['entry', editingNo ? `Batch Entry (${editingNo})` : 'Batch Entry'],
              ['register', pendingCount > 0 ? `Journal Register · ${pendingCount} pending` : 'Journal Register'],
              ['fx_fctr', 'RBZ FX & FCTR Close'],
              ['dimensional', 'Dimensional Summary'],
              ['dimensions', 'Dimensions'],
              ['posting_groups', 'Posting Groups'],
              ['periods', 'Periods & Controls'],
            ] as Array<[SubTab, string]>
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setSubTab(key)}
              className={`whitespace-nowrap border-b-2 pb-2.5 transition-colors ${
                subTab === key
                  ? 'border-slate-900 text-slate-900 dark:border-slate-100 dark:text-slate-100'
                  : 'border-transparent text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              {label}
            </button>
          ))}
        </nav>
        {toast && (
          <div
            role="status"
            className={`mb-2 text-xs font-medium ${
              toast.error ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-700 dark:text-emerald-400'
            }`}
          >
            {toast.msg}
          </div>
        )}
      </div>

      {/* ==================== TAB 1: DENSE EXCEL-LIKE BATCH POSTING GRID ==================== */}
      {subTab === 'entry' && (
        <div className="space-y-3">
          {/* Header Metadata Bar */}
          <div className="rounded-md border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
            <div className="grid gap-3 md:grid-cols-12">
              <div className="md:col-span-3">
                <div className="flex items-center justify-between">
                  <label className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Default Reference
                  </label>
                  {reference.trim() && (
                    <button
                      type="button"
                      onClick={() => setLines((prev) => prev.map((l) => ({ ...l, reference: reference.trim() })))}
                      className="text-[10px] font-medium text-sky-600 hover:underline dark:text-sky-400"
                    >
                      Apply all
                    </button>
                  )}
                </div>
                <input
                  placeholder="TXN-2026-001"
                  value={reference}
                  onChange={(e) => setReference(e.target.value)}
                  className="mt-1 w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono text-xs text-slate-900 focus:border-slate-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
                <div className="mt-1 flex items-center gap-1.5 text-[10px] text-slate-500 dark:text-slate-400">
                  <span className="font-mono">
                    {batchDateSummary.distinct > 1
                      ? `${batchDateSummary.min} → ${batchDateSummary.max}`
                      : batchDateSummary.max}
                  </span>
                  <span>·</span>
                  {currentPeriod ? (
                    <span
                      className={
                        currentPeriod.status === 'CLOSED'
                          ? 'font-medium text-rose-600 dark:text-rose-400'
                          : currentPeriod.status === 'SOFT_CLOSED'
                            ? 'font-medium text-amber-600 dark:text-amber-400'
                            : 'text-emerald-700 dark:text-emerald-400'
                      }
                    >
                      {currentPeriod.period_name} ({currentPeriod.status})
                    </span>
                  ) : (
                    <span className="text-amber-600 dark:text-amber-400">Period unconfigured</span>
                  )}
                </div>
              </div>
              <div className="md:col-span-6">
                <div className="flex items-center justify-between">
                  <label className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Default Narration / Description
                  </label>
                  {description.trim() && (
                    <button
                      type="button"
                      onClick={() => setLines((prev) => prev.map((l) => ({ ...l, description: description.trim() })))}
                      className="text-[10px] font-medium text-sky-600 hover:underline dark:text-sky-400"
                    >
                      Apply all
                    </button>
                  )}
                </div>
                <input
                  placeholder="e.g. Month-end operating accruals — same narration & reference per transaction"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className="mt-1 w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900 focus:border-slate-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
                <div className="mt-1 font-mono text-[10px] text-slate-400">
                  Base: {baseCur} · RBZ FX auto-picks when Posting Date is selected
                  {fxFetchingDate ? ` · fetching RBZ (${fxFetchingDate})…` : ''}
                  {batchCurrencySummary.mixed ? ' · Mixed currencies' : batchCurrencySummary.code !== baseCur ? ` · All ${batchCurrencySummary.code}` : ''}
                </div>
              </div>
              <div className="md:col-span-3">
                <label className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  <input
                    type="checkbox"
                    checked={autoReverseEnabled}
                    onChange={(e) => setAutoReverseEnabled(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  Auto-Reverse On
                </label>
                <input
                  type="date"
                  disabled={!autoReverseEnabled}
                  value={autoReverseDate}
                  onChange={(e) => setAutoReverseDate(e.target.value)}
                  className="mt-1 w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono text-xs text-slate-900 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
            </div>

            {/* Control Account Override Row (contextual) */}
            {liveTotals.hasControl && (
              <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-slate-200 pt-2.5 text-xs dark:border-slate-800">
                <span className="inline-flex items-center gap-1.5 font-medium text-amber-700 dark:text-amber-400">
                  <Lock className="h-3.5 w-3.5" /> Control account detected
                </span>
                {settings?.can_override_control_account ? (
                  <>
                    <label className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-300">
                      <input
                        type="checkbox"
                        checked={controlOverrideRequested}
                        onChange={(e) => setControlOverrideRequested(e.target.checked)}
                        className="rounded border-slate-300"
                      />
                      Enable Control Account Override
                    </label>
                    {controlOverrideRequested && (
                      <input
                        placeholder="Mandatory audit justification (min 5 chars)"
                        value={controlOverrideReason}
                        onChange={(e) => setControlOverrideReason(e.target.value)}
                        className="min-w-[260px] flex-1 rounded border border-amber-300 bg-amber-50/40 px-2 py-1 text-xs text-slate-900 focus:outline-none dark:border-amber-700/60 dark:bg-amber-950/30 dark:text-slate-100"
                      />
                    )}
                  </>
                ) : (
                  <span className="text-rose-600 dark:text-rose-400">
                    Your role lacks control account override permission.
                  </span>
                )}
              </div>
            )}
          </div>

          {/* Grid Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setLines((prev) => [...prev, makeNextLineFromContext(prev)])}
                className="inline-flex items-center gap-1.5 rounded border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <Plus className="h-3.5 w-3.5" /> Add Row
              </button>
              <button
                type="button"
                onClick={() => setPasteOpen(true)}
                className="inline-flex items-center gap-1.5 rounded border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <FileSpreadsheet className="h-3.5 w-3.5" /> Paste Excel / CSV
              </button>
              <button
                type="button"
                onClick={() => csvInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <Upload className="h-3.5 w-3.5" /> Import CSV
              </button>
              <button
                type="button"
                onClick={handleDownloadTemplate}
                className="inline-flex items-center gap-1.5 rounded border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <Download className="h-3.5 w-3.5" /> Download Template
              </button>
              <input ref={csvInputRef} type="file" accept=".csv,.tsv,.txt" className="hidden" onChange={(e) => handleCsvFileImport(e.target.files)} />
              {liveTotals.oobBase !== 0 && (
                <button
                  type="button"
                  onClick={handleAutoBalance}
                  className="inline-flex items-center gap-1 rounded px-2 py-1 font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  Auto-Balance Line
                </button>
              )}
              {editingId && (
                <button
                  type="button"
                  onClick={resetEditor}
                  className="text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
                >
                  Cancel Edit
                </button>
              )}
            </div>
            <span className="hidden font-mono text-[10px] text-slate-400 xl:inline">
              Shortcuts: Tab/Enter/Arrows · F2 Lookup · Ctrl+D Copy Down · Alt+N New Row
            </span>
          </div>

          {/* Account Autocomplete Datalist */}
          <datalist id="gl-account-options">
            {accounts.map((a) => (
              <option key={a.id} value={a.code}>
                {a.code} — {a.name} ({a.type}){(a.is_control_account ?? a.is_control === 1) ? ' [CONTROL]' : ''}
              </option>
            ))}
          </datalist>

          {/* Dense Excel-Like Batch Posting Grid */}
          <div className="overflow-x-auto rounded-md border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
            <table className="w-full min-w-[1380px] border-collapse text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-400">
                <tr>
                  <th className="w-8 px-2 py-1.5 text-center">#</th>
                  <th className="w-32 px-1.5 py-1.5">Posting Date</th>
                  <th className="w-28 px-1.5 py-1.5">Reference</th>
                  <th className="w-52 px-2 py-1.5">GL Account</th>
                  <th className="min-w-[190px] px-2 py-1.5">Description (Narration)</th>
                  <th className="w-20 px-1.5 py-1.5">CCY</th>
                  <th className="w-28 px-1.5 py-1.5 text-right">FX Rate</th>
                  <th className="w-24 px-2 py-1.5 text-right">Dr (Tx)</th>
                  <th className="w-24 px-2 py-1.5 text-right">Cr (Tx)</th>
                  <th className="w-24 px-2 py-1.5 text-right">Dr ({baseCur})</th>
                  <th className="w-24 px-2 py-1.5 text-right">Cr ({baseCur})</th>
                  <th className="w-20 px-1.5 py-1.5">Tax</th>
                  <th className="w-24 px-1.5 py-1.5">Branch</th>
                  <th className="w-24 px-1.5 py-1.5">Cost Ctr</th>
                  <th className="w-24 px-1.5 py-1.5">Dept</th>
                  <th className="w-16 px-2 py-1.5 text-right">Row</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                {lines.map((line, idx) => {
                  const acc = accByCode.get(line.account_code.trim().split(/\s+/)[0]);
                  const isCtrl = Boolean(acc && (acc.is_control_account ?? acc.is_control === 1));
                  const lineCur = line.currency_code || baseCur;
                  const lineFx = deriveLineFx(line);
                  const lineDate = line.tx_date || effectiveEntryDate;
                  const rateMeta = fxRateMeta[`${lineDate}::${lineCur}`];
                  const drTxCents = Math.round((Number(String(line.debit).replace(/[$,\s]/g, '')) || 0) * 100);
                  const crTxCents = Math.round((Number(String(line.credit).replace(/[$,\s]/g, '')) || 0) * 100);
                  const drBaseCents = Math.round(drTxCents * lineFx);
                  const crBaseCents = Math.round(crTxCents * lineFx);
                  const linePeriod = periods.find((p) => lineDate >= p.start_date && lineDate <= p.end_date);
                  const lineClosed = linePeriod?.status === 'CLOSED';
                  const rowInvalid = txIntegrity.badRowIdxs.has(idx);

                  return (
                    <tr
                      key={line.key}
                      className={`group ${
                        rowInvalid
                          ? 'bg-rose-50/40 hover:bg-rose-50/70 dark:bg-rose-950/15 dark:hover:bg-rose-950/30'
                          : 'hover:bg-slate-50/80 dark:hover:bg-slate-800/35'
                      }`}
                    >
                      <td className="px-2 py-1 text-center font-mono text-[11px] text-slate-400">{idx + 1}</td>
                      <td className="px-1 py-1">
                        <input
                          ref={setCellRef(idx, 'tx_date')}
                          type="date"
                          value={lineDate}
                          onChange={(e) => handleLineDateChange(idx, e.target.value)}
                          onKeyDown={(e) => handleGridKeyDown(e, idx, 'tx_date')}
                          className={`w-full rounded border bg-transparent px-1 py-0.5 font-mono text-[11px] focus:bg-white focus:outline-none dark:focus:bg-slate-950 ${
                            lineClosed
                              ? 'border-rose-400 text-rose-700 dark:text-rose-400'
                              : 'border-transparent text-slate-800 focus:border-slate-400 dark:text-slate-200'
                          }`}
                        />
                        {lineClosed && (
                          <div className="px-1 text-[9px] font-medium text-rose-600 dark:text-rose-400">CLOSED</div>
                        )}
                      </td>
                      <td className="px-1 py-1">
                        <input
                          ref={setCellRef(idx, 'reference')}
                          placeholder={reference.trim() || 'TXN-001'}
                          value={line.reference}
                          onChange={(e) => updateLine(idx, { reference: e.target.value })}
                          onKeyDown={(e) => handleGridKeyDown(e, idx, 'reference')}
                          className="w-full rounded border border-transparent bg-transparent px-1.5 py-0.5 font-mono text-[11px] text-slate-900 focus:border-slate-400 focus:bg-white focus:outline-none dark:text-slate-100 dark:focus:bg-slate-950"
                        />
                      </td>
                      <td className="px-1.5 py-1">
                        <div className="flex items-center gap-1">
                          <input
                            ref={setCellRef(idx, 'account')}
                            list="gl-account-options"
                            placeholder="Code (F2)"
                            value={line.account_code}
                            onChange={(e) => updateLine(idx, { account_code: e.target.value })}
                            onKeyDown={(e) => handleGridKeyDown(e, idx, 'account')}
                            className="w-full rounded border border-transparent bg-transparent px-1.5 py-0.5 font-mono text-xs text-slate-900 focus:border-slate-400 focus:bg-white focus:outline-none dark:text-slate-100 dark:focus:bg-slate-950"
                          />
                          <button
                            type="button"
                            title="Quick Account Lookup (F2)"
                            onClick={() => {
                              setLookupRow(idx);
                              setLookupQuery(line.account_code || '');
                            }}
                            className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-800 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                          >
                            <Search className="h-3 w-3" />
                          </button>
                          {isCtrl && (
                            <span title={`Control account (${acc?.subledger_type || 'Subledger'})`}>
                              <Lock className="h-3 w-3 shrink-0 text-amber-600 dark:text-amber-400" />
                            </span>
                          )}
                        </div>
                        {acc && (
                          <div className="truncate px-1.5 text-[10px] text-slate-400" title={acc.name}>
                            {acc.name}
                          </div>
                        )}
                      </td>
                      <td className="px-1 py-1">
                        <input
                          ref={setCellRef(idx, 'description')}
                          placeholder={description.trim() || 'Same narration per txn'}
                          value={line.description}
                          onChange={(e) => updateLine(idx, { description: e.target.value })}
                          onKeyDown={(e) => handleGridKeyDown(e, idx, 'description')}
                          className="w-full rounded border border-transparent bg-transparent px-1.5 py-0.5 text-xs text-slate-900 focus:border-slate-400 focus:bg-white focus:outline-none dark:text-slate-100 dark:focus:bg-slate-950"
                        />
                      </td>
                      <td className="px-1 py-1">
                        <select
                          ref={setCellRef(idx, 'currency')}
                          value={lineCur}
                          onChange={(e) => handleLineCurrencyChange(idx, e.target.value)}
                          onKeyDown={(e) => handleGridKeyDown(e, idx, 'currency')}
                          className="w-full rounded border border-transparent bg-transparent px-1 py-0.5 font-mono text-[11px] font-medium text-slate-800 focus:border-slate-400 focus:bg-white focus:outline-none dark:text-slate-200 dark:focus:bg-slate-950"
                        >
                          {currencyList.map((c) => (
                            <option key={c} value={c}>{c}</option>
                          ))}
                        </select>
                      </td>
                      <td className="px-1 py-1">
                        <input
                          ref={setCellRef(idx, 'fx_rate')}
                          type="number"
                          step="0.0001"
                          min="0.000001"
                          disabled={lineCur === baseCur}
                          value={lineCur === baseCur ? '1' : (line.exchange_rate ?? String(lineFx))}
                          onChange={(e) => updateLine(idx, { exchange_rate: e.target.value })}
                          onKeyDown={(e) => handleGridKeyDown(e, idx, 'fx_rate')}
                          title={lineCur === baseCur ? `${baseCur} base rate (1:1)` : `${baseCur} per 1 ${lineCur}`}
                          className="w-full rounded border border-transparent bg-transparent px-1.5 py-0.5 text-right font-mono text-[11px] tabular-nums text-slate-700 focus:border-slate-400 focus:bg-white focus:outline-none disabled:opacity-45 dark:text-slate-300 dark:focus:bg-slate-950"
                        />
                        {lineCur !== baseCur && rateMeta && (
                          <div
                            className={`px-1 text-right font-mono text-[9px] ${
                              rateMeta.source === 'RBZ_PORTAL' && rateMeta.is_exact_date
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-amber-600 dark:text-amber-400'
                            }`}
                            title={`Rate source: ${rateMeta.source} (${rateMeta.rate_date})`}
                          >
                            {rateMeta.source === 'RBZ_PORTAL'
                              ? 'RBZ'
                              : rateMeta.source === 'FX_HISTORY'
                                ? 'Hist'
                                : rateMeta.source === 'RBZ_LATEST_CACHED'
                                  ? 'RBZ*'
                                  : 'Def'}{' '}
                            {rateMeta.rate_date.slice(5)}
                          </div>
                        )}
                      </td>
                      <td className="px-1 py-1">
                        <input
                          ref={setCellRef(idx, 'debit')}
                          type="text"
                          inputMode="decimal"
                          placeholder="0.00"
                          value={line.debit}
                          onChange={(e) => updateLine(idx, { debit: e.target.value, ...(e.target.value ? { credit: '' } : {}) })}
                          onKeyDown={(e) => handleGridKeyDown(e, idx, 'debit')}
                          className="w-full rounded border border-transparent bg-transparent px-1.5 py-0.5 text-right font-mono text-xs tabular-nums text-slate-900 focus:border-slate-400 focus:bg-white focus:outline-none dark:text-slate-100 dark:focus:bg-slate-950"
                        />
                      </td>
                      <td className="px-1 py-1">
                        <input
                          ref={setCellRef(idx, 'credit')}
                          type="text"
                          inputMode="decimal"
                          placeholder="0.00"
                          value={line.credit}
                          onChange={(e) => updateLine(idx, { credit: e.target.value, ...(e.target.value ? { debit: '' } : {}) })}
                          onKeyDown={(e) => handleGridKeyDown(e, idx, 'credit')}
                          className="w-full rounded border border-transparent bg-transparent px-1.5 py-0.5 text-right font-mono text-xs tabular-nums text-slate-900 focus:border-slate-400 focus:bg-white focus:outline-none dark:text-slate-100 dark:focus:bg-slate-950"
                        />
                      </td>
                      <td className="px-2 py-1 text-right font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                        {drBaseCents > 0 ? (drBaseCents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—'}
                      </td>
                      <td className="px-2 py-1 text-right font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                        {crBaseCents > 0 ? (crBaseCents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—'}
                      </td>
                      <td className="px-1 py-1">
                        <select
                          ref={setCellRef(idx, 'tax')}
                          value={line.tax_code}
                          onChange={(e) => updateLine(idx, { tax_code: e.target.value })}
                          onKeyDown={(e) => handleGridKeyDown(e, idx, 'tax')}
                          className="w-full rounded border border-transparent bg-transparent px-1 py-0.5 font-mono text-[11px] text-slate-700 focus:border-slate-400 focus:bg-white focus:outline-none dark:text-slate-300 dark:focus:bg-slate-950"
                        >
                          {(settings?.tax_codes || [{ code: 'NONE', label: 'No Tax', rate_pct: 0, tax_account_code: null }]).map((t) => (
                            <option key={t.code} value={t.code}>{t.code}</option>
                          ))}
                        </select>
                      </td>
                      {(['branch', 'cost_center', 'department'] as const).map((dk) => {
                        const dim = dimByKey.get(dk);
                        return (
                          <td key={dk} className="px-1 py-1">
                            <select
                              ref={setCellRef(idx, dk)}
                              value={line.dimensions[dk] || ''}
                              onChange={(e) => updateLineDim(idx, dk, e.target.value)}
                              onKeyDown={(e) => handleGridKeyDown(e, idx, dk)}
                              className="w-full rounded border border-transparent bg-transparent px-1 py-0.5 font-mono text-[11px] text-slate-700 focus:border-slate-400 focus:bg-white focus:outline-none dark:text-slate-300 dark:focus:bg-slate-950"
                            >
                              <option value="">—</option>
                              {(dim?.values || []).filter((v) => v.active).map((v) => (
                                <option key={v.code} value={v.code}>{v.code}</option>
                              ))}
                            </select>
                          </td>
                        );
                      })}
                      <td className="px-1.5 py-1 text-right">
                        <div className="inline-flex items-center gap-1 opacity-60 group-hover:opacity-100">
                          <button
                            type="button"
                            title="Duplicate line"
                            onClick={() => duplicateLine(idx)}
                            className="rounded p-0.5 text-slate-400 hover:text-slate-800 dark:hover:text-slate-100"
                          >
                            <Copy className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            title="Delete line"
                            onClick={() => removeLine(idx)}
                            className="rounded p-0.5 text-slate-400 hover:text-rose-600 dark:hover:text-rose-400"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Embedded Evidence Dropzone + Validation Feedback */}
          <div className="grid gap-3 lg:grid-cols-3">
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDragging(false);
                handleFilesSelected(e.dataTransfer.files);
              }}
              className={`rounded-md border border-dashed p-3 text-xs transition-colors ${
                isDragging
                  ? 'border-slate-900 bg-slate-100 dark:border-slate-200 dark:bg-slate-800'
                  : 'border-slate-300 bg-white dark:border-slate-700 dark:bg-slate-900'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-medium text-slate-700 dark:text-slate-200">
                  <Paperclip className="h-3.5 w-3.5 text-slate-500" /> Supporting Evidence
                </span>
                <div className="flex items-center gap-1.5">
                  <select
                    value={attachLineNo}
                    onChange={(e) => setAttachLineNo(e.target.value)}
                    title="Attach to header or specific line"
                    className="rounded border border-slate-200 bg-white px-1.5 py-0.5 font-mono text-[10px] dark:border-slate-700 dark:bg-slate-950"
                  >
                    <option value="">Header</option>
                    {lines.map((_, i) => (
                      <option key={i} value={String(i + 1)}>Line {i + 1}</option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="rounded border border-slate-300 px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                  >
                    Browse
                  </button>
                </div>
              </div>
              <p className="mt-1 text-[11px] text-slate-400">
                Drag & drop invoices, schedules, or approvals here · {ALLOWED_EXT_LABEL}
              </p>
              <input ref={fileInputRef} type="file" multiple className="hidden" onChange={(e) => handleFilesSelected(e.target.files)} />
              {(existingAttachments.length > 0 || queuedFiles.length > 0) && (
                <ul className="mt-2 space-y-1">
                  {existingAttachments.map((a) => (
                    <li key={a.id} className="flex items-center justify-between text-[11px]">
                      <button
                        type="button"
                        onClick={() => handleDownloadAttachment(a.id, a.original_filename)}
                        className="inline-flex items-center gap-1 truncate text-slate-700 hover:underline dark:text-slate-300"
                      >
                        <Download className="h-3 w-3" /> {a.original_filename}
                        {a.line_no ? ` (L${a.line_no})` : ''}
                      </button>
                      <span className="font-mono text-slate-400">{(a.size_bytes / 1024).toFixed(1)} KB</span>
                    </li>
                  ))}
                  {queuedFiles.map((f) => (
                    <li key={f.id} className="flex items-center justify-between text-[11px]">
                      <span className="truncate text-slate-600 dark:text-slate-300">
                        {f.filename} {f.line_no ? `(L${f.line_no})` : ''} · <em className="text-slate-400">queued</em>
                      </span>
                      <button
                        type="button"
                        onClick={() => setQueuedFiles((prev) => prev.filter((x) => x.id !== f.id))}
                        className="text-slate-400 hover:text-rose-600"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {/* Real-Time Pre-Flight Diagnostics */}
            <div className="lg:col-span-2 rounded-md border border-slate-200 bg-white p-3 text-xs dark:border-slate-800 dark:bg-slate-900">
              <div className="flex items-center justify-between">
                <span className="font-semibold uppercase tracking-wider text-[10px] text-slate-500 dark:text-slate-400">
                  Transaction Balance &amp; Pre-Flight Checks {validating ? '· checking...' : ''}
                </span>
                {preview?.valid && liveTotals.oobBase === 0 && txIntegrity.allOk ? (
                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                    <CheckCircle2 className="h-3.5 w-3.5" /> All transactions balanced &amp; ready
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-rose-600 dark:text-rose-400">
                    <ShieldAlert className="h-3.5 w-3.5" /> {preview?.errors.length || txIntegrity.groups.filter((g) => !g.ok).length} issue(s) blocking close
                  </span>
                )}
              </div>
              {txIntegrity.groups.length > 0 && (
                <div className="mt-2 overflow-x-auto rounded border border-slate-200 dark:border-slate-800">
                  <table className="w-full text-left text-[11px]">
                    <thead className="border-b border-slate-200 bg-slate-50 text-[10px] uppercase text-slate-400 dark:border-slate-800 dark:bg-slate-950">
                      <tr>
                        <th className="px-2 py-1">Ref</th>
                        <th className="px-2 py-1">Posting Date</th>
                        <th className="px-2 py-1">Narration</th>
                        <th className="px-2 py-1 text-right">Dr ({baseCur})</th>
                        <th className="px-2 py-1 text-right">Cr ({baseCur})</th>
                        <th className="px-2 py-1 text-right">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                      {txIntegrity.groups.map((g) => (
                        <tr key={g.key}>
                          <td className="px-2 py-1 font-mono text-slate-700 dark:text-slate-300">{g.reference || '—'}</td>
                          <td className="px-2 py-1 font-mono text-slate-500">{g.posting_date}</td>
                          <td className="max-w-[180px] truncate px-2 py-1 text-slate-600 dark:text-slate-300">{g.description || '—'}</td>
                          <td className="px-2 py-1 text-right font-mono tabular-nums">{fmtCur(g.baseDr, baseCur)}</td>
                          <td className="px-2 py-1 text-right font-mono tabular-nums">{fmtCur(g.baseCr, baseCur)}</td>
                          <td className="px-2 py-1 text-right">
                            {g.ok ? (
                              <span className="font-medium text-emerald-700 dark:text-emerald-400">Balanced</span>
                            ) : (
                              <div className="inline-flex items-center gap-1.5">
                                <span className="font-medium text-rose-600 dark:text-rose-400">
                                  {!g.narrationOk
                                    ? 'Narration mismatch'
                                    : !g.dateOk
                                      ? 'Date mismatch'
                                      : `OOB ${fmtCur(Math.abs(g.oob), baseCur)}`}
                                </span>
                                {g.oob !== 0 && g.narrationOk && g.dateOk && (
                                  <button
                                    type="button"
                                    onClick={() => handleBalanceTransaction(g)}
                                    className="rounded border border-rose-300 px-1.5 py-0.5 text-[10px] font-medium text-rose-700 hover:bg-rose-50 dark:border-rose-800 dark:text-rose-300"
                                  >
                                    Balance
                                  </button>
                                )}
                              </div>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <div className="mt-2 space-y-1">
                {preview?.errors.slice(0, 4).map((e, i) => (
                  <div key={`pe-${i}`} className="flex items-start gap-1.5 text-[11px] text-rose-700 dark:text-rose-300">
                    <ShieldAlert className="mt-0.5 h-3 w-3 shrink-0" />
                    <span>{e.message}</span>
                  </div>
                ))}
                {preview?.warnings.slice(0, 3).map((w, i) => (
                  <div key={`pw-${i}`} className="flex items-start gap-1.5 text-[11px] text-amber-700 dark:text-amber-300">
                    <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                    <span>{w.message}</span>
                  </div>
                ))}
                {preview && preview.errors.length === 0 && preview.warnings.length === 0 && txIntegrity.allOk && (
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    All transactions balanced with matching reference &amp; narration, periods open, control accounts clear.
                  </p>
                )}
              </div>
            </div>
          </div>

          {/* Sticky Running Balance Bar */}
          <div className="sticky bottom-0 z-20 flex flex-wrap items-center justify-between gap-3 rounded-md border border-slate-300 bg-white/95 px-4 py-2.5 shadow-sm backdrop-blur-sm dark:border-slate-700 dark:bg-slate-900/95">
            <div className="flex flex-wrap items-center gap-5 font-mono text-xs tabular-nums">
              <div>
                <span className="text-slate-400">Total Debits: </span>
                <strong className="text-slate-900 dark:text-slate-100">{fmtCur(liveTotals.baseDr, baseCur)}</strong>
              </div>
              <div>
                <span className="text-slate-400">Total Credits: </span>
                <strong className="text-slate-900 dark:text-slate-100">{fmtCur(liveTotals.baseCr, baseCur)}</strong>
              </div>
              <div
                className={`rounded px-2 py-0.5 font-semibold ${
                  liveTotals.oobBase === 0 && liveTotals.baseDr > 0
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300'
                }`}
              >
                Out of Balance: {fmtCur(Math.abs(liveTotals.oobBase), baseCur)}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={!canEdit || busy}
                onClick={handleSaveDraft}
                className="rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              >
                Save Draft
              </button>
              <button
                type="button"
                onClick={handleOpenPreview}
                className="inline-flex items-center gap-1.5 rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700"
              >
                <Eye className="h-3.5 w-3.5" /> Preview Posting
              </button>
              <button
                type="button"
                disabled={!canEdit || !preflightValid || busy}
                onClick={handlePost}
                className="rounded bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white"
              >
                {busy
                  ? 'Posting...'
                  : preview?.requires_approval
                    ? 'Submit for Approval'
                    : 'Post Journal'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================== TAB 2: JOURNAL REGISTER & MAKER-CHECKER QUEUE ==================== */}
      {subTab === 'register' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <input
              placeholder="Search JE#, reference, narration..."
              value={regSearch}
              onChange={(e) => setRegSearch(e.target.value)}
              className="w-64 rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
            <select
              value={regStatus}
              onChange={(e) => setRegStatus(e.target.value)}
              className="rounded border border-slate-300 bg-white px-2 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
              <option value="ALL">All Statuses</option>
              <option value="DRAFT">Draft</option>
              <option value="PENDING_APPROVAL">Pending Approval</option>
              <option value="POSTED">Posted</option>
              <option value="REVERSED">Reversed</option>
              <option value="REJECTED">Rejected</option>
            </select>
            <select
              value={regBranch}
              onChange={(e) => setRegBranch(e.target.value)}
              className="rounded border border-slate-300 bg-white px-2 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
              <option value="">All Branches</option>
              {(dimByKey.get('branch')?.values || []).map((v) => (
                <option key={v.code} value={v.code}>{v.code} — {v.name}</option>
              ))}
            </select>
            <span className="ml-auto text-xs text-slate-400">
              {filteredJournals.length} journal{filteredJournals.length === 1 ? '' : 's'}
            </span>
          </div>

          <div className="overflow-x-auto rounded-md border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-400">
                <tr>
                  <th className="px-3 py-2">Journal #</th>
                  <th className="px-3 py-2">Date</th>
                  <th className="px-3 py-2">Ref / Description</th>
                  <th className="px-3 py-2 text-right">Amount ({baseCur})</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2">Evidence</th>
                  <th className="px-3 py-2 text-right">Workflow</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                {filteredJournals.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-3 py-10 text-center text-slate-400">
                      No GL journal batches match your filter. Use Batch Entry to create or post a journal.
                    </td>
                  </tr>
                ) : (
                  filteredJournals.map((j) => (
                    <React.Fragment key={j.id}>
                      <tr className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                        <td className="px-3 py-2">
                          <button
                            type="button"
                            onClick={() => setExpandedId(expandedId === j.id ? null : j.id)}
                            className="font-mono font-semibold text-slate-900 hover:underline dark:text-slate-100"
                          >
                            {j.journal_no}
                          </button>
                          {(j.status === 'POSTED' || j.status === 'REVERSED') && (
                            <span title="Immutable ledger entry" className="ml-1 inline-flex align-middle text-slate-400">
                              <Lock className="h-3 w-3" />
                            </span>
                          )}
                          {j.reverses_journal_no && (
                            <div className="font-mono text-[10px] text-slate-400">Reverses {j.reverses_journal_no}</div>
                          )}
                          {j.reversed_by_journal_no && (
                            <div className="font-mono text-[10px] text-rose-500">Reversed by {j.reversed_by_journal_no}</div>
                          )}
                        </td>
                        <td className="px-3 py-2 font-mono text-slate-600 dark:text-slate-300">
                          {j.entry_date}
                          {j.auto_reverse_enabled && j.auto_reverse_date && (
                            <div className="text-[10px] text-slate-400">Auto-rev {j.auto_reverse_date}</div>
                          )}
                        </td>
                        <td className="max-w-[300px] px-3 py-2">
                          <div className="truncate font-medium text-slate-800 dark:text-slate-200">{j.description}</div>
                          <div className="font-mono text-[10px] text-slate-400">
                            {j.reference || 'no ref'} · {j.created_by_name}
                            {j.currency_code !== j.base_currency_code ? ` · ${j.currency_code} @ ${j.exchange_rate}` : ''}
                          </div>
                        </td>
                        <td className="px-3 py-2 text-right font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                          {fmtCur(j.total_base_debit_cents, j.base_currency_code)}
                        </td>
                        <td className="px-3 py-2 font-mono text-[11px] font-medium">
                          <span className={statusTextClass(j.status)}>{j.status}</span>
                        </td>
                        <td className="px-3 py-2 font-mono text-[11px] text-slate-500">
                          {j.attachments.length > 0 ? `${j.attachments.length} file(s)` : '—'}
                        </td>
                        <td className="px-3 py-2 text-right">
                          <div className="inline-flex items-center gap-2 text-[11px] font-medium">
                            {(j.status === 'DRAFT' || j.status === 'REJECTED') && canEdit && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => loadJournalIntoEditor(j)}
                                  className="text-slate-700 hover:underline dark:text-slate-200"
                                >
                                  Edit
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleDeleteDraft(j)}
                                  className="text-rose-600 hover:underline dark:text-rose-400"
                                >
                                  Delete
                                </button>
                              </>
                            )}
                            {j.status === 'PENDING_APPROVAL' && canApprove && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => handleApproveJournal(j)}
                                  className="text-emerald-700 hover:underline dark:text-emerald-400"
                                >
                                  Approve & Post
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setRejectTarget(j);
                                    setRejectReason('');
                                  }}
                                  className="text-rose-600 hover:underline dark:text-rose-400"
                                >
                                  Reject
                                </button>
                              </>
                            )}
                            {j.status === 'POSTED' && canEdit && (
                              <button
                                type="button"
                                onClick={() => {
                                  setReverseTarget(j);
                                  setReverseDate(todayStr());
                                  setReverseReason('');
                                  setReverseRepost(true);
                                }}
                                className="inline-flex items-center gap-1 text-slate-700 hover:text-slate-950 hover:underline dark:text-slate-200"
                              >
                                <RotateCcw className="h-3 w-3" /> Reverse & Re-post
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                      {expandedId === j.id && (
                        <tr className="bg-slate-50/70 dark:bg-slate-950/60">
                          <td colSpan={7} className="px-4 py-3">
                            <div className="space-y-2.5 text-xs">
                              {j.rejection_reason && (
                                <p className="text-rose-600 dark:text-rose-400">Rejection reason: {j.rejection_reason}</p>
                              )}
                              {j.reversal_reason && (
                                <p className="text-slate-600 dark:text-slate-300">Reversal reason: {j.reversal_reason}</p>
                              )}
                              {j.control_override_used && (
                                <p className="text-amber-700 dark:text-amber-400">
                                  Control override used: {j.control_override_reason}
                                </p>
                              )}
                              <table className="w-full text-left text-[11px]">
                                <thead className="border-b border-slate-200 text-[10px] uppercase text-slate-400 dark:border-slate-800">
                                  <tr>
                                    <th className="py-1 pr-2">Posting Date</th>
                                    <th className="py-1">Account</th>
                                    <th className="py-1">CCY</th>
                                    <th className="py-1">Dimensions</th>
                                    <th className="py-1">Tax</th>
                                    <th className="py-1 text-right">Dr ({j.base_currency_code})</th>
                                    <th className="py-1 text-right">Cr ({j.base_currency_code})</th>
                                    <th className="py-1 pl-3">Description</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-200/70 dark:divide-slate-800/70">
                                  {j.lines.map((l) => (
                                    <tr key={l.line_no}>
                                      <td className="py-1 pr-2 font-mono text-slate-500">{l.tx_date || j.entry_date}</td>
                                      <td className="py-1 font-mono">
                                        {l.account_code} {l.account_name}
                                      </td>
                                      <td className="py-1 font-mono text-slate-500">{l.currency_code}</td>
                                      <td className="py-1 font-mono text-slate-500">
                                        {Object.entries(l.dimensions || {}).map(([k, v]) => `${k}:${v}`).join(' · ') || '—'}
                                      </td>
                                      <td className="py-1 font-mono text-slate-500">{l.tax_code !== 'NONE' ? l.tax_code : '—'}</td>
                                      <td className="py-1 text-right font-mono tabular-nums">{l.base_debit_cents > 0 ? fmtCur(l.base_debit_cents, j.base_currency_code) : '—'}</td>
                                      <td className="py-1 text-right font-mono tabular-nums">{l.base_credit_cents > 0 ? fmtCur(l.base_credit_cents, j.base_currency_code) : '—'}</td>
                                      <td className="py-1 pl-3 text-slate-500">{l.description || l.memo || '—'}</td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                              {j.attachments.length > 0 && (
                                <div className="flex flex-wrap items-center gap-3 pt-1">
                                  <span className="text-[10px] font-semibold uppercase text-slate-400">Attachments:</span>
                                  {j.attachments.map((a) => (
                                    <button
                                      key={a.id}
                                      type="button"
                                      onClick={() => handleDownloadAttachment(a.id, a.original_filename)}
                                      className="inline-flex items-center gap-1 font-mono text-[11px] text-slate-700 hover:underline dark:text-slate-300"
                                    >
                                      <Download className="h-3 w-3" /> {a.original_filename}
                                    </button>
                                  ))}
                                </div>
                              )}
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ==================== RBZ FX & MONTH-END FCTR CLOSE ==================== */}
      {subTab === 'fx_fctr' && (
        <GLFxFctrPanel
          canEdit={canEdit}
          canApprove={canApprove}
          onRefresh={loadAll}
          notify={notify}
        />
      )}

      {/* ==================== GOVERNANCE & REPORTING TABS ==================== */}
      {(subTab === 'dimensions' || subTab === 'posting_groups' || subTab === 'periods' || subTab === 'dimensional') && (
        <GLGovernancePanels
          mode={subTab}
          accounts={accounts}
          dimensions={dimensions}
          periods={periods}
          postingGroups={postingGroups}
          settings={settings}
          isAdmin={isAdmin}
          canEdit={canEdit}
          onRefresh={loadAll}
          notify={notify}
        />
      )}

      {/* ==================== QUICK ACCOUNT LOOKUP MODAL (F2) ==================== */}
      {lookupRow !== null && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-[2px]">
          <div className="flex max-h-[80vh] w-full max-w-lg flex-col overflow-hidden rounded-md border border-slate-200 bg-white shadow-xl dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-2.5 dark:border-slate-800">
              <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                Quick Account Lookup · Row {lookupRow + 1}
              </h3>
              <button type="button" onClick={() => setLookupRow(null)} className="text-slate-400 hover:text-slate-700">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="border-b border-slate-200 p-3 dark:border-slate-800">
              <input
                autoFocus
                placeholder="Search by code, account name, or type..."
                value={lookupQuery}
                onChange={(e) => setLookupQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') setLookupRow(null);
                }}
                className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-slate-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>
            <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/70">
              {accounts
                .filter((a) => {
                  const q = lookupQuery.trim().toLowerCase();
                  if (!q) return true;
                  return `${a.code} ${a.name} ${a.type}`.toLowerCase().includes(q);
                })
                .map((a) => {
                  const ctrl = Boolean(a.is_control_account ?? a.is_control === 1);
                  return (
                    <button
                      key={a.id}
                      type="button"
                      onClick={() => {
                        updateLine(lookupRow, { account_code: a.code });
                        const r = lookupRow;
                        setLookupRow(null);
                        focusCell(r, 'description');
                      }}
                      className="flex w-full items-center justify-between px-4 py-2 text-left text-xs hover:bg-slate-50 dark:hover:bg-slate-800/60"
                    >
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">{a.code}</span>
                        <span className="text-slate-700 dark:text-slate-200">{a.name}</span>
                        {ctrl && (
                          <span className="inline-flex items-center gap-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-400">
                            <Lock className="h-3 w-3" /> CTRL
                          </span>
                        )}
                      </div>
                      <span className="text-[11px] text-slate-400">{a.type}</span>
                    </button>
                  );
                })}
            </div>
          </div>
        </div>
      )}

      {/* ==================== PREVIEW POSTING MODAL ==================== */}
      <GLPreviewModal
        open={previewOpen}
        onClose={() => setPreviewOpen(false)}
        preview={preview}
        entryDate={effectiveEntryDate}
        reference={reference}
        description={description}
        autoReverseEnabled={autoReverseEnabled}
        autoReverseDate={autoReverseDate}
        canPost={canEdit}
        posting={busy}
        onConfirmPost={handlePost}
      />

      {/* ==================== EXCEL / CSV PASTE MODAL ==================== */}
      {pasteOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-[2px]">
          <div className="w-full max-w-2xl rounded-md border border-slate-200 bg-white p-5 shadow-xl dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                Paste from Excel / Google Sheets / CSV
              </h3>
              <button type="button" onClick={() => setPasteOpen(false)} className="text-slate-400 hover:text-slate-700">
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Headers: <span className="font-mono">posting_date, reference, account_code, description, debit, credit, currency, exchange_rate, tax_code, branch, cost_center, department</span>
            </p>
            <textarea
              rows={8}
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              placeholder={`posting_date,reference,account_code,description,debit,credit,currency,exchange_rate,tax_code,branch,cost_center,department\n2026-12-22,TXN-1001,5400,Office rent accrual,1200.00,0,USD,1,VAT15,HRE,CC-300,OPS\n2026-12-22,TXN-1001,2010,Office rent accrual,0,1200.00,USD,1,NONE,HRE,CC-300,OPS`}
              className="mt-3 w-full rounded border border-slate-300 bg-slate-50 p-2.5 font-mono text-xs text-slate-900 focus:border-slate-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
            <div className="mt-3 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPasteOpen(false)}
                className="rounded border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 dark:border-slate-700 dark:text-slate-200"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleApplyPaste}
                className="rounded bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900"
              >
                Import Rows
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================== REVERSE & RE-POST MODAL ==================== */}
      {reverseTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-[2px]">
          <div className="w-full max-w-md rounded-md border border-slate-200 bg-white p-5 shadow-xl dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-center gap-2 text-slate-900 dark:text-slate-100">
              <ArrowRightLeft className="h-4 w-4" />
              <h3 className="font-display text-sm font-semibold">Reverse Journal {reverseTarget.journal_no}</h3>
            </div>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              The original posted entry remains sealed in the ledger. A mirrored offsetting journal will be posted and linked in the audit trail.
            </p>
            <div className="mt-3 space-y-3 text-xs">
              <div>
                <label className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500">Reversal Date</label>
                <input
                  type="date"
                  value={reverseDate}
                  onChange={(e) => setReverseDate(e.target.value)}
                  className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500">Reversal Reason</label>
                <input
                  placeholder="e.g. Incorrect cost center allocation"
                  value={reverseReason}
                  onChange={(e) => setReverseReason(e.target.value)}
                  className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <label className="flex items-center gap-2 text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={reverseRepost}
                  onChange={(e) => setReverseRepost(e.target.checked)}
                  className="rounded border-slate-300"
                />
                Open a new Draft copy to correct & re-post
              </label>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setReverseTarget(null)}
                className="rounded border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 dark:border-slate-700 dark:text-slate-200"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={reverseReason.trim().length < 3 || busy}
                onClick={handleExecuteReverse}
                className="rounded bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-40 dark:bg-slate-100 dark:text-slate-900"
              >
                {busy ? 'Reversing...' : reverseRepost ? 'Reverse & Open Draft' : 'Confirm Reversal'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================== REJECT MODAL ==================== */}
      {rejectTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-[2px]">
          <div className="w-full max-w-md rounded-md border border-slate-200 bg-white p-5 shadow-xl dark:border-slate-800 dark:bg-slate-900">
            <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
              Reject {rejectTarget.journal_no}
            </h3>
            <p className="mt-1 text-xs text-slate-500">Provide feedback so the preparer can amend and resubmit.</p>
            <input
              placeholder="Rejection reason"
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              className="mt-3 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRejectTarget(null)}
                className="rounded border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 dark:border-slate-700 dark:text-slate-200"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!rejectReason.trim() || busy}
                onClick={handleRejectJournal}
                className="rounded bg-rose-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-rose-700 disabled:opacity-40"
              >
                Reject to Maker
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
