// Runs before the first paint. A separate file, because the page's policy allows no loose inline scripts.
try {
  const t = JSON.parse(localStorage.getItem("vaultspace:prefs") || "{}").theme;
  if (t === "light" || t === "dark") document.documentElement.dataset.theme = t;
} catch {}
