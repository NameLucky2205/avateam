<script setup lang="ts">
import { confirmAction } from '@/lib/action-help';
// Вики разработки: папки и статьи.
//
// Папка — контейнер для статей и других папок (багрепорты №10/№11): дерево
// слева, содержимое папки справа, перетаскивание в папку. Само дерево —
// в DevWikiTree, здесь — загрузка, выбор узла и шапка.
//
// Статья пишется в том же редакторе страницы, что и описание задачи
// (RecordPageEditor): одна панель инструментов на всю систему, автосохранение,
// картинки. Живые блоки досок — отдельно от текста: они считаются при каждом
// открытии и показывают доску такой, какая она сейчас, а не снимок.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import {
  api, type Board, type KbFreshnessStatus, type ProjectRepoDocsResult, type WikiAccess,
  type WikiIcon, type WikiKind, type WikiPage, type WikiPageMeta, type WikiSpace,
} from '../api';
import { kbApi, type KbSpace, type ProjectWikiReleaseItem, type WikiSearchHit } from '../api/kb';
import { toast } from '@/components/ui/sonner';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { SegmentedControl, type SegmentedOption } from '@/components/ui/segmented-control';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { addRecentWiki } from '../recent';
import { writeHash } from '../records/view-hash';
import RecordPageEditor from '../records/RecordPageEditor.vue';
import { wikiPageSource } from '../records/page-source';
import { createWikiLinkResolver } from '../records/editor-wiki-links';
import type { MentionUser } from '../records/record-detail';
import DevWikiBoardBlock from './DevWikiBoardBlock.vue';
import DevWikiTree from './DevWikiTree.vue';
import DevWikiTemplatesDialog from './DevWikiTemplatesDialog.vue';
import DevSelect from './DevSelect.vue';
import WikiAccessDialog from './WikiAccessDialog.vue';
import WikiRevisionsDialog from './WikiRevisionsDialog.vue';
import WikiComments from './WikiComments.vue';
import KbArticleFooterBar from '../knowledge/KbArticleFooterBar.vue';
import KbHealthPanel from '../knowledge/KbHealthPanel.vue';
import WikiBacklinks from './WikiBacklinks.vue';
import DevWikiRightRail from './DevWikiRightRail.vue';
import DevWikiReleasePage from './DevWikiReleasePage.vue';
import DevRepoDocsBrowser from './DevRepoDocsBrowser.vue';
import { extractWikiHeadings, type WikiHeadingItem } from './wiki-toc';
import DevWikiChildren from './DevWikiChildren.vue';
import WikiIconView from './WikiIconView.vue';
import WikiIconPicker from './WikiIconPicker.vue';
import {
  ancestorsOf, buildWikiRows, descendantIds, formatWikiLocation, resolveCreateParentId, sortWikiSiblings,
  type WikiPlacement,
} from './wiki-tree';
import { hashUrl } from '../records/record-link';
import { currentUser } from '../auth';
import { createLatestGuard } from '../lib/latest';
import {
  Loader2, Plus, Pencil, Trash2, X, FileText, FilePlus, Folder, FolderOpen, FolderPlus, FolderTree,
  KanbanSquare, Link2, ChevronRight, AlertTriangle, Star, Copy, Archive, ArchiveRestore, Lock, LockOpen, Search,
  History, Save, GlassIcon, MoreHorizontal, Activity, CheckCircle2, Sparkles, UserCheck, Eye, Download,
} from '@/components/icons';
import { t, intlLocale } from '@/i18n';

const props = withDefaults(defineProps<{
  boards: Board[];
  initialPageId?: number | null;
  space?: WikiSpace;
  /** Режим адреса в hash: 'knowledge' пишет article=, 'dev' пишет wiki=. */
  hashMode?: 'dev' | 'knowledge';
  canManageSpace?: boolean;
  /** Текущий проект в разделе «Разработка»: включает папку живых страниц релизов (GitLab #398). */
  projectId?: number | null;
  projectName?: string | null;
  /** Режим вики конкретного проекта (вкладка «Вики» карточки проекта, GitLab #309 / #171). */
  projectScoped?: boolean;
}>(), { space: 'wiki', projectId: null, projectName: null, projectScoped: false });
const emit = defineEmits<{
  'open-record': [id: number];
  'article-navigated': [id: number | null];
  'open-release': [boardId: number];
  'open-version': [productId: number | null];
}>();
const isHelpdesk = computed(() => props.space === 'helpdesk');
const onlyProjectScope = ref(false);
const wikiScopeOptions = computed<ReadonlyArray<SegmentedOption<'all' | 'project'>>>(() => [
  { value: 'all', label: t('Вся вики') },
  {
    value: 'project',
    label: props.projectName ? t('Проект: {v0}', { v0: props.projectName }) : t('Текущий проект'),
    testId: 'wiki-scope-project-btn',
  },
]);
const WIKI_ADD_BTN_CLASS =
  'h-auto gap-1.5 rounded-md border-dashed border-border bg-transparent px-3 py-1.5 text-xs font-normal text-muted-foreground shadow-none hover:border-muted-foreground hover:bg-transparent hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5';
const WIKI_HDR_BTN_CLASS =
  'h-auto min-h-7 min-w-7 shrink-0 gap-1 rounded-md border-0 px-2 py-1 text-xs font-normal text-muted-foreground hover:bg-muted hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5';
const effectiveProjectId = computed<number | null>(() => {
  if (isHelpdesk.value || props.projectId == null) return null;
  return props.projectScoped || onlyProjectScope.value ? props.projectId : null;
});
const isKnowledgeHash = computed(() => props.hashMode === 'knowledge' || isHelpdesk.value);
const rootLabel = computed(() => {
  if (isHelpdesk.value) return t('Поддержка');
  if (effectiveProjectId.value != null && props.projectName) return t('Вики · {v0}', { v0: props.projectName });
  if (effectiveProjectId.value != null) return t('Вики проекта');
  return props.hashMode === 'knowledge' ? t('Компания') : t('Вики');
});
const canManageContent = computed(() => !isHelpdesk.value || props.canManageSpace === true);

type BoardRef = { boardId: number; view: 'columns' | 'summary' };
type BoardBlock = Extract<WikiPage['blocks'][number], { type: 'board' }>;

/** Дата для шапки: «19 авг 2026, 14:03». */
function wikiDate(iso: string): string {
  return new Date(iso).toLocaleString(intlLocale(), {
    day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

/** Постоянная ссылка на узел: #view=knowledge&space=...&article=<id> или #view=dev&wiki=<id>. */
function pageUrl(id: number): string {
  return hashUrl(isKnowledgeHash.value ? `view=knowledge&space=${props.space}&article=${id}` : `view=dev&wiki=${id}`);
}

async function copyPageLink(): Promise<void> {
  if (!page.value) return;
  const url = pageUrl(page.value.id);
  try {
    await navigator.clipboard.writeText(url);
    toast.success(t('Ссылка скопирована'));
  } catch {
    toast.error(t('Не удалось скопировать — ссылка: {v0}', { v0: url }));
  }
}

async function exportArticle(format: 'md' | 'html'): Promise<void> {
  if (!page.value || page.value.kind !== 'page') return;
  try {
    const html = page.value.blocks
      .filter((b): b is { type: 'text'; html: string } => b.type === 'text')
      .map((b) => b.html)
      .join('\n');
    const title = page.value.title || t('Статья {v0}', { v0: page.value.id });
    const { pageToMarkdown, pageToHtmlFile, downloadFile } = await import('../records/page-export');
    if (format === 'md') {
      downloadFile(`${title}.md`, pageToMarkdown(html, title), 'text/markdown');
    } else {
      downloadFile(`${title}.html`, pageToHtmlFile(html, title), 'text/html');
    }
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось выгрузить статью'));
  }
}

const treeRef = ref<InstanceType<typeof DevWikiTree> | null>(null);
const editorRef = ref<InstanceType<typeof RecordPageEditor> | null>(null);
const pages = ref<WikiPageMeta[]>([]);
const page = ref<WikiPage | null>(null);
const selectedId = ref<number | null>(null);
let activeComponent = true;
const loading = ref(true);
const pageLoading = ref(false);
const error = ref('');
const users = ref<MentionUser[]>([]);
const isEditing = ref(false);
const editorSaving = ref(false);
const editorDirty = ref(false);
const editorReloadSeq = ref(0);
const historyOpen = ref(false);
const healthOpen = ref(false);
const templatesDialogOpen = ref(false);
const templatesParentId = ref<number | null>(null);
const freshnessBusy = ref(false);
const ownershipPopoverOpen = ref(false);
const ownershipOwnerDraft = ref<number | null>(null);
const ownershipIntervalDraft = ref<number | null>(null);

const REVIEW_INTERVAL_OPTIONS: ReadonlyArray<{ value: number | null; label: string }> = [
  { value: null, label: t('Без срока пересмотра') },
  { value: 30, label: t('Раз в 30 дней') },
  { value: 60, label: t('Раз в 60 дней') },
  { value: 90, label: t('Раз в 90 дней') },
  { value: 180, label: t('Раз в 180 дней') },
  { value: 365, label: t('Раз в год') },
];

const ownerSelectOptions = computed<Array<{ value: number | null; label: string }>>(() => [
  { value: null, label: t('Не назначен') },
  ...users.value.map((u) => ({ value: u.id, label: u.name })),
]);

function freshnessLabel(status?: KbFreshnessStatus): string {
  switch (status) {
    case 'verified': return t('Проверено');
    case 'review_due': return t('Пора проверить');
    case 'stale': return t('Устарело');
    default: return t('Не проверялось');
  }
}

function freshnessClass(status?: KbFreshnessStatus): string {
  switch (status) {
    case 'verified': return 'border-status-success-border bg-status-success-bg text-status-success-fg';
    case 'review_due': return 'border-status-warning-border bg-status-warning-bg text-status-warning-fg';
    case 'stale': return 'border-status-danger-border bg-status-danger-bg text-status-danger-fg';
    default: return 'border-border bg-muted text-muted-foreground';
  }
}

function openTemplatesDialog(parentId: number | null): void {
  if (!canManageContent.value) return;
  const validParent = parentId != null && livePages.value.some((p) => p.id === parentId) ? parentId : null;
  templatesParentId.value = validParent;
  templatesDialogOpen.value = true;
}

async function onCreatedFromTemplate(created: WikiPageMeta): Promise<void> {
  healthOpen.value = false;
  await loadList(created.id);
  treeRef.value?.reveal(created.id, { fresh: true });
}

async function toggleTemplateFlag(meta: WikiPageMeta): Promise<void> {
  const next = !meta.isTemplate;
  try {
    await api.boards.patchWikiPage(meta.id, { isTemplate: next });
    if (page.value?.id === meta.id) {
      page.value = { ...page.value, isTemplate: next };
    }
    pages.value = pages.value.map((p) => (p.id === meta.id ? { ...p, isTemplate: next } : p));
    toast.success(next ? t('Страница добавлена в шаблоны') : t('Страница убрана из шаблонов'));
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось обновить признак шаблона'));
  }
}

function openOwnershipPopover(): void {
  if (!page.value) return;
  ownershipOwnerDraft.value = page.value.ownerId ?? null;
  ownershipIntervalDraft.value = page.value.reviewIntervalDays ?? null;
  ownershipPopoverOpen.value = true;
}

async function saveOwnership(): Promise<void> {
  if (!page.value || freshnessBusy.value || !api.kbHealth?.updateOwnership) return;
  const currentOwnerId = page.value.ownerId ?? null;
  const currentInterval = page.value.reviewIntervalDays ?? null;
  const ownerChanged = ownershipOwnerDraft.value !== currentOwnerId;
  const intervalChanged = ownershipIntervalDraft.value !== currentInterval;
  const clearingStuckDue = !ownerChanged && ownershipIntervalDraft.value === null && page.value.reviewDueAt != null;

  const patch: { ownerId?: number | null; reviewIntervalDays?: number | null } = {};
  if (ownerChanged) patch.ownerId = ownershipOwnerDraft.value;
  if (intervalChanged || clearingStuckDue) patch.reviewIntervalDays = ownershipIntervalDraft.value;

  if (Object.keys(patch).length === 0) {
    ownershipPopoverOpen.value = false;
    return;
  }

  freshnessBusy.value = true;
  try {
    const info = await api.kbHealth.updateOwnership(page.value.id, patch);
    page.value = {
      ...page.value,
      ownerId: info.ownerId,
      ownerName: info.ownerName,
      freshnessStatus: info.freshnessStatus,
      verifiedAt: info.verifiedAt,
      reviewDueAt: info.reviewDueAt,
      reviewIntervalDays: info.reviewIntervalDays,
    };
    pages.value = pages.value.map((p) => (p.id === info.pageId ? {
      ...p,
      ownerId: info.ownerId,
      ownerName: info.ownerName,
      freshnessStatus: info.freshnessStatus,
      verifiedAt: info.verifiedAt,
      reviewDueAt: info.reviewDueAt,
      reviewIntervalDays: info.reviewIntervalDays,
    } : p));
    ownershipPopoverOpen.value = false;
    toast.success(t('Владелец и срок пересмотра сохранены'));
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось сохранить владельца'));
  } finally {
    freshnessBusy.value = false;
  }
}

async function verifyCurrentPage(): Promise<void> {
  if (!page.value || freshnessBusy.value || !api.kbHealth?.verifyPage) return;
  freshnessBusy.value = true;
  try {
    const info = await api.kbHealth.verifyPage(page.value.id);
    page.value = {
      ...page.value,
      ownerId: info.ownerId,
      ownerName: info.ownerName,
      freshnessStatus: info.freshnessStatus,
      verifiedAt: info.verifiedAt,
      reviewDueAt: info.reviewDueAt,
      reviewIntervalDays: info.reviewIntervalDays,
    };
    pages.value = pages.value.map((p) => (p.id === info.pageId ? {
      ...p,
      ownerId: info.ownerId,
      ownerName: info.ownerName,
      freshnessStatus: info.freshnessStatus,
      verifiedAt: info.verifiedAt,
      reviewDueAt: info.reviewDueAt,
      reviewIntervalDays: info.reviewIntervalDays,
    } : p));
    toast.success(t('Актуальность статьи подтверждена'));
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось подтвердить актуальность'));
  } finally {
    freshnessBusy.value = false;
  }
}

async function openPageFromHealth(id: number): Promise<void> {
  healthOpen.value = false;
  await selectPage(id);
}

async function toggleHealthPanel(): Promise<void> {
  if (!healthOpen.value && !(await confirmDiscardIfDirty())) return;
  healthOpen.value = !healthOpen.value;
  if (healthOpen.value) {
    activeReleaseBoardId.value = null;
    repoDocsOpen.value = false;
    activeRepoFileId.value = null;
  }
}
const articleQuery = ref('');
type ArticleSearchHit = Omit<WikiSearchHit, 'space' | 'matchedIn'> & { space?: WikiSpace; matchedIn: string };
const articleHits = ref<ArticleSearchHit[]>([]);
const searchLoading = ref(false);
const searchError = ref('');
const searchTerm = computed(() => articleQuery.value.trim());

function clearSearchResults(): void {
  articleHits.value = [];
  searchError.value = '';
  searchLoading.value = false;
}

function clearArticleSearch(): void {
  articleQuery.value = '';
  clearSearchResults();
}

function onArticleSearchEvent(e: Event): void {
  const value = (e.target as HTMLInputElement).value;
  if (value !== articleQuery.value) articleQuery.value = value;
  if (value.trim().length < 2) clearSearchResults();
}

watch(searchTerm, (query, _previous, onCleanup) => {
  clearSearchResults();
  if (query.length < 2) return;
  searchLoading.value = true;
  let active = true;
  const timer = setTimeout(async () => {
    try {
      const hits = isHelpdesk.value
        ? await api.helpdeskKnowledge.search(query)
        : (effectiveProjectId.value != null
          ? await kbApi.searchWiki(query, 'wiki', effectiveProjectId.value)
          : await kbApi.searchWiki(query, 'wiki'));
      if (active && searchTerm.value === query) articleHits.value = hits;
    } catch (e) {
      if (active && searchTerm.value === query) {
        searchError.value = e instanceof Error ? e.message : t('Не удалось найти статьи');
      }
    } finally {
      if (active && searchTerm.value === query) searchLoading.value = false;
    }
  }, 200);
  onCleanup(() => { active = false; clearTimeout(timer); });
}, { flush: 'sync' });

// Название правится прямо в шапке — и у папки, и у статьи.
const titleEditing = ref(false);
const titleDraft = ref('');

/**
 * Доски для блока «Состояние доски»: сначала действующие, закрытые следом.
 *
 * Назывались openBoards, а были просто всеми досками подряд — и новый блок
 * подставлял первую из общего списка, обычно давно закрытый спринт. Порядок
 * теперь говорит сам за себя, а закрытые остаются в списке: блок, заведённый
 * на закрытый спринт нарочно, должен и дальше показывать его итог.
 */
const boardOptions = computed<Board[]>(() => [
  ...props.boards.filter((b) => !b.closedAt),
  ...props.boards.filter((b) => b.closedAt),
]);
const breadcrumbs = computed<WikiPageMeta[]>(() =>
  page.value ? ancestorsOf(pages.value, page.value.id) : []
);
const children = computed<WikiPageMeta[]>(() =>
  page.value ? sortWikiSiblings(pages.value.filter((p) => p.parentId === page.value?.id)) : []
);
const livePages = computed<WikiPageMeta[]>(() => pages.value.filter((p) => !p.archivedAt));
const activeNodeId = computed<number | null>(() => selectedId.value ?? page.value?.id ?? null);
/** Куда создают кнопки в шапке дерева: в открытую папку или в текущую папку открытой статьи. */
const defaultParentId = computed<number | null>(() => {
  if (page.value && page.value.id === activeNodeId.value) {
    if (page.value.archivedAt) return null;
    if (page.value.kind === 'folder') return page.value.id;
    return page.value.parentId != null && livePages.value.some((p) => p.id === page.value?.parentId)
      ? page.value.parentId
      : null;
  }
  return resolveCreateParentId(livePages.value, activeNodeId.value);
});
const createParentOptions = computed<Array<{ node: WikiPageMeta; depth: number }>>(() =>
  buildWikiRows(livePages.value, new Set()).map((r) => ({ node: r.node, depth: r.depth }))
);
/** Куда можно перенести открытый узел: всё, кроме него самого и его потомков. */
/**
 * Куда можно переложить узел: любой другой узел, кроме него самого и его
 * потомков.
 *
 * Раньше в списке были только папки. База знаний из Weeek приехала деревом из
 * статей внутри статей («Продукт → Инциденты → Отчёт»), и правило «только в
 * папку» означало бы, что перенести такую ветку нельзя, хотя она уже так лежит.
 */
/**
 * IDs всех закрытых списком узлов на пути от nodeId к корню.
 * excludeSelf=true — только предки (для переносимой страницы),
 * excludeSelf=false — включая сам узел (для целевого родителя).
 */
function restrictedBranchIdsOf(nodeId: number | null, excludeSelf = false): number[] {
  if (nodeId == null) return [];
  const ancestors = ancestorsOf(pages.value, nodeId);
  const chain = excludeSelf
    ? ancestors
    : [...ancestors, ...pages.value.filter((p) => p.id === nodeId)];
  return chain.filter((n) => n.accessMode === 'restricted').map((n) => n.id);
}

function sameIdSet(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((id) => b.includes(id));
}

/** #779: переносить за пределы закрытой ветки может автор страницы или администратор. */
const canMoveOutsideRestrictedScope = computed(() =>
  !page.value || isManager.value || page.value.canManageAccess !== false,
);

function canMoveCurrentPageTo(targetParentId: number | null): boolean {
  if (!page.value) return false;
  if (canMoveOutsideRestrictedScope.value) return true;
  if (page.value.accessMode === 'restricted') {
    return targetParentId === (page.value.parentId ?? null);
  }
  const sourceRestricted = restrictedBranchIdsOf(page.value.id, true);
  const targetRestricted = restrictedBranchIdsOf(targetParentId, false);
  return sameIdSet(sourceRestricted, targetRestricted);
}

const parentOptions = computed<Array<{ node: WikiPageMeta; depth: number }>>(() => {
  if (!page.value) return [];
  const forbidden = descendantIds(pages.value, page.value.id);
  forbidden.add(page.value.id);
  // В порядке дерева и с отступом: position теперь считается внутри родителя,
  // и плоская сортировка по ней перемешала бы ветки между собой.
  return buildWikiRows(pages.value, new Set())
    .filter((r) => !forbidden.has(r.node.id) && canMoveCurrentPageTo(r.node.id))
    .map((r) => ({ node: r.node, depth: r.depth }));
});
const boardBlocks = computed<BoardBlock[]>(() =>
  (page.value?.blocks ?? []).filter((b): b is BoardBlock => b.type === 'board')
);
const pageSource = computed(() =>
  page.value?.kind === 'page' ? wikiPageSource(page.value.id, props.space, editorReloadSeq.value) : null
);
const articleHeadings = computed<WikiHeadingItem[]>(() =>
  page.value?.kind === 'page' ? extractWikiHeadings(page.value.blocks) : [],
);
const activeHeadingId = ref<string | null>(null);
const articleBodyEl = ref<HTMLElement | null>(null);
function jumpToArticleHeading(h: WikiHeadingItem): void {
  activeHeadingId.value = h.id;
  const editorBox = articleBodyEl.value?.querySelector<HTMLElement>('[data-test="wiki-article-editor"]');
  const headings = [...(editorBox ?? articleBodyEl.value)?.querySelectorAll<HTMLElement>('h1, h2, h3') ?? []]
    .filter((el) => (el.textContent ?? '').trim().length > 0);
  headings[h.index]?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// Живые страницы релизов проекта (GitLab #398, Figma 461:6210).
const projectReleases = ref<ProjectWikiReleaseItem[]>([]);
const releasesExpanded = ref(true);
const activeReleaseBoardId = ref<number | null>(null);
let releasesSeq = 0;

function releaseStateBadge(state: ProjectWikiReleaseItem['state']): string {
  switch (state) {
    case 'draft': return t('черновик');
    case 'planned': return t('запланирован');
    case 'active': return t('в работе');
    case 'released': return t('выпущен');
    case 'archived': return t('в архиве');
  }
}

async function loadProjectReleases(): Promise<void> {
  const seq = ++releasesSeq;
  if (isHelpdesk.value || props.projectId == null || typeof kbApi.projectReleases !== 'function') {
    projectReleases.value = [];
    activeReleaseBoardId.value = null;
    return;
  }
  try {
    const res = await kbApi.projectReleases(props.projectId);
    if (activeComponent && seq === releasesSeq) projectReleases.value = res.items ?? [];
  } catch {
    if (activeComponent && seq === releasesSeq) projectReleases.value = [];
  }
}
// Зеркало документации из репозитория проекта (только чтение, GitLab #435).
const repoDocsData = ref<ProjectRepoDocsResult | null>(null);
const repoDocsExpanded = ref(true);
const repoDocsOpen = ref(false);
const activeRepoFileId = ref<number | null>(null);
let repoDocsSeq = 0;

const repoDocFilesCount = computed(() =>
  (repoDocsData.value?.mounts ?? []).reduce((sum, m) => sum + m.fileCount, 0),
);
const showRepoDocsSidebar = computed(() =>
  !isHelpdesk.value
  && props.projectId != null
  && ((repoDocsData.value?.mounts.length ?? 0) > 0 || repoDocsData.value?.canManage === true),
);

async function loadProjectRepoDocs(): Promise<void> {
  const seq = ++repoDocsSeq;
  if (isHelpdesk.value || props.projectId == null || typeof api.devRepoDocs?.listProject !== 'function') {
    repoDocsData.value = null;
    repoDocsOpen.value = false;
    activeRepoFileId.value = null;
    return;
  }
  try {
    const res = await api.devRepoDocs.listProject(props.projectId);
    if (activeComponent && seq === repoDocsSeq) repoDocsData.value = res;
  } catch {
    if (activeComponent && seq === repoDocsSeq) repoDocsData.value = null;
  }
}

async function openRepoDocs(fileId: number | null = null): Promise<void> {
  if (!(await confirmDiscardIfDirty())) return;
  healthOpen.value = false;
  activeReleaseBoardId.value = null;
  selectedId.value = null;
  isEditing.value = false;
  editorDirty.value = false;
  activeRepoFileId.value = fileId;
  repoDocsOpen.value = true;
  syncWikiHash(null);
}

watch(() => props.projectId, (next, prev) => {
  activeReleaseBoardId.value = null;
  repoDocsOpen.value = false;
  activeRepoFileId.value = null;
  healthOpen.value = false;
  void loadProjectReleases();
  void loadProjectRepoDocs();
  if (prev !== undefined && next !== prev && (props.projectScoped || onlyProjectScope.value)) {
    pageGuard.invalidate();
    pageLoading.value = false;
    page.value = null;
    selectedId.value = null;
    titleEditing.value = false;
    isEditing.value = false;
    editorDirty.value = false;
    historyOpen.value = false;
    void loadList(null);
  }
}, { immediate: true });

async function switchProjectScope(next: boolean): Promise<void> {
  if (next === onlyProjectScope.value) return;
  if (!(await confirmDiscardIfDirty())) return;
  pageGuard.invalidate();
  onlyProjectScope.value = next;
  healthOpen.value = false;
  repoDocsOpen.value = false;
  activeRepoFileId.value = null;
  activeReleaseBoardId.value = null;
  pageLoading.value = false;
  page.value = null;
  selectedId.value = null;
  titleEditing.value = false;
  isEditing.value = false;
  editorDirty.value = false;
  historyOpen.value = false;
  await loadList(null);
}
async function openReleaseWiki(boardId: number): Promise<void> {
  if (!(await confirmDiscardIfDirty())) return;
  healthOpen.value = false;
  repoDocsOpen.value = false;
  activeRepoFileId.value = null;
  activeReleaseBoardId.value = boardId;
  selectedId.value = null;
  isEditing.value = false;
  editorDirty.value = false;
  syncWikiHash(null);
}
async function openEnsuredReleasePage(pageId: number, mode: 'view' | 'edit' | 'history' | 'access' = 'view'): Promise<void> {
  activeReleaseBoardId.value = null;
  await loadList(pageId);
  if (mode === 'edit' && canEdit.value) isEditing.value = true;
  else if (mode === 'history' && page.value?.kind === 'page') historyOpen.value = true;
  else if (mode === 'access' && page.value) openAccess(page.value);
}

/** `[[Название]]` в тексте статьи → страница из видимых читателю. */
const resolveWikiLink = computed(() => createWikiLinkResolver(pages.value, page.value?.id ?? null, pageUrl));

/*
 * Права на вики (GitLab #134) считает сервер: canEdit — автор страницы или
 * администратор; «только администраторам» ставит администратор. Здесь — чтобы
 * не показывать кнопки, за которыми ждёт отказ; без поля (старый ответ) —
 * прежнее поведение, решает сервер.
 */
const isManager = computed(() => isHelpdesk.value
  ? props.canManageSpace === true
  : currentUser.value?.role === 'owner' || currentUser.value?.role === 'admin');
const canEdit = computed(() => canManageContent.value && page.value?.canEdit !== false);
// Доступ по списку (GitLab #194): диалог открывает любой читатель — посмотреть,
// кто видит страницу; менять может автор или администратор (решает сервер).
const accessOpen = ref(false);
const accessFor = ref<{ id: number; title: string; isFolder: boolean } | null>(null);
function openAccess(meta: WikiPageMeta): void {
  accessFor.value = { id: meta.id, title: meta.title, isFolder: meta.kind === 'folder' };
  accessOpen.value = true;
}
async function onAccessSaved(saved: WikiAccess): Promise<void> {
  const targetId = accessFor.value?.id ?? null;
  // Подпись кнопки на открытой странице и значок замка в дереве обновляем сразу.
  if (page.value && targetId === page.value.id) page.value = { ...page.value, accessMode: saved.mode };
  if (targetId != null) {
    pages.value = pages.value.map((p) => (p.id === targetId ? { ...p, accessMode: saved.mode } : p));
  }
  // Во время редактирования не вызываем loadList/openPage — иначе сотрутся несохранённые правки текста.
  if (isEditing.value) return;
  await loadList(page.value?.id ?? null);
}

/** Закрыта не своей пометкой, а папкой выше: снять можно только там. */
const closedByAncestor = computed(() => page.value?.restricted === true && page.value?.adminOnly !== true);

async function loadUsers(): Promise<void> {
  try {
    // Для @упоминаний в вики нужны все, кто может ответить, — и люди, и агенты.
    users.value = (await api.users()).map((u) => ({ id: u.id, name: u.name, login: u.login }));
  } catch {
    users.value = [];
  }
}

/** id статьи из ссылки, которой больше нет: показываем это вместо тишины. */
const missingPageId = ref<number | null>(null);

/*
 * Ссылка из адреса срабатывает ОДИН раз.
 *
 * Удалили открытую корневую папку — вики возвращалась не в корень, а на
 * страницу из ссылки, по которой сюда зашли полчаса назад: та висела в
 * props.initialPageId и всплывала при каждой перезагрузке списка. Человек
 * удалял папку и попадал в чужую статью.
 */
const linkUsed = ref(false);

async function loadList(selectId?: number | null): Promise<void> {
  const selection = pageGuard.peek();
  loading.value = true;
  error.value = '';
  missingPageId.value = null;
  try {
    const loaded = effectiveProjectId.value != null
      ? await api.boards.wikiPages(props.space, effectiveProjectId.value)
      : await api.boards.wikiPages(props.space);
    if (!activeComponent) return;
    pages.value = loaded;
    if (isHelpdesk.value && !pageGuard.isCurrent(selection)) return;
    // Deep-link (#wiki=<id>) важнее умолчаний, но только при первой загрузке.
    // Без выбора показываем корень: обзор папок — и есть вход в вики.
    const fromLink = linkUsed.value ? null : props.initialPageId ?? null;
    if (fromLink != null) linkUsed.value = true;
    const target = selectId ?? page.value?.id ?? fromLink;
    if (target != null && pages.value.some((p) => p.id === target)) {
      await openPage(target);
    } else {
      /*
       * Ссылка ведёт в никуда — это надо сказать.
       *
       * Статью удалили или адрес перепутан: вики молча открывала корень, и
       * человек решал, что попал не по той ссылке или что у него нет прав.
       * Корень показываем, но с объяснением, почему он, а не статья.
       */
      if (target != null) {
        missingPageId.value = target;
      }
      page.value = null;
      selectedId.value = null;
      isEditing.value = false;
      editorDirty.value = false;
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : t('Не удалось загрузить страницы');
  } finally {
    loading.value = false;
  }
}

/*
 * Адрес всегда показывает открытую статью.
 *
 * Ссылка «поделиться» отдавала #view=dev&wiki=<id>, а при переходе по дереву
 * адрес не менялся: F5 возвращал не ту страницу (а с чистым #view=dev — вообще
 * доску). Пишем id в hash при каждом открытии.
 */
function syncWikiHash(id: number | null, push = false): void {
  if (props.projectScoped) return;
  // Пишем ТОЛЬКО свой ключ: раньше собирали хэш целиком и затирали остальное —
  // вместе с разделом карточки и видом календаря.
  writeHash(isKnowledgeHash.value ? 'article' : 'wiki', id == null ? null : String(id), { push: isKnowledgeHash.value && push });
  if (isKnowledgeHash.value) emit('article-navigated', id);
}

/*
 * Какая статья на экране — решает последний щелчок.
 *
 * Было (аудит QA 16.10.2026, M12): открыл A, сразу B — если A отвечала дольше,
 * на экране оставалась A, а адрес и дерево показывали B; так же опоздавшая
 * перечитка после правки блоков доски возвращала на экран прежнюю статью.
 * Стало: открытие берёт новый билет, «Вики» (корень) отменяет всё в полёте,
 * перечитка применяется, только если после неё ничего не открывали.
 */
const pageGuard = createLatestGuard();
onBeforeUnmount(() => {
  activeComponent = false;
  pageGuard.invalidate();
});

async function openPage(id: number, push = false): Promise<void> {
  if (!activeComponent) return;
  const ticket = pageGuard.begin();
  activeReleaseBoardId.value = null;
  healthOpen.value = false;
  repoDocsOpen.value = false;
  activeRepoFileId.value = null;
  selectedId.value = id;
  pageLoading.value = true;
  missingPageId.value = null;
  titleEditing.value = false;
  isEditing.value = false;
  editorDirty.value = false;
  historyOpen.value = false;
  try {
    const opened = await api.boards.wikiPage(id, props.space);
    if (!pageGuard.isCurrent(ticket)) return;
    page.value = opened;
    syncWikiHash(id, push);
    treeRef.value?.reveal(id);
    // «Недавно просмотренные» знали только записи: статья, к которой человек
    // возвращается каждый день, там не появлялась ни разу.
    if (!isHelpdesk.value) addRecentWiki({ id: opened.id, title: opened.title, kind: opened.kind });
  } catch (e) {
    if (!pageGuard.isCurrent(ticket)) return;
    if (isHelpdesk.value && props.initialPageId === id) {
      page.value = null;
      selectedId.value = null;
      missingPageId.value = id;
    } else {
      selectedId.value = page.value?.id ?? null;
      toast.error(e instanceof Error ? e.message : t('Не удалось открыть страницу'));
    }
  } finally {
    if (pageGuard.isCurrent(ticket)) pageLoading.value = false;
  }
}

async function confirmDiscardIfDirty(): Promise<boolean> {
  if (!isEditing.value || !editorDirty.value) return true;
  return confirmAction(t('Есть несохранённые изменения. Закрыть статью без сохранения?'), {
    effect: t('Несохранённые правки в тексте статьи будут потеряны.'),
    scope: t('Только текущая открытая статья.'),
    undo: t('Нажмите «Отмена», чтобы вернуться и сохранить изменения.'),
  });
}

async function openRoot(push = false): Promise<void> {
  if (push && !(await confirmDiscardIfDirty())) return;
  pageGuard.invalidate();
  activeReleaseBoardId.value = null;
  healthOpen.value = false;
  repoDocsOpen.value = false;
  activeRepoFileId.value = null;
  pageLoading.value = false;
  page.value = null;
  selectedId.value = null;
  missingPageId.value = null;
  syncWikiHash(null, push);
  titleEditing.value = false;
  isEditing.value = false;
  editorDirty.value = false;
  historyOpen.value = false;
}

async function selectPage(id: number): Promise<void> {
  if (id === page.value?.id && activeReleaseBoardId.value === null && !repoDocsOpen.value && !healthOpen.value) return;
  if (!(await confirmDiscardIfDirty())) return;
  healthOpen.value = false;
  repoDocsOpen.value = false;
  activeRepoFileId.value = null;
  articleQuery.value = '';
  void openPage(id, true);
}

async function openBacklink(id: number, targetSpace: KbSpace): Promise<void> {
  if (targetSpace === props.space) {
    await selectPage(id);
    return;
  }
  if (!(await confirmDiscardIfDirty())) return;
  window.location.hash = isKnowledgeHash.value || targetSpace === 'helpdesk'
    ? `view=knowledge&space=${targetSpace}&article=${id}`
    : `view=dev&wiki=${id}`;
}

function startEdit(): void {
  if (!canEdit.value || page.value?.kind !== 'page') return;
  isEditing.value = true;
  editorRef.value?.focus();
}

async function saveArticle(): Promise<void> {
  if (!isEditing.value || !editorRef.value || editorSaving.value) return;
  editorSaving.value = true;
  try {
    if (titleEditing.value) await saveTitle();
    const ok = await editorRef.value.saveNow();
    if (!ok) return;
    isEditing.value = false;
    editorDirty.value = false;
  } finally {
    editorSaving.value = false;
  }
}

async function cancelEdit(): Promise<void> {
  titleEditing.value = false;
  await editorRef.value?.discard();
  isEditing.value = false;
  editorDirty.value = false;
}

function onEditorSaved(updatedAt: string | null): void {
  if (page.value && updatedAt) {
    const id = page.value.id;
    page.value = { ...page.value, updatedAt };
    pages.value = pages.value.map((p) => (p.id === id ? { ...p, updatedAt } : p));
    const ticket = pageGuard.peek();
    void api.boards.wikiPage(id, props.space).then((fresh) => {
      if (activeComponent && pageGuard.isCurrent(ticket) && page.value?.id === id) {
        page.value = fresh;
      }
    }).catch(() => {});
  }
  toast.success(t('Изменения сохранены'));
}

function onRevisionRestored(restored: WikiPage): void {
  page.value = restored;
  isEditing.value = false;
  editorDirty.value = false;
  editorReloadSeq.value += 1;
  pages.value = pages.value.map((p) =>
    p.id === restored.id ? { ...p, title: restored.title, updatedAt: restored.updatedAt } : p
  );
}

/*
 * Новый узел создаётся после названия.
 *
 * Было (жучок №147): «Страница» и «Папка» сразу заводили «Новую страницу» —
 * случайное нажатие оставляло в дереве брошенные пустые узлы без названия
 * («Новая папка» в корне, «Новая страница» в «Как мы работаем»). Теперь
 * сначала окно с названием; закрыли его — ничего не создано.
 */
const createDraft = ref<{ kind: WikiKind; parentId: number | null; title: string } | null>(null);
const creating = ref(false);
const createOpen = computed({
  get: () => createDraft.value != null,
  set: (open: boolean) => { if (!open && !creating.value) createDraft.value = null; },
});
const createWhere = computed(() =>
  formatWikiLocation(livePages.value, createDraft.value?.parentId ?? null, rootLabel.value)
);

function createNode(kind: WikiKind, parentId: number | null): void {
  if (!canManageContent.value) return;
  const validParent = parentId != null && livePages.value.some((p) => p.id === parentId) ? parentId : null;
  createDraft.value = { kind, parentId: validParent, title: '' };
}

async function confirmCreate(): Promise<void> {
  const draft = createDraft.value;
  const title = draft?.title.trim() ?? '';
  if (!draft || !title || creating.value) return;
  creating.value = true;
  try {
    const created = await api.boards.createWikiPage({
      title,
      blocks: [],
      parentId: draft.parentId,
      kind: draft.kind,
      ...(isHelpdesk.value ? { space: props.space } : {}),
      ...(effectiveProjectId.value != null ? { projectId: effectiveProjectId.value } : {}),
    });
    createDraft.value = null;
    // Открываем и показываем в дереве: новый узел раскрыт, прокручен в поле
    // зрения и на пару секунд подсвечен как новый (жучок №147).
    await loadList(created.id);
    treeRef.value?.reveal(created.id, { fresh: true });
    toast.success(draft.kind === 'folder' ? t('Папка «{v0}» создана', { v0: title }) : t('Страница «{v0}» создана', { v0: title }));
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось создать'));
  } finally {
    creating.value = false;
  }
}

async function renameNode(id: number, title: string): Promise<void> {
  try {
    await api.boards.patchWikiPage(id, { title });
    if (page.value?.id === id) page.value = { ...page.value, title };
    pages.value = pages.value.map((p) => (p.id === id ? { ...p, title } : p));
    if (isEditing.value) return;
    await loadList(page.value?.id);
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось переименовать'));
  }
}

/**
 * Перенос в дереве: под родителя и на место среди соседей (жучок №80).
 * Тост говорит, куда именно легло, — после перетаскивания это не всегда очевидно.
 */
async function moveNode(id: number, to: WikiPlacement): Promise<void> {
  const titleOf = (x: number | null): string => pages.value.find((p) => p.id === x)?.title ?? '';
  const where = to.parentId == null ? t('на верхний уровень') : t('в «{v0}»', { v0: titleOf(to.parentId) });
  try {
    await api.boards.moveWikiPage(id, to);
    if (isEditing.value) {
      if (page.value?.id === id) page.value = { ...page.value, parentId: to.parentId };
      const loaded = effectiveProjectId.value != null
        ? await api.boards.wikiPages(props.space, effectiveProjectId.value)
        : await api.boards.wikiPages(props.space);
      if (activeComponent) pages.value = loaded;
    } else {
      await loadList(page.value?.id);
    }
    toast.success(to.beforeId == null ? t('Перенесено {v0}', { v0: where }) : t('Перенесено {v0}, перед «{v1}»', { v0: where, v1: titleOf(to.beforeId) }));
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось перенести'));
  }
}

/** Избранное — личное: своё у каждого, поэтому список перечитываем сразу. */
async function toggleFavorite(meta: WikiPageMeta): Promise<void> {
  const next = !meta.isFavorite;
  try {
    await api.boards.favoriteWikiPage(meta.id, next);
    if (page.value?.id === meta.id) page.value = { ...page.value, isFavorite: next };
    pages.value = pages.value.map((p) => (p.id === meta.id ? { ...p, isFavorite: next } : p));
    if (isEditing.value) return;
    await loadList(page.value?.id);
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось изменить избранное'));
  }
}

/**
 * В архив уезжает вся ветка, поэтому о числе подстраниц предупреждаем: «убрать
 * раздел» и «убрать раздел с сорока документами» — разные решения.
 */
async function archiveNode(meta: WikiPageMeta, archived: boolean): Promise<void> {
  const inside = archived ? descendantIds(pages.value, meta.id).size : 0;
  if (archived && inside > 0
      && !(await confirmAction(t('В архив уедет «{v0}» и вложенное ({v1}). Вернуть можно в любой момент.', { v0: meta.title, v1: inside }), {'effect': t('Раздел вики будет скрыт в архиве.'), 'scope': t('Выбранная страница или папка вместе с вложенными.'), 'undo': t('Верните раздел из архива вики.')}))) {
    return;
  }
  try {
    const res = await api.boards.archiveWikiPage(meta.id, archived);
    if (archived && page.value?.id === meta.id) page.value = null;
    await loadList(archived ? undefined : meta.id);
    toast.success(archived ? t('В архив: {v0} шт.', { v0: res.pages }) : t('Возвращено из архива'));
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось изменить архив'));
  }
}

async function duplicateNode(meta: WikiPageMeta): Promise<void> {
  try {
    const copy = await api.boards.duplicateWikiPage(meta.id);
    await loadList(copy.id);
    toast.success(t('Создана копия «{v0}»', { v0: copy.title }));
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось дублировать'));
  }
}

/**
 * «Только администраторам» (GitLab #134): страница и вся её ветка пропадают у
 * сотрудников из дерева, поиска и по ссылке. Пометку ставит администратор.
 */
async function setAdminOnly(meta: WikiPageMeta, on: boolean): Promise<void> {
  if (on && !(await confirmAction(t('Закрыть «{v0}» от сотрудников?', { v0: meta.title }), {
    effect: t('Страницу и всё вложенное увидят только владелец и администраторы.'),
    scope: t('Выбранная страница или папка вместе с вложенными.'),
    undo: t('Снимите пометку «Только администраторам» здесь же.'),
  }))) return;
  try {
    await api.boards.patchWikiPage(meta.id, { adminOnly: on });
    if (page.value?.id === meta.id) {
      page.value = { ...page.value, adminOnly: on, restricted: on || closedByAncestor.value };
    }
    pages.value = pages.value.map((p) => (p.id === meta.id ? { ...p, adminOnly: on, restricted: on || p.restricted } : p));
    if (!isEditing.value) await loadList(page.value?.id);
    toast.success(on ? t('Видят только администраторы') : isHelpdesk.value ? t('Видят команды с доступом') : t('Снова видят все сотрудники'));
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось изменить доступ'));
  }
}

/** Иконка статьи: эмодзи, цвет или картинка. null — снять. */
async function setIcon(icon: WikiIcon | null): Promise<void> {
  if (!page.value) return;
  const id = page.value.id;
  try {
    await api.boards.patchWikiPage(id, { icon });
    page.value = { ...page.value, icon };
    pages.value = pages.value.map((p) => (p.id === id ? { ...p, icon } : p));
    if (isEditing.value) return;
    await loadList(id);
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось поставить иконку'));
  }
}

const parentSelectOptions = computed<Array<{ value: number | null; label: string }>>(() => [
  ...(canMoveCurrentPageTo(null)
    ? [{ value: null, label: isHelpdesk.value ? t('— корень базы знаний —') : t('— корень вики —') }]
    : []),
  ...parentOptions.value.map((opt) => ({
    value: opt.node.id,
    label: `${'\u00A0\u00A0'.repeat(opt.depth)}${opt.node.title}${opt.node.kind === 'folder' ? t(' (папка)') : ''}`,
  })),
]);

const createParentSelectOptions = computed<Array<{ value: number | null; label: string }>>(() => [
  { value: null, label: isHelpdesk.value ? t('— корень базы знаний —') : t('— корень вики —') },
  ...createParentOptions.value.map((opt) => ({
    value: opt.node.id,
    label: `${'\u00A0\u00A0'.repeat(opt.depth)}${opt.node.title}${opt.node.kind === 'folder' ? t(' (папка)') : ''}`,
  })),
]);

const boardBlockSelectOptions = computed<Array<{ value: number; label: string }>>(() =>
  boardOptions.value.map((bd) => ({
    value: bd.id,
    label: `${bd.name}${bd.closedAt ? t(' (закрыт)') : ''}`,
  })),
);

const BOARD_VIEW_OPTIONS: ReadonlyArray<{ value: 'summary' | 'columns'; label: string }> = [
  { value: 'summary', label: t('сводка: очки и прогресс') },
  { value: 'columns', label: t('колонки с карточками') },
];

const hasOverflowActions = computed(() =>
  Boolean(page.value && (canManageContent.value || canEdit.value || (isManager.value && !closedByAncestor.value))),
);

function onParentSelect(parentId: number | null): void {
  if (!page.value) return;
  // Из списка «В папке» узел встаёт последним в новой ветке.
  void moveNode(page.value.id, { parentId, beforeId: null });
}

async function removeNode(meta: WikiPageMeta): Promise<void> {
  const inside = descendantIds(pages.value, meta.id).size;
  const noun = meta.kind === 'folder' ? t('папку') : t('страницу');
  const tail = inside > 0
    ? t(' Содержимое ({v0}) не пропадёт — поднимется на уровень выше.', { v0: inside })
    : t(' Это действие необратимо.');
  if (!(await confirmAction(t('Удалить {v0} «{v1}»?{v2}', { v0: noun, v1: meta.title, v2: tail }), {'effect': t('Страница или папка будет удалена.'), 'scope': t('Выбранный узел; вложенное содержимое поднимется на уровень выше.'), 'undo': t('Восстановления нет. Для временного скрытия используйте архив.')}))) return;
  try {
    await api.boards.deleteWikiPage(meta.id);
    // Удалили открытый узел — показываем его родителя (или корень).
    const next = page.value?.id === meta.id ? meta.parentId : page.value?.id;
    if (page.value?.id === meta.id) page.value = null;
    await loadList(next ?? undefined);
    toast.success(meta.kind === 'folder' ? t('Папка удалена') : t('Страница удалена'));
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось удалить'));
  }
}

// ── название в шапке ──
function startTitleEdit(): void {
  if (!page.value) return;
  titleDraft.value = page.value.title;
  titleEditing.value = true;
}
/** Поле только что появилось — фокус и выделение один раз. */
function focusOnce(el: unknown): void {
  if (el instanceof HTMLInputElement && document.activeElement !== el) {
    el.focus();
    el.select();
  }
}
async function saveTitle(): Promise<void> {
  if (!titleEditing.value || !page.value) return;
  const title = titleDraft.value.trim();
  titleEditing.value = false;
  if (!title || title === page.value.title) return;
  await renameNode(page.value.id, title);
}

// ── живые блоки досок статьи ──
async function saveBoards(next: BoardRef[]): Promise<void> {
  if (!page.value) return;
  const id = page.value.id;
  const ticket = pageGuard.peek();
  try {
    await api.boards.patchWikiPage(id, { boards: next });
    const fresh = await api.boards.wikiPage(id, props.space);
    // Пока сохраняли, открыли другую статью — её не подменяем.
    if (pageGuard.isCurrent(ticket) && page.value?.id === id) page.value = fresh;
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось сохранить блоки досок'));
  }
}
const boardRefs = (): BoardRef[] => boardBlocks.value.map((b) => ({ boardId: b.boardId, view: b.view }));

function addBoardBlock(): void {
  const first = boardOptions.value[0];
  if (!first) {
    toast.error(t('Сначала создайте доску'));
    return;
  }
  if (first.closedAt) toast.info(t('Все доски закрыты — блок встал на закрытый спринт'));
  void saveBoards([...boardRefs(), { boardId: first.id, view: 'summary' }]);
}
function updateBoardBlock(index: number, patch: Partial<BoardRef>): void {
  void saveBoards(boardRefs().map((b, i) => (i === index ? { ...b, ...patch } : b)));
}
function removeBoardBlock(index: number): void {
  void saveBoards(boardRefs().filter((_, i) => i !== index));
}

onMounted(() => {
  void loadList();
  void loadUsers();
});

/*
 * Просьба открыть статью приходит и после монтирования — из «Поиска везде».
 * Без этого палитра переключала раздел на «Разработку», а вики оставалась там
 * же, где её закрыли.
 */
watch(() => props.initialPageId, (id) => {
  if (id != null && id !== page.value?.id) void openPage(id);
  else if (id == null && isKnowledgeHash.value && (page.value || pageLoading.value || missingPageId.value != null)) void openRoot();
  else if (id != null && isKnowledgeHash.value && pageLoading.value) {
    pageGuard.invalidate();
    pageLoading.value = false;
  }
});
</script>

<template>
  <div class="flex min-h-0 min-w-0 flex-1 gap-4 overflow-hidden max-sm:flex-col max-sm:gap-2" data-test="wiki-layout">
    <div class="flex min-h-0 shrink-0 flex-col gap-2 max-sm:w-full" data-test="wiki-sidebar">
      <DevWikiTree
        ref="treeRef"
        :pages="pages"
        :selected-id="activeReleaseBoardId === null && !repoDocsOpen ? activeNodeId : null"
        :default-parent-id="defaultParentId"
        :loading="loading"
        :error="error"
        :is-manager="isManager"
        :can-manage-content="canManageContent"
        :support-layout="isHelpdesk"
        @open="selectPage"
        @create="createNode"
        @rename="renameNode"
        @move="moveNode"
        @remove="removeNode"
        @favorite="toggleFavorite"
        @archive="archiveNode"
        @duplicate="duplicateNode"
        @admin-only="setAdminOnly"
      />
      <section
        v-if="!isHelpdesk && projectId != null && projectReleases.length"
        class="w-64 shrink-0 overflow-hidden rounded-lg border border-border bg-card text-xs max-sm:w-full"
        data-test="wiki-project-releases"
      >
        <Button
          type="button"
          variant="ghost"
          size="xs"
          class="h-auto w-full justify-between rounded-none border-0 bg-muted/50 px-3 py-2 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground hover:bg-muted/50 hover:text-foreground active:bg-muted/70 focus-visible:focus-ring-inset motion-safe:active:translate-y-0"
          @click="releasesExpanded = !releasesExpanded"
        >
          <span>{{ releasesExpanded ? '▾' : '▸' }} {{ t('Релизы') }}</span>
          <span class="tabular-nums">{{ projectReleases.length }}</span>
        </Button>
        <div v-if="releasesExpanded" class="max-h-48 overflow-y-auto py-1">
          <Button
            v-for="rel in projectReleases"
            :key="rel.boardId"
            type="button"
            variant="ghost"
            size="xs"
            :data-test="`wiki-release-item-${rel.boardId}`"
            class="h-auto w-full justify-between gap-2 rounded-none border-0 px-3 py-1.5 text-left text-xs focus-visible:focus-ring-inset motion-safe:active:translate-y-0"
            :class="activeReleaseBoardId === rel.boardId ? 'bg-primary/10 font-medium text-primary hover:bg-primary/15' : 'font-normal text-foreground hover:bg-muted'"
            @click="openReleaseWiki(rel.boardId)"
          >
            <span class="min-w-0 truncate">{{ [rel.version, rel.name].filter(Boolean).join(' · ') }}</span>
            <span class="shrink-0 text-xs text-muted-foreground">{{ releaseStateBadge(rel.state) }}</span>
          </Button>
        </div>
      </section>
      <section
        v-if="showRepoDocsSidebar"
        class="w-64 shrink-0 overflow-hidden rounded-lg border border-border bg-card text-xs max-sm:w-full"
        data-test="wiki-repo-docs"
      >
        <Button
          type="button"
          variant="ghost"
          size="xs"
          class="h-auto min-h-8 w-full justify-between rounded-none border-0 bg-muted/50 px-3 py-1.5 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground hover:bg-muted/50 hover:text-foreground active:bg-muted/70 focus-visible:focus-ring-inset motion-safe:active:translate-y-0"
          @click="repoDocsExpanded = !repoDocsExpanded"
        >
          <span class="inline-flex items-center gap-1.5">
            <span>{{ repoDocsExpanded ? '▾' : '▸' }} {{ t('Из репозитория') }}</span>
          </span>
          <span class="tabular-nums">{{ repoDocFilesCount }}</span>
        </Button>
        <div v-if="repoDocsExpanded" class="max-h-52 overflow-y-auto py-1">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            class="h-auto min-h-7 w-full justify-between gap-2 rounded-none border-0 px-3 py-1 text-left text-xs focus-visible:focus-ring-inset motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-3.5"
            :class="repoDocsOpen && activeRepoFileId === null ? 'bg-primary/10 font-medium text-primary hover:bg-primary/15' : 'font-normal text-foreground hover:bg-muted'"
            data-test="wiki-repo-docs-open-btn"
            @click="openRepoDocs(null)"
          >
            <span class="inline-flex min-w-0 items-center gap-1.5 truncate">
              <FolderTree class="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span class="truncate">{{ (repoDocsData?.mounts.length ?? 0) > 0 ? t('Все файлы репозитория') : t('Подключить папку…') }}</span>
            </span>
            <Lock class="size-3! shrink-0 text-muted-foreground" aria-hidden="true" />
          </Button>
          <template v-for="m in repoDocsData?.mounts ?? []" :key="m.id">
            <Button
              v-for="f in m.files.slice(0, 12)"
              :key="f.id"
              type="button"
              variant="ghost"
              size="xs"
              :data-test="`wiki-repo-doc-item-${f.id}`"
              class="h-auto min-h-7 w-full justify-start gap-1.5 rounded-none border-0 px-3 py-1 text-left text-xs focus-visible:focus-ring-inset motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-3.5"
              :class="repoDocsOpen && activeRepoFileId === f.id ? 'bg-primary/10 font-medium text-primary hover:bg-primary/15' : 'font-normal text-foreground hover:bg-muted'"
              @click="openRepoDocs(f.id)"
            >
              <FileText class="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span class="min-w-0 flex-1 truncate" :title="f.filePath">{{ f.title }}</span>
            </Button>
          </template>
        </div>
      </section>
    </div>

    <div class="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden pr-1 max-sm:pr-0">
      <div class="mb-3 shrink-0 space-y-2" data-test="wiki-search-box">
        <div class="flex flex-wrap items-center gap-2">
          <div class="relative min-w-0 max-w-lg flex-1 basis-40 sm:min-w-48">
            <Search class="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input
              v-model="articleQuery"
              type="search"
              :aria-label="isHelpdesk ? t('Поиск по базе знаний') : t('Поиск по вики')"
              :placeholder="isHelpdesk ? t('Найти решение или статью…') : t('Поиск по статьям вики…')"
              maxlength="200"
              class="h-8 pl-8"
              @search="onArticleSearchEvent"
              @keydown.esc="clearArticleSearch"
            />
          </div>
          <SegmentedControl
            v-if="!isHelpdesk && !projectScoped && projectId != null"
            :model-value="onlyProjectScope ? 'project' : 'all'"
            :options="wikiScopeOptions"
            mode="toggle"
            size="sm"
            :aria-label="t('Область дерева вики')"
            data-test="wiki-project-scope-toggle"
            @update:model-value="switchProjectScope($event === 'project')"
          />
          <Button
            type="button"
            size="sm"
            :variant="healthOpen ? 'default' : 'outline'"
            class="shrink-0 text-xs"
            data-test="wiki-health-toggle"
            @click="toggleHealthPanel"
          >
            <Activity class="size-3.5" aria-hidden="true" /> {{ t('Здоровье базы') }} </Button>
        </div>
        <div v-if="searchTerm.length >= 2" class="max-h-56 overflow-auto rounded-lg border border-border p-1" role="region" :aria-label="t('Результаты поиска')" data-test="wiki-search-results">
          <p v-if="searchError" role="alert" class="px-2 py-1 text-sm text-destructive">{{ searchError }}</p>
          <p v-else-if="searchLoading" role="status" class="px-2 py-1 text-sm text-muted-foreground">{{ t('Ищем…') }}</p>
          <p v-else-if="!articleHits.length" role="status" class="px-2 py-1 text-sm text-muted-foreground">{{ t('Ничего не найдено.') }}</p>
          <ul v-else>
            <li v-for="hit in articleHits" :key="hit.id">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                class="h-auto w-full items-start justify-start gap-2 rounded-md border-0 px-2 py-1.5 text-left text-sm font-normal hover:bg-muted focus-visible:focus-ring-inset motion-safe:active:translate-y-0"
                @click="selectPage(hit.id)"
              >
                <component :is="hit.kind === 'folder' ? FolderOpen : FileText" class="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span class="min-w-0 flex-1">
                  <span class="flex items-center gap-1.5">
                    <span class="truncate font-medium">{{ hit.title }}</span>
                    <span
                      v-if="hit.matchedIn === 'text'"
                      class="shrink-0 rounded border border-border px-1 py-0.5 text-xs font-medium text-muted-foreground"
                    >{{ t('в тексте') }}</span>
                  </span>
                  <span v-if="hit.snippet" class="block truncate text-xs text-muted-foreground">{{ hit.snippet }}</span>
                </span>
              </Button>
            </li>
          </ul>
        </div>
      </div>
      <KbHealthPanel
        v-if="healthOpen"
        :space="props.space"
        :project-id="effectiveProjectId"
        :users="users"
        @open-page="openPageFromHealth"
        @close="healthOpen = false"
        @changed="loadList(page?.id)"
      />
      <DevRepoDocsBrowser
        v-else-if="repoDocsOpen && projectId != null"
        :project-id="projectId"
        :project-name="projectName"
        :initial-file-id="activeRepoFileId"
        @close="repoDocsOpen = false; activeRepoFileId = null"
        @mounts-changed="repoDocsData = $event"
      />
      <DevWikiReleasePage
        v-else-if="activeReleaseBoardId !== null"
        :board-id="activeReleaseBoardId"
        :project-name="projectName"
        @open-record="(id) => emit('open-record', id)"
        @open-release="(bid) => emit('open-release', bid)"
        @open-version="(pid) => emit('open-version', pid)"
        @open-page="openEnsuredReleasePage"
        @open-backlink="openBacklink"
        @open-root="activeReleaseBoardId = null; openRoot(true)"
      />
      <div v-else-if="pageLoading" class="flex items-center gap-2 p-6 text-sm text-muted-foreground">
        <Loader2 class="size-4 animate-spin" /> {{ t('Открываем…') }} </div>

      <!-- Пока дерево едет, корень ещё ничего не знает о содержимом вики и
           говорил «Пока пусто — создайте первую папку»: человек с полусотней
           статей читал это как потерю данных. -->
      <div v-else-if="loading" class="flex items-center gap-2 p-6 text-sm text-muted-foreground">
        <Loader2 class="size-4 animate-spin" /> {{ isHelpdesk ? t('Загружаем базу знаний…') : t('Загружаем вики…') }}
      </div>

      <!-- Список не загрузился: «Пока пусто — создайте первую папку» здесь
           было бы неправдой — статьи есть, до них не достучались (аудит QA
           16.10.2026, M9). -->
      <Banner v-else-if="error && !pages.length" tone="danger" class="m-4">
        {{ error }}
        <template #actions>
          <Button
            type="button"
            variant="destructive-soft"
            size="xs"
            @click="loadList()"
          >
            {{ t('Повторить') }}
          </Button>
        </template>
      </Banner>

      <!-- корень: обзор папок и страниц верхнего уровня -->
      <div v-else-if="!page" class="min-h-0 flex-1 overflow-y-auto">
        <div class="mb-3 flex items-center gap-2.5">
          <GlassIcon name="wiki" :size="24" />
          <h2 class="text-xl font-semibold">{{ rootLabel }}</h2>
        </div>
        <!-- Ссылка вела на статью, которой больше нет: молча открытый корень
             человек читает как «ошибся ссылкой» или «нет доступа». -->
        <p
          v-if="missingPageId != null"
          class="mb-4 flex items-start gap-2 rounded-md border border-status-warning-border bg-status-warning-bg px-3 py-2 text-xs text-status-warning-fg"
        >
          <AlertTriangle class="mt-0.5 size-3.5 shrink-0" />
          <span> {{ t('Страница №') }}{{ missingPageId }} {{ t('недоступна. Она удалена, перемещена или у вас нет доступа.') }} </span>
        </p>
        <p v-if="!isHelpdesk" class="mb-4 text-xs text-muted-foreground"> {{ t('Папки проектов и статьи внутри них. Перетащите статью на папку в дереве слева, чтобы переложить.') }} </p>
        <div v-if="canManageContent" class="mb-3 flex flex-wrap gap-2">
          <Button type="button" variant="outline" size="xs" :class="WIKI_ADD_BTN_CLASS" data-test="wiki-root-add-page" @click="createNode('page', null)">
            <FilePlus class="size-3.5" /> {{ t('Страница') }} </Button>
          <Button type="button" variant="outline" size="xs" :class="WIKI_ADD_BTN_CLASS" data-test="wiki-root-add-folder" @click="createNode('folder', null)">
            <FolderPlus class="size-3.5" /> {{ t('Папка') }} </Button>
          <Button type="button" variant="outline" size="xs" :class="WIKI_ADD_BTN_CLASS" data-test="wiki-from-template-btn" @click="openTemplatesDialog(null)">
            <Sparkles class="size-3.5" /> {{ t('Из шаблона') }} </Button>
        </div>
        <DevWikiChildren
          :pages="pages"
          :parent-id="null"
          :empty="canManageContent ? t('Пока пусто — создайте первую папку или страницу.') : t('В базе пока нет доступных статей.')"
          @open="selectPage"
        />
      </div>

      <template v-else>
        <!-- хлебные крошки: где мы в дереве -->
        <nav
          :aria-label="isHelpdesk ? t('Путь в базе знаний') : t('Путь в вики')"
          class="mb-1 flex shrink-0 flex-wrap items-center gap-0.5 text-xs text-muted-foreground"
        >
          <Button
            type="button"
            variant="ghost"
            size="xs"
            class="h-auto min-h-6 min-w-6 max-w-full rounded border-0 px-1 py-0 text-xs font-normal text-muted-foreground hover:bg-muted/60 hover:text-foreground motion-safe:active:translate-y-0"
            @click="openRoot(true)"
          ><span class="truncate">{{ rootLabel }}</span></Button>
          <template v-for="a in breadcrumbs" :key="a.id">
            <ChevronRight class="size-3 shrink-0" />
            <Button
              type="button"
              variant="ghost"
              size="xs"
              class="h-auto min-h-6 min-w-6 max-w-full rounded border-0 px-1 py-0 text-xs font-normal text-muted-foreground hover:bg-muted/60 hover:text-foreground motion-safe:active:translate-y-0"
              @click="selectPage(a.id)"
            ><span class="truncate">{{ a.title }}</span></Button>
          </template>
          <ChevronRight class="size-3 shrink-0" />
          <span class="px-1 text-foreground">{{ page.title }}</span>
        </nav>

        <!-- шапка: общая для папки и статьи -->
        <div
          class="mb-1 flex shrink-0 flex-wrap items-start justify-between gap-x-3 gap-y-1.5"
          data-test="wiki-article-header"
        >
          <div class="flex min-w-0 flex-1 basis-56 items-start gap-2" data-test="wiki-article-title-wrap">
            <!-- Иконка статьи: клик открывает выбор эмодзи, цвета или картинки. -->
            <WikiIconPicker v-if="canEdit" class="mt-0.5 shrink-0" :page-id="page.id" :icon="page.icon" @change="setIcon">
              <WikiIconView :icon="page.icon" :kind="page.kind" :title="page.title" size="md" expanded />
            </WikiIconPicker>
            <WikiIconView v-else class="mt-0.5 shrink-0" :icon="page.icon" :kind="page.kind" :title="page.title" size="md" expanded />
            <input
              v-if="titleEditing"
              :ref="focusOnce"
              v-model="titleDraft"
              class="min-w-0 flex-1 rounded-md border border-primary bg-background px-2 py-0.5 text-xl font-semibold outline-none"
              :placeholder="page.kind === 'folder' ? t('Название папки') : t('Название страницы')"
              @keydown.enter.prevent="saveTitle"
              @keydown.esc.prevent="titleEditing = false"
              @blur="saveTitle"
            />
            <!-- Щелчок по заголовку — быстрый путь для мыши; с клавиатуры
                 переименовывают кнопкой «Переименовать» рядом, а заголовок
                 остаётся заголовком. -->
            <h2
              v-else
              class="min-w-0 flex-1 break-words text-xl font-semibold leading-snug"
              :class="canEdit && (page.kind === 'folder' || isEditing) ? 'cursor-text' : ''"
              :role="canEdit && (page.kind === 'folder' || isEditing) ? 'button' : undefined"
              :tabindex="canEdit && (page.kind === 'folder' || isEditing) ? 0 : undefined"
              :title="canEdit && (page.kind === 'folder' || isEditing) ? t('Нажмите, чтобы переименовать') : undefined"
              @keydown.enter.prevent="canEdit && (page.kind === 'folder' || isEditing) ? startTitleEdit() : undefined"
              @keydown.space.prevent="canEdit && (page.kind === 'folder' || isEditing) ? startTitleEdit() : undefined"
              @click="canEdit && (page.kind === 'folder' || isEditing) ? startTitleEdit() : undefined"
            >
              {{ page.title }}
            </h2>
          </div>
          <div class="flex max-w-full shrink-0 flex-wrap items-center gap-1" data-test="wiki-article-actions">
            <template v-if="page.kind === 'page'">
              <Button
                v-if="canEdit && !isEditing"
                type="button"
                size="sm"
                class="h-7 shrink-0 text-xs"
                data-test="wiki-edit-btn"
                @click="startEdit"
              >
                <Pencil class="size-3.5" /> {{ t('Редактировать') }} </Button>
              <template v-else-if="canEdit && isEditing">
                <Button
                  type="button"
                  size="sm"
                  class="h-7 shrink-0 text-xs"
                  data-test="wiki-save-btn"
                  :disabled="editorSaving"
                  @click="saveArticle"
                >
                  <Save class="size-3.5" /> {{ editorSaving ? t('Сохраняем…') : t('Сохранить') }}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  class="h-7 shrink-0 text-xs"
                  data-test="wiki-cancel-btn"
                  :disabled="editorSaving"
                  @click="cancelEdit"
                >
                  <X class="size-3.5" /> {{ t('Отмена') }} </Button>
              </template>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                :class="WIKI_HDR_BTN_CLASS"
                data-test="wiki-history-btn"
                :title="t('История версий страницы')"
                @click="historyOpen = true"
              >
                <History class="size-3.5" /> {{ t('История') }} </Button>
            </template>
            <Button type="button" variant="ghost" size="xs" :class="WIKI_HDR_BTN_CLASS" :title="t('Скопировать ссылку')" @click="copyPageLink">
              <Link2 class="size-3.5" /> {{ t('Ссылка') }} </Button>
            <DropdownMenu v-if="page.kind === 'page'">
              <DropdownMenuTrigger as-child>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  :class="WIKI_HDR_BTN_CLASS"
                  data-test="wiki-export-btn"
                  :title="t('Экспортировать статью')"
                  :aria-label="t('Экспортировать статью')"
                >
                  <Download class="size-3.5" aria-hidden="true" />
                  <span class="hidden xl:inline">{{ t('Экспорт') }}</span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" class="w-48">
                <DropdownMenuItem data-test="wiki-export-md" @select="exportArticle('md')">
                  <FileText class="size-3.5" aria-hidden="true" /> Markdown (.md)
                </DropdownMenuItem>
                <DropdownMenuItem data-test="wiki-export-html" @select="exportArticle('html')">
                  <FileText class="size-3.5" aria-hidden="true" /> HTML (.html)
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              :class="WIKI_HDR_BTN_CLASS"
              :title="page.isFavorite ? t('Убрать из избранного') : t('Добавить в избранное')"
              :aria-label="page.isFavorite ? t('Убрать из избранного') : t('Добавить в избранное')"
              @click="toggleFavorite(page)"
            >
              <Star class="size-3.5" :class="page.isFavorite ? 'fill-current text-status-warning-icon' : ''" />
              <span class="hidden xl:inline">{{ page.isFavorite ? t('В избранном') : t('В избранное') }}</span>
            </Button>
            <Button
              v-if="!isHelpdesk"
              type="button"
              variant="ghost"
              size="xs"
              :class="WIKI_HDR_BTN_CLASS"
              data-test="wiki-access-btn"
              :title="page.accessMode === 'restricted' ? t('Страницу видят только выбранные — посмотреть или изменить список') : t('Кто видит и правит страницу')"
              @click="openAccess(page)"
            >
              <Lock v-if="page.accessMode === 'restricted'" class="size-3.5" />
              {{ page.accessMode === 'restricted' ? t('Доступ: выбранные') : t('Доступ') }}
            </Button>
            <DropdownMenu v-if="hasOverflowActions">
              <DropdownMenuTrigger as-child>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  class="shrink-0 rounded-md border-0 text-muted-foreground hover:bg-muted hover:text-foreground"
                  data-test="wiki-more-actions"
                  :title="t('Ещё действия со страницей')"
                  :aria-label="t('Ещё действия со страницей')"
                >
                  <MoreHorizontal class="size-4" aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" class="w-56">
                <DropdownMenuItem
                  v-if="page.kind === 'page' && canManageContent"
                  data-test="wiki-action-subpage"
                  @select="createNode('page', page.id)"
                >
                  <Plus class="size-3.5" /> {{ t('Подстраница') }} </DropdownMenuItem>
                <DropdownMenuItem v-if="canEdit" data-test="wiki-action-rename" @select="startTitleEdit">
                  <Pencil class="size-3.5" /> {{ t('Переименовать') }} </DropdownMenuItem>
                <DropdownMenuItem v-if="canManageContent" data-test="wiki-action-duplicate" @select="duplicateNode(page)">
                  <Copy class="size-3.5" /> {{ t('Дублировать') }} </DropdownMenuItem>
                <DropdownMenuItem
                  v-if="canEdit"
                  data-test="wiki-action-template"
                  @select="toggleTemplateFlag(page)"
                >
                  <Sparkles class="size-3.5" />
                  {{ page.isTemplate ? t('Убрать из шаблонов') : t('Сделать шаблоном') }}
                </DropdownMenuItem>
                <DropdownMenuItem
                  v-if="isManager && !closedByAncestor"
                  data-test="wiki-action-admin-only"
                  @select="setAdminOnly(page, !page.adminOnly)"
                >
                  <component :is="page.adminOnly ? LockOpen : Lock" class="size-3.5" />
                  {{ page.adminOnly ? (isHelpdesk ? t('Открыть командам') : t('Открыть всем')) : t('Только администраторам') }}
                </DropdownMenuItem>
                <DropdownMenuSeparator v-if="canEdit" />
                <DropdownMenuItem v-if="canEdit" data-test="wiki-action-archive" @select="archiveNode(page, !page.archivedAt)">
                  <component :is="page.archivedAt ? ArchiveRestore : Archive" class="size-3.5" />
                  {{ page.archivedAt ? t('Из архива') : t('В архив') }}
                </DropdownMenuItem>
                <DropdownMenuItem
                  v-if="canEdit && page.canDelete !== false"
                  data-test="wiki-action-delete"
                  class="text-destructive focus:text-destructive"
                  @select="removeNode(page)"
                >
                  <Trash2 class="size-3.5" /> {{ t('Удалить') }} </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        <!-- Закрытая страница: кто её видит и почему (GitLab #134). -->
        <p
          v-if="page.restricted"
          class="mb-1 inline-flex shrink-0 items-center gap-1.5 self-start rounded-md bg-status-warning-bg px-2 py-1 text-xs text-status-warning-fg"
        >
          <Lock class="size-3.5" />
          {{ closedByAncestor ? t('Только администраторам — закрыта папкой выше') : t('Только администраторам — сотрудники её не видят') }}
        </p>

        <!-- Кто и когда (багрепорт №9), где лежит, живые блоки, актуальность и владелец (#309). -->
        <div class="mb-2 flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <span
            v-if="page.isTemplate"
            class="inline-flex items-center gap-1 rounded-full border border-primary/40 bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary"
            data-test="wiki-template-badge"
          >
            <Sparkles class="size-3" aria-hidden="true" /> {{ t('Шаблон') }} </span>
          <template v-if="page.kind === 'page' && !page.isTemplate">
            <span
              class="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium"
              :class="freshnessClass(page.freshnessStatus)"
              data-test="wiki-freshness-badge"
            >
              {{ freshnessLabel(page.freshnessStatus) }}
            </span>
            <span data-test="wiki-owner-label"> {{ t('Владелец:') }} <strong class="font-medium text-foreground">{{ page.ownerName ?? t('не назначен') }}</strong>
            </span>
            <span v-if="page.viewCount != null" class="inline-flex items-center gap-1" data-test="wiki-view-count">
              <Eye class="size-3.5 shrink-0" aria-hidden="true" /> {{ page.viewCount }}
            </span>
            <Button
              v-if="canEdit"
              type="button"
              variant="outline"
              size="xs"
              class="h-auto min-h-6 gap-1 rounded border-border bg-background px-2 py-0.5 text-xs font-normal text-foreground shadow-none hover:border-border hover:bg-muted disabled:opacity-50 [&_svg:not(.v5b-glass-icon)]:size-3.5"
              :disabled="freshnessBusy"
              data-test="wiki-verify-btn"
              @click="verifyCurrentPage"
            >
              <CheckCircle2 class="size-3.5 text-status-success-icon" aria-hidden="true" /> {{ t('Подтвердить актуальность') }} </Button>
            <Popover v-if="canEdit" v-model:open="ownershipPopoverOpen">
              <PopoverTrigger as-child>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  class="h-auto min-h-6 gap-1 rounded border-border bg-background px-2 py-0.5 text-xs font-normal text-muted-foreground shadow-none hover:border-border hover:bg-muted hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
                  data-test="wiki-ownership-btn"
                  @click="openOwnershipPopover"
                >
                  <UserCheck class="size-3.5" aria-hidden="true" /> {{ t('Владелец и срок') }} </Button>
              </PopoverTrigger>
              <PopoverContent align="start" class="w-72 space-y-2.5 p-3">
                <p class="text-xs font-medium text-foreground">{{ t('Владелец и пересмотр') }}</p>
                <div class="space-y-1 text-xs text-muted-foreground">
                  <label for="wiki-ownership-owner">{{ t('Владелец статьи') }}</label>
                  <DevSelect
                    id="wiki-ownership-owner"
                    v-model="ownershipOwnerDraft"
                    :options="ownerSelectOptions"
                    :disabled="freshnessBusy"
                    :aria-label="t('Владелец статьи')"
                    data-test="wiki-ownership-owner-select"
                    class="h-8 w-full border-control bg-background px-2 text-xs text-foreground shadow-none"
                  />
                </div>
                <div class="space-y-1 text-xs text-muted-foreground">
                  <label for="wiki-ownership-interval">{{ t('Период проверки') }}</label>
                  <DevSelect
                    id="wiki-ownership-interval"
                    v-model="ownershipIntervalDraft"
                    :options="REVIEW_INTERVAL_OPTIONS"
                    :disabled="freshnessBusy"
                    :aria-label="t('Период проверки актуальности')"
                    data-test="wiki-ownership-interval-select"
                    class="h-8 w-full border-control bg-background px-2 text-xs text-foreground shadow-none"
                  />
                </div>
                <div class="flex justify-end gap-1.5 pt-1">
                  <Button type="button" size="sm" variant="outline" class="h-7 text-xs" @click="ownershipPopoverOpen = false"> {{ t('Отмена') }} </Button>
                  <Button
                    type="button"
                    size="sm"
                    class="h-7 text-xs"
                    :disabled="freshnessBusy"
                    data-test="wiki-ownership-save"
                    @click="saveOwnership"
                  > {{ t('Сохранить') }} </Button>
                </div>
              </PopoverContent>
            </Popover>
          </template>
          <span>
            <template v-if="page.createdByName">{{ t('Создал(а)') }} {{ page.createdByName }} · </template>
            {{ wikiDate(page.createdAt) }}
            <template v-if="page.updatedAt !== page.createdAt"> {{ t('· обновлено') }} {{ wikiDate(page.updatedAt) }}<template v-if="page.updatedByName"> ({{ page.updatedByName }})</template>
            </template>
          </span>
          <div v-if="canManageContent" class="inline-flex items-center gap-1.5">
            <Folder class="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            <label for="wiki-parent-folder">{{ t('В папке:') }}</label>
            <DevSelect
              id="wiki-parent-folder"
              :model-value="page.parentId ?? null"
              :options="parentSelectOptions"
              :disabled="!canEdit"
              :aria-label="t('В папке')"
              data-test="wiki-parent-select"
              class="h-7 w-auto min-w-36 max-w-64 border-control bg-background px-2 text-xs text-foreground shadow-none"
              @update:model-value="onParentSelect"
            />
          </div>
          <Button
            v-if="!isHelpdesk && page.kind === 'page' && canEdit && isEditing"
            type="button"
            variant="ghost"
            size="xs"
            class="h-auto gap-1 rounded border-0 px-1 py-0.5 text-xs font-normal text-muted-foreground hover:bg-transparent hover:text-foreground active:bg-transparent [&_svg:not(.v5b-glass-icon)]:size-3.5"
            :title="t('Добавить в статью живое состояние доски')"
            @click="addBoardBlock"
          >
            <KanbanSquare class="size-3.5" /> {{ t('Состояние доски') }} </Button>
        </div>

        <!-- папка: кнопки создания и содержимое -->
        <div v-if="page.kind === 'folder'" class="min-h-0 flex-1 overflow-y-auto">
          <div v-if="canManageContent" class="mb-3 flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="xs" :class="WIKI_ADD_BTN_CLASS" @click="createNode('page', page.id)">
              <FilePlus class="size-3.5" /> {{ t('Страница') }} </Button>
            <Button type="button" variant="outline" size="xs" :class="WIKI_ADD_BTN_CLASS" @click="createNode('folder', page.id)">
              <FolderPlus class="size-3.5" /> {{ t('Папка') }} </Button>
            <Button type="button" variant="outline" size="xs" :class="WIKI_ADD_BTN_CLASS" data-test="wiki-folder-from-template-btn" @click="openTemplatesDialog(page.id)">
              <Sparkles class="size-3.5" /> {{ t('Из шаблона') }} </Button>
          </div>
          <DevWikiChildren
            :pages="pages"
            :parent-id="page.id"
            :empty="canManageContent ? t('Папка пуста — добавьте страницу или вложенную папку.') : t('В папке пока нет доступных статей.')"
            @open="selectPage"
          />
        </div>

        <!-- статья: подстраницы, блоки досок и редактор страницы -->
        <template v-else>
          <div v-if="children.length" class="mb-2 flex shrink-0 flex-wrap items-center gap-1 text-xs">
            <span class="text-muted-foreground">{{ t('Подстраницы:') }}</span>
            <Button
              v-for="c in children"
              :key="c.id"
              type="button"
              variant="outline"
              size="xs"
              class="h-auto max-w-full gap-1 rounded-full border-border bg-transparent px-2 py-0.5 text-xs font-normal text-foreground shadow-none hover:border-border hover:bg-muted motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-3"
              @click="selectPage(c.id)"
            >
              <component :is="c.kind === 'folder' ? FolderOpen : FileText" class="size-3" />
              <span class="truncate">{{ c.title }}</span>
            </Button>
          </div>

          <div v-if="!isHelpdesk && boardBlocks.length" class="mb-2 max-h-[40vh] shrink-0 space-y-2 overflow-y-auto">
            <div v-for="(b, i) in boardBlocks" :key="`${b.boardId}-${i}`" class="rounded-lg border border-border p-2">
              <div class="mb-1.5 flex flex-wrap items-center gap-2 text-xs">
                <span class="font-medium uppercase tracking-wide text-muted-foreground">{{ t('Доска') }}</span>
                <DevSelect
                  :model-value="b.boardId"
                  :options="boardBlockSelectOptions"
                  :disabled="!canEdit || !isEditing"
                  :aria-label="t('Доска блока')"
                  class="h-7 w-auto max-w-64 border-control bg-background px-2 text-xs text-foreground shadow-none"
                  @update:model-value="(val) => updateBoardBlock(i, { boardId: val })"
                />
                <DevSelect
                  :model-value="b.view"
                  :options="BOARD_VIEW_OPTIONS"
                  :disabled="!canEdit || !isEditing"
                  :aria-label="t('Вид блока доски')"
                  class="h-7 w-auto border-control bg-background px-2 text-xs text-foreground shadow-none"
                  @update:model-value="(val) => updateBoardBlock(i, { view: val })"
                />
                <span class="text-muted-foreground">{{ t('считается при каждом открытии') }}</span>
                <Button
                  v-if="canEdit && isEditing"
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  class="ml-auto size-6 rounded-sm border-0 text-muted-foreground hover:bg-[var(--v5b-destructive-soft-bg)] hover:text-[var(--v5b-destructive-soft-fg)] [&_svg:not(.v5b-glass-icon)]:size-3.5"
                  :title="t('Убрать блок')"
                  :aria-label="t('Убрать блок доски')"
                  @click="removeBoardBlock(i)"
                >
                  <X class="size-3.5" aria-hidden="true" />
                </Button>
              </div>
              <DevWikiBoardBlock :block="b" @open-record="(id) => emit('open-record', id)" />
            </div>
          </div>

          <div class="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-hidden xl:flex-row">
            <div ref="articleBodyEl" class="flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-hidden">
              <div class="min-h-0 min-w-0 flex-1 overflow-hidden rounded-lg border border-border" data-test="wiki-article-editor">
                <RecordPageEditor
                  v-if="pageSource"
                  ref="editorRef"
                  :source="pageSource"
                  :readonly="!canEdit || !isEditing"
                  :manual-save="true"
                  :show-file-picker="isHelpdesk"
                  :users="users"
                  :resolve-wiki-link="resolveWikiLink"
                  @open-wiki-page="selectPage"
                  @open-record="(id) => emit('open-record', id)"
                  @saved="onEditorSaved"
                  @dirty-change="(d) => (editorDirty = d)"
                />
              </div>
              <!-- Обратная связь «Помогло» / «Устарело», «Ознакомлен» и наборы новичка (#438, #439) -->
              <KbArticleFooterBar
                :page-id="page.id"
                :page-title="page.title"
                :space="props.space"
                :users="users"
                :pages="livePages"
                @open-page="openBacklink"
              />
              <!-- комментарии читателей: править страницу может не каждый, сказать автору — каждый (жучок №238) -->
              <WikiComments :page-id="page.id" />
            </div>
            <!-- Правая колонка «На странице» (оглавление) + «Сюда ссылаются» (GitLab #398, #306) -->
            <DevWikiRightRail
              v-if="!isHelpdesk && articleHeadings.length > 0"
              :headings="articleHeadings"
              :active-heading-id="activeHeadingId"
              :page-id="page.id"
              :space="props.space"
              @jump-heading="jumpToArticleHeading"
              @open-backlink="openBacklink"
              @open-release="(bid) => emit('open-release', bid)"
              @open-version="(pid) => emit('open-version', pid)"
              @open-record="(id) => emit('open-record', id)"
            />
            <WikiBacklinks v-else :page-id="page.id" :space="props.space" @open="openBacklink" />
          </div>
        </template>
      </template>
    </div>

    <WikiAccessDialog
      v-model:open="accessOpen" :page-id="accessFor?.id ?? null" :page-title="accessFor?.title ?? ''"
      :is-folder="accessFor?.isFolder === true" @saved="onAccessSaved"
    />

    <WikiRevisionsDialog
      v-model:open="historyOpen"
      :page-id="page?.kind === 'page' ? page.id : null"
      :page-title="page?.title ?? ''"
      :can-edit="canEdit"
      @restored="onRevisionRestored"
    />

    <DevWikiTemplatesDialog
      v-model:open="templatesDialogOpen"
      :space="props.space"
      :parent-options="createParentSelectOptions"
      :default-parent-id="templatesParentId"
      :project-id="effectiveProjectId"
      :pages="livePages"
      @created="onCreatedFromTemplate"
    />

    <Dialog v-model:open="createOpen">
      <DialogContent class="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{{ createDraft?.kind === 'folder' ? t('Новая папка') : t('Новая страница') }}</DialogTitle>
          <DialogDescription data-test="wiki-create-where">{{ t('Появится') }} {{ createWhere }}{{ t('. Без названия ничего не создаётся.') }}</DialogDescription>
        </DialogHeader>
        <form v-if="createDraft" class="flex flex-col gap-3" @submit.prevent="confirmCreate">
          <Input
            v-model="createDraft.title"
            maxlength="200"
            :placeholder="createDraft.kind === 'folder' ? t('Название папки') : t('Название страницы')"
            :aria-label="createDraft.kind === 'folder' ? t('Название папки') : t('Название страницы')"
            autofocus
          />
          <div class="flex flex-col gap-1 text-xs text-muted-foreground">
            <label for="wiki-create-parent-select" class="inline-flex items-center gap-1">
              <Folder class="size-3.5 shrink-0" aria-hidden="true" />
              <span>{{ t('Раздел / папка') }}</span>
            </label>
            <DevSelect
              id="wiki-create-parent-select"
              v-model="createDraft.parentId"
              :options="createParentSelectOptions"
              :disabled="creating"
              :aria-label="t('Раздел / папка')"
              data-test="wiki-create-parent"
              class="h-9 w-full border-control bg-background px-2.5 text-sm text-foreground shadow-none"
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" :disabled="creating" @click="createDraft = null">{{ t('Отмена') }}</Button>
            <Button type="submit" :disabled="creating || !createDraft.title.trim()">{{ creating ? t('Создаём…') : t('Создать') }}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  </div>
</template>
