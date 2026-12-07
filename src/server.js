'use strict';

const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const express = require('express');

const config = require('./config');
const store = require('./store');
const flutterwave = require('./flutterwave');
const book = require('./book');
const { fulfil, resend, retryUnsent } = require('./fulfil');
const { esc, money, newReference, maskEmail } = require('./util');

const app = express();
app.disable('x-powered-by');
if (config.trustProxy) app.set('trust proxy', config.trustProxy);

// Express 4 does not catch rejected promises, so async routes go through this.
const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/* ---------- pages ---------- */

const priceFull = money(config.price);
const tokens = {
  SITE_NAME: config.siteName,
  SITE_URL: config.siteUrl,
  PRICE_FULL: priceFull,
  PRICE_SHORT: priceFull.replace(/\.00$/, ''),
  PRICE_NUM: config.price.toFixed(2),
  CURRENCY: config.currency,
  SUPPORT_EMAIL: config.supportEmail,
  DOWNLOAD_LIMIT: String(config.downloadLimit),
  LINK_DAYS: String(config.linkDays),
  YEAR: String(new Date().getFullYear()),
};

const templates = {};
for (const file of fs.readdirSync(path.join(config.root, 'views'))) {
  templates[file] = fs.readFileSync(path.join(config.root, 'views', file), 'utf8');
}

function render(name, extra = {}) {
  const values = { ...tokens, ...extra };
  return templates[name].replace(/\{\{(\w+)\}\}/g, (match, key) =>
    key in values ? esc(values[key]) : match,
  );
}

function messagePage(res, status, title, body) {
  res.status(status).type('html').send(render('message.html', { MESSAGE_TITLE: title, MESSAGE_BODY: body }));
}

/* ---------- middleware ---------- */

app.use((req, res, next) => {
  res.set({
    'Content-Security-Policy':
      "default-src 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; " +
      "font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; " +
      "form-action 'self'; frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  });
  if (config.isProd) res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
});

function limiter({ windowMs, max }) {
  const hits = new Map();
  setInterval(() => {
    const now = Date.now();
    for (const [key, hit] of hits) if (hit.reset < now) hits.delete(key);
  }, windowMs).unref();

  return (req, res, next) => {
    const now = Date.now();
    let hit = hits.get(req.ip);
    if (!hit || hit.reset < now) {
      hit = { count: 0, reset: now + windowMs };
      hits.set(req.ip, hit);
    }
    hit.count += 1;
    if (hit.count > max) {
      return res.status(429).json({ error: 'Too many attempts. Please wait a few minutes and try again.' });
    }
    next();
  };
}

const checkoutLimit = limiter({ windowMs: 10 * 60_000, max: 12 });
const verifyLimit = limiter({ windowMs: 10 * 60_000, max: 120 });
const resendLimit = limiter({ windowMs: 60 * 60_000, max: 8 });

/* ---------- payment helpers ---------- */

// Asks the payment provider (never the browser) whether this order was paid.
async function confirmPayment(order) {
  if (config.mockPayments) {
    if (order.mockOutcome === 'success') return { state: 'paid', channel: 'mock', providerId: null };
    if (order.mockOutcome === 'failed') return { state: 'failed' };
    return { state: 'pending' };
  }

  let tx;
  try {
    tx = await flutterwave.verifyByReference(order.reference);
  } catch (err) {
    // Flutterwave answers 400/404 when no payment has been attempted for this reference yet.
    if (err.status === 400 || err.status === 404) return { state: 'pending' };
    throw err;
  }

  if (!tx || tx.tx_ref !== order.reference) return { state: 'pending' };

  switch (String(tx.status).toLowerCase()) {
    case 'successful':
    case 'completed':
      if (Number(tx.amount) !== Number(order.amount) || String(tx.currency).toUpperCase() !== order.currency) {
        console.error(
          `Amount mismatch for ${order.reference}: expected ${order.amount} ${order.currency}, got ${tx.amount} ${tx.currency}`,
        );
        return { state: 'failed' };
      }
      return { state: 'paid', channel: tx.payment_type || null, providerId: tx.id || null };
    case 'failed':
    case 'cancelled':
      return { state: 'failed' };
    default:
      return { state: 'pending' };
  }
}

async function settle(order) {
  if (order.status !== 'paid') {
    const result = await confirmPayment(order);
    if (result.state !== 'paid') return null;
    await store.markPaid(order.reference, result);
  }
  return fulfil(order.reference);
}

function paidView(order) {
  return {
    state: 'paid',
    receiptNo: order.receiptNo,
    amount: money(order.amount, order.currency),
    emailMasked: maskEmail(order.email),
    emailed: Boolean(order.emailedAt),
    downloadUrl: `/download/${order.downloadToken}`,
    downloadsLeft: order.downloadsLeft,
  };
}

/* ---------- webhook (needs the raw body, so it is registered before JSON parsing) ---------- */

const safeEqual = (a, b) => {
  const x = Buffer.from(String(a), 'utf8');
  const y = Buffer.from(String(b), 'utf8');
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

app.post('/api/webhook/flutterwave', express.raw({ type: '*/*', limit: '1mb' }), (req, res) => {
  const secretHash = config.flutterwave.webhookHash;
  if (!secretHash) return res.sendStatus(404);

  // Flutterwave sends the "Secret hash" you set in the dashboard in the verif-hash header.
  // Newer accounts may send an HMAC-SHA256 (base64) of the body in flutterwave-signature instead.
  const plain = req.get('verif-hash');
  const signed = req.get('flutterwave-signature');
  const hmac = crypto.createHmac('sha256', secretHash).update(req.body).digest('base64');
  const ok = (plain && safeEqual(plain, secretHash)) || (signed && safeEqual(signed, hmac));
  if (!ok) return res.sendStatus(401);

  // Acknowledge straight away: Flutterwave only accepts a 200 and retries otherwise.
  // The payment itself is never taken from this message; settle() asks Flutterwave directly.
  res.sendStatus(200);

  (async () => {
    const event = JSON.parse(req.body.toString('utf8'));
    if (event.event !== 'charge.completed') return;
    const order = await store.get(event.data && event.data.tx_ref);
    if (order) await settle(order);
  })().catch((err) => console.error(`Webhook handling failed: ${err.message}`));
});

app.use(express.json({ limit: '10kb' }));
app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

/* ---------- API ---------- */

const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]{2,}$/;
const cleanName = (value) =>
  String(value || '')
    .replace(/<[^>]*>/g, '')
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

app.post('/api/checkout', checkoutLimit, ah(async (req, res) => {
  const body = req.body || {};
  const name = cleanName(body.name);
  const email = String(body.email || '').trim().toLowerCase();

  if (name.length < 2 || name.length > 80) {
    return res.status(400).json({ error: 'Enter your full name, between 2 and 80 characters.', field: 'name' });
  }
  if (email.length > 254 || !EMAIL_RE.test(email)) {
    return res.status(400).json({ error: 'Enter a valid email address.', field: 'email' });
  }

  const reference = newReference();
  await store.create({
    reference,
    name,
    email,
    amount: config.price,
    amountSubunits: config.amountSubunits,
    currency: config.currency,
    status: 'pending',
    createdAt: Date.now(),
  });

  if (config.mockPayments) return res.json({ url: `/mock-pay?reference=${reference}` });

  try {
    const payment = await flutterwave.initialize({
      reference,
      amount: config.price,
      currency: config.currency,
      email,
      name,
      redirectUrl: `${config.siteUrl}/thanks`,
      title: config.siteName,
      description: 'Ebook, personal licence',
      meta: { product: 'diplomacy-unveiled' },
    });
    if (!payment || !payment.link) throw new Error('No payment link returned');
    return res.json({ url: payment.link });
  } catch (err) {
    console.error(`Could not start payment ${reference}: ${err.message}`);
    return res.status(502).json({ error: 'We could not open the payment page. Please try again in a moment.' });
  }
}));

app.post('/api/verify', verifyLimit, ah(async (req, res) => {
  const order = await store.get(String((req.body || {}).reference || ''));
  if (!order) return res.status(404).json({ state: 'unknown' });

  if (order.status !== 'paid') {
    let result;
    try {
      result = await confirmPayment(order);
    } catch (err) {
      console.error(`Verify failed for ${order.reference}: ${err.message}`);
      return res.status(502).json({ state: 'error' });
    }
    if (result.state !== 'paid') return res.json({ state: result.state });
    await store.markPaid(order.reference, result);
  }

  try {
    return res.json(paidView(await fulfil(order.reference)));
  } catch (err) {
    console.error(`Fulfilment pending for ${order.reference}: ${err.message}`);
    const paid = await store.get(order.reference);
    return res.json({ state: 'paid_delayed', receiptNo: paid.receiptNo, emailMasked: maskEmail(paid.email) });
  }
}));

app.post('/api/resend', resendLimit, ah(async (req, res) => {
  const body = req.body || {};

  if (body.reference) {
    const result = await resend(String(body.reference));
    if (result.reason === 'cooldown') {
      const minutes = Math.max(1, Math.ceil(result.waitSeconds / 60));
      return res.status(429).json({
        error: `We sent it a moment ago. You can ask again in about ${minutes} minute${minutes === 1 ? '' : 's'}.`,
      });
    }
    if (!result.ok) return res.status(400).json({ error: 'We could not send the email just now. Please try again shortly.' });
    return res.json({ ok: true });
  }

  // By email: always the same answer, so this cannot be used to discover who has bought.
  const email = String(body.email || '').trim().toLowerCase();
  if (email.length > 254 || !EMAIL_RE.test(email)) {
    return res.status(400).json({ error: 'Enter a valid email address.' });
  }
  res.json({ ok: true });
  const order = await store.latestPaidByEmail(email);
  if (order) resend(order.reference).catch((err) => console.error(`Resend failed: ${err.message}`));
}));

if (config.mockPayments) {
  app.post('/api/mock/pay', ah(async (req, res) => {
    const { reference, outcome } = req.body || {};
    const order = await store.get(String(reference || ''));
    if (!order) return res.status(404).json({ error: 'Unknown reference.' });
    await store.update(order.reference, { mockOutcome: outcome === 'failed' ? 'failed' : 'success' });
    res.json({ redirect: `/thanks?reference=${order.reference}` });
  }));
  app.get('/mock-pay', (req, res) => res.type('html').send(render('mock-pay.html')));
}

/* ---------- download ---------- */

app.get('/download/:token', ah(async (req, res) => {
  const claim = await store.claimDownload(req.params.token);

  if (claim.outcome === 'invalid') {
    return messagePage(res, 404, 'That download link is not valid', `Check that you copied the whole link from your receipt email. If you still cannot open it, write to ${config.supportEmail} and we will help.`);
  }
  if (claim.outcome === 'expired') {
    return messagePage(res, 410, 'This download link has expired', `Links work for ${config.linkDays} days. Write to ${config.supportEmail} and we will send a fresh one.`);
  }
  if (claim.outcome === 'exhausted') {
    return messagePage(res, 410, 'This link has reached its download limit', `Each purchase includes ${config.downloadLimit} downloads. Write to ${config.supportEmail} and we will help.`);
  }

  const { order } = claim;
  try {
    const pdf = await book.personalisedCopy(order);
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': 'attachment; filename="Diplomacy-Unveiled.pdf"',
      'Content-Length': pdf.length,
      'Cache-Control': 'private, no-store',
      'X-Robots-Tag': 'noindex',
    });
    res.send(pdf);
  } catch (err) {
    console.error(`Could not prepare download for ${order.reference}: ${err.message}`);
    await store.restoreDownload(order.reference);
    messagePage(res, 500, 'We could not prepare your copy', `That attempt did not count against your downloads. Please try again, or write to ${config.supportEmail}.`);
  }
}));

/* ---------- site ---------- */

app.get('/', (req, res) => res.type('html').send(render('index.html')));
app.get('/thanks', (req, res) => res.type('html').send(render('thanks.html')));
app.get('/terms', (req, res) => res.type('html').send(render('terms.html')));
app.get('/healthz', (req, res) => res.json({ ok: true }));
app.get('/robots.txt', (req, res) =>
  res.type('text').send('User-agent: *\nAllow: /\nDisallow: /thanks\nDisallow: /download/\nDisallow: /api/\n'),
);

app.use(express.static(path.join(config.root, 'public'), { index: false, maxAge: '1h' }));

app.use((req, res) => {
  messagePage(res, 404, 'Page not found', 'That page does not exist. The ebook is on the home page.');
});

app.use((err, req, res, next) => {
  if (err.type === 'entity.parse.failed' || err instanceof SyntaxError) {
    return res.status(400).json({ error: 'That request could not be read.' });
  }
  console.error(err);
  if (res.headersSent) return next(err);
  res.status(500).json({ error: 'Something went wrong. Please try again.' });
});

/* ---------- start ---------- */

store
  .init()
  .then(() => {
    const server = app.listen(config.port, () => {
      console.log(
        `Diplomacy Unveiled store listening on ${config.siteUrl} (port ${config.port}) | ` +
          `payments: ${config.mockPayments ? 'MOCK (local only)' : 'Flutterwave'} | ` +
          `database: ${store.driver} | email: ${config.mail.smtp ? 'SMTP' : 'local outbox'}`,
      );
    });
    setInterval(retryUnsent, 5 * 60_000).unref();
    for (const signal of ['SIGINT', 'SIGTERM']) {
      process.on(signal, () => server.close(() => process.exit(0)));
    }
  })
  .catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
