<script setup lang="ts">
// Композер письма уровня Outlook: новое / ответ / ответ всем / пересылка.
// Rich-text тело — contenteditable с панелью форматирования (document.execCommand).
// Поля: Кому, Копия (сворачив.), СК/BCC (сворачив.), Тема. Вложения грузятся к
// черновику письма сразу при выборе файла (use-compose-attachments.ts).
// Подпись подтягивается из api.mail.settings и вставляется в новые/ответные письма.
// Отправка собирает html (sanitizeHtml) + text (htmlToPlain) и шлёт через api.mail.
// Контракт props (mode/base) и emits (sent/cancel) сохранён — MailView вызывает так же.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { api, type MailMessageDetail, type MailSendInput } from '../api';
import type { ComposeMode } from './mail-types';
import {
  addrFull, addrListEmails, formatBytes, prefixedSubject, replyAllRecipients, replyRecipients,
} from './mail-types';
import { useComposeAttachments } from './use-compose-attachments';
import { openPromptDialog } from '@/lib/confirm-dialog';
import {
  htmlToPlain, isHtmlEmpty, quoteHtml, sanitizeHtml,
} from './rich-text';
import { useMailSettings } from './use-mail-settings';
import { useMail } from './use-mail';
import { sendWithHold } from './undo-send';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { toast } from '@/components/ui/sonner';
import AddressAutocomplete from './AddressAutocomplete.vue';
import ReplyTemplates from './ReplyTemplates.vue';
import { withMailBrand } from './mail-brand-blocks';
import { MAIL_BRANDS, MAIL_BRAND_KEYS, type MailBrandKey } from '@avateam/shared';
import {
  Tooltip, TooltipTrigger, TooltipContent, TooltipProvider,
} from '@/components/ui/tooltip';
import {
  Send, FileText, X, Loader2, Reply, ReplyAll, Forward, Pencil,
  Bold, Italic, Underline, List, ListOrdered, Link, Paperclip, RemoveFormatting,
} from '@/components/icons';
import { t } from '@/i18n';

const props = defineProps<{
  mode: ComposeMode;
  base?: MailMessageDetail | null;
}>();

const emit = defineEmits<{
  (e: 'sent'): void;
  (e: 'cancel'): void;
}>();

// ── поля письма ──
const to = ref('');
const cc = ref('');
const bcc = ref('');
const subject = ref('');
const showCc = ref(false);
const showBcc = ref(false);

// contenteditable-элемент тела письма.
const bodyEl = ref<HTMLElement | null>(null);

const fileInput = ref<HTMLInputElement | null>(null);

const sending = ref(false);
const savingDraft = ref(false);
// Письмо отправлено или сохранено кнопкой — окно закрывается, и сохранять его
// черновиком при закрытии уже нечего (иначе отправленное письмо оставляло за
// собой копию в «Черновиках» — жучки №114, №194).
let finished = false;

// Активные состояния форматирования (для подсветки кнопок toolbar).
type FormatCmd = 'bold' | 'italic' | 'underline';
const activeFormats = ref<Readonly<Record<FormatCmd, boolean>>>({
  bold: false, italic: false, underline: false,
});

const MODE_TITLES: Record<ComposeMode, string> = {
  new: t('Новое письмо'),
  reply: t('Ответ'),
  replyAll: t('Ответить всем'),
  forward: t('Пересылка'),
};

const MODE_ICONS = {
  new: Pencil,
  reply: Reply,
  replyAll: ReplyAll,
  forward: Forward,
} as const;

const title = computed<string>(() => MODE_TITLES[props.mode]);
const titleIcon = computed(() => MODE_ICONS[props.mode]);

// busy блокирует действия: идёт отправка или сохранение.
const busy = computed<boolean>(() => sending.value || savingDraft.value);
// Пока файл грузится, отправка закрыта: письмо ушло бы без него.
const canSend = computed<boolean>(() =>
  to.value.trim().length > 0 && !busy.value && !attachments.uploading.value);

// id черновика, который продолжаем редактировать (если открыли черновик).
const draftId = computed<number | null>(() =>
  props.mode === 'new' && props.base?.folder === 'drafts' ? props.base.id : null,
);

// id письма, на которое отвечаем (для треда).
const inReplyTo = computed<number | null>(() =>
  props.mode === 'reply' || props.mode === 'replyAll' ? (props.base?.id ?? null) : null,
);

// Пересылка: чьи вложения сервер положит в черновик вместе с письмом.
const forwardOf = computed<number | null>(() =>
  props.mode === 'forward' ? (props.base?.id ?? null) : null,
);

// ── работа с содержимым contenteditable ──
function getBodyHtml(): string {
  return bodyEl.value?.innerHTML ?? '';
}

function setBodyHtml(html: string): void {
  if (bodyEl.value) bodyEl.value.innerHTML = html;
}

function insertSanitizedHtml(container: HTMLElement | null, cleanHtml: string): void {
  if (!cleanHtml) return;
  if (typeof document.execCommand === 'function' && document.execCommand('insertHTML', false, cleanHtml)) {
    return;
  }
  if (!container) return;
  const doc = new DOMParser().parseFromString(`<div>${cleanHtml}</div>`, 'text/html');
  const wrapper = doc.body.firstElementChild;
  if (!wrapper) return;
  const frag = document.createDocumentFragment();
  while (wrapper.firstChild) frag.appendChild(wrapper.firstChild);
  const sel = window.getSelection();
  if (sel && sel.rangeCount > 0 && container.contains(sel.anchorNode)) {
    const range = sel.getRangeAt(0);
    range.deleteContents();
    range.insertNode(frag);
    range.collapse(false);
  } else {
    container.appendChild(frag);
  }
}

function onPaste(e: ClipboardEvent): void {
  const html = e.clipboardData?.getData('text/html');
  if (!html) return;
  e.preventDefault();
  insertSanitizedHtml(bodyEl.value, sanitizeHtml(html));
  scheduleAutosave();
}
function insertReplyTemplate(text: string): void {
  const content = document.createElement('div');
  content.textContent = text;
  setBodyHtml('<div>' + content.innerHTML.replaceAll('\n', '<br>') + '</div><br>' + getBodyHtml());
  scheduleAutosave();
}

// Применяемые настройки почты — из singleton-стора (единый источник).
const settingsStore = useMailSettings();
const settings = computed(() => settingsStore.settings.value);

// ── Автосохранение черновика ──
// Письмо не должно теряться: упавшая отправка, перезагрузка страницы, закрытие
// композера — всё это раньше стирало набранный текст (реальный случай).
// Каждые пару секунд после изменений тихо сохраняем черновик; отправка с
// draftId затем превращает ЭТОТ ЖЕ черновик в письмо очереди — дублей нет.
const AUTOSAVE_MS = 2000;
const autosavedDraftId = ref<number | null>(null);
let autosaveTimer: ReturnType<typeof setTimeout> | null = null;
// Номер правки и номер последней сохранённой: черновик «грязный», пока они
// расходятся. Флаг «грязно» не сбрасывался после «Сохранить черновик», и окно
// при закрытии сохраняло письмо ещё раз — уже без текста (жучок №195).
let editRevision = 0;
let savedRevision = 0;

/*
 * Сохранения черновика идут строго друг за другом. Автосохранение и загрузка
 * файла могут начаться одновременно, и без очереди оба создали бы по
 * черновику — файл лёг бы в один, а письмо ушло бы из другого.
 */
let saveChain: Promise<unknown> = Promise.resolve();

/*
 * Содержимое письма снимается В МОМЕНТ вызова, а не когда до сохранения дойдёт
 * очередь. Раньше текст читался из редактора уже после закрытия окна — редактора
 * к тому времени не было, и черновик перезаписывался пустым телом: «Сохранить
 * черновик» терял текст, а письмо, отправленное потом из черновика, уходило без
 * него (жучки №195, №196). Номер черновика берётся в очереди: его мог завести
 * предыдущий шаг.
 */
function saveDraftQueued(content: DraftContent = snapshot(), revision = editRevision): Promise<MailMessageDetail> {
  const run = saveChain.then(async () => {
    const saved = await api.mail.saveDraft({ ...content, draftId: currentDraftId() });
    const isNew = autosavedDraftId.value !== saved.id && draftId.value !== saved.id;
    autosavedDraftId.value = saved.id;
    savedRevision = Math.max(savedRevision, revision);
    // Новый черновик меняет содержимое папки — бейдж «Черновики» иначе
    // оставался прежним: 2 в сайдбаре против трёх писем в списке. Окно к этому
    // моменту может быть уже закрыто, поэтому зовём стор, а не событие.
    if (isNew) refreshDrafts();
    return saved;
  });
  // Ошибку сохранения получает и показывает вызывающий (run возвращаем ему);
  // здесь цепочку только не даём оборвать — иначе следующие сохранения
  // повисли бы за упавшим.
  saveChain = run.catch(() => undefined);
  return run;
}

function refreshDrafts(): void {
  void mail.loadFolders();
  if (mail.activeFolder.value === 'drafts') void mail.loadThreads({ background: true });
}

/** id черновика этого письма; если черновика ещё нет — сохранить его. */
async function ensureDraft(): Promise<number> {
  const known = currentDraftId();
  if (known != null) return known;
  return (await saveDraftQueued()).id;
}

const attachments = useComposeAttachments(ensureDraft, (message) => toast.error(message));

function hasDraftContent(): boolean {
  return to.value.trim().length > 0 || subject.value.trim().length > 0
    || !isHtmlEmpty(sanitizeHtml(getBodyHtml()));
}

async function autosaveDraft(): Promise<void> {
  if (finished || editRevision === savedRevision || busy.value || !hasDraftContent()) return;
  try {
    await saveDraftQueued();
  } catch {
    // Тихо: автосохранение не должно мешать набору; правка остаётся
    // несохранённой, попробуем при следующем изменении или закрытии окна.
  }
}

function scheduleAutosave(): void {
  editRevision += 1;
  if (autosaveTimer) clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(() => { void autosaveDraft(); }, AUTOSAVE_MS);
}

// Фирменное оформление: шапка с логотипом и подвал вставляются в текст письма
// (mail-brand-blocks.ts) — их правят и удаляют как обычный текст. Черновик
// открывается со своим выбором, новое письмо — с выбором ящика по умолчанию.
const NO_BRAND = '__none__';
const brand = ref<MailBrandKey | null>(null);
const brandOptions = MAIL_BRAND_KEYS.map((key) => ({ key, name: MAIL_BRANDS[key].name }));

function applyBrand(): void {
  const origin = window.location.origin;
  // Сначала снимаем прежние фирменные блоки, санитизируем пользовательский текст,
  // затем добавляем выбранное оформление (так не теряются data-mail-brand и не проходит XSS).
  const stripped = withMailBrand(getBodyHtml(), null, origin);
  const safeBody = sanitizeHtml(stripped);
  setBodyHtml(brand.value ? withMailBrand(safeBody, brand.value, origin) : safeBody);
}

function onBrandChange(): void {
  applyBrand();
  scheduleAutosave();
}

function onBrandSelect(v: unknown): void {
  if (typeof v !== 'string') return;
  brand.value = v === NO_BRAND ? null : (v as MailBrandKey);
  onBrandChange();
}

function onFromAccountSelect(v: unknown): void {
  if (typeof v !== 'string') return;
  const id = Number(v);
  if (Number.isFinite(id)) fromAccountId.value = id;
}

watch([to, cc, bcc, subject], scheduleAutosave);

// Подпись пользователя (из настроек); пусто, если настройки не загрузились.
const signatureHtml = ref('');

async function loadSignature(): Promise<void> {
  try {
    await settingsStore.ensureLoaded();
    const sig = settings.value.signature;
    signatureHtml.value = sig.trim() ? quoteHtmlSignature(sig) : '';
  } catch {
    // graceful: без подписи, отправку не блокируем
    signatureHtml.value = '';
  }
}

// Подпись из настроек: HTML (из rich-редактора, с логотипом/цветами) — санитизируем
// и вставляем как есть; legacy plain-text — экранируем и переносим строки в <br>.
function quoteHtmlSignature(raw: string): string {
  if (/<[a-z][\s\S]*>/i.test(raw)) {
    return `<div class="mail-signature">${sanitizeHtml(raw)}</div>`;
  }
  const escaped = raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\r\n/g, '\n')
    .replace(/\n/g, '<br>');
  return `<div class="mail-signature">${escaped}</div>`;
}

// Источник цитаты для reply/forward: предпочитаем HTML, иначе текст.
function quotedSource(base: MailMessageDetail): string {
  const header = t('{v0} писал(а):', { v0: addrFull(base.from) });
  const safeHeader = header
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  const body = base.bodyHtml && base.bodyHtml.trim()
    ? quoteHtml(base.bodyHtml)
    : quoteHtml(base.bodyText);
  return `<p class="mail-quote-header">${safeHeader}</p>${body}`;
}

// Сборка начального HTML тела под режим. Подпись добавляется при наличии.
// Цитата оригинала в reply/forward — только если включена настройка quoteOnReply.
function buildInitialBody(): string {
  const base = props.base ?? null;
  const sig = signatureHtml.value ? `<p><br></p>${signatureHtml.value}` : '';
  const withQuote = settings.value.quoteOnReply;

  if ((props.mode === 'reply' || props.mode === 'replyAll') && base) {
    const quote = withQuote ? `<p><br></p>${quotedSource(base)}` : '';
    return `<p><br></p>${sig}${quote}`;
  }
  if (props.mode === 'forward' && base) {
    // Пересылка — это и есть исходное письмо: настройка «цитировать при
    // ответе» к ней не относится. С выключенной цитатой пересылка уходила
    // пустой (аудит почты 16.10.2026).
    const fwd = t('<p class="mail-quote-header">----- Пересылаемое сообщение -----</p>');
    return `<p><br></p>${sig}<p><br></p>${fwd}${quotedSource(base)}`;
  }
  // 'new' — возможно, продолжение черновика
  if (base && base.folder === 'drafts') {
    const draftHtml = base.bodyHtml && base.bodyHtml.trim()
      ? sanitizeHtml(base.bodyHtml)
      : escapeTextToHtml(base.bodyText);
    return draftHtml || '<p><br></p>';
  }
  // новое письмо: только подпись
  return `<p><br></p>${sig}`;
}

function escapeTextToHtml(text: string | null | undefined): string {
  if (!text) return '';
  const escaped = String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\r\n/g, '\n')
    .replace(/\n/g, '<br>');
  return `<p>${escaped}</p>`;
}

// ── ящик-отправитель («От кого») ──
// Отправка должна идти с конкретного подключённого адреса: он определяет и канал
// (SMTP/OAuth), и заголовок From, и то, в чьих «Отправленных» окажется копия.
const mail = useMail();
const fromAccountId = ref<number | null>(null);
// Только ящики, у которых реально настроена отправка: ящик без исходящего сервера
// сервер отвергнет с 400, а раньше письмо просто уходило через адрес по умолчанию.
const senderBoxes = computed(() => mail.mailAccounts.value.filter((b) => b.outgoingHost.trim().length > 0));
const showFromPicker = computed<boolean>(() => senderBoxes.value.length > 1);
const fromLabel = computed<string>(() => {
  const box = senderBoxes.value.find((b) => b.id === fromAccountId.value);
  return box?.email ?? t('ящик по умолчанию');
});

/*
 * «От» обязано совпадать с тем, что человек видит выбранным, или объяснять,
 * почему нет (жучок №114). Выбранный слева ящик бывает настроен только на
 * приём — тогда письмо уходит с другого адреса, и об этом говорим прямо, а не
 * молча подставляем чужой ящик. Без подключённых ящиков отправки письмо идёт
 * с внутреннего адреса — его и показываем, а не пустое место.
 */
const receiveOnlyBox = computed<string | null>(() => {
  const active = mail.activeAccountId.value;
  if (typeof active !== 'number' || senderBoxes.value.some((b) => b.id === active)) return null;
  return mail.mailAccounts.value.find((b) => b.id === active)?.email ?? null;
});
const internalAddress = computed<string>(() => settings.value.email);

/** Ящик, из которого логично отправлять: ящик исходного письма → выбранный → по умолчанию. */
function pickFromAccount(): number | null {
  const boxes = senderBoxes.value;
  if (boxes.length === 0) return null;

  // Ответ/пересылка — с того адреса, на который письмо пришло.
  const source = props.base?.mailboxEmail ?? null;
  if (source) {
    const bySource = boxes.find((b) => b.email.toLowerCase() === source.toLowerCase());
    if (bySource) return bySource.id;
  }
  // Иначе — выбранный в списке ящик (кроме псевдоящика «Без ящика»).
  const active = mail.activeAccountId.value;
  if (typeof active === 'number' && boxes.some((b) => b.id === active)) return active;
  // Ящик отправки один — он и есть отправитель. Было: null, «сервер сам
  // возьмёт адрес по умолчанию», а у единственного ящика отметки «по
  // умолчанию» обычно нет — письмо уходило в заглушку (аудит 16.10.2026).
  // В списке только ящики с настроенной отправкой, так что выбранный не
  // заблокирует окно письма.
  return (boxes.find((b) => b.isDefault) ?? boxes[0])?.id ?? null;
}

// Список ящиков может приехать позже, чем откроется окно письма, — тогда выбор
// «От» так и остался бы пустым. Доставляем его, когда данные пришли.
watch(senderBoxes, (boxes: typeof senderBoxes.value) => {
  if (fromAccountId.value == null && boxes.length > 0) fromAccountId.value = pickFromAccount();
});

// Префилл адресов/темы под режим (поля над телом).
function prefillFields(): void {
  const base = props.base ?? null;
  fromAccountId.value = pickFromAccount();

  if (props.mode === 'reply' && base) {
    to.value = replyRecipients(base, ownAddresses());
    subject.value = prefixedSubject('Re', base.subject);
    return;
  }
  if (props.mode === 'replyAll' && base) {
    // Свои адреса в копию не ставим: письмо самому себе — шум во «Входящих»
    // (аудит почты 16.10.2026).
    const recipients = replyAllRecipients(base, ownAddresses());
    to.value = recipients.to;
    cc.value = recipients.cc;
    showCc.value = cc.value.length > 0;
    subject.value = prefixedSubject('Re', base.subject);
    return;
  }
  if (props.mode === 'forward' && base) {
    to.value = '';
    subject.value = prefixedSubject('Fwd', base.subject);
    return;
  }
  // 'new' — продолжение черновика
  if (base && base.folder === 'drafts') {
    to.value = addrListEmails(base.to);
    cc.value = addrListEmails(base.cc);
    showCc.value = cc.value.length > 0;
    bcc.value = addrListEmails(base.bcc ?? []);
    showBcc.value = bcc.value.length > 0;
    subject.value = base.subject;
  }
}

/** Адреса, которые принадлежат самому человеку: его ящики и внутренний адрес. */
function ownAddresses(): string[] {
  return [
    ...mail.mailAccounts.value.map((b) => b.email),
    settings.value.email,
  ].filter((e): e is string => typeof e === 'string' && e.length > 0);
}

/** Вложения, которые человек видит в письме (встроенные в текст картинки — не в счёт). */
function visibleAttachments(base: MailMessageDetail | null | undefined): MailMessageDetail['attachments'] {
  return (base?.attachments ?? []).filter((a) => !a.inline);
}

onMounted(async () => {
  prefillFields();
  const initialTo = to.value;
  const initialCc = cc.value;
  const hadOwnEmail = settings.value.email.length > 0;
  await loadSignature();
  if (!hadOwnEmail && settings.value.email.length > 0 && props.base) {
    if (props.mode === 'reply' && to.value === initialTo) {
      to.value = replyRecipients(props.base, ownAddresses());
    } else if (props.mode === 'replyAll' && to.value === initialTo && cc.value === initialCc) {
      const recipients = replyAllRecipients(props.base, ownAddresses());
      to.value = recipients.to;
      cc.value = recipients.cc;
      showCc.value = cc.value.length > 0;
    }
  }
  const isDraft = props.base?.folder === 'drafts' && props.mode === 'new';
  brand.value = isDraft ? (props.base?.brand ?? null) : settings.value.defaultBrand ?? null;
  await nextTick();
  setBodyHtml(buildInitialBody());
  // Черновик уже несёт своё оформление в тексте — вставляем только в новое письмо.
  if (!isDraft && brand.value) applyBrand();
  // Подставленные адреса и тема — не правка человека: открыть ответ и закрыть
  // его, ничего не написав, не значит завести черновик.
  savedRevision = editRevision;
  if (autosaveTimer) clearTimeout(autosaveTimer);
  // Открыли черновик — его файлы уже на сервере, показываем их.
  if (props.base?.folder === 'drafts' && draftId.value != null) {
    attachments.reset(props.base.attachments);
  }
  // Пересылка с файлами: черновик заводим сразу, сервер кладёт в него вложения
  // исходного письма, и человек видит, что именно уйдёт (и может убрать лишнее).
  if (props.mode === 'forward' && visibleAttachments(props.base).length > 0) {
    try {
      const saved = await saveDraftQueued();
      attachments.reset(saved.attachments.filter((a) => !a.inline));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t('Не удалось приложить файлы пересылаемого письма'));
    }
  }
});

// ── горячая клавиша отправки (настройка sendShortcut) ──
// 'enter'      → Enter отправляет (Shift+Enter — перенос строки)
// 'mod_enter'  → Cmd/Ctrl+Enter отправляет
// 'none'       → отправка только кнопкой
function onBodyKeydown(e: KeyboardEvent): void {
  if (e.key !== 'Enter') return;
  const mode = settings.value.sendShortcut;
  if (mode === 'none') return;
  const withMod = e.metaKey || e.ctrlKey;
  if (mode === 'enter' && !e.shiftKey && !withMod) {
    e.preventDefault();
    void send();
    return;
  }
  if (mode === 'mod_enter' && withMod) {
    e.preventDefault();
    void send();
  }
}

// ── toolbar форматирования ──
function focusBody(): void {
  bodyEl.value?.focus();
}

function exec(command: string, value?: string): void {
  focusBody();
  // execCommand — стандартный путь для contenteditable rich-text без библиотек.
  document.execCommand(command, false, value);
  syncActiveFormats();
}

function format(cmd: FormatCmd): void {
  exec(cmd);
}

function insertUnorderedList(): void {
  exec('insertUnorderedList');
}

function insertOrderedList(): void {
  exec('insertOrderedList');
}

function clearFormat(): void {
  exec('removeFormat');
}

async function createLink(): Promise<void> {
  focusBody();
  const sel = window.getSelection();
  const savedRange = sel && sel.rangeCount > 0 ? sel.getRangeAt(0).cloneRange() : null;
  const url = await openPromptDialog({
    title: t('Вставить ссылку'),
    message: t('Введите адрес ссылки (URL):'),
    defaultValue: 'https://',
    placeholder: 'https://',
    required: true,
    confirmLabel: t('Вставить'),
  });
  if (!url) return;
  const trimmed = url.trim();
  if (!trimmed) return;
  // Допускаем только безопасные протоколы.
  if (!/^(https?:|mailto:|tel:)/i.test(trimmed)) {
    toast.error(t('Ссылка должна начинаться с http(s)://, mailto: или tel:'));
    return;
  }
  focusBody();
  const restored = window.getSelection();
  if (restored && savedRange) {
    restored.removeAllRanges();
    restored.addRange(savedRange);
  }
  document.execCommand('createLink', false, trimmed);
  syncActiveFormats();
}

// Обновление подсветки активных кнопок по состоянию выделения.
function syncActiveFormats(): void {
  try {
    activeFormats.value = {
      bold: document.queryCommandState('bold'),
      italic: document.queryCommandState('italic'),
      underline: document.queryCommandState('underline'),
    };
  } catch {
    // queryCommandState может бросить в некоторых средах — игнорируем
  }
}

// ── вложения ──
function openFilePicker(): void {
  fileInput.value?.click();
}

function onFilesSelected(event: Event): void {
  const target = event.target as HTMLInputElement | null;
  const files = target?.files ? Array.from(target.files) : [];
  if (target) target.value = ''; // позволяет выбрать тот же файл снова
  void attachments.add(files);
}

// ── отправка / черновик ──
/** Содержимое письма без номера черновика — снимок того, что сейчас в окне. */
type DraftContent = Omit<MailSendInput, 'draftId'>;

function snapshot(): DraftContent {
  const html = sanitizeHtml(getBodyHtml());
  return {
    to: to.value.trim(),
    cc: cc.value.trim() || undefined,
    bcc: bcc.value.trim() || undefined,
    subject: subject.value.trim(),
    text: htmlToPlain(html),
    html: isHtmlEmpty(html) ? undefined : html,
    inReplyTo: inReplyTo.value,
    accountId: fromAccountId.value,
    forwardOf: forwardOf.value,
    brand: brand.value,
  };
}

function currentDraftId(): number | null {
  return draftId.value ?? autosavedDraftId.value;
}

/** Окно закрывается: письмо ушло в очередь или сохранено кнопкой. */
function finish(): void {
  finished = true;
  if (autosaveTimer) clearTimeout(autosaveTimer);
  emit('sent');
}

async function send(): Promise<void> {
  // Уже идёт отправка/сохранение — повторно не запускаем.
  if (busy.value) return;
  if (attachments.uploading.value) {
    toast.error(t('Дождитесь, пока загрузятся вложения'));
    return;
  }
  if (to.value.trim().length === 0) {
    toast.error(t('Укажите хотя бы одного получателя'));
    return;
  }
  const content = snapshot();
  const seconds = settings.value.undoSendSeconds;
  sending.value = true;
  try {
    // Письмо сразу ложится в «Исходящие» тем же черновиком и ждёт там задержку
    // отправки (её держит сервер). Сначала дожидаемся идущего автосохранения:
    // иначе оно заводило черновик уже после отправки, и копия письма
    // оставалась в «Черновиках».
    await saveChain;
    const queued = await sendWithHold({ ...content, draftId: currentDraftId() }, seconds, {
      refresh: () => mail.watchOutbox(),
      reopen: (id) => mail.openDraftById(id),
    });
    if (queued) finish();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось подготовить письмо к отправке'));
  } finally {
    sending.value = false;
  }
}

onBeforeUnmount(() => {
  // Закрыли окно, не отправив: несохранённое сохраняем черновиком. Снимок
  // берётся здесь же, пока редактор ещё на месте.
  if (autosaveTimer) clearTimeout(autosaveTimer);
  void autosaveDraft();
});

async function saveDraft(): Promise<void> {
  if (busy.value) return;
  savingDraft.value = true;
  try {
    await saveDraftQueued();
    toast.success(t('Черновик сохранён'));
    finish();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось сохранить черновик'));
  } finally {
    savingDraft.value = false;
  }
}
</script>

<template>
  <section class="flex min-w-0 flex-1 flex-col overflow-hidden rounded-card border border-border bg-card shadow-card">
    <!-- шапка композера -->
    <header class="flex items-center gap-2.5 border-b border-border px-4 py-3">
      <span class="grid size-8 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
        <component :is="titleIcon" class="size-4" />
      </span>
      <h2 class="flex-1 text-sm font-semibold text-foreground">{{ title }}</h2>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        class="text-muted-foreground hover:text-foreground"
        :title="t('Отмена')"
        :aria-label="t('Отмена')"
        @click="emit('cancel')"
      >
        <X class="size-4" />
      </Button>
    </header>

    <!-- форма -->
    <div class="min-h-0 flex-1 overflow-y-auto px-4 py-4">
      <div class="space-y-3">
        <ReplyTemplates :current-text="() => bodyEl?.innerText ?? ''" :disabled="busy" @insert="insertReplyTemplate" />
        <!-- От кого: выбор — когда ящиков несколько, подпись — когда один или ни одного -->
        <div v-if="!showFromPicker && senderBoxes.length === 1" class="flex items-center gap-3">
          <span class="w-14 shrink-0 text-xs font-medium text-muted-foreground">{{ t('От') }}</span>
          <span class="min-w-0 flex-1 truncate text-sm text-foreground">{{ fromLabel }}</span>
        </div>
        <div v-else-if="senderBoxes.length === 0 && internalAddress" class="flex items-center gap-3">
          <span class="w-14 shrink-0 text-xs font-medium text-muted-foreground">{{ t('От') }}</span>
          <span class="min-w-0 flex-1 truncate text-sm text-foreground" :title="t('Внутренний адрес: ящик отправки не подключён')">
            {{ internalAddress }}
          </span>
        </div>
        <div v-if="showFromPicker" class="flex items-center gap-3">
          <span class="w-14 shrink-0 text-xs font-medium text-muted-foreground">{{ t('От') }}</span>
          <Select
            :model-value="fromAccountId != null ? String(fromAccountId) : undefined"
            @update:model-value="onFromAccountSelect"
          >
            <SelectTrigger
              class="min-w-0 flex-1"
              :aria-label="t('От кого')"
              :title="t('Письмо уйдёт с адреса {v0}', { v0: fromLabel })"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem v-for="b in senderBoxes" :key="b.id" :value="String(b.id)">{{ b.email }}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <!-- Оформление: фирменная шапка и подвал письма -->
        <div class="flex items-center gap-3">
          <span class="w-14 shrink-0 text-xs font-medium text-muted-foreground">{{ t('Стиль') }}</span>
          <Select :model-value="brand ?? NO_BRAND" @update:model-value="onBrandSelect">
            <SelectTrigger
              class="min-w-0 flex-1"
              :aria-label="t('Оформление письма')"
              :title="t('Фирменная шапка с логотипом и подвал с контактами — в тексте письма, их можно поправить или удалить')"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem :value="NO_BRAND">{{ t('Без оформления') }}</SelectItem>
              <SelectItem v-for="o in brandOptions" :key="o.key" :value="o.key">{{ o.name }}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <p v-if="receiveOnlyBox && senderBoxes.length > 0" class="pl-[4.25rem] text-xs leading-snug text-muted-foreground"> {{ t('Ящик') }} {{ receiveOnlyBox }} {{ t('настроен только на приём — письмо уйдёт с') }} {{ fromLabel }}{{ t('. Отправку с него можно включить в настройках почты.') }} </p>

        <!-- Кому -->
        <label class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5 sm:flex-nowrap sm:gap-3">
          <span class="w-14 shrink-0 text-xs font-medium text-muted-foreground">{{ t('Кому') }}</span>
          <AddressAutocomplete v-model="to" placeholder="address@example.com, …" />
          <span v-if="!showCc || !showBcc" class="flex shrink-0 gap-1">
            <Button
              v-if="!showCc"
              type="button"
              variant="ghost"
              size="xs"
              class="h-6 px-1.5 font-normal text-muted-foreground hover:text-foreground"
              @click="showCc = true"
            > {{ t('Копия') }} </Button>
            <Button
              v-if="!showBcc"
              type="button"
              variant="ghost"
              size="xs"
              class="h-6 px-1.5 font-normal text-muted-foreground hover:text-foreground"
              @click="showBcc = true"
            > {{ t('СК') }} </Button>
          </span>
        </label>

        <!-- Копия -->
        <label v-if="showCc" class="flex min-w-0 items-center gap-2 sm:gap-3">
          <span class="w-14 shrink-0 text-xs font-medium text-muted-foreground">{{ t('Копия') }}</span>
          <AddressAutocomplete v-model="cc" placeholder="address@example.com, …" />
        </label>

        <!-- Скрытая копия (BCC) -->
        <label v-if="showBcc" class="flex min-w-0 items-center gap-2 sm:gap-3">
          <span class="w-14 shrink-0 text-xs font-medium text-muted-foreground" :title="t('Скрытая копия')">{{ t('СК') }}</span>
          <AddressAutocomplete v-model="bcc" placeholder="address@example.com, …" />
        </label>

        <!-- Тема -->
        <label class="flex min-w-0 items-center gap-2 sm:gap-3">
          <span class="w-14 shrink-0 text-xs font-medium text-muted-foreground">{{ t('Тема') }}</span>
          <Input v-model="subject" :placeholder="t('Тема письма')" class="h-9 min-w-0 flex-1" />
        </label>

        <!-- Вложения — сразу под темой, над текстом, как в Outlook: при ответе
             с длинной цитатой список внизу окна не было видно без прокрутки. -->
        <div v-if="attachments.items.value.length" class="flex items-start gap-3" data-testid="compose-attachments">
          <span class="w-14 shrink-0 pt-2 text-xs font-medium text-muted-foreground">{{ t('Файлы') }}</span>
          <ul class="flex min-w-0 flex-1 flex-wrap gap-2" :aria-label="t('Вложения письма')">
            <li
              v-for="att in attachments.items.value"
              :key="att.key"
              class="flex max-w-full items-center gap-2 rounded-md border border-border bg-muted/40 py-1 pl-2 pr-1"
            >
              <span class="grid size-6 shrink-0 place-items-center rounded bg-primary/10 text-primary">
                <Loader2 v-if="att.uploading" class="size-3.5 animate-spin" />
                <Paperclip v-else class="size-3.5" />
              </span>
              <div class="min-w-0 leading-tight">
                <p class="max-w-[220px] truncate text-xs font-medium text-foreground" :title="att.name">{{ att.name }}</p>
                <p class="text-xs text-muted-foreground">
                  {{ att.uploading ? t('Загружается…') : formatBytes(att.size) }}
                </p>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                class="size-6 shrink-0 text-muted-foreground hover:text-destructive [&_svg:not(.v5b-glass-icon)]:size-3.5"
                :title="t('Убрать вложение')"
                :aria-label="t('Убрать вложение {v0}', { v0: att.name })"
                :disabled="att.uploading"
                @click="attachments.remove(att)"
              >
                <X class="size-3.5" />
              </Button>
            </li>
          </ul>
        </div>

        <!-- Rich-text тело: панель форматирования + contenteditable -->
        <div class="overflow-hidden rounded-lg border border-input bg-background focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/40">
          <!-- У кнопок без текста подпись — aria-label: всплывающая подсказка
               появляется только по наведению, и без неё экранный диктор и
               автотесты видели безымянные кнопки (жучок №195). -->
          <TooltipProvider :delay-duration="250">
            <div class="flex flex-wrap items-center gap-0.5 border-b border-border bg-muted/30 px-1.5 py-1">
              <Tooltip>
                <TooltipTrigger as-child>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    :selected="activeFormats.bold"
                    :aria-pressed="activeFormats.bold"
                    class="size-[1.875rem]"
                    :class="activeFormats.bold ? '' : 'text-muted-foreground hover:text-foreground'"
                    :aria-label="t('Жирный')"
                    @mousedown.prevent
                    @click="format('bold')"
                  >
                    <Bold class="size-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{{ t('Жирный') }}</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger as-child>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    :selected="activeFormats.italic"
                    :aria-pressed="activeFormats.italic"
                    class="size-[1.875rem]"
                    :class="activeFormats.italic ? '' : 'text-muted-foreground hover:text-foreground'"
                    :aria-label="t('Курсив')"
                    @mousedown.prevent
                    @click="format('italic')"
                  >
                    <Italic class="size-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{{ t('Курсив') }}</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger as-child>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    :selected="activeFormats.underline"
                    :aria-pressed="activeFormats.underline"
                    class="size-[1.875rem]"
                    :class="activeFormats.underline ? '' : 'text-muted-foreground hover:text-foreground'"
                    :aria-label="t('Подчёркнутый')"
                    @mousedown.prevent
                    @click="format('underline')"
                  >
                    <Underline class="size-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{{ t('Подчёркнутый') }}</TooltipContent>
              </Tooltip>

              <span class="mx-1 h-5 w-px bg-border"></span>

              <Tooltip>
                <TooltipTrigger as-child>
                  <Button type="button" variant="ghost" size="icon-xs" class="size-[1.875rem] text-muted-foreground hover:text-foreground" :aria-label="t('Маркированный список')" @mousedown.prevent @click="insertUnorderedList">
                    <List class="size-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{{ t('Маркированный список') }}</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger as-child>
                  <Button type="button" variant="ghost" size="icon-xs" class="size-[1.875rem] text-muted-foreground hover:text-foreground" :aria-label="t('Нумерованный список')" @mousedown.prevent @click="insertOrderedList">
                    <ListOrdered class="size-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{{ t('Нумерованный список') }}</TooltipContent>
              </Tooltip>

              <span class="mx-1 h-5 w-px bg-border"></span>

              <Tooltip>
                <TooltipTrigger as-child>
                  <Button type="button" variant="ghost" size="icon-xs" class="size-[1.875rem] text-muted-foreground hover:text-foreground" :aria-label="t('Вставить ссылку')" @mousedown.prevent @click="createLink">
                    <Link class="size-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{{ t('Вставить ссылку') }}</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger as-child>
                  <Button type="button" variant="ghost" size="icon-xs" class="size-[1.875rem] text-muted-foreground hover:text-foreground" :aria-label="t('Очистить форматирование')" @mousedown.prevent @click="clearFormat">
                    <RemoveFormatting class="size-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{{ t('Очистить форматирование') }}</TooltipContent>
              </Tooltip>

              <span class="flex-1"></span>

              <Tooltip>
                <TooltipTrigger as-child>
                  <Button type="button" variant="ghost" size="icon-xs" class="size-[1.875rem] text-muted-foreground hover:text-foreground" :aria-label="t('Прикрепить файл')" @click="openFilePicker">
                    <Paperclip class="size-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{{ t('Прикрепить файл') }}</TooltipContent>
              </Tooltip>
            </div>
          </TooltipProvider>

          <!-- contenteditable тело -->
          <div
            ref="bodyEl"
            class="mail-editor min-h-[280px] px-3 py-2.5 text-sm leading-relaxed text-foreground focus:outline-none"
            contenteditable="true"
            role="textbox"
            tabindex="0"
            aria-multiline="true"
            :aria-label="t('Текст письма')"
            @keydown="onBodyKeydown"
            @keyup="syncActiveFormats"
            @input="scheduleAutosave"
            @paste="onPaste"
            @mouseup="syncActiveFormats"
          ></div>
        </div>

        <!-- скрытый input для выбора файлов -->
        <input
          ref="fileInput"
          type="file"
          multiple
          class="hidden"
          @change="onFilesSelected"
        />

      </div>
    </div>

    <!-- действия -->
    <footer class="flex flex-wrap items-center gap-2 border-t border-border px-4 py-3">
      <Button :disabled="!canSend" @click="send">
        <Loader2 v-if="sending" class="size-4 animate-spin" />
        <Send v-else class="size-4" /> {{ t('Отправить') }} </Button>
      <Button variant="outline" :disabled="busy" @click="saveDraft">
        <Loader2 v-if="savingDraft" class="size-4 animate-spin" />
        <FileText v-else class="size-4" /> {{ t('Сохранить черновик') }} </Button>
      <Button variant="ghost" class="ml-auto" :disabled="busy" @click="emit('cancel')">{{ t('Отмена') }}</Button>
    </footer>
  </section>
</template>

<style scoped>
/* contenteditable: списки, ссылки, цитаты, плейсхолдер */
.mail-editor:empty::before {
  content: 'Текст письма…';
  color: var(--muted-foreground);
  pointer-events: none;
}
.mail-editor :deep(ul) {
  list-style: disc;
  padding-left: 1.5rem;
  margin: 0.25rem 0;
}
.mail-editor :deep(ol) {
  list-style: decimal;
  padding-left: 1.5rem;
  margin: 0.25rem 0;
}
.mail-editor :deep(a) {
  color: var(--primary);
  text-decoration: underline;
}
.mail-editor :deep(blockquote) {
  margin: 0.5rem 0 0.5rem 0;
  padding-left: 0.8rem;
  border-left: 2px solid var(--border);
  color: var(--muted-foreground);
}
.mail-editor :deep(.mail-quote-header) {
  margin: 0.25rem 0;
  font-size: 0.75rem;
  color: var(--muted-foreground);
}
.mail-editor :deep(.mail-signature) {
  color: var(--muted-foreground);
}
.mail-editor :deep(p) {
  margin: 0 0 0.5rem;
}
</style>
