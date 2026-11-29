import { randomInt } from 'crypto';
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import { sendLoginOtp } from '../authMailer.js';

const envPaths = [path.resolve(process.cwd(), '.env'), path.resolve(process.cwd(), '..', '.env')];
for (const envPath of envPaths) {
  if (fs.existsSync(envPath)) dotenv.config({ path: envPath, override: false, quiet: true });
}

const testRecipient = (process.env.SMTP_TEST_RECIPIENT || '').trim();
if (!testRecipient) {
  console.error('[SMTP] OTP test was not sent. Configure SMTP_TEST_RECIPIENT for an explicit test.');
  process.exitCode = 1;
} else {
  try {
    await sendLoginOtp({
      recipient: testRecipient,
      name: 'TQI SMTP verification',
      otp: String(randomInt(0, 1_000_000)).padStart(6, '0'),
      projectRoot: process.cwd(),
      expiryMinutes: 10,
    });
    console.info('[SMTP] OTP template accepted by SMTP for the configured test recipient. Check that mailbox and its spam folder.');
  } catch {
    console.error('[SMTP] OTP delivery test failed. Check the existing server SMTP configuration and mail-provider logs.');
    process.exitCode = 1;
  }
}
