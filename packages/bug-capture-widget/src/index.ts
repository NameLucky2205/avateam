// Встраиваемый мини-виджет «Снять баг» для внешних веб-стендов (#349).
// Использование: mountAvateamBugCapture({ erpUrl: 'https://erp.example.com', token: 'bugcap_...' })

export interface BugCaptureWidgetOptions {
  erpUrl: string;
  token: string;
  label?: string;
}

const PRIVATE_RE = /(?:password|passwd|secret|token|authorization|cookie|bearer\s|bugcap_|glpat-|sk-)/i;

function safeText(v: unknown): string {
  const s = String(v ?? '');
  return PRIVATE_RE.test(s) || /(?:https?:\/\/\S*@|[?#]\S+)/i.test(s) ? '[скрыто]' : s.slice(0, 500);
}

export function mountAvateamBugCapture(opts: BugCaptureWidgetOptions): () => void {
  const consoleBuf: Array<{ time: string; kind: string; text: string }> = [];
  const origErr = console.error.bind(console);
  const origWarn = console.warn.bind(console);
  console.error = (...args: unknown[]) => {
    consoleBuf.push({ time: new Date().toISOString(), kind: 'console.error', text: safeText(args.join(' ')) });
    if (consoleBuf.length > 60) consoleBuf.shift();
    origErr(...args);
  };
  console.warn = (...args: unknown[]) => {
    consoleBuf.push({ time: new Date().toISOString(), kind: 'console.warn', text: safeText(args.join(' ')) });
    if (consoleBuf.length > 60) consoleBuf.shift();
    origWarn(...args);
  };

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
    const description = window.prompt('Опишите проблему (уйдёт в «Входящие» Team ERP):');
    if (!description?.trim()) return;
    btn.disabled = true;
    try {
      const base = opts.erpUrl.replace(/\/+$/, '');
      const res = await fetch(`${base}/api/bug-capture/external`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${opts.token}` },
        body: JSON.stringify({
          description: description.trim(),
          createIntakeTask: true,
          diagnostics: {
            url: `${location.origin}${location.pathname}`,
            userAgent: navigator.userAgent,
            viewport: `${window.innerWidth}x${window.innerHeight}`,
            consoleTail: [...consoleBuf],
            capturedAt: new Date().toISOString(),
          },
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as { id: number; taskId?: number };
      window.alert(json.taskId ? `Создана задача AVA-${json.taskId} во «Входящих»!` : `Репорт #${json.id} отправлен.`);
    } catch (e) {
      window.alert(`Не удалось отправить баг: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      btn.disabled = false;
    }
  });

  document.body.appendChild(btn);
  return () => {
    btn.remove();
    console.error = origErr;
    console.warn = origWarn;
  };
}
