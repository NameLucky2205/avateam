<script setup lang="ts">
import { confirmAction } from '@/lib/action-help';
// Корень конструктора автоматизаций (workflows). Два режима: список ↔ редактор.
// Список грузится через authed `req` из '@/http' (GET /api/workflows).
import { computed, onMounted, ref } from 'vue';
import { req } from '../http';
import { toast } from '@/components/ui/sonner';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import { Card, CardContent } from '@/components/ui/card';
import { Plus, Workflow as WorkflowIcon, Trash2, Pencil, Loader2 } from '@/components/icons';
import WorkflowEditor from './WorkflowEditor.vue';
import { triggerSummary, type Workflow } from './workflow-types';
import { t } from '@/i18n';

type Mode = { kind: 'list' } | { kind: 'edit'; workflow: Workflow } | { kind: 'create' };

const workflows = ref<Workflow[]>([]);
const loading = ref(false);
const error = ref('');
const mode = ref<Mode>({ kind: 'list' });

// id, по которому идёт удаление (блокировка кнопки)
const deleting = ref<Set<number>>(new Set());

function message(e: unknown): string {
  return e instanceof Error ? e.message : t('Непредвиденная ошибка');
}

function setDeleting(id: number, on: boolean): void {
  const next = new Set(deleting.value);
  if (on) next.add(id);
  else next.delete(id);
  deleting.value = next;
}

async function load(): Promise<void> {
  loading.value = true;
  error.value = '';
  try {
    workflows.value = await req<Workflow[]>('/api/workflows');
  } catch (e) {
    error.value = message(e);
  } finally {
    loading.value = false;
  }
}

onMounted(load);

function openCreate(): void {
  mode.value = { kind: 'create' };
}
function openEdit(wf: Workflow): void {
  mode.value = { kind: 'edit', workflow: wf };
}
function backToList(): void {
  mode.value = { kind: 'list' };
}
async function onSaved(): Promise<void> {
  mode.value = { kind: 'list' };
  await load();
}

async function remove(wf: Workflow): Promise<void> {
  if (deleting.value.has(wf.id)) return;
  if (!(await confirmAction(t('Удалить сценарий «{v0}»?', { v0: wf.name }), {'effect': t('Сценарий и история его запусков будут удалены.'), 'scope': t('Выбранный сценарий. Уже выполненные им действия не отменяются.'), 'undo': t('Восстановления нет. Для временной остановки отключите сценарий.')}))) return;
  setDeleting(wf.id, true);
  try {
    await req<{ ok: boolean }>(`/api/workflows/${wf.id}`, { method: 'DELETE' });
    workflows.value = workflows.value.filter((w) => w.id !== wf.id);
    toast.success(t('Сценарий удалён'));
  } catch (e) {
    toast.error(message(e));
  } finally {
    setDeleting(wf.id, false);
  }
}

// workflow для редактора (null = создание)
const editorWorkflow = computed<Workflow | null>(() =>
  mode.value.kind === 'edit' ? mode.value.workflow : null,
);
const inEditor = computed(() => mode.value.kind !== 'list');
</script>

<template>
  <!-- режим редактора -->
  <WorkflowEditor
    v-if="inEditor"
    :workflow="editorWorkflow"
    @back="backToList"
    @saved="onSaved"
  />

  <!-- режим списка -->
  <template v-else>
    <div class="mb-4 flex flex-wrap items-center gap-3">
      <h3 class="flex items-center gap-2 text-lg font-semibold text-foreground">
        <WorkflowIcon class="size-5 text-primary" /> {{ t('Сценарии') }} </h3>
      <span class="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">{{ workflows.length }}</span>
      <span v-if="loading" class="text-xs text-muted-foreground">{{ t('· загрузка…') }}</span>
      <div class="flex-1"></div>
      <Button type="button" variant="default" size="sm" @click="openCreate"><Plus class="size-4" /> {{ t('Новый сценарий') }}</Button>
    </div>

    <Banner v-if="error" tone="danger">{{ error }}</Banner>

    <template v-else>
      <!-- empty -->
      <Card v-if="!workflows.length && !loading">
        <CardContent class="py-16 text-center">
          <WorkflowIcon class="mx-auto mb-3 size-8 text-muted-foreground/50" />
          <p class="text-sm text-muted-foreground"> {{ t('Сценариев автоматизации пока нет.') }} </p>
          <p class="mt-1 text-xs text-muted-foreground"> {{ t('Создайте первый: «триггер → последовательность шагов с ветвлениями».') }} </p>
          <Button type="button" variant="default" size="sm" class="mt-4" @click="openCreate"><Plus class="size-4" /> {{ t('Новый сценарий') }}</Button>
        </CardContent>
      </Card>

      <!-- список -->
      <div v-else class="rounded-card border bg-card shadow-card">
        <ul class="flex flex-col divide-y">
          <li
            v-for="wf in workflows" :key="wf.id"
            class="flex items-center gap-3 px-4 py-3 transition-colors hover:bg-row-hover"
            :class="{ 'opacity-60': !wf.active }"
          >
            <Button
              type="button"
              variant="ghost"
              size="default"
              class="flex h-auto min-w-0 flex-1 justify-start gap-3 border-0 px-0 py-0 text-left font-normal hover:bg-transparent active:bg-transparent motion-safe:active:translate-y-0"
              @click="openEdit(wf)"
            >
              <WorkflowIcon class="size-5! shrink-0 text-primary" />
              <div class="min-w-0 flex-1">
                <div class="flex items-center gap-2">
                  <span class="truncate text-sm font-medium text-foreground">{{ wf.name }}</span>
                  <!--
                    Включённый сценарий без шагов ничего не делает, а выглядел
                    работающим: зелёная метка «активен» и «0 шаг(ов)» рядом.
                    Человек ждал автоматизации, которой нет.
                  -->
                  <span
                    v-if="wf.active && wf.steps.length === 0"
                    class="rounded-full bg-status-warning-bg px-2 py-0.5 text-xs font-medium text-status-warning-fg"
                    :title="t('Сценарий включён, но в нём нет ни одного шага — срабатывать нечему. Добавьте шаги или выключите его.')"
                  >{{ t('включён, но пуст') }}</span>
                  <span
                    v-else
                    :class="wf.active
                      ? 'rounded-full bg-status-success-bg px-2 py-0.5 text-xs font-medium text-status-success-fg'
                      : 'rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground'"
                  >{{ wf.active ? t('активен') : t('выключен') }}</span>
                </div>
                <div class="truncate text-xs text-muted-foreground">{{ triggerSummary(wf.trigger) }}</div>
              </div>
              <span class="shrink-0 rounded-md bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                {{ wf.steps.length }} {{ wf.steps.length === 1 ? t('шаг') : t('шаг(ов)') }}
              </span>
            </Button>
            <ButtonGroup :attached="false" class="shrink-0 gap-0.5" :aria-label="t('Действия со сценарием {v0}', { v0: wf.name })">
              <Button type="button" variant="ghost" size="icon-sm" :title="t('Редактировать')" :aria-label="t('Редактировать')" @click="openEdit(wf)">
                <Pencil class="size-4" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                class="text-muted-foreground hover:bg-[var(--v5b-destructive-soft-bg)] hover:text-[var(--v5b-destructive-soft-fg)] disabled:pointer-events-auto"
                :title="t('Удалить')"
                :aria-label="t('Удалить')"
                :disabled="deleting.has(wf.id)"
                @click="remove(wf)"
              >
                <Loader2 v-if="deleting.has(wf.id)" class="size-4 animate-spin" />
                <Trash2 v-else class="size-4" />
              </Button>
            </ButtonGroup>
          </li>
        </ul>
      </div>
    </template>
  </template>
</template>
