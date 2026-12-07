'use strict';

// Produces each buyer's personalised copy: a licence page in front, the buyer's
// name, email and receipt number stamped in the footer of every page, and the
// same details written into the PDF metadata.

const fs = require('node:fs/promises');
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const config = require('./config');
const { fmtDate } = require('./util');
const { sampleBook } = require('./samplebook');
const { client } = require('./supabase');

const INK = rgb(0.078, 0.125, 0.118);
const BAIZE = rgb(0.11, 0.275, 0.22);
const RIBBON = rgb(0.949, 0.545, 0.49);
const MUTED = rgb(0.28, 0.35, 0.333);

// Standard PDF fonts only cover Latin-1; swap anything else for "?" rather than crash.
const latin = (text) => String(text).replace(/[^\x20-\x7E -ÿ]/g, '?');

// The manuscript comes from a private Supabase Storage bucket when Supabase is
// configured, otherwise from a local file. Kept in memory briefly so repeat
// downloads do not hit Storage every time.
let cache = null;

async function storageBytes() {
  if (cache && Date.now() - cache.at < 5 * 60_000) return cache.bytes;
  const { bookBucket, bookObject } = config.supabase;
  const { data, error } = await client.storage.from(bookBucket).download(bookObject);
  if (error || !data) {
    throw new Error(`Book file not found in Supabase Storage (${bookBucket}/${bookObject})`);
  }
  cache = { at: Date.now(), bytes: Buffer.from(await data.arrayBuffer()) };
  return cache.bytes;
}

async function isAvailable() {
  if (config.bookSource === 'storage') {
    try {
      await storageBytes();
      return true;
    } catch {
      return !config.isProd;
    }
  }
  try {
    await fs.access(config.bookPath);
    return true;
  } catch {
    return !config.isProd;
  }
}

async function sourceBytes() {
  if (config.bookSource === 'storage') {
    try {
      return await storageBytes();
    } catch (err) {
      if (!config.isProd) return sampleBook();
      throw err;
    }
  }
  try {
    return await fs.readFile(config.bookPath);
  } catch (err) {
    if (err.code === 'ENOENT' && !config.isProd) return sampleBook();
    throw new Error(`Book file not found at ${config.bookPath}`);
  }
}

function wrap(text, font, size, maxWidth) {
  const lines = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    const attempt = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(attempt, size) <= maxWidth) {
      line = attempt;
    } else {
      if (line) lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function fit(text, font, startSize, minSize, maxWidth) {
  let size = startSize;
  while (size > minSize && font.widthOfTextAtSize(text, size) > maxWidth) size -= 0.5;
  let out = text;
  while (out.length > 4 && font.widthOfTextAtSize(out, size) > maxWidth) out = `${out.slice(0, -4)}...`;
  return { text: out, size };
}

function drawLicencePage(page, fonts, order) {
  const { width: w, height: h } = page.getSize();
  const left = 86;
  const textW = w - left - 54;

  page.drawRectangle({ x: 36, y: 0, width: 10, height: h, color: RIBBON });

  let y = h - 96;
  page.drawText('Licence certificate', { x: left, y, size: 13, font: fonts.italic, color: MUTED });

  y -= 46;
  const title = fit('Diplomacy Unveiled', fonts.regular, 32, 18, textW);
  page.drawText(title.text, { x: left, y, size: title.size, font: fonts.regular, color: BAIZE });

  y -= 54;
  page.drawText('This copy is licensed to', { x: left, y, size: 12, font: fonts.italic, color: MUTED });

  y -= 30;
  for (const line of wrap(latin(order.name), fonts.bold, 22, textW)) {
    page.drawText(line, { x: left, y, size: 22, font: fonts.bold, color: INK });
    y -= 28;
  }

  y -= 2;
  const email = fit(latin(order.email), fonts.sans, 11, 7, textW);
  page.drawText(email.text, { x: left, y, size: email.size, font: fonts.sans, color: INK });

  y -= 18;
  page.drawText(`Receipt ${order.receiptNo}, issued ${fmtDate(order.paidAt || Date.now())}`, {
    x: left, y, size: 10, font: fonts.sans, color: MUTED,
  });

  y -= 30;
  page.drawLine({ start: { x: left, y }, end: { x: left + textW, y }, thickness: 0.75, color: MUTED });
  y -= 30;

  const terms = [
    'This is a personal copy for your own reading. It is non-transferable: please do not share, forward, upload, lend, resell or publish it, in whole or in part.',
    'Your name, email address and receipt number are marked on this copy so that it can be traced back to its licence.',
    'You may read it on your own devices and keep a personal backup.',
    'Thank you for buying the book and for respecting the work behind it.',
  ];
  for (const paragraph of terms) {
    for (const line of wrap(paragraph, fonts.regular, 11.5, textW)) {
      if (y < 60) return;
      page.drawText(line, { x: left, y, size: 11.5, font: fonts.regular, color: INK });
      y -= 16;
    }
    y -= 10;
  }
}

async function personalisedCopy(order) {
  const pdf = await PDFDocument.load(await sourceBytes());

  const fonts = {
    regular: await pdf.embedFont(StandardFonts.TimesRoman),
    italic: await pdf.embedFont(StandardFonts.TimesRomanItalic),
    bold: await pdf.embedFont(StandardFonts.TimesRomanBold),
    sans: await pdf.embedFont(StandardFonts.Helvetica),
  };

  const name = latin(order.name);
  const email = latin(order.email);

  if (config.stampFooter) {
    const stamp = `Licensed to ${name} (${email}) | Receipt ${order.receiptNo} | Personal copy: not for sharing or resale`;
    for (const page of pdf.getPages()) {
      const { width } = page.getSize();
      const fitted = fit(stamp, fonts.sans, 6.5, 5, width - 48);
      page.drawText(fitted.text, {
        x: 24, y: 14, size: fitted.size, font: fonts.sans, color: rgb(0.5, 0.55, 0.53),
      });
    }
  }

  const first = pdf.getPage(0).getSize();
  drawLicencePage(pdf.insertPage(0, [first.width, first.height]), fonts, order);

  pdf.setTitle('Diplomacy Unveiled');
  pdf.setSubject(`Licensed to ${name} <${email}>, receipt ${order.receiptNo}`);
  pdf.setKeywords([order.receiptNo, order.reference]);
  pdf.setProducer('Diplomacy Unveiled');
  pdf.setCreator('Diplomacy Unveiled');
  pdf.setModificationDate(new Date());

  return Buffer.from(await pdf.save());
}

module.exports = { personalisedCopy, isAvailable };
