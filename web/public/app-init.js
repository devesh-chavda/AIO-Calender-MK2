(function () {
  try {
    if (localStorage.getItem('aio-theme') !== 'light') {
      document.documentElement.classList.add('dark');
    }
  } catch (err) {
    console.warn('Theme initialization notice:', err);
  }

  try {
    if (
      typeof window !== 'undefined' &&
      window.location &&
      window.location.hostname === 'aio-calander-mk2.vercel.app'
    ) {
      window.location.replace(
        'https://aio-calender-mk2.vercel.app' +
          window.location.pathname +
          window.location.search
      );
    }
  } catch (err) {
    console.warn('Domain redirect check notice:', err);
  }
})();
