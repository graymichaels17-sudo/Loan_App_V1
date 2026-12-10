import React, { useEffect, useState } from 'react';
import { History, RefreshCw } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { DataTable, SkeletonRows, inputCls } from '../components/ui/Common';

export function AuditView({
  onToast,
}: {
  onToast: (type: 'success' | 'error' | 'info', msg: string) => void;
}) {
  const [loading, setLoading] = useState(true);
  const [summary, setSummary] = useState<any>({});
  const [logs, setLogs] = useState<any[]>([]);
  const [moduleFilter, setModuleFilter] = useState('');

  const loadLogs = async () => {
    setLoading(true);
    try {
      const qs = moduleFilter ? `?module=${encodeURIComponent(moduleFilter)}` : '';
      const res = await apiFetch<{ summary: any; logs: any[] }>(`/api/audit${qs}`);
      setSummary(res.summary || {});
      setLogs(res.logs || []);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to load audit logs');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadLogs();
  }, [moduleFilter]);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <History className="w-5 h-5 text-blue-600 dark:text-blue-400" /> System Audit Trail
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Immutable operational activity log across authentication, users, lending, treasury, savings, and accounting
          </p>
        </div>
        <div className="flex items-center gap-2">
          <select
            value={moduleFilter}
            onChange={(e) => setModuleFilter(e.target.value)}
            className={`${inputCls} w-44`}
          >
            <option value="">All Modules</option>
            <option value="Auth">Auth</option>
            <option value="Users">Users</option>
            <option value="Clients">Clients</option>
            <option value="Loans">Loans</option>
            <option value="Savings">Savings</option>
            <option value="Treasury">Treasury</option>
            <option value="Fixed Assets">Fixed Assets</option>
            <option value="Collateral">Collateral</option>
            <option value="Accounting">Accounting</option>
            <option value="System">System</option>
          </select>
          <button
            onClick={loadLogs}
            className="flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-800 text-slate-700 dark:text-slate-200 whitespace-nowrap shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" /> Refresh
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">Recorded Events</div>
          <div className="text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-white mt-1">
            {summary.total_events || 0}
          </div>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">Distinct Actors</div>
          <div className="text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-white mt-1">
            {summary.unique_actors || 0}
          </div>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">Active Audited Modules</div>
          <div className="text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-white mt-1">
            {(summary.modules || []).length}
          </div>
        </div>
      </div>

      {loading ? (
        <SkeletonRows rows={5} />
      ) : (
        <DataTable<any>
          rows={logs}
          rowKey={(r) => r.id}
          searchPlaceholder="Filter audit trail by user, action, entity #, summary..."
          exportName="system_audit_trail"
          emptyText="No audit events recorded yet. Actions across modules will appear here automatically."
          columns={[
            {
              key: 'created_at',
              label: 'Timestamp',
              render: (r) => <span className="font-mono text-xs">{r.created_at.replace('T', ' ')}</span>,
            },
            { key: 'username', label: 'User' },
            { key: 'module', label: 'Module' },
            {
              key: 'action',
              label: 'Action',
              render: (r) => <span className="font-mono text-xs font-semibold text-blue-600 dark:text-blue-400">{r.action}</span>,
            },
            { key: 'entity_ref', label: 'Reference', render: (r) => r.entity_ref || '-' },
            { key: 'summary', label: 'Event Summary', className: 'whitespace-normal max-w-md' },
          ]}
        />
      )}
    </div>
  );
}
