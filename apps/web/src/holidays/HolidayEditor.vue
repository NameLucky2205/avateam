<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { holidayThemeSchema, type HolidayState, type HolidayTheme } from '@avateam/shared';
import { Banner } from '@/components/ui/banner';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { toast } from '@/components/ui/sonner';
import { ChevronLeft } from '@/components/icons';
import { t } from '@/i18n';
import { HttpError } from '../http';
import { holidaySaving, refreshHolidays, saveCalendar, savePersonal } from './state';
import { dateRange, overlap } from './calendar';
import HolidayControls from './HolidayControls.vue';
import HolidayPreview from './HolidayPreview.vue';

const props = defineProps<{ theme: HolidayTheme; state: HolidayState; personal?: boolean }>();
const emit = defineEmits<{ close: []; profile: [] }>();
// Весь черновик, включая версию календаря, относится к моменту открытия.
// Опрос сервера не должен затереть правки или незаметно обновить их базу.
const { revision, themes, preferences } = props.state;
const original = props.theme;
const existing = themes.some((item) => item.id === original.id);
const draft = ref({
  ...original, defaults: { ...(props.personal && preferences || original.defaults) },
});
const error = ref('');
const conflict = ref(false);
watch(draft, () => { if (!conflict.value) error.value = ''; }, { deep: true });
const title = computed(() => props.personal ? t('Праздничное оформление') : existing ? t('Изменить праздник') : t('Новый праздник'));
const effects = computed(() => [
  ['snow', t('Снег')], ['petals', t('Лепестки')], ['confetti', t('Конфетти')],
  ['stars', t('Звёзды')], ['symbol', t('Символ праздника')], ['none', t('Без частиц')],
] as const);
const colors = ['#167e72', '#3765c9', '#cb487b', '#a149c4', '#b97318', '#c53f39'];

function cancel() {
  if (!holidaySaving.value) emit('close');
}

async function submit(reset = false) {
  error.value = '';
  const parsed = holidayThemeSchema.safeParse(draft.value);
  if (!parsed.success) {
    const issueMessage = parsed.error.issues[0]?.message;
    error.value = issueMessage ? t(issueMessage) : t('Проверьте параметры праздника');
    return;
  }
  const theme = parsed.data;
  if (!props.personal) {
    error.value = overlap(theme, themes);
    if (error.value) return;
  }
  try {
    if (props.personal) await savePersonal(theme.id, reset ? null : theme.defaults);
    else await saveCalendar(existing ? themes.map((item) => item.id === theme.id ? theme : item) : [...themes, theme], revision);
    toast.success(props.personal ? t('Личное оформление сохранено') : t('Календарь праздников сохранён'));
    emit('close');
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : t('Не удалось сохранить. Повторите попытку.');
    if (reason instanceof HttpError && reason.status === 409) {
      conflict.value = true;
      void refreshHolidays();
    }
  }
}
</script>

<template>
  <Dialog :open="true" @update:open="!$event && cancel()">
    <DialogContent class="holiday-editor block max-h-[94dvh] w-[min(42rem,calc(100vw-1rem))] max-w-none overflow-hidden rounded-xl p-0" :description="personal ? t('Личные настройки оформления') : t('Оформление для сотрудников организации')">
      <form class="flex max-h-[calc(94dvh-2px)] min-w-0 flex-col" @submit.prevent="submit()">
        <header class="shrink-0 px-4 pt-4 sm:px-6 [@media(max-height:480px)]:pb-3">
          <Button
            v-if="personal"
            type="button"
            variant="ghost"
            size="xs"
            :disabled="holidaySaving"
            class="-ml-2 mb-1 gap-1 px-1.5 text-sm font-normal text-muted-foreground hover:text-foreground"
            @click="emit('profile')"
          >
            <ChevronLeft class="size-4" aria-hidden="true" /> {{ t('Мой профиль') }}
          </Button>
          <DialogTitle class="pr-7 text-base">{{ title }}</DialogTitle>
          <p class="mt-1 truncate text-xs text-muted-foreground">{{ personal ? t(original.title) + ' · ' + dateRange(original) : t('Для всей организации · {v0}', { v0: state.timeZone }) }}</p>
          <HolidayPreview class="my-3 [@media(max-height:480px)]:hidden" :theme="draft" :preferences="draft.defaults" />
        </header>
        <div class="min-h-0 overflow-y-auto overscroll-contain border-y px-4 py-4 sm:px-6">
          <fieldset v-if="!personal" :disabled="holidaySaving" class="mb-4 grid min-w-0 grid-cols-2 gap-3 border-b pb-4 text-sm">
            <div class="col-span-2 flex min-w-0 items-end gap-3">
              <label class="grid min-w-0 flex-1 gap-1">
                {{ t('Название праздника') }}
                <Input v-model="draft.title" maxlength="80" :placeholder="t('Например, Ысыах')" required />
              </label>
              <label class="grid w-20 gap-1">
                {{ t('Эмодзи') }}
                <Input v-model.trim="draft.icon" maxlength="32" required class="text-center text-lg" @focus="($event.target as HTMLInputElement).select()" />
              </label>
            </div>
            <label class="grid min-w-0 gap-1">{{ t('Начало') }}
              <Input v-model="draft.startDate" type="date" required class="min-w-0 px-2" />
            </label>
            <label class="grid min-w-0 gap-1">{{ t('Конец включительно') }}
              <Input v-model="draft.endDate" type="date" required class="min-w-0 px-2" />
            </label>
            <div class="col-span-2 grid min-w-0 gap-1 sm:col-span-1">
              <span>{{ t('Эффект') }}</span>
              <Select
                :model-value="draft.effect"
                :disabled="holidaySaving"
                @update:model-value="(v) => { if (v != null) draft.effect = String(v) as HolidayTheme['effect']; }"
              >
                <SelectTrigger :aria-label="t('Эффект')">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem v-for="[key, label] in effects" :key="key" :value="key">{{ label }}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div class="col-span-2 sm:col-span-1">
              {{ t('Цвет украшений') }}
              <div class="mt-1 flex h-9 items-center gap-2">
                <ButtonGroup :attached="false" :aria-label="t('Цвет украшений')" class="items-center gap-2">
                  <Button
                    v-for="color in colors"
                    :key="color"
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    :selected="draft.color === color"
                    :aria-pressed="draft.color === color"
                    :aria-label="t('Цвет {v0}', { v0: color })"
                    :style="{ backgroundColor: color }"
                    class="size-6 rounded-full border-0 p-0 motion-safe:active:translate-y-0"
                    :class="{ 'ring-2 ring-foreground ring-offset-2 ring-offset-background': draft.color === color }"
                    @click="draft.color = color"
                  />
                </ButtonGroup>
                <input v-model="draft.color" type="color" :aria-label="t('Свой цвет украшений')" class="size-8 cursor-pointer rounded border" />
              </div>
            </div>
            <label class="col-span-2 flex items-center gap-2 font-medium">
              <input v-model="draft.enabled" type="checkbox" class="size-4 accent-primary" />{{ t('Показывать сотрудникам в выбранные даты') }}
            </label>
          </fieldset>
          <HolidayControls v-model="draft.defaults" :theme="draft" :personal="!!personal" :disabled="holidaySaving" />
        </div>
        <footer class="max-h-[34dvh] shrink-0 overflow-y-auto px-4 py-3 sm:px-6">
          <Banner v-if="error" tone="danger" class="mb-2 break-words">{{ error }}</Banner>
          <div class="flex flex-wrap items-center justify-end gap-2">
            <Button v-if="personal && preferences" variant="link" size="sm" type="button" class="mr-auto px-0" :disabled="holidaySaving" @click="submit(true)">{{ t('Как в организации') }}</Button>
            <Button type="button" variant="outline" size="default" :disabled="holidaySaving" @click="cancel">{{ t('Отмена') }}</Button>
            <Button type="submit" variant="default" size="default" :disabled="holidaySaving || conflict">{{ holidaySaving ? t('Сохраняем…') : personal ? t('Сохранить для себя') : draft.enabled ? t('Сохранить и включить') : t('Сохранить черновик') }}</Button>
          </div>
        </footer>
      </form>
    </DialogContent>
  </Dialog>
</template>
