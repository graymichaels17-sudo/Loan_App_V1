import { store, nextId, nowIso } from '../store.js';

export function logAudit(opts: {
  user_id?: number | null;
  username?: string | null;
  module: string;
  action: string;
  entity_ref?: string | null;
  summary: string;
}) {
  const user =
    opts.user_id != null ? store.users.find((u) => u.id === opts.user_id) : undefined;
  const username = opts.username || user?.username || 'system';

  store.audit_logs.push({
    id: nextId('audit_logs'),
    user_id: opts.user_id ?? null,
    username,
    module: opts.module,
    action: opts.action,
    entity_ref: opts.entity_ref ?? null,
    summary: opts.summary,
    created_at: nowIso(),
  });
}

export function listAuditLogs(opts?: {
  module?: string;
  action?: string;
  username?: string;
  date_from?: string;
  date_to?: string;
  search?: string;
  limit?: number;
}) {
  const s = (opts?.search || '').trim().toLowerCase();
  const limit = opts?.limit || 300;
  return store.audit_logs
    .filter((row) => {
      if (opts?.module && row.module !== opts.module) return false;
      if (opts?.action && row.action !== opts.action) return false;
      if (opts?.username && row.username !== opts.username) return false;
      const day = row.created_at.slice(0, 10);
      if (opts?.date_from && day < opts.date_from) return false;
      if (opts?.date_to && day > opts.date_to) return false;
      if (s) {
        const hay = `${row.username} ${row.module} ${row.action} ${row.entity_ref || ''} ${row.summary}`.toLowerCase();
        if (!hay.includes(s)) return false;
      }
      return true;
    })
    .sort((a, b) => b.id - a.id)
    .slice(0, limit);
}

export function auditSummary() {
  const byModule = new Map<string, number>();
  const actors = new Set<string>();
  for (const l of store.audit_logs) {
    byModule.set(l.module, (byModule.get(l.module) || 0) + 1);
    actors.add(l.username);
  }
  return {
    total_events: store.audit_logs.length,
    unique_actors: actors.size,
    modules: Array.from(byModule.entries()).map(([module, count]) => ({ module, count })),
  };
}
