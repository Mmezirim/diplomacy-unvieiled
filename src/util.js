'use strict';

const crypto = require('node:crypto');
const config = require('./config');

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (value) => String(value).replace(/[&<>"']/g, (c) => ESCAPES[c]);

const money = (amount, currency = config.currency) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(amount);

// Safe for payment references: letters, digits and hyphens only.
const newReference = () => `du-${crypto.randomBytes(12).toString('hex')}`;

const fmtDate = (value) =>
  new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeZone: 'Africa/Lagos' }).format(new Date(value));

function maskEmail(email) {
  const [user, domain] = String(email).split('@');
  return `${user.slice(0, 1)}${'*'.repeat(Math.max(2, Math.min(user.length - 1, 6)))}@${domain}`;
}

module.exports = { esc, money, newReference, fmtDate, maskEmail };
