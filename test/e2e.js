'use strict';

// End-to-end test. Starts the real server twice:
//   A) local mock-payment mode
//   B) Flutterwave mode against a stub Flutterwave API (init, verify, webhook hash, amount check)
// Run with: npm test

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { PDFDocument } = require('pdf-lib');

const root = path.resolve(__dirname, '..');
let passed = 0;

async function step(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ok   ${name}`);
  } catch (err) {
    console.error(`  FAIL ${name}\n       ${err.message}`);
    process.exitCode = 1;
    throw err;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const post = (base, url, body, headers = {}) =>
  fetch(base + url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

async function startServer(port, extraEnv) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'du-test-'));
  const env = {
    PATH: process.env.PATH,
    PORT: String(port),
    SITE_URL: `http://localhost:${port}`,
    DATA_DIR: path.join(dir, 'data'),
    OUTBOX_DIR: path.join(dir, 'outbox'),
    BOOK_PDF_PATH: path.join(dir, 'does-not-exist.pdf'),
    SUPPORT_EMAIL: 'help@example.test',
    ...extraEnv,
  };
  const child = spawn(process.execPath, ['src/server.js'], { cwd: root, env });
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  for (let i = 0; i < 50; i += 1) {
    try {
      if ((await fetch(`http://localhost:${port}/healthz`)).ok) break;
    } catch { /* not up yet */ }
    await sleep(100);
    if (i === 49) throw new Error(`Server did not start:\n${log}`);
  }
  const outbox = () =>
    fs.existsSync(env.OUTBOX_DIR) ? fs.readdirSync(env.OUTBOX_DIR).filter((f) => f.endsWith('.txt')) : [];
  const readOutbox = () => outbox().map((f) => fs.readFileSync(path.join(env.OUTBOX_DIR, f), 'utf8'));
  return { base: `http://localhost:${port}`, child, outbox, readOutbox, log: () => log, dir };
}

async function modeA() {
  console.log('\nMock payment mode');
  const s = await startServer(3411, { MOCK_PAYMENTS: '1', DOWNLOAD_LIMIT: '3', RESEND_COOLDOWN_SECONDS: '600' });
  try {
    await step('home page renders with price and no unreplaced tokens', async () => {
      const res = await fetch(s.base + '/');
      const html = await res.text();
      assert.equal(res.status, 200);
      assert.match(html, /Conversation is power/);
      assert.match(html, /\$6/);
      assert.doesNotMatch(html, /\{\{/);
      assert.match(res.headers.get('content-security-policy'), /default-src 'self'/);
    });

    await step('static assets and legal pages are served', async () => {
      for (const p of ['/css/site.css', '/js/home.js', '/js/thanks.js', '/favicon.svg', '/terms', '/thanks']) {
        assert.equal((await fetch(s.base + p)).status, 200, p);
      }
      assert.equal((await fetch(s.base + '/nope')).status, 404);
      assert.equal((await fetch(s.base + '/private/diplomacy-unveiled.pdf')).status, 404);
      assert.equal((await fetch(s.base + '/data/orders.json')).status, 404);
      assert.equal((await fetch(s.base + '/src/config.js')).status, 404);
    });

    await step('checkout rejects bad names and emails', async () => {
      let res = await post(s.base, '/api/checkout', { name: 'A', email: 'a@b.co' });
      assert.equal(res.status, 400);
      assert.equal((await res.json()).field, 'name');
      res = await post(s.base, '/api/checkout', { name: 'Ada Obi', email: 'not-an-email' });
      assert.equal(res.status, 400);
      assert.equal((await res.json()).field, 'email');
      res = await post(s.base, '/api/checkout', '{bad json');
      assert.equal(res.status, 400);
    });

    let reference;
    await step('checkout creates an order and returns a payment url', async () => {
      const res = await post(s.base, '/api/checkout', { name: '  Ada   <b>Obi</b> ', email: ' Ada@Example.COM ' });
      assert.equal(res.status, 200);
      const { url } = await res.json();
      assert.match(url, /^\/mock-pay\?reference=du-[0-9a-f]{24}$/);
      reference = new URL(url, s.base).searchParams.get('reference');
    });

    await step('an unpaid order is pending and delivers nothing', async () => {
      const res = await post(s.base, '/api/verify', { reference });
      assert.equal((await res.json()).state, 'pending');
      assert.equal(s.outbox().length, 0);
    });

    await step('unknown references are 404', async () => {
      const res = await post(s.base, '/api/verify', { reference: 'du-unknown' });
      assert.equal(res.status, 404);
    });

    let downloadUrl;
    await step('after payment, verify confirms, issues receipt and emails it', async () => {
      await post(s.base, '/api/mock/pay', { reference, outcome: 'success' });
      const res = await post(s.base, '/api/verify', { reference });
      const body = await res.json();
      assert.equal(body.state, 'paid');
      assert.equal(body.receiptNo, 'DU-000001');
      assert.equal(body.amount, '$6.00');
      assert.match(body.emailMasked, /^a\*+@example\.com$/);
      downloadUrl = body.downloadUrl;
      assert.match(downloadUrl, /^\/download\/[A-Za-z0-9_-]{30,}$/);

      assert.equal(s.outbox().length, 1);
      const mail = s.readOutbox()[0];
      assert.match(mail, /To: ada@example\.com/);
      assert.match(mail, /Your copy of Diplomacy Unveiled is ready/);
      assert.match(mail, /DU-000001/);
      assert.match(mail, /\$6\.00/);
      assert.ok(mail.includes(`${s.base}${downloadUrl}`));
    });

    await step('name was cleaned of markup and the receipt html is escaped', async () => {
      const html = fs.readdirSync(path.join(s.dir, 'outbox')).find((f) => f.endsWith('.html'));
      const body = fs.readFileSync(path.join(s.dir, 'outbox', html), 'utf8');
      assert.doesNotMatch(body, /<b>/);
      assert.match(body, /Ada Obi/);
    });

    await step('verifying again is idempotent: same receipt, no second email', async () => {
      const body = await (await post(s.base, '/api/verify', { reference })).json();
      assert.equal(body.receiptNo, 'DU-000001');
      assert.equal(s.outbox().length, 1);
    });

    await step('download returns a personalised pdf with a licence page', async () => {
      const res = await fetch(s.base + downloadUrl);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('content-type'), 'application/pdf');
      assert.match(res.headers.get('content-disposition'), /attachment/);
      const bytes = Buffer.from(await res.arrayBuffer());
      assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
      const pdf = await PDFDocument.load(bytes);
      assert.equal(pdf.getPageCount(), 4, '3 sample pages + 1 licence page');
      assert.match(pdf.getSubject(), /Ada Obi/);
      assert.match(pdf.getSubject(), /DU-000001/);
      fs.writeFileSync(path.join(os.tmpdir(), 'du-sample-copy.pdf'), bytes);
    });

    await step('download limit is enforced', async () => {
      assert.equal((await fetch(s.base + downloadUrl)).status, 200);
      assert.equal((await fetch(s.base + downloadUrl)).status, 200);
      const res = await fetch(s.base + downloadUrl);
      assert.equal(res.status, 410);
      assert.match(await res.text(), /download limit/);
    });

    await step('invalid download token is 404', async () => {
      const res = await fetch(s.base + '/download/not-a-real-token');
      assert.equal(res.status, 404);
    });

    await step('resend works once, then the cooldown applies', async () => {
      let res = await post(s.base, '/api/resend', { reference });
      assert.equal(res.status, 200);
      assert.equal(s.outbox().length, 2);
      res = await post(s.base, '/api/resend', { reference });
      assert.equal(res.status, 429);
      assert.match((await res.json()).error, /ask again/);
      assert.equal(s.outbox().length, 2);
    });

    await step('resend by email gives the same answer for buyers and strangers', async () => {
      const a = await post(s.base, '/api/resend', { email: 'ada@example.com' });
      const b = await post(s.base, '/api/resend', { email: 'stranger@example.com' });
      assert.equal(a.status, 200);
      assert.equal(b.status, 200);
      assert.deepEqual(await a.json(), await b.json());
    });

    await step('a failed payment delivers nothing and uses no receipt number', async () => {
      const res = await post(s.base, '/api/checkout', { name: 'Bayo Ade', email: 'bayo@example.com' });
      const ref = new URL((await res.json()).url, s.base).searchParams.get('reference');
      await post(s.base, '/api/mock/pay', { reference: ref, outcome: 'failed' });
      const v = await (await post(s.base, '/api/verify', { reference: ref })).json();
      assert.equal(v.state, 'failed');
      assert.equal(s.outbox().length, 2);
    });

    await step('concurrent verifies of one paid order send exactly one receipt', async () => {
      const res = await post(s.base, '/api/checkout', { name: 'Chi Eze', email: 'chi@example.com' });
      const ref = new URL((await res.json()).url, s.base).searchParams.get('reference');
      await post(s.base, '/api/mock/pay', { reference: ref, outcome: 'success' });
      const before = s.outbox().length;
      const results = await Promise.all(
        Array.from({ length: 6 }, () => post(s.base, '/api/verify', { reference: ref }).then((r) => r.json())),
      );
      assert.ok(results.every((r) => r.state === 'paid' && r.receiptNo === 'DU-000002'));
      assert.equal(s.outbox().length, before + 1);
    });

    await step('webhook route does not exist without a Flutterwave hash', async () => {
      assert.equal((await post(s.base, '/api/webhook/flutterwave', {})).status, 404);
    });
  } finally {
    s.child.kill();
  }
}

async function modeB() {
  console.log('\nFlutterwave mode (stub Flutterwave API)');
  const SECRET = 'FLWSECK_TEST-unit-secret-X';
  const HASH = 'my-webhook-secret-hash';
  const seen = { initialize: [], verifyAuth: [] };
  const txs = new Map();

  const stub = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.headers.authorization !== `Bearer ${SECRET}`) {
        res.statusCode = 401;
        return res.end(JSON.stringify({ status: 'error', message: 'Invalid authorization key', data: null }));
      }
      if (req.method === 'POST' && req.url === '/payments') {
        const body = JSON.parse(raw);
        seen.initialize.push(body);
        txs.set(body.tx_ref, { id: 4242, tx_ref: body.tx_ref, status: 'pending', amount: body.amount, currency: body.currency, payment_type: 'card' });
        return res.end(JSON.stringify({
          status: 'success',
          message: 'Hosted Link',
          data: { link: `https://checkout.flutterwave.test/${body.tx_ref}` },
        }));
      }
      const u = new URL(req.url, 'http://stub');
      if (req.method === 'GET' && u.pathname === '/transactions/verify_by_reference') {
        seen.verifyAuth.push(req.headers.authorization);
        const tx = txs.get(u.searchParams.get('tx_ref'));
        if (!tx || tx.status === 'pending') {
          res.statusCode = 400;
          return res.end(JSON.stringify({ status: 'error', message: 'No transaction was found for this id', data: null }));
        }
        return res.end(JSON.stringify({ status: 'success', message: 'Transaction fetched successfully', data: tx }));
      }
      res.statusCode = 404;
      res.end('{}');
    });
  });
  await new Promise((r) => stub.listen(3499, r));

  const s = await startServer(3412, {
    FLUTTERWAVE_SECRET_KEY: SECRET,
    FLUTTERWAVE_WEBHOOK_HASH: HASH,
    FLUTTERWAVE_API_BASE: 'http://localhost:3499',
    ADMIN_NOTIFY_EMAIL: 'owner@example.test',
  });

  try {
    let ref;
    await step('checkout creates a Flutterwave payment for 6 USD and returns the hosted link', async () => {
      const res = await post(s.base, '/api/checkout', { name: 'Dayo Bello', email: 'dayo@example.com' });
      assert.equal(res.status, 200);
      const { url } = await res.json();
      assert.match(url, /^https:\/\/checkout\.flutterwave\.test\/du-/);
      const sent = seen.initialize.at(-1);
      assert.equal(sent.amount, 6);
      assert.equal(sent.currency, 'USD');
      assert.equal(sent.customer.email, 'dayo@example.com');
      assert.equal(sent.customer.name, 'Dayo Bello');
      assert.equal(sent.redirect_url, `${s.base}/thanks`);
      ref = sent.tx_ref;
    });

    await step('mock endpoints are absent when Flutterwave is configured', async () => {
      assert.equal((await post(s.base, '/api/mock/pay', { reference: ref, outcome: 'success' })).status, 404);
      assert.equal((await fetch(s.base + '/mock-pay')).status, 404);
    });

    await step('an unfinished payment stays pending', async () => {
      const body = await (await post(s.base, '/api/verify', { reference: ref })).json();
      assert.equal(body.state, 'pending');
    });

    await step('webhook with a wrong or missing hash is rejected and changes nothing', async () => {
      const payload = JSON.stringify({ event: 'charge.completed', data: { tx_ref: ref, status: 'successful' } });
      txs.get(ref).status = 'successful';
      assert.equal((await post(s.base, '/api/webhook/flutterwave', payload, { 'verif-hash': 'nope' })).status, 401);
      assert.equal((await post(s.base, '/api/webhook/flutterwave', payload)).status, 401);
      await sleep(300);
      assert.equal(s.outbox().length, 0);
    });

    await step('webhook with the right hash confirms with Flutterwave, then fulfils', async () => {
      const payload = JSON.stringify({ event: 'charge.completed', data: { tx_ref: ref, status: 'successful' } });
      const before = seen.verifyAuth.length;
      const res = await post(s.base, '/api/webhook/flutterwave', payload, { 'verif-hash': HASH });
      assert.equal(res.status, 200);
      for (let i = 0; i < 30 && s.outbox().length < 2; i += 1) await sleep(100);
      assert.ok(seen.verifyAuth.length > before, 'webhook must re-verify with Flutterwave');
      const mails = s.readOutbox();
      assert.equal(mails.length, 2, 'buyer receipt + owner sale notice');
      assert.ok(mails.some((m) => /To: dayo@example\.com/.test(m) && /DU-000001/.test(m)));
      assert.ok(mails.some((m) => /To: owner@example\.test/.test(m) && /New sale/.test(m)));
    });

    await step('webhook also accepts the HMAC signature header', async () => {
      const r2 = await post(s.base, '/api/checkout', { name: 'Gina Okoye', email: 'gina@example.com' });
      assert.equal(r2.status, 200);
      const ref2 = seen.initialize.at(-1).tx_ref;
      txs.get(ref2).status = 'successful';
      const payload = JSON.stringify({ event: 'charge.completed', data: { tx_ref: ref2 } });
      const sig = crypto.createHmac('sha256', HASH).update(payload).digest('base64');
      const before = s.outbox().length;
      assert.equal((await post(s.base, '/api/webhook/flutterwave', payload, { 'flutterwave-signature': sig })).status, 200);
      for (let i = 0; i < 30 && s.outbox().length < before + 2; i += 1) await sleep(100);
      assert.equal(s.outbox().length, before + 2);
    });

    await step('thank-you verify after the webhook does not send a duplicate', async () => {
      const before = s.outbox().length;
      const body = await (await post(s.base, '/api/verify', { reference: ref })).json();
      assert.equal(body.state, 'paid');
      assert.equal(body.receiptNo, 'DU-000001');
      await sleep(200);
      assert.equal(s.outbox().length, before);
    });

    await step('a payment for the wrong amount is refused', async () => {
      const res = await post(s.base, '/api/checkout', { name: 'Eve Short', email: 'eve@example.com' });
      assert.equal(res.status, 200);
      const ref3 = seen.initialize.at(-1).tx_ref;
      Object.assign(txs.get(ref3), { status: 'successful', amount: 1 });
      const before = s.outbox().length;
      const body = await (await post(s.base, '/api/verify', { reference: ref3 })).json();
      assert.equal(body.state, 'failed');
      assert.equal(s.outbox().length, before);
    });

    await step('a payment in the wrong currency is refused', async () => {
      const res = await post(s.base, '/api/checkout', { name: 'Hal Wrong', email: 'hal@example.com' });
      assert.equal(res.status, 200);
      const ref4 = seen.initialize.at(-1).tx_ref;
      Object.assign(txs.get(ref4), { status: 'successful', currency: 'NGN' });
      const body = await (await post(s.base, '/api/verify', { reference: ref4 })).json();
      assert.equal(body.state, 'failed');
    });

    await step('a failed Flutterwave transaction is reported as failed', async () => {
      const res = await post(s.base, '/api/checkout', { name: 'Ivy Fail', email: 'ivy@example.com' });
      assert.equal(res.status, 200);
      const ref5 = seen.initialize.at(-1).tx_ref;
      txs.get(ref5).status = 'failed';
      const body = await (await post(s.base, '/api/verify', { reference: ref5 })).json();
      assert.equal(body.state, 'failed');
    });

    await step('browser claims cannot mark an order paid (only Flutterwave can)', async () => {
      const res = await post(s.base, '/api/checkout', { name: 'Fay Mal', email: 'fay@example.com' });
      assert.equal(res.status, 200);
      const ref6 = seen.initialize.at(-1).tx_ref;
      const body = await (await post(s.base, '/api/verify', { reference: ref6, status: 'successful', paid: true })).json();
      assert.equal(body.state, 'pending');
    });

    await step('a Flutterwave outage on verify returns a retryable error, not a false result', async () => {
      stub.close();
      await sleep(100);
      const res = await post(s.base, '/api/verify', { reference: seen.initialize.at(-1).tx_ref });
      assert.equal(res.status, 502);
      assert.equal((await res.json()).state, 'error');
    });
  } finally {
    s.child.kill();
    stub.close();
  }
}

(async () => {
  try {
    await modeA();
    await modeB();
    console.log(`\n${passed} checks passed.`);
  } catch {
    console.error(`\nStopped after a failure (${passed} checks passed before it).`);
    process.exitCode = 1;
  }
  process.exit(process.exitCode || 0);
})();
