<script setup lang="ts">
import { ref, watch } from 'vue';
import type { DataTagField } from '../../api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Plus, Trash2 } from '@/components/icons';
import { SUBFIELD_TYPES, isValidKey, slugifyKey } from './data-tag-helpers';
import { t } from '@/i18n';

const props = defineProps<{ fields: DataTagField[] }>();
const emit = defineEmits<{ (e: 'commit', fields: DataTagField[]): void }>();

// Локальная редактируемая копия: правки накапливаются и фиксируются в родителе
// явным «commit» (по blur/change), чтобы не дёргать API на каждый символ.
const draft = ref<DataTagField[]>(clone(props.fields));

function clone(list: DataTagField[]): DataTagField[] {
  return list.map((f) => ({ ...f }));
}

watch(
  () => props.fields,
  (next) => { draft.value = clone(next); },
);

function update(index: number, patch: Partial<DataTagField>): void {
  draft.value = draft.value.map((f, i) => (i === index ? { ...f, ...patch } : f));
}

function setLabel(index: number, label: string): void {
  const field = draft.value[index];
  if (!field) return;
  // Ключ автоген только пока пользователь не задал его вручную.
  const autoKey = !field.key || field.key === slugifyKey(field.label ?? '');
  update(index, autoKey ? { label, key: slugifyKey(label) } : { label });
}

function setKey(index: number, raw: string): void {
  update(index, { key: slugifyKey(raw) });
}

function addField(): void {
  draft.value = [...draft.value, { key: '', label: '', type: 'string', required: false }];
}

function removeField(index: number): void {
  draft.value = draft.value.filter((_, i) => i !== index);
  commit();
}

function hasError(field: DataTagField): boolean {
  return field.key.length === 0 || !isValidKey(field.key);
}

const duplicateKeys = ref<Set<string>>(new Set());

function recomputeDuplicates(): void {
  const seen = new Set<string>();
  const dups = new Set<string>();
  for (const f of draft.value) {
    if (!f.key) continue;
    if (seen.has(f.key)) dups.add(f.key);
    seen.add(f.key);
  }
  duplicateKeys.value = dups;
}

/** Зафиксировать валидное состояние в родителе (он сохранит на сервер). */
function commit(): void {
  recomputeDuplicates();
  const valid = draft.value.every((f) => !hasError(f)) && duplicateKeys.value.size === 0;
  if (!valid) return;
  emit('commit', draft.value.map((f) => ({ ...f })));
}
</script>

<template>
  <div class="flex flex-col gap-3">
    <div class="flex items-center justify-between">
      <h4 class="text-sm font-semibold text-foreground">{{ t('Подполя метки') }}</h4>
      <Button variant="outline" size="sm" @click="addField">
        <Plus class="size-4" /> {{ t('Подполе') }} </Button>
    </div>

    <ul class="flex flex-col gap-2">
      <li
        v-for="(field, i) in draft"
        :key="i"
        class="grid grid-cols-[1fr_minmax(8rem,1fr)_minmax(8rem,12rem)_auto_auto] items-center gap-2"
      >
        <Input
          :model-value="field.label ?? ''"
          :placeholder="t('Название')"
          class="h-9"
          @update:model-value="setLabel(i, String($event))"
          @blur="commit"
        />
        <Input
          :model-value="field.key"
          :placeholder="t('ключ')"
          class="h-9 font-mono text-xs"
          :class="hasError(field) || duplicateKeys.has(field.key) ? 'border-destructive' : ''"
          @update:model-value="setKey(i, String($event))"
          @blur="commit"
        />
        <Select
          :model-value="field.type"
          @update:model-value="update(i, { type: String($event) }); commit()"
        >
          <SelectTrigger class="h-9"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem v-for="st in SUBFIELD_TYPES" :key="st.key" :value="st.key">{{ t(st.name) }}</SelectItem>
          </SelectContent>
        </Select>
        <label class="flex items-center gap-1.5 text-xs whitespace-nowrap text-muted-foreground">
          <input
            type="checkbox"
            class="size-4 accent-primary"
            :checked="field.required === true"
            @change="update(i, { required: ($event.target as HTMLInputElement).checked }); commit()"
          /> {{ t('обяз.') }} </label>
        <Button
          variant="ghost"
          size="sm"
          class="text-muted-foreground hover:text-destructive"
          :aria-label="t('Удалить подполе')"
          @click="removeField(i)"
        >
          <Trash2 class="size-4" />
        </Button>
      </li>
      <li v-if="!draft.length" class="rounded-md border border-dashed py-6 text-center text-sm text-muted-foreground"> {{ t('Подполей пока нет') }} </li>
    </ul>

    <p v-if="duplicateKeys.size" class="text-xs text-destructive"> {{ t('Ключи подполей должны быть уникальными.') }} </p>
    <p class="text-xs text-muted-foreground"> {{ t('Ключ — машинный (только латиница, цифры и «_»). Генерируется из названия, если оставить пустым.') }} </p>
  </div>
</template>
