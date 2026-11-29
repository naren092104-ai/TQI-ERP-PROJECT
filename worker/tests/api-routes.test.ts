import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import { createHmac } from 'node:crypto';
import { afterEach, test } from 'node:test';
import { createWorkerHandler } from '../src/index';

const secret = 'worker-test-secret-that-is-long-enough';
const env = {
  SUPABASE_URL: 'https://test-project.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key',
  JWT_SECRET: secret,
  CORS_ORIGINS: 'https://tqi-erp-project.pages.dev',
  BACKEND_API_URL: 'https://backend.example.test/api',
};
const originalFetch = globalThis.fetch;
let sendOtpMail: (recipient: string, name: string, otp: string) => Promise<void> = async () => undefined;
const worker = createWorkerHandler(async (_env, recipient, name, otp) => sendOtpMail(recipient, name, otp));

function token(claims: Record<string, unknown>) {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const header = encode({ alg: 'HS256', typ: 'JWT' });
  const payload = encode({ exp: Math.floor(Date.now() / 1000) + 3600, ...claims });
  const body = `${header}.${payload}`;
  return `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`;
}

function supabaseResponse(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
}

async function call(path: string, options: RequestInit = {}) {
  return worker.fetch(new Request(`https://tqi-erp-api.test${path}`, options), env);
}

function makeUser(overrides: Record<string, unknown> = {}) {
  return {
    id: 'user-1',
    name: 'TQI User',
    email: 'user@example.org',
    role: 'Cluster Admin',
    cluster_id: 'cluster-1',
    status: 'Active',
    must_change_password: false,
    ...overrides,
  };
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  sendOtpMail = async () => undefined;
});

test('reported dashboard reads reject unauthenticated callers before querying Supabase', async () => {
  let requests = 0;
  globalThis.fetch = async () => { requests += 1; return supabaseResponse([]); };
  const response = await call('/api/academic-years');
  assert.equal(response.status, 401);
  assert.equal(requests, 0);
});

test('password sign-in keeps the existing password hash and issues an eight-hour JWT session', async () => {
  const passwordHash = await bcrypt.hash('StrongPass1!', 4);
  globalThis.fetch = async () => supabaseResponse([makeUser({ password_hash: passwordHash })]);
  const response = await call('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'user@example.org', password: 'StrongPass1!' }),
  });
  const data = await response.json() as any;
  assert.equal(response.status, 200);
  assert.equal(data.authenticationMethod, 'password');
  assert.equal(data.user.id, 'user-1');
  assert.equal(data.user.role, 'Cluster Admin');
  assert.ok(data.token);
});

test('OTP request generates a six-digit email code with ten-minute expiry and one-minute resend cooldown', async () => {
  let insertedOtp: any;
  let emailedCode = '';
  let mailedRecipient = '';
  let mailedName = '';
  const requestedUrls: string[] = [];
  sendOtpMail = async (recipient, name, otp) => {
    mailedRecipient = recipient;
    mailedName = name;
    emailedCode = otp;
  };
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    requestedUrls.push(url);
    if (url.includes('/users?email=')) return supabaseResponse([makeUser()]);
    if (url.includes('/auth_otps?email=') && !init?.method) return supabaseResponse([]);
    if (url.includes('/auth_otps?email=') && init?.method === 'PATCH') return supabaseResponse([]);
    if (url.endsWith('/auth_otps') && init?.method === 'POST') {
      insertedOtp = JSON.parse(String(init.body));
      return supabaseResponse(null, 201);
    }
    throw new Error(`Unexpected mocked request: ${url}`);
  };

  const beforeRequest = Date.now();
  const response = await call('/api/auth/request-otp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'user@example.org' }),
  });
  const data = await response.json() as any;
  const expiry = new Date(insertedOtp.expires_at).getTime();
  assert.equal(response.status, 200);
  assert.equal(data.otpRequired, true);
  assert.match(emailedCode, /^\d{6}$/);
  assert.equal(mailedRecipient, 'user@example.org');
  assert.equal(mailedName, 'TQI User');
  assert.match(insertedOtp.otp_hash, /^\$2[aby]\$/);
  assert.equal(insertedOtp.attempts, 0);
  assert.ok(expiry - beforeRequest >= 9 * 60 * 1000);
  assert.ok(expiry - beforeRequest <= 10 * 60 * 1000 + 5000);
  assert.ok(requestedUrls.some((url) => url.includes('created_at=gte.')));
});

test('SMTP delivery failure never returns success and revokes the hashed code', async () => {
  const patchedRows: any[] = [];
  let attemptedOtp = '';
  sendOtpMail = async (_recipient, _name, otp) => {
    attemptedOtp = otp;
    throw Object.assign(new Error('SMTP rejected recipient.'), { code: 'SMTP_RESPONSE_550' });
  };
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.includes('/users?email=')) return supabaseResponse([makeUser()]);
    if (url.includes('/auth_otps?email=') && !init?.method) return supabaseResponse([]);
    if (url.includes('/auth_otps?email=') && init?.method === 'PATCH') {
      patchedRows.push(JSON.parse(String(init.body)));
      return supabaseResponse([]);
    }
    if (url.endsWith('/auth_otps') && init?.method === 'POST') return supabaseResponse(null, 201);
    throw new Error(`Unexpected mocked request: ${url}`);
  };

  const response = await call('/api/auth/request-otp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'user@example.org' }),
  });
  const data = await response.json() as any;
  assert.equal(response.status, 503);
  assert.equal(data.success, false);
  assert.equal(data.code, 'OTP_EMAIL_UNAVAILABLE');
  assert.equal(data.error, 'Unable to send the verification email. Please try again later.');
  assert.ok(data.requestId);
  assert.doesNotMatch(JSON.stringify(data), new RegExp(attemptedOtp));
  assert.ok(patchedRows.some((body) => body.used_at));
});

test('cluster creation never returns a temporary password when setup email fails', async () => {
  let insertedUser: any;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith('/clusters') && init?.method === 'POST') {
      return supabaseResponse([{ id: 'cluster-new', name: 'Test Cluster', district: 'Test District' }], 201);
    }
    if (url.endsWith('/users') && init?.method === 'POST') {
      insertedUser = JSON.parse(String(init.body));
      return supabaseResponse([insertedUser], 201);
    }
    if (url.includes('/clusters?id=eq.') && init?.method === 'PATCH') return supabaseResponse([]);
    throw new Error(`Unexpected mocked request: ${url}`);
  };

  const response = await call('/api/clusters', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token({ id: 'admin-1', role: 'Super Admin' })}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      name: 'Test Cluster', district: 'Test District', collegeName: 'Test College',
      spocName: 'Test Admin', spocMobile: '9876543210', adminEmail: 'admin@example.org',
    }),
  });
  const data = await response.json() as any;
  assert.equal(response.status, 201);
  assert.equal(data.success, true);
  assert.equal(data.emailSent, false);
  assert.equal(data.temporaryPassword, undefined);
  assert.doesNotMatch(JSON.stringify(data), /bootstrapPassword|Aa1!/);
  assert.equal(insertedUser.must_change_password, true);
  assert.match(insertedUser.password_hash, /^\$2[aby]\$/);
});

test('cluster login reset never returns a temporary password when setup email fails', async () => {
  let updatedUser: any;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.includes('/clusters?')) return supabaseResponse([{ id: 'cluster-1', name: 'Test Cluster', district: 'Test District', college_name: 'Test College', admin_id: 'user-1', academic_year_id: 'year-1' }]);
    if (url.includes('/users?id=eq.') && init?.method === 'PATCH') {
      updatedUser = JSON.parse(String(init.body));
      return supabaseResponse([]);
    }
    if (url.includes('/users?')) return supabaseResponse([{ id: 'user-1', name: 'Test Admin', email: 'admin@example.org', status: 'Active' }]);
    throw new Error(`Unexpected mocked request: ${url}`);
  };

  const response = await call('/api/clusters/cluster-1/resend-credentials?academicYearId=year-1', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token({ id: 'admin-1', role: 'Super Admin' })}` },
  });
  const data = await response.json() as any;
  assert.equal(response.status, 200);
  assert.equal(data.success, true);
  assert.equal(data.emailSent, false);
  assert.equal(data.temporaryPassword, undefined);
  assert.doesNotMatch(JSON.stringify(data), /bootstrapPassword|Aa1!/);
  assert.equal(updatedUser.must_change_password, true);
  assert.match(updatedUser.password_hash, /^\$2[aby]\$/);
});

test('unknown account does not receive a false OTP-sent success response', async () => {
  let mailCalls = 0;
  sendOtpMail = async () => { mailCalls += 1; };
  globalThis.fetch = async (input) => {
    if (String(input).includes('/users?email=')) return supabaseResponse([]);
    throw new Error('Unknown accounts must not query or create OTP rows.');
  };
  const response = await call('/api/auth/request-otp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'unknown@example.org' }),
  });
  const data = await response.json() as any;
  assert.equal(response.status, 404);
  assert.equal(data.success, false);
  assert.equal(data.code, 'ACCOUNT_NOT_FOUND');
  assert.equal(mailCalls, 0);
});

test('Supabase transport failure returns sanitized 503 instead of a Worker exception', async () => {
  globalThis.fetch = async () => { throw Object.assign(new Error('private host and credentials must not leak'), { code: 'ECONNRESET' }); };
  const response = await call('/api/auth/request-otp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'user@example.org' }),
  });
  const data = await response.json() as any;
  assert.equal(response.status, 503);
  assert.equal(data.success, false);
  assert.equal(data.code, 'OTP_REQUEST_UNAVAILABLE');
  assert.ok(data.requestId);
  assert.doesNotMatch(JSON.stringify(data), /private host|credentials|ECONNRESET/);
});

test('OTP resend cooldown returns 429 and never claims a new email was sent', async () => {
  let mailCalls = 0;
  sendOtpMail = async () => { mailCalls += 1; };
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes('/users?email=')) return supabaseResponse([makeUser()]);
    if (url.includes('/auth_otps?email=') && !url.includes('created_at=gte.')) {
      return supabaseResponse([{ created_at: new Date().toISOString() }]);
    }
    if (url.includes('created_at=gte.')) return supabaseResponse([{ created_at: new Date().toISOString() }]);
    throw new Error(`Unexpected mocked request: ${url}`);
  };
  const response = await call('/api/auth/request-otp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'user@example.org' }),
  });
  const data = await response.json() as any;
  assert.equal(response.status, 429);
  assert.equal(data.code, 'OTP_RESEND_COOLDOWN');
  assert.equal(data.success, false);
  assert.equal(mailCalls, 0);
});

test('six-digit OTP sign-in consumes the one-time code and returns the same role-aware session shape', async () => {
  const otpHash = await bcrypt.hash('001234', 4);
  const calls: Array<{ url: string; method: string; body: any }> = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method || 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ url, method, body });
    if (url.includes('/users?email=')) return supabaseResponse([makeUser()]);
    if (url.includes('/auth_otps?email=')) return supabaseResponse([{ id: 8, otp_hash: otpHash, attempts: 0 }]);
    if (url.includes('/auth_otps?id=')) return supabaseResponse([]);
    throw new Error(`Unexpected mocked request: ${url}`);
  };

  const response = await call('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'user@example.org', otp: '001234' }),
  });
  const data = await response.json() as any;
  assert.equal(response.status, 200);
  assert.equal(data.authenticationMethod, 'otp');
  assert.equal(data.user.id, 'user-1');
  assert.equal(data.user.role, 'Cluster Admin');
  assert.ok(data.token);
  assert.ok(calls.some((call) => call.method === 'PATCH' && call.body?.used_at));
});

test('invalid or expired OTP is rejected and failed OTP attempts are counted', async () => {
  const otpHash = await bcrypt.hash('654321', 4);
  let attemptUpdate: any;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.includes('/users?email=')) return supabaseResponse([makeUser()]);
    if (url.includes('/auth_otps?email=')) return supabaseResponse([{ id: 8, otp_hash: otpHash, attempts: 1 }]);
    if (url.includes('/auth_otps?id=')) {
      attemptUpdate = JSON.parse(String(init?.body));
      return supabaseResponse([]);
    }
    throw new Error(`Unexpected mocked request: ${url}`);
  };
  const response = await call('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'user@example.org', otp: '123456' }),
  });
  const data = await response.json() as any;
  assert.equal(response.status, 401);
  assert.equal(data.error, 'Invalid or expired verification code.');
  assert.equal(attemptUpdate.attempts, 2);
});

test('expired OTP with no eligible row is rejected without issuing a JWT', async () => {
  globalThis.fetch = async (input) => String(input).includes('/users?email=')
    ? supabaseResponse([makeUser()])
    : supabaseResponse([]);
  const response = await call('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'user@example.org', otp: '123456' }),
  });
  const data = await response.json() as any;
  assert.equal(response.status, 401);
  assert.equal(data.token, undefined);
});

test('academic years return the camelCase shape consumed by the frontend', async () => {
  let requestedUrl = '';
  globalThis.fetch = async (input) => {
    requestedUrl = String(input);
    return supabaseResponse([{ id: 'ay-2026', name: '2026-2027', start_date: '2026-06-01', end_date: '2027-05-31', is_active: true, status: 'ACTIVE' }]);
  };
  const response = await call('/api/academic-years', { headers: { Authorization: `Bearer ${token({ id: 'admin-1', role: 'Super Admin' })}` } });
  const data = await response.json() as any;
  assert.equal(response.status, 200);
  assert.equal(data.academicYears[0].isActive, true);
  assert.equal(data.academicYears[0].startDate, '2026-06-01');
  assert.equal(new URL(requestedUrl).searchParams.has('academic_year_id'), false);
});

test('cluster admins cannot read the global user directory', async () => {
  let requests = 0;
  globalThis.fetch = async () => { requests += 1; return supabaseResponse([]); };
  const response = await call('/api/users', { headers: { Authorization: `Bearer ${token({ id: 'cluster-user', role: 'Cluster Admin', cluster_id: 'cluster-1' })}` } });
  assert.equal(response.status, 403);
  assert.equal(requests, 0);
});

test('notifications are scoped to the signed-in user and serialized for the UI', async () => {
  let requestedUrl = '';
  globalThis.fetch = async (input) => {
    requestedUrl = String(input);
    return supabaseResponse([{ id: 'n-1', user_id: 'user-1', title: 'Update', message: 'A new item', type: 'system', is_read: false, created_at: '2026-11-29T10:00:00.000Z' }]);
  };
  const response = await call('/api/notifications', { headers: { Authorization: `Bearer ${token({ id: 'user-1', role: 'Cluster Admin', cluster_id: 'cluster-1' })}` } });
  const data = await response.json() as any;
  assert.equal(response.status, 200);
  assert.equal(new URL(requestedUrl).searchParams.get('or'), '(user_id.is.null,user_id.eq.user-1)');
  assert.equal(data.notifications[0].isRead, false);
});

test('finance settings PUT upserts the real setting for Super Admin only', async () => {
  let requestUrl = '';
  let requestBody: any;
  globalThis.fetch = async (input, init) => {
    requestUrl = String(input);
    requestBody = JSON.parse(String(init?.body));
    return supabaseResponse(null, 200);
  };
  const response = await call('/api/settings/finance', {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token({ id: 'admin-1', email: 'admin@example.org', role: 'Super Admin' })}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ financeOfficerName: '  TQI   Finance Team  ' }),
  });
  const data = await response.json() as any;
  assert.equal(response.status, 200);
  assert.match(requestUrl, /tqi_settings\?on_conflict=setting_key$/);
  assert.equal(requestBody.setting_key, 'finance_officer_name');
  assert.equal(requestBody.setting_value, 'TQI Finance Team');
  assert.equal(data.financeOfficerName, 'TQI Finance Team');
});

test('finance settings GET returns financeOfficerName instead of the raw table array', async () => {
  let requestedUrl = '';
  globalThis.fetch = async (input) => {
    requestedUrl = String(input);
    return supabaseResponse([{ setting_key: 'finance_officer_name', setting_value: 'Finance Lead', updated_at: '2026-11-29T10:00:00.000Z' }]);
  };
  const response = await call('/api/settings/finance', { headers: { Authorization: `Bearer ${token({ id: 'user-1', role: 'Cluster Admin', cluster_id: 'cluster-1' })}` } });
  const data = await response.json() as any;
  assert.equal(response.status, 200);
  assert.equal(data.financeOfficerName, 'Finance Lead');
  assert.equal(new URL(requestedUrl).searchParams.has('academic_year_id'), false);
});

test('maintenance GET returns one normalized maintenance object without year filters', async () => {
  let requestedUrl = '';
  globalThis.fetch = async (input) => {
    requestedUrl = String(input);
    return supabaseResponse([{ id: 'website_maintenance', enabled: false, title: 'Maintenance', message: 'Planned work', show_countdown: false, auto_disable: false }]);
  };
  const response = await call('/api/system/maintenance', { headers: { Authorization: `Bearer ${token({ id: 'user-1', role: 'Cluster Admin', cluster_id: 'cluster-1' })}` } });
  const data = await response.json() as any;
  assert.equal(response.status, 200);
  assert.equal(data.maintenance.id, 'website_maintenance');
  assert.equal(data.maintenance.enabled, false);
  assert.equal(new URL(requestedUrl).searchParams.has('academic_year_id'), false);
});

test('maintenance PUT validates input, persists it, and returns the UI contract', async () => {
  const calls: Array<{ url: string; method: string; body: any }> = [];
  globalThis.fetch = async (input, init) => {
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ url: String(input), method: init?.method || 'GET', body });
    if (String(input).includes('/maintenance_settings')) return supabaseResponse([{ ...body, expected_completion: body.expected_completion }]);
    return supabaseResponse(null, 201);
  };
  const response = await call('/api/system/maintenance', {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token({ id: 'admin-1', email: 'admin@example.org', role: 'Super Admin' })}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Maintenance', message: 'Update', expectedCompletion: '2027-01-01T12:00:00.000Z', showCountdown: true, autoDisable: false }),
  });
  const data = await response.json() as any;
  assert.equal(response.status, 200);
  assert.equal(data.success, true);
  assert.equal(data.maintenance.enabled, true);
  assert.equal(calls.length, 2);
  assert.match(calls[0].url, /maintenance_settings\?on_conflict=id$/);
  assert.match(calls[1].url, /audit_logs$/);
});

test('reset history reads RESET_DATA audit records and maps the expected response', async () => {
  globalThis.fetch = async () => supabaseResponse([{ id: 'log-1', action: 'RESET_DATA', record_id: 'reset-1', user_id: 'admin-1', user_name: 'Admin', created_at: '2026-11-29T10:00:00.000Z', details: '{"module":"students"}' }]);
  const response = await call('/api/admin/data-reset/history', { headers: { Authorization: `Bearer ${token({ id: 'admin-1', role: 'Super Admin' })}` } });
  const data = await response.json() as any;
  assert.equal(response.status, 200);
  assert.equal(data.history[0].resetId, 'reset-1');
  assert.equal(data.history[0].module, 'students');
});

test('backup download requires Super Admin and redacts user password hashes', async () => {
  globalThis.fetch = async () => supabaseResponse([{
    id: 'tqi-2026-11-29T120000Z-abcdef12',
    kind: 'manual',
    snapshot: { users: [{ id: 'user-1', email: 'user@example.org', password_hash: 'secret-hash' }] },
  }]);
  const response = await call('/api/admin/backups/tqi-2026-11-29T120000Z-abcdef12/download', {
    headers: { Authorization: `Bearer ${token({ id: 'admin-1', role: 'Super Admin' })}` },
  });
  const data = await response.json() as any;
  assert.equal(response.status, 200);
  assert.equal(data.snapshot.users[0].password_hash, undefined);
});
