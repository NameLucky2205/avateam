<script setup lang="ts">
// Встроенная статья «Словарь раздела «Разработка»» (GitLab #420).
import { computed, nextTick, ref, watch } from 'vue';
import { BookOpen, Search } from '@/components/icons';
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import {
  closeGlossary, filterGlossary, glossaryActiveKey, glossaryOpen, type DevGlossaryKey,
} from './dev-glossary';

const query = ref('');
const items = computed(() => filterGlossary(query.value));
const rowRefs = new Map<DevGlossaryKey, HTMLElement>();

function bindRow(key: DevGlossaryKey, el: unknown): void {
  if (el instanceof HTMLElement) rowRefs.set(key, el);
  else rowRefs.delete(key);
}

watch([glossaryOpen, glossaryActiveKey], async ([open, key]) => {
  if (!open) {
    query.value = '';
    return;
  }
  if (!key) return;
  query.value = '';
  await nextTick();
  const target = rowRefs.get(key);
  if (target && typeof target.scrollIntoView === 'function') {
    target.scrollIntoView({ block: 'nearest' });
  }
});

function onOpenChange(next: boolean): void {
  if (!next) closeGlossary();
}
</script>

<template>
  <Dialog :open="glossaryOpen" @update:open="onOpenChange">
    <DialogContent class="flex max-h-[85dvh] flex-col gap-3 sm:max-w-2xl">
      <div class="flex min-h-0 flex-1 flex-col gap-3" data-test="dev-glossary-dialog">
        <DialogHeader>
          <DialogTitle class="flex items-center gap-2">
            <BookOpen class="size-4 text-primary" aria-hidden="true" />
            Словарь раздела «Разработка»
          </DialogTitle>
          <DialogDescription>
            Одно слово — одно значение во всей ERP. Одни и те же термины работают в проектах, бэклоге, спринтах и релизах.
          </DialogDescription>
        </DialogHeader>

        <div class="relative">
          <Search class="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <input
            v-model="query"
            type="search"
            data-test="glossary-search"
            aria-label="Поиск по словарю"
            placeholder="Найти термин: релиз, веха, спринт, вне плана…"
            class="h-8 w-full rounded-md border border-control bg-background pl-8 pr-3 text-xs outline-none transition-colors focus:border-primary"
          />
        </div>

        <div class="min-h-0 flex-1 overflow-y-auto pr-1">
          <dl v-if="items.length" class="space-y-2">
            <div
              v-for="item in items"
              :key="item.key"
              :ref="(el) => bindRow(item.key, el)"
              :data-test="`glossary-term-${item.key}`"
              class="rounded-md border p-3 text-xs transition-colors"
              :class="glossaryActiveKey === item.key
                ? 'border-primary/50 bg-primary/5'
                : 'border-border/80 bg-card'"
            >
              <div class="flex flex-wrap items-baseline justify-between gap-2">
                <dt class="text-sm font-semibold text-foreground">{{ item.term }}</dt>
                <span class="text-[11px] text-muted-foreground">{{ item.screens }}</span>
              </div>
              <dd class="mt-1 leading-snug text-foreground">{{ item.short }}</dd>
              <dd class="mt-1 leading-snug text-muted-foreground">{{ item.rule }}</dd>
            </div>
          </dl>
          <p v-else class="py-8 text-center text-xs text-muted-foreground" data-test="glossary-empty">
            По запросу «{{ query }}» ничего не нашлось.
          </p>

          <div class="mt-3 rounded-md border border-border/70 bg-muted/40 p-3 text-xs text-muted-foreground">
            <p class="font-medium text-foreground">Каких слов не используем</p>
            <p class="mt-1 leading-snug">
              Вместо «милстоун» — «веха» или «релиз»; вместо «этап» — «статус» задачи и «состояние» релиза;
              входящая очередь разработки называется «Разбор».
            </p>
          </div>
        </div>
      </div>
    </DialogContent>
  </Dialog>
</template>
