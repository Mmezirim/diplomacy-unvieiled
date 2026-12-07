'use strict';

// Supabase (Postgres) order store. Schema and the three atomic functions live in
// supabase/schema.sql. Same interface as store-file.js.

const { client: db } = require('./supabase');

// App field name -> database column.
const COLUMNS = {
  reference: 'reference',
  name: 'name',
  email: 'email',
  amount: 'amount',
  amountSubunits: 'amount_subunits',
  currency: 'currency',
  status: 'status',
  createdAt: 'created_at',
  paidAt: 'paid_at',
  receiptNo: 'receipt_no',
  channel: 'channel',
  providerId: 'paystack_id', // legacy column name: holds the payment provider's transaction id
  mockOutcome: 'mock_outcome',
  downloadToken: 'download_token',
  downloadsLeft: 'downloads_left',
  linkExpiresAt: 'link_expires_at',
  emailedAt: 'emailed_at',
  emailAttempts: 'email_attempts',
  adminNotifiedAt: 'admin_notified_at',
  lastResendAt: 'last_resend_at',
  lastDownloadAt: 'last_download_at',
  note: 'note',
};
const FIELDS = Object.fromEntries(Object.entries(COLUMNS).map(([field, column]) => [column, field]));
// The app works in epoch milliseconds; the database stores timestamptz.
const TIMESTAMPS = new Set(['createdAt', 'paidAt', 'linkExpiresAt', 'emailedAt', 'adminNotifiedAt', 'lastResendAt', 'lastDownloadAt']);

function toRow(order) {
  const row = {};
  for (const [field, value] of Object.entries(order)) {
    const column = COLUMNS[field];
    if (!column) continue;
    row[column] = TIMESTAMPS.has(field) && value != null ? new Date(value).toISOString() : value;
  }
  return row;
}

function fromRow(row) {
  if (!row || !row.reference) return null;
  const order = {};
  for (const [column, value] of Object.entries(row)) {
    const field = FIELDS[column];
    if (!field) continue;
    order[field] = TIMESTAMPS.has(field) && value != null ? Date.parse(value) : value;
  }
  return order;
}

function check({ data, error }) {
  if (error) throw new Error(`Supabase: ${error.message}`);
  return data;
}

module.exports = {
  driver: 'Supabase',

  async init() {
    const { error } = await db.from('orders').select('reference').limit(1);
    if (error) {
      throw new Error(
        `Could not read the "orders" table in Supabase (${error.message}). ` +
          'Run supabase/schema.sql in the Supabase SQL editor and check SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.',
      );
    }
  },

  async create(order) {
    check(await db.from('orders').insert(toRow(order)));
    return order;
  },

  async get(reference) {
    return fromRow(check(await db.from('orders').select('*').eq('reference', reference).maybeSingle()));
  },

  async update(reference, patch) {
    return fromRow(check(await db.from('orders').update(toRow(patch)).eq('reference', reference).select().single()));
  },

  async markPaid(reference, { channel, providerId }) {
    const row = check(
      await db.rpc('mark_order_paid', {
        p_reference: reference,
        p_channel: channel || null,
        p_paystack_id: providerId == null ? null : String(providerId),
      }),
    );
    const order = fromRow(row);
    if (!order) throw new Error(`Unknown order ${reference}`);
    return order;
  },

  async latestPaidByEmail(email) {
    const rows = check(
      await db
        .from('orders')
        .select('*')
        .eq('email', email)
        .eq('status', 'paid')
        .not('download_token', 'is', null)
        .order('paid_at', { ascending: false })
        .limit(1),
    );
    return fromRow(rows[0]);
  },

  async claimDownload(token) {
    if (!token) return { outcome: 'invalid' };
    const result = check(await db.rpc('claim_download', { p_token: token }));
    return { outcome: result.outcome, order: fromRow(result.order) };
  },

  async restoreDownload(reference) {
    check(await db.rpc('restore_download', { p_reference: reference }));
  },

  async listUnsent(cutoff) {
    const rows = check(
      await db
        .from('orders')
        .select('*')
        .eq('status', 'paid')
        .is('emailed_at', null)
        .lt('email_attempts', 6)
        .lt('paid_at', new Date(cutoff).toISOString()),
    );
    return rows.map(fromRow);
  },
};
