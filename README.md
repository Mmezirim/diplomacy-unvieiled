# Diplomacy Unveiled: sales site

A one-page sales site for the ebook, with Flutterwave checkout, Supabase as the
backend, and email receipts. Buyers get a personalised, non-transferable PDF.

## How a sale works

1. The buyer enters name and email. The server creates an order in Supabase and
   starts a Flutterwave hosted payment for USD 6.00.
2. The buyer pays on Flutterwave and returns to `/thanks`.
3. The server asks Flutterwave whether the payment succeeded (it never trusts the
   browser), checks the amount and currency, and marks the order paid. Flutterwave's
   `charge.completed` webhook does the same, so a closed browser tab never loses a sale.
4. The buyer sees a receipt and download button, and is emailed the same.
5. Each download is generated fresh: a licence page is added at the front and the
   buyer's name, email and receipt number are stamped in every page footer and in the
   PDF metadata. Links allow 5 downloads over 30 days.

## Setup

### 1. Supabase
1. Create a project at supabase.com.
2. SQL Editor > New query > paste `supabase/schema.sql` > Run.
3. Storage > New bucket named `books`, **Public bucket OFF**. Upload your manuscript
   as `diplomacy-unveiled.pdf`.
4. Project Settings > API: copy the project URL and the `service_role` key.

### 2. Flutterwave (v3)
1. Dashboard > Settings > API Keys: copy the **secret key** (starts with `FLWSECK`).
   Use the test-mode key first, then the live one.
2. Dashboard > Settings > Webhooks: set the **Webhook URL** to
   `https://your-domain.com/api/webhook/flutterwave` and choose a **Secret hash**
   (any long random string you make up). Put the same string in
   `FLUTTERWAVE_WEBHOOK_HASH`. The webhook is a safety net for buyers who close
   the tab; payments are always re-checked with Flutterwave before anything is sent.
3. Currency: your Flutterwave account must be able to accept the currency you
   charge. If USD is not enabled for you, set `PRICE` and `CURRENCY=NGN`
   (for example `PRICE=9000 CURRENCY=NGN`) and the whole site, emails and
   receipts follow.

### 3. Email
Any SMTP provider works. Fill the `SMTP_*` values and `MAIL_FROM`. Use a sender
address on a domain you have verified with the provider so receipts reach inboxes.

### 4. Run
```
cp .env.example .env     # fill it in
npm install
npm start
```
Host it anywhere that runs Node 20+ (Render, Railway, Fly.io, a VPS). Put it behind
HTTPS. The `.env` values are read from the environment, so on a host you set them
in its dashboard instead of a file (or run `node --env-file=.env src/server.js`).

## Try it locally with no accounts

With no Flutterwave or Supabase keys and `NODE_ENV` unset, it runs in a test mode:
a fake payment page, orders in `data/orders.json`, emails written to `data/outbox/`,
and a 3-page placeholder book. Run `npm start` and open http://localhost:3000.
This mode cannot be switched on in production.

`npm test` runs 29 end-to-end checks of the whole flow, including the Flutterwave
webhook hash, amount and currency checks against a stub Flutterwave API.

## Before you go live

- Upload the real manuscript to the Supabase `books` bucket. Until you do, paid
  orders are held and retried automatically every 5 minutes; they are never lost.
- Do one real test purchase with your test-mode key, then switch to the live key.
- Read `views/terms.html`. The refund wording ("generally final, fixed or
  refunded if you could not download") is a sensible default I wrote, not legal
  advice. Change it to your actual policy.
- Add your real author name, cover and any reviews to `views/index.html` when you
  have them. The page deliberately contains no invented testimonials.

## Layout

```
src/server.js     routes, payment confirmation, downloads
src/flutterwave.js   Flutterwave API calls
src/store*.js     Supabase store (production) and local-file store (development)
src/book.js       personalised PDF (licence page, footer stamp, metadata)
src/emails.js     receipt and sale-notice emails
views/            home, thanks, terms, message pages
public/           CSS, JS, favicon
supabase/schema.sql   table, security, and atomic functions
```

## What watermarking can and cannot do

The name stamp deters casual sharing and lets you trace a leaked copy. It cannot
stop a determined person from removing it. For a $6 ebook that is the usual trade-off.
