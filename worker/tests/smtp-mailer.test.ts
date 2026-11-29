import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sendSmtpMessage, sendSmtpOtp, type SmtpConnect, type SmtpSocket } from '../src/smtpMailer';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function fakeSmtpConnect(finalDataCode = 250) {
  const plainCommands: string[] = [];
  const secureCommands: string[] = [];
  let closed = false;

  const createSocket = (secure: boolean): SmtpSocket => {
    let controller: ReadableStreamDefaultController<Uint8Array>;
    const readable = new ReadableStream<Uint8Array>({
      start(value) {
        controller = value;
        if (!secure) controller.enqueue(encoder.encode('220 smtp.test ESMTP ready\r\n'));
      },
    });
    const writable = new WritableStream<Uint8Array>({
      write(chunk) {
        const value = decoder.decode(chunk);
        (secure ? secureCommands : plainCommands).push(value);
        let response = '';
        if (value.startsWith('EHLO ')) response = '250-smtp.test\r\n250-STARTTLS\r\n250 AUTH LOGIN\r\n';
        else if (value === 'STARTTLS\r\n') response = '220 ready for TLS\r\n';
        else if (value === 'AUTH LOGIN\r\n') response = '334 VXNlcm5hbWU6\r\n';
        else if (value === 'dXNlckBleGFtcGxlLm9yZw==\r\n') response = '334 UGFzc3dvcmQ6\r\n';
        else if (value === 'c2VjcmV0LWFwcC1wYXNzd29yZA==\r\n') response = '235 2.7.0 Authentication successful\r\n';
        else if (value.startsWith('MAIL FROM:')) response = '250 sender ok\r\n';
        else if (value.startsWith('RCPT TO:')) response = '250 recipient ok\r\n';
        else if (value === 'DATA\r\n') response = '354 send message\r\n';
        else if (value.startsWith('From: ') && value.endsWith('\r\n.\r\n')) response = `${finalDataCode} ${finalDataCode === 250 ? 'queued' : 'recipient rejected'}\r\n`;
        else if (value === 'QUIT\r\n') response = '221 closing connection\r\n';
        else throw new Error('Unexpected SMTP command in test.');
        controller.enqueue(encoder.encode(response));
      },
    });

    return {
      readable,
      writable,
      opened: Promise.resolve({}),
      startTls: () => createSocket(true),
      close: async () => { closed = true; },
    };
  };

  const connect: SmtpConnect = (address, options) => {
    assert.deepEqual(address, { hostname: 'smtp.gmail.com', port: 587 });
    assert.deepEqual(options, { secureTransport: 'starttls' });
    return createSocket(false);
  };

  return { connect, plainCommands, secureCommands, wasClosed: () => closed };
}

const options = {
  host: 'smtp.gmail.com',
  port: 587,
  username: 'user@example.org',
  password: 'secret-app-password',
  from: 'sender@example.org',
  recipient: 'recipient@example.org',
  name: 'Test User',
  otp: '012345',
};

test('SMTP OTP uses STARTTLS, authenticates only after TLS, and waits for server acceptance', async () => {
  const smtp = fakeSmtpConnect();
  await sendSmtpOtp(options, smtp.connect);
  assert.deepEqual(smtp.plainCommands, ['EHLO tqi-erp\r\n', 'STARTTLS\r\n']);
  assert.ok(smtp.secureCommands.includes('AUTH LOGIN\r\n'));
  assert.ok(smtp.secureCommands.includes('MAIL FROM:<sender@example.org>\r\n'));
  assert.ok(smtp.secureCommands.includes('RCPT TO:<recipient@example.org>\r\n'));
  assert.ok(smtp.secureCommands.some((command) => command.startsWith('From: TQI Secure Access')));
  assert.ok(smtp.wasClosed());
});

test('SMTP OTP fails when the SMTP server rejects the message after DATA', async () => {
  const smtp = fakeSmtpConnect(550);
  await assert.rejects(sendSmtpOtp(options, smtp.connect), (error: any) => error.code === 'SMTP_RESPONSE_550');
  assert.ok(smtp.wasClosed());
});

test('SMTP account setup notice accepts the message without including a temporary password', async () => {
  const smtp = fakeSmtpConnect();
  await sendSmtpMessage({
    ...options,
    fromName: 'TQI Account Setup',
    subject: 'Set up your TQI account with OTP Login',
    text: 'Use OTP Login with your email and choose your own password.',
    html: '<p>Use OTP Login and choose your own password.</p>',
  }, smtp.connect);
  const data = smtp.secureCommands.find((command) => command.startsWith('From: TQI Account Setup')) || '';
  assert.ok(data);
  assert.equal(data.includes(options.password), false);
  assert.ok(smtp.wasClosed());
});
