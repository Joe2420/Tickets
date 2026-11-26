// Applies the saved theme before first paint (loaded synchronously from <head>).
try {
  const t = localStorage.getItem('hq_theme');
  if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
} catch {}
