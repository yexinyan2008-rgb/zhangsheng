let welcomeIndex = 0;
let welcomeRun = 0;
let welcomeAudio = null;
let welcomeSource = null;
let welcomeTimer = null;
let welcomeUnlocked = false;

function advanceWelcome(run) {
  if (run !== welcomeRun) return;
  welcomeRun++;
  clearTimeout(welcomeTimer);
  if (welcomeAudio) { welcomeAudio.pause(); welcomeAudio = null; }
  if (welcomeSource) { try { welcomeSource.stop(); } catch (error) {} welcomeSource = null; }
  if (++welcomeIndex < WELCOME_LINES.mandarin.length) {
    playWelcomeLine();
  } else {
    $("#wShield").classList.remove("on");
    $("#wUnlock").classList.remove("on");
    tutStart(0, 0);
  }
}

function playWelcomeLine() {
  const run = ++welcomeRun;
  const [uri, duration] = WELCOME_LINES[teachingLanguage][welcomeIndex];
  const done = () => advanceWelcome(run);
  welcomeTimer = setTimeout(done, duration + 2500);
  if (welcomeUnlocked && vCtxGet()) {
    vCtx.decodeAudioData(vB64(uri), (buffer) => {
      if (run !== welcomeRun) return;
      const source = vCtx.createBufferSource();
      welcomeSource = source;
      source.buffer = buffer;
      source.connect(vCtx.destination);
      source.onended = done;
      source.start();
    }, done);
    return;
  }
  const audio = new Audio(uri);
  welcomeAudio = audio;
  audio.onended = done;
  audio.onerror = done;
  audio.play().catch(() => {
    if (run !== welcomeRun) return;
    clearTimeout(welcomeTimer);
    welcomeAudio = null;
    $("#wUnlock").classList.add("on");
  });
}

function welcomeStart() {
  $("#wShield").classList.add("on");
  const mobile = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) && "ontouchstart" in window;
  if (mobile) $("#wUnlock").classList.add("on");
  else playWelcomeLine();
}

$("#wUnlock").addEventListener("pointerdown", () => {
  $("#wUnlock").classList.remove("on");
  welcomeUnlocked = !!vCtxGet();
  if (welcomeUnlocked && vCtx.state === "suspended") vCtx.resume().catch(() => {});
  playWelcomeLine();
});
