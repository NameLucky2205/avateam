/**
 * Короткий сигнал о новой задаче — синтез WebAudio, без звуковых файлов.
 *
 * Почему не /sounds/notify.mp3, как у колокольчика: файл надо скачать, и в
 * фоновой вкладке первый звук приходит с задержкой или не приходит вовсе.
 * Синтезированный сигнал готов сразу и отличается от обычного «дзынь» —
 * по звуку слышно, что это именно задача.
 */

/** Две ноты вверх (ми → ля), как «внимание». */
const NOTES_HZ = [659.25, 880] as const;
const NOTE_SEC = 0.12;
const GAP_SEC = 0.04;
const PEAK_GAIN = 0.18;

type AudioCtor = typeof AudioContext;

let ctx: AudioContext | null = null;

function audioCtor(): AudioCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as typeof window & { webkitAudioContext?: AudioCtor };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

function context(): AudioContext | null {
  if (ctx) return ctx;
  const Ctor = audioCtor();
  if (!Ctor) return null;
  try {
    ctx = new Ctor();
  } catch {
    return null;
  }
  return ctx;
}

/**
 * Разблокировать звук. Браузер держит AudioContext «спящим», пока человек не
 * щёлкнул по странице; вызываем из обработчика клика (включение тумблера),
 * чтобы потом сигнал звучал и в фоновой вкладке.
 */
export function primeBeep(): void {
  void context()?.resume().catch(() => undefined);
}

/** Сыграть сигнал. Звук запрещён или не поддерживается — молча ничего. */
export function playBeep(): void {
  const ac = context();
  if (!ac) return;
  try {
    void ac.resume().catch(() => undefined);
    const start = ac.currentTime + 0.01;
    NOTES_HZ.forEach((hz, i) => {
      const t0 = start + i * (NOTE_SEC + GAP_SEC);
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(hz, t0);
      // Мягкие фронты: резкое включение синуса даёт щелчок в динамике.
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.exponentialRampToValueAtTime(PEAK_GAIN, t0 + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + NOTE_SEC);
      osc.connect(gain).connect(ac.destination);
      osc.start(t0);
      osc.stop(t0 + NOTE_SEC + 0.02);
    });
  } catch {
    // Звук — украшение: уведомление всё равно показано.
  }
}
