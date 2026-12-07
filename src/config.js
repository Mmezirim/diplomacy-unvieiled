'use strict';

const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');

// Load .env from the project folder (no extra package needed, works on any Node 18+).
// Values already set in the real environment win over the file.
const envFile = path.join(root, '.env');
let loadedEnvFile = false;
if (fs.existsSync(envFile)) {
  for (const raw of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    const key = line.slice(0, eq).replace(/^export\s+/, '').trim();
    let value = line.slice(eq + 1).trim();
    if (/^(["']).*\1$/.test(value)) value = value.slice(1, -1);
    else value = value.replace(/\s+#.*$/, '');
    if (!(key in process.env)) process.env[key] = value;
  }
  loadedEnvFile = true;
}

const env = process.env;
const isProd = env.NODE_ENV === 'production';

const bool = (value, fallback = false) =>
  value === undefined || value === '' ? fallback : /^(1|true|yes|on)$/i.test(value);

const int = (value, fallback) => {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
};

const port = int(env.PORT, 8000);
const price = Number(env.PRICE || 6);
const currency = (env.CURRENCY || 'USD').toUpperCase();
const flwSecret = (env.FLUTTERWAVE_SECRET_KEY || '').trim();
const flwHash = (env.FLUTTERWAVE_WEBHOOK_HASH || '').trim();
const supportEmail = (env.SUPPORT_EMAIL || 'support@example.com').trim();

// Local-only simulated checkout. Can never be switched on in production.
const mockPayments = !isProd && (bool(env.MOCK_PAYMENTS) || !flwSecret);

const problems = [];
if (!(price > 0)) problems.push('PRICE must be a positive number.');
if (isProd) {
  if (!flwSecret) problems.push('FLUTTERWAVE_SECRET_KEY is required in production.');
  if (!flwHash) problems.push('FLUTTERWAVE_WEBHOOK_HASH is required in production (it must match the Secret hash in your Flutterwave dashboard).');
  if (!env.SITE_URL) problems.push('SITE_URL is required in production (the payment return page and email links use it).');
  if (!env.SUPPORT_EMAIL) problems.push('SUPPORT_EMAIL is required in production (it is shown on the site and in emails).');
  if (!env.SMTP_HOST) problems.push('SMTP_HOST is required in production so receipts can be emailed.');
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    problems.push('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required in production.');
  }
}
if (problems.length) {
  throw new Error(`Configuration problem:\n - ${problems.join('\n - ')}`);
}

const smtpPort = int(env.SMTP_PORT, 587);

module.exports = {
  isProd,
  loadedEnvFile,
  root,
  port,
  siteName: 'Diplomacy Unveiled',
  siteUrl: (env.SITE_URL || `http://localhost:${port}`).replace(/\/+$/, ''),
  price,
  currency,
  amountSubunits: Math.round(price * 100),
  mockPayments,
  flutterwave: {
    secret: flwSecret,
    webhookHash: flwHash,
    apiBase: (env.FLUTTERWAVE_API_BASE || 'https://api.flutterwave.com/v3').replace(/\/+$/, ''),
  },
  supportEmail,
  adminNotifyEmail: (env.ADMIN_NOTIFY_EMAIL || '').trim(),
  mail: {
    from: env.MAIL_FROM || `Diplomacy Unveiled <${supportEmail}>`,
    smtp: env.SMTP_HOST
      ? {
          host: env.SMTP_HOST,
          port: smtpPort,
          secure: bool(env.SMTP_SECURE, smtpPort === 465),
          user: env.SMTP_USER || '',
          pass: env.SMTP_PASS || '',
        }
      : null,
    outboxDir: path.resolve(root, env.OUTBOX_DIR || 'data/outbox'),
  },
  supabase:
    env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY
      ? {
          url: env.SUPABASE_URL.trim(),
          serviceKey: env.SUPABASE_SERVICE_ROLE_KEY.trim(),
          bookBucket: env.SUPABASE_BOOK_BUCKET || 'books',
          bookObject: env.SUPABASE_BOOK_OBJECT || 'diplomacy-unveiled.pdf',
        }
      : null,
  // With Supabase configured the manuscript is read from Storage, unless BOOK_SOURCE=local.
  bookSource:
    env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY && (env.BOOK_SOURCE || 'storage') === 'storage'
      ? 'storage'
      : 'local',
  dataDir: path.resolve(root, env.DATA_DIR || 'data'),
  bookPath: path.resolve(root, env.BOOK_PDF_PATH || 'private/diplomacy-unveiled.pdf'),
  downloadLimit: int(env.DOWNLOAD_LIMIT, 5),
  linkDays: int(env.DOWNLOAD_LINK_DAYS, 30),
  resendCooldownSeconds: int(env.RESEND_COOLDOWN_SECONDS, 600),
  stampFooter: bool(env.STAMP_FOOTER, true),
  trustProxy: env.TRUST_PROXY
    ? /^\d+$/.test(env.TRUST_PROXY)
      ? Number(env.TRUST_PROXY)
      : env.TRUST_PROXY
    : isProd
      ? 1
      : false,
};
