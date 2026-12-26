// Применяем тему до загрузки приложения, без inline-script и без вспышки фона.
// Ключ и логика совпадают с src/theme.ts. Цвета — semantic.color.*.bg-canvas
// (светлая #f8f9fa, тёмная #161616, высокий контраст #ffffff), как PAGE_BG_* в color-scheme.ts.
(function () {
  try {
    const saved = localStorage.getItem('avateam-theme');
    const dark = saved === 'dark'
      || (saved !== 'light' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    const hc = localStorage.getItem('avateam-hc') === '1'
      || window.matchMedia('(prefers-contrast: more)').matches;
    // HC — светлый холст: класс .dark вместе с ним включает утилиты Tailwind dark:*.
    if (dark && !hc) document.documentElement.classList.add('dark');
    if (hc) document.documentElement.classList.add('hc');
    const bg = hc ? '#ffffff' : (dark ? '#161616' : '#f8f9fa');
    const root = document.documentElement;
    root.style.background = bg;
    root.style.colorScheme = hc || !dark ? 'light' : 'dark';
    let meta = document.querySelector('meta[name="theme-color"]');
    if (!meta) {
      meta = document.createElement('meta');
      meta.setAttribute('name', 'theme-color');
      document.head.appendChild(meta);
    }
    meta.setAttribute('content', bg);
  } catch { /* запрет хранилища — светлая тема */ }

  // Применяем язык интерфейса до первой отрисовки, чтобы заставка сразу была на нужном языке.
  // Логика совпадает с src/i18n/index.ts: localStorage['avateam.locale'] -> meta -> 'ru'.
  try {
    let savedLocale = null;
    try {
      savedLocale = localStorage.getItem('avateam.locale');
    } catch { /* запрет хранилища */ }
    const metaLocale = document.querySelector('meta[name="avateam-default-locale"]');
    const rawLocale = (savedLocale || (metaLocale ? metaLocale.getAttribute('content') : '') || '').trim().toLowerCase();
    const resolvedLocale = rawLocale === 'en' || rawLocale.startsWith('en-') || rawLocale.startsWith('en_')
      ? 'en'
      : 'ru';
    document.documentElement.lang = resolvedLocale;
  } catch { /* fallback to document lang */ }
})();
