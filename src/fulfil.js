'use strict';

// Fulfilment: once an order is confirmed paid, give it a download token and
// email the receipt. Safe to call repeatedly (webhook, thank-you page and the
// retry sweep can all race): one job per reference runs at a time, and each
// step is skipped if it has already been done.

const crypto = require('node:crypto');
const config = require('./config');
const store = require('./store');
const book = require('./book');
const mailer = require('./mailer');
const emails = require('./emails');

const inflight = new Map();

function fulfil(reference) {
  const existing = inflight.get(reference);
  if (existing) return existing;
  const job = run(reference).finally(() => inflight.delete(reference));
  inflight.set(reference, job);
  return job;
}

async function run(reference) {
  let order = await store.get(reference);
  if (!order || order.status !== 'paid') throw new Error(`Order ${reference} is not paid`);

  if (!order.downloadToken) {
    if (!(await book.isAvailable())) {
      await store.update(reference, { note: 'Paid, but the book file is missing on the server.' });
      throw new Error('Book file not found. Upload it before orders can be fulfilled.');
    }
    order = await store.update(reference, {
      downloadToken: crypto.randomBytes(24).toString('base64url'),
      downloadsLeft: config.downloadLimit,
      linkExpiresAt: Date.now() + config.linkDays * 86_400_000,
      note: null,
    });
  }

  if (!order.emailedAt) await sendReceipt(order);
  if (config.adminNotifyEmail && !order.adminNotifiedAt) await notifyAdmin(order.reference);

  return store.get(reference);
}

async function sendReceipt(order) {
  const attempts = (order.emailAttempts || 0) + 1;
  await store.update(order.reference, { emailAttempts: attempts });
  try {
    const message = emails.receipt(order, {
      downloadUrl: `${config.siteUrl}/download/${order.downloadToken}`,
    });
    await mailer.send({ to: order.email, replyTo: config.supportEmail, ...message });
    await store.update(order.reference, { emailedAt: Date.now() });
    return true;
  } catch (err) {
    console.error(`Receipt email failed for ${order.reference}: ${err.message}`);
    return false;
  }
}

async function notifyAdmin(reference) {
  try {
    const message = emails.saleNotice(await store.get(reference));
    await mailer.send({ to: config.adminNotifyEmail, ...message });
    await store.update(reference, { adminNotifiedAt: Date.now() });
  } catch (err) {
    console.error(`Sale notice failed for ${reference}: ${err.message}`);
  }
}

async function resend(reference) {
  const order = await store.get(reference);
  if (!order || order.status !== 'paid' || !order.downloadToken) return { ok: false, reason: 'unavailable' };

  const wait = (order.lastResendAt || 0) + config.resendCooldownSeconds * 1000 - Date.now();
  if (wait > 0) return { ok: false, reason: 'cooldown', waitSeconds: Math.ceil(wait / 1000) };

  const updated = await store.update(reference, { lastResendAt: Date.now() });
  const sent = await sendReceipt(updated);
  return { ok: sent, reason: sent ? null : 'send_failed' };
}

// Paid orders whose email did not go out (SMTP hiccup, book file added late).
async function retryUnsent() {
  try {
    for (const order of await store.listUnsent(Date.now() - 60_000)) {
      fulfil(order.reference).catch((err) => console.error(`Retry failed for ${order.reference}: ${err.message}`));
    }
  } catch (err) {
    console.error(`Retry sweep failed: ${err.message}`);
  }
}

module.exports = { fulfil, resend, retryUnsent };
