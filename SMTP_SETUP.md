# SMTP Setup

Gmail SMTP authentication was verified successfully and a test message was accepted for delivery to the authorized mailbox.

## Server variables
- `SMTP_HOST=smtp.gmail.com`
- `SMTP_PORT=587`
- `SMTP_USER`: Gmail account
- `SMTP_PASS`: Gmail app password, server-side only
- `SMTP_FROM`: approved sender address
- `SMTP_TEST_RECIPIENT`: authorized test recipient

OTP requests are sent directly from the Cloudflare Worker to this SMTP server over STARTTLS on port 587. The existing SMTP settings are stored as encrypted Worker secrets; credentials are never included in the frontend or Worker source. Cloudflare Email Sending and a separate sender subdomain are not required.

## Verification commands
```powershell
cd e:\TQI_ERP-main
npm --prefix backend run mail:verify
npm --prefix backend run mail:verify-otp
```

The OTP verification command sends a random six-digit sample code only to the explicitly configured test recipient. The test recipient is used only for explicit delivery tests. Remove or unset it after verification if the script will run routinely.

Rotate the exposed Gmail app password immediately before production. App passwords must never be placed in `VITE_*`, frontend files, public repository files, or browser-visible configuration.
