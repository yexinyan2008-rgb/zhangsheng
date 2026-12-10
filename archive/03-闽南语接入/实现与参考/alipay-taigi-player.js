  var alipayTaigi = false;
  var cancelNarration = null;
  var replayNarration = null;
  try { alipayTaigi = localStorage.getItem('alipayTeachingLanguage') === 'taigi'; } catch(e){}
  var languageButton = document.getElementById('alipay-language');
  function updateLanguageButton(){
    languageButton.textContent = alipayTaigi ? '播报：台语' : '播报：普通话';
    languageButton.setAttribute('aria-pressed', String(alipayTaigi));
  }
  updateLanguageButton();
  languageButton.addEventListener('click', function(){
    alipayTaigi = !alipayTaigi;
    try { localStorage.setItem('alipayTeachingLanguage', alipayTaigi ? 'taigi' : 'mandarin'); } catch(e){}
    updateLanguageButton();
    if (replayNarration) replayNarration();
  });
