<script setup lang="ts">
// Диалог создания статьи из шаблона вики (GitLab #309).
import { computed, ref, watch } from 'vue';
import { api, type WikiPageMeta, type WikiSpace, type WikiTemplateItem } from '../api';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { toast } from '@/components/ui/sonner';
import {
  CopyPlus,
  FileText,
  Folder,
  FolderOpen,
  Loader2,
  Search,
  Sparkles,
} from '@/components/icons';
import DevSelect from './DevSelect.vue';
import WikiIconView from './WikiIconView.vue';
import { t as tr } from '@/i18n';

const props = withDefaults(defineProps<{
  open: boolean;
  space?: WikiSpace;
  parentOptions: ReadonlyArray<{ value: number | null; label: string }>;
  defaultParentId: number | null;
  projectId?: number | null;
}>(), {
  space: 'wiki',
  projectId: null,
});

const emit = defineEmits<{
  (e: 'update:open', open: boolean): void;
  (e: 'created', page: WikiPageMeta): void;
}>();

const templates = ref<WikiTemplateItem[]>([]);
const loading = ref(false);
const error = ref('');
const search = ref('');
const selectedId = ref<number | null>(null);
const titleDraft = ref('');
const parentId = ref<number | null>(null);
const submitting = ref(false);

const dialogOpen = computed({
  get: () => props.open,
  set: (v: boolean) => {
    if (!submitting.value) emit('update:open', v);
  },
});

const filteredTemplates = computed(() => {
  const q = search.value.trim().toLowerCase();
  if (!q) return templates.value;
  return templates.value.filter(
    (t) => t.title.toLowerCase().includes(q) || t.excerpt.toLowerCase().includes(q),
  );
});

const selectedTemplate = computed(() =>
  templates.value.find((t) => t.id === selectedId.value) ?? null,
);

function selectTemplate(tpl: WikiTemplateItem): void {
  selectedId.value = tpl.id;
  if (!titleDraft.value.trim() || templates.value.some((t) => t.title === titleDraft.value.trim())) {
    titleDraft.value = tpl.title;
  }
}

async function loadTemplates(): Promise<void> {
  if (!api.boards?.wikiTemplates) {
    templates.value = [];
    return;
  }
  loading.value = true;
  error.value = '';
  try {
    const list = await api.boards.wikiTemplates(props.space);
    templates.value = list;
    if (list.length > 0 && !list.some((t) => t.id === selectedId.value)) {
      selectTemplate(list[0]!);
    } else if (list.length === 0) {
      selectedId.value = null;
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : tr('Не удалось загрузить шаблоны');
  } finally {
    loading.value = false;
  }
}

watch(
  () => props.open,
  (isOpen) => {
    if (!isOpen) return;
    search.value = '';
    titleDraft.value = '';
    selectedId.value = null;
    parentId.value = props.defaultParentId;
    void loadTemplates();
  },
);

async function submit(): Promise<void> {
  if (!selectedId.value || submitting.value || !api.boards?.createWikiFromTemplate) return;
  const title = titleDraft.value.trim();
  if (!title) return;
  submitting.value = true;
  try {
    const created = await api.boards.createWikiFromTemplate({
      templateId: selectedId.value,
      title,
      parentId: parentId.value,
      ...(props.projectId != null ? { projectId: props.projectId } : {}),
    });
    toast.success(tr('Создано из шаблона: «{v0}»', { v0: created.title }));
    emit('created', created);
    emit('update:open', false);
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось создать страницу из шаблона'));
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <Dialog v-model:open="dialogOpen">
    <DialogContent class="sm:max-w-lg" data-test="wiki-templates-dialog">
      <DialogHeader>
        <DialogTitle class="flex items-center gap-2">
          <Sparkles class="size-4 text-primary" aria-hidden="true" /> {{ tr('Создать из шаблона') }} </DialogTitle>
        <DialogDescription> {{ tr('Выберите шаблон вики — содержимое и вложенные страницы скопируются в новую статью.') }} </DialogDescription>
      </DialogHeader>

      <form class="flex flex-col gap-3" @submit.prevent="submit">
        <div class="relative">
          <Search
            class="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            v-model="search"
            type="search"
            :placeholder="tr('Найти шаблон…')"
            :aria-label="tr('Поиск шаблонов')"
            class="pl-8"
            data-test="wiki-templates-search"
          />
        </div>

        <div
          v-if="loading"
          class="flex items-center gap-2 rounded-md border border-border bg-muted/30 px-3 py-6 text-xs text-muted-foreground"
        >
          <Loader2 class="size-4 animate-spin" aria-hidden="true" /> {{ tr('Загружаем шаблоны…') }} </div>

        <div
          v-else-if="error"
          role="alert"
          class="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
        >
          {{ error }}
        </div>

        <div
          v-else-if="!filteredTemplates.length"
          class="rounded-md border border-dashed border-border bg-muted/20 px-3 py-6 text-center text-xs text-muted-foreground"
          data-test="wiki-templates-empty"
        >
          <template v-if="templates.length === 0"> {{ tr('Шаблонов пока нет. Откройте любую статью и выберите «Сделать шаблоном» в меню действий.') }} </template>
          <template v-else> {{ tr('По запросу «') }}{{ search }}{{ tr('» шаблоны не найдены.') }} </template>
        </div>

        <ul
          v-else
          class="max-h-56 space-y-1 overflow-y-auto rounded-md border border-border bg-card p-1"
          role="listbox"
          :aria-label="tr('Список шаблонов вики')"
          data-test="wiki-templates-list"
        >
          <li v-for="tpl in filteredTemplates" :key="tpl.id">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              role="option"
              :aria-selected="selectedId === tpl.id"
              :data-test="`wiki-template-item-${tpl.id}`"
              class="h-auto min-h-9 w-full min-w-0 max-w-full items-start justify-start gap-2 rounded-md border-0 px-2.5 py-2 text-left text-xs font-normal focus-visible:focus-ring-inset motion-safe:active:translate-y-0"
              :class="selectedId === tpl.id
                ? 'bg-primary/10 text-foreground ring-1 ring-primary/40 hover:bg-primary/15'
                : 'text-foreground hover:bg-muted'"
              @click="selectTemplate(tpl)"
            >
              <WikiIconView
                v-if="tpl.icon"
                :icon="tpl.icon"
                :kind="tpl.kind"
                :title="tpl.title"
                size="sm"
                class="mt-0.5 shrink-0"
              />
              <component
                :is="tpl.kind === 'folder' ? FolderOpen : FileText"
                v-else
                class="mt-0.5 size-4 shrink-0 text-muted-foreground"
                aria-hidden="true"
              />
              <span class="min-w-0 flex-1">
                <span class="flex items-center gap-1.5 font-medium">
                  <span class="truncate">{{ tpl.title }}</span>
                  <span
                    v-if="tpl.childCount > 0"
                    class="shrink-0 rounded-full border border-border bg-muted px-1.5 py-0.5 text-xs font-normal text-muted-foreground"
                  >
                    +{{ tpl.childCount }} {{ tr('подстр.') }} </span>
                </span>
                <span v-if="tpl.excerpt" class="mt-0.5 block truncate text-xs text-muted-foreground">
                  {{ tpl.excerpt }}
                </span>
              </span>
            </Button>
          </li>
        </ul>

        <div v-if="selectedTemplate" class="space-y-2.5 border-t border-border pt-2.5">
          <div class="flex flex-col gap-1 text-xs text-muted-foreground">
            <label for="wiki-template-title-input">{{ tr('Название новой страницы') }}</label>
            <Input
              id="wiki-template-title-input"
              v-model="titleDraft"
              maxlength="200"
              :placeholder="tr('Название новой статьи')"
              :aria-label="tr('Название новой статьи')"
              data-test="wiki-template-title-input"
              :disabled="submitting"
            />
          </div>

          <div class="flex flex-col gap-1 text-xs text-muted-foreground">
            <label for="wiki-template-parent-select" class="inline-flex items-center gap-1">
              <Folder class="size-3.5 shrink-0" aria-hidden="true" />
              <span>{{ tr('Раздел / папка') }}</span>
            </label>
            <DevSelect
              id="wiki-template-parent-select"
              v-model="parentId"
              :options="parentOptions"
              :disabled="submitting"
              :aria-label="tr('Раздел или папка для новой статьи')"
              data-test="wiki-template-parent"
              class="h-9 w-full border-control bg-background px-2.5 text-xs text-foreground shadow-none"
            />
          </div>
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" :disabled="submitting" @click="dialogOpen = false"> {{ tr('Отмена') }} </Button>
          <Button
            type="submit"
            :disabled="submitting || !selectedId || !titleDraft.trim()"
            data-test="wiki-template-submit"
          >
            <CopyPlus class="size-3.5" aria-hidden="true" />
            {{ submitting ? tr('Создаём…') : tr('Создать из шаблона') }}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
</template>
