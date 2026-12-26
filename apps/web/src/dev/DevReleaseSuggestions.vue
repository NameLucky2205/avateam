<script setup lang="ts">
// «Добавить из бэклога» в сборке релиза (GitLab #392): готовые к спринту сверху.
// Неоценённую сначала оценивают здесь же — иначе непонятно, влезает ли она.
import { computed, ref } from 'vue';
import { api } from '../api';
import type { ReleaseSuggestion, ReleaseSuggestions } from '../api/dev-product-releases';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/sonner';
import { points } from './backlog-rows';
import DevReleaseEstimate from './DevReleaseEstimate.vue';

const props = defineProps<{ releaseId: number; releaseName: string; productName: string; data: ReleaseSuggestions }>();
const emit = defineEmits<{ added: []; estimated: []; 'open-record': [id: number] }>();

const SHOWN = 6;
const all = ref(false);
const items = computed(() => (all.value ? props.data.items : props.data.items.slice(0, SHOWN)));
const busy = ref<number | null>(null);
async function add(task: ReleaseSuggestion): Promise<void> {
  if (busy.value !== null) return;
  busy.value = task.id;
  try {
    await api.devProductReleases.setTasks([task.id], props.releaseId, { fromCard: true });
    toast.success(`Задача добавлена в релиз «${props.releaseName}»`);
    emit('added');
  } catch (e) {
    toast.error(e instanceof Error ? e.message : 'Не удалось добавить задачу в релиз');
  } finally {
    busy.value = null;
  }
}
const note = (t: ReleaseSuggestion): string =>
  [t.projectName === props.productName ? '' : t.projectName, t.lacks.join(', ') || 'готова к спринту'].filter(Boolean).join(' · ');
</script>

<template>
  <section class="overflow-hidden rounded-lg border border-border bg-card" aria-label="Добавить из бэклога" data-test="release-suggestions">
    <header class="flex items-center justify-between gap-3 border-b border-border bg-foreground/5 px-4 py-2.5">
      <h4 class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Добавить из бэклога · готовы {{ data.ready }}</h4>
      <span class="shrink-0 text-xs text-muted-foreground">всего {{ data.total }}</span>
    </header>
    <p v-if="!data.items.length" class="px-4 py-4 text-muted-foreground">В бэклоге продукта нет задач без релиза, которые вы можете менять.</p>
    <ul class="divide-y divide-border">
      <li v-for="t in items" :key="t.id" class="flex items-center gap-3 px-4 py-2.5" :data-test="`release-suggest-${t.id}`">
        <Button
          type="button"
          variant="link"
          size="sm"
          class="block h-auto min-w-0 flex-1 rounded-sm border-0 p-0 text-left text-sm font-normal whitespace-normal text-foreground"
          @click="emit('open-record', t.id)"
        >
          <span class="line-clamp-2 break-words">{{ t.key }} · {{ t.title }}</span>
          <span class="block text-xs text-muted-foreground">{{ note(t) }}</span>
        </Button>
        <span v-if="t.estimate !== null" class="shrink-0 text-xs tabular-nums text-muted-foreground">{{ points(t.estimate) }} оч.</span>
        <DevReleaseEstimate v-else :record-id="t.id" :label="t.key" @saved="emit('estimated')" />
        <Button type="button" size="sm" variant="outline" class="shrink-0" :disabled="busy !== null" :aria-label="`Добавить в релиз ${t.key}`" @click="add(t)">В релиз</Button>
      </li>
    </ul>
    <footer v-if="data.items.length > SHOWN" class="border-t border-border px-2 py-1.5">
      <Button type="button" size="sm" variant="ghost" @click="all = !all">{{ all ? 'Свернуть' : `Показать ещё ${data.items.length - SHOWN}` }}</Button>
    </footer>
  </section>
</template>
