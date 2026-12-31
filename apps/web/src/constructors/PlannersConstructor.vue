<script setup lang="ts">
import { confirmAction } from '@/lib/action-help';
import { formatDate } from '@/lib/format';
import { toast } from '@/components/ui/sonner';
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { req } from '../http';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableEmpty, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Plus, Play, Trash2, CalendarClock } from '@/components/icons';
import { t } from '@/i18n';

// --- типы ответов API ---
interface ObjectTypeLite {
  id: number;
  key: string;
  name: string;
  base: string;
}
type PlannerFreq = 'daily' | 'weekly' | 'monthly';
interface PlannerSchedule {
  freq: PlannerFreq;
  interval: number;
  monthDay?: number;
}
interface PlannerTemplate {
  title?: string;
  data?: Record<string, unknown>;
  assigneeIds?: number[];
  teamId?: number | null;
  dueOffsetDays?: number | null;
}
interface Planner {
  id: number;
  name: string;
  objectTypeId: number;
  objectTypeKey: string;
  objectTypeName: string;
  template: PlannerTemplate;
  schedule: PlannerSchedule;
  nextRunAt: string;
  lastRunAt: string | null;
  isActive: boolean;
}

// --- состояние ---
const planners = ref<Planner[]>([]);
const objectTypes = ref<ObjectTypeLite[]>([]);
const loading = ref(false);
const error = ref('');
const busyId = ref<number | null>(null);

function message(e: unknown): string {
  return e instanceof Error ? e.message : t('Непредвиденная ошибка');
}

const FREQ_LABELS: Record<PlannerFreq, string> = {
  daily: t('дн.'),
  weekly: t('нед.'),
  monthly: t('мес.'),
};

/** Человеческое описание расписания: «каждые N дн./нед./мес.». */
function scheduleLabel(s: PlannerSchedule): string {
  const unit = FREQ_LABELS[s.freq] ?? s.freq;
  return s.interval === 1 ? t('каждый(ую) {v0}', { v0: unit }) : t('каждые {v0} {v1}', { v0: s.interval, v1: unit });
}

/** Локальный формат даты/времени следующего запуска. */
function fmtDate(iso: string | null): string {
  return formatDate(iso, { withTime: true });
}

async function load(): Promise<void> {
  loading.value = true;
  error.value = '';
  try {
    const [list, types] = await Promise.all([
      req<Planner[]>('/api/planners'),
      req<ObjectTypeLite[]>('/api/object-types'),
    ]);
    planners.value = list;
    objectTypes.value = types;
  } catch (e) {
    error.value = message(e);
  } finally {
    loading.value = false;
  }
}
onMounted(load);

/** Заменить планировщик в списке новой версией (иммутабельно). */
function replacePlanner(updated: Planner): void {
  planners.value = planners.value.map((p) => (p.id === updated.id ? updated : p));
}

// --- модалка создания ---
interface CreateForm {
  name: string;
  objectTypeKey: string;
  freq: PlannerFreq;
  interval: number;
  title: string;
}
function emptyForm(): CreateForm {
  return {
    name: '',
    objectTypeKey: objectTypes.value[0]?.key ?? '',
    freq: 'daily',
    interval: 1,
    title: '',
  };
}
const showCreate = ref(false);
const form = reactive<CreateForm>(emptyForm());
const saving = ref(false);

function openCreate(): void {
  Object.assign(form, emptyForm());
  showCreate.value = true;
}
function closeCreate(): void {
  showCreate.value = false;
}

const canSave = computed(
  () =>
    form.name.trim().length > 0 &&
    form.objectTypeKey.length > 0 &&
    Number.isInteger(form.interval) &&
    form.interval >= 1
);

async function submitCreate(): Promise<void> {
  if (!canSave.value || saving.value) return;
  saving.value = true;
  try {
    const created = await req<Planner>('/api/planners', {
      method: 'POST',
      body: JSON.stringify({
        name: form.name.trim(),
        objectTypeKey: form.objectTypeKey,
        schedule: { freq: form.freq, interval: Math.trunc(form.interval) },
        template: form.title.trim() ? { title: form.title.trim() } : {},
      }),
    });
    planners.value = [created, ...planners.value];
    closeCreate();
  } catch (e) {
    toast.error(message(e));
  } finally {
    saving.value = false;
  }
}

// --- действия над строкой ---
async function toggleActive(p: Planner): Promise<void> {
  if (busyId.value === p.id) return;
  const wasActive = p.isActive;
  const previousNextRunAt = p.nextRunAt;
  busyId.value = p.id;
  try {
    const updated = await req<Planner>(`/api/planners/${p.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ isActive: !wasActive }),
    });
    replacePlanner(updated);
    if (!wasActive && updated.isActive && updated.nextRunAt !== previousNextRunAt) {
      toast.success(t('Планировщик включён. Следующий запуск: {v0}', { v0: fmtDate(updated.nextRunAt) }));
    }
  } catch (e) {
    toast.error(message(e));
    await load();
  } finally {
    busyId.value = null;
  }
}

async function runNow(p: Planner): Promise<void> {
  if (!(await confirmAction(t('Создать запись по планировщику «{v0}» прямо сейчас?', { v0: p.name }), {'effect': t('Планировщик создаст запись немедленно.'), 'scope': t('Новая запись по текущим настройкам; повторный запуск может создать ещё одну.'), 'undo': t('Удалите созданную запись; связанные действия отменяются отдельно.')}))) return;
  try {
    await req<{ recordId: number }>(`/api/planners/${p.id}/run`, { method: 'POST' });
    toast.success(t('Запись создана'));
  } catch (e) {
    toast.error(message(e));
  }
}

async function removePlanner(p: Planner): Promise<void> {
  if (!(await confirmAction(t('Удалить планировщик «{v0}»?', { v0: p.name }), {'effect': t('Планировщик перестанет создавать записи по расписанию.'), 'scope': t('Выбранный планировщик; созданные им записи останутся.'), 'undo': t('Настройте планировщик заново.')}))) return;
  try {
    await req<unknown>(`/api/planners/${p.id}`, { method: 'DELETE' });
    planners.value = planners.value.filter((x) => x.id !== p.id);
  } catch (e) {
    toast.error(message(e));
  }
}

// Когда типы объектов подгрузились — заполняем дефолт формы (если ещё пусто).
watch(objectTypes, (types) => {
  if (!form.objectTypeKey && types[0]) form.objectTypeKey = types[0].key;
});
</script>

<template>
  <div class="mb-4 flex items-center gap-3">
    <h3 class="flex items-center gap-2 text-lg font-semibold text-foreground">
      <CalendarClock class="size-5 text-primary" /> {{ t('Планировщики') }} </h3>
    <Badge variant="secondary">{{ planners.length }}</Badge>
    <div class="flex-1"></div>
    <Button type="button" variant="default" size="sm" :disabled="!objectTypes.length" @click="openCreate">
      <Plus class="size-4" /> {{ t('Планировщик') }} </Button>
  </div>

  <p class="mb-4 text-sm text-muted-foreground"> {{ t('Правило, которое по расписанию автоматически создаёт запись выбранного типа из шаблона.') }} </p>

  <Banner v-if="error" tone="danger">
    {{ error }}
  </Banner>

  <div v-else class="rounded-card border bg-card shadow-card">
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{{ t('Название') }}</TableHead>
          <TableHead>{{ t('Тип объекта') }}</TableHead>
          <TableHead>{{ t('Расписание') }}</TableHead>
          <TableHead class="w-48">{{ t('Следующий запуск') }}</TableHead>
          <TableHead class="w-32">{{ t('Активен') }}</TableHead>
          <TableHead class="w-28 text-right"></TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow v-for="p in planners" :key="p.id">
          <TableCell class="font-medium text-foreground">{{ p.name }}</TableCell>
          <TableCell>{{ p.objectTypeName }}</TableCell>
          <TableCell class="text-muted-foreground">{{ scheduleLabel(p.schedule) }}</TableCell>
          <TableCell class="tabular-nums text-muted-foreground">{{ fmtDate(p.nextRunAt) }}</TableCell>
          <TableCell>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              class="-ml-2 h-7 gap-1.5 px-2 text-sm font-normal"
              :disabled="busyId === p.id"
              @click="toggleActive(p)"
            >
              <span
                class="inline-block size-2 rounded-full"
                :class="p.isActive ? 'bg-primary' : 'bg-muted-foreground/40'"
              ></span>
              <span :class="p.isActive ? 'text-foreground' : 'text-muted-foreground'">
                {{ p.isActive ? t('Активен') : t('Выключен') }}
              </span>
            </Button>
          </TableCell>
          <TableCell class="text-right whitespace-nowrap">
            <ButtonGroup :attached="false" class="gap-0.5" :aria-label="t('Действия с планировщиком {v0}', { v0: p.name })">
              <Button type="button" variant="ghost" size="icon-sm" :aria-label="t('Запустить сейчас')" @click="runNow(p)">
                <Play class="size-4" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                class="text-destructive hover:bg-[var(--v5b-destructive-soft-bg)] hover:text-[var(--v5b-destructive-soft-fg)]"
                :aria-label="t('Удалить')"
                @click="removePlanner(p)"
              >
                <Trash2 class="size-4" />
              </Button>
            </ButtonGroup>
          </TableCell>
        </TableRow>
        <TableEmpty v-if="!planners.length && !loading" :colspan="6"> {{ t('Планировщиков пока нет') }} </TableEmpty>
      </TableBody>
    </Table>
  </div>

  <!-- модалка создания -->
  <Dialog v-model:open="showCreate">
    <DialogContent>
      <DialogHeader><DialogTitle>{{ t('Новый планировщик') }}</DialogTitle></DialogHeader>
      <div class="flex flex-col gap-3">
        <div class="flex flex-col gap-1.5">
          <Label>{{ t('Название') }}</Label>
          <Input v-model="form.name" :placeholder="t('Например, Ежедневный отчёт')" />
        </div>

        <div class="flex flex-col gap-1.5">
          <Label>{{ t('Тип объекта') }}</Label>
          <Select
            :model-value="form.objectTypeKey"
            @update:model-value="form.objectTypeKey = ($event as string) ?? ''"
          >
            <SelectTrigger class="h-9 text-sm">
              <SelectValue placeholder="—" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem v-for="t in objectTypes" :key="t.key" :value="t.key">{{ t.name }}</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div class="grid grid-cols-[1fr_auto] items-end gap-3">
          <div class="flex flex-col gap-1.5">
            <Label>{{ t('Частота') }}</Label>
            <Select
              :model-value="form.freq"
              @update:model-value="form.freq = ($event as PlannerFreq) ?? 'daily'"
            >
              <SelectTrigger class="h-9 text-sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="daily">{{ t('Ежедневно') }}</SelectItem>
                <SelectItem value="weekly">{{ t('Еженедельно') }}</SelectItem>
                <SelectItem value="monthly">{{ t('Ежемесячно') }}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div class="flex flex-col gap-1.5">
            <Label>{{ t('Интервал') }}</Label>
            <Input
              v-model.number="form.interval"
              type="number"
              min="1"
              step="1"
              class="h-9 w-24 tabular-nums"
            />
          </div>
        </div>

        <div class="flex flex-col gap-1.5">
          <Label>{{ t('Заголовок записи (шаблон)') }}</Label>
          <Input v-model="form.title" :placeholder="t('Например, Отчёт за день')" />
        </div>
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" size="default" @click="closeCreate">{{ t('Отмена') }}</Button>
        <Button type="button" variant="default" size="default" :disabled="!canSave || saving" @click="submitCreate">
          {{ saving ? t('Сохранение…') : t('Сохранить') }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
