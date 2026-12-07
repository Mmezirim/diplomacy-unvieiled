'use strict';

// Local JSON-file order store. Used for development and the automated tests
// when Supabase is not configured. Same interface as store-supabase.js.

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const config = require('./config');

const file = path.join(config.dataDir, 'orders.json');
let data = { meta: { counter: 0 }, orders: {} };
let queue = Promise.resolve();

function save() {
  const snapshot = JSON.stringify(data, null, 2);
  queue = queue
    .then(async () => {
      await fsp.writeFile(`${file}.tmp`, snapshot, { mode: 0o600 });
      await fsp.rename(`${file}.tmp`, file);
    })
    .catch((err) => console.error('Could not save orders:', err.message));
}

const all = () => Object.values(data.orders);

function patchOrder(reference, patch) {
  const order = data.orders[reference];
  if (!order) throw new Error(`Unknown order ${reference}`);
  Object.assign(order, patch);
  save();
  return order;
}

module.exports = {
  driver: 'local file',

  async init() {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (fs.existsSync(file)) data = JSON.parse(fs.readFileSync(file, 'utf8'));
    data.meta = data.meta || { counter: 0 };
    data.orders = data.orders || {};
  },

  async create(order) {
    data.orders[order.reference] = order;
    save();
    return order;
  },

  async get(reference) {
    return data.orders[reference] || null;
  },

  async update(reference, patch) {
    return patchOrder(reference, patch);
  },

  async markPaid(reference, { channel, providerId }) {
    const order = data.orders[reference];
    if (!order) throw new Error(`Unknown order ${reference}`);
    if (order.status === 'paid') return order;
    data.meta.counter += 1;
    return patchOrder(reference, {
      status: 'paid',
      paidAt: Date.now(),
      receiptNo: `DU-${String(data.meta.counter).padStart(6, '0')}`,
      channel: channel || null,
      providerId: providerId || null,
    });
  },

  async latestPaidByEmail(email) {
    return (
      all()
        .filter((o) => o.status === 'paid' && o.email === email && o.downloadToken)
        .sort((a, b) => (b.paidAt || 0) - (a.paidAt || 0))[0] || null
    );
  },

  async claimDownload(token) {
    const order = token ? all().find((o) => o.downloadToken === token) : null;
    if (!order) return { outcome: 'invalid' };
    if (order.linkExpiresAt && Date.now() > order.linkExpiresAt) return { outcome: 'expired' };
    if (order.downloadsLeft <= 0) return { outcome: 'exhausted' };
    patchOrder(order.reference, { downloadsLeft: order.downloadsLeft - 1, lastDownloadAt: Date.now() });
    return { outcome: 'ok', order };
  },

  async restoreDownload(reference) {
    const order = data.orders[reference];
    if (order) patchOrder(reference, { downloadsLeft: order.downloadsLeft + 1 });
  },

  async listUnsent(cutoff) {
    return all().filter(
      (o) => o.status === 'paid' && !o.emailedAt && (o.emailAttempts || 0) < 6 && (o.paidAt || 0) < cutoff,
    );
  },
};
