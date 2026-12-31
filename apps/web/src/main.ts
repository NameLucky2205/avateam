import { createApp } from 'vue';
import App from './App.vue';
import './index.css'; // Tailwind v4 + дизайн-система AVATEAM (shadcn-vue токены)
import '@avateam/design-kit/tokens.css'; // оптические токены V5-B и стеклянные значки G1
import { initTheme } from './theme';
import { initColorScheme } from './color-scheme';
import { initDensity } from './settings/density';
import { installConsoleBuffer } from './bugs/console-buffer';
import { currentLocale, initLocale, localeHeader, t, tc, tp } from './i18n';

// Хвост ошибок консоли для багрепорта-жучка: ставим до всего остального,
// чтобы застать и ошибки инициализации.
installConsoleBuffer();

// Открытая вкладка переживает выкладку: её index.html ссылается на чанки,
// которых после пересборки больше нет. Ленивая загрузка раздела тогда молча
// падает, и человек видит белый экран вместо экрана. Ловим событие Vite и
// перезагружаем страницу на свежую сборку — но не чаще раза в полминуты,
// чтобы битый деплой не загнал вкладку в вечный цикл перезагрузок.
window.addEventListener('vite:preloadError', (event) => {
  const last = Number(sessionStorage.getItem('avateam.reload-on-stale') ?? 0);
  if (Date.now() - last < 30_000) return; // уже перезагружались — не зацикливаемся
  sessionStorage.setItem('avateam.reload-on-stale', String(Date.now()));
  event.preventDefault();
  window.location.reload();
});

// «Белый экран» видит только пользователь; стек — только в его консоли.
// Шлём ошибки на сервер, чтобы чинить по фактам, а не по пересказам.
// Не чаще раза в 10 секунд: сыплющаяся в цикле ошибка не должна DDoS-ить API.
let lastReport = 0;
function reportError(message: string, stack?: string): void {
  const now = Date.now();
  if (now - lastReport < 10_000) return;
  lastReport = now;
  const token = localStorage.getItem('avateam.token');
  if (!token) return;
  void fetch('/api/client-errors', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...localeHeader() },
    body: JSON.stringify({ message: message.slice(0, 2000), stack: stack?.slice(0, 8000), url: location.href.slice(0, 500) }),
    // Гасим намеренно: это доклад об ошибке; его собственный сбой докладывать
    // некуда, а исходная ошибка уже в консоли (её подберёт жучок).
  }).catch(() => undefined);
}

window.addEventListener('error', (e) => reportError(String(e.message), e.error instanceof Error ? e.error.stack : undefined));
window.addEventListener('unhandledrejection', (e) => {
  const r = e.reason;
  reportError(r instanceof Error ? r.message : String(r), r instanceof Error ? r.stack : undefined);
});

// Старая вкладка не знает о новой выкладке и живёт на прежней сборке.
// При возврате на вкладку сверяем имя entry-чанка в свежем index.html с
// текущим и предлагаем обновиться — тостом, не силой: насильная перезагрузка
// съела бы недописанное письмо или комментарий.
const entryOf = (html: string): string | null =>
  /\/assets\/index-([\w-]+)\.js/.exec(html)?.[1] ?? null;
const currentEntry = entryOf(document.documentElement.outerHTML);
let staleNotified = false;
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || staleNotified || !currentEntry) return;
  void fetch('/', { cache: 'no-store' })
    .then((r) => r.text())
    .then((html) => {
      const fresh = entryOf(html);
      if (fresh && fresh !== currentEntry) {
        staleNotified = true;
        import('@/components/ui/sonner').then(({ toast }) => {
          toast.info(t('Вышло обновление Team ERP'), {
            duration: 60_000,
            action: { label: t('Обновить'), onClick: () => window.location.reload() },
          });
        }).catch(() => window.location.reload());
      }
    })
    // Гасим намеренно: проверка свежести сборки — фоновая; не достучались —
    // проверим при следующем возвращении на вкладку.
    .catch(() => undefined);
});

initTheme(); // применить сохранённую/системную тему до монтирования
initColorScheme(); // применить сохранённый акцентный цвет (цветовая схема)
initDensity(); // применить сохранённую плотность интерфейса до монтирования
void initLocale().catch(() => undefined).then(() => {
  const app = createApp(App);
  app.config.globalProperties.$t = t;
  app.config.globalProperties.$tc = tc;
  app.config.globalProperties.$tp = tp;
  Object.defineProperty(app.config.globalProperties, '$locale', {
    get: () => currentLocale.value,
    enumerable: true,
    configurable: true,
  });
  app.config.errorHandler = (err, _instance, info) => {
    reportError(err instanceof Error ? err.message : String(err), err instanceof Error ? `${err.stack}\ninfo: ${info}` : info);
    console.error(err);
  };
  app.mount('#app');
});
