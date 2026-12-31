<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { t as tr } from '@/i18n';
import { confirmAction } from '@/lib/action-help';
import { formatDate as formatDateRu } from '@/lib/format';
import { req } from '../http';
import { Badge } from '@/components/ui/badge';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { toast } from '@/components/ui/sonner';
import {
  Code,
  Copy,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  X,
} from '@/components/icons';
import type { KeyTool } from './key-tools';

export type CodeSkillMode = 'read_only' | 'read_write';

export interface CodeSkillItem {
  id: number;
  slug: string;
  title: string;
  description: string;
  code: string;
  inputSchema: Record<string, unknown>;
  mode: CodeSkillMode;
  requiredTools: string[];
  createdBy: number | null;
  createdByName: string | null;
  runCount: number;
  lastRunAt: string | null;
  createdAt: string;
  updatedAt: string;
  canEdit: boolean;
}

export interface CodeSkillRunResponse {
  skill: { id: number; slug: string; title: string; mode: CodeSkillMode };
  dryRun: boolean;
  result: unknown;
  logs: string[];
  toolCalls: Array<{ tool: string; durationMs: number; ok: boolean; error?: string }>;
  durationMs: number;
  stats: { callsCount: number; resultBytes: number; truncatedLogs: boolean };
}

const props = withDefaults(defineProps<{
  tools?: KeyTool[];
}>(), {
  tools: () => [],
});

const CYRILLIC_MAP: Readonly<Record<string, string>> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z',
  и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r',
  с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch',
  ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
};

function slugifyTitle(raw: string): string {
  const translit = raw
    .toLowerCase()
    .split('')
    .map((ch) => CYRILLIC_MAP[ch] ?? ch)
    .join('');
  const cleaned = translit
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-')
    .slice(0, 64);
  if (!cleaned) return '';
  if (!/^[a-z0-9]/.test(cleaned)) return `s-${cleaned}`.slice(0, 64);
  return cleaned;
}

const SLUG_RE = /^[a-z0-9][a-z0-9_-]{1,63}$/;
function defaultCodeTemplate(): string {
  return `const tasks = await erp.call('my_tasks', {});\nconsole.log(${JSON.stringify(tr('Найдено задач:'))}, Array.isArray(tasks) ? tasks.length : 0);\nreturn { count: Array.isArray(tasks) ? tasks.length : 0, input };`;
}

const skills = ref<CodeSkillItem[]>([]);
const loading = ref(false);
const loadError = ref('');

// ─── Форма создания / редактирования ──────────────────────────────────────────
const editorOpen = ref(false);
const editingId = ref<number | null>(null);
const formTitle = ref('');
const formSlug = ref('');
const slugTouched = ref(false);
const formDescription = ref('');
const formMode = ref<CodeSkillMode>('read_only');
const formCode = ref('');
const formRequiredTools = ref<string[]>([]);
const formToolsText = ref('');
const toolPickerOpen = ref(false);
const toolSearch = ref('');
const saving = ref(false);
const formError = ref('');

// ─── Запуск навыка ────────────────────────────────────────────────────────────
const runningSkillId = ref<number | null>(null);
const runInputText = ref('{}');
const runDryRun = ref(false);
const running = ref(false);
const runError = ref('');
const runResult = ref<CodeSkillRunResponse | null>(null);

const hasCatalogTools = computed(() => props.tools.length > 0);
const selectableTools = computed(() => {
  const base = formMode.value === 'read_only'
    ? props.tools.filter((t) => t.readOnly)
    : props.tools;
  const q = toolSearch.value.trim().toLowerCase();
  if (!q) return base;
  return base.filter(
    (t) => t.name.toLowerCase().includes(q) || t.description.toLowerCase().includes(q),
  );
});

const readOnlyToolSet = computed(() => new Set(props.tools.filter((t) => t.readOnly).map((t) => t.name)));

watch(formTitle, (next) => {
  if (editingId.value === null && !slugTouched.value) {
    formSlug.value = slugifyTitle(next);
  }
});

watch(formMode, (next) => {
  if (next === 'read_only' && hasCatalogTools.value) {
    formRequiredTools.value = formRequiredTools.value.filter((name) => readOnlyToolSet.value.has(name));
  }
});

function message(e: unknown): string {
  return e instanceof Error ? e.message : tr('Непредвиденная ошибка');
}

function formatDate(iso: string | null): string {
  return formatDateRu(iso, { withTime: true });
}

function modeLabel(mode: CodeSkillMode): string {
  return mode === 'read_only' ? tr('Только чтение') : tr('Чтение и запись');
}

async function loadSkills(): Promise<void> {
  loading.value = true;
  loadError.value = '';
  try {
    const data = await req<CodeSkillItem[]>('/api/mcp/skills');
    skills.value = Array.isArray(data) ? data : [];
  } catch (e) {
    loadError.value = message(e);
  } finally {
    loading.value = false;
  }
}

function openCreate(): void {
  editingId.value = null;
  formTitle.value = '';
  formSlug.value = '';
  slugTouched.value = false;
  formDescription.value = '';
  formMode.value = 'read_only';
  formCode.value = defaultCodeTemplate();
  formRequiredTools.value = [];
  formToolsText.value = '';
  toolPickerOpen.value = false;
  toolSearch.value = '';
  formError.value = '';
  editorOpen.value = true;
}

function openEdit(skill: CodeSkillItem): void {
  editingId.value = skill.id;
  formTitle.value = skill.title;
  formSlug.value = skill.slug;
  slugTouched.value = true;
  formDescription.value = skill.description;
  formMode.value = skill.mode;
  formCode.value = skill.code;
  formRequiredTools.value = [...skill.requiredTools];
  formToolsText.value = skill.requiredTools.join(', ');
  toolPickerOpen.value = false;
  toolSearch.value = '';
  formError.value = '';
  editorOpen.value = true;
}

function closeEditor(): void {
  editorOpen.value = false;
  editingId.value = null;
  formError.value = '';
}

function onSlugInput(): void {
  slugTouched.value = true;
}

function toggleRequiredTool(name: string, checked: boolean): void {
  if (checked) {
    if (!formRequiredTools.value.includes(name)) {
      formRequiredTools.value = [...formRequiredTools.value, name];
    }
  } else {
    formRequiredTools.value = formRequiredTools.value.filter((t) => t !== name);
  }
}

function resolvedRequiredTools(): string[] {
  if (hasCatalogTools.value) return [...new Set(formRequiredTools.value)];
  return [...new Set(
    formToolsText.value
      .split(/[,\s]+/)
      .map((s) => s.trim())
      .filter(Boolean),
  )];
}

async function saveSkill(): Promise<void> {
  if (saving.value) return;
  formError.value = '';
  const title = formTitle.value.trim();
  const slug = formSlug.value.trim().toLowerCase();
  const code = formCode.value;

  if (!title) {
    formError.value = tr('Укажите название навыка.');
    return;
  }
  if (!SLUG_RE.test(slug)) {
    formError.value = tr('Slug должен содержать 2–64 символа: строчные латинские буквы, цифры, «-» и «_».');
    return;
  }
  if (!code.trim()) {
    formError.value = tr('Введите JavaScript-код навыка.');
    return;
  }

  saving.value = true;
  const payload = {
    title,
    slug,
    description: formDescription.value.trim(),
    mode: formMode.value,
    code,
    requiredTools: resolvedRequiredTools(),
  };

  try {
    if (editingId.value === null) {
      const created = await req<CodeSkillItem>('/api/mcp/skills', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      skills.value = [created, ...skills.value.filter((s) => s.id !== created.id)];
      toast.success(tr('Навык «{v0}» создан', { v0: created.title }));
    } else {
      const updated = await req<CodeSkillItem>(`/api/mcp/skills/${editingId.value}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      skills.value = skills.value.map((s) => (s.id === updated.id ? updated : s));
      toast.success(tr('Навык «{v0}» обновлён', { v0: updated.title }));
    }
    closeEditor();
  } catch (e) {
    formError.value = message(e);
  } finally {
    saving.value = false;
  }
}

async function removeSkill(skill: CodeSkillItem): Promise<void> {
  const confirmed = await confirmAction(tr('Удалить навык «{v0}»?', { v0: skill.title }), {
    effect: tr('Навык «{v0}» будет удалён из аккаунта и перестанет запускаться через erp.runSkill.', { v0: skill.slug }),
    scope: tr('Сохранённые навыки Code Mode организации.'),
    undo: tr('Сохраните исходный код навыка заранее, чтобы при необходимости создать его заново.'),
  }, { destructive: true, confirmLabel: tr('Удалить') });
  if (!confirmed) return;

  try {
    await req<{ ok: boolean }>(`/api/mcp/skills/${skill.id}`, { method: 'DELETE' });
    skills.value = skills.value.filter((s) => s.id !== skill.id);
    if (runningSkillId.value === skill.id) closeRunner();
    if (editingId.value === skill.id) closeEditor();
    toast.success(tr('Навык удалён'));
  } catch (e) {
    toast.error(message(e));
  }
}

function openRunner(skill: CodeSkillItem): void {
  if (runningSkillId.value === skill.id) {
    closeRunner();
    return;
  }
  runningSkillId.value = skill.id;
  runInputText.value = '{}';
  runDryRun.value = skill.mode === 'read_write';
  runError.value = '';
  runResult.value = null;
}

function closeRunner(): void {
  runningSkillId.value = null;
  runError.value = '';
  runResult.value = null;
}

async function executeSkill(skill: CodeSkillItem): Promise<void> {
  if (running.value) return;
  runError.value = '';
  runResult.value = null;

  let parsedInput: Record<string, unknown> = {};
  const raw = runInputText.value.trim();
  if (raw) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        runError.value = tr('Входные параметры input должны быть JSON-объектом, например {"limit": 10}.');
        return;
      }
      parsedInput = parsed as Record<string, unknown>;
    } catch {
      runError.value = tr('Некорректный JSON во входных параметрах input.');
      return;
    }
  }

  if (skill.mode === 'read_write' && !runDryRun.value) {
    const ok = await confirmAction(
      tr('Выполнить навык «{v0}» в боевом режиме?', { v0: skill.title }),
      {
        effect: tr('Навык выполнит реальные операции записи и может изменить рабочие данные.'),
        scope: tr('Навык «{v0}» (режим «Чтение и запись»).', { v0: skill.slug }),
        undo: tr('Изменения, внесённые инструментами записи, автоматически не откатываются.'),
      },
      { confirmLabel: tr('Выполнить') },
    );
    if (!ok) return;
  }

  running.value = true;
  try {
    const res = await req<CodeSkillRunResponse>(`/api/mcp/skills/${skill.id}/run`, {
      method: 'POST',
      body: JSON.stringify({ input: parsedInput, dryRun: runDryRun.value }),
    });
    runResult.value = res;
    const nowIso = new Date().toISOString();
    skills.value = skills.value.map((s) => (
      s.id === skill.id
        ? { ...s, runCount: s.runCount + 1, lastRunAt: nowIso }
        : s
    ));
    toast.success(tr('Навык «{v0}» выполнен', { v0: skill.title }));
  } catch (e) {
    runError.value = message(e);
  } finally {
    running.value = false;
  }
}

const formattedRunResult = computed(() => {
  if (!runResult.value) return '';
  try {
    return JSON.stringify(runResult.value.result ?? null, null, 2);
  } catch {
    return String(runResult.value.result);
  }
});

async function copyRunResult(): Promise<void> {
  if (!formattedRunResult.value) return;
  try {
    await navigator.clipboard.writeText(formattedRunResult.value);
    toast.success(tr('Результат скопирован'));
  } catch {
    toast.error(tr('Не удалось скопировать результат'));
  }
}

onMounted(() => {
  void loadSkills();
});
</script>

<template>
  <Card class="min-w-0">
    <CardHeader class="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0">
      <div class="flex items-center gap-2">
        <Sparkles class="size-5 text-primary" />
        <CardTitle class="text-base">{{ tr('Навыки Code Mode') }}</CardTitle>
      </div>
      <ButtonGroup :attached="false" :aria-label="tr('Управление навыками')">
        <Button type="button" variant="outline" size="sm" :disabled="loading" @click="loadSkills">
          <RefreshCw class="size-4" /> {{ tr('Обновить') }}
        </Button>
        <Button v-if="!editorOpen" type="button" variant="default" size="sm" @click="openCreate">
          <Plus class="size-4" /> {{ tr('Новый навык') }}
        </Button>
      </ButtonGroup>
    </CardHeader>

    <CardContent class="flex flex-col gap-4" :aria-busy="loading">
      <p class="text-sm text-muted-foreground">
        {{ tr('Сохранённые JavaScript-сценарии для песочницы QuickJS-WASM. Их можно запускать вручную здесь или вызывать из MCP Code Mode через') }} <code class="font-mono text-xs text-foreground">erp.runSkill(slug, input)</code>.
      </p>

      <!-- Форма создания / редактирования навыка -->
      <div
        v-if="editorOpen"
        role="region"
        :aria-label="tr('Редактор навыка Code Mode')"
        class="flex flex-col gap-3 rounded-lg bg-surface-subtle p-4"
      >
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-2 text-sm font-medium text-foreground">
            <Code class="size-4 text-primary" />
            <span>{{ editingId === null ? tr('Новый навык') : tr('Редактирование навыка') }}</span>
          </div>
          <Button type="button" variant="ghost" size="icon-xs" :aria-label="tr('Закрыть редактор')" @click="closeEditor">
            <X class="size-4" />
          </Button>
        </div>

        <Banner v-if="formError" tone="danger">{{ formError }}</Banner>

        <div class="grid gap-3 md:grid-cols-2">
          <label class="flex flex-col gap-1 text-xs font-medium text-foreground">
            <span>{{ tr('Название') }}</span>
            <Input
              v-model="formTitle"
              :aria-label="tr('Название навыка')"
              :maxlength="160"
              :disabled="saving"
              :placeholder="tr('Сводка просроченных задач')"
            />
          </label>
          <label class="flex flex-col gap-1 text-xs font-medium text-foreground">
            <span>{{ tr('Slug (идентификатор для erp.runSkill)') }}</span>
            <Input
              v-model="formSlug"
              :aria-label="tr('Slug навыка')"
              :maxlength="64"
              :disabled="saving"
              placeholder="overdue-summary"
              class="font-mono"
              @input="onSlugInput"
            />
          </label>
        </div>

        <div class="grid gap-3 md:grid-cols-2">
          <div class="flex flex-col gap-1 text-xs font-medium text-foreground">
            <span>{{ tr('Режим доступа') }}</span>
            <Select
              :model-value="formMode"
              :disabled="saving"
              @update:model-value="formMode = $event === 'read_write' ? 'read_write' : 'read_only'"
            >
              <SelectTrigger :aria-label="tr('Режим навыка')" class="h-9">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="read_only">{{ tr('Только чтение') }}</SelectItem>
                <SelectItem value="read_write">{{ tr('Чтение и запись') }}</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <label v-if="!hasCatalogTools" class="flex flex-col gap-1 text-xs font-medium text-foreground">
            <span>{{ tr('Требуемые инструменты (через запятую)') }}</span>
            <Input
              v-model="formToolsText"
              :aria-label="tr('Требуемые инструменты')"
              :disabled="saving"
              placeholder="my_tasks, list_records"
              class="font-mono text-xs"
            />
          </label>

          <div v-else class="flex flex-col gap-1 text-xs font-medium text-foreground">
            <span>{{ tr('Требуемые инструменты · {v0}', { v0: formRequiredTools.length }) }}</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              class="h-9 justify-between font-normal"
              :disabled="saving"
              @click="toolPickerOpen = !toolPickerOpen"
            >
              <span>{{ formRequiredTools.length ? tr('Выбрано инструментов: {v0}', { v0: formRequiredTools.length }) : tr('Выбрать из каталога (необязательно)') }}</span>
              <span class="text-xs text-muted-foreground">{{ toolPickerOpen ? tr('Скрыть') : tr('Открыть') }}</span>
            </Button>
          </div>
        </div>

        <div v-if="hasCatalogTools && toolPickerOpen" class="flex flex-col gap-2 border-t border-border pt-3">
          <Input
            v-model="toolSearch"
            :aria-label="tr('Поиск инструмента навыка')"
            :placeholder="tr('Фильтр инструментов...')"
            class="h-8 text-xs"
          />
          <div class="max-h-44 space-y-1.5 overflow-y-auto">
            <label
              v-for="tool in selectableTools"
              :key="tool.name"
              class="flex cursor-pointer items-start gap-2 text-xs"
            >
              <Checkbox
                :model-value="formRequiredTools.includes(tool.name)"
                :disabled="saving"
                :aria-label="tr('Инструмент навыка {v0}', { v0: tool.name })"
                @update:model-value="toggleRequiredTool(tool.name, $event === true)"
              />
              <span class="min-w-0">
                <span class="font-mono text-foreground">{{ tool.name }}</span>
                <span v-if="!tool.readOnly" class="ml-1.5 text-status-warning-fg">{{ tr('запись') }}</span>
                <span class="block text-muted-foreground">{{ tool.description }}</span>
              </span>
            </label>
            <p v-if="!selectableTools.length" class="py-2 text-xs text-muted-foreground">
              {{ tr('Подходящих инструментов не найдено.') }}
            </p>
          </div>
        </div>

        <div v-if="hasCatalogTools && formRequiredTools.length" class="flex flex-wrap gap-1.5">
          <Badge v-for="toolName in formRequiredTools" :key="toolName" variant="secondary" class="font-mono">
            {{ toolName }}
          </Badge>
        </div>

        <label class="flex flex-col gap-1 text-xs font-medium text-foreground">
          <span>{{ tr('Описание') }}</span>
          <Textarea
            v-model="formDescription"
            :aria-label="tr('Описание навыка')"
            :rows="2"
            :disabled="saving"
            :placeholder="tr('Что делает навык и какие поля принимает в input')"
          />
        </label>

        <label class="flex flex-col gap-1 text-xs font-medium text-foreground">
          <span>{{ tr('JavaScript-код (тело async-функции, доступны erp, input, console)') }}</span>
          <Textarea
            v-model="formCode"
            :aria-label="tr('Код навыка')"
            :rows="8"
            :disabled="saving"
            spellcheck="false"
            class="font-mono text-xs leading-relaxed"
          />
        </label>

        <div class="flex flex-wrap items-center gap-2">
          <Button type="button" variant="default" size="sm" :disabled="saving" @click="saveSkill">
            {{ editingId === null ? tr('Создать навык') : tr('Сохранить') }}
          </Button>
          <Button type="button" variant="ghost" size="sm" :disabled="saving" @click="closeEditor">
            {{ tr('Отмена') }}
          </Button>
        </div>
      </div>

      <Banner v-if="loadError" tone="danger">
        {{ tr('Не удалось загрузить навыки.') }} {{ loadError }}
        <template #actions>
          <Button type="button" variant="outline" size="xs" @click="loadSkills">{{ tr('Повторить') }}</Button>
        </template>
      </Banner>

      <!-- Список навыков -->
      <ul v-if="skills.length" class="flex flex-col divide-y">
        <li v-for="skill in skills" :key="skill.id" class="flex flex-col gap-3 py-3">
          <div class="flex flex-wrap items-start justify-between gap-3">
            <div class="min-w-0 flex-1 basis-60 space-y-1">
              <div class="flex flex-wrap items-center gap-2">
                <span class="truncate text-sm font-medium text-foreground">{{ skill.title }}</span>
                <Badge variant="outline" class="font-mono">{{ skill.slug }}</Badge>
                <Badge :variant="skill.mode === 'read_only' ? 'soft-info' : 'soft-warning'">
                  {{ modeLabel(skill.mode) }}
                </Badge>
              </div>
              <p v-if="skill.description" class="text-xs text-muted-foreground">{{ skill.description }}</p>
              <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                <span>{{ tr('Запусков: {v0}', { v0: skill.runCount }) }}</span>
                <span v-if="skill.lastRunAt">{{ tr('Последний запуск: {v0}', { v0: formatDate(skill.lastRunAt) }) }}</span>
                <span v-else>{{ tr('Ещё не запускался') }}</span>
                <span v-if="skill.createdByName">{{ tr('Автор: {v0}', { v0: skill.createdByName }) }}</span>
              </div>
              <div v-if="skill.requiredTools.length" class="flex flex-wrap items-center gap-1 pt-0.5">
                <Badge v-for="toolName in skill.requiredTools" :key="toolName" variant="secondary" class="font-mono">
                  {{ toolName }}
                </Badge>
              </div>
            </div>

            <ButtonGroup :attached="false" class="shrink-0 flex-wrap" :aria-label="tr('Действия с навыком {v0}', { v0: skill.title })">
              <Button
                type="button"
                variant="outline"
                size="sm"
                :selected="runningSkillId === skill.id"
                @click="openRunner(skill)"
              >
                <Play class="size-4" /> {{ tr('Запустить') }}
              </Button>
              <Button
                v-if="skill.canEdit"
                type="button"
                variant="ghost"
                size="sm"
                @click="openEdit(skill)"
              >
                <Pencil class="size-4" /> {{ tr('Редактировать') }}
              </Button>
              <Button
                v-if="skill.canEdit"
                type="button"
                variant="destructive-soft"
                size="sm"
                @click="removeSkill(skill)"
              >
                <Trash2 class="size-4" /> {{ tr('Удалить') }}
              </Button>
            </ButtonGroup>
          </div>

          <!-- Встроенная панель ручного запуска навыка -->
          <div
            v-if="runningSkillId === skill.id"
            role="region"
            :aria-label="tr('Запуск навыка «{v0}»', { v0: skill.title })"
            class="flex flex-col gap-3 rounded-lg bg-surface-subtle p-3"
          >
            <label class="flex flex-col gap-1 text-xs font-medium text-foreground">
              <span>{{ tr('Входные параметры (JSON)') }}</span>
              <Textarea
                v-model="runInputText"
                :aria-label="tr('Входные параметры (JSON)')"
                :rows="3"
                :disabled="running"
                spellcheck="false"
                class="font-mono text-xs"
              />
            </label>

            <label class="flex cursor-pointer items-center gap-2 text-xs text-foreground">
              <Checkbox
                :model-value="runDryRun"
                :disabled="running"
                :aria-label="tr('Безопасный прогон (dryRun)')"
                @update:model-value="runDryRun = $event === true"
              />
              <span>{{ tr('Безопасный прогон (dryRun) — не выполнять мутирующие записи') }}</span>
            </label>

            <div class="flex flex-wrap items-center gap-2">
              <Button type="button" variant="default" size="sm" :disabled="running" @click="executeSkill(skill)">
                <Play class="size-4" /> {{ running ? tr('Выполняется…') : tr('Запустить навык') }}
              </Button>
              <Button type="button" variant="ghost" size="sm" :disabled="running" @click="closeRunner">
                {{ tr('Закрыть') }}
              </Button>
            </div>

            <Banner v-if="runError" tone="danger">{{ runError }}</Banner>

            <div v-if="runResult" class="flex flex-col gap-2 border-t border-border pt-3">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <div class="flex flex-wrap items-center gap-2 text-xs">
                  <Badge :variant="runResult.dryRun ? 'soft-info' : 'soft-success'">
                    {{ runResult.dryRun ? tr('Пробный прогон') : tr('Выполнено') }}
                  </Badge>
                  <span class="text-muted-foreground">
                    {{ tr('Вызовов: {v0} · {v1} мс · {v2} Б', { v0: runResult.stats.callsCount, v1: runResult.durationMs, v2: runResult.stats.resultBytes }) }}
                  </span>
                </div>
                <Button type="button" variant="outline" size="xs" @click="copyRunResult">
                  <Copy class="size-3.5" /> {{ tr('Копировать JSON') }}
                </Button>
              </div>

              <pre class="max-h-72 overflow-auto rounded-md bg-muted p-2.5 font-mono text-xs text-foreground">{{ formattedRunResult }}</pre>

              <div v-if="runResult.logs.length" class="space-y-1">
                <div class="text-xs font-medium text-foreground">{{ tr('Журнал console.log') }}</div>
                <pre class="max-h-40 overflow-auto rounded-md bg-muted p-2 font-mono text-xs text-muted-foreground">{{ runResult.logs.join('\n') }}</pre>
              </div>

              <div v-if="runResult.toolCalls.length" class="space-y-1">
                <div class="text-xs font-medium text-foreground">{{ tr('Вызовы инструментов') }}</div>
                <ul class="space-y-1 text-xs">
                  <li v-for="(call, idx) in runResult.toolCalls" :key="`${call.tool}-${idx}`" class="flex flex-wrap items-center gap-2">
                    <Badge :variant="call.ok ? 'soft-success' : 'soft-danger'">{{ call.ok ? 'OK' : tr('Ошибка') }}</Badge>
                    <code class="font-mono text-foreground">{{ call.tool }}</code>
                    <span class="text-muted-foreground">{{ tr('{v0} мс', { v0: call.durationMs }) }}</span>
                    <span v-if="call.error" class="text-destructive">{{ call.error }}</span>
                  </li>
                </ul>
              </div>
            </div>
          </div>
        </li>
      </ul>

      <p v-else-if="loading" role="status" class="py-4 text-sm text-muted-foreground">
        {{ tr('Загружаем навыки…') }}
      </p>
      <p v-else-if="!loadError && !editorOpen" role="status" class="py-6 text-center text-sm text-muted-foreground">
        {{ tr('Сохранённых навыков пока нет. Нажмите «Новый навык», чтобы создать первый сценарий.') }}
      </p>
    </CardContent>
  </Card>
</template>
