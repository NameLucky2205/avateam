<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { HOLIDAY_THEME_LIMIT, type HolidayTheme } from '@avateam/shared';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import { toast } from '@/components/ui/sonner';
import { Pencil, Trash2 } from '@/components/icons';
import { activeHoliday, holidayDialogOpen, holidayError, holidaySaving, holidayState, myHoliday, refreshHolidays, saveCalendar } from './state';
import { createTheme, dateRange, modes, overlap, presets } from './calendar';
import HolidayEditor from './HolidayEditor.vue';
import HolidayPreview from './HolidayPreview.vue';

const editing = ref<HolidayTheme | null>(null);
const deleting = ref<HolidayTheme | null>(null);
const error = ref('');
const calendar = computed(() => [...(holidayState.value?.themes ?? [])].sort((a, b) => a.startDate.localeCompare(b.startDate)));
const isFull = computed(() => calendar.value.length >= HOLIDAY_THEME_LIMIT);
const mode = computed(() => modes.find((option) => option.key === myHoliday.value?.mode)?.label);
onMounted(() => { void refreshHolidays(); });
// При обновлении календаря коллегой нужно заново подтвердить удаление.
watch(() => holidayState.value?.revision, () => { deleting.value = null; });

function status(theme: HolidayTheme): string {
  if (!theme.enabled) return 'Выключен';
  if (theme.id === activeHoliday.value?.id) return 'Сейчас';
  return theme.startDate > holidayState.value!.today ? 'Запланирован' : 'Завершён';
}

async function change(theme: HolidayTheme, remove = false) {
  const state = holidayState.value;
  if (!state?.canManage) return;
  const toggled = { ...theme, enabled: !theme.enabled };
  error.value = remove ? '' : overlap(toggled, state.themes);
  if (error.value) return;
  try {
    await saveCalendar(remove ? state.themes.filter((t) => t.id !== theme.id)
      : state.themes.map((t) => t.id === theme.id ? toggled : t), state.revision);
    deleting.value = null;
    toast.success(remove ? 'Праздник удалён' : toggled.enabled ? 'Показ по расписанию включён' : 'Праздник выключен');
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : 'Не удалось сохранить. Повторите попытку.';
    void refreshHolidays();
  }
}
</script>

<template>
  <div class="space-y-5 text-sm">
    <Banner v-if="holidayError" tone="danger">
      Не удалось обновить календарь. {{ holidayError }}
      <template #actions>
        <Button type="button" variant="outline" size="sm" @click="refreshHolidays">Повторить</Button>
      </template>
    </Banner>
    <template v-if="holidayState">
      <div v-if="activeHoliday && myHoliday">
        <HolidayPreview :theme="activeHoliday" :preferences="myHoliday" />
        <div class="mt-3 flex flex-wrap items-center justify-between gap-2">
          <div class="min-w-0">
            <p class="break-words font-medium">{{ activeHoliday.icon }} {{ activeHoliday.title }}</p>
            <p class="text-xs text-muted-foreground">{{ dateRange(activeHoliday) }} · {{ mode }}</p>
          </div>
          <Button type="button" variant="outline" size="default" @click="holidayDialogOpen = true">Настроить для себя</Button>
        </div>
      </div>
      <p v-else class="text-muted-foreground">Сейчас нет активного праздника. В дни праздника здесь можно выбрать оформление или отключить его для себя.</p>

      <template v-if="holidayState.canManage">
        <section class="border-t pt-4">
          <h3 class="font-semibold">Календарь организации</h3>
          <p class="mt-1 text-xs text-muted-foreground">Обе даты входят в период показа. Часовой пояс организации — {{ holidayState.timeZone }}.</p>
          <Banner v-if="error" tone="danger" class="mt-2 break-words">{{ error }}</Banner>
          <ul class="mt-2 divide-y">
            <li v-for="theme in calendar" :key="theme.id" class="flex flex-wrap items-center gap-2 py-3">
              <span class="grid size-9 place-items-center rounded-lg text-xl" :style="{ backgroundColor: theme.color + '20' }" aria-hidden="true">{{ theme.icon }}</span>
              <div class="min-w-0 flex-1 basis-44">
                <p class="break-words font-medium">{{ theme.title }}</p>
                <span class="text-xs text-muted-foreground">{{ dateRange(theme) }} · {{ status(theme) }}</span>
              </div>
              <Banner v-if="deleting?.id === theme.id" tone="danger" class="w-full items-center">
                Удалить праздник и личные настройки сотрудников?
                <template #actions>
                  <Button type="button" size="sm" variant="outline" :disabled="holidaySaving" @click="deleting = null">Отмена</Button>
                  <Button type="button" size="sm" variant="destructive" :disabled="holidaySaving" @click="change(theme, true)">Удалить</Button>
                </template>
              </Banner>
              <ButtonGroup v-else :attached="false" :aria-label="'Действия для ' + theme.title" class="ml-auto items-center gap-1">
                <Button type="button" size="sm" variant="outline" :disabled="holidaySaving" @click="change(theme)">{{ theme.enabled ? 'Выключить' : 'Включить' }}</Button>
                <Button type="button" size="sm" variant="ghost" :disabled="holidaySaving" @click="editing = theme; error = ''"><Pencil /> Изменить</Button>
                <Button type="button" size="icon-sm" variant="destructive-soft" :disabled="holidaySaving" :aria-label="'Удалить ' + theme.title" @click="deleting = theme"><Trash2 /></Button>
              </ButtonGroup>
            </li>
          </ul>
        </section>

        <section>
          <h3 class="mb-2 font-semibold">Создать праздник</h3>
          <p v-if="isFull" class="text-muted-foreground">Достигнут лимит праздников ({{ HOLIDAY_THEME_LIMIT }}). Удалите ненужные, чтобы добавить новый.</p>
          <div v-else class="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Button
              v-for="preset in presets"
              :key="preset.title"
              type="button"
              variant="outline"
              size="default"
              class="grid h-auto w-full grid-cols-1 justify-start justify-items-start gap-3 whitespace-normal p-3 text-left hover:border-primary motion-safe:active:translate-y-0"
              :style="{ backgroundColor: preset.color + '0b' }"
              :disabled="holidaySaving"
              @click="editing = createTheme(preset, holidayState.today); error = ''"
            >
              <span aria-hidden="true" class="text-2xl">{{ preset.icon }}</span>{{ preset.title }}
            </Button>
          </div>
        </section>
        <HolidayEditor v-if="editing" :theme="editing" :state="holidayState" @close="editing = null" />
      </template>
    </template>
    <p v-else-if="!holidayError" role="status">Загружаем праздники…</p>
  </div>
</template>
