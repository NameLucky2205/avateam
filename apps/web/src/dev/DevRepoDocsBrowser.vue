<script setup lang="ts">
// Браузер документации из репозитория внутри вики проекта (GitLab #435):
// дерево папок только для чтения, отрендеренный Markdown, бейдж источника,
// прямая ссылка на файл в GitLab и кнопка «Синхронизировать» для администраторов.
import { computed, ref, watch } from 'vue';
import {
  api,
  type ProjectRepoDocsResult,
  type RepoDocFileDetail,
  type RepoDocMount,
} from '../api';
import { confirmAction } from '@/lib/action-help';
import {
  AlertTriangle, BookOpen, ExternalLink, FolderTree, GitBranch, Loader2, Lock, Plus, RefreshCw, Trash2,
} from '@/components/icons';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { toast } from '@/components/ui/sonner';
import DevRepoDocsTreeNode from './DevRepoDocsTreeNode.vue';
import DevTag from './DevTag.vue';
import { renderRepoMarkdown } from './repo-docs-markdown';
import { t, intlLocale } from '@/i18n';

const props = defineProps<{
  projectId: number;
  projectName?: string | null;
  initialFileId?: number | null;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'mounts-changed', data: ProjectRepoDocsResult): void;
}>();

const data = ref<ProjectRepoDocsResult | null>(null);
const loading = ref(false);
const error = ref('');

const activeMountId = ref<number | null>(null);
const selectedFileId = ref<number | null>(props.initialFileId ?? null);
const file = ref<RepoDocFileDetail | null>(null);
const fileLoading = ref(false);
const fileError = ref('');

const syncingId = ref<number | null>(null);
const mountDialogOpen = ref(false);
const repoUrlDraft = ref('');
const branchDraft = ref('main');
const docsPathDraft = ref('docs');
const creatingMount = ref(false);

let listSeq = 0;
let fileSeq = 0;

const mounts = computed<RepoDocMount[]>(() => data.value?.mounts ?? []);
const canManage = computed(() => data.value?.canManage === true);
const activeMount = computed<RepoDocMount | null>(() =>
  mounts.value.find((m) => m.id === activeMountId.value) ?? mounts.value[0] ?? null,
);
const renderedHtml = computed(() => (file.value ? renderRepoMarkdown(file.value.contentMd) : ''));

function fmtSyncTime(iso: string | null): string {
  if (!iso) return t('ещё не синхронизировано');
  try {
    return new Date(iso).toLocaleString(intlLocale(), {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

async function openFile(fileId: number): Promise<void> {
  if (!api.devRepoDocs?.getFile) return;
  const seq = ++fileSeq;
  selectedFileId.value = fileId;
  fileLoading.value = true;
  fileError.value = '';
  try {
    const res = await api.devRepoDocs.getFile(fileId);
    if (seq !== fileSeq) return;
    file.value = res;
    activeMountId.value = res.mountId;
  } catch (e) {
    if (seq === fileSeq) {
      file.value = null;
      fileError.value = e instanceof Error ? e.message : t('Не удалось открыть документ');
    }
  } finally {
    if (seq === fileSeq) fileLoading.value = false;
  }
}

async function loadProjectMounts(): Promise<void> {
  if (!api.devRepoDocs?.listProject) return;
  const seq = ++listSeq;
  loading.value = true;
  error.value = '';
  try {
    const res = await api.devRepoDocs.listProject(props.projectId);
    if (seq !== listSeq) return;
    data.value = res;
    emit('mounts-changed', res);
    if (res.mounts.length === 0) {
      activeMountId.value = null;
      selectedFileId.value = null;
      file.value = null;
      return;
    }
    const preferredFileId = props.initialFileId ?? selectedFileId.value;
    const allFiles = res.mounts.flatMap((m) => m.files);
    if (preferredFileId != null && allFiles.some((f) => f.id === preferredFileId)) {
      await openFile(preferredFileId);
    } else {
      const targetMount = res.mounts.find((m) => m.id === activeMountId.value) ?? res.mounts[0]!;
      activeMountId.value = targetMount.id;
      const firstFile = targetMount.files[0];
      if (firstFile) await openFile(firstFile.id);
      else {
        selectedFileId.value = null;
        file.value = null;
      }
    }
  } catch (e) {
    if (seq === listSeq) {
      error.value = e instanceof Error ? e.message : t('Не удалось загрузить документацию репозитория');
    }
  } finally {
    if (seq === listSeq) loading.value = false;
  }
}

watch(() => props.projectId, () => {
  activeMountId.value = null;
  selectedFileId.value = props.initialFileId ?? null;
  file.value = null;
  void loadProjectMounts();
}, { immediate: true });

watch(() => props.initialFileId, (id) => {
  if (id != null && id !== selectedFileId.value) void openFile(id);
});

async function selectMount(mount: RepoDocMount): Promise<void> {
  activeMountId.value = mount.id;
  const firstFile = mount.files[0];
  if (firstFile) await openFile(firstFile.id);
  else {
    selectedFileId.value = null;
    file.value = null;
  }
}

async function syncMount(mount: RepoDocMount): Promise<void> {
  if (!api.devRepoDocs?.syncMount || syncingId.value != null) return;
  syncingId.value = mount.id;
  try {
    const res = await api.devRepoDocs.syncMount(mount.id);
    toast.success(t('Синхронизировано документов: {v0}', { v0: res.syncedCount }));
    await loadProjectMounts();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось синхронизировать документацию'));
  } finally {
    syncingId.value = null;
  }
}

async function createMount(): Promise<void> {
  if (!api.devRepoDocs?.createMount || creatingMount.value) return;
  const repoUrl = repoUrlDraft.value.trim();
  if (!repoUrl) return;
  creatingMount.value = true;
  try {
    const res = await api.devRepoDocs.createMount({
      projectId: props.projectId,
      repoUrl,
      branch: branchDraft.value.trim() || 'main',
      docsPath: docsPathDraft.value.trim() || 'docs',
      syncNow: true,
    });
    mountDialogOpen.value = false;
    repoUrlDraft.value = '';
    branchDraft.value = 'main';
    docsPathDraft.value = 'docs';
    activeMountId.value = res.mount.id;
    if (res.syncError) {
      toast.warning(t('Папка подключена, но синхронизация не прошла: {v0}', { v0: res.syncError }));
    } else {
      toast.success(t('Папка подключена (файлов: {v0})', { v0: res.sync?.syncedCount ?? res.mount.fileCount }));
    }
    await loadProjectMounts();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось подключить папку репозитория'));
  } finally {
    creatingMount.value = false;
  }
}

async function removeMount(mount: RepoDocMount): Promise<void> {
  if (!api.devRepoDocs?.deleteMount) return;
  const ok = await confirmAction(t('Отключить папку «{v0}» ({v1}) из вики проекта?', { v0: mount.docsPath, v1: mount.branch }), {
    effect: t('Синхронизированная копия исчезнет из вики. Исходные файлы в Git-репозитории не затрагиваются.'),
    scope: t('Только подключение этой папки в текущем проекте.'),
    undo: t('Папку можно подключить заново в любой момент.'),
  });
  if (!ok) return;
  try {
    await api.devRepoDocs.deleteMount(mount.id);
    toast.success(t('Подключение документации удалено'));
    await loadProjectMounts();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось отключить папку'));
  }
}
</script>

<template>
  <section
    class="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-hidden"
    :aria-label="t('Документация из репозитория')"
    data-test="repo-docs-browser"
  >
    <header class="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border pb-2.5">
      <div class="flex min-w-0 flex-wrap items-center gap-2">
        <FolderTree class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <h2 class="truncate text-base font-semibold"> {{ t('Документация из репозитория') }}<template v-if="projectName"> · {{ projectName }}</template>
        </h2>
        <DevTag small tone="info" data-test="repo-docs-readonly-badge">
          <Lock class="mr-1 inline size-3" aria-hidden="true" /> {{ t('Только чтение · Источник: репозиторий') }} </DevTag>
      </div>
      <div class="flex flex-wrap items-center gap-1.5">
        <Button
          v-if="canManage && activeMount"
          size="sm"
          variant="outline"
          class="h-7 text-xs"
          :disabled="syncingId === activeMount.id"
          data-test="repo-docs-sync-btn"
          @click="syncMount(activeMount)"
        >
          <RefreshCw class="size-3.5" :class="syncingId === activeMount.id ? 'animate-spin' : ''" aria-hidden="true" />
          {{ syncingId === activeMount.id ? t('Синхронизация…') : t('Синхронизировать') }}
        </Button>
        <Button
          v-if="canManage"
          size="sm"
          variant="outline"
          class="h-7 text-xs"
          data-test="repo-docs-mount-btn"
          @click="mountDialogOpen = true"
        >
          <Plus class="size-3.5" aria-hidden="true" /> {{ t('Подключить папку') }} </Button>
        <Button size="sm" variant="ghost" class="h-7 text-xs" data-test="repo-docs-close-btn" @click="emit('close')">
          <BookOpen class="size-3.5" aria-hidden="true" /> {{ t('К вики') }} </Button>
      </div>
    </header>

    <div v-if="loading && !data" class="flex items-center gap-2 p-6 text-sm text-muted-foreground">
      <Loader2 class="size-4 animate-spin" aria-hidden="true" /> {{ t('Загружаем документацию репозитория…') }} </div>

    <div v-else-if="error" role="alert" class="flex items-center gap-3 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
      <AlertTriangle class="size-4 shrink-0" aria-hidden="true" />
      <span class="min-w-0 flex-1">{{ error }}</span>
      <Button size="sm" variant="outline" class="h-7 text-xs" @click="loadProjectMounts">{{ t('Повторить') }}</Button>
    </div>

    <div v-else-if="mounts.length === 0" class="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground" data-test="repo-docs-empty">
      <p class="font-medium text-foreground">{{ t('Папка документации репозитория пока не подключена') }}</p>
      <p class="mt-1 text-xs"> {{ t('Подключите папку вроде') }} <code class="rounded bg-muted px-1 py-0.5">docs</code> {{ t('из GitLab, чтобы команда читала актуальный Markdown прямо в вики проекта.') }} </p>
      <Button v-if="canManage" size="sm" variant="outline" class="mt-3 text-xs" @click="mountDialogOpen = true">
        <Plus class="size-3.5" aria-hidden="true" /> {{ t('Подключить папку репозитория') }} </Button>
    </div>

    <template v-else-if="activeMount">
      <!-- Переключатель подключённых папок -->
      <div class="flex shrink-0 flex-wrap items-center gap-2 text-xs">
        <Button
          v-for="m in mounts"
          :key="m.id"
          type="button"
          variant="outline"
          size="xs"
          class="h-auto min-h-7 gap-1.5 rounded-md px-2.5 py-1 text-xs shadow-none motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-3.5"
          :class="activeMount.id === m.id
            ? 'border-primary bg-primary/10 font-medium text-primary hover:border-primary hover:bg-primary/15'
            : 'border-control bg-background font-normal text-foreground hover:bg-muted'"
          @click="selectMount(m)"
        >
          <GitBranch class="size-3.5 shrink-0" aria-hidden="true" />
          <span>{{ m.docsPath }}</span>
          <span class="text-muted-foreground">({{ m.branch }})</span>
        </Button>
        <span class="flex-1"></span>
        <span class="text-xs text-muted-foreground"> {{ t('Обновлено:') }} {{ fmtSyncTime(activeMount.lastSyncedAt) }}
          <template v-if="activeMount.lastSyncedSha"> · {{ activeMount.lastSyncedSha.slice(0, 8) }}</template>
        </span>
        <Button
          v-if="canManage"
          type="button"
          variant="ghost"
          size="icon-xs"
          class="rounded border-0 text-muted-foreground hover:bg-muted hover:text-destructive [&_svg:not(.v5b-glass-icon)]:size-3.5"
          :title="t('Отключить папку')"
          :aria-label="t('Отключить папку документации')"
          data-test="repo-docs-delete-mount-btn"
          @click="removeMount(activeMount)"
        >
          <Trash2 class="size-3.5" aria-hidden="true" />
        </Button>
      </div>

      <div class="grid min-h-0 flex-1 gap-4 overflow-hidden md:grid-cols-[15rem_minmax(0,1fr)]">
        <!-- Левое дерево файлов только для чтения -->
        <aside class="min-h-0 overflow-y-auto rounded-lg border border-border bg-card p-2" :aria-label="t('Файлы документации репозитория')" data-test="repo-docs-tree">
          <p v-if="activeMount.tree.length === 0" class="px-2 py-4 text-center text-xs text-muted-foreground"> {{ t('Файлы Markdown не найдены. Нажмите «Синхронизировать».') }} </p>
          <DevRepoDocsTreeNode
            v-else
            :nodes="activeMount.tree"
            :selected-file-id="selectedFileId"
            @select="openFile"
          />
        </aside>

        <!-- Правая область чтения Markdown -->
        <article class="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-border bg-card" data-test="repo-docs-content">
          <div v-if="fileLoading" class="flex items-center gap-2 p-6 text-sm text-muted-foreground">
            <Loader2 class="size-4 animate-spin" aria-hidden="true" /> {{ t('Открываем документ…') }} </div>
          <div v-else-if="fileError" role="alert" class="p-4 text-xs text-destructive">{{ fileError }}</div>
          <div v-else-if="!file" class="p-6 text-center text-xs text-muted-foreground"> {{ t('Выберите документ в дереве слева.') }} </div>
          <template v-else>
            <div class="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/30 px-4 py-2.5">
              <div class="min-w-0 flex-1">
                <h3 class="truncate text-base font-semibold">{{ file.title }}</h3>
                <p class="truncate text-xs text-muted-foreground">
                  {{ file.filePath }} {{ t('· ветка') }} {{ file.branch }}
                  <template v-if="file.commitSha"> · {{ file.commitSha.slice(0, 8) }}</template>
                </p>
              </div>
              <a
                :href="file.blobUrl"
                target="_blank"
                rel="noopener noreferrer"
                class="inline-flex min-h-7 shrink-0 items-center gap-1.5 rounded-md border border-control bg-background px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:border-primary hover:text-primary focus-visible:focus-ring"
                data-test="repo-docs-source-link"
              >
                <ExternalLink class="size-3.5" aria-hidden="true" /> {{ t('Открыть в GitLab') }} </a>
            </div>
            <div class="min-h-0 flex-1 overflow-y-auto px-5 py-4 text-sm text-foreground">
              <!-- eslint-disable-next-line vue/no-v-html -- Очищено DOMPurify в renderRepoMarkdown -->
              <div class="max-w-3xl break-words" data-test="repo-docs-markdown" v-html="renderedHtml"></div>
              <p class="mt-6 border-t border-border pt-3 text-xs text-muted-foreground"> {{ t('Только чтение · источник истины — репозиторий. Вносите правки в файле') }} <a :href="file.blobUrl" target="_blank" rel="noopener noreferrer" class="text-primary hover:underline">{{ file.filePath }}</a>.
              </p>
            </div>
          </template>
        </article>
      </div>
    </template>

    <!-- Диалог подключения папки репозитория -->
    <Dialog v-model:open="mountDialogOpen">
      <DialogContent class="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{{ t('Подключить документацию из репозитория') }}</DialogTitle>
          <DialogDescription> {{ t('Укажите GitLab-репозиторий, ветку и папку с Markdown-файлами. Содержимое будет отображаться в вики только для чтения.') }} </DialogDescription>
        </DialogHeader>
        <form class="space-y-3 text-xs" @submit.prevent="createMount">
          <div class="space-y-1">
            <label class="block font-medium" for="repo-docs-url">{{ t('URL репозитория GitLab') }}</label>
            <Input
              id="repo-docs-url"
              v-model="repoUrlDraft"
              type="url"
              required
              placeholder="https://gitlab.example.com/group/project"
              class="h-8 text-xs"
              data-test="repo-docs-url-input"
            />
          </div>
          <div class="grid grid-cols-2 gap-2">
            <div class="space-y-1">
              <label class="block font-medium" for="repo-docs-branch">{{ t('Ветка') }}</label>
              <Input
                id="repo-docs-branch"
                v-model="branchDraft"
                type="text"
                placeholder="main"
                class="h-8 text-xs"
                data-test="repo-docs-branch-input"
              />
            </div>
            <div class="space-y-1">
              <label class="block font-medium" for="repo-docs-path">{{ t('Папка') }}</label>
              <Input
                id="repo-docs-path"
                v-model="docsPathDraft"
                type="text"
                placeholder="docs"
                class="h-8 text-xs"
                data-test="repo-docs-path-input"
              />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" size="sm" variant="ghost" :disabled="creatingMount" @click="mountDialogOpen = false"> {{ t('Отмена') }} </Button>
            <Button type="submit" size="sm" :disabled="creatingMount || !repoUrlDraft.trim()" data-test="repo-docs-submit-mount">
              {{ creatingMount ? t('Подключаем…') : t('Подключить и синхронизировать') }}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  </section>
</template>
