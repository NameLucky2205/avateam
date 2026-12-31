<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import { api, type HelpdeskKnowledgeAccess, type TeamRow } from '../api';
import type { KbSpace, KbSpaceInfo } from '../api/kb';
import DevWiki from '../dev/DevWiki.vue';
import { readHash, writeHash, writeHashKeys } from '../records/view-hash';
import { ArrowLeft, ChevronDown } from '@/components/icons';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { SegmentedControl, type SegmentedOption } from '@/components/ui/segmented-control';
import { t } from '@/i18n';

const props = withDefaults(defineProps<{
  spaces?: KbSpaceInfo[];
  access: HelpdeskKnowledgeAccess | null;
  accessError: string;
  initialSpace?: KbSpace | null;
  initialPageId: number | null;
  teams: TeamRow[];
  canReturnToTickets: boolean;
}>(), {
  spaces: () => [],
  initialSpace: null,
});

const emit = defineEmits<{
  'access-changed': [access: HelpdeskKnowledgeAccess];
  'retry-access': [];
  'open-tickets': [];
  'open-record': [id: number];
  'article-navigated': [id: number | null];
  'space-changed': [space: KbSpace];
}>();

const effectiveSpaces = computed<KbSpaceInfo[]>(() => {
  if (props.spaces.length > 0) return props.spaces;
  if (props.access) {
    return [
      { key: 'helpdesk', label: t('Поддержка'), canRead: props.access.canRead, canManage: props.access.canManage },
    ];
  }
  return [];
});

const readableSpaces = computed<KbSpaceInfo[]>(() => effectiveSpaces.value.filter((s) => s.canRead));
const spaceOptions = computed<Array<SegmentedOption<KbSpace>>>(() =>
  readableSpaces.value.map((s) => ({
    value: s.key,
    label: t(s.label),
    testId: `kb-space-${s.key}`,
  })),
);

function pickInitialSpace(): KbSpace {
  if (props.initialSpace === 'wiki' || props.initialSpace === 'helpdesk') {
    return props.initialSpace;
  }
  // Совместимость со старыми ссылками #view=knowledge&article=<id> без space=:
  // раньше такой адрес всегда открывал пространство поддержки.
  const helpdesk = effectiveSpaces.value.find((s) => s.key === 'helpdesk');
  if (props.initialPageId != null && helpdesk?.canRead) {
    return 'helpdesk';
  }
  return readableSpaces.value[0]?.key ?? 'wiki';
}

const activeSpace = ref<KbSpace>(pickInitialSpace());
const lastArticleBySpace = reactive<Record<KbSpace, number | null>>({
  wiki: null,
  helpdesk: null,
});
const spaceInitialPageId = ref<number | null>(props.initialPageId);

const activeSpaceInfo = computed<KbSpaceInfo | null>(() =>
  effectiveSpaces.value.find((s) => s.key === activeSpace.value) ?? null,
);

const canReadActiveSpace = computed<boolean>(() => {
  if (activeSpaceInfo.value) return activeSpaceInfo.value.canRead;
  if (activeSpace.value === 'helpdesk') return props.access?.canRead === true;
  return false;
});

watch(
  () => [props.initialSpace, props.initialPageId, effectiveSpaces.value.map((s) => `${s.key}:${s.canRead}`).join(',')] as const,
  ([nextSpace, nextPageId], old) => {
    const prevSpace = old?.[0];
    const prevPageId = old?.[1];
    const pagePropChanged = old === undefined || nextPageId !== prevPageId;
    const spacePropChanged = old === undefined || nextSpace !== prevSpace;

    if (nextSpace === 'wiki' || nextSpace === 'helpdesk') {
      if (activeSpace.value !== nextSpace) {
        activeSpace.value = nextSpace;
        spaceInitialPageId.value = nextPageId ?? lastArticleBySpace[nextSpace] ?? null;
      } else if (pagePropChanged && nextPageId !== spaceInitialPageId.value) {
        spaceInitialPageId.value = nextPageId;
      }
      if (pagePropChanged && nextPageId != null) {
        lastArticleBySpace[nextSpace] = nextPageId;
      }
      return;
    }

    const picked = pickInitialSpace();
    if ((!canReadActiveSpace.value && readableSpaces.value.length > 0 && activeSpace.value !== picked)
      || (spacePropChanged && nextPageId != null && activeSpace.value !== picked)) {
      activeSpace.value = picked;
    }
    if (pagePropChanged) {
      spaceInitialPageId.value = nextPageId;
      if (nextPageId != null) lastArticleBySpace[activeSpace.value] = nextPageId;
    }
    if (readHash('view') === 'knowledge' && readHash('space') !== activeSpace.value && canReadActiveSpace.value) {
      writeHash('space', activeSpace.value);
    }
  },
  { immediate: true },
);

function selectSpace(space: KbSpace): void {
  if (space === activeSpace.value) return;
  activeSpace.value = space;
  const restored = lastArticleBySpace[space] ?? null;
  spaceInitialPageId.value = restored;
  writeHashKeys({ space, article: restored == null ? null : String(restored) });
  emit('article-navigated', restored);
  emit('space-changed', space);
}

function onArticleNavigated(id: number | null): void {
  lastArticleBySpace[activeSpace.value] = id;
  spaceInitialPageId.value = id;
  emit('article-navigated', id);
}

const accessMenuOpen = ref(false);
const selectedTeams = ref<number[]>([]);
const saving = ref(false);
const saveError = ref('');
const saved = ref(false);
const changed = computed(() => {
  const current = props.access?.teamIds ?? [];
  return current.length !== selectedTeams.value.length || current.some((id) => !selectedTeams.value.includes(id));
});

watch(() => props.access?.teamIds.join(','), () => {
  selectedTeams.value = [...(props.access?.teamIds ?? [])];
}, { immediate: true });

function toggleTeam(teamId: number, checked: boolean): void {
  saved.value = false;
  saveError.value = '';
  if (checked) {
    if (!selectedTeams.value.includes(teamId)) selectedTeams.value = [...selectedTeams.value, teamId];
  } else {
    selectedTeams.value = selectedTeams.value.filter((id) => id !== teamId);
  }
}

async function saveAccess(): Promise<void> {
  if (saving.value || !changed.value || !props.access?.canManage) return;
  saving.value = true;
  saveError.value = '';
  saved.value = false;
  try {
    const access = await api.helpdeskKnowledge.updateAccess(selectedTeams.value);
    emit('access-changed', access);
    saved.value = true;
  } catch (e) {
    saveError.value = e instanceof Error ? e.message : t('Не удалось сохранить доступ');
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <div class="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
    <div class="flex shrink-0 flex-wrap items-center justify-between gap-2">
      <div class="flex flex-wrap items-center gap-2">
        <Button v-if="canReturnToTickets" type="button" variant="outline" size="sm" @click="emit('open-tickets')">
          <ArrowLeft class="size-4" aria-hidden="true" /> {{ t('К обращениям') }} </Button>

        <SegmentedControl
          v-if="spaceOptions.length > 0"
          :model-value="activeSpace"
          :options="spaceOptions"
          mode="tab"
          size="sm"
          :aria-label="t('Пространства базы знаний')"
          data-test="kb-space-switcher"
          @update:model-value="selectSpace"
        />
      </div>

      <Popover v-if="activeSpace === 'helpdesk' && access?.canManage" v-model:open="accessMenuOpen">
        <PopoverTrigger as-child>
          <Button type="button" variant="outline" size="sm" class="ml-auto gap-2">
            {{ t('Доступ к базе знаний') }}
            <ChevronDown class="size-4 transition-transform" :class="accessMenuOpen ? '-rotate-180' : ''" aria-hidden="true" />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" class="w-72 max-w-[calc(100vw-2rem)] p-3">
          <form class="space-y-3" @submit.prevent="saveAccess">
            <fieldset :disabled="saving" class="space-y-2">
              <legend class="text-sm font-medium">{{ t('Команды с доступом') }}</legend>
              <p class="text-xs text-muted-foreground">{{ t('Без выбранных команд база доступна только администраторам.') }}</p>
              <div v-if="teams.length" class="max-h-40 space-y-1.5 overflow-y-auto">
                <label v-for="team in teams" :key="team.id" class="flex min-h-7 cursor-pointer items-center gap-2 text-sm select-none">
                  <Checkbox
                    :model-value="selectedTeams.includes(team.id)"
                    :aria-label="t('Доступ для команды {v0}', { v0: team.name })"
                    @update:model-value="toggleTeam(team.id, $event === true)"
                  />
                  <span>{{ team.name }}</span>
                </label>
              </div>
              <p v-else class="text-xs text-muted-foreground">{{ t('Нет доступных команд.') }}</p>
            </fieldset>
            <p v-if="saveError" role="alert" class="text-xs text-destructive">{{ saveError }}</p>
            <p v-if="saved" role="status" class="text-xs text-muted-foreground">{{ t('Доступ сохранён') }}</p>
            <Button type="submit" variant="default" size="sm" :disabled="saving || !changed">{{ saving ? t('Сохраняем…') : t('Сохранить доступ') }}</Button>
          </form>
        </PopoverContent>
      </Popover>
    </div>

    <DevWiki
      v-if="canReadActiveSpace"
      :key="activeSpace"
      :boards="[]"
      :initial-page-id="spaceInitialPageId"
      :can-manage-space="activeSpaceInfo?.canManage === true"
      :space="activeSpace"
      hash-mode="knowledge"
      @open-record="emit('open-record', $event)"
      @article-navigated="onArticleNavigated"
    />
    <div v-else class="space-y-2 rounded-lg border border-border p-4">
      <h1 class="text-lg font-semibold">{{ t('База знаний') }}</h1>
      <template v-if="accessError">
        <Banner tone="danger"> {{ t('Не удалось проверить доступ.') }} {{ accessError }}
          <template #actions>
            <Button type="button" variant="destructive-soft" size="xs" @click="emit('retry-access')">{{ t('Повторить') }}</Button>
          </template>
        </Banner>
      </template>
      <template v-else-if="effectiveSpaces.length > 0 || access">
        <p class="text-sm text-muted-foreground">
          {{ activeSpace === 'helpdesk' ? t('У вас нет доступа к пространству «Поддержка». Обратитесь к администратору.') : t('У вас нет доступа к базе знаний. Обратитесь к администратору.') }}
        </p>
        <div class="flex flex-wrap gap-2">
          <Button
            v-if="readableSpaces.length > 0"
            type="button"
            variant="default"
            size="sm"
            @click="selectSpace(readableSpaces[0]!.key)"
          > {{ t('Открыть «') }}{{ readableSpaces[0]!.label }}»
          </Button>
          <Button type="button" variant="outline" size="sm" @click="emit('retry-access')">{{ t('Проверить доступ') }}</Button>
        </div>
      </template>
      <p v-else role="status" class="text-sm text-muted-foreground">{{ t('Проверяем доступ…') }}</p>
    </div>
  </div>
</template>
