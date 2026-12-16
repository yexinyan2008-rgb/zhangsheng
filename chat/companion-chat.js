(() => {
  const dialog = document.querySelector('#companion-dialog');
  const panel = document.querySelector('#companion-chat');
  const avatar = document.querySelector('#companion-avatar-button');
  const hint = document.querySelector('.companion-motion-hint');
  const entry = document.querySelector('#companion-enter-chat');
  if (!dialog || !panel || !avatar || !hint || !entry) return;
  const { CONTENT, DETAILS, DEEP } = qoderConversation;

  panel.insertAdjacentHTML('beforeend', `
    <div id="companion-chat-preview" hidden>
      <div class="companion-stage">
        <button type="button" id="companion-chat-back">‹ 返回</button>
        <div class="companion-stage-voice">
          <div id="companion-action-voice" hidden>
            <button type="button" id="companion-voice-play">重听</button>
            <span id="companion-voice-text" aria-live="polite"></span>
          </div>
        </div>
        <div id="companion-chat-avatar-slot"></div>
        <div id="companion-chat-hint-slot"></div>
      </div>
      <section class="companion-answers" aria-labelledby="companion-chat-question">
        <div class="companion-answers-inner">
          <p id="companion-chat-reply" hidden></p>
          <h2 id="companion-chat-question" tabindex="-1"></h2>
          <div id="companion-chat-options"></div>
        </div>
      </section>
    </div>
  `);

  const preview = panel.querySelector('#companion-chat-preview');
  const question = panel.querySelector('#companion-chat-question');
  const reply = panel.querySelector('#companion-chat-reply');
  const options = panel.querySelector('#companion-chat-options');
  const answers = panel.querySelector('.companion-answers');
  const voice = panel.querySelector('#companion-action-voice');
  const voiceText = panel.querySelector('#companion-voice-text');
  const play = panel.querySelector('#companion-voice-play');
  const audio = new Audio();
  const avatarHome = document.createComment('avatar home');
  const hintHome = document.createComment('hint home');
  avatar.before(avatarHome);
  hint.before(hintHome);

  const lines = [
    '您好呀，见到您真好。',
    '慢慢来，咱们不着急。',
    '给您鼓个掌，今天也辛苦啦。',
    '歇一歇也好，咱们一会儿再来。',
    '我给您打个气，咱们试试看。'
  ];
  let clipIndex = 0;
  const synth = window.speechSynthesis;

  function speak(text) {
    audio.pause();
    if (!synth || typeof SpeechSynthesisUtterance !== 'function') return;
    synth.cancel();
    const line = new SpeechSynthesisUtterance(text);
    line.lang = 'zh-CN';
    line.rate = 0.9;
    synth.speak(line);
  }

  function showQuestion(text, choices, response = '') {
    reply.textContent = response;
    reply.hidden = !response;
    question.textContent = text;
    options.replaceChildren(...choices.map(({ label, pick }) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.addEventListener('click', pick);
      return button;
    }));
    answers.scrollTop = 0;
    question.focus({ preventScroll: true });
    speak([response, text].filter(Boolean).join('\n'));
  }

  function openCourse(course) {
    const link = document.querySelector('.course a[data-course="' + course + '"]');
    leaveChat(false);
    dialog.close();
    link.click();
  }

  function showMenu(key) {
    const menu = CONTENT[key];
    const choices = menu.options.map(option => ({
      label: option.title,
      pick: () => {
        if (option.open) openCourse(option.open);
        else if (option.next) showMenu(option.next);
        else startTopic(key, option.detail);
      },
    }));
    if (key !== 'root') choices.push({ label: '回到第一题', pick: () => showMenu('root') });
    showQuestion(menu.title, choices);
  }

  function startTopic(menu, topic) {
    const info = DETAILS[topic].body.replace(/<\/li>/g, '。').replace(/<[^>]+>/g, '');
    showRound(menu, topic, 0, info);
  }

  function showRound(menu, topic, index, response) {
    const round = DEEP[topic][index];
    if (!round) {
      showQuestion('这一段聊完了。您想接着聊吗？', [
        { label: '再聊一遍', pick: () => showMenu(menu) },
        { label: '换个话题', pick: () => showMenu('chat_menu') },
        { label: '回到第一题', pick: () => showMenu('root') },
      ], response);
      return;
    }
    showQuestion(round.q, [
      ...round.options.map(option => ({
        label: option.title,
        pick: () => showRound(menu, topic, index + 1, option.reply),
      })),
      { label: '回到第一题', pick: () => showMenu('root') },
    ], response);
  }

  function leaveChat(restoreFocus) {
    if (preview.hidden) return;
    audio.pause();
    synth?.cancel();
    voice.hidden = true;
    voiceText.textContent = '';
    preview.hidden = true;
    dialog.classList.remove('companion-chat-mode');
    dialog.setAttribute('aria-labelledby', 'companion-title');
    avatarHome.after(avatar);
    hintHome.after(hint);
    if (restoreFocus) entry.focus();
  }

  entry.addEventListener('click', () => {
    panel.querySelector('#companion-chat-avatar-slot').append(avatar);
    panel.querySelector('#companion-chat-hint-slot').append(hint);
    preview.hidden = false;
    dialog.classList.add('companion-chat-mode');
    dialog.setAttribute('aria-labelledby', 'companion-chat-question');
    showMenu('root');
  });

  panel.querySelector('#companion-chat-back').addEventListener('click', () => leaveChat(true));
  dialog.addEventListener('close', () => leaveChat(false));
  dialog.addEventListener('cancel', event => {
    if (preview.hidden) return;
    event.preventDefault();
    leaveChat(true);
  });

  function playVoice() {
    synth?.cancel();
    audio.currentTime = 0;
    audio.play().catch(() => {});
  }
  play.addEventListener('click', playVoice);
  avatar.addEventListener('companion:motion', event => {
    if (preview.hidden) return;
    const name = event.detail.name;
    const action = /^[0-4]$/.test(name) ? Number(name) : clipIndex;
    clipIndex = (action + 1) % lines.length;
    audio.src = 'chat/voice-' + action + '.m4a';
    voice.hidden = false;
    voiceText.textContent = lines[action];
    playVoice();
  });
})();
