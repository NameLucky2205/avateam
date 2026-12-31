// Встраиваемый мини-виджет «Снять баг» для внешних веб-стендов (#349, #465).
// mountAvateamBugCapture({ endpoint: '/api/teamerp/bug-capture' })
import { safeDiagnosticText } from '../../shared/src/bug-diagnostics.js';
import { captureReceipt, MAX_DESCRIPTION_LENGTH, WIDGET_HEADER, widgetDiagnostics } from './contract.js';

export interface BugCaptureWidgetOptions {
  /** Путь обработчика на самом стенде. Секреты принимает только серверный адаптер. */
  endpoint: string;
  label?: string;
}

function failureMessage(status: number): string {
  if (status === 401 || status === 403) return 'Нет доступа к отправке. Войдите на стенд и проверьте свои права.';
  if (status === 429) return 'Слишком много отчётов. Попробуйте через несколько минут.';
  if (status === 413) return 'Отчёт слишком большой. Обновите страницу и повторите попытку.';
  return 'Не удалось подтвердить отправку. Проверьте «Разбор» в Team ERP перед повторной попыткой.';
}

export function mountAvateamBugCapture(opts: BugCaptureWidgetOptions): () => void {
  if ('token' in opts || 'erpUrl' in opts || typeof opts.endpoint !== 'string'
      || !/^\/[\w-]+(?:\/[\w-]+)*\/?$/.test(opts.endpoint)) {
    throw new Error('Укажите только путь обработчика на стенде. Уберите ключ ERP со страницы и отзовите его.');
  }
  const endpoint = new URL(opts.endpoint, location.origin).href;
  const consoleBuf: Array<{ time: string; kind: string; text: string }> = [];
  let mounted = true;
  const restore = (['error', 'warn'] as const).map(level => {
    const original = console[level];
    const capture = (...args: unknown[]) => {
      if (mounted) {
        try {
          // Не читаем свойства объектов приложения и не вызываем их toString.
          const text = args.map(value => typeof value === 'string' || typeof value === 'number'
            || typeof value === 'boolean' ? String(value) : '[скрыто]').join(' ');
          consoleBuf.push({ time: new Date().toISOString(), kind: 'console.' + level, text: safeDiagnosticText(text) });
          if (consoleBuf.length > 60) consoleBuf.shift();
        } catch { /* Сбор диагностики не должен прерывать исходный вызов. */ }
      }
      original.apply(console, args);
    };
    console[level] = capture;
    return () => {
      if (console[level] === capture) console[level] = original;
    };
  });

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.textContent = opts.label ?? 'Снять баг';
  Object.assign(btn.style, {
    position: 'fixed',
    right: '16px',
    bottom: '16px',
    zIndex: '2147483640',
    padding: '8px 12px',
    borderRadius: '8px',
    border: '1px solid #d1d5db',
    background: '#005fa3',
    color: '#ffffff',
    font: '500 13px/1.2 system-ui, sans-serif',
    cursor: 'pointer',
  });

  btn.addEventListener('click', async () => {
    const description = window.prompt('Опишите проблему без паролей и личных данных. В Team ERP уйдут описание, сведения о браузере и последние ошибки консоли.')?.trim();
    if (!description) return;
    if (description.length > MAX_DESCRIPTION_LENGTH) {
      window.alert(`Сократите описание до ${MAX_DESCRIPTION_LENGTH} символов.`);
      return;
    }
    btn.disabled = true;
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        mode: 'same-origin',
        credentials: 'same-origin',
        referrerPolicy: 'origin',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json', [WIDGET_HEADER]: '1' },
        body: JSON.stringify({
          description,
          diagnostics: widgetDiagnostics({
            url: `${location.origin}${location.pathname}`,
            userAgent: navigator.userAgent,
            viewport: `${window.innerWidth}x${window.innerHeight}`,
            consoleTail: [...consoleBuf],
            capturedAt: new Date().toISOString(),
          }, location.origin),
        }),
      });
      if (res.status !== 201) {
        window.alert(failureMessage(res.status));
        return;
      }
      const json = captureReceipt(await res.json());
      if (!json) {
        window.alert(failureMessage(502));
        return;
      }
      window.alert(json.taskId ? `Создана задача AVA-${json.taskId} в «Разборе»` : `Репорт #${json.id} отправлен.`);
    } catch {
      window.alert(failureMessage(0));
    } finally {
      btn.disabled = false;
    }
  });

  document.body.appendChild(btn);
  return () => {
    mounted = false;
    consoleBuf.length = 0;
    btn.remove();
    for (const reset of restore) reset();
  };
}
