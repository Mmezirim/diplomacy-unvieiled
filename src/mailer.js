'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const nodemailer = require('nodemailer');
const config = require('./config');

const smtp = config.mail.smtp;
const transport = smtp
  ? nodemailer.createTransport({
      host: smtp.host,
      port: smtp.port,
      secure: smtp.secure,
      auth: smtp.user ? { user: smtp.user, pass: smtp.pass } : undefined,
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
    })
  : null;

async function send({ to, subject, html, text, replyTo }) {
  if (transport) {
    const info = await transport.sendMail({ from: config.mail.from, to, subject, html, text, replyTo });
    return { mode: 'smtp', id: info.messageId };
  }

  if (config.isProd) throw new Error('SMTP is not configured.');

  // Local development: write the email to disk instead of sending it.
  await fs.mkdir(config.mail.outboxDir, { recursive: true });
  const safeTo = to.replace(/[^a-z0-9@._-]/gi, '_');
  const base = path.join(
    config.mail.outboxDir,
    `${Date.now()}-${crypto.randomBytes(3).toString('hex')}-${safeTo}`,
  );
  await fs.writeFile(`${base}.html`, html);
  await fs.writeFile(`${base}.txt`, `To: ${to}\nSubject: ${subject}\n\n${text}`);
  return { mode: 'outbox', file: `${base}.html` };
}

module.exports = { send };
