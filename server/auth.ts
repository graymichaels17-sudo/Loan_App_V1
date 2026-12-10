import crypto from 'crypto';
import type { Request, Response, NextFunction } from 'express';
import { store, User, hashSecret, verifySecret, nowIso, nextId, UserRole } from './store.js';

export const MODULES = [
  'Clients',
  'Loans',
  'Rollovers',
  'Bad Debts',
  'Savings',
  'Fixed Assets',
  'Treasury',
  'Collateral',
  'Payroll',
  'Reports',
  'Accounting',
  'Audit',
] as const;
export const ACTIONS = ['view', 'edit', 'delete', 'approve'] as const;
export const ROLES: UserRole[] = ['admin', 'manager', 'loan_officer', 'teller', 'viewer'];

export const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
const MAX_LOGIN_ATTEMPTS = 5;
const ATTEMPT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const LOCKOUT_MS = 10 * 60 * 1000; // 10 minutes
export const MIN_PASSWORD_LENGTH = 6;

export class AuthError extends Error {
  status: number;
  constructor(message: string, status = 401) {
    super(message);
    this.status = status;
  }
}

export function sanitizeUser(user: User) {
  return {
    id: user.id,
    username: user.username,
    full_name: user.full_name,
    role: user.role,
    active: user.active,
    security_question: user.security_question,
    has_security_question: Boolean(user.security_question),
    created_at: user.created_at,
    last_login: user.last_login,
  };
}

export function getPermissions(userId: number): Record<string, Record<string, boolean>> {
  const user = store.users.find((u) => u.id === userId);
  const result: Record<string, Record<string, boolean>> = {};
  for (const m of MODULES) {
    result[m] = {};
    for (const a of ACTIONS) {
      if (user?.role === 'admin') {
        result[m][a] = true;
        continue;
      }
      const row = store.permissions.find(
        (p) => p.user_id === userId && p.module === m && p.action === a
      );
      if (row) {
        result[m][a] = Boolean(row.allowed);
      } else if (m === 'Payroll' && user?.role === 'manager') {
        result[m][a] = a !== 'delete';
      } else {
        result[m][a] = false;
      }
    }
  }
  return result;
}

export function setPermissions(
  userId: number,
  data: Record<string, Record<string, boolean>>
) {
  for (const m of MODULES) {
    const flags = data[m] || {};
    for (const a of ACTIONS) {
      const allowed = flags[a] ? 1 : 0;
      const existing = store.permissions.find(
        (p) => p.user_id === userId && p.module === m && p.action === a
      );
      if (existing) {
        existing.allowed = allowed;
      } else {
        store.permissions.push({
          id: nextId('permissions'),
          user_id: userId,
          module: m,
          action: a,
          allowed,
        });
      }
    }
  }
}

export function hasPermission(user: User | null | undefined, module: string, action = 'view'): boolean {
  if (!user) return false;
  if (user.role === 'admin') return true;
  const row = store.permissions.find(
    (p) => p.user_id === user.id && p.module === module && p.action === action
  );
  if (row) return Boolean(row.allowed);
  if (module === 'Payroll' && user.role === 'manager' && action !== 'delete') return true;
  return false;
}

function attemptKey(username: string, ip?: string): string {
  return `${username.toLowerCase()}::${ip || 'unknown'}`;
}

export function checkLoginRateLimit(username: string, ip?: string) {
  const key = attemptKey(username, ip);
  const entry = store.login_attempts.get(key);
  if (!entry) return;
  const now = Date.now();
  if (entry.lockedUntil && entry.lockedUntil > now) {
    const secs = Math.ceil((entry.lockedUntil - now) / 1000);
    throw new AuthError(
      `Too many failed sign-in attempts. Please wait ${secs} seconds before trying again.`,
      429
    );
  }
  if (now - entry.firstAttemptAt > ATTEMPT_WINDOW_MS) {
    store.login_attempts.delete(key);
  }
}

export function recordFailedLogin(username: string, ip?: string) {
  const key = attemptKey(username, ip);
  const now = Date.now();
  const prev = store.login_attempts.get(key);
  if (!prev || now - prev.firstAttemptAt > ATTEMPT_WINDOW_MS) {
    store.login_attempts.set(key, { count: 1, firstAttemptAt: now });
    return;
  }
  const nextCount = prev.count + 1;
  prev.count = nextCount;
  if (nextCount >= MAX_LOGIN_ATTEMPTS) {
    prev.lockedUntil = now + LOCKOUT_MS;
  }
}

export function clearLoginAttempts(username: string, ip?: string) {
  store.login_attempts.delete(attemptKey(username, ip));
}

export function loginUser(
  username: string,
  password: string,
  meta?: { ip?: string; userAgent?: string }
): { token: string; user: User } {
  checkLoginRateLimit(username, meta?.ip);
  const user = store.users.find(
    (u) => u.username.toLowerCase() === username.toLowerCase() && u.active === 1
  );
  if (!user || !verifySecret(password, user.password_hash, user.salt)) {
    recordFailedLogin(username, meta?.ip);
    throw new AuthError('Invalid username or password.', 401);
  }
  clearLoginAttempts(username, meta?.ip);
  user.last_login = nowIso();
  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  store.sessions.set(token, {
    userId: user.id,
    createdAt: now,
    lastSeenAt: now,
    expiresAt: now + SESSION_TTL_MS,
    ip: meta?.ip,
    userAgent: meta?.userAgent,
  });
  return { token, user };
}

export function getTokenFromRequest(req: Request): string | undefined {
  const headerAuth = req.headers.authorization;
  const bearerToken = headerAuth?.startsWith('Bearer ') ? headerAuth.slice(7).trim() : undefined;
  const cookieToken = req.cookies?.mf_session as string | undefined;
  return bearerToken || cookieToken;
}

export function logoutToken(token: string | undefined) {
  if (token) store.sessions.delete(token);
}

export function revokeUserSessions(userId: number, exceptToken?: string): number {
  let count = 0;
  for (const [tok, sess] of store.sessions.entries()) {
    if (sess.userId === userId && tok !== exceptToken) {
      store.sessions.delete(tok);
      count++;
    }
  }
  return count;
}

export function countUserSessions(userId: number): number {
  const now = Date.now();
  let count = 0;
  for (const [tok, sess] of store.sessions.entries()) {
    if (sess.expiresAt <= now) {
      store.sessions.delete(tok);
    } else if (sess.userId === userId) {
      count++;
    }
  }
  return count;
}

export function listUserSessions(userId: number, currentToken?: string) {
  const now = Date.now();
  const items: Array<{
    current: boolean;
    created_at: string;
    last_seen_at: string;
    expires_at: string;
    ip: string | null;
    user_agent: string | null;
  }> = [];
  for (const [tok, sess] of store.sessions.entries()) {
    if (sess.expiresAt <= now) {
      store.sessions.delete(tok);
      continue;
    }
    if (sess.userId === userId) {
      items.push({
        current: tok === currentToken,
        created_at: new Date(sess.createdAt).toISOString().slice(0, 19),
        last_seen_at: new Date(sess.lastSeenAt).toISOString().slice(0, 19),
        expires_at: new Date(sess.expiresAt).toISOString().slice(0, 19),
        ip: sess.ip || null,
        user_agent: sess.userAgent || null,
      });
    }
  }
  return items;
}

export function getUserFromRequest(req: Request): User | null {
  const token = getTokenFromRequest(req);
  if (!token) return null;
  const session = store.sessions.get(token);
  if (!session) return null;
  const now = Date.now();
  if (session.expiresAt <= now) {
    store.sessions.delete(token);
    return null;
  }
  const user = store.users.find((u) => u.id === session.userId && u.active === 1);
  if (!user) {
    store.sessions.delete(token);
    return null;
  }
  // Sliding expiration window
  session.lastSeenAt = now;
  session.expiresAt = now + SESSION_TTL_MS;
  return user;
}

export function setSecurityQuestion(userId: number, question: string, answer: string) {
  if (!question || question.trim().length < 5) {
    throw new AuthError('Security question must be at least 5 characters.', 400);
  }
  if (!answer || answer.trim().length < 2) {
    throw new AuthError('Security answer must be at least 2 characters.', 400);
  }
  const user = store.users.find((u) => u.id === userId);
  if (!user) throw new AuthError('User not found.', 404);
  const { hash, salt } = hashSecret(answer.trim().toLowerCase());
  user.security_question = question.trim();
  user.security_answer_hash = hash;
  user.security_answer_salt = salt;
}

export function getSecurityQuestion(username: string): string | null {
  const user = store.users.find(
    (u) => u.username.toLowerCase() === username.toLowerCase() && u.active === 1
  );
  if (!user || !user.security_question) return null;
  return user.security_question;
}

export function resetPasswordWithSecurityAnswer(username: string, answer: string, newPassword: string) {
  if (!newPassword || newPassword.length < MIN_PASSWORD_LENGTH) {
    throw new AuthError(`New password must be at least ${MIN_PASSWORD_LENGTH} characters.`, 400);
  }
  const user = store.users.find(
    (u) => u.username.toLowerCase() === username.toLowerCase() && u.active === 1
  );
  if (!user || !user.security_answer_hash || !user.security_answer_salt) {
    throw new AuthError(
      'No recovery question is set up for this account. Ask an administrator to reset your password instead.',
      400
    );
  }
  if (!verifySecret((answer || '').trim().toLowerCase(), user.security_answer_hash, user.security_answer_salt)) {
    throw new AuthError("That answer doesn't match our records.", 401);
  }
  const { hash, salt } = hashSecret(newPassword);
  user.password_hash = hash;
  user.salt = salt;
  revokeUserSessions(user.id);
}

export function changePassword(
  userId: number,
  currentPassword: string,
  newPassword: string,
  currentToken?: string
) {
  const user = store.users.find((u) => u.id === userId && u.active === 1);
  if (!user) throw new AuthError('User not found.', 404);
  if (!verifySecret(currentPassword, user.password_hash, user.salt)) {
    throw new AuthError('Current password is incorrect.', 401);
  }
  if (!newPassword || newPassword.length < MIN_PASSWORD_LENGTH) {
    throw new AuthError(`New password must be at least ${MIN_PASSWORD_LENGTH} characters.`, 400);
  }
  if (newPassword === currentPassword) {
    throw new AuthError('New password must differ from your current password.', 400);
  }
  const { hash, salt } = hashSecret(newPassword);
  user.password_hash = hash;
  user.salt = salt;
  revokeUserSessions(user.id, currentToken);
}

export function isUsingDefaultBootstrapPassword(user: User): boolean {
  return user.username === 'admin' && verifySecret('admin123', user.password_hash, user.salt);
}

export interface AuthedRequest extends Request {
  user?: User;
}

export function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  const user = getUserFromRequest(req);
  if (!user) {
    res.status(401).json({ error: 'Not authenticated.' });
    return;
  }
  req.user = user;
  next();
}

export function requireAdmin(req: AuthedRequest, res: Response, next: NextFunction) {
  if (!req.user || req.user.role !== 'admin') {
    res.status(403).json({ error: 'Administrator access required.' });
    return;
  }
  next();
}

export function requirePermission(module: string, action = 'view') {
  return (req: AuthedRequest, res: Response, next: NextFunction) => {
    if (!hasPermission(req.user, module, action)) {
      res.status(403).json({ error: `Permission denied: ${module}.${action}` });
      return;
    }
    next();
  };
}
