(() => {
  const launch = document.querySelector('#companion-launch');
  const dialog = document.querySelector('#companion-dialog');
  const avatar = document.querySelector('#companion-image');
  const form = document.querySelector('#companion-avatar-form');
  const photo = document.querySelector('#companion-photo');
  const status = document.querySelector('#companion-status');
  const reset = document.querySelector('#companion-reset');
  const submit = form.querySelector('button[type=submit]');
  const defaultSrc = avatar.getAttribute('src');
  const defaultAlt = avatar.alt;
  const imageTypes = ['image/jpeg', 'image/png', 'image/webp'];
  const jobKey = 'zhangsheng.companion.job';
  const endpoint = '/api/companion/avatar';
  let customSrc;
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
        status.textContent = result.error || '暂时无法查看形象，请稍后再打开管家。';
      } else {
        const image = await response.blob();
        if (id !== job) return;
        if (!imageTypes.includes(image.type)) throw new Error('Unexpected response');
        if (customSrc) URL.revokeObjectURL(customSrc);
        customSrc = URL.createObjectURL(image);
        avatar.src = customSrc;
        avatar.alt = '根据家人照片生成的 Q 版伴学管家';
        reset.hidden = false;
        status.textContent = '形象做好了，已换到管家上。';
      }
    } catch {
      status.textContent = '暂时连不上生图服务，请稍后再打开管家查看。';
    }
    setBusy(false);
  }

  launch.addEventListener('click', () => {
    dialog.showModal();
    if (job && !submit.disabled && !customSrc) void checkJob(job);
    document.dispatchEvent(new CustomEvent('companion:open', {
      detail: { panel: document.querySelector('#companion-chat'), avatar },
    }));
  });
  dialog.addEventListener('close', () => {
    launch.focus();
    document.dispatchEvent(new Event('companion:close'));
  });

  reset.addEventListener('click', () => {
    forgetJob();
    URL.revokeObjectURL(customSrc);
    customSrc = undefined;
    avatar.src = defaultSrc;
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
      form.reset();
      void checkJob(id);
    } catch {
      status.textContent = '上传连接中断，正在检查是否已提交。';
      timer = setTimeout(() => checkJob(id), 1500);
    }
  });

  if (job) void checkJob(job);
})();
