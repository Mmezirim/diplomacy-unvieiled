(function () {
  'use strict';

  var params = new URLSearchParams(window.location.search);
  // Flutterwave returns ?status=...&tx_ref=...&transaction_id=...; the local test page uses ?reference=
var reference = params.get('tx_ref') || params.get('reference') || '';
var returnStatus = (params.get('status') || '').toLowerCase();

  var panels = ['checking', 'paid', 'delayed', 'pending', 'failed', 'unknown', 'error'];
  function show(name) {
    panels.forEach(function (p) {
      document.getElementById('s-' + p).hidden = p !== name;
    });
    document.title = {
      checking: 'Confirming your payment',
      paid: 'Your copy is ready',
      delayed: 'Payment confirmed',
      pending: 'Waiting for your payment',
      failed: 'Payment did not go through',
      unknown: 'Order not found',
      error: 'Could not check your payment',
    }[name] + ' | Diplomacy Unveiled';
    var heading = document.querySelector('#s-' + name + ' h1');
    if (heading) {
      heading.setAttribute('tabindex', '-1');
      heading.focus({ preventScroll: true });
    }
  }

  if (!reference) {
    show('unknown');
    return;
  }

  var attempts = 0;
  var MAX_AUTO = 10;
  var timer = null;

  function renderPaid(data) {
    document.getElementById('r-no').textContent = data.receiptNo;
    document.getElementById('r-amount').textContent = data.amount;
    document.getElementById('r-email').textContent = data.emailMasked;
    document.getElementById('dl').setAttribute('href', data.downloadUrl);
    document.getElementById('dl-note').textContent =
      'Your link allows ' + data.downloadsLeft + ' download' + (data.downloadsLeft === 1 ? '' : 's') +
      '. Save the file somewhere safe once it has downloaded.';
    document.getElementById('paid-lead').textContent = data.emailed
      ? 'Thank you for buying Diplomacy Unveiled. We have emailed your receipt and download link too.'
      : 'Thank you for buying Diplomacy Unveiled. Your receipt email is on its way.';
    show('paid');
  }

  function check() {
    clearTimeout(timer);
    attempts += 1;

    fetch('/api/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reference: reference }),
    })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (body) {
          return { status: res.status, body: body };
        });
      })
      .then(function (result) {
        var body = result.body;
        if (body.state === 'paid') return renderPaid(body);
        if (body.state === 'paid_delayed') {
          document.getElementById('d-email').textContent = body.emailMasked;
          document.getElementById('d-no').textContent = body.receiptNo;
          return show('delayed');
        }
        if (body.state === 'failed') return show('failed');
        if (body.state === 'unknown') return show('unknown');
        if (body.state === 'pending') {
          // The buyer backed out on the payment page (untrusted hint, only used to pick the message).
          if (returnStatus === 'cancelled' || returnStatus === 'failed') return show('failed');
          if (attempts < MAX_AUTO) {
            timer = setTimeout(check, 8000);
            return undefined;
          }
          return show('pending');
        }
        return show('error');
      })
      .catch(function () { show('error'); });
  }

  document.getElementById('recheck').addEventListener('click', function () {
    attempts = 0;
    show('checking');
    check();
  });
  document.getElementById('retry').addEventListener('click', function () {
    attempts = 0;
    show('checking');
    check();
  });

  var resendBtn = document.getElementById('resend');
  var resendMsg = document.getElementById('resend-msg');
  resendBtn.addEventListener('click', function () {
    resendBtn.disabled = true;
    resendMsg.className = '';
    resendMsg.textContent = 'Sending...';
    fetch('/api/resend', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reference: reference }),
    })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (body) {
          return { ok: res.ok, body: body };
        });
      })
      .then(function (result) {
        if (result.ok) {
          resendMsg.className = 'msg-ok';
          resendMsg.textContent = 'Sent. It should arrive within a minute or two.';
        } else {
          resendMsg.className = 'msg-bad';
          resendMsg.textContent = (result.body && result.body.error) || 'We could not send it just now. Please try again shortly.';
        }
      })
      .catch(function () {
        resendMsg.className = 'msg-bad';
        resendMsg.textContent = 'We could not reach the server. Check your connection and try again.';
      })
      .then(function () { resendBtn.disabled = false; });
  });

  check();
})();
