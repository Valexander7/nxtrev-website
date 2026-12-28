// Website chat that ends in an email.
// The visitor answers a few short questions in a chat window; the answers are
// sent to the sales inbox through Web3Forms (same key as the contact form).
// Nobody needs to be online: we reply by email.
(function () {
  var ACCESS_KEY = '66ab2b07-8d7e-4fae-b624-a1466b937641';
  var STORE = 'nxtrev_chat_v1';
  var SALES = 'sales@nxtrev.org';

  var TOPICS = ['Contact fingers', 'Test sockets', 'Pogo / Kelvin pins', 'Load boards', 'AccoTEST testers', 'Something else'];
  var PART_TOPICS = ['Contact fingers', 'Test sockets', 'Pogo / Kelvin pins', 'Load boards'];

  // The page a visitor is on suggests the likely topic.
  var path = location.pathname;
  var pageTopic = /test-sockets/.test(path) ? 'Contact fingers' : /accotest/.test(path) ? 'AccoTEST testers' : '';

  // Each step: the question, the answer key, optional quick replies, and when to skip it.
  var STEPS = [
    { key: 'topic', ask: 'Hi! Tell us what you need and we will reply by email. What can we help with?', chips: TOPICS },
    { key: 'package', ask: 'Which device package is it for? For example TO-247, TSSOP-56 or QFN 5x6.', chips: ['Not sure yet'], skip: skipPackage },
    { key: 'qty', ask: 'Roughly how many pieces do you need?', chips: ['Just a sample', 'Not sure yet'], skip: skipPackage },
    { key: 'details', ask: 'Anything else we should know? A part number, your handler or tester model, or a short description all help.', chips: ['Nothing else'] },
    { key: 'name', ask: 'Thanks. What is your name?' },
    { key: 'company', ask: 'Which company are you with?' },
    { key: 'email', ask: 'And your work email, so we can reply?', type: 'email' }
  ];

  // Package and quantity are only asked for physical parts.
  function skipPackage(a) {
    return PART_TOPICS.indexOf(a.topic) === -1;
  }

  function newDraft(open) {
    var id = window.crypto && crypto.randomUUID ? crypto.randomUUID() : Date.now();
    return { draftId: id, open: open, answers: {}, log: [], step: 0, sent: false };
  }

  var state = load() || newDraft(false);

  // ---- Build the widget ----
  var launcher = el('button', { type: 'button', class: 'nxc-launch', 'aria-expanded': 'false', 'aria-controls': 'nxc-panel' });
  launcher.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v11H8l-4 4V5z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg><span>Chat with us</span>';

  var panel = el('dialog', { id: 'nxc-panel', class: 'nxc-panel', 'aria-label': 'Chat with NXTREV' });
  panel.innerHTML =
    '<div class="nxc-head"><div><p class="nxc-title">NXTREV Sales</p><p class="nxc-sub">We reply by email</p></div>' +
    '<div class="nxc-head-actions"><button type="button" class="nxc-icon" data-act="restart" aria-label="Start over">' +
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12a8 8 0 1 0 2.3-5.6M4 4v4h4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg></button>' +
    '<button type="button" class="nxc-icon" data-act="close" aria-label="Close chat" autofocus>' +
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg></button></div></div>' +
    '<div class="nxc-log" role="log" aria-live="polite"></div>' +
    '<div class="nxc-chips"></div>' +
    '<form class="nxc-form"><label for="nxc-input" class="nxc-sr">Your reply</label>' +
    '<input id="nxc-input" class="nxc-input" autocomplete="off" placeholder="Type your reply">' +
    '<input type="checkbox" name="botcheck" class="nxc-sr" tabindex="-1" aria-hidden="true">' +
    '<button type="submit" class="nxc-send" aria-label="Send reply"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12h14M12 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button></form>' +
    '<p class="nxc-privacy">We use your answers to reply to you. <a href="/privacy.html">Privacy Notice</a></p>';

  document.body.appendChild(panel);
  document.body.appendChild(launcher);

  var logEl = panel.querySelector('.nxc-log');
  var chipsEl = panel.querySelector('.nxc-chips');
  var form = panel.querySelector('.nxc-form');
  var input = panel.querySelector('.nxc-input');
  var replyButton = form.querySelector('button[type="submit"]');
  var restartButton = panel.querySelector('[data-act="restart"]');
  var honeypot = panel.querySelector('[name=botcheck]');
  var closeButton = panel.querySelector('[data-act="close"]');
  var opener = launcher;
  var finePointer = window.matchMedia('(pointer: fine)');

  launcher.addEventListener('click', function () { openChat(launcher); });
  panel.addEventListener('click', function (e) {
    var act = e.target.closest('[data-act]');
    if (!act) return;
    if (act.dataset.act === 'close') closeChat();
    if (act.dataset.act === 'restart') restart(e);
  });
  panel.addEventListener('cancel', function (e) {
    e.preventDefault();
    closeChat();
  });
  // Any link or button with data-chat-open opens the chat (e.g. page CTAs).
  document.addEventListener('click', function (e) {
    var t = e.target.closest('[data-chat-open]');
    if (!t) return;
    e.preventDefault();
    var topic = t.getAttribute('data-chat-open');
    if (topic && state.step === 0 && !state.log.length) pageTopic = topic;
    openChat(t);
  });
  form.addEventListener('submit', function (e) {
    e.preventDefault();
    answer(input.value.trim());
  });

  render();
  if (state.sending) finishSend('unconfirmed');
  if (state.open) openChat();

  function openChat(trigger) {
    opener = trigger || launcher;
    document.dispatchEvent(new Event('nxtrev:chat-open'));
    if (!state.log.length) ask();
    panel.showModal();
    rememberOpen(true);
    if (trigger && finePointer.matches && !input.disabled) input.focus();
    scrollDown();
  }

  function closeChat() {
    panel.close();
    rememberOpen(false);
    var focusTarget = opener.isConnected && opener.getClientRects().length ? opener : launcher;
    focusTarget.focus();
  }

  function rememberOpen(open) {
    launcher.setAttribute('aria-expanded', open ? 'true' : 'false');
    state.open = open;
    save();
  }

  function restart(event) {
    if (state.sending) return;
    var focusInput = finePointer.matches || event.detail === 0;
    if (!focusInput) closeButton.focus();
    state = newDraft(true);
    input.value = '';
    render();
    ask();
    if (focusInput) input.focus();
  }

  function current() { return STEPS[state.step]; }

  function ask() {
    while (current() && current().skip && current().skip(state.answers)) state.step++;
    var s = current();
    if (!s) return review();
    push('bot', s.ask);
    renderChips();
  }

  function answer(text) {
    if (!text || state.sent) return;
    if (state.step >= STEPS.length) return; // waiting on Send / Edit
    var s = current();
    if (s.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) {
      push('you', text);
      push('bot', 'That email does not look right. Could you check it?');
      input.value = '';
      return;
    }
    state.answers[s.key] = text;
    push('you', text);
    input.value = '';
    state.step++;
    ask();
  }

  function review() {
    var a = state.answers;
    push('bot', 'Here is what we will send to our sales team:\n\n' + summary(a));
    renderChips(['Send', 'Start over']);
  }

  function summary(a) {
    var lines = ['Topic: ' + a.topic];
    if (a['package']) lines.push('Package: ' + a['package']);
    if (a.qty) lines.push('Quantity: ' + a.qty);
    if (a.details) lines.push('Details: ' + a.details);
    lines.push('Name: ' + a.name, 'Company: ' + a.company, 'Email: ' + a.email);
    return lines.join('\n');
  }

  function send() {
    if (honeypot.checked || state.sending || state.sent || state.unconfirmed || current()) return;
    var draft = state;
    state.sending = true;
    renderChips([]);
    push('bot', 'Sending…');
    var timeout = setTimeout(function () { finish('unconfirmed'); }, 20000);

    function finish(outcome) {
      if (state !== draft || !draft.sending) return;
      clearTimeout(timeout);
      finishSend(outcome);
    }

    submitInquiry(draft.answers).then(finish, function () { finish('unconfirmed'); });
  }

  async function submitInquiry(a) {
    var text = summary(a) + '\n\nPage: ' + location.href;
    var response = await fetch('https://api.web3forms.com/submit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        access_key: ACCESS_KEY,
        subject: 'Website chat - ' + a.topic + ' - ' + a.company,
        from_name: 'NXTREV Website Chat',
        replyto: a.email,
        name: a.name, company: a.company, email: a.email,
        topic: a.topic, 'package': a['package'] || '', quantity: a.qty || '',
        message: text,
        botcheck: ''
      })
    });
    var data = await response.json();
    if (response.ok && data && data.success === true) return 'sent';
    return data && data.success === false ? 'rejected' : 'unconfirmed';
  }

  function finishSend(outcome) {
    var a = state.answers;
    state.sending = false;
    state.sent = outcome === 'sent';
    state.unconfirmed = outcome === 'unconfirmed';
    var last = state.log[state.log.length - 1];
    if (last && last.who === 'bot' && last.text === 'Sending…') {
      state.log.pop();
      logEl.lastElementChild.remove();
    }
    if (state.sent) {
      push('bot', 'Sent. Thank you, ' + a.name.split(' ')[0] + '. We will reply to ' + a.email + '.');
    } else if (state.unconfirmed) {
      // A lost response can still mean delivery. Retrying could email sales twice.
      push('bot', 'We could not confirm your message went through. If you do not hear from us, you can email it instead:', mailtoHref(a));
    } else {
      push('bot', 'Sorry, that did not go through. You can send the same message by email instead:', mailtoHref(a));
    }
    renderChips(outcome === 'rejected' ? ['Send', 'Start over'] : ['Start over']);
  }

  function mailtoHref(a) {
    var text = summary(a) + '\n\nPage: ' + location.href;
    return 'mailto:' + SALES + '?subject=' + encodeURIComponent('Website chat - ' + a.topic) + '&body=' + encodeURIComponent(text);
  }

  // ---- Rendering ----
  function push(who, text, link) {
    state.log.push({ who: who, text: text, link: link || '' });
    save();
    renderMsg(state.log[state.log.length - 1]);
    scrollDown();
  }

  function renderMsg(m) {
    var b = el('div', { class: 'nxc-msg nxc-' + m.who });
    b.textContent = m.text;
    if (m.link) {
      var a = el('a', { href: m.link, class: 'nxc-link' });
      a.textContent = 'Email ' + SALES;
      b.appendChild(document.createElement('br'));
      b.appendChild(a);
    }
    logEl.appendChild(b);
  }

  function render() {
    logEl.innerHTML = '';
    state.log.forEach(renderMsg);
    if (state.sending) renderChips([]);
    else if (state.sent || state.unconfirmed) renderChips(['Start over']);
    else if (state.step >= STEPS.length) renderChips(['Send', 'Start over']);
    else renderChips();
  }

  function renderChips(list) {
    var s = current();
    var chips = list || (s && s.chips) || [];
    var waiting = state.sent || state.unconfirmed || state.step >= STEPS.length;
    var active = document.activeElement;
    var moveFocus = chipsEl.contains(active) || (waiting && active === input);
    if (!list && s && s.key === 'topic' && pageTopic) {
      chips = [pageTopic].concat(chips.filter(function (c) { return c !== pageTopic; }));
    }
    chipsEl.innerHTML = '';
    chips.forEach(function (c) {
      var btn = el('button', { type: 'button', class: 'nxc-chip' });
      btn.textContent = c;
      btn.addEventListener('click', function (e) {
        if (c === 'Send') return send();
        if (c === 'Start over') return restart(e);
        answer(c);
      });
      chipsEl.appendChild(btn);
    });
    input.disabled = waiting;
    replyButton.disabled = waiting;
    restartButton.disabled = !!state.sending;
    input.type = s && s.type === 'email' ? 'email' : 'text';
    input.placeholder = waiting ? '' : 'Type your reply';
    if (moveFocus) {
      var next = waiting ? chipsEl.querySelector('button') || closeButton : input;
      next.focus();
    }
    if (chips.length) scrollDown();
  }

  function scrollDown() { logEl.scrollTop = logEl.scrollHeight; }

  function el(tag, attrs) {
    var n = document.createElement(tag);
    for (var k in attrs) n.setAttribute(k, attrs[k]);
    return n;
  }

  function save() {
    try {
      // A response or a close in this tab must not replace a newer draft in another tab.
      if (state.step >= STEPS.length) {
        var saved = JSON.parse(localStorage.getItem(STORE));
        if (!saved || saved.draftId !== state.draftId) return;
      }
      if (state.sent) localStorage.removeItem(STORE);
      else localStorage.setItem(STORE, JSON.stringify(state));
    } catch (e) {}
  }
  function load() {
    try {
      var saved = JSON.parse(localStorage.getItem(STORE));
      if (!saved || !saved.sent) return saved;
      localStorage.removeItem(STORE);
    } catch (e) {}
    return null;
  }
})();
