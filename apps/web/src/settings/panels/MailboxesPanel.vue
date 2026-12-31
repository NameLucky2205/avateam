<script setup lang="ts">
import { confirmAction, TEAM_FEED_HELP } from '@/lib/action-help';
import { openConfirmDialog } from '@/lib/confirm-dialog';
import { formatMailMoment } from '../../mail/mail-types';
// Единый «Почтовый ящик» (как аккаунт в Outlook/Apple Mail): описание/e-mail, общий
// логин+пароль, сервер входящих (IMAP) и сервер исходящих (SMTP) в одной форме.
// Под капотом настраивает и приём, и отправку. Пароль наружу не отдаётся (пустое поле
// при правке = «не менять»). При отключении «Оставлять копии» — подтверждение удаления.
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { api, type MailMailbox, type MailMailboxInput } from '../../api';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import { Input } from '@/components/ui/input';
import PasswordInput from '../../components/PasswordInput.vue';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { toast } from '@/components/ui/sonner';
import {
  Loader2, Trash2, Pencil, Plus, ShieldCheck, RefreshCw, Mail, Star,
  Inbox, Send, PlugZap, LogIn,
} from '@/components/icons';
import { t as tr } from '@/i18n';

const boxes = ref<MailMailbox[]>([]);
const loading = ref(false);
const loadError = ref<string | null>(null);
const deletingId = ref<number | null>(null);
const syncingId = ref<number | null>(null);
const testingRowId = ref<number | null>(null);
import { explainMailError } from './mail-errors';

// Результат живой проверки соединения по строкам (id → ok/fail) — поверх статуса из БД.
const liveCheck = ref<Map<number, 'ok' | 'fail'>>(new Map());

function setLiveCheck(id: number, state: 'ok' | 'fail'): void {
  liveCheck.value = new Map(liveCheck.value).set(id, state);
}

function clearLiveCheck(id: number): void {
  if (!liveCheck.value.has(id)) return;
  const next = new Map(liveCheck.value);
  next.delete(id);
  liveCheck.value = next;
}

type BoxStatus = { kind: 'ok' | 'fail' | 'warn' | 'unknown'; label: string };

/** Сутки — граница, после которой молчание ящика перестаёт быть нормальным. */
const MUTE_HOURS = 24;

function hoursSince(iso: string | null): number | null {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  return Number.isNaN(t) ? null : (Date.now() - t) / 3_600_000;
}

/**
 * Статус связи ящика: живая проверка > ошибка > давняя тишина > успех.
 *
 * «Подключено» раньше значило только «когда-то был опрос без ошибки на этот
 * момент». Ящик user@example.com переехал к другому провайдеру, ERP продолжала
 * ходить на старый сервер и раз в час получала там пустоту — и одиннадцать
 * дней показывала зелёную точку. Поэтому смотрим ещё на две даты: когда опрос
 * последний раз удался и когда последний раз пришло письмо.
 */
function statusOf(b: MailMailbox): BoxStatus {
  const live = liveCheck.value.get(b.id);
  if (live === 'ok') return { kind: 'ok', label: tr('Подключено') };
  if (live === 'fail') return { kind: 'fail', label: tr('Нет связи') };
  if (b.lastError) return { kind: 'fail', label: tr('Ошибка') };

  const sinceSuccess = hoursSince(b.lastSuccessAt);
  if (b.lastSyncAt && sinceSuccess != null && sinceSuccess > MUTE_HOURS) {
    return { kind: 'warn', label: tr('Не отвечает {v0} дн.', { v0: Math.floor(sinceSuccess / 24) }) };
  }
  const sinceInbound = hoursSince(b.lastInboundAt);
  if (sinceInbound != null && sinceInbound > MUTE_HOURS * 3) {
    return { kind: 'warn', label: tr('Писем нет {v0} дн.', { v0: Math.floor(sinceInbound / 24) }) };
  }
  if (b.lastSyncAt) return { kind: 'ok', label: tr('Подключено') };
  return { kind: 'unknown', label: tr('Не проверялся') };
}
const STATUS_DOT: Record<BoxStatus['kind'], string> = {
  ok: 'bg-status-success-icon',
  fail: 'bg-status-danger-icon',
  // Жёлтая точка — связь есть, а почты нет: настройка ящика устарела.
  warn: 'bg-status-warning-icon',
  unknown: 'bg-muted-foreground/40',
};

type MailboxItem = MailMailbox & { smtpUser?: string | null };

/** Проверить соединение сохранёнными реквизитами (пустой пароль → берётся сохранённый). */
async function checkConnection(b: MailboxItem): Promise<void> {
  if (testingRowId.value !== null) return;
  testingRowId.value = b.id;
  try {
    await api.mail.testMailbox({
      id: b.id, email: b.email,
      incomingHost: b.incomingHost, incomingPort: b.incomingPort, incomingSsl: b.incomingSsl, folder: b.folder,
      outgoingHost: b.outgoingHost, outgoingPort: b.outgoingPort, outgoingSsl: b.outgoingSsl,
      smtpUseIncoming: b.smtpUseIncoming,
      ...(!b.smtpUseIncoming && b.smtpUser ? { smtpUser: b.smtpUser } : {}),
    });
    setLiveCheck(b.id, 'ok');
    toast.success(tr('Связь с сервером есть'), { description: tr('{v0} — приём и отправка отвечают', { v0: b.email }) });
  } catch (e) {
    setLiveCheck(b.id, 'fail');
    toast.error(tr('Нет связи с сервером'), { description: e instanceof Error ? e.message : undefined });
  } finally {
    testingRowId.value = null;
  }
}

/*
 * Рабочий ящик (GitLab #293): переписка с клиентами видна команде в карточке
 * контрагента. Решает владелец ящика; включение раскрывает его письма коллегам,
 * поэтому спрашиваем явно.
 */
const teamFeedSaving = ref<number | null>(null);
async function toggleTeamFeed(b: MailMailbox): Promise<void> {
  if (teamFeedSaving.value != null || b.supportLine) return;
  const next = !b.teamFeed;
  if (next && !(await confirmAction(tr('Сделать {v0} рабочим ящиком?', { v0: b.email }), TEAM_FEED_HELP))) return;
  teamFeedSaving.value = b.id;
  try {
    await api.mail.setTeamFeed(b.id, next);
    boxes.value = boxes.value.map(x => (x.id === b.id ? { ...x, teamFeed: next } : x));
    toast.success(next ? tr('Ящик рабочий: переписка с клиентами видна команде') : tr('Ящик снова личный: коллеги его писем не видят'));
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось изменить отметку ящика'));
  } finally {
    teamFeedSaving.value = null;
  }
}

async function load(): Promise<void> {
  loading.value = true;
  loadError.value = null;
  try {
    boxes.value = await api.mail.mailboxes();
  } catch (e) {
    loadError.value = e instanceof Error ? e.message : tr('Не удалось загрузить ящики');
  } finally {
    loading.value = false;
  }
}

interface Form {
  name: string; email: string; password: string;
  incomingHost: string; incomingPort: number; incomingSsl: boolean; folder: string; spamFolder: string;
  /** '__auto__' — определять самому, '' — не забирать, иначе путь папки. */
  sentFolder: string; appendSent: boolean;
  leaveCopies: boolean; enabled: boolean;
  outgoingHost: string; outgoingPort: number; outgoingSsl: boolean;
  smtpUseIncoming: boolean; smtpUser: string; smtpPass: string;
  isDefault: boolean;
}

// ── провайдеры: сервера подставляются сами, пользователь вводит только email+пароль ──
type ProviderKey = 'google' | 'outlook' | 'yandex' | 'mailru' | 'beget' | 'custom';
interface ProviderPreset {
  label: string;
  imapHost?: string; imapPort?: number;
  smtpHost?: string; smtpPort?: number;
  appPassUrl?: string;   // где создать «пароль приложения»
  hint?: string;         // особенности провайдера (2FA и т.п.)
}
const PROVIDERS: Record<ProviderKey, ProviderPreset> = {
  google: {
    label: 'Google (Gmail)',
    imapHost: 'imap.gmail.com', imapPort: 993, smtpHost: 'smtp.gmail.com', smtpPort: 465,
    appPassUrl: 'https://myaccount.google.com/apppasswords',
    hint: tr('Google не принимает обычный пароль ящика. Включите двухэтапную аутентификацию и создайте «пароль приложения» — введите его в поле «Пароль».'),
  },
  outlook: {
    label: 'Outlook / Microsoft 365',
    imapHost: 'outlook.office365.com', imapPort: 993, smtpHost: 'smtp.office365.com', smtpPort: 587,
    appPassUrl: 'https://account.live.com/proofs/AppPassword',
    hint: tr('Для личных аккаунтов с двухфакторной защитой создайте «пароль приложения». Для рабочих Microsoft 365 IMAP может быть отключён администратором.'),
  },
  yandex: {
    label: tr('Яндекс'),
    imapHost: 'imap.yandex.ru', imapPort: 993, smtpHost: 'smtp.yandex.ru', smtpPort: 465,
    appPassUrl: 'https://id.yandex.ru/security/app-passwords',
    hint: tr('Создайте «пароль приложения» (Почта → IMAP) — обычный пароль Яндекс ID не подойдёт.'),
  },
  mailru: {
    label: 'Mail.ru / VK WorkMail',
    imapHost: 'imap.mail.ru', imapPort: 993, smtpHost: 'smtp.mail.ru', smtpPort: 465,
    appPassUrl: 'https://id.mail.ru/security',
    hint: tr('Создайте «пароль для внешних приложений» — обычный пароль не подойдёт.'),
  },
  beget: {
    label: 'Beget',
    imapHost: 'imap.beget.com', imapPort: 993, smtpHost: 'smtp.beget.com', smtpPort: 465,
  },
  custom: { label: tr('Другой (вручную)') },
};
const PROVIDER_ORDER: readonly ProviderKey[] = ['google', 'outlook', 'yandex', 'mailru', 'beget', 'custom'];

const provider = ref<ProviderKey>('custom');

// ── OAuth «Войти через окно провайдера» ──
// Соответствие пресета формы OAuth-провайдеру бэкенда.
const OAUTH_OF: Partial<Record<ProviderKey, { key: string; title: string }>> = {
  google: { key: 'google', title: 'Google' },
  outlook: { key: 'microsoft', title: 'Microsoft' },
  yandex: { key: 'yandex', title: tr('Яндекс') },
};
// Какие провайдеры реально настроены на сервере (есть ключи приложения).
const oauthConfigured = ref<Record<string, boolean>>({});
onMounted(() => {
  void api.mail.oauthProviders().then((m) => { oauthConfigured.value = m; }).catch(() => { /* нет — кнопки просто объяснят */ });
});
const oauthBusy = ref(false);

/** Открыть окно входа провайдера; по закрытию/успеху обновить список ящиков. */
async function connectViaOAuth(): Promise<void> {
  const target = OAUTH_OF[provider.value];
  if (!target || oauthBusy.value) return;
  oauthBusy.value = true;
  try {
    const { url } = await api.mail.oauthStart(target.key);
    const popup = window.open(url, 'mail-oauth', 'width=540,height=700');
    if (!popup) { toast.error(tr('Браузер заблокировал всплывающее окно — разрешите popup для этого сайта')); return; }
    const before = boxes.value.length;
    // Ждём закрытия окна (успех/отмена), затем перечитываем список.
    await new Promise<void>((resolve) => {
      const timer = setInterval(() => {
        if (popup.closed) { clearInterval(timer); resolve(); }
      }, 700);
      setTimeout(() => { clearInterval(timer); resolve(); }, 3 * 60_000);
    });
    await load();
    if (boxes.value.length > before) toast.success(tr('Ящик подключён через окно входа'), { description: target.title });
  } catch (e) {
    toast.error(tr('Вход через {v0} недоступен', { v0: target.title }), { description: e instanceof Error ? e.message : undefined });
  } finally {
    oauthBusy.value = false;
  }
}

function applyProvider(p: ProviderKey): void {
  provider.value = p;
  const preset = PROVIDERS[p];
  if (preset.imapHost) {
    form.incomingHost = preset.imapHost;
    form.incomingPort = preset.imapPort ?? 993;
    form.incomingSsl = true;
    form.outgoingHost = preset.smtpHost ?? '';
    form.outgoingPort = preset.smtpPort ?? 465;
    form.outgoingSsl = true;
    form.smtpUseIncoming = true;
    form.smtpPass = '';
  }
}

/** Определить провайдера по IMAP-хосту (для режима редактирования). */
function detectProvider(host: string): ProviderKey {
  const h = host.toLowerCase();
  for (const key of PROVIDER_ORDER) {
    const p = PROVIDERS[key];
    if (p.imapHost && h === p.imapHost) return key;
  }
  return 'custom';
}
function emptyForm(): Form {
  return {
    name: '', email: '', password: '',
    incomingHost: '', incomingPort: 993, incomingSsl: true, folder: 'INBOX', spamFolder: '__auto__',
    sentFolder: '__auto__', appendSent: false,
    leaveCopies: true, enabled: true,
    outgoingHost: '', outgoingPort: 465, outgoingSsl: true,
    smtpUseIncoming: true, smtpUser: '', smtpPass: '',
    isDefault: false,
  };
}
const form = reactive<Form>(emptyForm());
const editingId = ref<number | null>(null);
const saving = ref(false);
const testing = ref(false);
const discovering = ref(false);
const discoveredFolders = ref<{ path: string; role: string | null }[]>([]);
let discoverSeq = 0;
const selectableFolders = computed(() => discoveredFolders.value.filter((f) => f.path.length > 0));
// Reka UI SelectItem запрещает value="", поэтому «не забирать» кодируем маркером.
const FOLDER_NONE = '__none__';
const toSelectFolder = (value: string): string => (value === '' ? FOLDER_NONE : value);
const fromSelectFolder = (value: unknown): string => {
  const s = String(value ?? '__auto__');
  return s === FOLDER_NONE ? '' : s;
};

function cancelFolderDiscovery(): void {
  discoverSeq += 1;
  discovering.value = false;
  discoveredFolders.value = [];
}

async function discoverFolders(): Promise<void> {
  const targetId = editingId.value;
  if (targetId == null || discovering.value) return;
  const seq = ++discoverSeq;
  discovering.value = true;
  try {
    const folders = await api.mail.mailboxFolders(targetId);
    // Запоздавший ответ после переключения ящика/сброса формы отбрасываем (#688).
    if (seq !== discoverSeq || editingId.value !== targetId) return;
    discoveredFolders.value = folders;
    toast.success(tr('Сервер сообщил о {v0} папках', { v0: folders.length }));
  } catch (e) {
    if (seq !== discoverSeq || editingId.value !== targetId) return;
    toast.error(e instanceof Error ? e.message : tr('Не удалось получить папки с сервера'));
  } finally {
    if (seq === discoverSeq) discovering.value = false;
  }
}

function resetForm(): void {
  Object.assign(form, emptyForm());
  editingId.value = null;
  provider.value = 'custom';
  cancelFolderDiscovery();
}

onMounted(() => { void load(); });
onBeforeUnmount(() => { discoverSeq += 1; });

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const emailValid = computed<boolean>(() => EMAIL_RE.test(form.email.trim()));
const formValid = computed<boolean>(() =>
  emailValid.value && form.incomingHost.trim().length > 0 && form.outgoingHost.trim().length > 0);

// SSL 465 ↔ STARTTLS 587: порт следует за протоколом (входящий: 993 ↔ 143).
function onIncomingSsl(v: boolean): void {
  form.incomingSsl = v;
  if (v && form.incomingPort === 143) form.incomingPort = 993;
  else if (!v && form.incomingPort === 993) form.incomingPort = 143;
}
function onOutgoingSsl(v: boolean): void {
  form.outgoingSsl = v;
  if (!v && form.outgoingPort === 465) form.outgoingPort = 587;
}
function onSmtpUseIncoming(v: boolean): void {
  form.smtpUseIncoming = v;
  if (v) form.smtpPass = '';
}

// Отключение «оставлять копии» = включение удаления писем с сервера — переспрашиваем.
async function onLeaveCopies(v: boolean): Promise<void> {
  if (v) { form.leaveCopies = true; return; }
  const ok = await openConfirmDialog({
    title: tr('Отключить хранение копий на сервере?'),
    message: tr('После успешной загрузки в Team ERP письма будут БЕЗВОЗВРАТНО удалены с почтового ящика-источника (режим как у POP3). Копий на сервере не останется.'),
    confirmLabel: tr('Отключить'), destructive: true,
  });
  form.leaveCopies = !ok; // отказ → копии остаются (галочка не снимается)
}

function startEdit(b: MailboxItem): void {
  cancelFolderDiscovery();
  editingId.value = b.id;
  provider.value = b.smtpUseIncoming ? detectProvider(b.incomingHost) : 'custom';
  Object.assign(form, {
    name: b.name, email: b.email, password: '',
    incomingHost: b.incomingHost, incomingPort: b.incomingPort, incomingSsl: b.incomingSsl, folder: b.folder, spamFolder: b.spamFolder ?? '__auto__',
    sentFolder: b.sentFolder ?? '__auto__', appendSent: b.appendSent,
    leaveCopies: b.leaveCopies, enabled: b.enabled,
    outgoingHost: b.outgoingHost, outgoingPort: b.outgoingPort, outgoingSsl: b.outgoingSsl,
    smtpUseIncoming: b.smtpUseIncoming, smtpUser: b.smtpUseIncoming ? '' : (b.smtpUser ?? ''), smtpPass: '',
    isDefault: b.isDefault,
  });
}

function buildInput(): MailMailboxInput {
  const smtpUser = form.smtpUser.trim();
  return {
    name: form.name.trim(),
    email: form.email.trim(),
    ...(form.password ? { password: form.password } : {}),
    incomingHost: form.incomingHost.trim(),
    incomingPort: Number(form.incomingPort) || 993,
    incomingSsl: form.incomingSsl,
    folder: form.folder.trim() || 'INBOX',
    spamFolder: form.spamFolder === '__auto__' ? null : form.spamFolder.trim(),
    sentFolder: form.sentFolder === '__auto__' ? null : form.sentFolder.trim(),
    appendSent: form.appendSent,
    leaveCopies: form.leaveCopies,
    enabled: form.enabled,
    outgoingHost: form.outgoingHost.trim(),
    outgoingPort: Number(form.outgoingPort) || 465,
    outgoingSsl: form.outgoingSsl,
    smtpUseIncoming: form.smtpUseIncoming,
    ...(form.smtpUseIncoming ? {} : { ...(smtpUser ? { smtpUser } : {}), ...(form.smtpPass ? { smtpPass: form.smtpPass } : {}) }),
    isDefault: form.isDefault,
  };
}

async function persist(): Promise<number | null> {
  if (!formValid.value || saving.value) return null;
  saving.value = true;
  try {
    const input = buildInput();
    const saved = editingId.value != null
      ? await api.mail.updateMailbox(editingId.value, input)
      : await api.mail.createMailbox(input);
    // Запоминаем id созданного ящика до проверки соединения: при ошибке теста
    // повторное сохранение обновит его, а не создаст дубликат (#686).
    editingId.value = saved.id;
    // Настройки ящика обновились — прежний результат ручной проверки устарел (#689).
    clearLiveCheck(saved.id);
    await load();
    return saved.id;
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось сохранить ящик'));
    return null;
  } finally {
    saving.value = false;
  }
}

async function onSave(): Promise<void> {
  const id = await persist();
  if (id != null) { toast.success(tr('Почтовый ящик сохранён')); resetForm(); }
}

async function onSaveAndTest(): Promise<void> {
  const id = await persist();
  if (id == null) return;
  testing.value = true;
  try {
    await api.mail.testMailbox({ ...buildInput(), id });
    setLiveCheck(id, 'ok');
    toast.success(tr('Соединение успешно'), { description: `${form.email.trim()} — IMAP + SMTP` });
    if (editingId.value === id) resetForm();
  } catch (e) {
    setLiveCheck(id, 'fail');
    toast.error(tr('Не удалось подключиться'), { description: e instanceof Error ? e.message : undefined });
  } finally {
    testing.value = false;
  }
}

// Разобрать все письма по полкам заново (ручные отметки не трогаются).
const reclassifying = ref(false);
async function reclassifyNow(): Promise<void> {
  if (reclassifying.value) return;
  reclassifying.value = true;
  try {
    const r = await api.mail.reclassify();
    toast.success(tr('Разобрано: переложено {v0} из {v1} писем', { v0: r.changed + r.bulkDemoted, v1: r.scanned }));
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось разобрать письма'));
  } finally {
    reclassifying.value = false;
  }
}

async function syncNow(b: MailMailbox): Promise<void> {
  if (syncingId.value !== null) return;
  syncingId.value = b.id;
  try {
    const res = await api.mail.syncMailbox(b.id);
    // Успешная синхронизация снимает устаревший статус прошлой ручной проверки (#689).
    clearLiveCheck(b.id);
    toast.success(res.inserted > 0 ? tr('Принято новых писем: {v0}', { v0: res.inserted }) : tr('Новых писем нет'), { description: b.email });
    await load();
  } catch (e) {
    setLiveCheck(b.id, 'fail');
    toast.error(tr('Ошибка синхронизации'), { description: e instanceof Error ? e.message : undefined });
  } finally {
    syncingId.value = null;
  }
}

async function removeBox(b: MailMailbox): Promise<void> {
  if (deletingId.value !== null) return;
  if (!(await confirmAction(tr('Удалить почтовый ящик «{v0}»? Приём и отправка для него будут отключены.', { v0: b.email }), {'effect': tr('Подключение почтового ящика будет удалено.'), 'scope': tr('Приём и отправка писем через выбранное подключение.'), 'undo': tr('Для возобновления работы подключите ящик заново.')}))) return;
  deletingId.value = b.id;
  try {
    await api.mail.deleteMailbox(b.id);
    clearLiveCheck(b.id);
    toast.success(tr('Ящик «{v0}» удалён', { v0: b.email }));
    if (editingId.value === b.id) resetForm();
    await load();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось удалить ящик'));
  } finally {
    deletingId.value = null;
  }
}

// Дата с годом, без года — только сегодняшнее время (аудит почты 16.10.2026, M9).
function fmtSync(iso: string | null): string {
  if (!iso) return tr('ещё не синхронизировался');
  return formatMailMoment(iso);
}

/**
 * Строка про «Отправленные» сервера (#60721): какая папка определена и когда
 * её в последний раз прочитали. Письма из Outlook и с телефона попадают в
 * «Отправленные» ERP отсюда — человеку важно видеть, что это работает.
 */
function sentLine(b: MailMailbox): string {
  if (b.sentFolder === '') return tr('Отправленные с сервера не забираются');
  if (b.sentFolder == null) return tr('Папка «Отправленные» определится при синхронизации');
  const when = b.sentSyncedAt ? tr('прочитана {v0}', { v0: formatMailMoment(b.sentSyncedAt) }) : tr('ещё не прочитана');
  return tr('Отправленные: {v0} · {v1}', { v0: b.sentFolder, v1: when });
}

/** Microsoft через окно входа шлёт письма через Graph — копию в Sent Items кладёт сам. */
const appendSentByServer = computed<boolean>(() => {
  const box = boxes.value.find((b) => b.id === editingId.value);
  return box?.authType === 'oauth' && box.oauthProvider === 'microsoft';
});

const busy = computed<boolean>(() => saving.value || testing.value);
</script>

<template>
  <!-- min-w-0 на гриде и секциях: у грид-элементов min-width:auto по умолчанию,
       из-за чего длинные строки ящика распирали карточку настроек вправо. -->
  <div class="grid min-w-0 gap-4">
    <!-- список ящиков -->
    <section class="min-w-0 space-y-2">
      <div class="flex items-center gap-2">
        <div class="flex-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{{ tr('Подключённые ящики') }}</div>
        <!-- Переразбор всей почты по полкам: нужен после подключения ящика с историей
             (новые ящики разбираются сами после первой синхронизации). -->
        <Button
          type="button"
          variant="outline"
          size="xs"
          class="gap-1.5 text-muted-foreground hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
          :disabled="reclassifying"
          @click="reclassifyNow"
        >
          <Loader2 v-if="reclassifying" class="size-3.5 animate-spin" />
          <Inbox v-else class="size-3.5" /> {{ tr('Разобрать по полкам') }} </Button>
      </div>

      <div v-if="loading" class="grid place-items-center py-6 text-muted-foreground"><Loader2 class="size-5 animate-spin" /></div>

      <Banner v-else-if="loadError" tone="danger" :title="loadError">
        <template #actions>
          <Button type="button" variant="destructive-soft" size="xs" @click="load">{{ tr('Повторить') }}</Button>
        </template>
      </Banner>

      <ul v-else-if="boxes.length" class="space-y-1.5">
        <li v-for="b in boxes" :key="b.id" class="flex items-center gap-2.5 rounded-lg border px-3 py-2" :class="editingId === b.id ? 'border-primary ring-1 ring-primary' : 'border-border'">
          <span class="grid size-7 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground"><Mail class="size-4" /></span>
          <div class="min-w-0 flex-1">
            <div class="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
              <span class="min-w-0 truncate text-sm font-medium text-foreground">{{ b.email }}</span>
              <span v-if="b.isDefault" class="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-primary/10 px-1.5 py-0.5 text-xs font-medium text-primary"><Star class="size-2.5" /> {{ tr('по умолчанию') }}</span>
              <span v-if="b.authType === 'oauth'" class="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-primary/10 px-1.5 py-0.5 text-xs font-medium text-primary">
                <LogIn class="size-2.5" /> {{ tr('через') }} {{ b.oauthProvider === 'google' ? 'Google' : b.oauthProvider === 'microsoft' ? 'Microsoft' : tr('Яндекс') }}
              </span>
              <span v-if="!b.enabled" class="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-xs font-medium text-muted-foreground">{{ tr('приём выкл') }}</span>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                :selected="b.teamFeed || b.supportLine"
                class="h-auto min-h-6 shrink-0 rounded-full px-2 py-0.5 text-xs font-medium disabled:pointer-events-auto disabled:cursor-default"
                :class="b.teamFeed || b.supportLine ? 'bg-primary/10 text-primary disabled:text-primary' : 'bg-muted text-muted-foreground hover:text-foreground'"
                :data-test="`team-feed-${b.id}`"
                :aria-pressed="b.teamFeed || b.supportLine"
                :disabled="b.supportLine || teamFeedSaving != null"
                :title="b.supportLine ? tr('Ящик поддержки: его письма команда видит всегда')
                  : b.teamFeed ? tr('Переписка с клиентами видна команде в карточке контрагента. Нажмите, чтобы сделать ящик личным')
                  : tr('Письма видите только вы. Нажмите, чтобы переписка с клиентами была видна команде в карточке контрагента')"
                @click="toggleTeamFeed(b)"
              >{{ b.supportLine ? tr('ящик поддержки') : b.teamFeed ? tr('рабочий: виден команде') : tr('личный') }}</Button>
              <!-- статус связи с сервером (как «Подключено» в Outlook) -->
              <span class="inline-flex shrink-0 items-center gap-1 rounded-full bg-muted/60 px-1.5 py-0.5 text-xs font-medium"
                :class="statusOf(b).kind === 'fail' ? 'text-destructive'
                  : statusOf(b).kind === 'warn' ? 'text-status-warning-fg'
                  : statusOf(b).kind === 'ok' ? 'text-status-success-fg' : 'text-muted-foreground'">
                <span class="size-1.5 rounded-full" :class="STATUS_DOT[statusOf(b).kind]"></span>
                {{ statusOf(b).label }}
              </span>
            </div>
            <div class="truncate text-xs text-muted-foreground">
              IMAP {{ b.incomingHost }}:{{ b.incomingPort }} · SMTP {{ b.outgoingHost }}:{{ b.outgoingPort }} · {{ fmtSync(b.lastSyncAt) }}
              <!-- Дата последнего письма отвечает на вопрос, который к «Подключено»
                   не сводится: доходит ли до нас почта вообще. -->
              <template v-if="b.lastInboundAt"> {{ tr('· последнее письмо') }} {{ fmtSync(b.lastInboundAt) }}</template>
            </div>
            <div class="truncate text-xs text-muted-foreground" :title="b.sentFolder ?? undefined">{{ sentLine(b) }}</div>
            <div v-if="b.sentError" class="text-xs text-status-warning-fg" :title="b.sentError">{{ b.sentError }}</div>
            <!-- Связь есть, а писем нет: чаще всего ящик переехал к другому
                 провайдеру, а настройка осталась от прежнего. Если DNS домена
                 это подтверждает, показываем прямой разбор вместо догадки. -->
            <div v-if="b.serverHint" class="text-xs text-status-warning-fg">
              {{ b.serverHint }}
            </div>
            <div
              v-else-if="statusOf(b).kind === 'warn'"
              class="text-xs text-status-warning-fg"
            >
              {{ tr('Соединение проходит, но писем не приходит.') }}
              <span class="text-muted-foreground">
                {{ tr('Проверьте, тот ли это сервер: у переехавшего ящика адрес IMAP меняется.') }}
              </span>
            </div>
            <!-- Ошибку подключения объясняем словами, а сырой текст держим в
                 подсказке: по «wrong version number» решение не принимается. -->
            <div v-if="b.lastError" class="text-xs text-destructive" :title="b.lastError">
              <template v-if="explainMailError(b.lastError)">
                {{ explainMailError(b.lastError)!.title }}.
                <span class="text-muted-foreground">{{ explainMailError(b.lastError)!.hint }}</span>
              </template>
              <template v-else>{{ tr('ошибка:') }} {{ b.lastError }}</template>
            </div>
          </div>
          <ButtonGroup :attached="false" class="shrink-0 gap-0.5" :aria-label="tr('Действия с ящиком {v0}', { v0: b.email })">
            <Button type="button" variant="ghost" size="icon-xs" class="shrink-0 text-muted-foreground hover:text-foreground" :disabled="testingRowId === b.id" :title="tr('Проверить соединение')" :aria-label="tr('Проверить соединение')" @click="checkConnection(b)">
              <Loader2 v-if="testingRowId === b.id" class="size-4 animate-spin" />
              <PlugZap v-else class="size-4" />
            </Button>
            <Button type="button" variant="ghost" size="icon-xs" class="shrink-0 text-muted-foreground hover:text-foreground" :disabled="syncingId === b.id" :title="tr('Синхронизировать сейчас')" :aria-label="tr('Синхронизировать')" @click="syncNow(b)">
              <Loader2 v-if="syncingId === b.id" class="size-4 animate-spin" />
              <RefreshCw v-else class="size-4" />
            </Button>
            <Button type="button" variant="ghost" size="icon-xs" class="shrink-0 text-muted-foreground hover:text-foreground" :title="tr('Редактировать')" :aria-label="tr('Редактировать')" @click="startEdit(b)"><Pencil class="size-4" /></Button>
            <Button type="button" variant="ghost" size="icon-xs" class="shrink-0 text-muted-foreground hover:bg-[var(--v5b-destructive-soft-bg)] hover:text-[var(--v5b-destructive-soft-fg)]" :disabled="deletingId === b.id" :title="tr('Удалить')" :aria-label="tr('Удалить')" @click="removeBox(b)">
              <Loader2 v-if="deletingId === b.id" class="size-4 animate-spin" />
              <Trash2 v-else class="size-4" />
            </Button>
          </ButtonGroup>
        </li>
      </ul>

      <p v-else class="rounded-lg border border-dashed border-border px-3 py-4 text-center text-xs text-muted-foreground">{{ tr('Пока нет подключённых ящиков.') }}</p>
    </section>

    <!-- форма ящика -->
    <section class="min-w-0 space-y-4 rounded-lg border border-border bg-muted/30 p-3">
      <div class="flex items-center justify-between">
        <div class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{{ editingId != null ? tr('Редактирование ящика') : tr('Новый ящик') }}</div>
        <Button
          v-if="editingId != null"
          type="button"
          variant="ghost"
          size="xs"
          class="h-auto min-h-6 gap-1 px-1.5 py-0.5 text-xs text-muted-foreground hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3"
          @click="resetForm"
        ><Plus class="size-3" /> {{ tr('Новый') }}</Button>
      </div>

      <!-- провайдер: сервера подставляются сами -->
      <div class="space-y-1.5">
        <Label class="text-xs text-muted-foreground">{{ tr('Провайдер почты') }}</Label>
        <div class="flex flex-wrap gap-1.5" role="group" :aria-label="tr('Провайдер почты')">
          <Button
            v-for="key in PROVIDER_ORDER"
            :key="key"
            type="button"
            variant="outline"
            size="xs"
            :selected="provider === key"
            :aria-pressed="provider === key"
            class="rounded-full px-3 text-xs"
            @click="applyProvider(key)"
          >
            {{ PROVIDERS[key].label }}
          </Button>
        </div>
        <!-- OAuth: главный путь для Google/Outlook/Яндекс — окно подтверждения провайдера -->
        <div v-if="OAUTH_OF[provider]" class="flex flex-wrap items-center gap-2">
          <Button type="button" variant="default" size="sm" :disabled="oauthBusy" @click="connectViaOAuth">
            <Loader2 v-if="oauthBusy" class="size-4 animate-spin" />
            <LogIn v-else class="size-4" /> {{ tr('Войти через') }} {{ OAUTH_OF[provider]?.title }}
          </Button>
          <span class="text-xs text-muted-foreground">
            {{ oauthConfigured[OAUTH_OF[provider]!.key]
              ? tr('откроется окно провайдера — подтвердите, что это вы, и ящик подключится сам')
              : tr('требуются ключи приложения на сервере — кнопка подскажет, чего не хватает') }}
          </span>
        </div>

        <p v-if="PROVIDERS[provider].hint" class="rounded-md border border-status-warning-border bg-status-warning-bg px-2.5 py-2 text-xs leading-snug text-muted-foreground">
          {{ OAUTH_OF[provider] ? tr('Запасной путь без окна входа: ') : '' }}{{ PROVIDERS[provider].hint }}
          <a
            v-if="PROVIDERS[provider].appPassUrl"
            :href="PROVIDERS[provider].appPassUrl"
            target="_blank" rel="noopener noreferrer"
            class="font-medium text-primary underline"
          >{{ tr('Создать пароль приложения ↗') }}</a>
        </p>
      </div>

      <!-- общие -->
      <div class="grid grid-cols-2 gap-2">
        <div class="space-y-1.5">
          <Label for="mb-name" class="text-xs text-muted-foreground">{{ tr('Описание') }}</Label>
          <Input id="mb-name" v-model="form.name" :placeholder="tr('Например: Поддержка')" />
        </div>
        <div class="space-y-1.5">
          <Label for="mb-email" class="text-xs text-muted-foreground">{{ tr('Адрес эл. почты') }}</Label>
          <Input id="mb-email" v-model="form.email" type="email" autocomplete="off" placeholder="a@company.ru" />
          <p v-if="form.email.trim() && !emailValid" class="text-xs text-destructive">{{ tr('Укажите корректный e-mail.') }}</p>
        </div>
      </div>
      <div class="space-y-1.5">
        <Label for="mb-pass" class="text-xs text-muted-foreground">{{ tr('Пароль') }}</Label>
        <PasswordInput id="mb-pass" v-model="form.password" :placeholder="editingId != null ? tr('не менять') : tr('пароль ящика')" />
      </div>

      <!-- у известного провайдера сервера настроены — показываем строку-резюме -->
      <div v-if="provider !== 'custom'" class="rounded-lg border border-border bg-background px-3 py-2 text-xs text-muted-foreground">
        {{ tr('Сервера настроены автоматически: IMAP') }} {{ form.incomingHost }}:{{ form.incomingPort }} · SMTP {{ form.outgoingHost }}:{{ form.outgoingPort }}
      </div>

      <!-- входящий сервер -->
      <div v-show="provider === 'custom'" class="space-y-2 rounded-lg border border-border bg-background p-3">
        <div class="flex items-center gap-1.5 text-xs font-semibold text-foreground"><Inbox class="size-3.5 text-primary" /> {{ tr('Сервер входящих (IMAP)') }}</div>
        <div class="grid grid-cols-[1fr_5rem] gap-2">
          <div class="space-y-1.5">
            <Label for="mb-ihost" class="text-xs text-muted-foreground">{{ tr('Сервер') }}</Label>
            <Input id="mb-ihost" v-model="form.incomingHost" autocomplete="off" placeholder="imap.company.ru" />
          </div>
          <div class="space-y-1.5">
            <Label for="mb-iport" class="text-xs text-muted-foreground">{{ tr('Порт') }}</Label>
            <Input id="mb-iport" type="number" :model-value="form.incomingPort" @update:model-value="form.incomingPort = Number($event) || 993" />
          </div>
        </div>
        <div class="grid grid-cols-[1fr_auto] items-end gap-2">
          <div class="space-y-1.5">
            <Label for="mb-folder" class="text-xs text-muted-foreground">{{ tr('Папка') }}</Label>
            <Input id="mb-folder" v-model="form.folder" autocomplete="off" placeholder="INBOX" />
          </div>
          <label class="flex cursor-pointer items-center gap-2 rounded-md border border-border px-2.5 py-2 text-sm">
            <Checkbox :aria-label="tr('SSL/TLS для сервера входящих (IMAP)')" :model-value="form.incomingSsl" @update:model-value="onIncomingSsl($event === true)" />
            <span>SSL/TLS</span>
          </label>
        </div>
      </div>

      <div class="space-y-2 rounded-lg border border-border bg-background p-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span class="text-xs font-semibold">{{ tr('Папки почтового сервера') }}</span>
          <Button type="button" size="sm" variant="outline" :disabled="editingId == null || discovering" @click="discoverFolders">
            <Loader2 v-if="discovering" class="size-3.5 animate-spin" />
            <RefreshCw v-else class="size-3.5" /> {{ tr('Получить папки с сервера') }} </Button>
        </div>
        <p class="text-xs text-muted-foreground">{{ tr('Спам из каждого ящика забирается автоматически, если сервер помечает его папку как Junk или Spam. Сохраните новый ящик или изменения в существующем, затем запросите список папок с сервера и при необходимости выберите их вручную.') }}</p>
        <div v-if="selectableFolders.length" class="grid gap-2 sm:grid-cols-2">
          <div class="space-y-1">
            <Label class="text-xs">{{ tr('Входящие') }}</Label>
            <Select :model-value="form.folder || 'INBOX'" @update:model-value="form.folder = String($event)">
              <SelectTrigger class="w-full" :aria-label="tr('Входящие')">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem v-if="form.folder && !selectableFolders.some((f) => f.path === form.folder)" :value="form.folder">{{ form.folder }}</SelectItem>
                <SelectItem v-for="f in selectableFolders" :key="f.path" :value="f.path">{{ f.path }}{{ f.role ? ` (${f.role})` : '' }}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div class="space-y-1">
            <Label class="text-xs">{{ tr('Спам') }}</Label>
            <Select :model-value="toSelectFolder(form.spamFolder)" @update:model-value="form.spamFolder = fromSelectFolder($event)">
              <SelectTrigger class="w-full" :aria-label="tr('Спам')">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__auto__">{{ tr('Определять автоматически') }}</SelectItem>
                <SelectItem :value="FOLDER_NONE">{{ tr('Не забирать спам') }}</SelectItem>
                <SelectItem v-if="form.spamFolder && form.spamFolder !== '__auto__' && !selectableFolders.some((f) => f.path === form.spamFolder)" :value="form.spamFolder">{{ form.spamFolder }}</SelectItem>
                <SelectItem v-for="f in selectableFolders" :key="f.path" :value="f.path">{{ f.path }}{{ f.role ? ` (${f.role})` : '' }}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div class="space-y-1">
            <Label class="text-xs">{{ tr('Отправленные') }}</Label>
            <Select :model-value="toSelectFolder(form.sentFolder)" @update:model-value="form.sentFolder = fromSelectFolder($event)">
              <SelectTrigger class="w-full" :aria-label="tr('Отправленные')">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__auto__">{{ tr('Определять автоматически') }}</SelectItem>
                <SelectItem :value="FOLDER_NONE">{{ tr('Не забирать отправленные') }}</SelectItem>
                <SelectItem v-if="form.sentFolder && form.sentFolder !== '__auto__' && !selectableFolders.some((f) => f.path === form.sentFolder)" :value="form.sentFolder">{{ form.sentFolder }}</SelectItem>
                <SelectItem v-for="f in selectableFolders" :key="f.path" :value="f.path">{{ f.path }}{{ f.role ? ` (${f.role})` : '' }}</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        <div v-else class="space-y-2">
          <Select :model-value="toSelectFolder(form.spamFolder)" @update:model-value="form.spamFolder = fromSelectFolder($event)">
            <SelectTrigger class="w-full" :aria-label="tr('Режим получения спама')">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__auto__">{{ tr('Определять папку спама автоматически') }}</SelectItem>
              <SelectItem :value="FOLDER_NONE">{{ tr('Не забирать спам') }}</SelectItem>
              <SelectItem v-if="form.spamFolder && form.spamFolder !== '__auto__'" :value="form.spamFolder">{{ tr('Своя папка:') }} {{ form.spamFolder }}</SelectItem>
            </SelectContent>
          </Select>
          <label class="block space-y-1 text-xs">{{ tr('Или укажите имя папки вручную') }} <Input :model-value="form.spamFolder === '__auto__' ? '' : form.spamFolder" :placeholder="tr('Например: Junk или Spam')" @update:model-value="form.spamFolder = String($event)" />
          </label>
          <Select :model-value="toSelectFolder(form.sentFolder)" @update:model-value="form.sentFolder = fromSelectFolder($event)">
            <SelectTrigger class="w-full" :aria-label="tr('Папка «Отправленные»')">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__auto__">{{ tr('Определять папку «Отправленные» автоматически') }}</SelectItem>
              <SelectItem :value="FOLDER_NONE">{{ tr('Не забирать отправленные') }}</SelectItem>
              <SelectItem v-if="form.sentFolder && form.sentFolder !== '__auto__'" :value="form.sentFolder">{{ tr('Своя папка:') }} {{ form.sentFolder }}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <p class="text-xs text-muted-foreground">{{ tr('Письма, отправленные не из Team ERP — из Outlook, с телефона, из веб-почты, — забираются из папки «Отправленные» и встают в ту же переписку.') }}</p>
        <label class="flex items-start gap-2 text-sm" :class="appendSentByServer ? 'opacity-60' : 'cursor-pointer'">
          <Checkbox
            class="mt-0.5"
            :aria-label="tr('Сохранять отправленное из ERP в папку «Отправленные» на сервере')"
            :model-value="form.appendSent && !appendSentByServer"
            :disabled="appendSentByServer"
            @update:model-value="form.appendSent = $event === true"
          />
          <span>
            {{ tr('Сохранять отправленное из ERP в папку «Отправленные» на сервере') }}
            <span class="block text-xs text-muted-foreground">
              {{ appendSentByServer
                ? tr('Microsoft кладёт копию сама — галочка не нужна.')
                : tr('Включайте, если письма из ERP не видны в «Отправленных» Outlook или телефона. Gmail и Microsoft 365 кладут копию сами — для них включать не нужно, будет две копии.') }}
            </span>
          </span>
        </label>
      </div>

      <!-- поведение приёма: видно при любом провайдере -->
      <label class="flex cursor-pointer items-center gap-2 text-sm">
        <Checkbox :aria-label="tr('Оставлять копии сообщений на сервере')" :model-value="form.leaveCopies" @update:model-value="onLeaveCopies($event === true)" />
        <span>{{ tr('Оставлять копии сообщений на сервере') }}</span>
      </label>
      <label class="flex cursor-pointer items-center gap-2 text-sm">
        <Checkbox :aria-label="tr('Забирать письма автоматически (фоновый поллер)')" :model-value="form.enabled" @update:model-value="form.enabled = $event === true" />
        <span>{{ tr('Забирать письма автоматически (фоновый поллер)') }}</span>
      </label>

      <!-- исходящий сервер -->
      <div v-show="provider === 'custom'" class="space-y-2 rounded-lg border border-border bg-background p-3">
        <div class="flex items-center gap-1.5 text-xs font-semibold text-foreground"><Send class="size-3.5 text-primary" /> {{ tr('Сервер исходящих (SMTP)') }}</div>
        <div class="grid grid-cols-[1fr_5rem] gap-2">
          <div class="space-y-1.5">
            <Label for="mb-ohost" class="text-xs text-muted-foreground">{{ tr('Сервер') }}</Label>
            <Input id="mb-ohost" v-model="form.outgoingHost" autocomplete="off" placeholder="smtp.company.ru" />
          </div>
          <div class="space-y-1.5">
            <Label for="mb-oport" class="text-xs text-muted-foreground">{{ tr('Порт') }}</Label>
            <Input id="mb-oport" type="number" :model-value="form.outgoingPort" @update:model-value="form.outgoingPort = Number($event) || 465" />
          </div>
        </div>
        <label class="flex cursor-pointer items-center gap-2 text-sm">
          <Checkbox :aria-label="tr('SSL/TLS для сервера исходящих (SMTP)')" :model-value="form.outgoingSsl" @update:model-value="onOutgoingSsl($event === true)" />
          <span>SSL/TLS (465 — SSL, 587 — STARTTLS)</span>
        </label>
        <label class="flex cursor-pointer items-center gap-2 text-sm">
          <Checkbox :aria-label="tr('Использовать данные сервера входящей почты')" :model-value="form.smtpUseIncoming" @update:model-value="onSmtpUseIncoming($event === true)" />
          <span>{{ tr('Использовать данные сервера входящей почты') }}</span>
        </label>
        <div v-if="!form.smtpUseIncoming" class="grid grid-cols-2 gap-2 border-t pt-2.5">
          <div class="space-y-1.5">
            <Label for="mb-suser" class="text-xs text-muted-foreground">{{ tr('Логин SMTP') }}</Label>
            <Input id="mb-suser" v-model="form.smtpUser" autocomplete="off" :placeholder="tr('логин отправки')" />
          </div>
          <div class="space-y-1.5">
            <Label for="mb-spass" class="text-xs text-muted-foreground">{{ tr('Пароль SMTP') }}</Label>
            <PasswordInput id="mb-spass" v-model="form.smtpPass" :placeholder="editingId != null ? tr('не менять') : tr('пароль SMTP')" />
          </div>
        </div>
      </div>

      <label class="flex cursor-pointer items-center gap-2 text-sm">
        <Checkbox :aria-label="tr('Использовать по умолчанию для отправки')" :model-value="form.isDefault" @update:model-value="form.isDefault = $event === true" />
        <span>{{ tr('Использовать по умолчанию для отправки') }}</span>
      </label>

      <div class="flex flex-wrap items-center justify-end gap-2 border-t pt-3">
        <Button v-if="editingId != null" type="button" variant="ghost" size="sm" :disabled="busy" @click="resetForm">{{ tr('Отмена') }}</Button>
        <Button type="button" variant="outline" size="sm" :disabled="!formValid || busy" @click="onSaveAndTest">
          <Loader2 v-if="testing" class="size-4 animate-spin" />
          <ShieldCheck v-else class="size-4" /> {{ tr('Сохранить и протестировать') }} </Button>
        <Button type="button" variant="default" size="sm" :disabled="!formValid || busy" @click="onSave">
          <Loader2 v-if="saving && !testing" class="size-4 animate-spin" /> {{ tr('Сохранить') }} </Button>
      </div>
    </section>
  </div>
</template>
