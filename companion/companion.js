(() => {
  const launch = document.querySelector('#companion-launch');
  const dialog = document.querySelector('#companion-dialog');
  launch.addEventListener('click', () => {
    if (!dialog.open) dialog.showModal();
  });
  const avatar = document.querySelector('#companion-image');
  const avatarButton = document.querySelector('#companion-avatar-button');
  const form = document.querySelector('#companion-avatar-form');
  const photo = document.querySelector('#companion-photo');
  const status = document.querySelector('#companion-status');
  const makeActions = document.querySelector('#companion-make-actions');
  const reset = document.querySelector('#companion-reset');
  const submit = form.querySelector('button[type=submit]');
  const defaultSrc = avatar.getAttribute('src');
  const defaultAlt = avatar.alt;
  const imageTypes = ['image/jpeg', 'image/png', 'image/webp'];
  const jobKey = 'zhangsheng.companion.job';
  const savedKey = 'zhangsheng.companion.saved';
  const recovery = new URLSearchParams(location.hash.slice(1)).get('restore-companion');
  if (/^[a-f0-9]{64}$/.test(recovery || '')) {
    localStorage.setItem(savedKey, recovery);
    history.replaceState(null, '', location.pathname + location.search);
  }
  const endpoint = '/api/companion/avatar';
  let customSrc;
  let customFrames;
  let customSize;
  let defaultIdle = defaultSrc;
  let customExtra = [];
  let actionTimer;
  let playing = false;
  let firstMotion = true;
  let lastMotion;
  let remaining = [];
  let actionSignature;
  let timer;
  let job = localStorage.getItem(jobKey);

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
      avatar.src = customSrc;
    } finally {
      URL.revokeObjectURL(source);
    }
    avatar.alt = '根据家人照片生成的 Q 版伴学管家';
    reset.hidden = false;
  }

  async function restoreSavedImage() {
    const saved = localStorage.getItem(savedKey);
    if (!saved) return;
    const stillRelevant = () => localStorage.getItem(savedKey) === saved;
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

  async function checkJob(id) {
    if (id !== job) return;
    setBusy(true);
    status.textContent = '正在后台制作。现在可以关闭网页，下次用这个浏览器回来查看。';
    try {
      const response = await fetch(endpoint, {
        headers: { 'X-Companion-Job': id }, signal: AbortSignal.timeout(15_000),
      });
      if (id !== job) return;
      if (response.status === 202) {
        timer = setTimeout(() => checkJob(id), 3000);
        return;
      }
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        if (response.status === 404 || response.status === 422) forgetJob();
        const message = result.error || '暂时无法查看形象，请稍后再打开管家。';
        status.textContent = response.status === 422 && photo.files.length
          ? message + ' 已保留选中的照片，可以直接再点「生成形象」。'
          : message;
      } else {
        const image = await response.blob();
        if (id !== job) return;
        if (!imageTypes.includes(image.type)) throw new Error('Unexpected response');
        await showSavedImage(image, () => id === job);
        if (id !== job) return;
        localStorage.setItem(savedKey, id);
        customExtra = [];
        void loadActions(id);
        forgetJob();
        form.reset();
        status.textContent = '形象做好了，已换到管家上。';
      }
    } catch {
      status.textContent = '暂时连不上生图服务，请稍后再打开管家查看。';
    }
    setBusy(false);
  }

  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let animation;
  let frameTimer;
  let defaultFrames;
  const defaultSize = measureFrame(defaultSrc);
  Promise.all([defaultSize, loadSheet('companion/jump-poses.png')]).then(async ([standing, sheet]) => {
    const idle = drawFrame(standing, standing);
    defaultFrames = [idle, ...await fitFrames(splitFrames(sheet, 3, false), standing, true)];
    defaultIdle = idle;
    if (!customSrc && !playing) avatar.src = defaultIdle;
  }).catch(() => {});

  let defaultExtra = [];
  async function loadSheet(source) {
    const sheet = new Image();
    sheet.src = source;
    await sheet.decode();
    return sheet;
  }

  Promise.all([loadSheet('companion/extra-poses.png'), defaultSize]).then(async ([sheet, standing]) => {
    const row = document.createElement('canvas');
    row.width = sheet.naturalWidth;
    row.height = sheet.naturalHeight / 5;
    const ctx = row.getContext('2d');
    defaultExtra = await Promise.all(Array.from({ length: 5 }, (_, index) => {
      ctx.clearRect(0, 0, row.width, row.height);
      ctx.drawImage(sheet, 0, -index * row.height);
      return fitFrames(splitFrames(row, 3, false), standing, index === 2, index === 1 || index === 4);
    }));
  }).catch(() => {});

  async function loadActions(id) {
    clearTimeout(actionTimer);
    const endpoint = '/api/companion/actions';
    const headers = { 'X-Companion-Job': id };
    const standing = customSize;
    const idle = customSrc;
    if (!standing || !idle) return;
    try {
      const results = await Promise.all(Array.from({ length: 5 }, async (_, index) => {
        const response = await fetch(endpoint + '/' + index, { headers });
        if (response.status === 202) return { pending: true };
        if (response.status !== 200) return {};
        const url = URL.createObjectURL(await response.blob());
        try {
          const sheet = await loadSheet(url);
          const frames = sheet.naturalWidth === 2 * sheet.naturalHeight
            ? await fitFrames(splitFrames(sheet, 4, false).slice(1), standing, index === 2, index === 1 || index === 4)
            : [idle, ...(await fitFrames(splitFrames(sheet, 1, false), standing, index === 2, index === 1 || index === 4)), idle];
          return { frames };
        } finally {
          URL.revokeObjectURL(url);
        }
      }));
      if (localStorage.getItem(savedKey) !== id) return;
      customExtra = results.map(result => result.frames).filter(Boolean);
      const pending = results.some(result => result.pending);
      makeActions.hidden = customExtra.length === 5;
      makeActions.disabled = pending;
      makeActions.textContent = pending ? '正在制作动作…' : '为这个管家生成五个动作';
      if (pending) actionTimer = setTimeout(() => loadActions(id), 5000);
      else if (status.textContent === '正在后台制作动作。') {
        status.textContent = customExtra.length === 5
          ? '五个动作做好了。'
          : '已加入 ' + customExtra.length + ' 个动作，可以重试未完成的动作。';
      }
    } catch {
      if (localStorage.getItem(savedKey) === id) makeActions.disabled = false;
    }
  }

  makeActions?.addEventListener('click', async () => {
    const id = localStorage.getItem(savedKey);
    if (!id || makeActions.disabled) return;
    makeActions.disabled = true;
    try {
      const response = await fetch('/api/companion/actions', {
        method: 'POST', headers: { 'X-Companion-Job': id },
      });
      if (response.status !== 202) {
        const result = await response.json();
        throw new Error(result.error);
      }
      status.textContent = '正在后台制作动作。';
      await loadActions(id);
    } catch (error) {
      status.textContent = error.message || '生成动作失败，请重试。';
      makeActions.disabled = false;
    }
  });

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
    const neckStart = Math.round(figureHeight * .27);
    const neckLimit = Math.round(figureHeight * .53);
    const radius = Math.max(1, Math.round(figureHeight * .008));
    let neck = Math.round(figureHeight * .38);
    let narrowest = Infinity;
    for (let y = neckStart; y <= neckLimit; y++) {
      let widthSum = 0;
      for (let offset = -radius; offset <= radius; offset++) {
        widthSum += spans[y + offset]?.width ?? width;
      }
      if (widthSum < narrowest) {
        neck = (spans[y]?.y ?? top + y) - top;
        narrowest = widthSum;
      }
    }
    return {
      image, left, top, neck, width: right - left + 1, height: figureHeight,
      head: headWidths[Math.floor(headWidths.length / 2)] || right - left + 1,
    };
  }

  function drawFrame(frame, standing, bentPose = false, matchHeadRatio = false) {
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
    if (matchHeadRatio) {
      const headHeight = Math.round(height * standing.neck / standing.height);
      ctx.drawImage(frame.image, frame.left, frame.top, frame.width, frame.neck,
        left, top, width, headHeight);
      ctx.drawImage(frame.image, frame.left, frame.top + frame.neck, frame.width, frame.height - frame.neck,
        left, top + headHeight, width, height - headHeight);
    } else {
      ctx.drawImage(frame.image, frame.left, frame.top, frame.width, frame.height,
        left, top, width, height);
    }
    return canvas.toDataURL('image/png');
  }

  async function fitFrames(sources, standing, bentPose, matchHeadRatio) {
    const frames = await Promise.all(sources.map(measureFrame));
    return frames.map(frame => drawFrame(frame, standing, bentPose, matchHeadRatio));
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

  avatarButton.addEventListener('click', () => {
    if (playing) return;
    const frames = customSrc ? customFrames : defaultFrames;
    const extra = customSrc ? customExtra : defaultExtra;
    const actions = extra.map((frames, index) => ({
      name: String(index), frames, order: [0, 1, 2], durations: [200, 320, 240],
    }));
    const jump = frames
      ? { name: 'jump', frames, order: [1, 2, 3], durations: [140, 260, 150], jump: true }
      : null;
    if (jump) actions.push(jump);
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
    function play(index, round) {
      const pose = action.order[index];
      if (pose === undefined) {
        if (round === 2) return stopJump();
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
    stopJump();
    launch.focus();
    document.dispatchEvent(new Event('companion:close'));
  });

  reset.addEventListener('click', () => {
    forgetJob();
    localStorage.removeItem(savedKey);
    stopJump();
    customSrc = undefined;
    customFrames = undefined;
    customSize = undefined;
    customExtra = [];
    clearTimeout(actionTimer);
    makeActions.hidden = true;
    avatar.src = defaultIdle;
    avatar.alt = defaultAlt;
    reset.hidden = true;
    status.textContent = '已换回默认形象。';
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
      void checkJob(id);
    } catch {
      status.textContent = '上传连接中断，正在检查是否已提交。';
      timer = setTimeout(() => checkJob(id), 1500);
    }
  });

  void restoreSavedImage();
  if (job) void checkJob(job);
})();
