import { renderTqiEmail } from './emailLayout.js';

export function renderAccountSetupEmail({
  name,
  email,
  role,
  clusterName,
  loginUrl,
}: {
  name: string;
  email: string;
  role: string;
  clusterName?: string;
  loginUrl?: string;
}): { html: string; text: string } {
  const portalUrl = loginUrl || process.env.APP_URL || 'http://localhost:5173';
  const roleDisplay = role === 'SUPER_ADMIN' || role === 'Super Admin' ? 'Super Admin' : 'Cluster Admin';

  return renderTqiEmail({
    recipientName: name,
    title: 'Your TQI Account Is Ready',
    summary: 'Your account has been created. Sign in with OTP Login using this email address. After email verification, choose your own password.',
    details: [
      { label: 'Role', value: roleDisplay },
      { label: 'Cluster', value: clusterName || 'Your cluster' },
      { label: 'Login Email', value: email },
      { label: 'Sign-in Method', value: 'OTP Login' },
    ],
    actionLabel: 'Access TQI Portal',
    actionUrl: portalUrl,
    subtitle: 'SECURE ACCOUNT SETUP',
    footerText: 'For your security, no temporary password is included in this email.',
  });
}
