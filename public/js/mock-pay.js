(function () {
  'use strict';
  var reference = new URLSearchParams(window.location.search).get('reference');
  var out = document.getElementById('out');

  function pay(outcome) {
    fetch('/api/mock/pay', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reference: reference, outcome: outcome }),
    })
      .then(function (res) { return res.json(); })
      .then(function (body) {
        if (body.redirect) window.location.assign(body.redirect);
        else out.textContent = body.error || 'Something went wrong.';
      })
      .catch(function () { out.textContent = 'Could not reach the server.'; });
  }

  document.getElementById('ok').addEventListener('click', function () { pay('success'); });
  document.getElementById('bad').addEventListener('click', function () { pay('failed'); });
})();
