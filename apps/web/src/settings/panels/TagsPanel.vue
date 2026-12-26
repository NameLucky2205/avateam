<script setup lang="ts">
// Справочник тегов: название, цвет и сколько записей его носит.
//
// Теги набирали в карточке на ходу, и одно и то же жило как «Frontend»,
// «frontend» и «фронт». Здесь их видно списком, можно переименовать разом
// везде (записи обновляются вместе со справочником), задать цвет и убрать
// опечатку. Правка — владельцу и администратору; остальные видят список.
import { computed, onMounted, ref } from 'vue';
import { api, type Tag } from '../../api';
import { currentUser } from '@/auth';
import { toast } from '@/components/ui/sonner';
import { openConfirmDialog } from '@/lib/confirm-dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Loader2, Plus, Trash2, Tag as TagIcon } from '@/components/icons';
import { loadTags } from '../../tags';

const items = ref<Tag[]>([]);
const loading = ref(false);
const busyId = ref<number | null>(null);

const newName = ref('');
const newColor = ref('#3d85c6');

const canEdit = computed(() => {
  const role = currentUser.value?.role;
  return role === 'owner' || role === 'admin';
});

function message(e: unknown): string {
  return e instanceof Error ? e.message : 'Непредвиденная ошибка';
}

async function load(): Promise<void> {
  loading.value = true;
  try {
    items.value = await api.tags();
  } catch (e) {
    toast.error(message(e));
  } finally {
    loading.value = false;
  }
}

async function create(): Promise<void> {
  const name = newName.value.trim();
  if (!name) return;
  try {
    await api.createTag({ name, color: newColor.value });
    newName.value = '';
    await load();
    await loadTags(true);
    toast.success(`Тег «${name}» добавлен`);
  } catch (e) {
    toast.error(message(e));
  }
}

/** Переименование идёт и по записям — об этом говорим прямо в подсказке поля. */
async function rename(tag: Tag, name: string): Promise<void> {
  const next = name.trim();
  if (!next || next === tag.name) return;
  busyId.value = tag.id;
  try {
    const saved = await api.updateTag(tag.id, { name: next });
    await load();
    await loadTags(true);
    toast.success(`Переименован в «${saved.name}» — заодно в ${saved.usage} записях`);
  } catch (e) {
    toast.error(message(e));
    await load();
  } finally {
    busyId.value = null;
  }
}

async function recolor(tag: Tag, color: string): Promise<void> {
  busyId.value = tag.id;
  try {
    await api.updateTag(tag.id, { color });
    await load();
    await loadTags(true);
  } catch (e) {
    toast.error(message(e));
  } finally {
    busyId.value = null;
  }
}

/**
 * Удаление из справочника не трогает записи: тег перестаёт предлагаться и
 * терять цвет, но написанное в карточках остаётся. Снять его и с записей —
 * отдельное подтверждение: это правка чужих карточек.
 */
async function remove(tag: Tag): Promise<void> {
  const alsoRecords = tag.usage > 0 && (await openConfirmDialog({
    title: `Снять тег «${tag.name}» с записей?`,
    message: `Тег «${tag.name}» стоит в ${tag.usage} записях. Можно снять его и с записей или убрать только из справочника, оставив в карточках.`,
    confirmLabel: 'Снять и с записей',
    cancelLabel: 'Только из справочника',
    destructive: true,
  }));
  busyId.value = tag.id;
  try {
    const res = await api.deleteTag(tag.id, alsoRecords);
    await load();
    await loadTags(true);
    toast.success(alsoRecords ? `Снят с ${res.removedFrom} записей` : 'Убран из справочника');
  } catch (e) {
    toast.error(message(e));
  } finally {
    busyId.value = null;
  }
}

onMounted(load);
</script>

<template>
  <section class="space-y-3">
    <div class="flex items-center gap-2 text-xs text-muted-foreground">
      <TagIcon class="size-3.5" aria-hidden="true" />
      <span>Всего тегов: {{ items.length }}</span>
      <Loader2 v-if="loading" class="size-3.5 animate-spin text-muted-foreground" />
    </div>

    <form v-if="canEdit" class="flex flex-wrap items-center gap-2" @submit.prevent="create">
      <input
        v-model="newColor"
        type="color"
        class="h-9 w-10 cursor-pointer rounded-md border border-border bg-background"
        title="Цвет тега"
      />
      <Input v-model="newName" placeholder="Название тега" class="h-9 w-56" />
      <Button type="submit" size="sm" :disabled="!newName.trim()">
        <Plus class="size-4" /> Добавить
      </Button>
    </form>

    <div v-if="items.length" class="rounded-card border border-border bg-card">
      <div
        class="grid grid-cols-[2.5rem_minmax(8rem,1fr)_5rem_2.5rem] items-center gap-2 border-b border-border
               bg-muted/50 px-3 py-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground"
      >
        <span>Цвет</span><span>Название</span><span class="text-right">Записей</span><span></span>
      </div>
      <div class="divide-y divide-border">
        <div
          v-for="t in items"
          :key="t.id"
          class="grid grid-cols-[2.5rem_minmax(8rem,1fr)_5rem_2.5rem] items-center gap-2 px-3 py-1.5"
        >
          <input
            :value="t.color ?? '#8aa0b4'"
            type="color"
            class="h-7 w-8 cursor-pointer rounded border border-border bg-background disabled:opacity-50"
            :disabled="!canEdit || busyId === t.id"
            :title="t.color ? 'Цвет тега' : 'Цвет не задан'"
            @change="recolor(t, ($event.target as HTMLInputElement).value)"
          />
          <input
            :value="t.name"
            class="h-7 min-w-0 rounded border border-transparent bg-transparent px-1.5 text-sm
                   hover:border-border focus:border-primary focus:outline-none disabled:opacity-60"
            :disabled="!canEdit || busyId === t.id"
            title="Переименование меняет тег и во всех записях"
            @keydown.enter.prevent="($event.target as HTMLInputElement).blur()"
            @blur="rename(t, ($event.target as HTMLInputElement).value)"
          />
          <span class="text-right text-xs tabular-nums text-muted-foreground">{{ t.usage }}</span>
          <Button
            v-if="canEdit"
            type="button"
            variant="ghost"
            size="icon-xs"
            class="text-muted-foreground hover:bg-[var(--v5b-destructive-soft-bg)] hover:text-[var(--v5b-destructive-soft-fg)] [&_svg:not(.v5b-glass-icon)]:size-3.5"
            title="Убрать тег"
            aria-label="Убрать тег"
            :disabled="busyId === t.id"
            @click="remove(t)"
          >
            <Trash2 class="size-3.5" />
          </Button>
        </div>
      </div>
    </div>

    <p v-else-if="!loading" class="rounded-lg border border-dashed border-border px-3 py-8 text-center text-sm text-muted-foreground">
      Тегов пока нет. Добавьте первый — он появится в подсказках при вводе в карточке.
    </p>
  </section>
</template>
