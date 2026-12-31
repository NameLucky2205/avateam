<script setup lang="ts">
// Диалог создания статьи из шаблона вики (GitLab #309).
import { computed, ref, watch } from 'vue';
import { api, type WikiPageMeta, type WikiSpace, type WikiTemplateItem } from '../api';
import { Banner } from '@/components/ui/banner';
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
  Lock,
  Search,
  Sparkles,
} from '@/components/icons';
import DevSelect from './DevSelect.vue';
import WikiIconView from './WikiIconView.vue';
import { t as tr } from '@/i18n';

type WikiTemplateItemView = WikiTemplateItem & {
  restricted?: boolean;
  listed?: boolean;
  projectRestricted?: boolean;
  projectTitle?: string | null;
};

const props = withDefaults(defineProps<{
  open: boolean;
  space?: WikiSpace;
  parentOptions: ReadonlyArray<{ value: number | null; label: string }>;
  defaultParentId: number | null;
  projectId?: number | null;
  pages?: ReadonlyArray<WikiPageMeta>;
}>(), {
  space: 'wiki',
  projectId: null,
  pages: () => [],
});

const emit = defineEmits<{
  (e: 'update:open', open: boolean): void;
  (e: 'created', page: WikiPageMeta): void;
}>();

const templates = ref<WikiTemplateItemView[]>([]);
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

const pageById = computed(() => {
  const map = new Map<number, WikiPageMeta>();
  for (const p of props.pages) map.set(p.id, p);
  return map;
});

function effectivePageProjectId(pageId: number | null): number | null {
  let cur = pageId;
  const seen = new Set<number>();
  while (cur != null && !seen.has(cur)) {
    seen.add(cur);
    const node = pageById.value.get(cur);
    if (!node) return null;
    if (node.projectId != null) return node.projectId;
    cur = node.parentId ?? null;
  }
  return null;
}

function isTemplateRestricted(tpl: WikiTemplateItemView): boolean {
  return tpl.restricted === true || pageById.value.get(tpl.id)?.restricted === true;
}

function isTemplateListed(tpl: WikiTemplateItemView): boolean {
  return tpl.listed === true || pageById.value.get(tpl.id)?.accessMode === 'restricted';
}

function templateProjectId(tpl: WikiTemplateItemView): number | null {
  return tpl.projectId ?? effectivePageProjectId(tpl.id);
}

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

const selectedTemplateRestricted = computed(() =>
  selectedTemplate.value != null && isTemplateRestricted(selectedTemplate.value),
);

const selectedTemplateProjectRestricted = computed(() =>
  selectedTemplate.value?.projectRestricted === true,
);

/**
 * #763: если шаблон принадлежит закрытому проекту, а диалог открыт в общей вики
 * без выбранного проекта — по умолчанию создаём статью в этом закрытом проекте.
 */
const resolvedTargetProjectId = computed<number | null>(() => {
  if (props.projectId != null) return props.projectId;
  const tpl = selectedTemplate.value;
  if (tpl?.projectRestricted === true) {
    return templateProjectId(tpl);
  }
  return null;
});

const availableParentOptions = computed(() => {
  const tpl = selectedTemplate.value;
  if (!tpl?.projectRestricted || props.projectId != null) return props.parentOptions;
  const privProjectId = templateProjectId(tpl);
  if (privProjectId == null) return props.parentOptions;
  return props.parentOptions.filter((opt) => {
    if (opt.value == null) return true;
    const folderProjectId = effectivePageProjectId(opt.value);
    return folderProjectId == null || folderProjectId === privProjectId;
  });
});

watch(availableParentOptions, (opts) => {
  if (parentId.value != null && !opts.some((opt) => opt.value === parentId.value)) {
    parentId.value = null;
  }
});

function selectTemplate(tpl: WikiTemplateItemView): void {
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
    const list = (await api.boards.wikiTemplates(props.space)) as WikiTemplateItemView[];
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
    const targetProjectId = resolvedTargetProjectId.value;
    const created = await api.boards.createWikiFromTemplate({
      templateId: selectedId.value,
      title,
      parentId: parentId.value,
      ...(targetProjectId != null ? { projectId: targetProjectId } : {}),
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

        <Banner v-else-if="error" tone="danger">{{ error }}</Banner>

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
                <span class="flex flex-wrap items-center gap-1.5 font-medium">
                  <span class="truncate">{{ tpl.title }}</span>
                  <span
                    v-if="tpl.childCount > 0"
                    class="shrink-0 rounded-full border border-border bg-muted px-1.5 py-0.5 text-xs font-normal text-muted-foreground"
                  >
                    +{{ tpl.childCount }} {{ tr('подстр.') }} </span>
                  <span
                    v-if="isTemplateRestricted(tpl)"
                    class="inline-flex shrink-0 items-center gap-1 rounded-full border border-status-warning-border bg-status-warning-bg px-1.5 py-0.5 text-xs font-normal text-status-warning-fg"
                    data-test="wiki-template-admin-badge"
                  >
                    <Lock class="size-3" aria-hidden="true" />
                    {{ tr('Только администраторам') }}
                  </span>
                  <span
                    v-if="tpl.projectRestricted"
                    class="inline-flex shrink-0 items-center gap-1 rounded-full border border-status-warning-border bg-status-warning-bg px-1.5 py-0.5 text-xs font-normal text-status-warning-fg"
                    data-test="wiki-template-private-project-badge"
                  >
                    <Lock class="size-3" aria-hidden="true" />
                    {{ tpl.projectTitle ? tr('Скрытый проект ({v0})', { v0: tpl.projectTitle }) : tr('Скрытый проект') }}
                  </span>
                  <span
                    v-if="isTemplateListed(tpl)"
                    class="inline-flex shrink-0 items-center gap-1 rounded-full border border-border bg-muted px-1.5 py-0.5 text-xs font-normal text-muted-foreground"
                    data-test="wiki-template-listed-badge"
                  >
                    <Lock class="size-3" aria-hidden="true" />
                    {{ tr('Доступ: выбранные') }}
                  </span>
                </span>
                <span v-if="tpl.excerpt" class="mt-0.5 block truncate text-xs text-muted-foreground">
                  {{ tpl.excerpt }}
                </span>
              </span>
            </Button>
          </li>
        </ul>

        <div v-if="selectedTemplate" class="space-y-2.5 border-t border-border pt-2.5">
          <Banner
            v-if="selectedTemplateRestricted"
            tone="warning"
            data-test="wiki-template-admin-warning"
          >
            {{ tr('Только администраторам — сотрудники её не видят') }}
          </Banner>
          <Banner
            v-if="selectedTemplateProjectRestricted"
            tone="warning"
            data-test="wiki-template-project-warning"
          >
            {{ selectedTemplate.projectTitle
              ? tr('Скрытый проект ({v0})', { v0: selectedTemplate.projectTitle })
              : tr('Скрытый проект') }}
            <template v-if="resolvedTargetProjectId != null">
              · {{ selectedTemplate.projectTitle
                ? tr('Проект: {v0}', { v0: selectedTemplate.projectTitle })
                : tr('Вики проекта') }}
            </template>
          </Banner>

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
              :options="availableParentOptions"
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
