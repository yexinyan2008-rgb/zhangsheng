(() => {
  const settingsButton = document.querySelector('#site-settings-button');
  const settings = document.querySelector('#site-settings');
  const settingsForm = document.querySelector('#site-settings-form');
  const greeting = document.querySelector('#companion-greeting');
  const genderKey = 'zhangsheng.settings.gender';
  const titles = new Map([['female', '奶奶'], ['male', '爷爷']]);
  let gender = localStorage.getItem(genderKey) || '';

  function updateGreeting() {
    greeting.textContent = (titles.get(gender) || '') + '您好，我是您的小管家';
  }

  function populateSettings() {
    settingsForm.elements.gender.value = titles.has(gender) ? gender : '';
    refreshCompanionChoices();
  }

  settingsButton.addEventListener('click', () => {
    populateSettings();
    settings.showModal();
  });
  document.addEventListener('family:prepare-settings', populateSettings);
  document.addEventListener('family:avatar-selected', () => {
    if (job) localStorage.setItem(keepSelectionKey, job);
  });
  settingsForm.addEventListener('submit', event => {
    if (event.submitter?.value !== 'save') return;
    gender = settingsForm.elements.gender.value;
    localStorage.setItem(genderKey, gender);
    updateGreeting();
    const choice = settingsForm.elements.companion.value;
    if (choice !== (localStorage.getItem(savedKey) || '')) selectCompanion(choice);
  });
  updateGreeting();

  const launch = document.querySelector('#companion-launch');
  const dialog = document.querySelector('#companion-dialog');
  launch.addEventListener('click', () => {
    if (!dialog.open) dialog.showModal();
  });
  const avatar = document.querySelector('#companion-image');
  const avatarButton = document.querySelector('#companion-avatar-button');
  const chatStart = document.querySelector('#companion-chat-start');
  const chatDialog = document.querySelector('#companion-chat-dialog');
  const chatAvatar = document.querySelector('#companion-chat-avatar');
  const chatHost = document.querySelector('#companion-chat-frame');
  const chatTemplate = document.querySelector('#companion-chat-template');

  chatStart.addEventListener('click', () => {
    if (chatDialog.open) return;
    chatAvatar.src = avatar.src;
    chatHost.replaceChildren(chatTemplate.content.cloneNode(true));
    chatDialog.showModal();
  });

  chatDialog.addEventListener('close', () => {
    chatHost.replaceChildren();
    chatAvatar.removeAttribute('src');
    window.speechSynthesis?.cancel();
    if (dialog.open) chatStart.focus();
  });

  window.addEventListener('message', event => {
    const frame = chatHost.querySelector('iframe');
    if (!chatDialog.open || !frame || event.source !== frame.contentWindow) return;
    if (event.data?.type !== 'zhangsheng-chat-course') return;
    const course = event.data.course;
    if (course !== 'wechat' && course !== 'alipay') return;
    chatDialog.close();
    dialog.close();
    document.querySelector('.course a[data-course="' + course + '"]').click();
  });
  const form = document.querySelector('#companion-avatar-form');
  const photo = document.querySelector('#companion-photo');
  const status = document.querySelector('#companion-status');
  const reset = document.querySelector('#companion-reset');
  const submit = form.querySelector('button[type=submit]');
  const defaultSrc = avatar.getAttribute('src');
  const defaultAlt = avatar.alt;
  const imageTypes = ['image/jpeg', 'image/png', 'image/webp'];
  const jobKey = 'zhangsheng.companion.job';
  const keepSelectionKey = 'zhangsheng.companion.keep-selection';
  const failureKey = 'zhangsheng.companion.last-failure';
  const savedKey = 'zhangsheng.companion.saved';
  const libraryKey = 'zhangsheng.companion.library';
  const validId = /^[a-f0-9]{64}$/;
  let familySettings = null;
  let delayedFamilySettings;
  const currentAvatar = () => familySettings?.avatar ?? localStorage.getItem(savedKey) ?? '';
  const recovery = new URLSearchParams(location.hash.slice(1)).get('restore-companion');
  rememberCompanion(localStorage.getItem(savedKey));
  if (validId.test(recovery || '')) {
    rememberCompanion(recovery);
    localStorage.setItem(savedKey, recovery);
    history.replaceState(null, '', location.pathname + location.search);
  }
  const endpoint = '/api/companion/avatar';
  let customSrc;
  let customFrames;
  let customSize;
  let defaultIdle = defaultSrc;
  let customExtra = [];
  let playing = false;
  let firstMotion = true;
  let lastMotion;
  let remaining = [];
  let actionSignature;
  let timer;
  let job = localStorage.getItem(jobKey);

  function companionLibrary() {
    try {
      const ids = JSON.parse(localStorage.getItem(libraryKey) || '[]');
      return Array.isArray(ids) ? ids.filter(id => typeof id === 'string' && validId.test(id)) : [];
    } catch {
      return [];
    }
  }

  function rememberCompanion(id) {
    if (!id || !validId.test(id)) return;
    const ids = companionLibrary();
    if (!ids.includes(id)) localStorage.setItem(libraryKey, JSON.stringify([...ids, id]));
  }

  function refreshCompanionChoices() {
    const choice = settingsForm.elements.companion;
    const saved = currentAvatar();
    choice.replaceChildren(new Option('初始红斗篷', ''));
    companionLibrary().forEach((id, index) => choice.add(new Option('已保存形象 ' + (index + 1), id)));
    if (saved && !companionLibrary().includes(saved)) choice.add(new Option('家庭同步形象', saved));
    choice.value = saved;
  }

  function selectCompanion(id, persist = true) {
    if (persist && job) localStorage.setItem(keepSelectionKey, job);
    if (id) {
      if (persist) localStorage.setItem(savedKey, id);
      void restoreSavedImage();
      return;
    }
    if (persist) localStorage.removeItem(savedKey);
    stopJump();
    customSrc = undefined;
    customFrames = undefined;
    customSize = undefined;
    customExtra = [];
    avatar.src = defaultIdle;
    avatar.alt = defaultAlt;
    reset.hidden = true;
  }

  function applyFamilySettings(next) {
    const before = currentAvatar();
    familySettings = next;
    gender = next?.gender ?? localStorage.getItem(genderKey) ?? '';
    updateGreeting();
    if (before !== currentAvatar()) selectCompanion(currentAvatar(), false);
  }

  document.addEventListener('family:settings', event => {
    if (playing && event.detail) delayedFamilySettings = event.detail;
    else {
      delayedFamilySettings = undefined;
      applyFamilySettings(event.detail);
    }
  });

  document.querySelector('#site-remake-companion').addEventListener('click', () => {
    settings.close();
    launch.click();
    document.querySelector('#companion-creation').open = true;
    if (!photo.disabled) photo.focus();
  });

  function setBusy(busy) {
    submit.disabled = photo.disabled = reset.disabled = busy;
  }

  function forgetJob() {
    clearTimeout(timer);
    job = null;
    localStorage.removeItem(jobKey);
  }

  async function showSavedImage(image, stillRelevant) {
    const source = URL.createObjectURL(image);
    try {
      const sheet = new Image();
      sheet.src = source;
      await sheet.decode();
      if (!stillRelevant()) return;
      if (sheet.naturalHeight > sheet.naturalWidth) {
        throw new Error('Invalid action sheet');
      }
      const rawFrames = splitFrames(sheet, sheet.naturalWidth === 2 * sheet.naturalHeight ? 4 : 1, true);
      const standing = await measureFrame(rawFrames[0]);
      const idle = drawFrame(standing, standing);
      const frames = rawFrames.length > 1
        ? [idle, ...await fitFrames(rawFrames.slice(1), standing, true)]
        : null;
      if (!stillRelevant()) return;
      stopJump();
      customSize = standing;
      customFrames = frames;
      customSrc = idle;
      customExtra = [];
      avatar.src = customSrc;
    } finally {
      URL.revokeObjectURL(source);
    }
    avatar.alt = '制作完成的 Q 版伴学小管家';
    reset.hidden = false;
  }

  async function restoreSavedImage() {
    const saved = currentAvatar();
    if (!saved) return;
    const stillRelevant = () => currentAvatar() === saved;
    try {
      const response = await fetch(endpoint, {
        headers: { 'X-Companion-Job': saved }, signal: AbortSignal.timeout(15_000),
      });
      if (response.status === 200) {
        await showSavedImage(await response.blob(), stillRelevant);
        if (stillRelevant()) void loadActions(saved);
      }
    } catch {
      // A later page load can retry using the saved reference.
    }
  }

  async function checkJob(id, missingChecks = 0) {
    if (id !== job) return;
    setBusy(true);
    status.textContent = '正在制作小管家和五个动作，完成后会一起显示。现在可以关闭网页，下次用这个浏览器回来查看。';
    try {
      const response = await fetch(endpoint, {
        headers: { 'X-Companion-Job': id }, signal: AbortSignal.timeout(15_000),
      });
      if (id !== job) return;
      if (response.status === 202) {
        photo.value = '';
        timer = setTimeout(() => checkJob(id), 3000);
        return;
      }
      if (response.status === 404) {
        if (missingChecks < 2) {
          status.textContent = '正在确认生成结果。';
          timer = setTimeout(() => checkJob(id, missingChecks + 1), 2000);
          return;
        }
        // Keep the job reference so a restored service can return the result on a later visit.
        status.textContent = '暂时找不到这次生成结果，已保留当前小管家。';
      } else if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        const message = result.error || '暂时无法查看形象，请稍后再打开小管家。';
        if (response.status === 422) {
          photo.value = '';
          localStorage.setItem(failureKey, message);
          forgetJob();
        }
        status.textContent = message;
      } else {
        const localStanding = response.headers.get('X-Companion-Source') === 'local-standing';
        const image = await response.blob();
        if (id !== job) return;
        if (!imageTypes.includes(image.type)) throw new Error('Unexpected response');
        const shouldKeep = () => familySettings !== null || localStorage.getItem(keepSelectionKey) === id;
        if (!shouldKeep()) await showSavedImage(image, () => id === job && !shouldKeep());
        if (id !== job) return;
        if (shouldKeep()) {
          const publish = familySettings !== null && localStorage.getItem(keepSelectionKey) !== id;
          rememberCompanion(id);
          localStorage.removeItem(keepSelectionKey);
          forgetJob();
          form.reset();
          status.textContent = localStanding
            ? '本地制作的站立形象已保存。可在设置中选用。' : '新形象已保存。可在设置中选用。';
          if (publish) document.dispatchEvent(new CustomEvent('family:new-avatar', { detail: id }));
          setBusy(false);
          return;
        }
        rememberCompanion(id);
        localStorage.setItem(savedKey, id);
        localStorage.removeItem(failureKey);
        customExtra = [];
        void loadActions(id);
        forgetJob();
        form.reset();
        status.textContent = localStanding
          ? '本地制作的站立形象已保存并启用。' : '形象做好了，已换到小管家上。';
      }
    } catch {
      status.textContent = '暂时连不上生图服务，请稍后再打开小管家查看。';
    }
    setBusy(false);
  }

  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let animation;
  let frameTimer;
  let defaultFrames;
  let defaultExtra = [];

  async function loadSheet(source) {
    const sheet = new Image();
    sheet.src = source;
    await sheet.decode();
    return sheet;
  }

  async function prepareGroundedAction(sheet, standing, idle, index) {
    const useHeadScale = index === 1 || index === 2 || index === 4;
    if (sheet.naturalWidth === 2 * sheet.naturalHeight) {
      return fitFrames(splitFrames(sheet, 4, false).slice(1), standing, useHeadScale);
    }
    const [pose] = await fitFrames(splitFrames(sheet, 1, false), standing, useHeadScale);
    return [idle, pose, idle];
  }

  const defaultSize = measureFrame(defaultSrc).then(standing => {
    defaultIdle = drawFrame(standing, standing);
    if (!customSrc && !playing) avatar.src = defaultIdle;
    return standing;
  });
  Promise.all([defaultSize, loadSheet('companion/jump-poses.png?v=2')]).then(async ([standing, sheet]) => {
    defaultFrames = [defaultIdle, ...await fitFrames(splitFrames(sheet, 4, false).slice(1), standing, true)];
  }).catch(() => {});

  defaultSize.then(async standing => {
    defaultExtra = await Promise.all(Array.from({ length: 5 }, async (_, index) => {
      const sheet = await loadSheet('companion/default-action-' + index + '.png');
      return prepareGroundedAction(sheet, standing, defaultIdle, index);
    }));
  }).catch(() => {});

  async function loadActions(id) {
    const endpoint = '/api/companion/actions';
    const headers = { 'X-Companion-Job': id };
    const standing = customSize;
    const idle = customSrc;
    if (!standing || !idle) return;
    const stillRelevant = () => currentAvatar() === id && customSrc === idle && customSize === standing;
    let pending = [0, 1, 2, 3, 4];
    while (pending.length && stillRelevant()) {
      const results = await Promise.allSettled(pending.map(async index => {
        const response = await fetch(endpoint + '/' + index, { headers, signal: AbortSignal.timeout(15_000) });
        if (response.status === 202) return index;
        if (response.status !== 200) return null;
        const url = URL.createObjectURL(await response.blob());
        try {
          const frames = await prepareGroundedAction(await loadSheet(url), standing, idle, index);
          if (stillRelevant()) customExtra[index] = frames;
        } finally {
          URL.revokeObjectURL(url);
        }
        return null;
      }));
      pending = results.flatMap(result =>
        result.status === 'fulfilled' && result.value !== null ? [result.value] : []);
      if (pending.length) await new Promise(resolve => setTimeout(resolve, 5000));
    }
  }

  async function measureFrame(src) {
    const image = await loadSheet(src);
    const canvas = document.createElement('canvas');
    const width = canvas.width = image.naturalWidth;
    const height = canvas.height = image.naturalHeight;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(image, 0, 0);
    const { data } = ctx.getImageData(0, 0, width, height);
    const spans = [];
    let left = width;
    let right = 0;
    for (let y = 0; y < height; y++) {
      let start = width;
      let end = -1;
      for (let x = 0; x < width; x++) {
        if (data[(y * width + x) * 4 + 3] <= 48) continue;
        start = Math.min(start, x);
        end = x;
      }
      if (end < 0) continue;
      left = Math.min(left, start);
      right = Math.max(right, end);
      spans.push({ y, width: end - start + 1 });
    }
    if (!spans.length) throw new Error('Empty companion frame');
    const top = spans[0].y;
    const figureHeight = spans.at(-1).y - top + 1;
    const headWidths = spans
      .filter(row => row.y >= top + figureHeight * .12 && row.y <= top + figureHeight * .24)
      .map(row => row.width).sort((a, b) => a - b);
    return {
      image, left, top, width: right - left + 1, height: figureHeight,
      head: headWidths[Math.floor(headWidths.length / 2)] || right - left + 1,
    };
  }

  function drawFrame(frame, standing, bentPose = false) {
    const canvas = document.createElement('canvas');
    canvas.width = 560;
    canvas.height = 520;
    const standingScale = 450 / standing.height;
    const scale = bentPose
      ? standingScale * standing.head / frame.head
      : 450 / frame.height;
    const width = frame.width * scale;
    const height = frame.height * scale;
    const ctx = canvas.getContext('2d');
    const left = (canvas.width - width) / 2;
    const top = 494 - height;
    ctx.drawImage(frame.image, frame.left, frame.top, frame.width, frame.height,
      left, top, width, height);
    return canvas.toDataURL('image/png');
  }

  async function fitFrames(sources, standing, bentPose) {
    const frames = await Promise.all(sources.map(measureFrame));
    return frames.map(frame => drawFrame(frame, standing, bentPose));
  }

  function splitFrames(sheet, count, keyBackground) {
    const source = document.createElement('canvas');
    const width = source.width = sheet.naturalWidth || sheet.width;
    const height = source.height = sheet.naturalHeight || sheet.height;
    const ctx = source.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(sheet, 0, 0);
    const image = ctx.getImageData(0, 0, width, height);
    const occupied = new Uint8Array(width);
    for (let i = 0; i < image.data.length; i += 4) {
      const red = image.data[i];
      const green = image.data[i + 1];
      const blue = image.data[i + 2];
      if (keyBackground && Math.min(red, blue) >= 195 && green <= 80 && Math.abs(red - blue) <= 40) {
        image.data[i + 3] = 0;
      }
      if (image.data[i + 3] > 36) occupied[(i / 4) % width] = 1;
    }
    if (keyBackground) ctx.putImageData(image, 0, 0);

    const pitch = width / count;
    const cuts = [0];
    for (let cell = 1; cell < count; cell++) {
      const expected = Math.round(cell * pitch);
      let best = expected;
      let bestDistance = Infinity;
      const limit = Math.round(pitch * .35);
      for (let x = expected - limit; x <= expected + limit; x++) {
        if (occupied[x - 1] || occupied[x] || occupied[x + 1]) continue;
        const distance = Math.abs(x - expected);
        if (distance < bestDistance) {
          best = x;
          bestDistance = distance;
        }
      }
      cuts.push(best);
    }
    cuts.push(width);

    const bounds = cuts.slice(0, -1).map((cut, index) => {
      let left = cut;
      let right = cuts[index + 1];
      while (left < right - 1 && !occupied[left]) left++;
      while (right > left + 1 && !occupied[right - 1]) right--;
      return { left, width: right - left };
    });
    const frame = document.createElement('canvas');
    frame.width = Math.max(...bounds.map(bound => bound.width)) + 8;
    frame.height = height;
    const painter = frame.getContext('2d');
    return bounds.map(bound => {
      painter.clearRect(0, 0, frame.width, height);
      const offset = Math.floor((frame.width - bound.width) / 2);
      painter.drawImage(source, bound.left, 0, bound.width, height, offset, 0, bound.width, height);
      return frame.toDataURL('image/png');
    });
  }

  function stopJump() {
    playing = false;
    clearTimeout(frameTimer);
    animation?.cancel();
    avatar.src = customSrc || defaultIdle;
  }

  function finishMotion() {
    stopJump();
    if (delayedFamilySettings) {
      const next = delayedFamilySettings;
      delayedFamilySettings = undefined;
      applyFamilySettings(next);
    }
  }

  avatarButton.addEventListener('click', () => {
    if (playing) return;
    const frames = customSrc ? customFrames : defaultFrames;
    const extra = customSrc ? customExtra : defaultExtra;
    const actions = extra.flatMap((frames, index) => frames ? [{
      name: String(index), frames, order: [0, 1, 2], durations: [200, 320, 240],
    }] : []);
    const jump = frames
      ? { name: 'jump', frames, order: [1, 2, 3], durations: [140, 260, 150], jump: true }
      : null;
    if (jump) actions.push(jump);
    if (!actions.length) {
      const height = reduceMotion.matches ? 4 : 22;
      playing = true;
      animation = avatar.animate([
        { transform: 'translateY(0)', easing: 'ease-out' },
        { transform: 'translateY(-' + height + 'px)', easing: 'ease-in' },
        { transform: 'translateY(0)' },
      ], { duration: 440, iterations: 2 });
      animation.onfinish = finishMotion;
      avatarButton.dispatchEvent(new CustomEvent('companion:motion', { detail: { name: 'idle' } }));
      return;
    }
    const signature = actions.map(action => action.name).join(',');
    if (actionSignature !== signature) {
      actionSignature = signature;
      remaining = [];
    }
    let action = firstMotion ? jump : null;
    firstMotion = false;
    if (!action) {
      if (!remaining.length) remaining = actions.map(item => item.name);
      const choices = remaining.filter(name => name !== lastMotion);
      const available = choices.length ? choices : remaining;
      const name = available[Math.floor(Math.random() * available.length)];
      action = actions.find(item => item.name === name);
    }
    lastMotion = action.name;
    remaining = remaining.length
      ? remaining.filter(name => name !== action.name)
      : actions.filter(item => item.name !== action.name).map(item => item.name);
    playing = true;
    avatarButton.dispatchEvent(new CustomEvent('companion:motion', { detail: { name: action.name } }));
    function play(index, round) {
      const pose = action.order[index];
      if (pose === undefined) {
        if (round === 2) return finishMotion();
        animation?.cancel();
        avatar.src = customSrc || defaultIdle;
        frameTimer = setTimeout(() => play(0, 2), 130);
        return;
      }
      avatar.src = action.frames[pose];
      const duration = action.durations[index];
      if (action.jump && pose === 2) {
        animation = avatar.animate([
          { transform: 'translateY(-5px)', easing: 'ease-out' },
          { transform: 'translateY(-22px)', easing: 'ease-in' },
          { transform: 'translateY(-5px)' },
        ], duration);
      }
      frameTimer = setTimeout(() => play(index + 1, round), duration);
    }
    play(0, 1);
  });

  launch.addEventListener('click', () => {
    firstMotion = true;
    lastMotion = undefined;
    remaining = [];
    if (job && !submit.disabled) void checkJob(job);
    if (!customSrc) void restoreSavedImage();
    document.dispatchEvent(new CustomEvent('companion:open', {
      detail: { panel: document.querySelector('#companion-chat'), avatar },
    }));
  });

  dialog.addEventListener('close', () => {
    finishMotion();
    launch.focus();
    document.dispatchEvent(new Event('companion:close'));
  });

  reset.addEventListener('click', () => {
    if (familySettings !== null) {
      status.textContent = '请在右上角设置里选择「初始红斗篷」并保存。';
      return;
    }
    selectCompanion('');
    status.textContent = '已换回初始红斗篷。之前的形象仍可在设置中选回。';
    photo.focus();
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const file = photo.files[0];
    if (!file || !imageTypes.includes(file.type) || file.size > 5 * 1024 ** 2) {
      status.textContent = '请选择 5 MB 以内的 JPEG、PNG 或 WebP 照片。';
      return;
    }
    setBusy(true);
    localStorage.removeItem(failureKey);
    status.textContent = '正在上传照片，请等提交成功后再关闭网页。';
    const id = Array.from(crypto.getRandomValues(new Uint8Array(32)),
      byte => byte.toString(16).padStart(2, '0')).join('');
    const previousJob = job;
    job = id;
    localStorage.setItem(jobKey, id);
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': file.type, 'X-Companion-Job': id },
        body: file,
        signal: AbortSignal.timeout(30_000),
      });
      if (response.status !== 202) {
        const result = await response.json().catch(() => ({}));
        forgetJob();
        if (previousJob) {
          job = previousJob;
          localStorage.setItem(jobKey, job);
        }
        status.textContent = result.error || '这个站点暂未开通照片生图。';
        setBusy(false);
        return;
      }
      photo.value = '';
      void checkJob(id);
    } catch {
      status.textContent = '上传连接中断，正在检查是否已提交。';
      timer = setTimeout(() => checkJob(id), 1500);
    }
  });

  void restoreSavedImage();
  if (job) void checkJob(job);
  else status.textContent = localStorage.getItem(failureKey) || '';
})();
