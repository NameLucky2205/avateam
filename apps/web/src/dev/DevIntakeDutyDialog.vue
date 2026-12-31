<script setup lang="ts">
// Диалог настройки дежурных по входящим разработки (round-robin, GitLab #354, #157).
import { computed, ref, watch } from 'vue';
import { api, type Person } from '../api';
import { canBeAssigned, personLabel } from '../lib/people';
import { toast } from '@/components/ui/sonner';
import { Button } from '@/components/ui/button';
import { Loader2 } from '@/components/icons';
import SettingsFrame from './SettingsFrame.vue';
import { t } from '@/i18n';

const props = defineProps<{
  open: boolean;
  /** Форма на странице «Настройки проекта», а не окном (GitLab #397). */
  inline?: boolean;
  projectId: number | null;
  users: Person[];
}>();

const emit = defineEmits<{
  (e: 'update:open', value: boolean): void;
}>();

const loading = ref(false);
const saving = ref(false);
const userIds = ref<number[]>([]);
const cursorIndex = ref(0);
const canManage = ref(false);
const candidates = computed(() => props.users.filter(canBeAssigned));
// Курсор сервера относится к исходному списку. Ищем доступного дежурного по кругу.
const nextDutyId = computed(() => {
  const ids = userIds.value;
  const eligible = new Set(candidates.value.map((u) => u.id));
  for (let offset = 0; offset < ids.length; offset++) {
    const id = ids[(cursorIndex.value + offset) % ids.length]!;
    if (eligible.has(id)) return id;
  }
  return null;
});

async function loadDuty(): Promise<void> {
  loading.value = true;
  try {
    const cfg = await api.devIntake.getDuty(props.projectId ?? 0);
    userIds.value = [...cfg.userIds];
    cursorIndex.value = cfg.cursorIndex;
    canManage.value = cfg.canManage;
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось загрузить список дежурных'));
  } finally {
    loading.value = false;
  }
}

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) void loadDuty();
  },
  { immediate: true },
);

function toggleUser(userId: number): void {
  if (!canManage.value) return;
  if (userIds.value.includes(userId)) {
    userIds.value = userIds.value.filter((id) => id !== userId);
  } else {
    userIds.value = [...userIds.value, userId];
  }
}

async function save(): Promise<void> {
  if (!canManage.value) return;
  saving.value = true;
  try {
    // Справочник может быть неполным. Убираем только явно запрещённые назначения.
    const excluded = new Set(props.users.filter((u) => !canBeAssigned(u)).map((u) => u.id));
    const ids = userIds.value.filter((id) => !excluded.has(id));
    const saved = await api.devIntake.saveDuty(ids, props.projectId ?? 0);
    userIds.value = [...saved.userIds];
    cursorIndex.value = saved.cursorIndex;
    toast.success(t('Список дежурных сохранён'));
    emit('update:open', false);
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось сохранить дежурных'));
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <SettingsFrame
    :open="open" :inline="inline" :title="t('Дежурные по разбору (по кругу)')" content-class="sm:max-w-md"
    @update:open="(v) => emit('update:open', v)"
  >
      <div v-if="loading" class="flex items-center gap-2 py-4 text-sm text-muted-foreground">
        <Loader2 class="size-4 animate-spin" /> {{ t('Загружаем…') }} </div>
      <div v-else class="flex flex-col gap-3 text-sm">
        <p class="text-xs text-muted-foreground"> {{ t('Новые задачи из GitLab автоматически назначаются выбранным сотрудникам по очереди.') }} <span v-if="!canManage" class="block pt-1 text-amber-700 dark:text-amber-300"> {{ t('Редактировать список может администратор, владелец или редактор доски.') }} </span>
        </p>

        <div class="flex max-h-64 flex-col gap-1 overflow-y-auto rounded-md border border-border p-2">
          <label
            v-for="u in candidates"
            :key="u.id"
            class="flex items-center justify-between gap-2 rounded px-2 py-1 text-xs hover:bg-muted/50"
          >
            <span class="flex items-center gap-2">
              <input
                type="checkbox"
                :checked="userIds.includes(u.id)"
                :disabled="!canManage"
                @change="toggleUser(u.id)"
              />
              <span>{{ personLabel(u) }}</span>
            </span>
            <span
              v-if="nextDutyId === u.id"
              class="rounded bg-primary/10 px-1.5 py-0.5 text-xs font-medium text-primary"
            >
              {{ t('следующий') }}
            </span>
          </label>
        </div>
      </div>
    <template #footer>
        <Button v-if="!inline" variant="outline" @click="emit('update:open', false)">{{ t('Закрыть') }}</Button>
        <Button
          v-if="canManage"
          data-test="duty-save"
          :disabled="saving"
          @click="save"
        >
          {{ saving ? t('Сохраняем…') : t('Сохранить') }}
        </Button>
    </template>
  </SettingsFrame>
</template>
