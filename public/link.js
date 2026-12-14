'use strict';
(() => {
  // Telegram puts signed launch parameters in the fragment. Read once and
  // immediately clear it. No third-party scripts or persistent client storage.
  const launch = new URLSearchParams(location.hash.slice(1));
  let init = launch.get('tgWebAppData') || '';
  const inTelegram = !!init;
  const slot = new URLSearchParams(location.search).get('slot') ?? '';
  history.replaceState(null, '', location.pathname);
  launch.delete('tgWebAppData');
  let code = '';
  const attrs = document.documentElement.dataset;
  function theme(bg) {
    let dark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    if (/^#[0-9a-f]{6}$/i.test(bg ?? '')) {
      const [r, g, b] = bg
        .slice(1)
        .match(/../g)
        .map(s => parseInt(s, 16));
      dark = r * 299 + g * 587 + b * 114 < 128000;
    }
    attrs.tone = dark ? 'dark' : 'light';
  }
  try {
    theme(JSON.parse(launch.get('tgWebAppThemeParams'))?.bg_color);
  } catch {
    theme();
  }
  // Minimal native WebView protocol. Never send form data through the bridge.
  const hosts = ['https://web.telegram.org', 'https://webk.telegram.org', 'https://webz.telegram.org'];
  function post(eventType, eventData = {}) {
    if (!inTelegram) return;
    try {
      if (window.TelegramWebviewProxy?.postEvent) {
        window.TelegramWebviewProxy.postEvent(eventType, JSON.stringify(eventData));
        return;
      }
      const payload = JSON.stringify({ eventType, eventData });
      if (window.external?.notify) window.external.notify(payload);
      else if (window.parent !== window) {
        const parentOrigin =
          location.ancestorOrigins?.[0] || (document.referrer && new URL(document.referrer).origin);
        window.parent.postMessage(payload, hosts.includes(parentOrigin) ? parentOrigin : hosts[0]);
      }
    } catch {
      /* The HTML controls remain usable in older clients. */
    }
  }
  function colors() {
    post('web_app_set_header_color', { color: attrs.tone === 'dark' ? '#0b141a' : '#101f27' });
    post('web_app_set_background_color', { color: attrs.tone === 'dark' ? '#121c22' : '#ffffff' });
  }
  function receiveEvent(type, data) {
    if (type === 'theme_changed') {
      theme(data?.theme_params?.bg_color);
      colors();
    }
    if (type === 'back_button_pressed') document.querySelector('dialog[open]')?.close();
  }
  if (inTelegram) {
    window.Telegram = window.Telegram || {};
    window.Telegram.WebView = { receiveEvent };
    window.TelegramGameProxy = { receiveEvent };
    window.TelegramGameProxy_receiveEvent = receiveEvent;
    window.addEventListener('message', e => {
      if (e.source !== window.parent || !hosts.includes(e.origin)) return;
      try {
        const event = typeof e.data === 'string' ? JSON.parse(e.data) : e.data;
        receiveEvent(event.eventType, event.eventData);
      } catch {
        /* Other client events are ignored. */
      }
    });
    if (window.parent !== window) post('iframe_ready', { reload_supported: false });
    colors();
    post('web_app_ready');
    post('web_app_expand');
  }
  const el = id => document.getElementById(id);
  const form = document.querySelector('form');
  const inputs = () => Array.from(el('fields').querySelectorAll('input'));
  const sections = ['entry', 'loading', 'problem', 'done', 'progress'];
  let limit = 1,
    mode,
    first,
    sending = false;
  function show(id, focus = true) {
    for (const name of sections) el(name).hidden = name !== id;
    const finished = ['done', 'problem'].includes(id);
    el('back').hidden = inTelegram || !finished || !el('back').hasAttribute('href');
    el('close').hidden = !inTelegram || !finished;
    el('close').textContent = id === 'done' ? 'Готово' : 'Закрыть';
    if (finished)
      post('web_app_trigger_haptic_feedback', {
        type: 'notification',
        notification_type: id === 'done' ? 'success' : 'error',
      });
    if (focus) el(id).querySelector('h1')?.focus();
  }
  function returnLink(username) {
    if (/^[A-Za-z0-9_]{5,32}$/.test(username ?? '')) el('back').href = 'https://t.me/' + username;
  }
  function problem(reason, details) {
    code = '';
    el('reason').textContent = reason;
    el('details').textContent = details;
    if (mode === 'replace') el('retry').textContent = 'Закройте форму и снова выберите «Заменить» в /tokens.';
    if (!inTelegram) el('retry').hidden = true;
    if (!details) el('details').hidden = true;
    document.title = reason + ' · Invest Tags';
    show('problem');
  }
  function warn(text, field) {
    el('warning').textContent = text;
    el('warning').hidden = !text;
    if (field) {
      field.setAttribute('aria-invalid', 'true');
      field.focus();
    }
  }
  function numberRows() {
    const rows = Array.from(el('fields').children);
    rows.forEach((row, i) => {
      const field = row.querySelector('input'),
        label = row.querySelector('label');
      field.id = 'credential-' + i;
      label.htmlFor = field.id;
      label.textContent = mode === 'replace' ? 'Новый токен' : 'Токен №' + (i + 1);
      const button = row.querySelector('button');
      button.hidden = rows.length === 1;
      button.setAttribute('aria-label', 'Убрать поле ' + (i + 1));
    });
    el('more').hidden = rows.length >= limit;
    el('limit').hidden = rows.length < limit || mode === 'replace';
    el('limit').textContent =
      'За один раз можно добавить до ' + limit + ' токенов. Для остальных откройте форму ещё раз.';
  }
  function addRow(value = '') {
    const row = el('row').content.firstElementChild.cloneNode(true);
    const field = row.querySelector('input');
    field.value = value;
    field.setAttribute('aria-describedby', 'warning');
    field.addEventListener('input', () => {
      field.removeAttribute('aria-invalid');
      warn('');
    });
    field.addEventListener('paste', event => {
      const clip = event.clipboardData?.getData('text/plain');
      if (!clip) return;
      const lines = clip
        .split(/\r\n?|\n/)
        .map(x => x.trim())
        .filter(Boolean);
      if (lines.length <= 1 && clip.length <= 512) return;
      event.preventDefault();
      if (lines.length + inputs().length - 1 > limit || lines.some(s => s.length > 512)) {
        warn('Слишком много строк или слишком длинный токен. Проверьте вставку.', field);
        return;
      }
      field.removeAttribute('aria-invalid');
      field.value = lines.shift() ?? '';
      for (const line of lines) addRow(line);
      warn('');
    });
    row.querySelector('button').addEventListener('click', () => {
      field.value = '';
      row.remove();
      numberRows();
      warn('');
      inputs().at(-1).focus();
    });
    el('fields').append(row);
    numberRows();
    return field;
  }

  let duckTimer;
  el('duck').addEventListener('click', () => {
    clearTimeout(duckTimer);
    el('duck').classList.add('quack');
    post('web_app_trigger_haptic_feedback', { type: 'impact', impact_style: 'light' });
    duckTimer = setTimeout(() => el('duck').classList.remove('quack'), 1150);
  });
  el('close').addEventListener('click', () => {
    code = '';
    clearFields();
    post('web_app_close');
  });
  for (const button of document.querySelectorAll('[data-dialog]')) {
    button.addEventListener('click', () => {
      el(button.dataset.dialog).showModal();
      post('web_app_setup_back_button', { is_visible: true });
    });
  }
  for (const dialog of document.querySelectorAll('dialog')) {
    dialog.addEventListener('close', () => post('web_app_setup_back_button', { is_visible: false }));
  }
  for (const button of document.querySelectorAll('.dismiss')) {
    button.addEventListener('click', () => button.closest('dialog').close());
  }
  el('more').addEventListener('click', () => {
    if (inputs().length < limit) addRow().focus();
  });
  function clearFields() {
    for (const field of inputs()) field.value = '';
    form.reset();
  }
  window.addEventListener('pagehide', () => {
    clearFields();
    code = '';
    init = '';
  });
  async function send(path, body) {
    const response = await fetch(path, {
      method: 'POST',
      body,
      redirect: 'error',
      mode: 'same-origin',
      cache: 'no-store',
      credentials: 'omit',
    });
    if (!response.headers.get('content-type')?.startsWith('application/json')) throw new Error('Network');
    return [response.ok, await response.json()];
  }
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (sending || !code) return;
    const seen = new Set();
    for (const field of inputs()) {
      const t = field.value.trim();
      if (!/^[!-~]{10,512}$/.test(t)) return warn('Проверьте токен. Нужна одна строка без пробелов.', field);
      if (seen.has(t)) return warn('Этот токен уже есть в форме.', field);
      seen.add(t);
      field.value = t;
    }
    seen.clear();
    sending = true;
    const body = new URLSearchParams(new FormData(form));
    body.set('code', code);
    code = '';
    clearFields();
    show('progress');
    try {
      const [ok, data] = await send('/connect', body);
      returnLink(data.username);
      if (!ok) {
        const prefix = data.index ? 'Токен №' + data.index + '. ' : '';
        return problem('Не удалось подключить', prefix + data.error);
      }
      el('success').textContent =
        mode === 'replace' ? 'Токен заменён' : first ? 'Счета подключены' : 'Подключения обновлены';
      el('delivery').textContent = data.notified
        ? 'Бот отправил подтверждение в Telegram.'
        : 'Всё сохранено. Telegram не подтвердил доставку сообщения. Повторять подключение не нужно.';
      el('tag').textContent = data.noTag
        ? '/profit в чате'
        : data.tagPending
          ? 'обновляется'
          : data.tag || 'не установлен';
      el('count').textContent = data.count;
      el('total').textContent = data.tokenCount;
      data.values.forEach((value, i) => {
        const target = el(i ? 'year' : 'month');
        target.textContent = value.replace(/^~/, '');
        if (value.includes('-')) target.classList.add('negative');
        if (value.includes('+')) target.classList.add('positive');
      });
      const notes = [];
      if (data.noTag)
        notes.push('Администраторы и владелец могут показать свои проценты командой /profit в группе.');
      if (data.overlap) notes.push('Повторяющиеся счета учтены один раз.');
      if (data.paused) notes.push('Для части счетов нужен новый доступ. Публикация приостановлена.');
      else if (data.stamp) notes.push('Снимок — ' + data.stamp + '.');
      const periods = data.values.flatMap((x, i) => (x.startsWith('~') ? [i ? 365 : 30] : []));
      if (periods.length)
        notes.push('За ' + periods.join(' и ') + ' дней дана оценка по операциям и котировкам.');
      el('explanation').textContent = notes.join(' ');
      document.title = el('success').textContent + ' · Invest Tags';
      show('done');
    } catch {
      problem('Связь прервалась', 'Перед повторным подключением проверьте /status в личке бота.');
    } finally {
      body.delete('token');
      body.delete('code');
    }
  });

  async function start() {
    show('loading', false);
    try {
      const body = new URLSearchParams({ init, slot });
      init = '';
      const pending = send('/link', body);
      body.delete('init');
      const [ok, info] = await pending;
      returnLink(info.username);
      if (!ok) {
        if (!inTelegram)
          return problem('Подключение счетов', 'В личке бота нажмите «Подключить» или отправьте /connect.');
        return problem('Не удалось открыть форму', info.error);
      }
      code = info.code;
      el('group').textContent = info.group ? ' «' + info.group + '»' : '';
      mode = info.mode;
      first = info.first;
      limit = mode === 'replace' ? 1 : info.batch;
      if (mode === 'replace') {
        el('heading').textContent = 'Заменить токен №' + info.number;
        el('subtitle').textContent = 'Старый токен останется доступен до успешной проверки нового.';
        el('submit').querySelector('span').textContent = 'Заменить';
      } else if (!first) {
        el('heading').textContent = 'Добавить токены';
        el('subtitle').textContent = 'Новые счета войдут в общий портфель. Прежние подключения сохранятся.';
        el('submit').querySelector('span').textContent = 'Добавить';
      }
      addRow();
      show('entry', false);
    } catch {
      init = '';
      problem('Сервис недоступен', 'Проверьте сеть и повторите попытку позже.');
    }
  }
  start();
})();
