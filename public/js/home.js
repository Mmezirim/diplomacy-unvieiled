(function () {
  'use strict';

  var form = document.getElementById('checkout');
  var button = document.getElementById('pay');
  var formError = document.getElementById('form-error');
  var fields = {
    name: { input: document.getElementById('name'), err: document.getElementById('name-err') },
    email: { input: document.getElementById('email'), err: document.getElementById('email-err') },
  };
  var idleLabel = button.textContent;

  function setFieldError(key, message) {
    var f = fields[key];
    f.err.textContent = message || '';
    if (message) f.input.setAttribute('aria-invalid', 'true');
    else f.input.removeAttribute('aria-invalid');
  }

  function clearErrors() {
    setFieldError('name', '');
    setFieldError('email', '');
    formError.textContent = '';
  }

  function busy(on) {
    button.disabled = on;
    button.textContent = on ? 'Opening secure payment...' : idleLabel;
  }

  function validate(name, email) {
    var ok = true;
    if (name.length < 2) {
      setFieldError('name', 'Enter your full name.');
      ok = false;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
      setFieldError('email', 'Enter a valid email address, like name@example.com.');
      ok = false;
    }
    if (!ok) {
      var first = fields.name.input.getAttribute('aria-invalid') ? fields.name.input : fields.email.input;
      first.focus();
    }
    return ok;
  }

  Object.keys(fields).forEach(function (key) {
    fields[key].input.addEventListener('input', function () { setFieldError(key, ''); });
  });

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    clearErrors();

    var name = fields.name.input.value.replace(/\s+/g, ' ').trim();
    var email = fields.email.input.value.trim();
    if (!validate(name, email)) return;

    busy(true);
    fetch('/api/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: name, email: email }),
    })
      .then(function (res) {
        return res.json().then(function (body) { return { ok: res.ok, body: body }; });
      })
      .then(function (result) {
        if (result.ok && result.body.url) {
          window.location.assign(result.body.url);
          return;
        }
        busy(false);
        var body = result.body || {};
        if (body.field && fields[body.field]) {
          setFieldError(body.field, body.error);
          fields[body.field].input.focus();
        } else {
          formError.textContent = body.error || 'Something went wrong. Please try again.';
        }
      })
      .catch(function () {
        busy(false);
        formError.textContent = 'We could not reach the server. Check your connection and try again.';
      });
  });

  // Show the sticky buy bar on small screens until the purchase section is in view.
  var bar = document.getElementById('buybar');
  var buy = document.getElementById('buy');
  var barLink = bar && bar.querySelector('a');
  if (bar && buy && 'IntersectionObserver' in window) {
    var hero = document.querySelector('.hero');
    var heroGone = false;
    var buyVisible = false;

    function update() {
      var show = heroGone && !buyVisible;
      bar.classList.toggle('show', show);
      bar.setAttribute('aria-hidden', show ? 'false' : 'true');
      if (barLink) barLink.tabIndex = show ? 0 : -1;
    }

    new IntersectionObserver(function (entries) {
      heroGone = !entries[0].isIntersecting;
      update();
    }).observe(hero);

    new IntersectionObserver(function (entries) {
      buyVisible = entries[0].isIntersecting;
      update();
    }, { threshold: 0.1 }).observe(buy);
  }
})();
