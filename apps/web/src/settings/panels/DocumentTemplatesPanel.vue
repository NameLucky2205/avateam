<script setup lang="ts">
/**
 * «Настройки → Шаблоны документов»: один вход для обеих систем шаблонов
 * (жучок №202). Было два пункта рядом, и непонятно, какой нужен; здесь части
 * переключаются вкладками, и каждая словами говорит, что из неё получается
 * (template-parts.ts). Тяжёлые конструкторы — лениво, как и раньше.
 */
import { computed, defineAsyncComponent, ref, watch } from 'vue';
import { SegmentedControl, type SegmentedOption } from '@/components/ui/segmented-control';
import { readHash, writeHash } from '../../records/view-hash';
import { TEMPLATE_PARTS, templatePartOf, type TemplatePart } from '../template-parts';
import { t } from '@/i18n';

const ContractTemplatesPanel = defineAsyncComponent(() => import('./ContractTemplatesPanel.vue'));
const DocumentTemplatesConstructor = defineAsyncComponent(() => import('../../constructors/DocumentTemplatesConstructor.vue'));

const PART_OPTIONS = computed<ReadonlyArray<SegmentedOption<TemplatePart>>>(() => TEMPLATE_PARTS.map((item) => ({
  value: item.key,
  label: t(item.label),
})));

const part = ref<TemplatePart>(templatePartOf(readHash('tpl')));
watch(part, value => writeHash('tpl', value));
</script>

<template>
  <div class="space-y-4">
    <SegmentedControl
      v-model="part"
      :options="PART_OPTIONS"
      mode="tab"
      size="default"
      :aria-label="t('Шаблоны документов')"
    />
    <p class="max-w-3xl text-sm text-muted-foreground">{{ TEMPLATE_PARTS.find(item => item.key === part)?.what ? t(TEMPLATE_PARTS.find(item => item.key === part)!.what) : '' }}</p>
    <ContractTemplatesPanel v-if="part === 'word'" />
    <DocumentTemplatesConstructor v-else />
  </div>
</template>
