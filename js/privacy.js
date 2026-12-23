/* Plan Zmian — privacy.html language switcher.
   External file (not inline) so Content-Security-Policy can keep
   script-src without 'unsafe-inline'. */
(function () {
  var buttons = document.querySelectorAll('.lang-switch button');
  var blocks = {
    uk: document.getElementById('lang-uk'),
    en: document.getElementById('lang-en'),
    pl: document.getElementById('lang-pl'),
  };
  if (!buttons.length || !blocks.uk || !blocks.en || !blocks.pl) return;

  function setLang(lang) {
    Object.keys(blocks).forEach(function (k) {
      blocks[k].classList.toggle('active', k === lang);
    });
    buttons.forEach(function (btn) {
      btn.classList.toggle('active', btn.getAttribute('data-lang') === lang);
    });
    document.documentElement.lang = lang;
    try {
      localStorage.setItem('grafik_privacy_lang', lang);
    } catch (e) {
      /* storage unavailable (private mode) — language just won't persist */
    }
    history.replaceState(null, '', '#' + lang);
  }

  buttons.forEach(function (btn) {
    btn.addEventListener('click', function () {
      setLang(btn.getAttribute('data-lang'));
    });
  });

  var fromHash = (location.hash || '').replace('#', '');
  var fromStore = null;
  try {
    fromStore = localStorage.getItem('grafik_privacy_lang');
  } catch (e) {
    /* storage unavailable — fall through to navigator language */
  }
  var fromNav = (navigator.language || '').slice(0, 2).toLowerCase();
  var initial =
    ['uk', 'en', 'pl'].indexOf(fromHash) >= 0
      ? fromHash
      : ['uk', 'en', 'pl'].indexOf(fromStore) >= 0
        ? fromStore
        : fromNav === 'uk' || fromNav === 'ru'
          ? 'uk'
          : fromNav === 'pl'
            ? 'pl'
            : 'en';
  setLang(initial);
})();
