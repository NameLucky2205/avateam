<script setup lang="ts" generic="T extends string | number | null">
// Список выбора из дизайн-системы вместо родного select (GitLab #402). Список
// живёт в портале поверх окон: выбор не закрывает всплывающее окно под ним.
//
// Reka не принимает пустую строку значением пункта, а «Все» и «Не указана» — это
// она и есть; поэтому наружу отдаются исходные значения, внутрь — их запись JSON.
import { computed } from 'vue';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

const props = defineProps<{
  options: ReadonlyArray<{ value: T; label: string; disabled?: boolean }>;
  /** Что написать, когда выбранного значения нет среди пунктов. */
  placeholder?: string;
  disabled?: boolean;
  defaultOpen?: boolean;
}>();
const emit = defineEmits<{ (e: 'change', value: T): void; (e: 'update:open', open: boolean): void }>();
const model = defineModel<T>({ required: true });
defineOptions({ inheritAttrs: false });

const encode = (value: T): string => JSON.stringify(value);
const current = computed(() => props.options.find((o) => o.value === model.value));

function pick(raw: unknown): void {
  const option = props.options.find((o) => encode(o.value) === raw);
  if (!option || option.disabled || option.value === model.value) return;
  model.value = option.value;
  emit('change', option.value);
}

// Набор букв на закрытом списке сразу выбирает пункт, как в родном select: сам
// Reka на закрытом списке только копит буквы. На открытом ищет она.
const TYPING_PAUSE_MS = 1000;
let typed = '';
let typedAt = 0;
function onType(event: KeyboardEvent): void {
  if (props.disabled) return;
  if (event.key.length !== 1 || event.ctrlKey || event.altKey || event.metaKey) return;
  if (event.timeStamp - typedAt > TYPING_PAUSE_MS) typed = '';
  if (event.key === ' ' && typed === '') return;
  typedAt = event.timeStamp;
  typed += event.key.toLocaleLowerCase('ru');
  // Одна и та же буква несколько раз подряд — перебор пунктов на эту букву.
  const query = [...typed].every((c) => c === typed[0]) ? typed[0]! : typed;
  const from = props.options.findIndex((o) => o.value === model.value) + (query.length === 1 ? 1 : 0);
  const start = Math.max(0, from);
  const found = [...props.options.slice(start), ...props.options.slice(0, start)]
    .find((o) => !o.disabled && o.label.toLocaleLowerCase('ru').startsWith(query));
  if (found) pick(encode(found.value));
}
</script>

<template>
  <Select
    :model-value="current ? encode(current.value) : undefined"
    :disabled="disabled"
    :default-open="defaultOpen"
    @update:model-value="pick"
    @update:open="(v) => emit('update:open', v)"
  >
    <SelectTrigger class="h-8 min-w-0 px-2.5 py-0" :disabled="disabled" v-bind="$attrs" @keydown="onType">
      <SelectValue :placeholder="placeholder">{{ current?.label ?? placeholder ?? '' }}</SelectValue>
    </SelectTrigger>
    <!-- Не шире экрана: длинное название доски переносится, а не уходит за край. -->
    <SelectContent
      :collision-padding="8"
      class="max-h-[min(24rem,var(--reka-select-content-available-height))] max-w-[min(24rem,calc(100vw-1rem))]"
    >
      <SelectItem
        v-for="o in options"
        :key="encode(o.value)"
        :value="encode(o.value)"
        :disabled="o.disabled"
        class="break-words"
      >{{ o.label }}</SelectItem>
    </SelectContent>
  </Select>
</template>
