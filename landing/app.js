// Cycles the phone screenshots and opens the setup panel. No tracking, no third-party code.
(function () {
  const shots = Array.from(document.querySelectorAll('.screen-stack img'));
  let current = 0;
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  if (shots.length > 1 && !reduced) {
    setInterval(() => {
      shots[current].classList.remove('on');
      current = (current + 1) % shots.length;
      shots[current].classList.add('on');
    }, 3000);
  }

  const dialog = document.getElementById('setup');
  document.querySelectorAll('[data-open-setup]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (typeof dialog.showModal === 'function') dialog.showModal();
      else dialog.setAttribute('open', '');
    });
  });
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) dialog.close();
  });
})();
