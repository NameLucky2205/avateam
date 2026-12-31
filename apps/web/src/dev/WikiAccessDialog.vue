<script setup lang="ts">
// Доступ к странице или папке вики (GitLab #194, жучки №238, №243): режим
// «все сотрудники / только выбранные» и список «кому — просмотр или правка».
// Правила считает сервер (dev/wiki-rights.ts); здесь — показ и ввод.
import { computed, ref, watch } from 'vue';
import { api, type TeamRow, type WikiAccess, type WikiAccessLevel, type WikiAccessMode } from '../api';
import type { Person } from '../lib/people';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { toast } from '@/components/ui/sonner';
import { Lock, Trash2 } from '@/components/icons';
import DevSelect from './DevSelect.vue';
import { accessCandidates, accessSummary, toAccessInput, type AccessCandidate, type AccessRow } from './wiki-access-form';
import { t as tr } from '@/i18n';

const props = defineProps<{ open: boolean; pageId: number | null; pageTitle: string; isFolder: boolean }>();
const emit = defineEmits<{ (e: 'update:open', value: boolean): void; (e: 'saved', access: WikiAccess): void }>();

const access = ref<WikiAccess | null>(null);
const mode = ref<WikiAccessMode>('all');
const rows = ref<AccessRow[]>([]);
const people = ref<Person[]>([]);
const teams = ref<TeamRow[]>([]);
const query = ref('');
const loading = ref(false);
const saving = ref(false);
const loadError = ref<string | null>(null);

const canManage = computed(() => access.value?.canManage === true);
const candidates = computed(() => (query.value.trim() || canManage.value
  ? accessCandidates(people.value, teams.value, rows.value, query.value, access.value?.owner?.id ?? null) : []));
const summary = computed(() => accessSummary(mode.value, rows.value));
const what = computed(() => (props.isFolder ? tr('папке') : tr('странице')));

async function load(id: number): Promise<void> {
  loading.value = true;
  loadError.value = null;
  access.value = null;
  query.value = '';
  try {
    const got = await api.boards.wikiAccess(id);
    if (props.pageId !== id) return;
    access.value = got;
    mode.value = got.mode;
    rows.value = got.grants.map((g) => ({ ...g }));
    // Справочники нужны только тому, кто вправе менять список.
    if (got.canManage) {
      const [p, t] = await Promise.all([api.users(), api.teams()]);
      if (props.pageId !== id) return;
      people.value = p;
      teams.value = t;
    }
  } catch (e) {
    loadError.value = e instanceof Error ? e.message : tr('Не удалось открыть доступ');
  } finally {
    loading.value = false;
  }
}

watch(() => [props.open, props.pageId] as const, ([open, id]) => { if (open && id != null) void load(id); }, { immediate: true });

function add(c: AccessCandidate): void {
  rows.value = [...rows.value, { kind: c.kind, id: c.id, name: c.name, level: 'view' }];
  query.value = '';
}
function remove(row: AccessRow): void {
  rows.value = rows.value.filter((r) => !(r.kind === row.kind && r.id === row.id));
}
const LEVEL_OPTIONS: ReadonlyArray<{ value: WikiAccessLevel; label: string }> = [
  { value: 'view', label: tr('Просмотр') },
  { value: 'edit', label: tr('Правка') },
];

function setLevel(row: AccessRow, level: string): void {
  if (level !== 'view' && level !== 'edit') return;
  rows.value = rows.value.map((r) => (r.kind === row.kind && r.id === row.id ? { ...r, level: level as WikiAccessLevel } : r));
}

async function save(): Promise<void> {
  if (props.pageId == null || saving.value) return;
  saving.value = true;
  try {
    const saved = await api.boards.setWikiAccess(props.pageId, toAccessInput(mode.value, rows.value));
    toast.success(tr('Доступ сохранён'));
    emit('saved', saved);
    emit('update:open', false);
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось сохранить доступ'));
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <Dialog :open="open" @update:open="emit('update:open', $event)">
    <DialogContent class="max-w-lg">
      <DialogHeader>
        <DialogTitle>{{ tr('Доступ к') }} {{ what }}</DialogTitle>
        <DialogDescription class="truncate">{{ pageTitle }}</DialogDescription>
      </DialogHeader>

      <p v-if="loading" class="text-sm text-muted-foreground" role="status">{{ tr('Загружаем…') }}</p>
      <p v-else-if="loadError" class="text-sm text-destructive" role="alert">
        {{ loadError }}
        <Button
          type="button"
          variant="link"
          size="xs"
          class="h-auto border-0 p-0 text-sm font-normal text-destructive underline"
          @click="pageId != null && load(pageId)"
        >{{ tr('Повторить') }}</Button>
      </p>

      <div v-else-if="access" class="space-y-3 text-sm" data-test="wiki-access">
        <p class="text-xs text-muted-foreground"> {{ tr('Автор:') }} <span class="text-foreground">{{ access.owner?.name ?? tr('не указан — доступом управляет администратор') }}</span>
        </p>
        <p v-if="access.inheritedFrom" class="flex items-start gap-1.5 rounded-md bg-status-warning-bg px-2 py-1.5 text-xs text-status-warning-fg">
          <Lock class="mt-0.5 size-3.5 shrink-0" />
          <span>{{ tr('Папка «') }}{{ access.inheritedFrom.title }}{{ tr('» выше закрыта списком: сюда попадают только те, кто допущен к ней.') }}</span>
        </p>

        <fieldset class="space-y-1.5" :disabled="!canManage || saving">
          <legend class="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">{{ tr('Кто видит') }}</legend>
          <label class="flex cursor-pointer items-start gap-2">
            <input v-model="mode" type="radio" value="all" class="mt-1" />
            <span>{{ tr('Все сотрудники') }}</span>
          </label>
          <label class="flex cursor-pointer items-start gap-2">
            <input v-model="mode" type="radio" value="restricted" class="mt-1" />
            <span>{{ tr('Только выбранные') }}<span class="block text-xs text-muted-foreground">{{ isFolder ? tr('Папка и всё, что в ней') : tr('Страница и её подстраницы') }} {{ tr('пропадут у остальных — из дерева, поиска и по ссылке.') }}</span></span>
          </label>
        </fieldset>

        <div class="space-y-1.5">
          <p class="text-xs font-medium uppercase tracking-wide text-muted-foreground">{{ tr('Кому выдан доступ') }}</p>
          <ul v-if="rows.length" class="divide-y divide-border rounded-md border border-border">
            <li v-for="row in rows" :key="`${row.kind}:${row.id}`" class="flex items-center gap-2 px-2 py-1.5">
              <span class="min-w-0 flex-1 truncate">{{ row.name }}<span v-if="row.kind === 'team'" class="ml-1 text-xs text-muted-foreground">{{ tr('команда') }}</span></span>
              <DevSelect
                :model-value="row.level" :options="LEVEL_OPTIONS" :disabled="!canManage || saving"
                :aria-label="tr('Уровень доступа: {v0}', { v0: row.name })" data-test="wiki-access-level"
                class="h-8 w-auto min-w-28 border-control bg-background px-2 text-xs shadow-none"
                @update:model-value="(level) => setLevel(row, level)"
              />
              <Button
                v-if="canManage"
                type="button"
                variant="ghost"
                size="icon-sm"
                class="rounded border-0 text-muted-foreground hover:bg-transparent enabled:hover:bg-surface-hover enabled:hover:text-destructive disabled:pointer-events-auto disabled:cursor-default [&_svg:not(.v5b-glass-icon)]:size-3.5"
                :aria-label="tr('Убрать: {v0}', { v0: row.name })"
                :title="tr('Убрать: {v0}', { v0: row.name })"
                :disabled="saving"
                @click="remove(row)"
              ><Trash2 class="size-3.5" /></Button>
            </li>
          </ul>
          <p v-else class="text-xs text-muted-foreground">{{ tr('Никому отдельно не выдан.') }}</p>

          <div v-if="canManage" class="space-y-1">
            <input
              v-model="query" type="search" class="h-9 w-full rounded border border-border bg-background px-2 text-sm"
              :placeholder="tr('Добавить сотрудника или команду…')" :aria-label="tr('Добавить сотрудника или команду')" :disabled="saving"
            />
            <ul v-if="candidates.length" class="max-h-44 overflow-y-auto rounded-md border border-border">
              <li v-for="c in candidates" :key="`${c.kind}:${c.id}`">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  class="h-auto w-full justify-start gap-2 rounded-none border-0 px-2 py-1.5 text-left text-sm font-normal hover:bg-accent focus-visible:focus-ring-inset motion-safe:active:translate-y-0"
                  :disabled="saving"
                  @click="add(c)"
                >
                  <span class="min-w-0 flex-1 truncate">{{ c.name }}</span>
                  <span class="shrink-0 text-xs text-muted-foreground">{{ c.hint }}</span>
                </Button>
              </li>
            </ul>
            <p v-else-if="query.trim()" class="text-xs text-muted-foreground">{{ tr('Никого не нашлось.') }}</p>
          </div>
        </div>

        <p class="rounded-md bg-muted/50 px-2 py-1.5 text-xs text-muted-foreground" data-test="wiki-access-summary">
          {{ summary }} {{ tr('Владелец аккаунта и администраторы видят и правят все страницы.') }} </p>
        <p v-if="!canManage" class="text-xs text-muted-foreground">{{ tr('Менять доступ может автор страницы или администратор.') }}</p>
      </div>

      <DialogFooter>
        <Button variant="ghost" :disabled="saving" @click="emit('update:open', false)">{{ canManage ? tr('Отмена') : tr('Закрыть') }}</Button>
        <Button v-if="canManage" :disabled="saving || loading || !access" @click="save">{{ tr('Сохранить') }}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
