'use strict';

const config = require('./config');
const { esc, money, fmtDate } = require('./util');

const SERIF = "Georgia,'Times New Roman',serif";
const SANS = "Arial,Helvetica,sans-serif";

function receipt(order, { downloadUrl }) {
  const first = order.name.split(' ')[0];
  const amount = money(order.amount, order.currency);
  const paid = fmtDate(order.paidAt);
  const until = fmtDate(order.linkExpiresAt);
  const subject = `Your copy of Diplomacy Unveiled is ready (receipt ${order.receiptNo})`;

  const rows = [
    ['Receipt number', order.receiptNo],
    ['Date', paid],
    ['Item', 'Diplomacy Unveiled, ebook (personal licence)'],
    ['Billed to', `${order.name}, ${order.email}`],
    ['Payment reference', order.reference],
    ['Processed by', 'Flutterwave'],
    ['Amount paid', amount],
  ];

  const rowHtml = rows
    .map(([label, value], i) => {
      const last = i === rows.length - 1;
      const weight = last ? 'bold' : 'normal';
      return `<tr>
        <td style="padding:10px 0;border-top:1px solid #C9D5D0;font-family:${SANS};font-size:14px;color:#475955;width:38%;vertical-align:top;">${esc(label)}</td>
        <td style="padding:10px 0;border-top:1px solid #C9D5D0;font-family:${SANS};font-size:14px;color:#14201E;font-weight:${weight};vertical-align:top;word-break:break-word;">${esc(value)}</td>
      </tr>`;
    })
    .join('');

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:#E4EAE7;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#E4EAE7;"><tr><td align="center" style="padding:32px 16px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:#F5F8F6;border-radius:6px;overflow:hidden;">
  <tr><td style="background:#1C4638;padding:28px 36px;font-family:${SERIF};font-size:26px;color:#E4EAE7;">Diplomacy Unveiled</td></tr>
  <tr><td style="background:#F28B7D;height:6px;font-size:0;line-height:0;">&nbsp;</td></tr>
  <tr><td style="padding:36px 36px 8px 36px;font-family:${SERIF};color:#14201E;">
    <h1 style="margin:0 0 16px;font-family:${SERIF};font-weight:normal;font-size:28px;line-height:1.2;">Thank you, ${esc(first)}. Your payment is confirmed.</h1>
    <p style="margin:0 0 20px;font-family:${SANS};font-size:16px;line-height:1.6;">Your personal copy of <em>Diplomacy Unveiled</em> is ready. Use the button below to download it.</p>
  </td></tr>
  <tr><td style="padding:0 36px 28px 36px;">
    <a href="${esc(downloadUrl)}" style="display:inline-block;background:#1C4638;color:#E4EAE7;font-family:${SANS};font-size:16px;font-weight:bold;text-decoration:none;padding:15px 26px;border-radius:3px;">Download your copy</a>
    <p style="margin:14px 0 0;font-family:${SANS};font-size:13px;line-height:1.5;color:#475955;">The link allows up to ${config.downloadLimit} downloads and works until ${esc(until)}. If the button does not open, copy this address into your browser:<br><a href="${esc(downloadUrl)}" style="color:#1C4638;word-break:break-all;">${esc(downloadUrl)}</a></p>
  </td></tr>
  <tr><td style="padding:0 36px 8px 36px;">
    <p style="margin:0 0 6px;font-family:${SERIF};font-size:20px;color:#14201E;">Receipt</p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rowHtml}</table>
  </td></tr>
  <tr><td style="padding:20px 36px 8px 36px;">
    <p style="margin:0;font-family:${SANS};font-size:14px;line-height:1.6;color:#14201E;">Your copy is licensed to you alone. It carries your name, email address and receipt number, and may not be shared, resold or passed on.</p>
  </td></tr>
  <tr><td style="padding:16px 36px 36px 36px;">
    <p style="margin:0;font-family:${SANS};font-size:14px;line-height:1.6;color:#475955;">Trouble opening the file, or something not right with this receipt? Reply to this email or write to <a href="mailto:${esc(config.supportEmail)}" style="color:#1C4638;">${esc(config.supportEmail)}</a>.</p>
  </td></tr>
</table>
</td></tr></table>
</body></html>`;

  const text = [
    `Thank you, ${first}. Your payment is confirmed.`,
    '',
    'Your personal copy of Diplomacy Unveiled is ready. Download it here:',
    downloadUrl,
    '',
    `The link allows up to ${config.downloadLimit} downloads and works until ${until}.`,
    '',
    'RECEIPT',
    ...rows.map(([label, value]) => `${label}: ${value}`),
    '',
    'Your copy is licensed to you alone. It carries your name, email address and receipt number, and may not be shared, resold or passed on.',
    '',
    `Trouble opening the file, or something not right with this receipt? Reply to this email or write to ${config.supportEmail}.`,
  ].join('\n');

  return { subject, html, text };
}

function saleNotice(order) {
  const amount = money(order.amount, order.currency);
  const subject = `New sale: ${order.receiptNo} (${amount})`;
  const text = [
    `Receipt: ${order.receiptNo}`,
    `Amount: ${amount}`,
    `Buyer: ${order.name} <${order.email}>`,
    `Payment reference: ${order.reference}`,
    `Paid: ${fmtDate(order.paidAt)}`,
  ].join('\n');
  const html = `<p style="font-family:${SANS};font-size:15px;line-height:1.6;">${esc(text).replace(/\n/g, '<br>')}</p>`;
  return { subject, html, text };
}

module.exports = { receipt, saleNotice };
