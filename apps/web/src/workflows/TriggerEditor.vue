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
import { t } from '@/i18n';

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
        <span class="size-2 rounded-full bg-[oklch(0.62_0.13_255)]"></span> {{ t('Триггер') }} </CardTitle>
    </CardHeader>
    <CardContent class="flex flex-col gap-4">
      <div role="radiogroup" :aria-label="t('Тип триггера')" class="grid gap-2 sm:grid-cols-3">
        <Button
          v-for="tt in TRIGGER_TYPES"
          :key="tt.value"
          type="button"
          variant="outline"
          size="default"
          role="radio"
          :selected="trigger.type === tt.value"
          :aria-checked="trigger.type === tt.value"
          class="flex h-auto w-full flex-col items-start justify-start gap-1 whitespace-normal p-3 text-left font-normal shadow-none motion-safe:active:translate-y-0"
          @click="emit('change-type', tt.value)"
        >
          <span
            class="flex items-center gap-2 text-sm font-medium"
            :class="trigger.type === tt.value ? 'text-text-accent' : 'text-foreground'"
          >
            <component :is="tt.icon" class="size-4 text-primary" /> {{ t(tt.label) }}
          </span>
          <span class="text-xs text-muted-foreground">{{ t(tt.hint) }}</span>
        </Button>
      </div>

      <!-- record_event: тип объекта + событие -->
      <template v-if="trigger.type === 'record_event'">
        <Separator />
        <div class="grid gap-4 sm:grid-cols-2">
          <div class="flex flex-col gap-1.5">
            <Label>{{ t('Тип объекта') }}</Label>
            <Select
              :model-value="trigger.objectTypeKey || ANY_OBJECT_TYPE"
              @update:model-value="(v) => setObjectType(v === ANY_OBJECT_TYPE ? '' : String(v))"
            >
              <SelectTrigger :aria-label="t('Тип объекта')" class="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem :value="ANY_OBJECT_TYPE">{{ t('Любой тип') }}</SelectItem>
                <SelectItem v-for="ot in objectTypes" :key="ot.key" :value="ot.key">{{ ot.name }}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div class="flex flex-col gap-1.5">
            <Label>{{ t('Событие') }}</Label>
            <Select
              :model-value="trigger.event ?? 'created'"
              @update:model-value="(v) => setEvent(String(v) as WfEvent)"
            >
              <SelectTrigger :aria-label="t('Событие')" class="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem v-for="ev in EVENTS" :key="ev.value" :value="ev.value">{{ t(ev.label) }}</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
      </template>

      <!-- schedule: cron -->
      <template v-else-if="trigger.type === 'schedule'">
        <Separator />
        <div class="flex flex-col gap-1.5">
          <Label>{{ t('Расписание') }}</Label>
          <Input
            :model-value="trigger.cron ?? ''"
            :placeholder="t('0 9 * * * — каждый день в 9:00')"
            class="font-mono text-sm"
            @update:model-value="setCron($event)"
          />
          <!-- Подсказка перечисляет ровно то, что движок умеет: раньше она
               обещала полный cron, и «0 9 * * *» сохранялось, но не
               срабатывало ни разу. -->
          <p class="text-xs leading-snug text-muted-foreground">
            <strong>{{ t('Интервал') }}</strong> {{ t('между запусками:') }} <code class="rounded bg-muted px-1">*/5 * * * *</code> {{ t('— каждые 5 минут,') }} <code class="rounded bg-muted px-1">0 */2 * * *</code> {{ t('— каждые 2 часа. Короткие формы тоже работают:') }} <code class="rounded bg-muted px-1">15m</code>,
            <code class="rounded bg-muted px-1">2h</code>, <code class="rounded bg-muted px-1">1d</code>.
          </p>
          <p class="text-xs leading-snug text-muted-foreground">
            <strong>{{ t('Время суток') }}</strong>:
            <code class="rounded bg-muted px-1">0 9 * * *</code> {{ t('— каждый день в 9:00,') }} <code class="rounded bg-muted px-1">30 8 * * 1-5</code> {{ t('— по будням в 8:30. Считается по времени сервера; первый запуск — в ближайшую точку расписания') }} <em>{{ t('после') }}</em> {{ t('сохранения, задним числом не запускается.') }} </p>
          <p class="text-xs leading-snug text-status-warning-fg"> {{ t('Числа дня месяца и месяца («0 9 1 * *») не поддерживаются — такое расписание не будет сохранено.') }} </p>
        </div>
      </template>
    </CardContent>
  </Card>
</template>
