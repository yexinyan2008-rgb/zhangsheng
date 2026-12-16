(() => {
  const key = 'zhangsheng.records';
  const pendingKey = 'zhangsheng.family.pending-records';
  const roleKey = 'zhangsheng.family.role';
  const apps = { wechat: '微信教学', alipay: '支付宝教学' };
  const metrics = ['total', 'clicks', 'minClicks', 'heardMs', 'totalMs', 'avgGapSec'];
  const maxRecords = 200;
  let memory = [];
  let canStore = true;
  let syncing;

  function storedRole() {
    try { return window.localStorage.getItem(roleKey); } catch { return null; }
  }

  const onlineSite = ['http:', 'https:'].includes(location.protocol);
  const publicSite = onlineSite && document.documentElement.dataset.publicRecords === 'enabled';
  if (publicSite) {
    for (const notice of document.querySelectorAll('[data-public-notice]')) notice.hidden = false;
  }
  const hasFamily = () => ['child', 'elder'].includes(storedRole());
  const validId = id => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id);
  const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)),
    byte => byte.toString(16).padStart(2, '0')).join('');

  function pending() {
    try {
      const value = JSON.parse(window.localStorage.getItem(pendingKey) || '[]');
      return Array.isArray(value) ? value.filter(record => validRecord(record) && validId(record.id)) : [];
    } catch { return []; }
  }

  function writePending(records) {
    try { window.localStorage.setItem(pendingKey, JSON.stringify(records)); } catch {}
  }

  let publishing;
  let retryAfter = 0;
  function publishPending() {
    if (!publicSite || publishing || Date.now() < retryAfter) return publishing;
    const queue = read().filter(record => record.publicPending && validId(record.id));
    if (!queue.length) return;
    publishing = (async () => {
      for (const record of queue.reverse()) {
        const { id, app, t } = record;
        const payload = { id, app, t };
        for (const name of metrics) payload[name] = record[name];
        const response = await fetch('/api/public/records', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload), signal: AbortSignal.timeout?.(8000), keepalive: true
        });
        if (response.status === 429) retryAfter = Date.now() + 60000;
        if (!response.ok && response.status !== 400) break;
        write(read().map(entry => entry.id === id ? { ...entry, publicPending: false } : entry));
      }
    })().catch(() => {}).finally(() => { publishing = null; });
    return publishing;
  }

  function syncPending() {
    return Promise.all([publishPending(), syncFamily()]);
  }

  function syncFamily() {
    if (syncing || !onlineSite || !hasFamily()) return syncing;
    syncing = (async () => {
      let records = read();
      if (records.some(record => !validId(record.id))) {
        records = records.map(record => validId(record.id) ? record : { ...record, id: newId() });
        write(records);
      }
      const queue = new Map(pending().map(record => [record.id, record]));
      for (const record of records) {
        if (!record.synced) queue.set(record.id, record);
      }
      for (const record of [...queue.values()].sort((a, b) => b.t - a.t)) {
        if (!hasFamily()) break;
        const response = await fetch('/api/family/records', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(record), signal: AbortSignal.timeout?.(8000), keepalive: true
        });
        if (response.status === 400) continue;
        if (!response.ok) break;
        write(read().map(item => item.id === record.id ? { ...item, synced: true } : item));
        writePending(pending().filter(item => item.id !== record.id));
      }
    })().catch(() => {}).finally(() => { syncing = null; });
    return syncing;
  }

  function validRecord(record) {
    return record && Object.hasOwn(apps, record.app) &&
      Number.isSafeInteger(record.t) && record.t >= 0 && !Number.isNaN(new Date(record.t).getTime()) &&
      metrics.every(name => Number.isFinite(record[name]) && record[name] >= 0);
  }

  function read() {
    if (!canStore) return memory;
    let stored;
    try {
      stored = window.localStorage.getItem(key);
    } catch {
      canStore = false;
      return memory;
    }
    try {
      const value = JSON.parse(stored || '[]');
      return Array.isArray(value) ? value.filter(validRecord) : [];
    } catch {
      return [];
    }
  }

  function save(app, score) {
    const record = { app, t: Date.now() };
    for (const name of metrics) record[name] = score?.[name];
    if (!validRecord(record)) return;
    if (typeof score.comment === 'string') record.comment = score.comment.slice(0, 450);

    if (window.parent !== window && window.location.href === 'about:srcdoc') {
      window.parent.postMessage({ type: 'zhangsheng-record', record }, '*');
      return;
    }
    record.id = newId();
    if (publicSite) record.publicPending = true;
    write([...read(), record].slice(-maxRecords));
    void syncPending();
  }

  function write(records) {
    memory = records;
    if (!canStore) return;
    try {
      window.localStorage.setItem(key, JSON.stringify(records));
    } catch {
      canStore = false;
    }
  }

  window.learningRecords = { save, syncPending };
  if (onlineSite) {
    window.addEventListener('online', syncPending);
    window.addEventListener('pageshow', syncPending);
    setInterval(() => { if (!document.hidden) void syncPending(); }, 10000);
  }

  const button = document.querySelector('#site-records-button');
  if (!button) return;
  const dialog = document.querySelector('#site-records');
  const list = document.querySelector('#site-records-list');
  const summaryButton = document.querySelector('#site-summary-button');
  const summaryDialog = document.querySelector('#site-summary');
  const summaryBody = document.querySelector('#site-summary-body');
  const formatSeconds = ms => (Math.round(ms / 100) / 10) + ' 秒';
  const formatTime = new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
  });

  function element(tag, className, text) {
    const node = document.createElement(tag);
    node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function renderCard(record) {
    const card = element('article', 'records-item');
    const header = element('div', 'records-head');
    header.append(
      element('span', 'records-tag records-' + record.app, apps[record.app]),
      element('time', 'records-time', formatTime.format(record.t))
    );
    const score = element('div', 'records-score');
    score.append(element('b', '', record.total), element('span', '', '分'));
    const data = element('div', 'records-data');
    const rows = [
      ['点击次数', record.clicks + ' / ' + record.minClicks],
      ['语音时长（估算）', formatSeconds(record.heardMs) + ' / ' + formatSeconds(record.totalMs)],
      ['平均反应', formatSeconds(record.avgGapSec * 1000)],
    ];
    for (const [label, value] of rows) {
      const row = element('div', 'records-data-row');
      row.append(element('span', '', label), element('span', 'records-data-value', value));
      data.append(row);
    }
    card.append(header, score, data);
    if (record.comment) card.append(element('p', 'records-comment', record.comment));
    return card;
  }

  function summarize(records) {
    if (!records.length) return ['还没有学习记录，先学一课吧。'];

    const scores = records.map(record => record.total);
    const average = Math.round(scores.reduce((sum, score) => sum + score, 0) / scores.length);
    const best = Math.max(...scores);
    const lines = [`共完成 ${scores.length} 次练习，平均 ${average} 分，最高 ${best} 分。`];
    for (const [app, name] of Object.entries(apps)) {
      const count = records.filter(record => record.app === app).length;
      if (count) lines.push(`${name}练习了 ${count} 次。`);
    }
    lines.push('下次可以选一门想再熟悉的课，跟着提示慢慢练。');
    return lines;
  }

  const scopes = document.querySelector('#record-scopes');
  const allButton = document.querySelector('#all-records');
  const personalButton = document.querySelector('#personal-records');
  const scopeNote = document.querySelector('#record-scope-note');
  const summaryTitle = document.querySelector('#site-summary-title');
  let showPublic = publicSite;
  let reports = [];
  let reportMessage = '';
  let fetching;

  function visibleRecords() {
    if (showPublic) return reports;
    const records = read();
    const byId = new Map(hasFamily() ? reports.map(record => [record.id, record]) : []);
    for (const record of records) byId.set(record.id || record, record);
    return [...byId.values()].sort((a, b) => b.t - a.t);
  }

  function renderSummary() {
    const records = visibleRecords();
    summaryTitle.textContent = showPublic ? '全站学习总结' : '学习总结';
    const lines = !records.length && reportMessage ? [reportMessage] : summarize(records);
    summaryBody.replaceChildren(...lines.map(line => element('p', '', line)));
  }

  function renderRecords() {
    const records = visibleRecords();
    const contents = records.map(renderCard);
    if (publicSite) {
      scopes.hidden = false;
      allButton.setAttribute('aria-pressed', String(showPublic));
      personalButton.setAttribute('aria-pressed', String(!showPublic));
      personalButton.textContent = hasFamily() ? '本机与家庭' : '本机记录';
      const pendingCount = read().filter(record => record.publicPending).length;
      scopeNote.textContent = showPublic
        ? '所有访客可见，显示最近 200 次练习。' + (pendingCount ? '本机有 ' + pendingCount + ' 条待上传。' : '')
        : '本机保留每次练习的详细评语。';
    }
    if (reportMessage) contents.unshift(element('p', 'records-empty', reportMessage));
    if (!contents.length) contents.push(element('p', 'records-empty', '还没有学习记录，先学一课吧。'));
    list.replaceChildren(...contents);
    if (summaryDialog.open) renderSummary();
  }

  function refreshReports() {
    if ((!showPublic && !hasFamily()) || !dialog.open || fetching) return;
    const request = new AbortController();
    fetching = request;
    const timeout = setTimeout(() => request.abort(), 8000);
    const path = showPublic ? '/api/public/records' : '/api/family/records';
    fetch(path, { cache: 'no-store', signal: request.signal })
      .then(response => {
        if (!response.ok) throw new Error();
        return response.json();
      })
      .then(body => {
        if (fetching !== request) return;
        reports = body.records.filter(validRecord);
        reportMessage = '';
      })
      .catch(() => {
        if (fetching !== request) return;
        reportMessage = showPublic ? '暂时无法更新全站记录，可切换查看本机记录。' : '暂时无法读取家庭学习报告。';
      })
      .finally(() => {
        clearTimeout(timeout);
        if (fetching !== request) return;
        fetching = null;
        if (dialog.open) renderRecords();
      });
  }

  function selectScope(isPublic) {
    fetching?.abort();
    fetching = null;
    showPublic = isPublic;
    reports = [];
    reportMessage = showPublic ? '正在读取全站记录…' : hasFamily() ? '正在读取家庭学习报告…' : '';
    renderRecords();
    refreshReports();
  }

  allButton.addEventListener('click', () => selectScope(true));
  personalButton.addEventListener('click', () => selectScope(false));

  summaryButton.addEventListener('click', () => {
    renderSummary();
    summaryDialog.showModal();
    refreshReports();
  });

  button.addEventListener('click', () => {
    dialog.showModal();
    selectScope(publicSite);
  });
  setInterval(() => { if (!document.hidden) refreshReports(); }, 10000);
})();
