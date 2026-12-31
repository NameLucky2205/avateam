// Сбор материала для багрепорта (#349): автоскриншот страницы, запись экрана до 2 минут
// (MediaRecorder с кольцевым окном) + диагностика браузера (консоль, сеть, URL, слои).
// Куки и токены НЕ собираем: в отчёте не должно быть секретов.

import { consoleTail, networkTail, type ConsoleEntry } from './console-buffer';
import { diagnosticLocation, diagnosticNetworkArea } from '@avateam/shared';
import { t } from '@/i18n';

export interface BugDiagnostics {
  build: string;
  url: string;
  section: string;
  userAgent: string;
  viewport: string;
  screen: string;
  dpr: number;
  layers: string[];
  consoleTail: ConsoleEntry[];
  capturedAt: string;
  screenshotError?: string;
  recordingDurationSec?: number;
  source?: 'erp' | 'external';
  [key: string]: unknown;
}

export const MAX_RECORDING_SECONDS = 120;
const RECORDING_MAX_BYTES = 20 * 1024 * 1024;
const SCREENSHOT_QUALITY = 0.82;
const SCREENSHOT_TIMEOUT_MS = 8000;
const DOM_NODE_LIMIT = 120000;
const LAYER_MIN_W = 150;
const LAYER_MIN_H = 100;
const MAX_LAYERS = 25;

/** Крупные fixed/absolute-элементы: кто и где лежит поверх страницы. */
function collectLayers(): string[] {
  const layers: string[] = [];
  for (const el of document.querySelectorAll('body *')) {
    const cs = getComputedStyle(el);
    if (cs.position !== 'fixed' && cs.position !== 'absolute') continue;
    const r = el.getBoundingClientRect();
    if (r.width < LAYER_MIN_W || r.height < LAYER_MIN_H || cs.display === 'none') continue;
    layers.push(
      `${el.tagName}#${el.id || ''} role=${el.getAttribute('role') ?? ''} ` +
      `cls=${String(el.className).slice(0, 90)} bg=${cs.backgroundColor} ` +
      `L=${Math.round(r.left)} T=${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)} z=${cs.zIndex}`
    );
    if (layers.length >= MAX_LAYERS) break;
  }
  return layers;
}

// Resource Timing не содержит заголовков и тел запросов. Из URL оставляем
// только известный раздел API того же сервера за последние две минуты.
export function networkSummary(entries: PerformanceEntry[], now: number) {
  const perfItems = entries.filter(entry => entry.entryType === 'resource' && entry.startTime >= now - 120_000)
    .flatMap(entry => {
      const resource = entry as PerformanceResourceTiming;
      if (!['fetch', 'xmlhttprequest'].includes(resource.initiatorType)) return [];
      let url: URL;
      try { url = new URL(resource.name); } catch { return []; }
      if (url.origin !== location.origin || !url.pathname.startsWith('/api/')) return [];
      return [{
        area: diagnosticNetworkArea(url.pathname),
        status: resource.responseStatus ?? 0,
        duration: Math.round(resource.duration),
      }];
    }).slice(-30);
  if (perfItems.length > 0) return perfItems;
  return networkTail().slice(-30);
}

export function collectDiagnostics(section: string): BugDiagnostics {
  const fromFetch = networkTail();
  const network = fromFetch.length > 0
    ? fromFetch
    : networkSummary(performance.getEntriesByType?.('resource') ?? [], performance.now());
  return {
    build: /\/assets\/index-([\w-]+)\.js/.exec(document.documentElement.outerHTML)?.[1] ?? 'dev',
    url: diagnosticLocation(location.href),
    network,
    section,
    source: 'erp',
    userAgent: navigator.userAgent,
    viewport: `${window.innerWidth}x${window.innerHeight}`,
    screen: `${window.screen.width}x${window.screen.height}`,
    dpr: window.devicePixelRatio,
    layers: collectLayers(),
    consoleTail: consoleTail(),
    capturedAt: new Date().toISOString(),
  };
}

function isOffscreen(node: Element): boolean {
  const r = node.getBoundingClientRect();
  if (r.width === 0 && r.height === 0) return false;
  return r.bottom < 0 || r.top > window.innerHeight
    || r.right < 0 || r.left > window.innerWidth;
}

async function captureViaDom(): Promise<string> {
  const { toJpeg } = await import('html-to-image');
  const timeout = new Promise<never>((_, reject) => {
    setTimeout(() => reject(new Error('screenshot timeout')), SCREENSHOT_TIMEOUT_MS);
  });
  return Promise.race([
    toJpeg(document.body, {
      quality: SCREENSHOT_QUALITY,
      pixelRatio: 1,
      backgroundColor: getComputedStyle(document.body).backgroundColor || '#ffffff',
      filter: (node) => {
        if (!(node instanceof Element)) return true;
        if (node.hasAttribute('data-bug-ignore') || node.matches('input[type="password"], [autocomplete="one-time-code"]')) return false;
        return !isOffscreen(node);
      },
    }),
    timeout,
  ]);
}

async function captureViaDisplayMedia(): Promise<string | null> {
  const md = navigator.mediaDevices as MediaDevices | undefined;
  if (!md?.getDisplayMedia) return null;
  const stream = await md.getDisplayMedia({
    video: { frameRate: 1 },
    audio: false,
    ...({ preferCurrentTab: true, selfBrowserSurface: 'include' } as object),
  });
  try {
    const video = document.createElement('video');
    video.srcObject = stream;
    video.muted = true;
    await video.play();
    await new Promise((res) => setTimeout(res, 400));
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext('2d')?.drawImage(video, 0, 0);
    return canvas.toDataURL('image/jpeg', SCREENSHOT_QUALITY);
  } finally {
    for (const track of stream.getTracks()) track.stop();
  }
}

export async function captureScreenshot(): Promise<{ dataUrl: string | null; error?: string }> {
  const errors: string[] = [];
  const nodeCount = document.querySelectorAll('*').length;

  if (nodeCount <= DOM_NODE_LIMIT) {
    try {
      return { dataUrl: await captureViaDom() };
    } catch (e) {
      errors.push(`dom: ${e instanceof Error ? e.message : String(e)}`);
    }
  } else {
    errors.push(t('dom: пропущен, узлов {v0} > {v1}', { v0: nodeCount, v1: DOM_NODE_LIMIT }));
  }

  try {
    const shot = await captureViaDisplayMedia();
    if (shot) return { dataUrl: shot };
    errors.push(t('displayMedia: недоступен'));
  } catch (e) {
    errors.push(`displayMedia: ${e instanceof Error ? e.message : String(e)}`);
  }
  return { dataUrl: null, error: errors.join('; ') };
}

export interface ScreenRecordingResult {
  file: File;
  durationSec: number;
}

export interface ScreenRecordingSession {
  stop: () => Promise<ScreenRecordingResult | null>;
  cancel: () => void;
}

/**
 * Запись экрана/вкладки до 2 минут (#349) с ограничением по длительности и размеру (<= 20 МБ).
 * Поддерживает скользящее окно 120 секунд (сохраняя инициализирующий EBML-чанк).
 */
export async function startScreenRecording(opts: {
  maxSeconds?: number;
  rollingWindow?: boolean;
  onTick?: (elapsedSec: number) => void;
  onEnded?: (result: ScreenRecordingResult | null) => void;
} = {}): Promise<ScreenRecordingSession> {
  const md = navigator.mediaDevices as MediaDevices | undefined;
  if (!md?.getDisplayMedia || typeof MediaRecorder === 'undefined') {
    throw new Error(t('Запись экрана не поддерживается этим браузером'));
  }

  const maxSec = Math.max(5, Math.min(MAX_RECORDING_SECONDS, opts.maxSeconds ?? MAX_RECORDING_SECONDS));
  const stream = await md.getDisplayMedia({
    video: { frameRate: 15 },
    audio: false,
    ...({ preferCurrentTab: true, selfBrowserSurface: 'include' } as object),
  });

  const stopTracks = () => {
    for (const track of stream.getTracks()) track.stop();
  };

  let recorder: MediaRecorder;
  try {
    const preferredMime = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']
      .find((m) => typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(m));
    recorder = new MediaRecorder(stream, {
      ...(preferredMime ? { mimeType: preferredMime } : {}),
      videoBitsPerSecond: 900_000,
    });
  } catch (err) {
    stopTracks();
    throw err;
  }

  const chunks: Array<{ at: number; blob: Blob }> = [];
  let headerChunk: Blob | null = null;
  let totalBytes = 0;
  let startedAt = Date.now();
  let stopped = false;
  let canceled = false;
  let resolveStop: ((res: ScreenRecordingResult | null) => void) | null = null;

  const timer = window.setInterval(() => {
    const elapsed = Math.floor((Date.now() - startedAt) / 1000);
    opts.onTick?.(Math.min(elapsed, maxSec));
    if (!opts.rollingWindow && elapsed >= maxSec && recorder.state === 'recording') {
      recorder.stop();
    }
  }, 500);

  const finalize = (): ScreenRecordingResult | null => {
    window.clearInterval(timer);
    stopTracks();
    if (canceled) return null;
    const parts: Blob[] = [];
    if (headerChunk) parts.push(headerChunk);
    for (const c of chunks) parts.push(c.blob);
    if (parts.length === 0) return null;
    const blob = new Blob(parts, { type: 'video/webm' });
    if (blob.size === 0) return null;
    const durationSec = Math.max(1, Math.min(maxSec, Math.round((Date.now() - startedAt) / 1000)));
    const file = new File([blob], `screen-recording-${Date.now()}.webm`, { type: 'video/webm' });
    return { file, durationSec };
  };

  recorder.ondataavailable = (ev) => {
    if (!ev.data || ev.data.size === 0) return;
    const now = Date.now();
    if (!headerChunk) {
      headerChunk = ev.data;
      totalBytes += ev.data.size;
    } else {
      chunks.push({ at: now, blob: ev.data });
      totalBytes += ev.data.size;
      const windowMs = maxSec * 1000;
      while (chunks.length > 1 && (now - chunks[0]!.at > windowMs || totalBytes > RECORDING_MAX_BYTES)) {
        const dropped = chunks.shift();
        if (dropped) totalBytes -= dropped.blob.size;
      }
    }
  };

  recorder.onstop = () => {
    if (stopped) return;
    stopped = true;
    const result = finalize();
    if (resolveStop) {
      resolveStop(result);
      resolveStop = null;
    } else {
      opts.onEnded?.(result);
    }
  };

  for (const track of stream.getVideoTracks()) {
    track.addEventListener('ended', () => {
      if (recorder.state === 'recording') recorder.stop();
    });
  }

  startedAt = Date.now();
  try {
    recorder.start(1000);
  } catch (err) {
    window.clearInterval(timer);
    stopTracks();
    throw err;
  }
  opts.onTick?.(0);

  return {
    stop: () => new Promise<ScreenRecordingResult | null>((resolve) => {
      if (stopped || recorder.state === 'inactive') {
        resolve(finalize());
        return;
      }
      resolveStop = resolve;
      recorder.stop();
    }),
    cancel: () => {
      canceled = true;
      window.clearInterval(timer);
      if (recorder.state === 'recording') recorder.stop();
      stopTracks();
    },
  };
}
