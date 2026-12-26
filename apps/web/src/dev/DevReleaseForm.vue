<script setup lang="ts">
// Паспорт релиза: бизнес-задача, версия, срок и ответственный (GitLab #392).
// Сохранить можно и наполовину — это черновик; всё обязательное нужно только для запуска.
import { computed, onMounted, ref } from 'vue';
import { api } from '../api';
import type { ReleaseCard, ReleaseInput } from '../api/dev-product-releases';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { isAgent, type Person } from '../lib/people';
import AssigneePicker from './AssigneePicker.vue';
import { BUSINESS_FIELDS } from './product-release';
import { t } from '@/i18n';

const props = defineProps<{
  /** null — доска вех, которую делают релизом. */
  release: ReleaseCard | null;
  version: string | null;
  endsOn: string | null;
  /** Цель доски — подсказка для «Зачем», пока поле пустое. */
  goal: string | null;
  /** Менять ответственного вправе только управляющий доской. */
  canAssign: boolean;
  saving: boolean;
  /** Только бизнес-задача или только версия, срок и ответственный; нет — всё сразу. */
  part?: 'business' | 'terms';
}>();
const emit = defineEmits<{ (e: 'submit', value: ReleaseInput): void; (e: 'cancel'): void }>();

const texts = ref({
  why: props.release?.why ?? props.goal ?? '', audience: props.release?.audience ?? '', success: props.release?.success ?? '',
});
const version = ref(props.version ?? '');
const endsOn = ref(props.endsOn ?? '');
const ownerId = ref<number | null>(props.release?.owner?.id ?? null);

const people = ref<Person[]>([]);
const peopleError = ref('');
/** Отвечает за релиз человек из команды: агенты, отделы и внешние участники не подходят. */
const staff = computed(() => people.value.filter((p) => p.kind === 'staff' && p.status === 'active' && p.type !== 'group' && !isAgent(p)));
const ownerHint = computed(() => {
  const owner = props.release?.owner;
  return owner && !owner.active && ownerId.value === owner.id ? t('{v0} больше не работает — выберите другого', { v0: owner.name }) : '';
});
async function loadPeople(): Promise<void> {
  peopleError.value = '';
  try {
    people.value = await api.users();
  } catch (e) {
    peopleError.value = e instanceof Error ? e.message : t('Не удалось загрузить сотрудников');
  }
}
onMounted(() => { if (props.canAssign) void loadPeople(); });

/** Отправляем только изменённое: чужую правку соседнего поля форма не перезапишет. */
function submit(): void {
  if (props.saving) return;
  const value: ReleaseInput = props.part === 'business' ? {} : { version: version.value.trim() || null };
  if ((endsOn.value || null) !== props.endsOn) value.endsOn = endsOn.value || null;
  for (const { key } of BUSINESS_FIELDS) {
    const text = texts.value[key].trim() || null;
    if (text !== (props.release?.[key] ?? null)) value[key] = text;
  }
  if (ownerId.value !== (props.release?.owner?.id ?? null)) value.ownerId = ownerId.value;
  emit('submit', value);
}
</script>

<template>
  <form class="grid gap-3" data-test="release-form" @submit.prevent="submit">
    <label v-for="f in part === 'terms' ? [] : BUSINESS_FIELDS" :key="f.key" class="grid gap-1 text-xs text-muted-foreground">{{ t(f.label) }}
      <Textarea v-model="texts[f.key]" rows="2" maxlength="2000" class="min-h-14 field-sizing-content text-foreground" :placeholder="t(f.placeholder)" :data-test="`release-${f.key}`" />
    </label>
    <div v-if="part !== 'business'" class="flex flex-wrap items-start gap-3">
      <label class="grid min-w-32 flex-1 gap-1 text-xs text-muted-foreground">{{ t('Версия') }} <Input v-model="version" class="h-8 text-sm text-foreground" maxlength="60" :placeholder="t('Например, 1.4')" data-test="release-version" />
      </label>
      <label class="grid gap-1 text-xs text-muted-foreground">{{ t('Срок') }} <Input v-model="endsOn" type="date" class="h-8 w-40 text-sm text-foreground" data-test="release-due" />
      </label>
      <div class="grid min-w-44 flex-1 gap-1 text-xs text-muted-foreground">
        <span>{{ t('Ответственный') }}</span>
        <AssigneePicker
          v-if="canAssign"
          class="h-8! w-full rounded-lg! border-control! bg-surface-card! text-sm!" :people="staff" :selected="ownerId === null ? [] : [ownerId]" data-test="release-owner"
          :placeholder="ownerId !== null && release?.owner?.id === ownerId ? release.owner.name : t('Выбрать сотрудника')"
          :aria-label="t('Ответственный за релиз')" @toggle="(id) => { ownerId = ownerId === id ? null : id; }"
        />
        <template v-else>
          <p class="flex h-8 items-center text-sm text-foreground" data-test="release-owner-fixed">{{ release?.owner?.name ?? t('не назначен') }}</p>
          <span>{{ t('Передать релиз может тот, кто управляет доской.') }}</span>
        </template>
        <span v-if="ownerHint && canAssign" class="text-status-warning-fg">{{ ownerHint }}</span>
        <span v-if="peopleError" role="alert" class="text-destructive">{{ peopleError }}
          <Button type="button" variant="link" size="xs" class="inline h-auto border-0 rounded p-0 text-xs font-normal text-current underline" @click="loadPeople">{{ t('Повторить') }}</Button>
        </span>
      </div>
    </div>
    <div class="flex flex-wrap items-center gap-2">
      <Button type="submit" variant="default" size="sm" data-test="release-save" :disabled="saving">
        {{ saving ? t('Сохраняем…') : !release ? t('Сделать релизом') : release.startedAt ? t('Сохранить') : t('Сохранить черновик') }}
      </Button>
      <Button type="button" size="sm" variant="ghost" :disabled="saving" @click="emit('cancel')">{{ t('Отмена') }}</Button>
      <p class="min-w-0 flex-1 basis-52 text-xs text-muted-foreground">
        {{ release?.startedAt ? t('Релиз в работе: поля можно менять, но не стирать.') : t('Заполнять всё сразу не нужно, но без этого релиз не запустить.') }}
      </p>
    </div>
  </form>
</template>
