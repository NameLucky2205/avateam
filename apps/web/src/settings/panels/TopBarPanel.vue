<script setup lang="ts">
// Настройка верхней панели разделов: порядок групп, порядок разделов внутри
// группы (стрелки) и какие разделы скрыть. Личное, хранится в браузере и на
// сервере (nav-prefs). Каталог доступных разделов публикует App.vue — здесь
// показываем ровно то, к чему у пользователя есть доступ.
import { computed } from 'vue';
import {
  navHidden, catalogGroups, moveGroup, moveItem, toggleHidden, resetHidden, isHidden,
} from '../../nav-prefs';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import { ChevronUp, ChevronDown, ChevronLeft, ChevronRight, Eye, EyeOff, RotateCcw } from '@/components/icons';
import { t as tr } from '@/i18n';

// Группы и разделы в текущем личном порядке, вместе со скрытыми.
const groups = computed(() => {
  const list = catalogGroups();
  return list.map((g, gi) => ({
    key: g.key,
    label: g.label,
    isFirst: gi === 0,
    isLast: gi === list.length - 1,
    allHidden: g.items.every((t) => isHidden(t.key)),
    items: g.items.map((t, i) => ({
      key: t.key,
      label: t.label,
      hidden: isHidden(t.key),
      isFirst: i === 0,
      isLast: i === g.items.length - 1,
    })),
  }));
});

const hasHidden = computed(() => navHidden.value.length > 0);

const arrowClass = 'size-6 rounded text-muted-foreground hover:text-foreground disabled:opacity-30 [&_svg:not(.v5b-glass-icon)]:size-3.5';
</script>

<template>
  <div class="flex flex-col gap-3">
    <p class="text-xs text-muted-foreground"> {{ tr('Разделы собраны в группы. Нажатие на группу в шапке открывает раздел, где вы были в ней последним, стрелка рядом — список разделов группы. Здесь можно поменять порядок групп и разделов внутри них и скрыть ненужные разделы (сам раздел остаётся доступен по ссылке и поиску). Группа, в которой все разделы скрыты, из шапки уходит. Настройка личная — у каждого своя.') }} </p>

    <ul class="flex flex-col gap-2">
      <li
        v-for="g in groups"
        :key="g.key"
        class="rounded-lg border border-border"
        :class="g.allHidden ? 'opacity-60' : ''"
      >
        <div class="flex items-center gap-2 border-b border-border bg-muted/40 px-3 py-1.5">
          <span class="min-w-0 flex-1 truncate text-sm font-semibold">{{ g.label }}</span>
          <ButtonGroup :attached="false" class="gap-0.5" :aria-label="tr('Порядок группы «{v0}»', { v0: g.label })">
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              :class="arrowClass"
              :disabled="g.isFirst"
              :aria-label="tr('Группу «{v0}» левее', { v0: g.label })"
              :title="tr('Группу левее')"
              @click="moveGroup(g.key, -1)"
            ><ChevronLeft class="size-3.5" /></Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              :class="arrowClass"
              :disabled="g.isLast"
              :aria-label="tr('Группу «{v0}» правее', { v0: g.label })"
              :title="tr('Группу правее')"
              @click="moveGroup(g.key, 1)"
            ><ChevronRight class="size-3.5" /></Button>
          </ButtonGroup>
        </div>
        <ul class="divide-y divide-border">
          <li
            v-for="row in g.items"
            :key="row.key"
            class="flex items-center gap-2 px-3 py-2 text-sm"
            :class="row.hidden ? 'opacity-50' : ''"
          >
            <ButtonGroup :attached="false" class="gap-0.5" :aria-label="tr('Порядок раздела «{v0}»', { v0: row.label })">
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                :class="arrowClass"
                :disabled="row.isFirst"
                :aria-label="tr('«{v0}» выше в группе', { v0: row.label })"
                :title="tr('Выше в группе')"
                @click="moveItem(row.key, -1)"
              ><ChevronUp class="size-3.5" /></Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                :class="arrowClass"
                :disabled="row.isLast"
                :aria-label="tr('«{v0}» ниже в группе', { v0: row.label })"
                :title="tr('Ниже в группе')"
                @click="moveItem(row.key, 1)"
              ><ChevronDown class="size-3.5" /></Button>
            </ButtonGroup>
            <span class="min-w-0 flex-1 truncate font-medium">{{ row.label }}</span>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              class="gap-1 px-2 text-xs [&_svg:not(.v5b-glass-icon)]:size-3.5"
              :class="row.hidden ? 'text-muted-foreground hover:text-foreground' : 'text-primary hover:bg-primary/10 hover:text-primary'"
              :title="row.hidden ? tr('Показать в панели') : tr('Скрыть из панели')"
              @click="toggleHidden(row.key)"
            >
              <component :is="row.hidden ? EyeOff : Eye" class="size-3.5" />
              {{ row.hidden ? tr('Скрыт') : tr('Виден') }}
            </Button>
          </li>
        </ul>
      </li>
    </ul>

    <p class="text-xs text-muted-foreground"> {{ tr('«Ассистент» открывается кнопкой ✦ справа в шапке, «Администрирование» — из меню под аватаром.') }} </p>

    <div v-if="hasHidden">
      <Button
        type="button"
        variant="outline"
        size="xs"
        class="gap-1.5 text-muted-foreground hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
        @click="resetHidden"
      >
        <RotateCcw class="size-3.5" /> {{ tr('Показать все скрытые') }} </Button>
    </div>
  </div>
</template>
