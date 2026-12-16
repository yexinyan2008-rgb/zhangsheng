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

  function syncPending() {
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

  let reports = [];
  let reportMessage = '';
  let fetching;

  function visibleRecords() {
    const records = read();
    const byId = new Map(hasFamily() ? reports.map(record => [record.id, record]) : []);
    for (const record of records) byId.set(record.id || record, record);
    return [...byId.values()].sort((a, b) => b.t - a.t);
  }

  function renderSummary() {
    const records = visibleRecords();
    const lines = !records.length && hasFamily() && reportMessage ? [reportMessage] : summarize(records);
    summaryBody.replaceChildren(...lines.map(line => element('p', '', line)));
  }

  function renderRecords() {
    const records = visibleRecords();
    const contents = records.map(renderCard);
    if (hasFamily() && reportMessage) contents.unshift(element('p', 'records-empty', reportMessage));
    if (!contents.length) contents.push(element('p', 'records-empty', '还没有学习记录，先学一课吧。'));
    list.replaceChildren(...contents);
    if (summaryDialog.open) renderSummary();
  }

  function refreshReports() {
    if (!hasFamily() || !dialog.open || fetching) return;
    fetching = (async () => {
      try {
        const response = await fetch('/api/family/records', { cache: 'no-store', signal: AbortSignal.timeout?.(8000) });
        if (!response.ok) throw new Error();
        const data = await response.json();
        reports = data.records.filter(validRecord);
        reportMessage = '';
      } catch {
        reports = [];
        reportMessage = '暂时无法读取家庭学习报告，请稍后重试。';
      }
      if (dialog.open) renderRecords();
    })().finally(() => { fetching = null; });
  }

  summaryButton.addEventListener('click', () => {
    renderSummary();
    summaryDialog.showModal();
    refreshReports();
  });

  button.addEventListener('click', () => {
    reportMessage = hasFamily() ? '正在读取家庭学习报告…' : '';
    reports = [];
    renderRecords();
    dialog.showModal();
    refreshReports();
  });
  setInterval(() => { if (!document.hidden) refreshReports(); }, 10000);
})();
