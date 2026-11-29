import { test, expect } from '@playwright/test';

test('forgot password requests a generic OTP and resets with the email code', async ({ page }) => {
  const resetRequest: { email?: string; otp?: string; newPassword?: string } = {};
  await page.route('**/api/auth/forgot-password', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, message: 'If an account exists for that email, a five-minute password reset code will be sent.' }),
    });
  });
  await page.route('**/api/auth/reset-password', async (route) => {
    Object.assign(resetRequest, route.request().postDataJSON());
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, confirmationEmailSent: true }),
    });
  });

  await page.goto('/');
  await page.getByRole('button', { name: 'Forgot?' }).click();
  await page.getByRole('dialog').getByLabel('Work email').fill('user@example.org');
  await page.getByRole('button', { name: 'Send code' }).click();
  await expect(page.getByLabel('6-digit verification code')).toBeVisible();
  await page.getByLabel('6-digit verification code').fill('123456');
  await page.getByLabel('New password', { exact: true }).fill('StrongPass1!');
  await page.getByLabel('Confirm new password').fill('StrongPass1!');
  await page.getByRole('button', { name: 'Reset password', exact: true }).click();

  await expect(page.getByText('Password reset complete')).toBeVisible();
  expect(resetRequest).toEqual({ email: 'user@example.org', otp: '123456', newPassword: 'StrongPass1!' });
});

test('OTP login sends a code, verifies it, and continues through existing session validation', async ({ page }) => {
  const payload = Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url');
  const token = `header.${payload}.signature`;
  const requests: string[] = [];

  await page.route('**/api/**', async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname.endsWith('/system/maintenance')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, maintenance: null }) });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: [] }) });
  });
  await page.route('**/api/auth/request-otp', async (route) => {
    requests.push('request-otp');
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, otpRequired: true, expiresInSeconds: 600 }) });
  });
  await page.route('**/api/auth/login', async (route) => {
    requests.push('login-otp');
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        token,
        user: { id: 'cluster-user', name: 'Cluster User', email: 'user@example.org', role: 'Cluster Admin', clusterId: 'dharmapuri-ksr', clusterName: 'Dharmapuri', mustChangePassword: false },
      }),
    });
  });
  await page.route('**/api/auth/me', async (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      success: true,
      user: { id: 'cluster-user', name: 'Cluster User', email: 'user@example.org', role: 'Cluster Admin', clusterId: 'dharmapuri-ksr', clusterName: 'Dharmapuri', mustChangePassword: false },
    }),
  }));

  await page.goto('/');
  await expect(page.getByRole('tab', { name: 'Password Login' })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'OTP Login' })).toBeVisible();
  await page.getByRole('tab', { name: 'OTP Login' }).click();
  await expect(page.getByRole('heading', { name: 'Welcome to TQI ERP' })).toBeVisible();
  await expect(page.getByLabel('OTP digit 1')).toHaveCount(0);
  await page.locator('#login-email').fill('user@example.org');
  await page.getByRole('button', { name: 'Send OTP' }).click();
  await expect(page.getByRole('heading', { name: 'OTP Sent Successfully!' })).toBeVisible();
  await expect(page.getByRole('status')).toContainText('registered email');
  await expect(page.getByText('Valid for 10:00')).toBeVisible();
  await expect(page.getByRole('button', { name: /Resend OTP in/ })).toBeDisabled();
  await expect(page.getByLabel('OTP digit 1')).toHaveCount(0);
  await page.getByRole('button', { name: 'Continue to Verify OTP' }).click();
  await expect(page.getByRole('heading', { name: 'Verify OTP' })).toBeVisible();
  await expect(page.getByRole('timer')).toBeVisible();
  await expect(page.getByRole('textbox', { name: /OTP digit/ })).toHaveCount(6);
  for (const [index, digit] of '123456'.split('').entries()) {
    await page.getByLabel(`OTP digit ${index + 1}`).fill(digit);
  }
  await page.getByRole('button', { name: 'Verify & Sign In' }).click();

  await expect(page.getByText('Sign Out', { exact: true })).toBeVisible();
  expect(requests).toEqual(['request-otp', 'login-otp']);
});

test('OTP email failure stays on the email step and does not claim delivery', async ({ page }) => {
  await page.route('**/api/auth/request-otp', async (route) => route.fulfill({
    status: 503,
    contentType: 'application/json',
    body: JSON.stringify({ success: false, code: 'OTP_EMAIL_UNAVAILABLE', requestId: 'request-safe-id', error: 'The sign-in email sender is not verified yet. Please contact the administrator.' }),
  }));

  await page.goto('/');
  await page.getByRole('tab', { name: 'OTP Login' }).click();
  await page.locator('#login-email').fill('user@example.org');
  await page.getByRole('button', { name: 'Send OTP' }).click();
  await expect(page.getByRole('alert')).toContainText('sender is not verified');
  await expect(page.getByRole('heading', { name: 'Welcome to TQI ERP' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'OTP Sent Successfully!' })).toHaveCount(0);
  await expect(page.getByLabel('OTP digit 1')).toHaveCount(0);
});

test('expired OTP disables verification and requires a newly sent code', async ({ page }) => {
  await page.route('**/api/auth/request-otp', async (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ success: true, otpRequired: true, expiresInSeconds: 1 }),
  }));
  await page.goto('/');
  await page.getByRole('tab', { name: 'OTP Login' }).click();
  await page.locator('#login-email').fill('user@example.org');
  await page.getByRole('button', { name: 'Send OTP' }).click();
  await page.getByRole('button', { name: 'Continue to Verify OTP' }).click();
  await expect(page.getByRole('alert')).toContainText('code expired');
  await expect(page.getByRole('button', { name: 'Verify & Sign In' })).toBeDisabled();
});
