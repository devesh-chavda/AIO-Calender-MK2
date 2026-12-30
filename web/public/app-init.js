(function () {
  try {
    if (localStorage.getItem('aio-theme') !== 'light') {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.add('light');
    }
  } catch (err) {
    console.warn('Theme initialization notice:', err);
  }
})();
