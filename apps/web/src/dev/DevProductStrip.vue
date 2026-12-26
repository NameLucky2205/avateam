<script setup lang="ts">
// Продукт — общий отбор раздела (макет Б1, метка 12). Стоит на общих экранах и
// в списке проектов: везде, где проектов показано больше одного.
import { computed } from 'vue';
import { Button } from '@/components/ui/button';
import { PHONE_ROW } from './phone-row';
import type { ProductScope, ProductStrip } from './product-scope';
import { t } from '@/i18n';

const props = defineProps<{ strip: ProductStrip; scope: ProductScope }>();
const emit = defineEmits<{ (e: 'pick', scope: ProductScope): void }>();

const chips = computed<Array<{ key: ProductScope; label: string; hint?: string }>>(() => [
  { key: 'all', label: t('Все продукты') },
  ...props.strip.products.map((p) => ({ key: p.id, label: p.name })),
  ...(props.strip.external ? [{ key: 'external' as const, label: t('Внешние · {v0}', { v0: props.strip.external }) }] : []),
  ...(props.strip.unsorted ? [{
    key: 'unsorted' as const, label: t('Без продукта · {v0}', { v0: props.strip.unsorted }),
    hint: t('Проекты вне продуктов: укажите продукт или отметьте «Сам продукт» в настройках проекта'),
  }] : []),
]);
</script>

<template>
  <div class="flex flex-wrap items-center gap-1.5 text-xs" :class="PHONE_ROW" role="group" :aria-label="t('Продукт')" data-test="product-strip">
    <span class="mr-1 text-muted-foreground">{{ t('Продукт') }}</span>
    <Button
      v-for="chip in chips"
      :key="String(chip.key)"
      type="button"
      variant="outline"
      size="xs"
      :selected="scope === chip.key"
      :aria-pressed="scope === chip.key"
      :title="chip.hint"
      :data-test="`product-chip-${chip.key}`"
      @click="emit('pick', chip.key)"
    >{{ chip.label }}</Button>
  </div>
</template>
