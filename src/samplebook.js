'use strict';

// Placeholder manuscript used ONLY when running locally without a real book file.
// It is never used in production: a missing book file is an error there.

const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');

const SAMPLE_PAGES = 3;

async function sampleBook() {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.TimesRoman);
  for (let i = 1; i <= SAMPLE_PAGES; i += 1) {
    const page = pdf.addPage([419.53, 595.28]);
    page.drawText(`Sample page ${i}`, { x: 60, y: 500, size: 26, font, color: rgb(0.1, 0.2, 0.17) });
    page.drawText('Local development placeholder. Put your manuscript at', {
      x: 60, y: 460, size: 12, font,
    });
    page.drawText('private/diplomacy-unveiled.pdf to replace this file.', {
      x: 60, y: 443, size: 12, font,
    });
  }
  return Buffer.from(await pdf.save());
}

module.exports = { sampleBook, SAMPLE_PAGES };
