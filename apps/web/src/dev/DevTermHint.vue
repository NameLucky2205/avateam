<script setup lang="ts">
// Короткая подсказка ⓘ по термину словаря «Разработки» прямо на экране (GitLab #420).
import { computed, ref } from 'vue';
import { BookOpen, Info } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { glossaryTerm, openGlossary, type DevGlossaryKey } from './dev-glossary';
import { t } from '@/i18n';

const props = defineProps<{ term: DevGlossaryKey }>();
const open = ref(false);
const entry = computed(() => glossaryTerm(props.term));

function showFullGlossary(): void {
  open.value = false;
  openGlossary(props.term);
}
</script>

<template>
  <Popover v-model:open="open">
    <PopoverTrigger as-child>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        :data-test="`term-hint-${term}`"
        :aria-label="t('Что значит «{v0}»', { v0: entry.term })"
        :title="t('Что значит «{v0}»', { v0: entry.term })"
        class="size-5 shrink-0 rounded-full text-muted-foreground hover:bg-muted hover:text-foreground motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-3.5"
      >
        <Info class="size-3.5" aria-hidden="true" />
      </Button>
    </PopoverTrigger>
    <PopoverContent align="start" class="w-72 p-3 text-xs">
      <div class="space-y-2" :data-test="`term-hint-popover-${term}`">
        <div class="space-y-1">
          <p class="font-semibold text-foreground">{{ entry.term }}</p>
          <p class="leading-snug text-foreground">{{ entry.short }}</p>
          <p class="leading-snug text-muted-foreground">{{ entry.rule }}</p>
        </div>
        <div class="border-t border-border/60 pt-2">
          <Button
            type="button"
            variant="link"
            size="xs"
            data-test="term-hint-open-glossary"
            class="h-auto gap-1.5 border-0 p-0 text-xs font-medium [&_svg:not(.v5b-glass-icon)]:size-3.5"
            @click="showFullGlossary"
          >
            <BookOpen class="size-3.5" aria-hidden="true" /> {{ t('Открыть словарь раздела') }} </Button>
        </div>
      </div>
    </PopoverContent>
  </Popover>
</template>
