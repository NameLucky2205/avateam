// Singleton-стор настроек почтового ящика — ЕДИНЫЙ источник применяемых настроек.
//
// Грузит api.mail.settings() один раз (или по запросу через loadSettings/ensureLoaded),
// хранит реактивный settings (с разумными дефолтами ДО загрузки, чтобы компоненты
// рендерились корректно сразу), и сохраняет патчи через api.mail.saveSettings.
//
// Состояние объявлено на уровне модуля (module-scoped ref), поэтому useMailSettings()
// всегда возвращает один и тот же реактивный стор для всех вызовов: use-mail,
// MailList, MailView, MailComposer и MailSettingsDialog читают применяемые настройки
// отсюда. Иммутабельные обновления, строгий TS, явная обработка ошибок.
import { computed, ref, watch, type ComputedRef, type Ref } from 'vue';
import { api, type MailSettings, type MailSettingsInput } from '../api';
import { currentUser, token } from '../auth';
import { t } from '@/i18n';

/**
 * Дефолтные настройки до загрузки с сервера. Совпадают с серверным контрактом по
 * смыслу: «обычная» плотность, чтение справа, группировка в переписки и т.д.
 * email пустой до загрузки (read-only поле в диалоге).
 */
export const DEFAULT_MAIL_SETTINGS: Readonly<MailSettings> = {
  email: '',
  // Общие
  displayName: '',
  signature: '',
  // Вид
  density: 'comfortable',
  readingPane: 'right',
  threadView: true,
  markReadOnOpen: true,
  defaultSort: 'date_desc',
  previewLines: 1,
  // Отправка: как умолчание сервера (30 с) — тост «Остановить» до загрузки не врёт.
  undoSendSeconds: 30,
  quoteOnReply: true,
  sendShortcut: 'mod_enter',
  requestReadReceipt: false,
  // Автоответ
  autoReplyEnabled: false,
  autoReplyFrom: null,
  autoReplyTo: null,
  autoReplySubject: '',
  autoReplyText: '',
  // Уведомления
  notifyNewMail: true,
  onlyConversations: false,
  defaultBrand: null,
};

/** Публичный интерфейс стора настроек. Без any в сигнатурах. */
export interface MailSettingsStore {
  /** Реактивные применяемые настройки (с дефолтами до загрузки). */
  readonly settings: Ref<MailSettings>;
  readonly loading: Ref<boolean>;
  readonly saving: Ref<boolean>;
  readonly loadError: Ref<string | null>;
  /** Были ли настройки хоть раз успешно загружены. */
  readonly loaded: ComputedRef<boolean>;
  /** Принудительная перезагрузка настроек с сервера. */
  loadSettings: () => Promise<void>;
  /** Загрузить один раз; повторные вызовы — no-op, если уже загружено/в процессе. */
  ensureLoaded: () => Promise<void>;
  /** Сохранить патч настроек и обновить локальный стор обновлёнными значениями. */
  save: (patch: Partial<MailSettingsInput>) => Promise<MailSettings>;
}

// ---- module-scoped reactive state (общее для всех вызовов) ----
const settings = ref<MailSettings>({ ...DEFAULT_MAIL_SETTINGS });
const loading = ref(false);
const saving = ref(false);
const loadError = ref<string | null>(null);
const loaded = ref(false);

let inFlight: Promise<void> | null = null;
let sessionEpoch = 0;

// Singleton переживает выход из аккаунта: настройки и ожидающие ответы
// старой сессии не должны утечь к следующему пользователю.
watch([() => currentUser.value?.id, token], () => {
  sessionEpoch += 1;
  settings.value = { ...DEFAULT_MAIL_SETTINGS };
  loaded.value = false;
  loadError.value = null;
  loading.value = false;
  saving.value = false;
  inFlight = null;
}, { flush: 'sync' });

const loadedComputed = computed<boolean>(() => loaded.value);

async function loadSettings(): Promise<void> {
  const epoch = sessionEpoch;
  loading.value = true;
  loadError.value = null;
  try {
    const fresh = await api.mail.settings();
    if (epoch !== sessionEpoch) return;
    settings.value = fresh;
    loaded.value = true;
  } catch (e) {
    if (epoch !== sessionEpoch) return;
    loadError.value = e instanceof Error ? e.message : t('Не удалось загрузить настройки');
  } finally {
    if (epoch === sessionEpoch) loading.value = false;
  }
}

async function ensureLoaded(): Promise<void> {
  if (loaded.value) return;
  if (inFlight) return inFlight;
  const epoch = sessionEpoch;
  const run = loadSettings().finally(() => {
    if (inFlight === run) inFlight = null;
  });
  if (epoch === sessionEpoch) inFlight = run;
  return run;
}

async function save(patch: Partial<MailSettingsInput>): Promise<MailSettings> {
  const epoch = sessionEpoch;
  saving.value = true;
  try {
    const updated = await api.mail.saveSettings(patch);
    if (epoch === sessionEpoch) {
      settings.value = updated;
      loaded.value = true;
      loadError.value = null;
    }
    return updated;
  } finally {
    if (epoch === sessionEpoch) saving.value = false;
  }
}

// Единый стабильный объект стора — одинаковая ссылка между вызовами.
const store: MailSettingsStore = {
  settings,
  loading,
  saving,
  loadError,
  loaded: loadedComputed,
  loadSettings,
  ensureLoaded,
  save,
};

/** Доступ к singleton-стору настроек почты. Всегда возвращает один и тот же стор. */
export function useMailSettings(): MailSettingsStore {
  return store;
}
