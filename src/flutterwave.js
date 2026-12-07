'use strict';

// Flutterwave v3 (Standard payments). Authenticated with your secret key (FLWSECK-...).

const config = require('./config');

async function call(pathname, { method = 'GET', body } = {}) {
  const res = await fetch(config.flutterwave.apiBase + pathname, {
    method,
    headers: {
      Authorization: `Bearer ${config.flutterwave.secret}`,
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15_000),
  });

  let json = null;
  try {
    json = await res.json();
  } catch {
    /* handled below */
  }

  if (!res.ok || !json || json.status !== 'success') {
    const err = new Error((json && json.message) || `Flutterwave responded with ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return json.data;
}

// Creates a hosted payment page and returns { link }. Amounts are in major units (6 = $6.00).
function initialize({ reference, amount, currency, email, name, redirectUrl, title, description, meta }) {
  return call('/payments', {
    method: 'POST',
    body: {
      tx_ref: reference,
      amount,
      currency,
      redirect_url: redirectUrl,
      customer: { email, name },
      customizations: { title, description },
      meta,
    },
  });
}

// Looks a transaction up by our own reference (tx_ref), so it works from the webhook
// and the thank-you page alike, with no need for Flutterwave's numeric transaction id.
function verifyByReference(reference) {
  return call(`/transactions/verify_by_reference?tx_ref=${encodeURIComponent(reference)}`);
}

module.exports = { initialize, verifyByReference };
