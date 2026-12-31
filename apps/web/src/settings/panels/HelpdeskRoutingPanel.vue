<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { req } from '../../http';
import { api, type Person } from '../../api';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { toast } from '@/components/ui/sonner';
import { ChevronDown } from '@/components/icons';
import TaskRecordPicker from '../../tasks/TaskRecordPicker.vue';
import { t, intlLocale } from '@/i18n';

const props = defineProps<{
  lines: Array<{ botId: number | null; title: string; channel: string | null }>;
  mailboxes: Array<{ id: number; address: string; supportLine: boolean }>;
}>();
const boxes = computed(() => props.mailboxes.filter((box) => box.supportLine));
const bots = (channel: string) => props.lines.filter((line) => line.botId != null && line.channel === channel);
const weekdays = [t('Пн'), t('Вт'), t('Ср'), t('Чт'), t('Пт'), t('Сб'), t('Вс')];
interface Shift { days: number[]; from: string; to: string }
interface DraftOperator { id: number; name: string; skills: string; shift?: Shift }
interface Rule {
  mailboxId: number | null; botId: number | null;
  id: string; name: string; enabled: boolean; channel: string | null; topic: string; clientIds: number[];
  keywords: string[]; skill: string; operatorIds: number[]; responsibleId: number | null;
}
interface Settings { rules: Rule[]; operatorSkills: Array<{ userId: number; skills: string[]; shift?: Shift }>; warningMinutes: number }
const data = ref<Settings>({ rules: [], operatorSkills: [], warningMinutes: 15 });
const staff = ref<Person[]>([]);
const peopleById = ref<Map<number, Person>>(new Map());
const operators = ref<DraftOperator[]>([]);
const words = ref<Record<string, string>>({});
const loading = ref(true);
const busy = ref(false);
const error = ref('');
const ANY_VALUE = '__any__';
const split = (text: string): string[] => text.split(',').map((value) => value.trim()).filter(Boolean);
const activeStaffIds = computed(() => new Set(staff.value.map((person) => person.id)));

function toggleOperator(rule: Rule, userId: number, checked: boolean): void {
  const exists = rule.operatorIds.includes(userId);
  if (checked && !exists) rule.operatorIds = [...rule.operatorIds, userId];
  else if (!checked && exists) rule.operatorIds = rule.operatorIds.filter((id) => id !== userId);
}

function operatorsLabel(rule: Rule): string {
  if (!rule.operatorIds.length) return t('Все сотрудники');
  const names = rule.operatorIds.map((id) => {
    const active = staff.value.find((person) => person.id === id);
    return active ? (active.name || active.login) : unavailableLabel(id);
  });
  if (names.length <= 2) return names.join(', ');
  return t('Выбрано: {v0}', { v0: names.length });
}

function unavailableLabel(userId: number): string {
  const person = peopleById.value.get(userId);
  const name = (person?.name ?? '').trim() || person?.login || '';
  return name
    ? t('{name} (неактивен)', { name })
    : t('Сотрудник №{id} (недоступен)', { id: userId });
}

function unavailableOperators(rule: Rule): number[] {
  return rule.operatorIds.filter((id) => !activeStaffIds.value.has(id));
}

function removeOperator(rule: Rule, userId: number): void {
  rule.operatorIds = rule.operatorIds.filter((id) => id !== userId);
}

async function load(): Promise<void> {
  loading.value = true; error.value = '';
  try {
    const [settings, people] = await Promise.all([req<Settings>('/api/helpdesk/routing'), api.users()]);
    data.value = { ...settings, rules: settings.rules.map((rule) => ({
      ...rule, botId: rule.botId ?? null, mailboxId: rule.mailboxId ?? null,
    })) };
    peopleById.value = new Map(people.map((person) => [person.id, person]));
    staff.value = people.filter((person) => person.kind === 'staff' && person.status === 'active' && person.type === 'user')
      .sort((a, b) => a.name.localeCompare(b.name, intlLocale()));
    const profiles = new Map(settings.operatorSkills.map((profile) => [profile.userId, profile]));
    operators.value = staff.value.map((person) => {
      const profile = profiles.get(person.id);
      return { id: person.id, name: person.name || person.login, skills: profile?.skills.join(', ') ?? '', shift: profile?.shift };
    });
    words.value = Object.fromEntries(settings.rules.map((rule) => [rule.id, rule.keywords.join(', ')]));
  } catch (e) { error.value = e instanceof Error ? e.message : t('Не удалось загрузить правила'); }
  finally { loading.value = false; }
}
onMounted(load);
function toggleShift(operator: DraftOperator): void {
  operator.shift = operator.shift ? undefined : { days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00' };
}
function clearSource(rule: Rule): void {
  rule.botId = null;
  rule.mailboxId = null;
}
function add(): void {
  const id = crypto.randomUUID();
  data.value.rules.push({ id, name: t('Новое правило'), enabled: true, channel: null, topic: '', clientIds: [],
    keywords: [], skill: '', operatorIds: [], responsibleId: null, mailboxId: null, botId: null });
  words.value[id] = '';
}
function move(index: number, direction: number): void {
  const to = index + direction;
  if (to < 0 || to >= data.value.rules.length) return;
  const rules = [...data.value.rules];
  [rules[index], rules[to]] = [rules[to]!, rules[index]!]; data.value.rules = rules;
}
async function save(): Promise<void> {
  if (busy.value) return;
  const invalid = operators.value.find(({ shift }) => shift &&
    (!shift.days.length || !shift.from || !shift.to || shift.from === shift.to));
  if (invalid) {
    toast.error(t('Укажите дни и разное время начала и конца смены для сотрудника «{v0}»', { v0: invalid.name }));
    return;
  }
  busy.value = true;
  try {
    const saved = await req<Settings>('/api/helpdesk/routing', { method: 'PUT', body: JSON.stringify({
      ...data.value,
      rules: data.value.rules.map((rule) => ({ ...rule, keywords: split(words.value[rule.id] ?? '') })),
      operatorSkills: operators.value.map((person) => ({ userId: person.id, skills: split(person.skills), shift: person.shift }))
        .filter((person) => person.skills.length || person.shift),
    }) });
    data.value = { ...saved, rules: saved.rules.map((rule) => ({
      ...rule, botId: rule.botId ?? null, mailboxId: rule.mailboxId ?? null,
    })) };
    toast.success(t('Правила распределения сохранены'));
  } catch (e) { toast.error(e instanceof Error ? e.message : t('Не удалось сохранить правила')); }
  finally { busy.value = false; }
}
</script>

<template>
  <section class="space-y-3 rounded-lg border p-4">
    <h3 class="text-sm font-medium">{{ t('Правила распределения и предупреждения SLA') }}</h3>
    <p class="text-xs text-muted-foreground">{{ t('При включённом автораспределении срабатывает первое подходящее правило сверху. Все заполненные условия должны совпасть; достаточно любого из ключевых слов. Исполнитель выбирается среди операторов линии с нужным навыком. Нет подходящего оператора — обращение остаётся в очереди.') }}</p>
    <p v-if="loading" class="text-sm text-muted-foreground" role="status">{{ t('Загрузка…') }}</p>
    <Banner v-else-if="error" tone="danger">
      {{ error }}
      <template #actions>
        <Button type="button" variant="destructive-soft" size="xs" @click="load">{{ t('Повторить') }}</Button>
      </template>
    </Banner>
    <template v-else>
      <label class="block max-w-xs text-xs text-muted-foreground">{{ t('Предупредить за рабочие минуты до SLA (0 — выключить)') }}<Input v-model.number="data.warningMinutes" type="number" min="0" max="10080" /></label>
      <p class="text-xs text-muted-foreground">{{ t('Новый интервал применяется при следующей постановке срока SLA. Просроченное назначенное обращение эскалируется ответственному из правила, а если он не задан — руководителям.') }}</p>
      <details class="rounded-md border p-3">
        <summary class="cursor-pointer text-sm">{{ t('Навыки и смены операторов') }}</summary>
        <p class="my-2 text-xs text-muted-foreground"> {{ t('Смена ограничивает только автоматическое назначение. Без смены оператор доступен круглосуточно. Отметьте дни начала смены по времени организации. Если конец раньше начала, смена заканчивается на следующий день.') }} </p>
        <fieldset v-for="person in operators" :key="person.id" class="mb-2 space-y-2 border-t pt-2 text-xs">
          <legend class="px-1 font-medium">{{ person.name }}</legend>
          <div class="grid items-end gap-2 sm:grid-cols-2">
            <label>{{ t('Навыки через запятую') }}<Input v-model="person.skills" /></label>
            <label class="flex h-9 items-center gap-2">
              <input :checked="!!person.shift" type="checkbox" :aria-label="person.name + t(', учитывать смену')" @change="toggleShift(person)" /> {{ t('Учитывать смену') }} </label>
          </div>
          <div v-if="person.shift" class="flex flex-wrap items-center gap-3">
            <label v-for="(day, i) in weekdays" :key="day" class="flex items-center gap-1">
              <input v-model="person.shift.days" type="checkbox" :value="i + 1" />{{ day }}
            </label>
            <label>{{ t('Начало') }} <input v-model="person.shift.from" type="time" class="rounded border bg-background p-1" /></label>
            <label>{{ t('Конец') }} <input v-model="person.shift.to" type="time" class="rounded border bg-background p-1" /></label>
          </div>
        </fieldset>
      </details>
      <div v-for="(rule, index) in data.rules" :key="rule.id" class="space-y-2 rounded-md border p-3">
        <div class="flex flex-wrap items-center gap-2"><label class="flex items-center gap-1 text-xs"><input v-model="rule.enabled" type="checkbox" />{{ t('Включено') }}</label><span class="text-xs text-muted-foreground">{{ t('Приоритет') }} {{ index + 1 }}</span><Button size="sm" variant="ghost" :disabled="index === 0" @click="move(index, -1)">{{ t('Выше') }}</Button><Button size="sm" variant="ghost" :disabled="index === data.rules.length - 1" @click="move(index, 1)">{{ t('Ниже') }}</Button><Button size="sm" variant="ghost" @click="data.rules = data.rules.filter((item) => item.id !== rule.id)">{{ t('Удалить правило') }}</Button></div>
        <label class="block text-xs text-muted-foreground">{{ t('Название правила') }}<Input v-model="rule.name" maxlength="120" /></label>
        <div class="grid gap-2 sm:grid-cols-2">
          <div class="space-y-1 text-xs text-muted-foreground">
            <span>{{ t('Канал') }}</span>
            <Select
              :model-value="rule.channel ?? ANY_VALUE"
              @update:model-value="(v) => { rule.channel = v === ANY_VALUE || v == null ? null : String(v); clearSource(rule); }"
            >
              <SelectTrigger class="text-foreground" :aria-label="t('Канал')">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem :value="ANY_VALUE">{{ t('Любой') }}</SelectItem>
                <SelectItem value="email">{{ t('Почта') }}</SelectItem>
                <SelectItem value="telegram">Telegram</SelectItem>
                <SelectItem value="max">MAX</SelectItem>
                <SelectItem value="whatsapp">WhatsApp</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <label class="block text-xs text-muted-foreground">{{ t('Тема содержит') }}<Input v-model="rule.topic" maxlength="300" /></label>
        </div>
        <div v-if="rule.channel === 'email'" class="space-y-1 text-xs text-muted-foreground">
          <span>{{ t('Ящик поддержки') }}</span>
          <Select
            :model-value="rule.mailboxId != null ? String(rule.mailboxId) : ANY_VALUE"
            @update:model-value="(v) => { rule.mailboxId = v === ANY_VALUE || v == null ? null : Number(v); }"
          >
            <SelectTrigger class="text-foreground" :aria-label="t('Ящик поддержки')">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem :value="ANY_VALUE">{{ t('Любой ящик') }}</SelectItem>
              <SelectItem v-if="rule.mailboxId != null && !boxes.some(box => box.id === rule.mailboxId)" :value="String(rule.mailboxId)" disabled> {{ t('Ящик №') }}{{ rule.mailboxId }} {{ t('недоступен') }} </SelectItem>
              <SelectItem v-for="box in boxes" :key="box.id" :value="String(box.id)">{{ box.address }} · №{{ box.id }}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div v-else-if="rule.channel" class="space-y-1 text-xs text-muted-foreground">
          <span>{{ t('Линия') }}</span>
          <Select
            :model-value="rule.botId != null ? String(rule.botId) : ANY_VALUE"
            @update:model-value="(v) => { rule.botId = v === ANY_VALUE || v == null ? null : Number(v); }"
          >
            <SelectTrigger class="text-foreground" :aria-label="t('Линия')">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem :value="ANY_VALUE">{{ t('Любая линия') }}</SelectItem>
              <SelectItem v-if="rule.botId != null && !bots(rule.channel).some(line => line.botId === rule.botId)" :value="String(rule.botId)" disabled> {{ t('Линия №') }}{{ rule.botId }} {{ t('недоступна') }} </SelectItem>
              <SelectItem v-for="line in bots(rule.channel)" :key="line.botId ?? 0" :value="String(line.botId)">{{ line.title }} · №{{ line.botId }}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <TaskRecordPicker v-model="rule.clientIds" :types="['contact', 'counterparty']" :label="t('Клиенты (пусто — любые)')" multiple />
        <div class="grid gap-2 sm:grid-cols-2"><label class="block text-xs text-muted-foreground">{{ t('Ключевые слова через запятую') }}<Input v-model="words[rule.id]" /></label><label class="block text-xs text-muted-foreground">{{ t('Нужный навык') }}<Input v-model="rule.skill" maxlength="80" :placeholder="t('Любой навык')" /></label></div>
        <div class="grid gap-2 sm:grid-cols-2">
          <div class="space-y-1">
            <span class="block text-xs text-muted-foreground">{{ t('Операторы (пусто — вся линия)') }}</span>
            <Popover>
              <PopoverTrigger as-child>
                <Button
                  type="button"
                  variant="outline"
                  class="h-9 w-full justify-between px-3 text-sm font-normal"
                  :aria-label="t('Операторы (пусто — вся линия)')"
                >
                  <span class="truncate">{{ operatorsLabel(rule) }}</span>
                  <ChevronDown class="size-4 shrink-0 opacity-50" />
                </Button>
              </PopoverTrigger>
              <PopoverContent align="start" class="max-h-64 w-64 overflow-y-auto p-2">
                <p v-if="!staff.length && !unavailableOperators(rule).length" class="px-2 py-1 text-xs text-muted-foreground">
                  {{ t('Нет доступных сотрудников для выбора') }}
                </p>
                <div v-else class="space-y-1">
                  <div
                    v-for="uid in unavailableOperators(rule)"
                    :key="'inactive-' + uid"
                    class="flex items-center gap-2 rounded px-1.5 py-1 text-xs text-muted-foreground opacity-70"
                  >
                    <Checkbox :model-value="true" disabled />
                    <span class="truncate">{{ unavailableLabel(uid) }}</span>
                  </div>
                  <label
                    v-for="person in staff"
                    :key="person.id"
                    class="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-sm hover:bg-surface-hover"
                  >
                    <Checkbox
                      :model-value="rule.operatorIds.includes(person.id)"
                      @update:model-value="(v) => toggleOperator(rule, person.id, v === true)"
                    />
                    <span class="truncate">{{ person.name || person.login }}</span>
                  </label>
                </div>
              </PopoverContent>
            </Popover>
            <div v-if="unavailableOperators(rule).length" class="space-y-1.5 pt-0.5">
              <Banner
                v-for="uid in unavailableOperators(rule)"
                :key="'badge-' + uid"
                tone="warning"
                class="px-2.5 py-1.5"
              >
                {{ unavailableLabel(uid) }}
                <template #actions>
                  <Button type="button" size="xs" variant="ghost" @click="removeOperator(rule, uid)">{{ t('Убрать') }}</Button>
                </template>
              </Banner>
            </div>
          </div>
          <div class="space-y-1">
            <span class="block text-xs text-muted-foreground">{{ t('Ответственный за эскалацию') }}</span>
            <Select
              :model-value="rule.responsibleId != null ? String(rule.responsibleId) : ANY_VALUE"
              @update:model-value="(v) => { rule.responsibleId = v === ANY_VALUE || v == null ? null : Number(v); }"
            >
              <SelectTrigger :aria-label="t('Ответственный за эскалацию')">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem :value="ANY_VALUE">{{ t('Руководители поддержки') }}</SelectItem>
                <SelectItem v-if="rule.responsibleId != null && !activeStaffIds.has(rule.responsibleId)" :value="String(rule.responsibleId)" disabled>{{ unavailableLabel(rule.responsibleId) }}</SelectItem>
                <SelectItem v-for="person in staff" :key="person.id" :value="String(person.id)">{{ person.name || person.login }}</SelectItem>
              </SelectContent>
            </Select>
            <Banner
              v-if="rule.responsibleId != null && !activeStaffIds.has(rule.responsibleId)"
              tone="warning"
              class="px-2.5 py-1.5"
            >
              {{ unavailableLabel(rule.responsibleId) }}
              <template #actions>
                <Button type="button" size="xs" variant="ghost" @click="rule.responsibleId = null">{{ t('Сбросить') }}</Button>
              </template>
            </Banner>
          </div>
        </div>
      </div>
      <div class="flex flex-wrap gap-2"><Button variant="outline" :disabled="busy || data.rules.length >= 100" @click="add">{{ t('Добавить правило') }}</Button><Button :disabled="busy" @click="save">{{ busy ? t('Сохранение…') : t('Сохранить правила') }}</Button></div>
    </template>
  </section>
</template>
