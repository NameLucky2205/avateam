<script setup lang="ts">
import { confirmAction } from '@/lib/action-help';
// Блок «Метки» в левом сайдбаре под папками. Самодостаточен: берёт состояние и
// действия из singleton-стора useMail(). Клик по метке → фильтр списка по метке
// (как папка). Inline-создание (имя + выбор цвета), редактирование/удаление через
// меню. Цвета-чипы по бренд-палитре. Без any, иммутабельные обновления.
import { computed, nextTick, ref } from 'vue';
import { useMail } from './use-mail';
import type { MailLabel } from '../api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem,
} from '@/components/ui/dropdown-menu';
import {
  Tag, Plus, MoreHorizontal, Pencil, Trash2, Check, X,
} from '@/components/icons';
import { LABEL_COLORS, labelColor } from './mail-labels';
import { t } from '@/i18n';

const emit = defineEmits<{ select: [] }>();
const mail = useMail();
const { labels, activeLabel } = mail;

// ── inline-создание ──
const creating = ref(false);
const newName = ref('');
const newColor = ref<string>(LABEL_COLORS[5] ?? '#3b82f6');
const nameInput = ref<{ $el?: unknown } | null>(null);

// ref навешан на компонент <Input> (его инстанс), а не на нативный <input> —
// извлекаем настоящий input из корневого элемента и фокусируем безопасно.
function focusNativeInput(r: { $el?: unknown } | null): void {
  const root = r?.$el;
  if (!(root instanceof HTMLElement)) return;
  const el = root.tagName === 'INPUT' ? root : root.querySelector('input');
  if (el instanceof HTMLInputElement) el.focus();
}

async function startCreate(): Promise<void> {
  creating.value = true;
  newName.value = '';
  newColor.value = LABEL_COLORS[5] ?? '#3b82f6';
  await nextTick();
  focusNativeInput(nameInput.value);
}

function cancelCreate(): void {
  creating.value = false;
  newName.value = '';
}

async function submitCreate(): Promise<void> {
  const name = newName.value.trim();
  if (!name) return;
  if (await mail.createLabel(name, newColor.value)) cancelCreate();
}

// ── inline-редактирование ──
const editingId = ref<number | null>(null);
const editName = ref('');
const editColor = ref<string>('#3b82f6');
const editInput = ref<{ $el?: unknown } | null>(null);

async function startEdit(label: MailLabel): Promise<void> {
  editingId.value = label.id;
  editName.value = label.name;
  editColor.value = labelColor(label);
  await nextTick();
  focusNativeInput(editInput.value);
}

function cancelEdit(): void {
  editingId.value = null;
  editName.value = '';
}

async function submitEdit(): Promise<void> {
  const id = editingId.value;
  if (id == null) return;
  const name = editName.value.trim();
  if (!name) return;
  if (await mail.updateLabel(id, { name, color: editColor.value })) cancelEdit();
}

async function removeLabel(id: number): Promise<void> {
  const label = labels.value.find((l) => l.id === id);
  if (!(await confirmAction(t('Удалить метку «{v0}»?', { v0: label?.name ?? '' }), { effect: t('Метка будет удалена.'), scope: t('Её отметки на письмах и правила для этой метки. Сами письма останутся.'), undo: t('Восстановления нет; метку и правила можно создать заново.') }))) return;
  await mail.deleteLabel(id);
}

const hasLabels = computed<boolean>(() => labels.value.length > 0);
</script>

<template>
  <section class="border-t border-border/70 pt-1.5">
    <header class="flex items-center gap-1.5 px-2 pb-0.5">
      <Tag class="size-3.5 text-muted-foreground" />
      <span class="flex-1 text-xs font-medium text-muted-foreground">{{ t('Метки') }}</span>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        class="min-h-6 min-w-6 size-6 text-muted-foreground hover:text-foreground"
        :title="t('Создать метку')"
        :aria-label="t('Создать метку')"
        @click="startCreate"
      >
        <Plus class="size-4" />
      </Button>
    </header>

    <!-- inline-создание -->
    <form
      v-if="creating"
      class="mb-1 space-y-1.5 rounded-lg bg-muted/40 p-2"
      @submit.prevent="submitCreate"
    >
      <Input
        ref="nameInput"
        v-model="newName"
        :placeholder="t('Название метки')"
        class="h-8 text-sm"
        maxlength="40"
        @keydown.esc="cancelCreate"
      />
      <div class="flex flex-wrap items-center gap-1">
        <Button
          v-for="c in LABEL_COLORS"
          :key="c"
          type="button"
          variant="ghost"
          size="icon-xs"
          class="size-6 rounded-full p-0 transition-transform hover:scale-110 hover:bg-transparent active:bg-transparent enabled:aria-[pressed=true]:border-transparent enabled:aria-[pressed=true]:bg-transparent"
          :aria-label="t('Цвет метки {v0}', { v0: c })"
          :aria-pressed="newColor === c"
          :title="c"
          @click="newColor = c"
        >
          <span
            class="size-4 rounded-full border"
            :class="newColor === c ? 'border-foreground ring-2 ring-ring/40' : 'border-transparent'"
            :style="{ backgroundColor: c }"
          ></span>
        </Button>
      </div>
      <div class="flex items-center justify-end gap-1">
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          class="text-muted-foreground hover:text-foreground"
          :title="t('Отмена')"
          :aria-label="t('Отмена')"
          @click="cancelCreate"
        >
          <X class="size-4" />
        </Button>
        <Button
          type="submit"
          size="icon-xs"
          :disabled="!newName.trim()"
          :title="t('Создать')"
          :aria-label="t('Создать')"
        >
          <Check class="size-4" />
        </Button>
      </div>
    </form>

    <!-- список меток -->
    <ul v-if="hasLabels" class="flex flex-col gap-0.5">
      <li v-for="l in labels" :key="l.id">
        <!-- редактирование -->
        <form
          v-if="editingId === l.id"
          class="space-y-1.5 rounded-lg bg-muted/40 p-2"
          @submit.prevent="submitEdit"
        >
          <Input
            ref="editInput"
            v-model="editName"
            class="h-8 text-sm"
            maxlength="40"
            @keydown.esc="cancelEdit"
          />
          <div class="flex flex-wrap items-center gap-1">
            <Button
              v-for="c in LABEL_COLORS"
              :key="c"
              type="button"
              variant="ghost"
              size="icon-xs"
              class="size-6 rounded-full p-0 transition-transform hover:scale-110 hover:bg-transparent active:bg-transparent enabled:aria-[pressed=true]:border-transparent enabled:aria-[pressed=true]:bg-transparent"
              :aria-label="t('Цвет метки {v0}', { v0: c })"
              :aria-pressed="editColor === c"
              @click="editColor = c"
            >
              <span
                class="size-4 rounded-full border"
                :class="editColor === c ? 'border-foreground ring-2 ring-ring/40' : 'border-transparent'"
                :style="{ backgroundColor: c }"
              ></span>
            </Button>
          </div>
          <div class="flex items-center justify-end gap-1">
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              class="text-muted-foreground hover:text-foreground"
              :title="t('Отмена')"
              :aria-label="t('Отмена')"
              @click="cancelEdit"
            >
              <X class="size-4" />
            </Button>
            <Button
              type="submit"
              size="icon-xs"
              :disabled="!editName.trim()"
              :title="t('Сохранить')"
              :aria-label="t('Сохранить')"
            >
              <Check class="size-4" />
            </Button>
          </div>
        </form>

        <!-- строка метки -->
        <div
          v-else
          class="group flex items-center gap-1 rounded-lg"
        >
          <Button
            type="button"
            variant="ghost"
            size="sm"
            :selected="activeLabel === l.id"
            class="h-auto min-h-7 min-w-0 flex-1 justify-start gap-2 px-2 py-1 text-left text-sm"
            :class="activeLabel === l.id ? 'font-medium' : 'font-normal text-foreground'"
            @click="mail.selectLabel(l.id); emit('select')"
          >
            <span class="size-2.5 shrink-0 rounded-full" :style="{ backgroundColor: labelColor(l) }"></span>
            <span class="min-w-0 flex-1 truncate">{{ l.name }}</span>
          </Button>

          <DropdownMenu>
            <DropdownMenuTrigger as-child>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                class="min-h-6 min-w-6 size-6 shrink-0 text-muted-foreground opacity-0 transition-opacity hover:text-foreground group-hover:opacity-100 focus:opacity-100 max-md:opacity-100"
                :title="t('Действия')"
                :aria-label="t('Действия с меткой {v0}', { v0: l.name })"
              >
                <MoreHorizontal class="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" class="w-40">
              <DropdownMenuItem @select="startEdit(l)">
                <Pencil class="size-4" /> {{ t('Переименовать') }} </DropdownMenuItem>
              <DropdownMenuItem class="text-destructive" @select="removeLabel(l.id)">
                <Trash2 class="size-4" /> {{ t('Удалить') }} </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </li>
    </ul>

    <p v-else-if="!creating" class="px-2 py-2 text-xs text-muted-foreground"> {{ t('Создайте метку, чтобы группировать письма и настраивать правила.') }} </p>
  </section>
</template>
