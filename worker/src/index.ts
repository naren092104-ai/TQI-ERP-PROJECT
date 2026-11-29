import bcrypt from 'bcryptjs';

interface Env {
  SUPABASE_URL: string;
  SUPABASE_SERVICE_ROLE_KEY: string;
  JWT_SECRET: string;
  BACKEND_API_URL?: string;
  EMAIL_WEBHOOK_URL?: string;
  OTP_FROM_EMAIL?: string;
  EMAIL?: {
    send: (message: {
      to: string;
      from: { email: string; name: string };
      subject: string;
      text: string;
      html: string;
    }) => Promise<{ messageId: string }>;
  };
  CORS_ORIGINS?: string;
}

const corsHeaders = (origin: string, env: Env) => {
  const allowed = (env.CORS_ORIGINS || '').split(',').map((v) => v.trim()).filter(Boolean);
  const ok = !origin || allowed.includes(origin);
  return {
    'Access-Control-Allow-Origin': ok ? origin : 'null',
    'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization,Content-Type,x-auth-token,x-user-role,x-user-cluster-id,Cache-Control,Pragma',
  };
};

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), {
  status,
  headers: { 'Content-Type': 'application/json', ...headers },
});

const generateSixDigitOtp = () => {
  let value: number;
  do {
    value = crypto.getRandomValues(new Uint32Array(1))[0];
  } while (value >= 4_294_000_000);
  return String(value % 1_000_000).padStart(6, '0');
};

const safeMailErrorCode = (error: unknown) => {
  const code = String((error as { code?: unknown } | null)?.code || 'UNKNOWN');
  return /^[A-Z0-9_]{1,64}$/.test(code) ? code : 'UNKNOWN';
};

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (character) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[character] || character));

const sendWorkerLoginOtp = async (env: Env, recipient: string, name: string, otp: string) => {
  if (!env.EMAIL) throw Object.assign(new Error('Cloudflare Email Sending is not bound to this Worker.'), { code: 'EMAIL_BINDING_MISSING' });
  const from = String(env.OTP_FROM_EMAIL || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(from)) {
    throw Object.assign(new Error('OTP_FROM_EMAIL is missing or invalid.'), { code: 'EMAIL_SENDER_NOT_CONFIGURED' });
  }

  const safeName = escapeHtml(name || 'TQI user');
  const text = `Hello ${name || 'TQI user'},\n\nYour Talent Quest for India sign-in code is ${otp}. It expires in 10 minutes. If you did not request this code, you can ignore this email.`;
  const html = `<!doctype html><html><body style="margin:0;background:#f3f6fb;font-family:Arial,sans-serif;color:#14213d"><main style="max-width:520px;margin:32px auto;padding:32px;background:#fff;border:1px solid #e4e9f2;border-radius:16px"><p style="margin:0 0 8px;color:#2948cc;font-weight:700;letter-spacing:.08em">TALENT QUEST FOR INDIA</p><h1 style="font-size:22px;margin:0 0 16px">Your sign-in code</h1><p>Hello ${safeName}, use this one-time code to sign in:</p><p style="margin:24px 0;padding:16px;text-align:center;border-radius:12px;background:#f1f5ff;color:#1838c8;font-size:32px;font-weight:700;letter-spacing:.4em">${otp}</p><p>This code expires in <strong>10 minutes</strong>. If you did not request it, ignore this email.</p></main></body></html>`;
  return env.EMAIL.send({
    to: recipient,
    from: { email: from, name: 'TQI Secure Access' },
    subject: 'Your TQI sign-in verification code',
    text,
    html,
  });
};

const supabaseHeaders = (env: Env) => ({
  apikey: env.SUPABASE_SERVICE_ROLE_KEY,
  Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
  'Content-Type': 'application/json',
});

const supabaseRows = async (env: Env, table: string, filters: Record<string, string>) => {
  const url = new URL(`${env.SUPABASE_URL}/rest/v1/${table}`);
  url.searchParams.set('select', '*');
  Object.entries(filters).forEach(([key, value]) => url.searchParams.set(key, value));
  const response = await fetch(url, { headers: supabaseHeaders(env) });
  if (!response.ok) throw new Error(`Supabase read failed for ${table} (${response.status}).`);
  const rows = await response.json();
  if (!Array.isArray(rows)) throw new Error(`Supabase returned an invalid ${table} response.`);
  return rows as any[];
};

const authenticatedUser = async (request: Request, env: Env) => {
  const token = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  try {
    const payload = await verifyJwt(token, env.JWT_SECRET);
    return payload?.id ? payload : null;
  } catch {
    return null;
  }
};

const isSuperAdmin = (user: any) => ['super admin', 'super_admin'].includes(String(user?.role || '').trim().toLowerCase());

const serializeWorkerUser = (row: any) => ({
  id: String(row.id),
  name: String(row.name || ''),
  email: String(row.email || ''),
  role: isSuperAdmin(row) ? 'Super Admin' : 'Cluster Admin',
  clusterId: row.cluster_id || 'all',
  clusterName: row.cluster_name || '',
  phone: row.phone || '',
  status: row.status || 'Active',
  mustChangePassword: Boolean(row.must_change_password),
  passwordStatus: row.must_change_password ? 'TEMPORARY' : 'SET',
  passwordCreatedAt: row.password_created_at || row.password_changed_at || row.created_at || null,
  passwordChangedAt: row.password_changed_at || null,
  passwordResetAt: row.password_reset_at || null,
  passwordResetBy: row.password_reset_by || null,
});

const serializeWorkerAcademicYear = (row: any) => ({
  id: String(row.id),
  name: String(row.name || ''),
  startDate: row.start_date || null,
  endDate: row.end_date || null,
  isActive: Boolean(row.is_active),
  status: row.status || (row.is_active ? 'ACTIVE' : 'DRAFT'),
  archivedAt: row.archived_at || null,
});

const serializeWorkerNotification = (row: any) => ({
  id: String(row.id),
  title: row.title || 'TQI notification',
  message: row.message || '',
  type: row.type || 'system',
  isRead: Boolean(row.is_read),
  timeAgo: row.created_at ? new Date(row.created_at).toLocaleString() : 'Just now',
});

const serializeWorkerAuditLog = (row: any) => ({
  id: String(row.id),
  timestamp: row.created_at,
  userId: row.user_id,
  userName: row.user_name || '',
  userRole: row.role || '',
  action: row.action,
  module: row.module,
  recordId: row.record_id,
  clusterId: row.cluster_id,
  clusterName: row.cluster_id || '',
  details: row.details,
});

const serializeWorkerMaintenance = (row: any) => row ? ({
  id: String(row.id || 'website_maintenance'),
  enabled: Boolean(row.enabled),
  title: String(row.title || 'Website Under Maintenance'),
  message: String(row.message || 'We are currently performing scheduled maintenance and system improvements. Please check back shortly.'),
  expectedCompletion: row.expected_completion || null,
  showCountdown: Boolean(row.show_countdown),
  autoDisable: Boolean(row.auto_disable),
  enabledAt: row.enabled_at || null,
  enabledBy: row.enabled_by || null,
  disabledAt: row.disabled_at || null,
  disabledBy: row.disabled_by || null,
  updatedAt: row.updated_at || null,
}) : null;

const workerSnapshotTables = [
  'academic_years','clusters','users','panchayats','villages','students','volunteers','schools','modules',
  'academic_setup','sessions','attendance_sessions','student_attendance','volunteer_attendance','lesson_plans',
  'module_resources','session_photos','session_photo_submissions','session_photo_delete_requests','session_reports',
  'session_report_photos','session_submissions','finance_entries','finance_reports','finance_report_history',
  'approvals','date_change_requests','notifications','audit_logs','maintenance_settings','tqi_settings',
];

const createWorkerSnapshot = async (env: Env, kind: 'manual' | 'pre-reset', createdBy?: string) => {
  const snapshot: Record<string, unknown[]> = {};
  const counts: Record<string, number> = {};
  for (const table of workerSnapshotTables) {
    const tableRows: any[] = [];
    let offset = 0;
    while (true) {
      const response = await fetch(`${env.SUPABASE_URL}/rest/v1/${table}?select=*&limit=1000&offset=${offset}`, {
        headers: { ...supabaseHeaders(env), Range: `${offset}-${offset + 999}` },
      });
      const rows = await response.json().catch(() => null) as any;
      if (!response.ok || !Array.isArray(rows)) throw new Error(`Unable to snapshot ${table}.`);
      tableRows.push(...rows);
      if (rows.length < 1000) break;
      offset += rows.length;
    }
    snapshot[table] = tableRows;
    counts[table] = tableRows.length;
  }

  const id = `tqi-${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomUUID().slice(0, 8)}`;
  const createdAt = new Date().toISOString();
  const response = await fetch(`${env.SUPABASE_URL}/rest/v1/operational_backups`, {
    method: 'POST',
    headers: { ...supabaseHeaders(env), Prefer: 'return=representation' },
    body: JSON.stringify({ id, kind, created_by: createdBy || null, counts, snapshot, status: 'READY', includes_uploads: false, created_at: createdAt }),
  });
  const rows = await response.json().catch(() => null) as any;
  if (!response.ok) throw new Error('Unable to store the Supabase backup snapshot. Apply migration 003 before using backups.');
  return { id, snapshot, counts, backup: Array.isArray(rows) ? rows[0] : rows };
};

const resolveWorkerAcademicYear = async (request: Request, env: Env) => {
  const requested = String(new URL(request.url).searchParams.get('academicYearId') || request.headers.get('x-academic-year-id') || '').trim();
  const years = await supabaseRows(env, 'academic_years', {
    select: 'id,name,status,is_active,archived_at,start_date',
    order: 'is_active.desc,start_date.desc',
    limit: '1000',
  });
  return requested ? years.find((year) => year.id === requested || year.name === requested) || null : years[0] || null;
};

const resolveWorkerClusterId = async (env: Env, user: any, academicYearId: string, requestedClusterId?: string) => {
  if (user.role !== 'Cluster Admin') return requestedClusterId && requestedClusterId !== 'all' ? requestedClusterId : null;
  const clusters = await supabaseRows(env, 'clusters', {
    select: 'id,source_cluster_id',
    academic_year_id: `eq.${academicYearId}`,
    or: `(id.eq.${user.cluster_id},source_cluster_id.eq.${user.cluster_id})`,
    limit: '10',
  });
  return clusters.find((cluster) => cluster.id === user.cluster_id)?.id || clusters[0]?.id || user.cluster_id;
};

const isoDate = (value: unknown) => {
  if (!value) return '';
  const text = String(value);
  return /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : '';
};

const photoType = (caption: unknown, explicitType: unknown) => {
  const type = String(explicitType || '').toLowerCase();
  if (['session', 'homework', 'feedback'].includes(type)) return type;
  const text = String(caption || '').toLowerCase();
  if (text.startsWith('[homework]') || text.includes('#homework')) return 'homework';
  if (text.startsWith('[feedback]') || text.includes('#feedback')) return 'feedback';
  return 'session';
};

const sendClusterCredentialsEmail = async (
  request: Request,
  env: Env,
  details: { to: string; spocName: string; clusterName: string; collegeName: string; temporaryPassword: string },
) => {
  const webhookUrl = env.EMAIL_WEBHOOK_URL?.trim();
  if (webhookUrl) {
    const response = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        to: details.to,
        subject: 'TQI ERP – Cluster Registration Successful',
        ...details,
      }),
    });
    return response.ok;
  }

  const backendApiUrl = (env.BACKEND_API_URL || '').replace(/\/+$/, '');
  if (!backendApiUrl) return false;
  const response = await fetch(`${backendApiUrl}/internal/cluster-credentials-email`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: request.headers.get('Authorization') || '',
    },
    body: JSON.stringify({ ...details, role: 'Cluster Admin' }),
  });
  const result = await response.json().catch(() => null) as any;
  return response.ok && result?.success === true && result?.emailSent === true;
};

const allowedTables = new Set([
  'academic_years','clusters','users','panchayats','villages','students','volunteers','modules','sessions',
  'attendance_sessions','student_attendance','volunteer_attendance','lesson_plans','session_photos','session_reports',
  'session_report_photos','finance_entries','finance_reports','finance_report_history','approvals','date_change_requests',
  'session_submissions','notifications','audit_logs','auth_otps','password_reset_tokens','user_password_history',
  'maintenance_settings','tqi_settings','academic_setup','module_resources','schools','session_photo_submissions','session_photo_delete_requests'
]);

const primaryKeys: Record<string, string> = {
  academic_years: 'id', clusters: 'id', users: 'id', panchayats: 'id', villages: 'id',
  students: 'id', volunteers: 'id', modules: 'id', sessions: 'id', attendance_sessions: 'id',
  student_attendance: 'id', volunteer_attendance: 'id', lesson_plans: 'id', session_photos: 'id',
  session_reports: 'id', session_report_photos: 'id', finance_entries: 'id', finance_reports: 'id',
  approvals: 'id', date_change_requests: 'id', session_submissions: 'id', notifications: 'id',
  audit_logs: 'id', maintenance_settings: 'id', tqi_settings: 'setting_key', academic_setup: 'academic_year_id',
  module_resources: 'id', schools: 'id', auth_otps: 'id', password_reset_tokens: 'token_hash',
  user_password_history: 'id', session_photo_submissions: 'id', session_photo_delete_requests: 'id',
};

const encoder = new TextEncoder();
const base64Url = (bytes: Uint8Array) => {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const fromBase64Url = (value: string) => {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
  const binary = atob(padded);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
};

const signJwt = async (payload: object, secret: string) => {
  const header = base64Url(encoder.encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
  const body = base64Url(encoder.encode(JSON.stringify(payload)));
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(`${header}.${body}`));
  return `${header}.${body}.${base64Url(new Uint8Array(signature))}`;
};

const verifyJwt = async (token: string, secret: string) => {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  const valid = await crypto.subtle.verify('HMAC', key, fromBase64Url(parts[2]), encoder.encode(`${parts[0]}.${parts[1]}`));
  if (!valid) return null;
  const payload = JSON.parse(new TextDecoder().decode(fromBase64Url(parts[1]))) as any;
  if (payload.exp && payload.exp < Math.floor(Date.now() / 1000)) return null;
  return payload;
};

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin') || '';
    const headers = corsHeaders(origin, env);

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });

    if (url.pathname === '/api/health') {
      const response = await fetch(`${env.SUPABASE_URL}/rest/v1/academic_years?select=id&limit=1`, {
        headers: supabaseHeaders(env),
      });
      return json({ success: response.ok, database: response.ok ? 'connected' : 'disconnected', timestamp: new Date().toISOString() }, response.ok ? 200 : 503, headers);
    }

    if (url.pathname === '/api/auth/login' && request.method === 'POST' && String(await request.clone().json().then((b: any) => b.password || '').catch(() => ''))) {
      const body = await request.json() as any;
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');
      if (!email || !password) return json({ success: false, error: 'Email and password are required.' }, 400, headers);
      const response = await fetch(`${env.SUPABASE_URL}/rest/v1/users?email=eq.${encodeURIComponent(email)}&select=*`, { headers: supabaseHeaders(env) });
      const users = await response.json() as any[];
      const user = users[0];
      if (!user || !(await bcrypt.compare(password, user.password_hash || ''))) {
        return json({ success: false, error: 'Invalid email or password.' }, 401, headers);
      }
      if (String(user.status || '').toLowerCase() === 'inactive') {
        return json({ success: false, error: 'This user account is inactive.' }, 403, headers);
      }
      const payload = { id: user.id, email: user.email, role: user.role, cluster_id: user.cluster_id, exp: Math.floor(Date.now() / 1000) + 8 * 60 * 60 };
      const token = await signJwt(payload, env.JWT_SECRET);
      const serialized = { id: user.id, name: user.name, email: user.email, role: user.role, clusterId: user.cluster_id || 'all', clusterName: user.cluster_name || null, phone: user.phone || '', mustChangePassword: Boolean(user.must_change_password), status: user.status };
      return json({ success: true, token, user: serialized, authenticationMethod: 'password', mustChangePassword: serialized.mustChangePassword }, 200, headers);
    }

    if (url.pathname === '/api/auth/login' && request.method === 'POST' && String(await request.clone().json().then((b: any) => b.otp || '').catch(() => ''))) {
      const body = await request.json() as any;
      const email = String(body.email || '').trim().toLowerCase();
      const otp = String(body.otp || '').trim();
      if (!email || !/^\d{6}$/.test(otp)) return json({ success: false, error: 'Email and a 6-digit verification code are required.' }, 400, headers);
      const userResponse = await fetch(`${env.SUPABASE_URL}/rest/v1/users?email=eq.${encodeURIComponent(email)}&select=*`, { headers: supabaseHeaders(env) });
      const users = await userResponse.json() as any[];
      const otpResponse = await fetch(`${env.SUPABASE_URL}/rest/v1/auth_otps?email=eq.${encodeURIComponent(email)}&used_at=is.null&attempts=lt.5&expires_at=gt.${encodeURIComponent(new Date().toISOString())}&order=created_at.desc&limit=1`, { headers: supabaseHeaders(env) });
      const otpRows = await otpResponse.json() as any[];
      const user = users[0];
      const isActiveSuperAdmin = isSuperAdmin(user);
      if (user && !isActiveSuperAdmin && String(user.status || '').trim().toLowerCase() !== 'active') {
        return json({ success: false, error: 'This user account is inactive.' }, 403, headers);
      }
      if (!user || !otpRows[0] || !(await bcrypt.compare(otp, otpRows[0].otp_hash))) {
        if (otpRows[0]) {
          const attempts = Number(otpRows[0].attempts || 0) + 1;
          await fetch(`${env.SUPABASE_URL}/rest/v1/auth_otps?id=eq.${encodeURIComponent(otpRows[0].id)}`, {
            method: 'PATCH',
            headers: supabaseHeaders(env),
            body: JSON.stringify({ attempts, ...(attempts >= 5 ? { used_at: new Date().toISOString() } : {}) }),
          });
        }
        return json({ success: false, error: 'Invalid or expired verification code.' }, 401, headers);
      }
      await fetch(`${env.SUPABASE_URL}/rest/v1/auth_otps?id=eq.${otpRows[0].id}`, {
        method: 'PATCH', headers: supabaseHeaders(env), body: JSON.stringify({ used_at: new Date().toISOString() }),
      });
      const payload = { id: user.id, email: user.email, role: user.role, cluster_id: user.cluster_id, exp: Math.floor(Date.now() / 1000) + 8 * 60 * 60 };
      const token = await signJwt(payload, env.JWT_SECRET);
      const serialized = { id: user.id, name: user.name, email: user.email, role: user.role, clusterId: user.cluster_id || 'all', clusterName: null, phone: user.phone || '', mustChangePassword: Boolean(user.must_change_password), status: user.status };
      return json({ success: true, token, user: serialized, authenticationMethod: 'otp', mustChangePassword: serialized.mustChangePassword }, 200, headers);
    }

    if (url.pathname === '/api/auth/me' && request.method === 'GET') {
      const token = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
      const payload = await verifyJwt(token, env.JWT_SECRET);
      if (!payload?.id) return json({ success: false, error: 'Authentication required.' }, 401, headers);
      const response = await fetch(`${env.SUPABASE_URL}/rest/v1/users?id=eq.${encodeURIComponent(payload.id)}&select=*`, { headers: supabaseHeaders(env) });
      const users = await response.json() as any[];
      const user = users[0];
      if (!user) return json({ success: false, error: 'Invalid session.' }, 401, headers);
      const serialized = { id: user.id, name: user.name, email: user.email, role: user.role, clusterId: user.cluster_id || 'all', clusterName: null, phone: user.phone || '', mustChangePassword: Boolean(user.must_change_password), status: user.status };
      return json({ success: true, user: serialized, activeRole: user.role, clusterId: serialized.clusterId }, 200, headers);
    }

    if (url.pathname === '/api/auth/change-password' && request.method === 'POST') {
      const authorization = request.headers.get('Authorization') || '';
      const token = authorization.replace(/^Bearer\s+/i, '');
      const payload = await verifyJwt(token, env.JWT_SECRET);
      if (!payload?.id) return json({ success: false, error: 'Authentication required.' }, 401, headers);
      const body = await request.json() as any;
      const newPassword = String(body.newPassword || body.password || '');
      if (newPassword.length < 8) return json({ success: false, error: 'Password must be at least 8 characters.' }, 400, headers);
      const hash = await bcrypt.hash(newPassword, 12);
      const response = await fetch(`${env.SUPABASE_URL}/rest/v1/users?id=eq.${encodeURIComponent(payload.id)}`, {
        method: 'PATCH',
        headers: { ...supabaseHeaders(env), Prefer: 'return=representation' },
        body: JSON.stringify({ password_hash: hash, must_change_password: false, password_changed_at: new Date().toISOString(), password_created_at: new Date().toISOString(), updated_at: new Date().toISOString() }),
      });
      const data = await response.json();
      return json({ success: response.ok, data }, response.ok ? 200 : 400, headers);
    }

    if (
      request.method === 'POST' &&
      (url.pathname === '/api/auth/forgot-password' || url.pathname === '/api/auth/reset-password')
    ) {
      const backendApiUrl = (env.BACKEND_API_URL || 'https://tqi.autorevives.com/api').replace(/\/+$/, '');
      const route = url.pathname.endsWith('/forgot-password') ? 'forgot-password' : 'reset-password';
      try {
        const upstream = await fetch(`${backendApiUrl}/auth/${route}`, {
          method: 'POST',
          headers: { 'Content-Type': request.headers.get('Content-Type') || 'application/json' },
          body: await request.text(),
        });
        return new Response(await upstream.text(), {
          status: upstream.status,
          headers: {
            ...headers,
            'Content-Type': upstream.headers.get('Content-Type') || 'application/json',
            'Cache-Control': 'no-store',
          },
        });
      } catch (error) {
        console.error(`Password ${route} upstream request failed:`, error);
        return json({ success: false, error: 'Unable to reach the password reset service. Please try again.' }, 503, headers);
      }
    }

    if (url.pathname === '/api/auth/request-otp' && request.method === 'POST') {
      const body = await request.json() as any;
      const email = String(body.email || '').trim().toLowerCase();
      if (!email) return json({ success: false, error: 'Email is required.' }, 400, headers);
      const requestId = crypto.randomUUID();
      const logOtpFailure = (stage: string, details: Record<string, unknown> = {}) => {
        console.error(JSON.stringify({ event: 'auth.otp.request_failed', requestId, stage, ...details }));
      };
      let stage = 'user_lookup';
      let otpStored = false;

      try {
      const generic = {
        success: true,
        otpRequired: true,
        message: 'If an active account exists for that email, a verification code will be sent.',
      };

      const userResponse = await fetch(`${env.SUPABASE_URL}/rest/v1/users?email=eq.${encodeURIComponent(email)}&select=id,name,email,role,status`, {
        headers: supabaseHeaders(env),
      });
      const users = await userResponse.json().catch(() => null) as any;
      if (!userResponse.ok || !Array.isArray(users)) {
        logOtpFailure('user_lookup', { status: userResponse.status });
        return json({ success: false, error: 'Unable to verify this account right now. Please try again.', requestId }, 503, headers);
      }
      if (!users.length) return json({ success: false, error: 'No active account is registered with this email.', code: 'ACCOUNT_NOT_FOUND', requestId }, 404, headers);

      const user = users[0];
      const isSuperAdmin = ['super admin', 'super_admin'].includes(String(user.role || '').trim().toLowerCase());
      if (!isSuperAdmin && String(user.status || '').trim().toLowerCase() !== 'active') {
        return json({ success: false, error: 'No active account is registered with this email.', code: 'ACCOUNT_NOT_FOUND', requestId }, 404, headers);
      }

      const cutoff = new Date(Date.now() - 15 * 60 * 1000).toISOString();
      stage = 'rate_limit_lookup';
      const recentResponse = await fetch(`${env.SUPABASE_URL}/rest/v1/auth_otps?email=eq.${encodeURIComponent(email)}&created_at=gte.${encodeURIComponent(cutoff)}&select=created_at&order=created_at.desc&limit=5`, {
        headers: supabaseHeaders(env),
      });
      const recentRows = await recentResponse.json().catch(() => null) as any;
      if (!recentResponse.ok || !Array.isArray(recentRows)) {
        logOtpFailure('rate_limit_lookup', { status: recentResponse.status });
        return json({ success: false, error: 'Unable to request a verification code right now. Please try again.', requestId }, 503, headers);
      }
      const latestRequest = recentRows[0]?.created_at ? new Date(recentRows[0].created_at).getTime() : 0;
      if (recentRows.length >= 5) {
        return json({ success: false, error: 'Too many verification requests. Please try again later.', code: 'OTP_RATE_LIMITED', requestId }, 429, headers);
      }
      if (latestRequest && Date.now() - latestRequest < 60_000) {
        const retryAfterSeconds = Math.ceil((60_000 - (Date.now() - latestRequest)) / 1000);
        return json({ success: false, error: `Please wait ${retryAfterSeconds} seconds before requesting another code.`, code: 'OTP_RESEND_COOLDOWN', retryAfterSeconds, requestId }, 429, headers);
      }

      const otp = generateSixDigitOtp();
      const otpHash = await bcrypt.hash(otp, 12);
      const expiresAtMs = Date.now() + 10 * 60 * 1000;
      const expiresAt = new Date(expiresAtMs).toISOString();
      stage = 'revoke_previous_code';
      const revokeResponse = await fetch(`${env.SUPABASE_URL}/rest/v1/auth_otps?email=eq.${encodeURIComponent(email)}&used_at=is.null`, {
        method: 'PATCH',
        headers: supabaseHeaders(env),
        body: JSON.stringify({ used_at: new Date().toISOString() }),
      });
      if (!revokeResponse.ok) {
        logOtpFailure('revoke_previous_code', { status: revokeResponse.status });
        return json({ success: false, error: 'Unable to prepare a new verification code. Please try again.', requestId }, 503, headers);
      }
      stage = 'store_code';
      const otpResponse = await fetch(`${env.SUPABASE_URL}/rest/v1/auth_otps`, {
        method: 'POST',
        headers: { ...supabaseHeaders(env), Prefer: 'return=minimal' },
        body: JSON.stringify({ email, otp_hash: otpHash, expires_at: expiresAt, attempts: 0 }),
      });
      if (!otpResponse.ok) {
        const providerError = await otpResponse.json().catch(() => null) as any;
        logOtpFailure('store_code', { status: otpResponse.status, databaseCode: String(providerError?.code || 'UNKNOWN').slice(0, 40) });
        return json({ success: false, error: 'Unable to create a verification code. Please try again.', requestId }, 503, headers);
      }
      otpStored = true;

      try {
        stage = 'email_delivery';
        const delivery = await sendWorkerLoginOtp(env, email, String(user.name || 'TQI user'), otp);
        if (!delivery?.messageId) throw Object.assign(new Error('Email provider did not accept the message.'), { code: 'EMAIL_ACCEPTANCE_MISSING' });
        console.log(JSON.stringify({ event: 'auth.otp.email_accepted', requestId }));
      } catch (error) {
        const providerCode = safeMailErrorCode(error);
        logOtpFailure('email_delivery', { providerCode });
        await fetch(`${env.SUPABASE_URL}/rest/v1/auth_otps?email=eq.${encodeURIComponent(email)}&used_at=is.null`, {
            method: 'PATCH',
            headers: supabaseHeaders(env),
            body: JSON.stringify({ used_at: new Date().toISOString() }),
        }).catch(() => undefined);
        const message = providerCode === 'EMAIL_BINDING_MISSING' || providerCode === 'EMAIL_SENDER_NOT_CONFIGURED'
          ? 'Email delivery is not configured for this service. Please contact the administrator.'
          : providerCode === 'E_SENDER_DOMAIN_NOT_AVAILABLE' || providerCode === 'E_SENDER_DOMAIN_NOT_CONFIGURED' || providerCode === 'E_SENDER_NOT_VERIFIED'
            ? 'The sign-in email sender is not verified yet. Please contact the administrator.'
            : providerCode === 'E_RECIPIENT_PLAN_RESTRICTED'
              ? 'The email service is not enabled for this recipient. Please contact the administrator.'
              : 'Unable to send the verification email. Please try again later.';
        return json({ success: false, error: message, requestId, code: 'OTP_EMAIL_UNAVAILABLE' }, 503, headers);
      }

      return json({ ...generic, requestId, expiresAt, expiresInSeconds: Math.max(0, Math.ceil((expiresAtMs - Date.now()) / 1000)) }, 200, headers);
      } catch (error) {
        const code = safeMailErrorCode(error);
        logOtpFailure(stage, { providerCode: code });
        if (otpStored) {
          await fetch(`${env.SUPABASE_URL}/rest/v1/auth_otps?email=eq.${encodeURIComponent(email)}&used_at=is.null`, {
            method: 'PATCH',
            headers: supabaseHeaders(env),
            body: JSON.stringify({ used_at: new Date().toISOString() }),
          }).catch(() => undefined);
        }
        return json({ success: false, error: 'Unable to process the verification request. Please try again.', requestId, code: 'OTP_REQUEST_UNAVAILABLE' }, 503, headers);
      }
    }

    const dashboardReads: Record<string, { table: string; responseKey: string }> = {
      '/api/academic-years': { table: 'academic_years', responseKey: 'academicYears' },
      '/api/academic-setup': { table: 'academic_setup', responseKey: 'academicSetup' },
      '/api/clusters': { table: 'clusters', responseKey: 'clusters' },
      '/api/users': { table: 'users', responseKey: 'users' },
      '/api/panchayats': { table: 'panchayats', responseKey: 'panchayats' },
      '/api/villages': { table: 'villages', responseKey: 'villages' },
      '/api/students': { table: 'students', responseKey: 'students' },
      '/api/volunteers': { table: 'volunteers', responseKey: 'volunteers' },
      '/api/modules': { table: 'modules', responseKey: 'modules' },
      '/api/sessions': { table: 'sessions', responseKey: 'sessions' },
      '/api/attendance': { table: 'attendance_sessions', responseKey: 'attendanceSessions' },
      '/api/lesson-plans': { table: 'lesson_plans', responseKey: 'lessonPlans' },
      '/api/finance': { table: 'finance_entries', responseKey: 'financeEntries' },
      '/api/finance/reports': { table: 'finance_reports', responseKey: 'reports' },
      '/api/approvals': { table: 'approvals', responseKey: 'approvals' },
      '/api/date-change-requests': { table: 'date_change_requests', responseKey: 'dateChangeRequests' },
      '/api/session-reports': { table: 'session_reports', responseKey: 'sessionReports' },
      '/api/session-submissions': { table: 'session_submissions', responseKey: 'sessionSubmissions' },
      '/api/notifications': { table: 'notifications', responseKey: 'notifications' },
      '/api/audit-logs': { table: 'audit_logs', responseKey: 'auditLogs' },
      '/api/settings/finance': { table: 'tqi_settings', responseKey: 'settings' },
      '/api/system/maintenance': { table: 'maintenance_settings', responseKey: 'maintenance' },
    };

    if (request.method === 'GET' && dashboardReads[url.pathname]) {
      const route = dashboardReads[url.pathname];
      const user = await authenticatedUser(request, env);
      if (!user?.id) return json({ success: false, error: 'Authentication required.' }, 401, headers);
      if (route.table === 'users' && !isSuperAdmin(user)) return json({ success: false, error: 'Only Super Admin can access user management.' }, 403, headers);

      const queryUrl = new URL(`${env.SUPABASE_URL}/rest/v1/${route.table}`);
      queryUrl.searchParams.set('select', '*');
      queryUrl.searchParams.set('limit', String(Math.min(Math.max(Number(url.searchParams.get('limit') || 1000), 1), 1000)));
      const requestedAcademicYearId = url.searchParams.get('academicYearId') || '';
      const clusterScopedTables = new Set(['clusters','panchayats','villages','students','volunteers','sessions','attendance_sessions','lesson_plans','finance_entries','finance_reports','approvals','date_change_requests','session_reports','session_submissions']);
      const yearScopedTables = new Set(['academic_setup','panchayats','villages','students','volunteers','modules','sessions','attendance_sessions','lesson_plans','finance_entries','finance_reports','approvals','date_change_requests','session_reports','session_submissions','session_photos','schools']);
      let academicYearId = requestedAcademicYearId;
      if (yearScopedTables.has(route.table)) {
        const academicYear = await resolveWorkerAcademicYear(request, env);
        if (!academicYear) return json({ success: false, error: 'No academic year is available.' }, 404, headers);
        academicYearId = academicYear.id;
        queryUrl.searchParams.set('academic_year_id', `eq.${academicYearId}`);
      }

      if (route.table === 'notifications') {
        queryUrl.searchParams.set('or', `(user_id.is.null,user_id.eq.${user.id})`);
      } else if (route.table === 'audit_logs' && !isSuperAdmin(user)) {
        queryUrl.searchParams.set('cluster_id', `eq.${user.cluster_id || ''}`);
      } else if (route.table === 'audit_logs' && url.searchParams.get('clusterId') && url.searchParams.get('clusterId') !== 'all') {
        queryUrl.searchParams.set('cluster_id', `eq.${url.searchParams.get('clusterId')}`);
      } else if (clusterScopedTables.has(route.table)) {
        const requestedClusterId = url.searchParams.get('clusterId') || '';
        const clusterId = isSuperAdmin(user)
          ? requestedClusterId
          : await resolveWorkerClusterId(env, user, academicYearId, requestedClusterId);
        if (clusterId && clusterId !== 'all') queryUrl.searchParams.set('cluster_id', `eq.${clusterId}`);
      }

      const orderColumn = ['tqi_settings','maintenance_settings'].includes(route.table) ? 'updated_at' : 'created_at';
      if (['audit_logs','notifications','academic_years','users','tqi_settings','maintenance_settings'].includes(route.table)) {
        queryUrl.searchParams.set('order', `${orderColumn}.desc`);
      }
      const response = await fetch(queryUrl, { headers: supabaseHeaders(env) });
      const data = await response.json().catch(() => null) as any;
      if (!response.ok) {
        console.error(`Worker read failed for ${route.table}:`, { status: response.status, code: data?.code || 'unknown' });
        return json({ success: false, error: 'Unable to load data. Please try again.' }, 503, headers);
      }

      const rows = Array.isArray(data) ? data : [];
      if (route.table === 'academic_years') {
        const academicYears = rows.map(serializeWorkerAcademicYear);
        return json({ success: true, academicYears, data: academicYears }, 200, headers);
      }
      if (route.table === 'users') {
        const users = rows.filter((row) => String(row.status || '').toLowerCase() === 'active').map(serializeWorkerUser);
        return json({ success: true, users, data: users }, 200, headers);
      }
      if (route.table === 'notifications') {
        const notifications = rows.map(serializeWorkerNotification);
        return json({ success: true, notifications, data: notifications }, 200, headers);
      }
      if (route.table === 'audit_logs') {
        const auditLogs = rows.map(serializeWorkerAuditLog);
        return json({ success: true, auditLogs, data: auditLogs }, 200, headers);
      }
      if (route.table === 'tqi_settings') {
        const setting = rows.find((row) => row.setting_key === 'finance_officer_name');
        return json({ success: true, financeOfficerName: String(setting?.setting_value || 'TQI Finance Team'), settings: rows }, 200, headers);
      }
      if (route.table === 'maintenance_settings') {
        return json({ success: true, maintenance: serializeWorkerMaintenance(rows[0] || null) }, 200, { ...headers, 'Cache-Control': 'no-store' });
      }
      return json({ success: true, [route.responseKey]: data, data }, 200, headers);
    }

    if (url.pathname === '/api/settings/finance' && request.method === 'PUT') {
      const user = await authenticatedUser(request, env);
      if (!user?.id) return json({ success: false, error: 'Authentication required.' }, 401, headers);
      if (!isSuperAdmin(user)) return json({ success: false, error: 'Only Super Admin can update finance settings.' }, 403, headers);
      const body = await request.json().catch(() => ({})) as any;
      const financeOfficerName = String(body.financeOfficerName || '').trim().replace(/\s+/g, ' ');
      if (!financeOfficerName) return json({ success: false, error: 'Finance officer name is required.' }, 400, headers);

      const response = await fetch(`${env.SUPABASE_URL}/rest/v1/tqi_settings?on_conflict=setting_key`, {
        method: 'POST',
        headers: { ...supabaseHeaders(env), Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify({ setting_key: 'finance_officer_name', setting_value: financeOfficerName, updated_by: user.id, updated_at: new Date().toISOString() }),
      });
      if (!response.ok) return json({ success: false, error: 'Unable to save the finance officer name.' }, 503, headers);
      return json({ success: true, financeOfficerName }, 200, headers);
    }

    const maintenanceAction = url.pathname.match(/^\/api\/system\/maintenance(?:\/(enable|disable))?$/);
    if (maintenanceAction && (request.method === 'PUT' || request.method === 'POST')) {
      const user = await authenticatedUser(request, env);
      if (!user?.id) return json({ success: false, error: 'Authentication required.' }, 401, headers);
      if (!isSuperAdmin(user)) return json({ success: false, error: 'Only Super Admin can manage maintenance mode.' }, 403, headers);

      const mode = maintenanceAction[1] || (request.method === 'PUT' ? 'update' : '');
      if (!mode) return json({ success: false, error: 'Choose enable or disable.' }, 400, headers);
      const body = await request.json().catch(() => ({})) as any;
      const now = new Date().toISOString();
      const disabling = mode === 'disable';
      const expectedCompletion = body.expectedCompletion ? new Date(body.expectedCompletion) : null;
      if (!disabling && (!expectedCompletion || Number.isNaN(expectedCompletion.getTime()) || expectedCompletion.getTime() <= Date.now() || body.showCountdown !== true)) {
        return json({ success: false, error: 'A future maintenance end time and enabled countdown are required.' }, 400, headers);
      }

      const payload = disabling
        ? { id: 'website_maintenance', enabled: false, disabled_at: now, disabled_by: user.id, updated_at: now }
        : {
            id: 'website_maintenance',
            enabled: true,
            title: String(body.title || '').trim() || 'Website Under Maintenance',
            message: String(body.message || '').trim() || 'We are currently performing scheduled maintenance and system improvements. Please check back shortly.',
            expected_completion: expectedCompletion?.toISOString() || null,
            show_countdown: true,
            auto_disable: Boolean(body.autoDisable),
            enabled_at: now,
            enabled_by: user.id,
            disabled_at: null,
            disabled_by: null,
            updated_at: now,
          };
      const response = await fetch(`${env.SUPABASE_URL}/rest/v1/maintenance_settings?on_conflict=id`, {
        method: 'POST',
        headers: { ...supabaseHeaders(env), Prefer: 'resolution=merge-duplicates,return=representation' },
        body: JSON.stringify(payload),
      });
      const rows = await response.json().catch(() => null) as any;
      if (!response.ok) return json({ success: false, error: 'Unable to update maintenance settings. Please try again.' }, 503, headers);
      const maintenance = serializeWorkerMaintenance(Array.isArray(rows) ? rows[0] : rows);
      const event = disabling ? 'MAINTENANCE_DISABLED' : mode === 'enable' ? 'MAINTENANCE_ENABLED' : 'MAINTENANCE_UPDATED';
      await fetch(`${env.SUPABASE_URL}/rest/v1/audit_logs`, {
        method: 'POST',
        headers: { ...supabaseHeaders(env), Prefer: 'return=minimal' },
        body: JSON.stringify({
          id: crypto.randomUUID(), user_id: user.id, user_name: user.name || user.email || 'Super Admin',
          role: 'Super Admin', action: event, module: 'SYSTEM', record_id: 'website_maintenance',
          details: JSON.stringify({ title: maintenance?.title, enabled: maintenance?.enabled, status: 'SUCCESS' }),
        }),
      }).catch(() => undefined);
      return json({ success: true, maintenance, message: disabling ? 'Maintenance mode disabled successfully.' : `Maintenance ${mode === 'enable' ? 'mode enabled' : 'settings updated'} successfully.` }, 200, headers);
    }

    if (url.pathname === '/api/notifications/read-all' && request.method === 'PUT') {
      const user = await authenticatedUser(request, env);
      if (!user?.id) return json({ success: false, error: 'Authentication required.' }, 401, headers);
      const response = await fetch(`${env.SUPABASE_URL}/rest/v1/notifications?is_read=eq.false&or=(user_id.is.null,user_id.eq.${encodeURIComponent(user.id)})`, {
        method: 'PATCH',
        headers: { ...supabaseHeaders(env), Prefer: 'return=representation' },
        body: JSON.stringify({ is_read: true }),
      });
      const rows = await response.json().catch(() => []) as any[];
      if (!response.ok) return json({ success: false, error: 'Unable to mark notifications as read.' }, 503, headers);
      return json({ success: true, updatedCount: Array.isArray(rows) ? rows.length : 0 }, 200, headers);
    }

    const notificationRead = url.pathname.match(/^\/api\/notifications\/([^/]+)\/read$/);
    if (notificationRead && request.method === 'PUT') {
      const user = await authenticatedUser(request, env);
      if (!user?.id) return json({ success: false, error: 'Authentication required.' }, 401, headers);
      const response = await fetch(`${env.SUPABASE_URL}/rest/v1/notifications?id=eq.${encodeURIComponent(notificationRead[1])}&or=(user_id.is.null,user_id.eq.${encodeURIComponent(user.id)})`, {
        method: 'PATCH',
        headers: { ...supabaseHeaders(env), Prefer: 'return=representation' },
        body: JSON.stringify({ is_read: true }),
      });
      const rows = await response.json().catch(() => []) as any[];
      if (!response.ok) return json({ success: false, error: 'Unable to mark notification as read.' }, 503, headers);
      if (!Array.isArray(rows) || !rows.length) return json({ success: false, error: 'Notification not found.' }, 404, headers);
      return json({ success: true }, 200, headers);
    }

    if (url.pathname === '/api/academic-years' && request.method === 'POST') {
      const user = await authenticatedUser(request, env);
      if (!user?.id) return json({ success: false, error: 'Authentication required.' }, 401, headers);
      if (!isSuperAdmin(user)) return json({ success: false, error: 'Only Super Admin can manage academic years.' }, 403, headers);
      const body = await request.json() as any;
      const name = String(body.name || '').trim();
      if (body.copyMode && body.copyMode !== 'fresh') {
        return json({ success: false, error: 'Academic-year data copying is not yet available on the Cloudflare Worker API. No year was created.' }, 501, headers);
      }
      const startDate = body.startDate ? String(body.startDate) : null;
      const endDate = body.endDate ? String(body.endDate) : null;
      if (!/^\d{4}-\d{4}$/.test(name) || !startDate || !endDate || Number.isNaN(Date.parse(startDate)) || Number.isNaN(Date.parse(endDate)) || Date.parse(endDate) < Date.parse(startDate)) {
        return json({ success: false, error: 'Provide a valid academic year name, start date, and end date.' }, 400, headers);
      }
      const duplicateResponse = await fetch(`${env.SUPABASE_URL}/rest/v1/academic_years?name=eq.${encodeURIComponent(name)}&select=id&limit=1`, { headers: supabaseHeaders(env) });
      const duplicates = await duplicateResponse.json().catch(() => []) as any[];
      if (!duplicateResponse.ok) return json({ success: false, error: 'Unable to verify academic year name.' }, 503, headers);
      if (duplicates.length) return json({ success: false, error: 'This academic year already exists.' }, 409, headers);

      const payload = {
        id: `academic-year-${crypto.randomUUID()}`,
        name,
        start_date: startDate,
        end_date: endDate,
        is_active: false,
        status: 'DRAFT',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      const response = await fetch(`${env.SUPABASE_URL}/rest/v1/academic_years`, { method: 'POST', headers: { ...supabaseHeaders(env), Prefer: 'return=representation' }, body: JSON.stringify(payload) });
      const data = await response.json().catch(() => null) as any;
      if (!response.ok) return json({ success: false, error: data?.code === '23505' ? 'This academic year already exists.' : 'Unable to create academic year.' }, data?.code === '23505' ? 409 : 503, headers);
      let created = Array.isArray(data) ? data[0] : data;
      if (body.isActive === true) {
        const activation = await fetch(`${env.SUPABASE_URL}/rest/v1/academic_years?id=eq.${encodeURIComponent(created.id)}`, {
          method: 'PATCH', headers: { ...supabaseHeaders(env), Prefer: 'return=representation' },
          body: JSON.stringify({ is_active: true, status: 'ACTIVE', updated_at: new Date().toISOString() }),
        });
        const activatedRows = await activation.json().catch(() => null) as any;
        if (!activation.ok) return json({ success: false, error: 'Academic year was created as a draft, but could not be activated.', data: serializeWorkerAcademicYear(created) }, 503, headers);
        const deactivate = await fetch(`${env.SUPABASE_URL}/rest/v1/academic_years?id=neq.${encodeURIComponent(created.id)}&is_active=eq.true`, {
          method: 'PATCH', headers: supabaseHeaders(env),
          body: JSON.stringify({ is_active: false, status: 'DRAFT', updated_at: new Date().toISOString() }),
        });
        if (!deactivate.ok) return json({ success: false, error: 'Academic year was activated, but the previous active year could not be updated.' }, 503, headers);
        created = Array.isArray(activatedRows) ? activatedRows[0] : activatedRows;
      }
      return json({ success: true, data: serializeWorkerAcademicYear(created) }, 201, headers);
    }

    const academicYearUpdateBeforeGuard = url.pathname.match(/^\/api\/academic-years\/([^/]+)$/);
    if (academicYearUpdateBeforeGuard && request.method === 'PUT') {
      const user = await authenticatedUser(request, env);
      if (!user?.id) return json({ success: false, error: 'Authentication required.' }, 401, headers);
      if (!isSuperAdmin(user)) return json({ success: false, error: 'Only Super Admin can manage academic years.' }, 403, headers);
      const body = await request.json() as any;
      const id = academicYearUpdateBeforeGuard[1];
      const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };
      if (body.name !== undefined) {
        const name = String(body.name).trim();
        const [startYear, endYear] = name.split('-').map(Number);
        if (!/^\d{4}-\d{4}$/.test(name) || endYear <= startYear) return json({ success: false, error: 'Academic year name must use YYYY-YYYY format.' }, 400, headers);
        updates.name = name;
      }
      if (body.startDate !== undefined) updates.start_date = body.startDate || null;
      if (body.endDate !== undefined) updates.end_date = body.endDate || null;
      if (body.isActive !== undefined) { updates.is_active = body.isActive === true; updates.status = body.isActive === true ? 'ACTIVE' : 'DRAFT'; }
      const currentResponse = await fetch(`${env.SUPABASE_URL}/rest/v1/academic_years?id=eq.${encodeURIComponent(id)}&select=id,status`, { headers: supabaseHeaders(env) });
      const currentRows = await currentResponse.json().catch(() => null) as any;
      if (!currentResponse.ok) return json({ success: false, error: 'Unable to load academic year.' }, 503, headers);
      if (!Array.isArray(currentRows) || !currentRows.length) return json({ success: false, error: 'Academic year not found.' }, 404, headers);
      if (String(currentRows[0].status || '').toUpperCase() === 'ARCHIVED') return json({ success: false, error: 'Archived academic years are read-only.' }, 409, headers);
      if (updates.is_active === true) {
        const activation = await fetch(`${env.SUPABASE_URL}/rest/v1/academic_years?id=eq.${encodeURIComponent(id)}`, {
          method: 'PATCH', headers: supabaseHeaders(env),
          body: JSON.stringify({ ...updates, is_active: true, status: 'ACTIVE' }),
        });
        if (!activation.ok) return json({ success: false, error: 'Unable to update academic year.' }, 503, headers);
        const deactivation = await fetch(`${env.SUPABASE_URL}/rest/v1/academic_years?id=neq.${encodeURIComponent(id)}&is_active=eq.true`, {
          method: 'PATCH', headers: supabaseHeaders(env),
          body: JSON.stringify({ is_active: false, status: 'DRAFT', updated_at: new Date().toISOString() }),
        });
        if (!deactivation.ok) return json({ success: false, error: 'Academic year updated, but the previous active year could not be updated.' }, 503, headers);
        const readback = await fetch(`${env.SUPABASE_URL}/rest/v1/academic_years?id=eq.${encodeURIComponent(id)}&select=*`, { headers: supabaseHeaders(env) });
        const updatedRows = await readback.json().catch(() => null) as any;
        return json({ success: readback.ok, data: serializeWorkerAcademicYear(Array.isArray(updatedRows) ? updatedRows[0] : null) }, readback.ok ? 200 : 503, headers);
      }
      const response = await fetch(`${env.SUPABASE_URL}/rest/v1/academic_years?id=eq.${encodeURIComponent(id)}&select=*`, { method: 'PATCH', headers: { ...supabaseHeaders(env), Prefer: 'return=representation' }, body: JSON.stringify(updates) });
      const data = await response.json().catch(() => null) as any;
      if (!response.ok) return json({ success: false, error: 'Unable to update academic year.' }, 503, headers);
      const updatedYear = Array.isArray(data) ? data[0] : data;
      if (!updatedYear) return json({ success: false, error: 'Academic year not found.' }, 404, headers);
      return json({ success: true, data: serializeWorkerAcademicYear(updatedYear) }, 200, headers);
    }

    const academicYearActivate = url.pathname.match(/^\/api\/academic-years\/([^/]+)\/activate$/);
    if (academicYearActivate && request.method === 'POST') {
      const user = await authenticatedUser(request, env);
      if (!user?.id) return json({ success: false, error: 'Authentication required.' }, 401, headers);
      if (!isSuperAdmin(user)) return json({ success: false, error: 'Only Super Admin can activate academic years.' }, 403, headers);
      const id = academicYearActivate[1];
      const targetResponse = await fetch(`${env.SUPABASE_URL}/rest/v1/academic_years?id=eq.${encodeURIComponent(id)}&select=*`, { headers: supabaseHeaders(env) });
      const targets = await targetResponse.json().catch(() => null) as any;
      if (!targetResponse.ok) return json({ success: false, error: 'Unable to load academic year.' }, 503, headers);
      if (!Array.isArray(targets) || !targets.length) return json({ success: false, error: 'Academic year not found.' }, 404, headers);
      const activation = await fetch(`${env.SUPABASE_URL}/rest/v1/academic_years?id=eq.${encodeURIComponent(id)}`, {
        method: 'PATCH', headers: { ...supabaseHeaders(env), Prefer: 'return=representation' },
        body: JSON.stringify({ is_active: true, status: 'ACTIVE', updated_at: new Date().toISOString() }),
      });
      const activatedRows = await activation.json().catch(() => null) as any;
      if (!activation.ok) return json({ success: false, error: 'Unable to activate academic year.' }, 503, headers);
      const deactivation = await fetch(`${env.SUPABASE_URL}/rest/v1/academic_years?id=neq.${encodeURIComponent(id)}&is_active=eq.true`, {
        method: 'PATCH', headers: supabaseHeaders(env),
        body: JSON.stringify({ is_active: false, status: 'DRAFT', updated_at: new Date().toISOString() }),
      });
      if (!deactivation.ok) return json({ success: false, error: 'Academic year activated, but previous active year could not be updated.' }, 503, headers);
      const activated = Array.isArray(activatedRows) ? activatedRows[0] : activatedRows;
      return json({ success: true, data: serializeWorkerAcademicYear(activated) }, 200, headers);
    }

    const academicYearDelete = url.pathname.match(/^\/api\/academic-years\/([^/]+)$/);
    if (academicYearDelete && request.method === 'DELETE') {
      const token = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
      const payload = await verifyJwt(token, env.JWT_SECRET);
      if (!payload?.id) return json({ success: false, error: 'Authentication required.' }, 401, headers);
      if (payload.role !== 'Super Admin') return json({ success: false, error: 'Only Super Admin can delete academic years.' }, 403, headers);

      const id = academicYearDelete[1];
      if (!/^academic-year-[a-zA-Z0-9-]+$/.test(id)) return json({ success: false, error: 'Invalid academic year ID.' }, 400, headers);

      const yearResponse = await fetch(`${env.SUPABASE_URL}/rest/v1/academic_years?id=eq.${encodeURIComponent(id)}&select=*`, { headers: supabaseHeaders(env) });
      const years = await yearResponse.json() as any[];
      if (!years.length) return json({ success: false, error: 'Academic year not found.' }, 404, headers);
      const year = years[0];
      if (Boolean(year.is_active) || String(year.status || '').toUpperCase() === 'ACTIVE') {
        return json({ success: false, error: 'The active academic year cannot be deleted. Activate another year first.' }, 409, headers);
      }

      const dependentTables = ['clusters','panchayats','villages','students','volunteers','schools','modules','sessions','attendance_sessions','lesson_plans','session_photos','session_reports','finance_entries','approvals','date_change_requests','session_submissions','academic_setup'];
      const dependencies: string[] = [];
      for (const table of dependentTables) {
        const response = await fetch(`${env.SUPABASE_URL}/rest/v1/${table}?select=id&academic_year_id=eq.${encodeURIComponent(id)}&limit=1`, { headers: supabaseHeaders(env) });
        if (response.ok) {
          const rows = await response.json();
          if (Array.isArray(rows) && rows.length) dependencies.push(table);
        }
      }
      if (dependencies.length) {
        return json({ success: false, error: `Academic year has dependent records in: ${dependencies.join(', ')}. Archive or remove its data before deletion.`, dependencies }, 409, headers);
      }

      await fetch(`${env.SUPABASE_URL}/rest/v1/academic_setup?academic_year_id=eq.${encodeURIComponent(id)}`, { method: 'DELETE', headers: supabaseHeaders(env) });
      const deleteResponse = await fetch(`${env.SUPABASE_URL}/rest/v1/academic_years?id=eq.${encodeURIComponent(id)}`, { method: 'DELETE', headers: { ...supabaseHeaders(env), Prefer: 'return=representation' } });
      if (!deleteResponse.ok) return json({ success: false, error: 'Unable to delete academic year.' }, 400, headers);
      return json({ success: true, data: { id, name: year.name } }, 200, headers);
    }

    if (request.method === 'GET' && url.pathname === '/api/program-days') {
      const user = await authenticatedUser(request, env);
      if (!user) return json({ success: false, error: 'Authentication required.' }, 401, headers);
      try {
        const year = await resolveWorkerAcademicYear(request, env);
        if (!year) return json({ success: false, error: 'No academic year is available.' }, 404, headers);
        const rows = await supabaseRows(env, 'academic_setup', {
          select: 'day_number,session_name',
          academic_year_id: `eq.${year.id}`,
          order: 'day_number.asc',
          limit: '1000',
        });
        const programDays = rows
          .filter((row) => String(row.session_name || '').trim())
          .map((row) => ({ id: `day-${row.day_number}`, day_number: Number(row.day_number), day_name: String(row.session_name) }));
        return json({ success: true, programDays }, 200, headers);
      } catch (error) {
        console.error('Failed to load programme days:', error);
        return json({ success: false, error: 'Unable to load programme days.' }, 503, headers);
      }
    }

    if (request.method === 'GET' && url.pathname === '/api/session-photos') {
      const user = await authenticatedUser(request, env);
      if (!user) return json({ success: false, error: 'Authentication required.' }, 401, headers);
      try {
        const year = await resolveWorkerAcademicYear(request, env);
        if (!year) return json({ success: false, error: 'No academic year is available.' }, 404, headers);
        const requestedCluster = String(url.searchParams.get('cluster') || url.searchParams.get('clusterId') || 'all');
        const clusterId = await resolveWorkerClusterId(env, user, year.id, requestedCluster.toLowerCase());
        const filters: Record<string, string> = {
          // Older deployments can be missing newer optional metadata columns; select * keeps the gallery readable.
          select: '*',
          academic_year_id: `eq.${year.id}`,
          order: 'day_number.asc,uploaded_at.desc',
          limit: '1000',
        };
        if (clusterId) filters.cluster_id = `eq.${clusterId}`;
        const photoRows = await supabaseRows(env, 'session_photos', filters);
        const clusterIds = [...new Set(photoRows.map((row) => String(row.cluster_id || '')).filter(Boolean))];
        const userIds = [...new Set(photoRows.map((row) => String(row.uploaded_by || '')).filter(Boolean))];
        const [clusterRows, userRows, deleteRows] = await Promise.all([
          clusterIds.length ? supabaseRows(env, 'clusters', { select: 'id,name', id: `in.(${clusterIds.join(',')})`, limit: '1000' }).catch((error) => { console.warn('Unable to resolve photo cluster names:', error); return []; }) : Promise.resolve([]),
          userIds.length ? supabaseRows(env, 'users', { select: 'id,name', id: `in.(${userIds.join(',')})`, limit: '1000' }).catch((error) => { console.warn('Unable to resolve photo uploader names:', error); return []; }) : Promise.resolve([]),
          supabaseRows(env, 'session_photo_delete_requests', {
            select: 'id,photo_id,status,reason',
            academic_year_id: `eq.${year.id}`,
            status: 'eq.PENDING',
            limit: '1000',
          }).catch((error) => { console.warn('Unable to load photo deletion request badges:', error); return []; }),
        ]);
        const clusterNames = new Map(clusterRows.map((row) => [String(row.id), String(row.name || row.id)]));
        const userNames = new Map(userRows.map((row) => [String(row.id), String(row.name || '')]));
        const pendingDeletes = new Map(deleteRows.map((row) => [String(row.photo_id), row]));
        const photos = photoRows.map((row) => {
          const caption = String(row.caption || row.original_filename || `Day ${row.day_number || 1} photo`);
          const pending = pendingDeletes.get(String(row.id));
          return {
            id: row.id,
            clusterId: row.cluster_id,
            clusterName: clusterNames.get(String(row.cluster_id)) || row.cluster_id || 'Dharmapuri',
            sessionId: row.session_id || row.id,
            sessionTitle: row.original_filename || `Day ${row.day_number || 1} Photos`,
            dayNumber: Number(row.day_number || 1),
            date: isoDate(row.visit_date) || isoDate(row.uploaded_at),
            panchayatId: row.panchayat_id || '',
            panchayatName: row.panchayat_name || '',
            villageId: row.village_id || '',
            villageName: row.village_name || '',
            filePath: row.file_path,
            fileUrl: row.file_url || `/api/session-photos/file/${row.id}`,
            originalFilename: row.original_filename || 'photo.jpg',
            mimeType: row.mime_type || 'image/jpeg',
            fileSize: Number(row.file_size || 0),
            uploadedBy: userNames.get(String(row.uploaded_by)) || user.name || row.uploaded_by || 'Cluster Admin',
            uploadedRole: 'Cluster Admin',
            uploadedAt: row.uploaded_at,
            status: 'active',
            caption,
            photoType: photoType(caption, row.photo_type),
            deleteRequestStatus: pending?.status || null,
            deleteRequestId: pending?.id || null,
            deleteRequestReason: pending?.reason || null,
          };
        });
        return json({ success: true, photos }, 200, { ...headers, 'Cache-Control': 'no-store' });
      } catch (error) {
        console.error('Failed to load session photos:', error);
        return json({ success: false, error: 'Unable to load session photos. Please try again.' }, 503, headers);
      }
    }

    if (request.method === 'GET' && url.pathname === '/api/session-photos/day-statuses') {
      const user = await authenticatedUser(request, env);
      if (!user) return json({ success: false, error: 'Authentication required.' }, 401, headers);
      try {
        const year = await resolveWorkerAcademicYear(request, env);
        if (!year) return json({ success: false, error: 'No academic year is available.' }, 404, headers);
        const requestedCluster = String(url.searchParams.get('clusterId') || 'all');
        const clusterId = await resolveWorkerClusterId(env, user, year.id, requestedCluster);
        const photoFilters: Record<string, string> = {
          select: 'day_number,cluster_id',
          academic_year_id: `eq.${year.id}`,
          limit: '1000',
        };
        const submissionFilters: Record<string, string> = {
          select: 'cluster_id,day_number,status',
          academic_year_id: `eq.${year.id}`,
          limit: '1000',
        };
        if (clusterId) {
          photoFilters.cluster_id = `eq.${clusterId}`;
          submissionFilters.cluster_id = `eq.${clusterId}`;
        }
        const [setupRows, photoRows, submissionRows, clusterRows] = await Promise.all([
          supabaseRows(env, 'academic_setup', { select: 'day_number,session_name', academic_year_id: `eq.${year.id}`, order: 'day_number.asc', limit: '1000' }),
          supabaseRows(env, 'session_photos', photoFilters),
          supabaseRows(env, 'session_photo_submissions', submissionFilters),
          supabaseRows(env, 'clusters', { select: 'id,name', academic_year_id: `eq.${year.id}`, limit: '1000' }),
        ]);
        const configuredDays = setupRows.filter((row) => String(row.session_name || '').trim());
        const counts: Record<number, number> = {};
        const photoCountsByClusterDay = new Map<string, number>();
        photoRows.forEach((row) => {
          const day = Number(row.day_number);
          counts[day] = (counts[day] || 0) + 1;
          const key = `${row.cluster_id}:${day}`;
          photoCountsByClusterDay.set(key, (photoCountsByClusterDay.get(key) || 0) + 1);
        });
        const statusByDay = new Map<number, string>();
        submissionRows.forEach((row) => {
          const day = Number(row.day_number);
          if (!statusByDay.has(day)) statusByDay.set(day, String(row.status || 'DRAFT'));
        });
        const clustersById = new Map(clusterRows.map((row) => [String(row.id), String(row.name || row.id)]));
        const summaries = new Map<string, any>();
        submissionRows.forEach((row) => {
          const cluster = String(row.cluster_id);
          const dayNumber = Number(row.day_number);
          const summary = summaries.get(cluster) || {
            clusterId: cluster,
            clusterName: clustersById.get(cluster) || cluster,
            totalPhotos: 0,
            submittedDaysCount: 0,
            days: [],
          };
          const photoCount = photoCountsByClusterDay.get(`${cluster}:${dayNumber}`) || 0;
          summary.totalPhotos += photoCount;
          if (['Submitted', 'Approved'].includes(String(row.status))) summary.submittedDaysCount += 1;
          summary.days.push({ dayNumber, status: String(row.status || 'DRAFT').toUpperCase(), photoCount });
          summaries.set(cluster, summary);
        });
        return json({
          success: true,
          counts,
          statuses: configuredDays.map((row) => ({ day_number: Number(row.day_number), status: statusByDay.get(Number(row.day_number)) || 'DRAFT' })),
          clusterSummaries: [...summaries.values()],
        }, 200, headers);
      } catch (error) {
        console.error('Failed to load session photo day statuses:', error);
        return json({ success: false, error: 'Unable to load session photo day statuses.' }, 503, headers);
      }
    }

    if (request.method === 'GET' && url.pathname === '/api/session-photos/delete-requests') {
      const user = await authenticatedUser(request, env);
      if (!user) return json({ success: false, error: 'Authentication required.' }, 401, headers);
      try {
        const year = await resolveWorkerAcademicYear(request, env);
        if (!year) return json({ success: false, error: 'No academic year is available.' }, 404, headers);
        const requestedCluster = String(url.searchParams.get('clusterId') || 'all');
        const clusterId = await resolveWorkerClusterId(env, user, year.id, requestedCluster);
        const requestFilters: Record<string, string> = {
          select: 'id,photo_id,academic_year_id,cluster_id,requested_by,reason,status,reviewed_by,reviewed_at,created_at',
          academic_year_id: `eq.${year.id}`,
          order: 'created_at.desc',
          limit: '1000',
        };
        if (clusterId) requestFilters.cluster_id = `eq.${clusterId}`;
        const requestRows = await supabaseRows(env, 'session_photo_delete_requests', requestFilters);
        const photoIds = [...new Set(requestRows.map((row) => String(row.photo_id || '')).filter(Boolean))];
        const clusterIds = [...new Set(requestRows.map((row) => String(row.cluster_id || '')).filter(Boolean))];
        const userIds = [...new Set(requestRows.flatMap((row) => [String(row.requested_by || ''), String(row.reviewed_by || '')]).filter(Boolean))];
        const [photoRows, clusterRows, userRows] = await Promise.all([
          photoIds.length ? supabaseRows(env, 'session_photos', { select: 'id,day_number,original_filename,file_url,caption', id: `in.(${photoIds.join(',')})`, limit: '1000' }) : Promise.resolve([]),
          clusterIds.length ? supabaseRows(env, 'clusters', { select: 'id,name', id: `in.(${clusterIds.join(',')})`, limit: '1000' }) : Promise.resolve([]),
          userIds.length ? supabaseRows(env, 'users', { select: 'id,name', id: `in.(${userIds.join(',')})`, limit: '1000' }) : Promise.resolve([]),
        ]);
        const photosById = new Map(photoRows.map((row) => [String(row.id), row]));
        const clustersById = new Map(clusterRows.map((row) => [String(row.id), String(row.name || row.id)]));
        const usersById = new Map(userRows.map((row) => [String(row.id), String(row.name || '')]));
        const requests = requestRows.filter((row) => photosById.has(String(row.photo_id))).map((row) => {
          const photo = photosById.get(String(row.photo_id));
          const dayNumber = Number(photo?.day_number || 1);
          return {
            id: row.id,
            photoId: row.photo_id,
            clusterId: row.cluster_id,
            clusterName: clustersById.get(String(row.cluster_id)) || row.cluster_id,
            academicYearId: row.academic_year_id,
            dayNumber,
            dayName: `Day ${dayNumber}`,
            sessionName: photo?.caption || `Day ${dayNumber}`,
            fileName: photo?.original_filename || 'photo.jpg',
            fileUrl: photo?.file_url || `/api/session-photos/file/${row.photo_id}`,
            requestedBy: usersById.get(String(row.requested_by)) || row.requested_by || '',
            reason: row.reason,
            requestedDate: row.created_at,
            status: row.status,
            reviewedBy: usersById.get(String(row.reviewed_by)) || '',
            reviewedAt: row.reviewed_at,
          };
        });
        return json({ success: true, requests }, 200, headers);
      } catch (error) {
        console.error('Failed to load photo deletion requests:', error);
        return json({ success: false, error: 'Unable to load photo deletion requests.' }, 503, headers);
      }
    }

    const match = url.pathname.match(/^\/api\/supabase\/([a-z_]+)(?:\/([^/]+))?$/);
    if (match) {
      const [, table, id] = match;
      if (!allowedTables.has(table)) return json({ success: false, error: 'Invalid table.' }, 400, headers);
      const user = await authenticatedUser(request, env);
      if (!user?.id) return json({ success: false, error: 'Authentication required.' }, 401, headers);
      if (!isSuperAdmin(user)) return json({ success: false, error: 'Super Admin access required.' }, 403, headers);
      if (['auth_otps','password_reset_tokens','user_password_history'].includes(table)) {
        return json({ success: false, error: 'This system table is not available through generic data access.' }, 403, headers);
      }

      const supabaseUrl = `${env.SUPABASE_URL}/rest/v1/${table}`;

      if (request.method === 'GET') {
        const limit = Math.min(Number(url.searchParams.get('limit') || 100), 1000);
        const response = await fetch(`${supabaseUrl}?select=*&limit=${limit}`, { headers: supabaseHeaders(env) });
        const data = await response.json().catch(() => null) as any;
        if (!response.ok) return json({ success: false, error: 'Unable to read data.' }, 503, headers);
        const sanitized = table === 'users' && Array.isArray(data)
          ? data.map(({ password_hash: _passwordHash, ...row }) => row)
          : data;
        return json({ success: true, data: sanitized }, 200, headers);
      }

      if (request.method === 'POST') {
        const body = await request.text();
        const response = await fetch(supabaseUrl, {
          method: 'POST',
          headers: { ...supabaseHeaders(env), Prefer: 'return=representation' },
          body,
        });
        const data = await response.json().catch(() => null);
        return json({ success: response.ok, data }, response.ok ? 201 : 400, headers);
      }

      if (request.method === 'PUT' || request.method === 'PATCH') {
        if (!id) return json({ success: false, error: 'Record id is required.' }, 400, headers);
        const body = await request.text();
        const response = await fetch(`${supabaseUrl}?${primaryKeys[table]}=eq.${encodeURIComponent(id)}`, {
          method: 'PATCH',
          headers: { ...supabaseHeaders(env), Prefer: 'return=representation' },
          body,
        });
        const data = await response.json();
        return json({ success: response.ok, data }, response.ok ? 200 : 400, headers);
      }

      if (request.method === 'DELETE') {
        if (!id) return json({ success: false, error: 'Record id is required.' }, 400, headers);
        const primaryKey = primaryKeys[table] || 'id';
        const response = await fetch(`${supabaseUrl}?${primaryKey}=eq.${encodeURIComponent(id)}`, {
          method: 'DELETE',
          headers: { ...supabaseHeaders(env), Prefer: 'return=representation' },
        });
        const data = await response.json().catch(() => []);
        return json({ success: response.ok, data }, response.ok ? 200 : 400, headers);
      }
    }

    if (url.pathname === '/api/clusters' && request.method === 'POST') {
      const user = await authenticatedUser(request, env);
      if (!user) return json({ success: false, error: 'Authentication required.' }, 401, headers);
      if (user.role !== 'Super Admin') return json({ success: false, error: 'Only Super Admin can manage clusters.' }, 403, headers);

      const body = await request.json() as any;
      const name = String(body.name || '').trim();
      const district = String(body.district || name).trim();
      const collegeName = String(body.collegeName || '').trim();
      const spocName = String(body.spocName || body.adminName || '').trim();
      const spocMobile = String(body.spocMobile || body.adminPhone || '').replace(/\D/g, '').slice(-10);
      const adminEmail = String(body.adminEmail || '').trim().toLowerCase();
      if (!name || !district || !collegeName || !spocName || !/^\d{10}$/.test(spocMobile) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(adminEmail)) {
        return json({ success: false, error: 'Cluster name, district, college, SPOC name, valid 10-digit phone, and valid email are required.' }, 400, headers);
      }

      const clusterId = `cluster-${crypto.randomUUID()}`;
      const adminId = `usr-${crypto.randomUUID()}`;
      const temporaryPassword = crypto.randomUUID().replace(/-/g, '').slice(0, 16) + 'Aa1!';
      const passwordHash = await bcrypt.hash(temporaryPassword, 12);

      const clusterResponse = await fetch(`${env.SUPABASE_URL}/rest/v1/clusters`, {
        method: 'POST', headers: { ...supabaseHeaders(env), Prefer: 'return=representation' },
        body: JSON.stringify({ id: clusterId, name, district, state: 'Tamil Nadu', college_name: collegeName, spoc_name: spocName, spoc_mobile: `+91 ${spocMobile}`, status: 'Active', academic_year_id: body.academicYearId || null }),
      });
      const clusterData = await clusterResponse.json();
      if (!clusterResponse.ok) {
        console.error('Unable to create cluster in Supabase:', { status: clusterResponse.status, code: (clusterData as any)?.code || 'unknown' });
        return json({ success: false, error: 'Unable to create cluster in Supabase.' }, 400, headers);
      }

      const userResponse = await fetch(`${env.SUPABASE_URL}/rest/v1/users`, {
        method: 'POST', headers: { ...supabaseHeaders(env), Prefer: 'return=representation' },
        body: JSON.stringify({ id: adminId, name: spocName, email: adminEmail, password_hash: passwordHash, role: 'Cluster Admin', cluster_id: clusterId, phone: `+91 ${spocMobile}`, must_change_password: true, status: 'Active', password_created_at: new Date().toISOString() }),
      });
      if (!userResponse.ok) return json({ success: false, error: 'Cluster was created but the SPOC account could not be created.' }, 503, headers);

      await fetch(`${env.SUPABASE_URL}/rest/v1/clusters?id=eq.${encodeURIComponent(clusterId)}`, {
        method: 'PATCH', headers: supabaseHeaders(env), body: JSON.stringify({ admin_id: adminId }),
      });

      let emailSent = false;
      try {
        emailSent = await sendClusterCredentialsEmail(request, env, {
          to: adminEmail,
          spocName,
          clusterName: name,
          collegeName,
          temporaryPassword,
        });
      } catch (error) {
        console.error('Unable to deliver cluster credentials email:', error);
      }

      return json({ success: true, emailSent, temporaryPassword, loginEmail: adminEmail, clusterName: name, cluster: Array.isArray(clusterData) ? clusterData[0] : clusterData }, 201, headers);
    }

    const resendClusterCredentials = url.pathname.match(/^\/api\/clusters\/([^/]+)\/resend-credentials$/);
    if (resendClusterCredentials && request.method === 'POST') {
      const user = await authenticatedUser(request, env);
      if (!user) return json({ success: false, error: 'Authentication required.' }, 401, headers);
      if (user.role !== 'Super Admin') return json({ success: false, error: 'Only Super Admin can resend cluster credentials.' }, 403, headers);

      try {
        const academicYearId = String(url.searchParams.get('academicYearId') || '').trim();
        const clusterFilters: Record<string, string> = {
          select: 'id,name,district,college_name,admin_id,academic_year_id',
          id: `eq.${resendClusterCredentials[1]}`,
          limit: '1',
        };
        if (academicYearId) clusterFilters.academic_year_id = `eq.${academicYearId}`;
        const clusters = await supabaseRows(env, 'clusters', clusterFilters);
        const cluster = clusters[0];
        if (!cluster) return json({ success: false, error: 'Cluster not found in the selected academic year.' }, 404, headers);

        const userFilters: Record<string, string> = { select: 'id,name,email,status', limit: '1' };
        if (cluster.admin_id) userFilters.id = `eq.${cluster.admin_id}`;
        else userFilters.cluster_id = `eq.${cluster.id}`;
        const clusterUsers = await supabaseRows(env, 'users', userFilters);
        const clusterAdmin = clusterUsers[0];
        if (!clusterAdmin?.email) return json({ success: false, error: 'Cluster Admin account was not found.' }, 404, headers);

        const temporaryPassword = `${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}Aa1!`;
        const passwordHash = await bcrypt.hash(temporaryPassword, 12);
        const userUpdate = await fetch(`${env.SUPABASE_URL}/rest/v1/users?id=eq.${encodeURIComponent(clusterAdmin.id)}`, {
          method: 'PATCH',
          headers: { ...supabaseHeaders(env), Prefer: 'return=minimal' },
          body: JSON.stringify({
            password_hash: passwordHash,
            must_change_password: true,
            password_reset_at: new Date().toISOString(),
            password_created_at: new Date().toISOString(),
            status: 'Active',
            updated_at: new Date().toISOString(),
          }),
        });
        if (!userUpdate.ok) {
          console.error('Unable to reset cluster admin password in Supabase:', { status: userUpdate.status });
          return json({ success: false, error: 'Unable to reset cluster admin credentials.' }, 503, headers);
        }

        let emailSent = false;
        try {
          emailSent = await sendClusterCredentialsEmail(request, env, {
            to: String(clusterAdmin.email),
            spocName: String(clusterAdmin.name || 'Cluster Admin'),
            clusterName: String(cluster.name || cluster.id),
            collegeName: String(cluster.college_name || ''),
            temporaryPassword,
          });
        } catch (error) {
          console.error('Unable to resend cluster credentials email:', error);
        }
        return json({ success: true, emailSent, temporaryPassword, loginEmail: clusterAdmin.email, clusterName: cluster.name || cluster.id }, 200, headers);
      } catch (error) {
        console.error('Failed to reset cluster credentials:', error);
        return json({ success: false, error: 'Unable to reset cluster credentials.' }, 503, headers);
      }
    }

    const clusterUpdate = url.pathname.match(/^\/api\/clusters\/([^/]+)$/);
    if (clusterUpdate && request.method === 'PUT') {
      const user = await authenticatedUser(request, env);
      if (!user) return json({ success: false, error: 'Authentication required.' }, 401, headers);
      if (user.role !== 'Super Admin') return json({ success: false, error: 'Only Super Admin can update clusters.' }, 403, headers);

      const body = await request.json() as any;
      const name = String(body.name || '').trim();
      const district = String(body.district || name).trim();
      const collegeName = String(body.collegeName || '').trim();
      const spocName = String(body.spocName || body.adminName || '').trim();
      const spocMobile = String(body.spocMobile || body.adminPhone || '').replace(/\D/g, '').slice(-10);
      const adminEmail = String(body.adminEmail || '').trim().toLowerCase();
      const academicYearId = String(body.academicYearId || url.searchParams.get('academicYearId') || '').trim();
      if (!name || !district || !collegeName || !spocName || !/^\d{10}$/.test(spocMobile) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(adminEmail)) {
        return json({ success: false, error: 'Cluster name, district, college, SPOC name, valid 10-digit phone, and valid email are required.' }, 400, headers);
      }

      const clusterFilter = `id=eq.${encodeURIComponent(clusterUpdate[1])}${academicYearId ? `&academic_year_id=eq.${encodeURIComponent(academicYearId)}` : ''}`;
      const response = await fetch(`${env.SUPABASE_URL}/rest/v1/clusters?${clusterFilter}`, {
        method: 'PATCH',
        headers: { ...supabaseHeaders(env), Prefer: 'return=representation' },
        body: JSON.stringify({ name, district, college_name: collegeName, spoc_name: spocName, spoc_mobile: `+91 ${spocMobile}`, state: 'Tamil Nadu', updated_at: new Date().toISOString() }),
      });
      const rows = await response.json();
      if (!response.ok) {
        console.error('Unable to update cluster in Supabase:', { status: response.status, code: (rows as any)?.code || 'unknown' });
        return json({ success: false, error: 'Unable to update cluster in Supabase.' }, 400, headers);
      }
      const cluster = Array.isArray(rows) ? rows[0] : rows;
      if (cluster?.admin_id) {
        await fetch(`${env.SUPABASE_URL}/rest/v1/users?id=eq.${encodeURIComponent(cluster.admin_id)}`, {
          method: 'PATCH',
          headers: supabaseHeaders(env),
          body: JSON.stringify({ name: spocName, email: adminEmail, phone: `+91 ${spocMobile}`, updated_at: new Date().toISOString() }),
        });
      }
      return json({ success: true, data: cluster }, 200, headers);
    }

    if (url.pathname === '/api/admin/backups' && request.method === 'GET') {
      const user = await authenticatedUser(request, env);
      if (!user?.id) return json({ success: false, error: 'Authentication required.' }, 401, headers);
      if (!isSuperAdmin(user)) return json({ success: false, error: 'Super Admin access required.' }, 403, headers);
      const response = await fetch(`${env.SUPABASE_URL}/rest/v1/operational_backups?select=id,kind,created_at,created_by,counts,includes_uploads,status&order=created_at.desc&limit=200`, { headers: supabaseHeaders(env) });
      const data = await response.json().catch(() => null) as any;
      if (!response.ok) return json({ success: false, error: 'Unable to load backups. Apply migration 003 if operational backups are not provisioned.' }, 503, headers);
      return json({ success: true, backups: data }, 200, headers);
    }

    if (url.pathname === '/api/admin/backups' && request.method === 'POST') {
      const user = await authenticatedUser(request, env);
      if (!user?.id) return json({ success: false, error: 'Authentication required.' }, 401, headers);
      if (!isSuperAdmin(user)) return json({ success: false, error: 'Super Admin access required.' }, 403, headers);
      try {
        const result = await createWorkerSnapshot(env, 'manual', user.email);
        const { snapshot: _snapshot, ...backup } = result.backup || {};
        return json({ success: true, backup: { ...backup, id: result.id, counts: result.counts, status: 'READY' } }, 201, headers);
      } catch (error) {
        console.error('Unable to create Supabase backup:', error);
        return json({ success: false, error: error instanceof Error ? error.message : 'Unable to create backup.' }, 503, headers);
      }
    }

    const backupDownload = url.pathname.match(/^\/api\/admin\/backups\/([^/]+)\/download$/);
    if (backupDownload && request.method === 'GET') {
      const user = await authenticatedUser(request, env);
      if (!user?.id) return json({ success: false, error: 'Authentication required.' }, 401, headers);
      if (!isSuperAdmin(user)) return json({ success: false, error: 'Super Admin access required.' }, 403, headers);
      const backupId = backupDownload[1];
      if (!/^tqi-[a-zA-Z0-9-]{10,100}$/.test(backupId)) return json({ success: false, error: 'Invalid backup ID.' }, 400, headers);
      const response = await fetch(`${env.SUPABASE_URL}/rest/v1/operational_backups?id=eq.${encodeURIComponent(backupId)}&select=id,kind,created_at,created_by,counts,snapshot,status,includes_uploads&limit=1`, { headers: supabaseHeaders(env) });
      const rows = await response.json().catch(() => null) as any;
      if (!response.ok) return json({ success: false, error: 'Unable to download backup.' }, 503, headers);
      if (!Array.isArray(rows) || !rows.length) return json({ success: false, error: 'Backup not found.' }, 404, headers);
      const backup = rows[0];
      const exportSnapshot = backup.snapshot && typeof backup.snapshot === 'object' ? { ...backup.snapshot } : {};
      if (Array.isArray(exportSnapshot.users)) {
        exportSnapshot.users = exportSnapshot.users.map((row: any) => {
          const safeUser = { ...row };
          delete safeUser.password_hash;
          return safeUser;
        });
      }
      return new Response(JSON.stringify({ ...backup, snapshot: exportSnapshot }), {
        status: 200,
        headers: {
          ...headers,
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': `attachment; filename="${backupId}.json"`,
          'Cache-Control': 'no-store',
        },
      });
    }

    const backupRestore = url.pathname.match(/^\/api\/admin\/backups\/([^/]+)\/restore$/);
    if (backupRestore && request.method === 'POST') {
      const user = await authenticatedUser(request, env);
      if (!user?.id) return json({ success: false, error: 'Authentication required.' }, 401, headers);
      if (!isSuperAdmin(user)) return json({ success: false, error: 'Super Admin access required.' }, 403, headers);
      const body = await request.json().catch(() => ({})) as any;
      if (body.confirmation !== 'RESTORE') return json({ success: false, error: 'Type RESTORE to confirm this operation.' }, 400, headers);
      const backupId = backupRestore[1];
      if (!/^tqi-[a-zA-Z0-9-]{10,100}$/.test(backupId)) return json({ success: false, error: 'Invalid backup ID.' }, 400, headers);
      const backupResponse = await fetch(`${env.SUPABASE_URL}/rest/v1/operational_backups?id=eq.${encodeURIComponent(backupId)}&select=id,snapshot&limit=1`, { headers: supabaseHeaders(env) });
      const backupRows = await backupResponse.json().catch(() => null) as any;
      if (!backupResponse.ok) return json({ success: false, error: 'Unable to load the backup snapshot.' }, 503, headers);
      const snapshot = Array.isArray(backupRows) ? backupRows[0]?.snapshot : null;
      if (!snapshot || typeof snapshot !== 'object') return json({ success: false, error: 'Backup snapshot is empty or unavailable.' }, 409, headers);

      let safetyBackupId = '';
      try {
        const safetyBackup = await createWorkerSnapshot(env, 'pre-reset', user.email);
        safetyBackupId = safetyBackup.id;
        let restoredRows = 0;
        for (const table of workerSnapshotTables) {
          const records = Array.isArray(snapshot[table]) ? snapshot[table] as any[] : [];
          for (let offset = 0; offset < records.length; offset += 100) {
            const response = await fetch(`${env.SUPABASE_URL}/rest/v1/${table}`, {
              method: 'POST',
              headers: { ...supabaseHeaders(env), Prefer: 'resolution=merge-duplicates,return=minimal' },
              body: JSON.stringify(records.slice(offset, offset + 100)),
            });
            if (!response.ok) throw new Error(`Restore stopped while applying ${table}. Safety backup: ${safetyBackupId}.`);
            restoredRows += Math.min(100, records.length - offset);
          }
        }
        return json({
          success: true,
          safetyBackupId,
          restoredRows,
          message: 'Snapshot rows were merged into the current database. Records created after the snapshot were retained; this operation does not delete rows.',
        }, 200, headers);
      } catch (error) {
        console.error('Supabase backup merge restore failed:', error);
        return json({ success: false, error: error instanceof Error ? error.message : 'Restore failed.', safetyBackupId: safetyBackupId || null }, 503, headers);
      }
    }

    if (url.pathname === '/api/admin/data-reset/history' && request.method === 'GET') {
      const payload = await authenticatedUser(request, env);
      if (!payload?.id) return json({ success: false, error: 'Authentication required.' }, 401, headers);
      if (!isSuperAdmin(payload)) return json({ success: false, error: 'Super Admin access required.' }, 403, headers);
      const response = await fetch(`${env.SUPABASE_URL}/rest/v1/audit_logs?action=eq.RESET_DATA&select=*&order=created_at.desc&limit=200`, { headers: supabaseHeaders(env) });
      const data = await response.json().catch(() => null) as any;
      if (!response.ok) return json({ success: false, error: 'Unable to load reset history.' }, 503, headers);
      const history = (data as any[]).map((row) => {
        let details: any = {};
        try { details = JSON.parse(row.details || '{}'); } catch { details = {}; }
        return { id: row.id, resetId: row.record_id, adminId: row.user_id, adminName: row.user_name || 'Super Admin', createdAt: row.created_at, ...details };
      });
      return json({ success: true, history }, 200, headers);
    }

    if (url.pathname === '/api/admin/supabase-backup' && request.method === 'POST') {
      const user = await authenticatedUser(request, env);
      if (!user?.id) return json({ success: false, error: 'Authentication required.' }, 401, headers);
      if (!isSuperAdmin(user)) return json({ success: false, error: 'Super Admin access required.' }, 403, headers);
      try {
        const result = await createWorkerSnapshot(env, 'manual', user.email);
        return json({ success: true, snapshotId: result.id, snapshot: workerSnapshotTables, counts: result.counts }, 201, headers);
      } catch (error) {
        console.error('Unable to create Supabase snapshot:', error);
        return json({ success: false, error: error instanceof Error ? error.message : 'Unable to create snapshot backup.' }, 503, headers);
      }
    }

    return json({ success: false, error: 'Method not allowed.' }, 405, headers);
  },
};
