(() => {
  const dialog = document.querySelector('#companion-dialog');
  const panel = document.querySelector('#companion-chat');
  const avatar = document.querySelector('#companion-avatar-button');
  const hint = document.querySelector('.companion-motion-hint');
  const entry = document.querySelector('#companion-enter-chat');
  if (!dialog || !panel || !avatar || !hint || !entry) return;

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
          <h2 id="companion-chat-question" tabindex="-1"></h2>
          <div id="companion-chat-options"></div>
        </div>
      </section>
    </div>
  `);

  const preview = panel.querySelector('#companion-chat-preview');
  const question = panel.querySelector('#companion-chat-question');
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
  const home = ['换个话题', 'start'];
  const finish = ['今天先聊到这儿', 'finish'];
  const scenes = {
    start: ['您今天想聊些什么？', [['说说今天', 'today'], ['想起一个人', 'miss'], ['聊一件开心的事', 'happy'], finish]],
    today: ['今天有什么小事让您印象挺深？', [['在阳台给花浇了水', 'flowers'], ['做了顿好吃的', 'fish'], home]],
    happy: ['今天哪件小事让您高兴？', [['阳台的花长新叶了', 'flowers'], home, finish]],
    flowers: ['看到花长出新叶，挺让人高兴的。您想再聊一会儿吗？', [home, finish]],
    miss: ['今天有什么事，让您想起了那个人？', [['做了鱼，想起家人', 'fish'], ['想起一件以前的事', 'memory'], finish]],
    fish: ['做饭的时候，很容易想起从前一起吃饭的人。您想继续说说吗？', [['再聊一会儿', 'memory'], ['看看可以怎么问候', 'draft'], finish]],
    memory: ['有些小事，想起来还是记得很清楚。您可以慢慢回想一会儿。', [home, finish]],
    draft: ['可以留一句：「今天做了鱼，吃饭的时候想起你。你有空了，咱们一起吃顿饭。」', [home, finish]],
    finish: ['好，今天就聊到这里。', [['返回小管家', 'back'], ['再聊一会儿', 'start']]]
  };

  function showScene(id) {
    const [text, choices] = scenes[id];
    question.textContent = text;
    options.replaceChildren(...choices.map(([label, next]) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.addEventListener('click', () => next === 'back' ? leaveChat(true) : showScene(next));
      return button;
    }));
    answers.scrollTop = 0;
    question.focus({ preventScroll: true });
  }

  function leaveChat(restoreFocus) {
    if (preview.hidden) return;
    audio.pause();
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
    showScene('start');
  });

  panel.querySelector('#companion-chat-back').addEventListener('click', () => leaveChat(true));
  dialog.addEventListener('close', () => leaveChat(false));
  dialog.addEventListener('cancel', event => {
    if (preview.hidden) return;
    event.preventDefault();
    leaveChat(true);
  });

  function playVoice() {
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
