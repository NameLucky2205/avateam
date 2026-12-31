<script setup lang="ts">
import { confirmAction } from '@/lib/action-help';
import { openPromptDialog } from '@/lib/confirm-dialog';
// Страница записи: развёрнутое описание задачи, проекта или договора.
//
// Это документ, а не поле ввода: своя панель инструментов с группами, лист с
// полями по краям, заголовки, таблицы, цвет и выравнивание, перетаскивание
// блоков. Сохраняется сама, с задержкой после последней правки.
import { computed, onBeforeUnmount, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue';
import { Editor, EditorContent } from '@tiptap/vue-3';
import { NodeSelection } from '@tiptap/pm/state';
import StarterKit from '@tiptap/starter-kit';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import { TableKit } from '@tiptap/extension-table';
import DragHandle from '@tiptap/extension-drag-handle-vue-3';
import Placeholder from '@tiptap/extension-placeholder';
import Underline from '@tiptap/extension-underline';
import { TextStyleKit } from '@tiptap/extension-text-style';
import Highlight from '@tiptap/extension-highlight';
import Subscript from '@tiptap/extension-subscript';
import Superscript from '@tiptap/extension-superscript';
import { Details, DetailsSummary, DetailsContent } from '@tiptap/extension-details';
import { SearchReplace } from './editor-search';
import { createWikiLinks, type WikiLinkResolver } from './editor-wiki-links';
import { Callout, CALLOUT_KINDS, CALLOUT_LABELS, type CalloutKind } from './editor-callout';
import { matchEmoji, type EmojiItem } from './editor-emoji';
import TextAlign from '@tiptap/extension-text-align';
import Link from '@tiptap/extension-link';
import { api } from '../api';
import type { PageSource } from './page-source';
import { isInternalFileHref, fileNameFromLabel } from './page-files';
import { watchPageLeave } from './use-save-on-leave';
import { toast } from '@/components/ui/sonner';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import { Toolbar, ToolbarGroup, ToolbarSeparator } from '@/components/ui/toolbar';
import {
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import { TOOLBAR_GROUPS, TEXT_COLORS, HIGHLIGHT_COLORS, type ToolbarAction } from './editor-toolbar';
import { popupPosition } from './popup-position';
import { createEditorSuggestions } from './use-editor-suggestions';
import type { MentionUser } from './record-detail';
import type { SlashAction } from './slash-commands';
import CharacterCount from '@tiptap/extension-character-count';
import Image from '@tiptap/extension-image';
import FileHandler from '@tiptap/extension-file-handler';
import { imageKeysIn, toDisplayHtml, toStorageHtml } from './page-images';
import { buildOutline, type HeadingRef, type OutlineItem } from './page-outline';
import { EmbedNode } from './embed-node';
import { isEmbeddable } from './embed-url';
import {
  Undo2, Redo2, Heading1, Heading2, Heading3, Bold, Italic, Underline as UnderlineIcon,
  Strikethrough, Code, AlignLeft, AlignCenter, AlignRight, List, ListOrdered, ListChecks,
  Quote, Code2, Link2, Table as TableIcon, Minus, GripVertical, FileText, Baseline, Highlighter,
  Superscript as SuperscriptIcon, Subscript as SubscriptIcon, CaseSensitive, MessageSquareWarning,
  ChevronRight, Smile, Search, X, Paperclip, Image as ImageIcon,
} from '@/components/icons';
import { t } from '@/i18n';

const props = defineProps<{
  /** Откуда читать и куда сохранять: страница записи или статья вики. */
  source: PageSource;
  /** Сотрудники для упоминаний через «@». */
  users?: readonly MentionUser[];
  /** Родитель записи — у него может быть своё описание. */
  parentId?: number | null;
  parentTitle?: string | null;
  /** Плотный вид: страница идёт полем внутри карточки, а не отдельным экраном. */
  compact?: boolean;
  /**
   * Только чтение: у смотрящего нет права правки (чужая статья вики, чужая
   * задача — GitLab #129, #134) или статья вики открыта в режиме чтения (#323).
   * Без панели и без сохранения.
   */
  readonly?: boolean;
  /**
   * Явное сохранение вместо автосохранения (статьи вики, GitLab #323):
   * правки не улетают таймером и при уходе — сохраняются только по кнопке.
   */
  manualSave?: boolean;
  showFilePicker?: boolean;
  /** Статья вики: куда ведёт `[[Название]]`. Без него скобки — обычный текст. */
  resolveWikiLink?: WikiLinkResolver;
}>();

const emit = defineEmits<{
  (e: 'open-record', recordId: number): void;
  (e: 'open-wiki-page', pageId: number): void;
  (e: 'saved', updatedAt: string | null): void;
  (e: 'dirty-change', dirty: boolean): void;
}>();

const ICONS: Record<ToolbarAction, unknown> = {
  undo: Undo2, redo: Redo2,
  paragraph: FileText, h1: Heading1, h2: Heading2, h3: Heading3,
  bold: Bold, italic: Italic, underline: UnderlineIcon, strike: Strikethrough, code: Code,
  alignLeft: AlignLeft, alignCenter: AlignCenter, alignRight: AlignRight,
  bulletList: List, orderedList: ListOrdered, taskList: ListChecks,
  quote: Quote, codeBlock: Code2, link: Link2, table: TableIcon, image: ImageIcon, divider: Minus,
};

const editor = shallowRef<Editor | undefined>(undefined);
const loading = ref(true);
const saving = ref(false);
const savedAt = ref<string | null>(null);
const dirty = ref(false);
// Пересчёт подсветки кнопок: редактор меняет состояние вне реактивности Vue,
// поэтому дёргаем счётчик на каждое изменение выделения.
const selectionTick = ref(0);

// Содержание страницы: заголовки документа, пересчёт на каждое изменение.
const outline = shallowRef<OutlineItem[]>([]);
const outlineOpen = ref(true);
function refreshOutline(): void {
  const e = editor.value;
  if (!e || props.compact) { outline.value = []; return; }
  const found: HeadingRef[] = [];
  e.state.doc.descendants((node, pos) => {
    if (node.type.name === 'heading') found.push({ level: Number(node.attrs.level) || 1, text: node.textContent, pos });
    return node.type.name !== 'heading';
  });
  const next = buildOutline(found);
  // Тот же состав — прежняя ссылка: список не перерисовывается на каждый символ.
  if (JSON.stringify(next) !== JSON.stringify(outline.value)) outline.value = next;
}
function goToHeading(pos: number): void {
  const e = editor.value;
  if (!e) return;
  const dom = e.view.nodeDOM(pos);
  if (dom instanceof HTMLElement) dom.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// Плавающая панель над выделенным текстом. В третьей версии Tiptap готового
// компонента для Vue нет, поэтому считаем положение сами — по координатам краёв
// выделения, тем же правилом, что и меню «/»: не влезает сверху, встаёт снизу.
const BUBBLE_SIZE = { width: 232, height: 40 };
const bubbleAt = ref<{ left: number; top: number } | null>(null);

function updateBubble(): void {
  const e = editor.value;
  if (!e || !e.isEditable) { bubbleAt.value = null; return; }

  const sel = e.state.selection;
  const { from, to, empty } = sel;
  // Пустое выделение, выделение узла (картинка/вставка) и выделение внутри блока
  // кода текстовой панели форматирования не требуют (W7-BUG-07).
  if (empty || sel instanceof NodeSelection || 'node' in sel || e.isActive('image') || e.isActive('codeBlock')) {
    bubbleAt.value = null;
    return;
  }

  const start = e.view.coordsAtPos(from);
  const end = e.view.coordsAtPos(to);
  const left = Math.min(start.left, end.left);
  const top = Math.min(start.top, end.top);

  bubbleAt.value = popupPosition(
    { left, top, bottom: Math.max(start.bottom, end.bottom) },
    BUBBLE_SIZE,
    { width: window.innerWidth, height: window.innerHeight },
  );
}

const SAVE_DELAY_MS = 1200;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let editRevision = 0;
// Документ, который сейчас в редакторе. Держим отдельно от props.source:
// при смене документа недосохранённое должно уйти прежнему, а не новому.
let activeSource: PageSource | null = null;
let lastLoadedHtml = '';
let inFlightSave: Promise<boolean> | null = null;
let inFlightSaveRevision = -1;
let inFlightSaveSource: PageSource | null = null;
let abandoned = false;
let unmounted = false;

watch(dirty, (val) => { emit('dirty-change', val); });

function captureStorageHtml(e: Editor): string {
  // В базу уходит канонический адрес: blob живёт только в этой вкладке, и
  // сохранённая с ним страница у всех остальных была бы без картинок.
  const shown = e.getHTML();
  const { html, unresolved } = toStorageHtml(shown, blobToKey);
  if (unresolved > 0) {
    // Сервер такие <img> вырежет при очистке разметки. Молча потерять
    // картинку хуже, чем сказать о ней вслух.
    toast.warning(t('Не удалось сохранить картинок: {v0}. Вставьте их заново.', { v0: unresolved }));
  }
  return html;
}

async function flushDetached(src: PageSource, html: string): Promise<boolean> {
  try {
    await src.save(html);
    return true;
  } catch (err) {
    toast.error(err instanceof Error ? err.message : t('Не удалось сохранить страницу'));
    return false;
  }
}

function queueDetachedFlushIfNeeded(e: Editor, src: PageSource): void {
  if (abandoned || props.manualSave || !dirty.value) return;
  if (inFlightSave && inFlightSaveSource === src) {
    // Активный запрос ещё в полёте: если после его старта были новые правки
    // (#690), фиксируем канонический HTML до уничтожения редактора и отзыва
    // blob-ссылок и отправляем следом в ту же запись.
    if (editRevision > inFlightSaveRevision) {
      const pendingHtml = captureStorageHtml(e);
      const prevFlight = inFlightSave;
      void prevFlight.finally(() => {
        void flushDetached(src, pendingHtml);
      });
    }
    return;
  }
  const pendingHtml = captureStorageHtml(e);
  void flushDetached(src, pendingHtml);
}

async function save(): Promise<boolean> {
  const e = editor.value;
  const src = activeSource;
  if (!e || !src || inFlightSave) return false;
  const revision = editRevision;
  const html = captureStorageHtml(e);
  saving.value = true;
  inFlightSaveRevision = revision;
  inFlightSaveSource = src;

  let run: Promise<boolean> | null = null;
  run = (async (): Promise<boolean> => {
    try {
      await Promise.resolve();
      const res = await src.save(html);
      if (editor.value === e && activeSource === src) {
        lastLoadedHtml = html;
        savedAt.value = res.updatedAt;
        dirty.value = editRevision !== revision;
        // Blob-ссылки не отзываем во время жизни редактора: Ctrl+Z / Ctrl+Y
        // возвращают удалённую картинку с прежним blob-адресом (#691).
        // Все ссылки отзываются при смене документа и при размонтировании.
        emit('saved', res.updatedAt);
      }
      return true;
    } catch (err) {
      // Молчаливая потеря текста недопустима: человек должен знать, что не сохранилось.
      toast.error(err instanceof Error ? err.message : t('Не удалось сохранить страницу'));
      return false;
    } finally {
      if (inFlightSave === run) {
        saving.value = false;
        inFlightSave = null;
        inFlightSaveRevision = -1;
        inFlightSaveSource = null;
        if (!props.manualSave && !unmounted && editor.value === e && activeSource === src && editRevision !== revision && saveTimer == null) {
          queueSave();
        }
      }
    }
  })();

  inFlightSave = run;
  return run;
}

function queueSave(): void {
  if (props.manualSave) return;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    void save();
  }, SAVE_DELAY_MS);
}

function scheduleSave(): void {
  if (props.readonly) return;
  abandoned = false;
  editRevision += 1;
  dirty.value = true;
  if (!props.manualSave) queueSave();
}

// Уход со страницы (F5, закрытие вкладки) — недописанное отправляем вдогонку;
// почему именно так, разобрано в use-save-on-leave.ts. Жучок №61.
// В режиме явного сохранения (вики, #323) молчаливых записей при уходе нет,
// но beforeunload предупреждает о несохранённых правках (saveOnLeave → false).
const unwatchLeave = watchPageLeave({
  isDirty: () => dirty.value,
  saveNow: () => {
    if (props.manualSave) return;
    void saveNow();
  },
  saveOnLeave: () => {
    if (props.manualSave) return false;
    const editorNow = editor.value;
    const src = activeSource;
    if (!editorNow || !src) return false;
    const { html } = toStorageHtml(editorNow.getHTML(), blobToKey);
    return src.saveOnLeave(html);
  },
});

// SPA dirty-leave guard (TEAM-014): App.vue диспатчит cancelable-событие
// 'avateam:before-navigate' перед сменой экрана/раздела и передаёт detail.waitFor
// для асинхронного подтверждения через единый GlobalConfirmDialog (confirmAction).
interface BeforeNavigateDetail {
  waitFor?: (guard: Promise<boolean> | (() => Promise<boolean>)) => void;
}

function confirmLeaveWithoutSaving(): Promise<boolean> {
  return confirmAction(
    t('Уйти со страницы без сохранения?'),
    {
      effect: t('Несохранённые изменения в статье будут потеряны.'),
      scope: t('Только текущий черновик статьи в редакторе.'),
      undo: t('Нажмите «Отмена», чтобы остаться в редакторе и сохранить правки.'),
    },
    { confirmLabel: t('Уйти без сохранения'), destructive: true },
  );
}

function onBeforeNavigate(event: Event): void {
  if (!dirty.value || event.defaultPrevented) return;
  const detail = (event as CustomEvent<BeforeNavigateDetail | null>).detail;
  if (typeof detail?.waitFor === 'function') {
    detail.waitFor(confirmLeaveWithoutSaving);
  } else {
    event.preventDefault();
  }
}
onMounted(() => { window.addEventListener('avateam:before-navigate', onBeforeNavigate); });
onUnmounted(() => { window.removeEventListener('avateam:before-navigate', onBeforeNavigate); });

/** Выполнить действие панели. Всё через одну точку — так проще держать в паре с описанием. */
function run(action: ToolbarAction): void {
  const c = editor.value?.chain().focus();
  if (!c) return;

  switch (action) {
    case 'undo': c.undo().run(); break;
    case 'redo': c.redo().run(); break;
    case 'paragraph': c.setParagraph().run(); break;
    case 'h1': c.toggleHeading({ level: 1 }).run(); break;
    case 'h2': c.toggleHeading({ level: 2 }).run(); break;
    case 'h3': c.toggleHeading({ level: 3 }).run(); break;
    case 'bold': c.toggleBold().run(); break;
    case 'italic': c.toggleItalic().run(); break;
    case 'underline': c.toggleUnderline().run(); break;
    case 'strike': c.toggleStrike().run(); break;
    case 'code': c.toggleCode().run(); break;
    case 'alignLeft': c.setTextAlign('left').run(); break;
    case 'alignCenter': c.setTextAlign('center').run(); break;
    case 'alignRight': c.setTextAlign('right').run(); break;
    case 'bulletList': c.toggleBulletList().run(); break;
    case 'orderedList': c.toggleOrderedList().run(); break;
    case 'taskList': c.toggleTaskList().run(); break;
    case 'quote': c.toggleBlockquote().run(); break;
    case 'codeBlock': c.toggleCodeBlock().run(); break;
    case 'table': c.insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(); break;
    case 'divider': c.setHorizontalRule().run(); break;
    case 'link': setLink(); break;
    case 'image': pickImage(); break;
    default: break;
  }
}

/** Команды таблицы: доступны, только когда курсор внутри неё. */
const TABLE_ACTIONS: ReadonlyArray<{ key: string; title: string; run: (e: Editor) => void }> = [
  { key: 'rowBefore', title: t('Строка выше'), run: (e) => e.chain().focus().addRowBefore().run() },
  { key: 'rowAfter', title: t('Строка ниже'), run: (e) => e.chain().focus().addRowAfter().run() },
  { key: 'rowDelete', title: t('Удалить строку'), run: (e) => e.chain().focus().deleteRow().run() },
  { key: 'colBefore', title: t('Столбец слева'), run: (e) => e.chain().focus().addColumnBefore().run() },
  { key: 'colAfter', title: t('Столбец справа'), run: (e) => e.chain().focus().addColumnAfter().run() },
  { key: 'colDelete', title: t('Удалить столбец'), run: (e) => e.chain().focus().deleteColumn().run() },
  { key: 'merge', title: t('Объединить или разделить'), run: (e) => e.chain().focus().mergeOrSplit().run() },
  { key: 'headerRow', title: t('Строка-шапка'), run: (e) => e.chain().focus().toggleHeaderRow().run() },
  { key: 'headerCol', title: t('Столбец-шапка'), run: (e) => e.chain().focus().toggleHeaderColumn().run() },
  { key: 'drop', title: t('Удалить таблицу'), run: (e) => e.chain().focus().deleteTable().run() },
];

const inTable = computed<boolean>(() => {
  void selectionTick.value;
  return editor.value?.isActive('table') === true;
});

function runTable(action: (e: Editor) => void): void {
  const e = editor.value;
  if (e) action(e);
}

/** Выноска: врезка с пометкой. Повторный выбор того же вида снимает её. */
function toggleCallout(kind: CalloutKind): void {
  editor.value?.chain().focus().toggleCallout(kind).run();
}

function insertEmoji(item: EmojiItem): void {
  editor.value?.chain().focus().insertContent(item.char).run();
  emojiQuery.value = '';
}

const emojiQuery = ref('');
const emojiMatches = computed<EmojiItem[]>(() => matchEmoji(emojiQuery.value));

// ---- поиск и замена ----
const searchOpen = ref(false);
const searchText = ref('');
const replaceText = ref('');

function applySearch(): void {
  editor.value?.commands.setSearchQuery({ search: searchText.value, replace: replaceText.value });
}

function findNext(): void { applySearch(); editor.value?.commands.findNext(); }
function findPrev(): void { applySearch(); editor.value?.commands.findPrev(); }
function replaceOne(): void { applySearch(); editor.value?.commands.replaceNext(); scheduleSave(); }
function replaceEvery(): void { applySearch(); editor.value?.commands.replaceAll(); scheduleSave(); }

function closeSearch(): void {
  searchOpen.value = false;
  // Пустой запрос снимает подсветку — иначе найденное остаётся отмеченным.
  editor.value?.commands.setSearchQuery({ search: '' });
}

// ---- размер и семейство шрифта ----
const FONT_SIZES = ['12px', '14px', '16px', '18px', '20px', '24px'] as const;
const FONT_FAMILIES: ReadonlyArray<{ value: string; title: string }> = [
  { value: '', title: t('Как в документе') },
  { value: 'Georgia, serif', title: t('С засечками') },
  { value: 'ui-monospace, monospace', title: t('Моноширинный') },
];

function setFontSize(value: string): void {
  const c = editor.value?.chain().focus();
  if (!c) return;
  if (value) c.setFontSize(value).run(); else c.unsetFontSize().run();
}

function setFontFamily(value: string): void {
  const c = editor.value?.chain().focus();
  if (!c) return;
  if (value) c.setFontFamily(value).run(); else c.unsetFontFamily().run();
}

/** Ссылка: спрашиваем адрес, пустой — снимаем. Схему проверяем, javascript: не пускаем. */
async function setLink(): Promise<void> {
  const e = editor.value;
  if (!e) return;
  const current = String(e.getAttributes('link').href ?? '');
  const url = await openPromptDialog({
    title: t('Ссылка'),
    message: t('Адрес ссылки (оставьте пустым, чтобы убрать ссылку):'),
    defaultValue: current,
    placeholder: 'https://',
    confirmLabel: t('Применить'),
  });
  if (url === null) return;

  const trimmed = url.trim();
  if (!trimmed) {
    e.chain().focus().unsetLink().run();
    return;
  }
  if (!/^(https?:|mailto:|tel:)/i.test(trimmed)) {
    toast.error(t('Ссылка должна начинаться с http://, https://, mailto: или tel:'));
    return;
  }
  e.chain().focus().extendMarkRange('link').setLink({ href: trimmed }).run();
}

function isActive(item: { active?: string; activeAttrs?: Record<string, unknown> }): boolean {
  const e = editor.value;
  if (!e || !item.active) return false;
  void selectionTick.value;   // зависимость для пересчёта
  if (item.active === 'left' || item.active === 'center' || item.active === 'right') {
    return e.isActive({ textAlign: item.active });
  }
  return item.activeAttrs ? e.isActive(item.active, item.activeAttrs) : e.isActive(item.active);
}

function setColor(value: string): void {
  const c = editor.value?.chain().focus();
  if (!c) return;
  if (value) c.setColor(value).run();
  else c.unsetColor().run();
}

function setHighlight(value: string): void {
  const c = editor.value?.chain().focus();
  if (!c) return;
  if (value) c.setHighlight({ color: value }).run();
  else c.unsetHighlight().run();
}

/** Превратить текущий блок по команде «/». Диапазон «/…» удаляет сам редактор. */
function applyBlock(action: SlashAction, range: { from: number; to: number }): void {
  const chain = editor.value?.chain().focus().deleteRange(range);
  if (!chain) return;

  switch (action) {
    case 'heading': chain.setNode('heading', { level: 1 }).run(); break;
    case 'subheading': chain.setNode('heading', { level: 2 }).run(); break;
    case 'bulletList': chain.toggleBulletList().run(); break;
    case 'orderedList': chain.toggleOrderedList().run(); break;
    case 'taskList': chain.toggleTaskList().run(); break;
    case 'quote': chain.toggleBlockquote().run(); break;
    case 'codeBlock': chain.toggleCodeBlock().run(); break;
    case 'divider': chain.setHorizontalRule().run(); break;
    case 'table': chain.insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(); break;
    case 'callout': chain.toggleCallout('info').run(); break;
    case 'details': chain.setDetails().run(); break;
    default: chain.run();
  }
}

const suggest = createEditorSuggestions(
  () => props.users ?? [],
  () => editor.value,
  applyBlock,
);

// ─── Картинки ────────────────────────────────────────────────────────────────
//
// В хранимом HTML адрес канонический (/api/files/<sha256>), а показывается
// картинка через blob: тег <img> не умеет слать заголовок Authorization, а
// файлы отдаются под обычной аутентификацией. Перевод в обе стороны — в
// page-images.ts, здесь только запросы и учёт ссылок.
const keyToBlob = new Map<string, string>();
const blobToKey = new Map<string, string>();
const uploading = ref(0);
const fileInput = ref<HTMLInputElement | null>(null);

/** Подтянуть содержимое картинок и подставить blob-адреса. */
async function resolveImages(html: string, expectedSeq = loadSeq): Promise<string> {
  const keys = imageKeysIn(html).filter((k) => !keyToBlob.has(k));
  await Promise.all(keys.map(async (key) => {
    try {
      const blob = await api.fileBlob(key);
      if (unmounted || expectedSeq !== loadSeq || keyToBlob.has(key)) return;
      const url = URL.createObjectURL(blob);
      keyToBlob.set(key, url);
      blobToKey.set(url, key);
    } catch {
      // Картинка недоступна (удалена, нет прав) — оставляем канонический адрес:
      // он покажет сломанное изображение, но не подменит содержимое документа.
    }
  }));
  return toDisplayHtml(html, keyToBlob);
}

/** Отозвать все blob-ссылки текущего документа (при смене документа или размонтировании). */
function releaseAllBlobs(): void {
  for (const url of blobToKey.keys()) URL.revokeObjectURL(url);
  blobToKey.clear();
  keyToBlob.clear();
}

/**
 * Не-картинка из буфера или перетаскиванием: договор, таблица, архив.
 *
 * Кладём файл во вложения записи и вставляем в текст ссылку на него — так же,
 * как это делают в почте и в Weeek. Раньше в текст проходили только картинки,
 * а документ надо было грузить отдельно во «Вложения» и оттуда ссылаться
 * вручную.
 */
/**
 * Скачать своё вложение по ссылке из документа.
 *
 * Имя берём из ответа сервера: в подписи ссылки рядом с именем живут скрепка и
 * размер, и файл сохранился бы как «📎 Договор.pdf (2 МБ)».
 */
async function downloadInternalFile(href: string, label: string): Promise<void> {
  try {
    const { blob, filename } = await api.internalFileBlob(href);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename || fileNameFromLabel(label) || t('файл');
    document.body.appendChild(a);
    a.click();
    a.remove();
    // Отзываем не сразу: браузеру нужно время начать сохранение по этой ссылке.
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  } catch (err) {
    toast.error(err instanceof Error ? err.message : t('Не удалось скачать файл'));
  }
}

async function insertOtherFiles(files: readonly File[], { at, append }: { at?: number; append?: boolean } = {}): Promise<void> {
  const e = editor.value;
  const src = activeSource;
  if (!e || !src || files.length === 0) return;
  if (!src.uploadFile) {
    toast.error(t('Сюда можно вставлять только картинки: этот документ файлов не принимает'));
    return;
  }
  uploading.value += files.length;
  try {
    for (const file of files) {
      try {
        if (props.readonly || editor.value !== e || props.source.key !== src.key) return;
        const up = await src.uploadFile(file);
        if (props.readonly || editor.value !== e || props.source.key !== src.key) return;
        const chain = e.chain().focus();
        const link = { type: 'text', text: up.filename, marks: [{ type: 'link', attrs: { href: up.url } }] };
        if (append) chain.insertContentAt(e.state.doc.content.size, { type: 'paragraph', content: [link] });
        else if (at != null) chain.insertContentAt(at, link);
        else chain.insertContent(link);
        if (!chain.run()) throw new Error(t('Не удалось вставить ссылку на файл «{v0}»', { v0: up.filename }));
        scheduleSave();
        toast.success(t('Файл приложен: {v0}', { v0: up.filename }));
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t('Не удалось приложить файл'));
      }
    }
  } finally {
    uploading.value -= files.length;
  }
}

/** Разделить принятое на картинки и всё остальное. */
function splitByKind(files: readonly File[]): { images: File[]; others: File[] } {
  const images: File[] = []; const others: File[] = [];
  for (const f of files) (f.type.startsWith('image/') ? images : others).push(f);
  return { images, others };
}

/** Загрузить файл и вставить картинку в позицию курсора. */
async function insertImageFiles(files: readonly File[], { at, append }: { at?: number; append?: boolean } = {}): Promise<void> {
  const e = editor.value;
  const src = activeSource;
  if (!e || !src) return;
  uploading.value += files.length;
  try {
    for (const file of files) {
      try {
        if (props.readonly || editor.value !== e || props.source.key !== src.key) return;
        const up = await src.uploadImage(file);
        if (props.readonly || editor.value !== e || props.source.key !== src.key) return;
        const existingUrl = keyToBlob.get(up.key);
        const url = existingUrl ?? URL.createObjectURL(file);
        const chain = e.chain().focus();
        const position = append ? e.state.doc.content.size : at;
        if (position != null) chain.insertContentAt(position, { type: 'image', attrs: { src: url, alt: up.filename } });
        else chain.setImage({ src: url, alt: up.filename });
        if (!chain.run()) {
          if (!existingUrl) URL.revokeObjectURL(url);
          throw new Error(t('Не удалось вставить картинку «{v0}»', { v0: up.filename }));
        }
        if (!existingUrl) {
          keyToBlob.set(up.key, url);
          blobToKey.set(url, up.key);
        }
        scheduleSave();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t('Не удалось загрузить картинку'));
      }
    }
  } finally {
    uploading.value -= files.length;
  }
}

/** Выбор файла кнопкой панели. */
function pickImage(): void {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/png,image/jpeg,image/gif,image/webp';
  input.multiple = true;
  input.onchange = () => {
    const files = [...(input.files ?? [])];
    if (files.length) void insertImageFiles(files);
  };
  input.click();
}

async function attachFiles(event: Event): Promise<void> {
  const input = event.currentTarget as HTMLInputElement;
  const files = [...(input.files ?? [])];
  input.value = '';
  if (props.readonly || !files.length) return;

  const currentEditor = editor.value;
  const { images, others } = splitByKind(files);
  await insertOtherFiles(others, { append: true });
  if (images.length && editor.value === currentEditor) await insertImageFiles(images, { append: true });
}

function buildEditor(content: string): Editor {
  return new Editor({
    content,
    editable: !props.readonly,
    extensions: [
      StarterKit.configure({ heading: { levels: [1, 2, 3] }, link: false }),
      Placeholder.configure({
        placeholder: ({ node }) =>
          node.type.name === 'heading'
            ? t('Заголовок')
            : (activeSource?.placeholder ?? t('Опишите задачу, порядок работ, условия договора…')),
      }),
      Underline,
      TextStyleKit.configure({ lineHeight: false, backgroundColor: false }),
      Highlight.configure({ multicolor: true }),
      TextAlign.configure({ types: ['heading', 'paragraph'] }),
      Link.configure({ openOnClick: false, autolink: true, protocols: ['http', 'https', 'mailto', 'tel'] }),
      TaskList,
      TaskItem.configure({ nested: true }),
      TableKit.configure({ table: { resizable: true } }),
      Subscript,
      Superscript,
      Details.configure({ persist: true, openClassName: 'is-open' }),
      DetailsSummary,
      DetailsContent,
      Callout,
      SearchReplace,
      CharacterCount.configure({
        // Свой счётчик слов: встроенный делит по одному пробелу, из-за чего
        // строки и абзацы слипаются в одно «слово».
        wordCounter: (text: string) => text.split(/\s+/).filter(Boolean).length,
      }),
      Image.configure({ inline: false, allowBase64: false }),
      // Ссылка на Google Документ, Таблицу, Презентацию или Figma встаёт
      // рамкой с самим документом — см. embed-node.ts.
      EmbedNode,
      // Перетаскивание и вставка из буфера: без этого «вставить скриншот» —
      // самый частый способ добавить картинку — просто не работает.
      // Принимаем всё, что принесли: картинки встают картинками, остальное —
      // вложением записи со ссылкой в тексте. Список типов не ограничиваем,
      // иначе PDF или архив молча исчезают при вставке.
      FileHandler.configure({
        onDrop: (_editor, files, pos) => {
          const { images, others } = splitByKind(files);
          void insertImageFiles(images, { at: pos });
          void insertOtherFiles(others, { at: pos });
        },
        onPaste: (_editor, files) => {
          const { images, others } = splitByKind(files);
          void insertImageFiles(images);
          void insertOtherFiles(others);
        },
      }),
      createWikiLinks(() => props.resolveWikiLink, (id) => emit('open-wiki-page', id)),
      ...suggest.extensions,
    ],
    editorProps: {
      /**
       * Клик по вложению: скачиваем сами.
       *
       * Ссылка ведёт на наш API, а он требует токен — обычный переход отдаёт
       * 401, и человек видит, что «файл не открывается». Поэтому перехватываем
       * клик и отдаём браузеру уже загруженное содержимое. Внешние ссылки не
       * трогаем: их открывает браузер, как и раньше.
       */
      handleClick: (_view, _pos, event) => {
        const target = event.target as HTMLElement | null;
        const link = target?.closest?.('a[href]') as HTMLAnchorElement | null;
        const href = link?.getAttribute('href') ?? '';
        if (!isInternalFileHref(href)) return false;
        event.preventDefault();
        void downloadInternalFile(href, link?.textContent ?? '');
        return true;
      },
      /*
       * Вставка ссылки на внешний документ.
       *
       * Ссылку на таблицу или макет вставляют в задачу постоянно, и она
       * оставалась синим текстом: чтобы понять, о чём речь, надо было открыть
       * вкладку. Узнаваемую ссылку превращаем в рамку с документом; всё
       * остальное вставляется как раньше.
       */
      handlePaste: (view, event) => {
        if (props.readonly) return false;
        const text = event.clipboardData?.getData('text/plain')?.trim() ?? '';
        if (!text || !isEmbeddable(text)) return false;
        event.preventDefault();
        editor.value?.chain().focus().insertContent({ type: 'externalEmbed', attrs: { href: text } }).run();
        scheduleSave();
        return true;
      },
      attributes: {
        // В карточке задачи страница — не отдельный экран, а поле среди прочих:
        // поля листа (55vh пустоты и широкие отступы) отодвигали ленту так, что
        // до неё приходилось долго крутить.
        class: props.compact
          ? 'record-page-body min-h-[4rem] w-full px-3 pb-3 pt-2 text-sm focus:outline-none'
          : 'record-page-body min-h-[55vh] w-full px-14 pb-40 pt-10 text-base focus:outline-none',
      },
    },
    onUpdate: scheduleSave,
    onSelectionUpdate: () => { selectionTick.value += 1; updateBubble(); },
    onTransaction: () => { selectionTick.value += 1; refreshOutline(); },
    onBlur: () => { bubbleAt.value = null; },
  });
}

// Описание родителя: показываем ссылкой, а не копируем молча. Копия сразу
// начинает жить своей жизнью, и через месяц никто не знает, какая версия верная.
const parentPage = ref<{ content: string } | null>(null);

async function loadParentHint(): Promise<void> {
  parentPage.value = null;
  const pid = props.parentId;
  const seq = loadSeq;
  if (!pid) return;
  try {
    const page = await api.recordPage(pid);
    if (seq === loadSeq && props.parentId === pid && page.content.trim()) {
      parentPage.value = { content: page.content };
    }
  } catch {
    // Нет доступа к родителю или он удалён — подсказку просто не показываем.
  }
}

async function copyFromParent(): Promise<void> {
  const e = editor.value;
  const src = parentPage.value?.content;
  const seq = loadSeq;
  if (!e || !src) return;
  if (!(await confirmAction(t('Вставить описание родительской записи в конец этой страницы?'), {
    effect: t('Копия описания родителя добавится в конец страницы.'),
    scope: t('Только описание текущей записи; родитель не изменится.'),
    undo: t('Удалите вставленный фрагмент в редакторе.'),
  }))) return;
  if (editor.value !== e || seq !== loadSeq) return;
  // Канонические адреса /api/files/... переводим в blob до вставки, иначе <img>
  // без Authorization выглядят сломанными до переоткрытия карточки (#692).
  const displayHtml = await resolveImages(src, seq);
  if (editor.value !== e || seq !== loadSeq) return;
  e.chain().focus('end').insertContent(displayHtml).run();
  scheduleSave();
}

// Номер загрузки: если документ сменили, пока прежний ещё грузился, ответ
// прежнего не должен занять место нового.
let loadSeq = 0;

async function load(src: PageSource): Promise<void> {
  const seq = ++loadSeq;
  loading.value = true;
  abandoned = false;
  // Недосохранённое в прежнем документе дописываем ему, а не новому (кроме ручного режима).
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  let awaitedSave = false;
  let awaitedSaveRevision = -1;
  let awaitedSaveOk = false;
  if (!props.manualSave && dirty.value && editor.value && activeSource) {
    if (inFlightSave && inFlightSaveSource === activeSource) {
      queueDetachedFlushIfNeeded(editor.value, activeSource);
    } else {
      awaitedSave = true;
      awaitedSaveRevision = editRevision;
      awaitedSaveOk = await save();
    }
  }
  // Пока шёл await save(), пользователь мог переключиться на следующую запись (A → B → C, #501):
  // устаревший вызов load(B) не должен уничтожать редактор C и подменять activeSource.
  if (seq !== loadSeq) return;
  // За время await save() могли прийти новые правки (и finally мог снова взвести saveTimer):
  // гасим таймер, чтобы он не сработал уже на следующем документе, и досылаем хвост в прежний.
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  if (
    awaitedSave
    && !props.manualSave
    && dirty.value
    && editor.value
    && activeSource
    && (awaitedSaveOk || editRevision !== awaitedSaveRevision)
  ) {
    queueDetachedFlushIfNeeded(editor.value, activeSource);
  }
  inFlightSave = null;
  inFlightSaveRevision = -1;
  inFlightSaveSource = null;
  saving.value = false;
  editor.value?.destroy();
  editor.value = undefined;
  releaseAllBlobs();
  activeSource = src;
  try {
    const page = await src.load();
    if (seq !== loadSeq) return;
    lastLoadedHtml = page.content;
    savedAt.value = page.updatedAt;
    dirty.value = false;
    // Картинки подтягиваем ДО сборки редактора: иначе он успеет показать
    // сломанные изображения и записать это состояние в историю отмены.
    const html = await resolveImages(page.content, seq);
    if (seq !== loadSeq) return;
    editor.value = buildEditor(html);
    refreshOutline();
    if (!page.content.trim()) void loadParentHint();
    else parentPage.value = null;
  } catch (err) {
    if (seq === loadSeq) {
      toast.error(err instanceof Error ? err.message : t('Не удалось открыть страницу'));
    }
  } finally {
    if (seq === loadSeq) loading.value = false;
  }
}

/** Явное сохранение (кнопка «Сохранить», уход со вкладки/закрытие карточки). */
async function saveNow(): Promise<boolean> {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  if (inFlightSave) {
    const revDuringFlight = inFlightSaveRevision;
    const ok = await inFlightSave;
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    if (!dirty.value) return ok;
    // Текущий запрос уже провалился для той же ревизии — не шлём тут же дубль.
    if (!ok && editRevision === revDuringFlight) return false;
  }
  if (!dirty.value) return true;
  const ok = await save();
  if (!ok) return false;
  if (dirty.value) return saveNow();
  return true;
}

/** Есть ли несохранённые правки или активный запрос сохранения. */
function hasPendingChanges(): boolean {
  return !abandoned && (dirty.value || saving.value || inFlightSave !== null);
}

/** Пользователь осознанно подтвердил уход без сохранения (#721). */
function abandonUnsaved(): void {
  abandoned = true;
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  dirty.value = false;
}

/** Отмена несохранённых правок без запросов на запись. */
async function discard(): Promise<void> {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  const e = editor.value;
  if (!e) { dirty.value = false; return; }
  const seq = loadSeq;
  const displayHtml = await resolveImages(lastLoadedHtml, seq);
  if (editor.value !== e || seq !== loadSeq) return;
  e.commands.setContent(displayHtml, { emitUpdate: false });
  dirty.value = false;
  refreshOutline();
}

async function reload(): Promise<void> {
  await load(props.source);
}

function focus(): void {
  editor.value?.commands.focus('end');
}

defineExpose({ saveNow, discard, reload, focus, dirty, saving, hasPendingChanges, abandonUnsaved });

watch(() => props.source.key, () => { void load(props.source); }, { immediate: true });
// Список страниц обновился (создали, переименовали) — ссылки [[…]] пересчитываем
// пустой транзакцией: документ не меняется, сохранять нечего.
watch(() => props.resolveWikiLink, () => {
  const e = editor.value;
  if (e) e.view.dispatch(e.state.tr);
});
watch(() => props.readonly, (ro) => {
  editor.value?.setEditable(!ro);
  if (ro) {
    bubbleAt.value = null;
    if (searchOpen.value) closeSearch();
  }
});

onBeforeUnmount(() => {
  unmounted = true;
  loadSeq += 1;
  unwatchLeave();
  // Несохранённое при закрытии дописываем: иначе последние секунды набора
  // пропадают, а человек уверен, что всё сохранилось само (кроме manualSave).
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  if (editor.value && activeSource) {
    queueDetachedFlushIfNeeded(editor.value, activeSource);
  }
  editor.value?.destroy();
  editor.value = undefined;
  // Каждый objectURL держит содержимое картинки в памяти вкладки до явного
  // отзыва. Без уборки переход между записями со скриншотами течёт мегабайтами.
  releaseAllBlobs();
});

/** Объём документа: слова и знаки — привычный ориентир при написании ТЗ. */
const counter = computed<string>(() => {
  void selectionTick.value;
  const cc = editor.value?.storage.characterCount as { words?: () => number; characters?: () => number } | undefined;
  const words = cc?.words?.() ?? 0;
  const chars = cc?.characters?.() ?? 0;
  return words ? t('{v0} слов · {v1} знаков', { v0: words, v1: chars }) : '';
});

const status = computed(() =>
  saving.value ? t('сохраняем…') : dirty.value ? t('есть несохранённое') : savedAt.value ? t('сохранено') : '');
</script>

<template>
  <div class="flex h-full min-h-0 flex-col bg-muted/30">
    <!-- панель инструментов: группы через разделители, как в текстовом редакторе -->
    <Toolbar
      v-if="editor && !readonly"
      variant="plain"
      sticky
      :aria-label="t('Панель форматирования')"
      class="z-20 shrink-0 gap-1 border-b border-border bg-background/95 px-2 py-1 backdrop-blur"
    >
      <template v-if="showFilePicker && source.uploadFile">
        <input ref="fileInput" type="file" class="hidden" multiple @change="attachFiles" />
        <Button type="button" variant="outline" size="xs" class="mr-1 px-2 [&_svg:not(.v5b-glass-icon)]:size-3.5" :disabled="uploading > 0" @click="fileInput?.click()">
          <Paperclip class="size-3.5" aria-hidden="true" />
          {{ uploading > 0 ? t('Загружаем…') : t('Прикрепить файл') }}
        </Button>
      </template>
      <template v-for="(group, gi) in TOOLBAR_GROUPS" :key="gi">
        <ButtonGroup :aria-label="([t('История'), t('Заголовки'), t('Начертание'), t('Выравнивание'), t('Списки'), t('Блоки и вставка')][gi] ?? t('Группа инструментов {v0}', { v0: gi + 1 }))">
          <Button
            v-for="item in group"
            :key="item.action"
            type="button"
            variant="ghost"
            size="icon-xs"
            :selected="isActive(item)"
            :aria-pressed="item.active ? isActive(item) : undefined"
            :class="isActive(item) ? '' : 'text-muted-foreground hover:text-foreground'"
            :title="item.hotkey ? `${t(item.title)} (${item.hotkey})` : t(item.title)"
            :aria-label="t(item.title)"
            @click="run(item.action)"
          >
            <component :is="ICONS[item.action]" class="size-4" />
          </Button>
        </ButtonGroup>
        <ToolbarSeparator v-if="gi < TOOLBAR_GROUPS.length - 1" class="h-4" />
      </template>

      <ToolbarSeparator class="h-4" />

      <!-- цвет текста и выделение маркером -->
      <ButtonGroup :aria-label="t('Цвет и маркер')">
        <DropdownMenu>
          <DropdownMenuTrigger as-child>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              class="text-muted-foreground hover:text-foreground"
              :title="t('Цвет текста')"
              :aria-label="t('Цвет текста')"
            ><Baseline class="size-4" /></Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" class="w-44">
            <DropdownMenuItem v-for="c in TEXT_COLORS" :key="c.title" @select="setColor(c.value)">
              <span
                class="mr-2 inline-block size-3.5 rounded-full border border-border"
                :style="c.value ? { background: c.value } : undefined"
              ></span>
              {{ t(c.title) }}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        <DropdownMenu>
          <DropdownMenuTrigger as-child>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              class="text-muted-foreground hover:text-foreground"
              :title="t('Выделить маркером')"
              :aria-label="t('Выделить маркером')"
            ><Highlighter class="size-4" /></Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" class="w-44">
            <DropdownMenuItem v-for="c in HIGHLIGHT_COLORS" :key="c.title" @select="setHighlight(c.value)">
              <span
                class="mr-2 inline-block size-3.5 rounded-sm border border-border"
                :style="c.value ? { background: c.value } : undefined"
              ></span>
              {{ t(c.title) }}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </ButtonGroup>

      <ToolbarSeparator class="h-4" />

      <!-- размер, шрифт, блоки, эмодзи и поиск -->
      <ButtonGroup :aria-label="t('Вставка и поиск')">
        <DropdownMenu>
          <DropdownMenuTrigger as-child>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              class="text-muted-foreground hover:text-foreground"
              :title="t('Размер, шрифт и индексы')"
              :aria-label="t('Размер, шрифт и индексы')"
            >
              <CaseSensitive class="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" class="w-48">
            <DropdownMenuItem v-for="sz in FONT_SIZES" :key="sz" @select="setFontSize(sz)">{{ sz }}</DropdownMenuItem>
            <DropdownMenuItem @select="setFontSize('')">{{ t('Обычный размер') }}</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem v-for="f in FONT_FAMILIES" :key="f.title" @select="setFontFamily(f.value)">{{ f.title }}</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem @select="editor.chain().focus().toggleSuperscript().run()">
              <SuperscriptIcon class="mr-2 size-4" /> {{ t('Надстрочный') }} </DropdownMenuItem>
            <DropdownMenuItem @select="editor.chain().focus().toggleSubscript().run()">
              <SubscriptIcon class="mr-2 size-4" /> {{ t('Подстрочный') }} </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        <DropdownMenu>
          <DropdownMenuTrigger as-child>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              class="text-muted-foreground hover:text-foreground"
              :title="t('Выноска')"
              :aria-label="t('Выноска')"
            >
              <MessageSquareWarning class="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" class="w-44">
            <DropdownMenuItem v-for="k in CALLOUT_KINDS" :key="k" @select="toggleCallout(k)">
              {{ t(CALLOUT_LABELS[k]) }}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          class="text-muted-foreground hover:text-foreground"
          :title="t('Сворачиваемый блок')"
          :aria-label="t('Сворачиваемый блок')"
          @click="editor.chain().focus().setDetails().run()"
        ><ChevronRight class="size-4" /></Button>

        <DropdownMenu>
          <DropdownMenuTrigger as-child>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              class="text-muted-foreground hover:text-foreground"
              :title="t('Эмодзи')"
              :aria-label="t('Эмодзи')"
            >
              <Smile class="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" class="w-64 p-2">
            <input
              v-model="emojiQuery"
              :placeholder="t('Поиск: срочно, договор…')"
              class="mb-2 h-8 w-full rounded-md border border-input bg-background px-2 text-sm"
              @keydown.stop
            />
            <div class="grid grid-cols-8 gap-0.5">
              <Button
                v-for="e in emojiMatches" :key="e.char"
                type="button"
                variant="ghost"
                size="icon-xs"
                class="rounded p-0 text-lg"
                :title="e.name"
                :aria-label="e.name"
                @click="insertEmoji(e)"
              >{{ e.char }}</Button>
            </div>
          </DropdownMenuContent>
        </DropdownMenu>

        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          :selected="searchOpen"
          :aria-pressed="searchOpen"
          :class="searchOpen ? '' : 'text-muted-foreground hover:text-foreground'"
          :title="t('Поиск и замена')"
          :aria-label="t('Поиск и замена')"
          @click="searchOpen ? closeSearch() : (searchOpen = true)"
        ><Search class="size-4" /></Button>
      </ButtonGroup>

      <ToolbarGroup align="end" class="gap-1.5">
        <span class="pr-1 text-xs text-muted-foreground">{{ counter }}</span>
        <span class="pr-1 text-xs text-muted-foreground">{{ status }}</span>
        <Button v-if="dirty && !manualSave" type="button" variant="ghost" size="xs" @click="saveNow()">{{ t('Сохранить сейчас') }}</Button>
      </ToolbarGroup>
    </Toolbar>

    <!-- строка поиска и замены -->
    <Toolbar
      v-if="searchOpen && editor"
      variant="plain"
      :aria-label="t('Поиск и замена')"
      class="shrink-0 gap-1.5 border-b border-border bg-muted/40 px-3 py-1.5"
    >
      <input
        v-model="searchText" :placeholder="t('Найти')" autofocus
        class="h-7 w-48 rounded-md border border-input bg-background px-2 text-sm"
        @keydown.enter.prevent="findNext" @keydown.esc="closeSearch"
      />
      <input
        v-model="replaceText" :placeholder="t('Заменить на')"
        class="h-7 w-48 rounded-md border border-input bg-background px-2 text-sm"
        @keydown.enter.prevent="replaceOne" @keydown.esc="closeSearch"
      />
      <ButtonGroup :aria-label="t('Навигация по совпадениям')">
        <Button type="button" variant="outline" size="xs" @click="findPrev">{{ t('Назад') }}</Button>
        <Button type="button" variant="outline" size="xs" @click="findNext">{{ t('Вперёд') }}</Button>
      </ButtonGroup>
      <ButtonGroup :aria-label="t('Замена текста')">
        <Button type="button" variant="outline" size="xs" @click="replaceOne">{{ t('Заменить') }}</Button>
        <Button type="button" variant="outline" size="xs" @click="replaceEvery">{{ t('Заменить всё') }}</Button>
      </ButtonGroup>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        class="ml-auto text-muted-foreground hover:text-foreground"
        :title="t('Закрыть')"
        :aria-label="t('Закрыть поиск')"
        @click="closeSearch"
      >
        <X class="size-4" />
      </Button>
    </Toolbar>

    <!-- управление таблицей: показывается, когда курсор внутри неё -->
    <Toolbar
      v-if="inTable && editor"
      variant="plain"
      :aria-label="t('Управление таблицей')"
      class="shrink-0 gap-1 border-b border-border bg-muted/40 px-3 py-1.5"
    >
      <span class="mr-1 text-xs font-medium text-muted-foreground">{{ t('Таблица:') }}</span>
      <Button
        v-for="a in TABLE_ACTIONS" :key="a.key"
        type="button"
        :variant="a.key === 'drop' ? 'destructive-soft' : 'ghost'"
        size="xs"
        class="h-6 px-2"
        :class="a.key === 'drop' ? '' : 'font-normal text-muted-foreground hover:text-foreground'"
        @click="runTable(a.run)"
      >{{ a.title }}</Button>
    </Toolbar>

    <div v-if="loading" class="flex-1 px-10 py-6 text-sm text-muted-foreground">{{ t('Загружаем страницу…') }}</div>

    <div v-else class="min-h-0 flex-1 overflow-y-auto" :class="compact ? 'py-0' : 'py-6'">
      <!-- Лист документа: белая полоса по центру, как в привычных редакторах.
           Но только когда описание — отдельный экран. Полем внутри карточки
           лист превращался в узкую колонку посреди пустоты: в развёрнутой
           карточке текст жался в 860 пикселей, а по бокам оставалось полэкрана
           белого поля. Полем — во всю ширину и без второй рамки поверх блока. -->
      <div
        :class="compact
          ? 'relative w-full'
          : 'relative mx-auto w-full max-w-[860px] rounded-xl border border-border bg-background shadow-sm'"
      >
        <!-- описание родителя: ссылка и осознанный перенос, без молчаливых копий -->
        <Banner
          v-if="parentPage && parentTitle && !readonly"
          tone="neutral"
          class="mx-14 mt-6 items-center py-2"
        >
          <template #icon><FileText class="size-3.5" /></template> {{ t('У родительской записи «') }}{{ parentTitle }}{{ t('» есть описание') }} <template #actions>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              class="h-6 px-2 text-primary hover:bg-primary/10 hover:text-primary"
              @click="emit('open-record', parentId!)"
            >{{ t('Открыть') }}</Button>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              class="h-6 px-2 font-normal text-muted-foreground hover:text-foreground"
              @click="copyFromParent"
            >{{ t('Вставить копию') }}</Button>
          </template>
        </Banner>

        <DragHandle v-if="editor && !readonly" :editor="editor">
          <div class="cursor-grab rounded p-0.5 text-muted-foreground/60 transition-colors hover:bg-accent hover:text-foreground">
            <GripVertical class="size-4" />
          </div>
        </DragHandle>

        <!-- плавающая панель над выделением -->
        <div
          v-if="bubbleAt && editor && !readonly"
          class="fixed z-50 rounded-popover bg-popover p-1 shadow-popover ring-1 ring-black/5"
          :style="{ left: bubbleAt.left + 'px', top: bubbleAt.top + 'px' }"
        >
          <ButtonGroup :aria-label="t('Форматирование выделения')">
            <Button
              v-for="item in [
                { action: 'bold' as const, icon: Bold, title: t('Жирный'), active: 'bold' },
                { action: 'italic' as const, icon: Italic, title: t('Курсив'), active: 'italic' },
                { action: 'underline' as const, icon: UnderlineIcon, title: t('Подчёркнутый'), active: 'underline' },
                { action: 'strike' as const, icon: Strikethrough, title: t('Зачёркнутый'), active: 'strike' },
                { action: 'code' as const, icon: Code, title: t('Моноширинный'), active: 'code' },
                { action: 'link' as const, icon: Link2, title: t('Ссылка'), active: 'link' },
              ]"
              :key="item.action"
              type="button"
              variant="ghost"
              size="icon-xs"
              :selected="isActive(item)"
              :aria-pressed="isActive(item)"
              class="[&_svg:not(.v5b-glass-icon)]:size-3.5"
              :class="isActive(item) ? '' : 'text-muted-foreground hover:text-foreground'"
              :title="item.title"
              :aria-label="item.title"
              @mousedown.prevent="run(item.action)"
            >
              <component :is="item.icon" class="size-3.5" />
            </Button>
          </ButtonGroup>
        </div>

        <!-- Содержание по заголовкам: только на странице-экране, не в поле карточки. -->
        <nav v-if="outline.length" :aria-label="t('Содержание страницы')" data-test="page-outline"
          class="mx-14 mt-6 rounded-lg border border-border bg-muted/30 px-3 py-2 text-sm">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            class="h-auto w-full justify-start gap-1.5 rounded px-0 py-0.5 text-left text-xs font-medium uppercase tracking-wide text-muted-foreground hover:bg-transparent hover:text-foreground"
            :aria-expanded="outlineOpen"
            @click="outlineOpen = !outlineOpen"
          > {{ t('Содержание ·') }} {{ outline.length }}
          </Button>
          <ul v-show="outlineOpen" class="mt-1.5 space-y-0.5">
            <li v-for="item in outline" :key="item.pos" :style="{ paddingLeft: `${item.indent * 14}px` }">
              <Button
                type="button"
                variant="ghost"
                size="xs"
                class="h-auto w-full justify-start rounded px-1 py-0.5 text-left text-sm font-normal text-muted-foreground hover:text-foreground"
                :title="item.text"
                @click="goToHeading(item.pos)"
              ><span class="min-w-0 truncate">{{ item.text }}</span></Button>
            </li>
          </ul>
        </nav>

        <EditorContent :editor="editor" />

        <!-- меню блочных команд «/» -->
        <ul
          v-if="suggest.commands.value.length && suggest.commandAt.value"
          class="fixed z-50 max-h-[288px] w-[300px] overflow-y-auto rounded-popover bg-popover p-1 shadow-popover ring-1 ring-black/5"
          :style="{ left: suggest.commandAt.value.left + 'px', top: suggest.commandAt.value.top + 'px' }"
        >
          <li v-for="(cmd, i) in suggest.commands.value" :key="cmd.action">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              :selected="i === suggest.commandIndex.value"
              class="mx-0.5 h-auto w-[calc(100%-4px)] flex-col items-start justify-start gap-0 whitespace-normal rounded-md px-2 py-1 text-left"
              @mousedown.prevent="suggest.pickCommand(i)"
            >
              <span class="text-sm font-medium">{{ cmd.title }}</span>
              <span class="text-xs font-normal text-muted-foreground">{{ cmd.hint }}</span>
            </Button>
          </li>
        </ul>

        <!-- упоминания людей и записей -->
        <ul
          v-if="suggest.mentionItems.value.length && suggest.mentionAt.value"
          class="fixed z-50 max-h-[288px] w-[300px] overflow-y-auto rounded-popover bg-popover p-1 shadow-popover ring-1 ring-black/5"
          :style="{ left: suggest.mentionAt.value.left + 'px', top: suggest.mentionAt.value.top + 'px' }"
        >
          <li v-for="(item, i) in suggest.mentionItems.value" :key="`${item.kind}:${item.id}`">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              :selected="i === suggest.mentionIndex.value"
              class="mx-0.5 w-[calc(100%-4px)] justify-start gap-2 rounded-md px-2 text-left text-sm font-normal"
              @mousedown.prevent="suggest.pickMention(i)"
            >
              <span class="min-w-0 flex-1 truncate">{{ item.label }}</span>
              <span class="shrink-0 text-xs text-muted-foreground">{{ item.hint }}</span>
            </Button>
          </li>
        </ul>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* Оформление повторяет пропорции редактора Plate: колонка 700 px, крупный
   основной текст, воздух между блоками и заголовки с большим отступом сверху.
   Значения взяты из его исходников, а не подобраны на глаз. */

:deep(.record-page-body) { line-height: 1.5; caret-color: var(--primary); }
:deep(.record-page-body ::selection) { background: color-mix(in oklab, var(--primary) 18%, transparent); }

:deep(.record-page-body .is-empty::before) {
  content: attr(data-placeholder);
  color: color-mix(in oklab, var(--muted-foreground) 80%, transparent);
  float: left;
  height: 0;
  pointer-events: none;
}

:deep(.record-page-body p) { margin: 0; padding: 4px 0; }

:deep(.record-page-body h1) { font-size: 2.25rem; line-height: 2.5rem; font-weight: 700; margin: 1.6em 0 4px; }
:deep(.record-page-body h2) { font-size: 1.5rem; line-height: 2rem; font-weight: 600; letter-spacing: -0.025em; margin: 1.4em 0 4px; }
:deep(.record-page-body h3) { font-size: 1.25rem; line-height: 1.75rem; font-weight: 600; letter-spacing: -0.025em; margin: 1em 0 4px; }
:deep(.record-page-body h1:first-child),
:deep(.record-page-body h2:first-child),
:deep(.record-page-body h3:first-child) { margin-top: 0.2em; }

:deep(.record-page-body ul) { list-style: disc; padding-left: 1.5rem; margin: 0; }
:deep(.record-page-body ol) { list-style: decimal; padding-left: 1.5rem; margin: 0; }
:deep(.record-page-body li) { padding: 2px 0; }
:deep(.record-page-body ul[data-type='taskList']) { list-style: none; padding-left: 0.15rem; }
:deep(.record-page-body ul[data-type='taskList'] li) { display: flex; align-items: flex-start; gap: 0.5rem; }
:deep(.record-page-body ul[data-type='taskList'] input) { margin-top: 0.45rem; width: 1rem; height: 1rem; accent-color: var(--primary); }
:deep(.record-page-body ul[data-type='taskList'] li[data-checked='true'] > div) {
  color: var(--muted-foreground);
  text-decoration: line-through;
}

/* Цитата: тонкая полоса и курсив, без заливки — заливка утяжеляет страницу. */
:deep(.record-page-body blockquote) {
  margin: 4px 0;
  border-left: 2px solid var(--border);
  padding-left: 1.5rem;
  font-style: italic;
}

:deep(.record-page-body hr) {
  border: none;
  height: 2px;
  border-radius: var(--ds-radius-md);
  background: var(--muted);
  margin: 1.5rem 0;
}

:deep(.record-page-body pre) {
  margin: 4px 0;
  border-radius: var(--ds-radius-lg);
  background: color-mix(in oklab, var(--muted) 50%, transparent);
  padding: 1rem 1.25rem;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 0.875rem;
  overflow-x: auto;
}
:deep(.record-page-body code) {
  border-radius: var(--ds-radius-md);
  background: var(--muted);
  padding: 0.2em 0.3em;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 0.875em;
}
:deep(.record-page-body pre code) { background: none; padding: 0; }

:deep(.record-page-body .tableWrapper) { overflow-x: auto; padding: 1rem 0; }
:deep(.record-page-body table) { border-collapse: collapse; width: 100%; table-layout: fixed; }
:deep(.record-page-body th),
:deep(.record-page-body td) {
  position: relative;
  min-width: 4rem;
  border: 1px solid var(--border);
  padding: 0.5rem 0.75rem;
  vertical-align: top;
}
:deep(.record-page-body th) { text-align: left; font-weight: 600; background: color-mix(in oklab, var(--muted) 60%, transparent); }
:deep(.record-page-body .selectedCell) { background: color-mix(in oklab, var(--primary) 8%, transparent); }
:deep(.record-page-body .column-resize-handle) {
  position: absolute;
  right: -2px; top: 0; bottom: 0;
  width: 3px;
  background: color-mix(in oklab, var(--primary) 70%, transparent);
  cursor: col-resize;
}

/* Упоминание — чип, а не просто цветной текст: так видно, что это объект. */
/* Выноска: цветная полоса слева и мягкая заливка — врезка видна, но не кричит. */
:deep(.record-page-body aside[data-callout]) {
  margin: 0.75rem 0;
  border-radius: var(--ds-radius-lg);
  border-left: 3px solid var(--border);
  background: color-mix(in oklab, var(--muted) 60%, transparent);
  padding: 0.75rem 1rem;
}
:deep(.record-page-body aside[data-callout='info']) { border-left-color: var(--color-info-icon); background: color-mix(in oklab, var(--color-info-icon) 8%, transparent); }
:deep(.record-page-body aside[data-callout='warn']) { border-left-color: var(--color-warning-icon); background: color-mix(in oklab, var(--color-warning-icon) 10%, transparent); }
:deep(.record-page-body aside[data-callout='success']) { border-left-color: var(--color-success-icon); background: color-mix(in oklab, var(--color-success-icon) 9%, transparent); }
:deep(.record-page-body aside[data-callout='danger']) { border-left-color: var(--color-danger-icon); background: color-mix(in oklab, var(--color-danger-icon) 9%, transparent); }
:deep(.record-page-body aside[data-callout='note']) { border-left-color: var(--color-ai-solid); background: color-mix(in oklab, var(--color-ai-solid) 8%, transparent); }

/* Сворачиваемый блок: содержимое скрыто, пока блок не раскрыт. */
:deep(.record-page-body details) {
  margin: 0.5rem 0;
  border: 1px solid var(--border);
  border-radius: var(--ds-radius-lg);
  padding: 0.5rem 0.75rem;
}
:deep(.record-page-body details summary) { cursor: pointer; font-weight: 500; list-style: none; }
:deep(.record-page-body details > button) {
  border: none;
  background: none;
  cursor: pointer;
  color: var(--muted-foreground);
  margin-right: 0.35rem;
}
:deep(.record-page-body details [data-type='detailsContent']) { display: none; padding-top: 0.4rem; }
:deep(.record-page-body details.is-open [data-type='detailsContent']) { display: block; }

/* Найденное подсвечивается декорациями поиска — без стилей их не видно. */
:deep(.ProseMirror-search-match) { background: color-mix(in oklab, var(--color-warning-icon) 45%, transparent); }
:deep(.ProseMirror-active-search-match) { background: var(--color-warning-icon); }

:deep(.record-page-body img) { max-width: 100%; height: auto; border-radius: var(--ds-radius-md); }
:deep(.record-page-body sup) { font-size: 0.75em; vertical-align: super; }
:deep(.record-page-body sub) { font-size: 0.75em; vertical-align: sub; }

:deep(.record-page-body mark) {
  border-radius: var(--ds-radius-sm);
  padding: 0.05em 0.15em;
  background: var(--color-warning-subtle);
  color: inherit;
}
:deep(.record-page-body a) {
  font-weight: 500;
  color: var(--primary);
  text-decoration: underline;
  text-underline-offset: 4px;
  cursor: pointer;
}

:deep(.record-page-body [data-mention]) {
  display: inline-block;
  border-radius: var(--ds-radius-lg);
  background: var(--muted);
  padding: 0.1rem 0.375rem;
  font-weight: 500;
  vertical-align: baseline;
}
</style>
