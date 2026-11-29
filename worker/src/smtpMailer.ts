export interface SmtpSocket {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
  opened: Promise<unknown>;
  startTls(): SmtpSocket;
  close(): Promise<void> | void;
}

export type SmtpConnect = (
  address: { hostname: string; port: number },
  options: { secureTransport: 'starttls' },
) => SmtpSocket;

export interface SmtpMessageOptions {
  host: string;
  port: number;
  username: string;
  password: string;
  from: string;
  recipient: string;
  fromName: string;
  subject: string;
  text: string;
  html: string;
}

export interface SmtpOtpOptions extends Omit<SmtpMessageOptions, 'fromName' | 'subject' | 'text' | 'html'> {
  name: string;
  otp: string;
}

const encoder = new TextEncoder();
const safeSmtpError = (code: string) => Object.assign(new Error('SMTP delivery failed.'), { code });

const encodeBase64 = (value: string) => {
  const bytes = encoder.encode(value);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
};

const base64Lines = (value: string) => encodeBase64(value).match(/.{1,76}/g)?.join('\r\n') || '';
const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (character) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[character] || character));

class SmtpSession {
  private socket: SmtpSocket;
  private reader: ReadableStreamDefaultReader<Uint8Array>;
  private writer: WritableStreamDefaultWriter<Uint8Array>;
  private readonly decoder = new TextDecoder();
  private pending = '';

  constructor(socket: SmtpSocket) {
    this.socket = socket;
    this.reader = socket.readable.getReader();
    this.writer = socket.writable.getWriter();
  }

  async readLine(): Promise<string> {
    while (true) {
      const end = this.pending.indexOf('\r\n');
      if (end >= 0) {
        const line = this.pending.slice(0, end);
        this.pending = this.pending.slice(end + 2);
        return line;
      }

      const { value, done } = await this.reader.read();
      if (done) throw safeSmtpError('SMTP_CONNECTION_CLOSED');
      this.pending += this.decoder.decode(value, { stream: true });
      if (this.pending.length > 16_384) throw safeSmtpError('SMTP_RESPONSE_TOO_LARGE');
    }
  }

  async readResponse(): Promise<{ code: number; lines: string[] }> {
    const first = await this.readLine();
    const match = /^(\d{3})([ -])/.exec(first);
    if (!match) throw safeSmtpError('SMTP_INVALID_RESPONSE');
    const code = Number(match[1]);
    const lines = [first];
    let line = first;
    while (line[3] === '-') {
      line = await this.readLine();
      if (!line.startsWith(String(code))) throw safeSmtpError('SMTP_INVALID_RESPONSE');
      lines.push(line);
      if (lines.length > 50) throw safeSmtpError('SMTP_RESPONSE_TOO_LARGE');
    }
    return { code, lines };
  }

  async expect(expected: number | number[]): Promise<void> {
    const result = await this.readResponse();
    const accepted = Array.isArray(expected) ? expected : [expected];
    if (!accepted.includes(result.code)) throw safeSmtpError(`SMTP_RESPONSE_${result.code}`);
  }

  async command(value: string, expected: number | number[]): Promise<void> {
    await this.writer.write(encoder.encode(`${value}\r\n`));
    await this.expect(expected);
  }

  async writeData(value: string): Promise<void> {
    const normalized = value.replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..');
    await this.writer.write(encoder.encode(`${normalized}\r\n.\r\n`));
    await this.expect(250);
  }

  upgradeToTls(): void {
    this.reader.releaseLock();
    this.writer.releaseLock();
    this.socket = this.socket.startTls();
    this.reader = this.socket.readable.getReader();
    this.writer = this.socket.writable.getWriter();
    this.pending = '';
  }

  async close(): Promise<void> {
    try { this.reader.releaseLock(); } catch { /* Already released during TLS upgrade. */ }
    try { this.writer.releaseLock(); } catch { /* Already released during TLS upgrade. */ }
    await this.socket.close();
  }
}

const emailIsValid = (value: string) => /^[^\s@<>\r\n]+@[^\s@<>\r\n]+\.[^\s@<>\r\n]+$/.test(value);

export async function sendSmtpMessage(options: SmtpMessageOptions, connect: SmtpConnect): Promise<void> {
  if (!Number.isInteger(options.port) || options.port !== 587) throw safeSmtpError('SMTP_PORT_UNSUPPORTED');
  if (!emailIsValid(options.username) || !emailIsValid(options.from) || !emailIsValid(options.recipient)) {
    throw safeSmtpError('SMTP_ADDRESS_INVALID');
  }
  if (!options.host || !options.password || /[\r\n]/.test(options.fromName) || /[\r\n]/.test(options.subject)) {
    throw safeSmtpError('SMTP_CONFIGURATION_INVALID');
  }

  const socket = connect({ hostname: options.host, port: options.port }, { secureTransport: 'starttls' });
  const session = new SmtpSession(socket);
  try {
    await socket.opened;
    await session.expect(220);
    await session.command('EHLO tqi-erp', 250);
    await session.command('STARTTLS', 220);
    session.upgradeToTls();
    await session.command('EHLO tqi-erp', 250);
    await session.command('AUTH LOGIN', 334);
    await session.command(encodeBase64(options.username), 334);
    await session.command(encodeBase64(options.password), 235);
    await session.command(`MAIL FROM:<${options.from}>`, 250);
    await session.command(`RCPT TO:<${options.recipient}>`, [250, 251]);
    await session.command('DATA', 354);

    const boundary = `tqi-${crypto.randomUUID()}`;
    const message = [
      `From: ${options.fromName} <${options.from}>`,
      `To: ${options.recipient}`,
      `Subject: ${options.subject}`,
      `Date: ${new Date().toUTCString()}`,
      `Message-ID: <${crypto.randomUUID()}@tqi-erp>`,
      'MIME-Version: 1.0',
      `Content-Type: multipart/alternative; boundary="${boundary}"`,
      '',
      `--${boundary}`,
      'Content-Type: text/plain; charset=UTF-8',
      'Content-Transfer-Encoding: base64',
      '',
      base64Lines(options.text),
      `--${boundary}`,
      'Content-Type: text/html; charset=UTF-8',
      'Content-Transfer-Encoding: base64',
      '',
      base64Lines(options.html),
      `--${boundary}--`,
    ].join('\r\n');
    await session.writeData(message);
    await session.command('QUIT', 221);
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code) throw error;
    throw safeSmtpError('SMTP_CONNECTION_FAILED');
  } finally {
    await session.close().catch(() => undefined);
  }
}

export async function sendSmtpOtp(options: SmtpOtpOptions, connect: SmtpConnect): Promise<void> {
  if (!/^\d{6}$/.test(options.otp)) throw safeSmtpError('SMTP_CONFIGURATION_INVALID');
  const safeName = escapeHtml(options.name || 'TQI user');
  const text = `Hello ${options.name || 'TQI user'},\n\nYour Talent Quest for India sign-in code is ${options.otp}. It expires in 10 minutes. If you did not request this code, you can ignore this email.`;
  const html = `<!doctype html><html><body style="margin:0;background:#f3f6fb;font-family:Arial,sans-serif;color:#14213d"><main style="max-width:520px;margin:32px auto;padding:32px;background:#fff;border:1px solid #e4e9f2;border-radius:16px"><p style="margin:0 0 8px;color:#2948cc;font-weight:700;letter-spacing:.08em">TALENT QUEST FOR INDIA</p><h1 style="font-size:22px;margin:0 0 16px">Your sign-in code</h1><p>Hello ${safeName}, use this one-time code to sign in:</p><p style="margin:24px 0;padding:16px;text-align:center;border-radius:12px;background:#f1f5ff;color:#1838c8;font-size:32px;font-weight:700;letter-spacing:.4em">${options.otp}</p><p>This code expires in <strong>10 minutes</strong>. If you did not request it, ignore this email.</p></main></body></html>`;
  await sendSmtpMessage({
    ...options,
    fromName: 'TQI Secure Access',
    subject: 'Your TQI sign-in verification code',
    text,
    html,
  }, connect);
}
