<script setup lang="ts">
import { computed, ref } from 'vue';
import { GLASS_ICON_NAMES, type GlassIconName, type GlassIconVariant } from '@avateam/design-kit';
import { GlassIcon, Search } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SegmentedControl, type SegmentedOption } from '@/components/ui/segmented-control';
import { Toolbar, ToolbarGroup } from '@/components/ui/toolbar';
import { toast } from '@/components/ui/sonner';
import { t } from '@/i18n';

const VARIANT_OPTIONS: readonly SegmentedOption<GlassIconVariant>[] = [
  { value: 'glass', label: 'Glass (V5-B)' },
  { value: 'mono', label: 'Mono' },
];

const iconQuery = ref('');
const iconVariant = ref<GlassIconVariant>('glass');

const filteredIcons = computed<readonly GlassIconName[]>(() => {
  const q = iconQuery.value.trim().toLowerCase();
  if (!q) return GLASS_ICON_NAMES;
  return GLASS_ICON_NAMES.filter((name) => name.toLowerCase().includes(q));
});

async function copySnippet(name: GlassIconName): Promise<void> {
  const snippet = iconVariant.value === 'mono'
    ? `<GlassIcon name="${name}" variant="mono" :size="18" />`
    : `<GlassIcon name="${name}" :size="18" />`;
  try {
    await navigator.clipboard.writeText(snippet);
    toast.success(t('Скопировано: {v0}', { v0: snippet }));
  } catch {
    toast.info(snippet);
  }
}
</script>

<template>
  <div class="space-y-3" data-test="ui-kit-icons-section">
    <Toolbar :aria-label="t('Поиск и режим значков V5-B')">
      <ToolbarGroup class="min-w-[14rem] flex-1">
        <div class="relative min-w-0 flex-1">
          <Search class="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            v-model="iconQuery"
            :placeholder="t('Поиск среди 257 значков (mail, shield, tasks…)')"
            :aria-label="t('Поиск значков V5-B')"
            class="h-8 pl-8 text-xs"
          />
        </div>
      </ToolbarGroup>
      <ToolbarGroup align="end">
        <SegmentedControl
          v-model="iconVariant"
          :options="VARIANT_OPTIONS"
          size="xs"
          :aria-label="t('Стиль значков')"
        />
        <span class="text-xs tabular-nums text-muted-foreground">
          {{ filteredIcons.length }} / {{ GLASS_ICON_NAMES.length }}
        </span>
      </ToolbarGroup>
    </Toolbar>

    <div class="grid max-h-[30rem] grid-cols-2 gap-1.5 overflow-y-auto p-0.5 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8">
      <Button
        v-for="name in filteredIcons"
        :key="name"
        type="button"
        variant="outline"
        size="sm"
        class="h-auto min-w-0 flex-col gap-1.5 px-2 py-2.5 text-center font-normal focus-visible:focus-ring-inset"
        :title="t('Скопировать <GlassIcon name=\x22{v0}\x22 />', { v0: name })"
        @click="copySnippet(name)"
      >
        <GlassIcon :name="name" :size="22" :variant="iconVariant" />
        <span class="w-full truncate text-[11px] text-muted-foreground">{{ name }}</span>
      </Button>
    </div>
  </div>
</template>
