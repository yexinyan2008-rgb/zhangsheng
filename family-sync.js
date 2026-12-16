(() => {
  const section = document.querySelector('#family-sync');
  if (!section || !['http:', 'https:'].includes(location.protocol)) return;
  const byId = id => document.getElementById(id);
  const form = byId('site-settings-form');
  const status = byId('family-status');
  const inviteField = byId('family-invite-url');
  const roleKey = 'zhangsheng.family.role';
  let invite = new URLSearchParams(location.hash.slice(1)).get('family-invite');
  if (invite !== null) history.replaceState(null, '', location.pathname + location.search);
  let role = null;
  let elderOnly = false;
  let localLogin = false;
  let settings = {};
  let refreshing;
  let busy = false;
  let editStart = {};
  let pendingAvatar;

  async function request(path, method = 'GET', data) {
    const response = await fetch('/api/family/' + path, {
      method, signal: AbortSignal.timeout?.(8000), cache: 'no-store',
      ...(data && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }),
    });
    const result = await response.json();
    if (!response.ok) throw Object.assign(new Error(result.error), { status: response.status });
    if (path === 'session') {
      elderOnly = response.headers.get('X-Zhangsheng-Elder-Preview') === '1';
      localLogin = result.localLogin && !elderOnly;
    }
    return result;
  }

  function updateView() {
    const elder = role === 'elder';
    byId('family-login').hidden = Boolean(role) || elderOnly || localLogin;
    byId('family-local-login').hidden = Boolean(role) || !localLogin;
    byId('family-join').hidden = Boolean(role) || !invite;
    byId('family-manage').hidden = role !== 'child';
    byId('family-logout').hidden = !role;
    byId('companion-creation').hidden = elder || elderOnly;
    for (const group of form.querySelectorAll('fieldset')) group.disabled = elder || elderOnly;
    form.querySelector('[value="save"]').hidden = elder || elderOnly;
    if (role !== 'child') showInvite('');
  }

  function showInvite(url) {
    inviteField.value = url;
    byId('family-invite-label').hidden = !url;
    byId('family-copy-invite').hidden = !url;
  }

  function setRole(next) {
    const changed = role !== next;
    if (changed) {
      settings = {};
      if (next !== 'child') pendingAvatar = undefined;
    }
    role = next;
    try {
      if (next) localStorage.setItem(roleKey, next);
      else localStorage.removeItem(roleKey);
    } catch {}
    updateView();
    return changed;
  }

  function applySettings() {
    document.dispatchEvent(new CustomEvent('family:settings', { detail: role === 'elder' ? { avatar: '', ...settings } : role ? settings : null }));
  }

  function prepareOpenSettings() {
    if (!byId('site-settings').open) return;
    document.dispatchEvent(new Event('family:prepare-settings'));
    editStart = formValues();
  }

  function refresh() {
    if (refreshing || busy) return refreshing;
    refreshing = (async () => {
      try {
        const session = await request('session');
        section.hidden = false;
        const roleChanged = setRole(session.role);
        settings = role ? (await request('settings')).settings : {};
        applySettings();
        if (roleChanged) prepareOpenSettings();
        if (role) void window.learningRecords?.syncPending();
        if (role === 'child') await publishAvatar();
        if (role && !busy && status.dataset.error !== 'true') {
          status.textContent = role === 'child' ? '子女端已登录。' : '此设备已连接家庭，学习记录会自动同步。';
        } else if (elderOnly && !invite && !role) {
          status.textContent = '要使用家庭同步，请用手机 Safari 打开子女发来的邀请链接。';
        }
      } catch (error) {
        if (error.status === 401) {
          setRole(null);
          applySettings();
        }
        if (!section.hidden && !busy) status.textContent = error.message || '暂时无法同步。';
      }
    })().finally(() => { refreshing = null; });
    return refreshing;
  }

  async function act(work) {
    if (busy) return;
    busy = true;
    status.dataset.error = 'false';
    try {
      await refreshing;
      await work();
    } catch (error) {
      status.dataset.error = 'true';
      status.textContent = error.message || '暂时无法同步。';
    } finally { busy = false; }
  }

  async function login(path, credentials) {
    const session = await request(path, 'POST', credentials);
    setRole(session.role);
    void window.learningRecords?.syncPending();
    settings = (await request('settings')).settings;
    applySettings();
    prepareOpenSettings();
    const selected = formValues().avatar;
    if (selected && !Object.hasOwn(settings, 'avatar')) {
      settings = (await request('settings', 'PATCH', { avatar: selected })).settings;
      applySettings();
    }
    status.textContent = '已连接为电脑管理端，可以生成手机邀请链接。';
    if (byId('site-settings').open) byId('family-new-invite').focus();
  }

  byId('family-local-login').addEventListener('click', () => void act(() => login('local-login', {})));
  byId('family-login').addEventListener('submit', event => {
    event.preventDefault();
    const input = byId('family-key');
    const key = input.value.trim();
    input.value = '';
    void act(() => login('login', { key }));
  });

  async function publishAvatar() {
    if (!pendingAvatar || role !== 'child') return;
    const avatar = pendingAvatar;
    settings = (await request('settings', 'PATCH', { avatar })).settings;
    if (pendingAvatar === avatar) pendingAvatar = undefined;
    applySettings();
  }

  document.addEventListener('family:new-avatar', event => {
    if (role !== 'child') return;
    pendingAvatar = event.detail;
    void act(publishAvatar);
  });

  byId('family-join').addEventListener('click', () => void act(async () => {
    const session = await request('join', 'POST', { invite });
    invite = null;
    setRole(session.role);
    void window.learningRecords?.syncPending();
    settings = (await request('settings')).settings;
    applySettings();
    prepareOpenSettings();
    status.textContent = '已连接家庭，可以开始练习。';
  }));

  byId('family-new-invite').addEventListener('click', () => void act(async () => {
    const result = await request('invite', 'POST', {});
    const url = new URL('/', result.elderOrigin || location.origin);
    url.hash = new URLSearchParams({ 'family-invite': result.invite }).toString();
    showInvite(url.href);
    status.textContent = '请把链接发给长辈。链接一天内有效，只能使用一次。';
  }));
  byId('family-copy-invite').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(inviteField.value);
      status.textContent = '已复制邀请链接。';
    } catch {
      inviteField.focus();
      inviteField.select();
      status.textContent = '链接已选中，可以手动复制。';
    }
  });
  byId('family-revoke').addEventListener('click', () => {
    if (!window.confirm('解除所有长辈设备？之后需要用新的邀请链接连接。')) return;
    void act(async () => {
      await request('devices', 'DELETE');
      showInvite('');
      status.textContent = '已解除长辈设备。';
    });
  });
  byId('family-logout').addEventListener('click', () => void act(async () => {
    await request('logout', 'POST', {});
    setRole(null);
    applySettings();
    status.textContent = '已退出此设备。';
    byId('site-settings').close();
  }));

  const formValues = () => ({ gender: form.elements.gender.value, avatar: form.elements.companion.value });
  byId('site-settings-button').addEventListener('click', () => { editStart = formValues(); });
  form.addEventListener('submit', event => {
    if (!role || event.submitter?.value !== 'save') return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (role !== 'child') return;
    const changes = Object.fromEntries(Object.entries(formValues()).filter(([name, value]) =>
      value !== editStart[name] || !Object.hasOwn(settings, name)));
    void act(async () => {
      if (Object.hasOwn(changes, 'avatar')) {
        pendingAvatar = undefined;
        document.dispatchEvent(new Event('family:avatar-selected'));
      }
      if (Object.keys(changes).length) settings = (await request('settings', 'PATCH', changes)).settings;
      applySettings();
      byId('site-settings').close();
    });
  }, true);

  void refresh()?.then(() => {
    if (!invite) return;
    section.hidden = false;
    status.textContent = role ? '此浏览器已连接家庭。请在长辈设备上打开邀请链接。' : '收到家庭邀请，请确认连接这台长辈设备。';
    if (!byId('site-settings').open) byId('site-settings-button').click();
  });
  window.addEventListener('online', refresh);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void refresh(); });
  setInterval(() => { if (!document.hidden) void refresh(); }, 10000);
})();
