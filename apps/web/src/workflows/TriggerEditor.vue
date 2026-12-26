<script setup lang="ts">
// Блок «Триггер» редактора workflow: выбор типа триггера + параметры
// (тип объекта/событие для record_event, cron для schedule). Правки иммутабельны:
// наверх эмитится новый объект WfTrigger.
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Separator } from '@/components/ui/separator';
import {
  TRIGGER_TYPES, EVENTS,
  type WfTrigger, type WfTriggerType, type WfEvent, type KeyName,
} from './workflow-types';

const props = defineProps<{
  trigger: WfTrigger;
  objectTypes: KeyName[];
}>();

const emit = defineEmits<{
  (e: 'change-type', type: WfTriggerType): void;
  (e: 'update', trigger: WfTrigger): void;
}>();

const ANY_OBJECT_TYPE = '__any__';

function setObjectType(key: string): void {
  emit('update', { ...props.trigger, objectTypeKey: key || null });
}
function setEvent(event: WfEvent): void {
  emit('update', { ...props.trigger, event });
}
function setCron(event: unknown): void {
  const cron = typeof event === 'string' ? event : String(event ?? '');
  emit('update', { ...props.trigger, cron });
}
</script>

<template>
  <Card>
    <CardHeader>
      <CardTitle class="flex items-center gap-2 text-base">
        <span class="size-2 rounded-full bg-[oklch(0.62_0.13_255)]"></span> Триггер
      </CardTitle>
    </CardHeader>
    <CardContent class="flex flex-col gap-4">
      <div role="radiogroup" aria-label="Тип триггера" class="grid gap-2 sm:grid-cols-3">
        <Button
          v-for="t in TRIGGER_TYPES"
          :key="t.value"
          type="button"
          variant="outline"
          size="default"
          role="radio"
          :selected="trigger.type === t.value"
          :aria-checked="trigger.type === t.value"
          class="flex h-auto w-full flex-col items-start justify-start gap-1 whitespace-normal p-3 text-left font-normal shadow-none motion-safe:active:translate-y-0"
          @click="emit('change-type', t.value)"
        >
          <span
            class="flex items-center gap-2 text-sm font-medium"
            :class="trigger.type === t.value ? 'text-text-accent' : 'text-foreground'"
          >
            <component :is="t.icon" class="size-4 text-primary" /> {{ t.label }}
          </span>
          <span class="text-xs text-muted-foreground">{{ t.hint }}</span>
        </Button>
      </div>

      <!-- record_event: тип объекта + событие -->
      <template v-if="trigger.type === 'record_event'">
        <Separator />
        <div class="grid gap-4 sm:grid-cols-2">
          <div class="flex flex-col gap-1.5">
            <Label>Тип объекта</Label>
            <Select
              :model-value="trigger.objectTypeKey || ANY_OBJECT_TYPE"
              @update:model-value="(v) => setObjectType(v === ANY_OBJECT_TYPE ? '' : String(v))"
            >
              <SelectTrigger aria-label="Тип объекта" class="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem :value="ANY_OBJECT_TYPE">Любой тип</SelectItem>
                <SelectItem v-for="ot in objectTypes" :key="ot.key" :value="ot.key">{{ ot.name }}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div class="flex flex-col gap-1.5">
            <Label>Событие</Label>
            <Select
              :model-value="trigger.event ?? 'created'"
              @update:model-value="(v) => setEvent(String(v) as WfEvent)"
            >
              <SelectTrigger aria-label="Событие" class="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem v-for="ev in EVENTS" :key="ev.value" :value="ev.value">{{ ev.label }}</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
      </template>

      <!-- schedule: cron -->
      <template v-else-if="trigger.type === 'schedule'">
        <Separator />
        <div class="flex flex-col gap-1.5">
          <Label>Расписание</Label>
          <Input
            :model-value="trigger.cron ?? ''"
            placeholder="0 9 * * * — каждый день в 9:00"
            class="font-mono text-sm"
            @update:model-value="setCron($event)"
          />
          <!-- Подсказка перечисляет ровно то, что движок умеет: раньше она
               обещала полный cron, и «0 9 * * *» сохранялось, но не
               срабатывало ни разу. -->
          <p class="text-xs leading-snug text-muted-foreground">
            <strong>Интервал</strong> между запусками:
            <code class="rounded bg-muted px-1">*/5 * * * *</code> — каждые 5 минут,
            <code class="rounded bg-muted px-1">0 */2 * * *</code> — каждые 2 часа.
            Короткие формы тоже работают: <code class="rounded bg-muted px-1">15m</code>,
            <code class="rounded bg-muted px-1">2h</code>, <code class="rounded bg-muted px-1">1d</code>.
          </p>
          <p class="text-xs leading-snug text-muted-foreground">
            <strong>Время суток</strong>:
            <code class="rounded bg-muted px-1">0 9 * * *</code> — каждый день в 9:00,
            <code class="rounded bg-muted px-1">30 8 * * 1-5</code> — по будням в 8:30.
            Считается по времени сервера; первый запуск — в ближайшую точку
            расписания <em>после</em> сохранения, задним числом не запускается.
          </p>
          <p class="text-xs leading-snug text-status-warning-fg">
            Числа дня месяца и месяца («0 9 1 * *») не поддерживаются —
            такое расписание не будет сохранено.
          </p>
        </div>
      </template>
    </CardContent>
  </Card>
</template>
