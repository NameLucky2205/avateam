<script setup lang="ts">
/**
 * Секция «Путь до прода» карточки задачи (GitLab #166, #337): где сейчас код
 * задачи — без захода в GitLab. Цепочка ветка → MR → конвейер → окружения, под
 * ней ключ, имя ветки, «+ коммит» и сами коммиты. Адреса собраны сервером из
 * настройки репозитория (#163), поэтому переезд сервера ссылок не ломает.
 *
 * Было: ключ, «Ветки и MR», «Конвейер» и «Код» — четыре строки среди полей
 * задачи. Стало: одна секция. Ничего не убрано: все MR и ветки по-прежнему
 * перечислены ссылками, цепочка лишь показывает самое свежее на каждом этапе.
 */
import { computed, ref } from 'vue';
import { Copy, GitMerge, X } from '@/components/icons';
import { api, type RecordGit } from '../api';
import { toast } from '@/components/ui/sonner';
import { FIELD_HINTS } from '../records/field-hints';
import { branchNameFor, taskKey, toneClass } from './board-git';
import { MR_STATE, MR_TONE, hasNoCode, landedCount, prodPath, repoShort, spansRepos } from './prod-path';
import { releaseBasis } from './release-basis';
import { Button } from '@/components/ui/button';
import { t, intlLocale } from '@/i18n';

const props = defineProps<{
  recordId: number;
  title: string;
  git: RecordGit | null;
  /** Право правки задачи: приложить и снять коммит. */
  canChange: boolean;
  /** Задача уже закрыта: подсказывать, что её пора закрыть, незачем. */
  closed?: boolean;
  /** Закрытие уже идёт: второй щелчок не нужен. */
  closing?: boolean;
}>();
const emit = defineEmits<{ (e: 'update:git', value: RecordGit): void; (e: 'finish'): void }>();

const key = computed(() => taskKey(props.recordId, props.git?.projectTaskKey));
const branch = computed(() => branchNameFor(props.recordId, props.title, props.git?.projectTaskKey));
/** Сколько коммитов видно сразу: длинный список отодвигал бы описание. */
const COMMITS_SHOWN = 8;
/** Раньше коммиты сверх восьми были только числом «и ещё N» — открыть их было нельзя. */
const showAllCommits = ref(false);
const allCommits = computed(() => props.git?.commits ?? []);
const commits = computed(() => (showAllCommits.value ? allCommits.value : allCommits.value.slice(0, COMMITS_SHOWN)));
const hiddenCommits = computed(() => Math.max(0, allCommits.value.length - COMMITS_SHOWN));
const landed = computed(() => landedCount(props.git));
const mrs = computed(() => props.git?.mrs ?? []);
const branches = computed(() => props.git?.branches ?? []);
const steps = computed(() => prodPath(props.git, when));
const manyRepos = computed(() => spansRepos(props.git));
const noCode = computed(() => hasNoCode(props.git));
/** «Код на проде с …» — основание, а не решение: «Готово» ставит человек (GitLab #384). */
const basis = computed(() => (props.closed ? null : releaseBasis(props.git?.release, when)));

function when(iso: string | null): string {
  if (!iso) return '';
  return new Date(iso).toLocaleString(intlLocale(), { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

async function copy(text: string, what: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(t('{v0} скопировано', { v0: what }));
  } catch {
    toast.error(t('Не удалось скопировать — выделите и скопируйте вручную'));
  }
}

const adding = ref(false);
const draft = ref('');

function withCommits(next: RecordGit['commits']): RecordGit {
  return { ...(props.git ?? { mrs: [], branches: [] }), commits: next } as RecordGit;
}

/** Приложить коммит руками: ссылка или хеш (тогда — основной репозиторий). */
async function addCommit(): Promise<void> {
  const value = draft.value.trim();
  if (!value) { adding.value = false; return; }
  try {
    const body = /^[0-9a-f]{7,40}$/i.test(value) ? { sha: value } : { url: value };
    emit('update:git', withCommits(await api.attachCommit(props.recordId, body)));
    draft.value = '';
    adding.value = false;
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось приложить коммит'));
  }
}

async function removeCommit(sha: string): Promise<void> {
  try {
    emit('update:git', withCommits(await api.detachCommit(props.recordId, sha)));
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось убрать коммит'));
  }
}
</script>

<template>
  <section class="border-b border-border py-3 text-sm" data-block="git" :aria-label="t('Путь до прода')">
    <div class="mb-1.5 flex items-center gap-2 font-medium"> {{ t('Путь до прода') }} <span
        v-if="git?.deployScheme && git.deploySchemeProduct" data-test="scheme-product" class="min-w-0 truncate text-xs font-normal text-muted-foreground"
        :title="t('У проекта нет своей схемы выкладки: этапы взяты у продукта «{v0}»', { v0: git.deploySchemeProduct.title })"
      >{{ t('схема продукта «') }}{{ git.deploySchemeProduct.title }}»</span>
      <span class="flex-1"></span>
      <Button
        v-if="hiddenCommits"
        type="button"
        variant="ghost"
        size="xs"
        class="h-auto min-h-6 px-1.5 py-0.5 text-xs font-normal text-muted-foreground hover:text-foreground"
        :aria-expanded="showAllCommits"
        @click="showAllCommits = !showAllCommits"
      >{{ showAllCommits ? t('последние {v0}', { v0: COMMITS_SHOWN }) : t('все коммиты · {v0}', { v0: allCommits.length }) }}</Button>
    </div>

    <!-- Цепочка: каждый этап на месте всегда. Прочерк значит «до него ещё не
         дошло» — пропавший этап читался бы как «у задачи его нет». -->
    <ol class="flex flex-wrap items-stretch gap-1" data-test="prod-path">
      <li v-for="(s, i) in steps" :key="s.key" class="flex min-w-0 items-stretch gap-1">
        <!-- Стрелка стоит перед этапом: при переносе строки она уходит вниз
             вместе с ним, а не повисает в конце предыдущей. -->
        <span v-if="i > 0" class="self-center text-muted-foreground" aria-hidden="true">→</span>
        <component
          :is="s.url ? 'a' : 'div'"
          :href="s.url ?? undefined"
          :target="s.url ? '_blank' : undefined"
          :rel="s.url ? 'noopener' : undefined"
          class="flex min-w-[5.5rem] max-w-[13rem] flex-col gap-0.5 rounded-md border border-border/70 px-2 py-1"
          :class="s.url ? 'hover:border-border hover:bg-muted/40' : ''"
          :title="s.title"
          :data-step="s.key"
        >
          <span class="truncate text-xs text-muted-foreground">{{ s.label }}</span>
          <span
            class="w-fit max-w-full truncate rounded px-1 py-px text-xs font-medium"
            :class="s.value === '—' ? 'text-muted-foreground' : toneClass(s.tone)"
          >{{ s.value }}</span>
          <span v-if="s.warn" class="w-fit max-w-full truncate rounded px-1 py-px text-xs font-medium" :class="toneClass('bad')">{{ s.warn }}</span>
        </component>
      </li>
    </ol>

    <div
      v-if="basis"
      class="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-status-success-border bg-status-success-bg px-3 py-2 text-status-success-fg"
      data-test="release-basis"
    >
      <p class="min-w-0 flex-1 basis-52">
        <span class="font-medium">{{ basis }}</span>
        <span class="block text-xs">{{ t('Если всё работает, задачу можно закрыть.') }}</span>
      </p>
      <Button v-if="canChange" type="button" variant="default" size="sm" :disabled="closing" data-test="release-finish" @click="emit('finish')">{{ t('Готово') }}</Button>
    </div>

    <!-- Пустая цепочка без объяснения читалась как «интеграция сломана» или
         «данные не догрузили». Говорим, откуда связь берётся и что для неё
         сделать: ключ в ветке, коммите или MR. -->
    <p v-if="noCode" class="mt-1.5 text-xs text-muted-foreground" data-test="no-code-hint"> {{ t('Кода по задаче пока нет. Связь появится сама, когда ключ') }} <span class="font-mono">{{ key }}</span> {{ t('окажется в имени ветки, сообщении коммита или заголовке MR в репозитории, который шлёт события в Team ERP.') }} </p>

    <!-- Ключ задачи: его пишут в ветке, коммите и MR, и вебхук находит задачу. -->
    <div class="mt-2 flex min-w-0 flex-wrap items-center gap-1.5">
      <Button
        type="button"
        variant="secondary"
        size="xs"
        class="h-auto min-h-6 gap-1 rounded border-transparent bg-muted px-2 py-0.5 font-mono text-xs font-normal hover:bg-muted/70 motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-3"
        :title="t('Скопировать ключ задачи — для ветки, коммита и MR')"
        @click="copy(key, t('Ключ'))"
      >{{ key }} <Copy class="size-3 text-muted-foreground" /></Button>
      <Button
        type="button"
        variant="outline"
        size="xs"
        class="h-auto min-h-6 max-w-full gap-1 rounded border-dashed bg-transparent px-2 py-0.5 font-mono text-xs font-normal text-muted-foreground shadow-none hover:text-foreground motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-3"
        :title="t('Скопировать имя ветки')"
        @click="copy(branch, t('Имя ветки'))"
      ><span class="min-w-0 truncate">{{ branch }}</span> <Copy class="size-3 shrink-0" /></Button>
      <template v-if="canChange">
        <input
          v-if="adding"
          v-model="draft"
          autofocus
          :placeholder="t('ссылка на коммит или хеш')"
          :aria-label="t('Ссылка на коммит или хеш')"
          class="min-h-6 w-72 max-w-full rounded border border-control bg-transparent px-1.5 py-0.5 text-xs"
          @keydown.enter.prevent="addCommit"
          @keydown.esc="adding = false; draft = ''"
          @blur="addCommit"
        />
        <Button
          v-else
          type="button"
          variant="outline"
          size="xs"
          class="h-auto min-h-6 rounded border-dashed bg-transparent px-2 py-0.5 text-xs font-normal text-muted-foreground shadow-none hover:text-foreground"
          @click="adding = true"
        >{{ t('+ коммит') }}</Button>
      </template>
      <span class="text-xs text-muted-foreground" :title="t(FIELD_HINTS.commits!)" data-test="commit-counts"> {{ t('коммитов:') }} {{ allCommits.length }} {{ t('· в основной ветке:') }} {{ landed }}
      </span>
    </div>

    <!-- Коммиты: ссылка живёт в самой задаче и кликается. Её кладёт вебхук
         GitLab, агент через link_commit или человек руками. -->
    <div v-if="commits.length" class="mt-1.5 flex min-w-0 flex-wrap items-center gap-1.5">
      <span
        v-for="c in commits" :key="c.fullSha ?? c.sha"
        class="group inline-flex min-h-6 max-w-full items-center gap-1 rounded bg-muted pl-1.5 pr-0.5"
        :title="[c.title, c.agent ? t('работал {v0}', { v0: c.agent }) : '', c.author ?? '', c.repo ?? '',
                 c.missing ? t('коммит не найден в репозитории — ссылка на старый адрес') : '',
                 c.landed ? t('в основной ветке') : ''].filter(Boolean).join(' · ')"
      >
        <a
          v-if="c.url" :href="c.url" target="_blank" rel="noopener"
          class="font-mono text-xs hover:underline"
          :class="c.missing ? 'text-muted-foreground line-through' : 'text-primary'"
        >{{ c.sha }}</a>
        <span v-else class="font-mono text-xs">{{ c.sha }}</span>
        <span v-if="c.title" class="max-w-[18rem] truncate text-xs text-muted-foreground">{{ c.title }}</span>
        <!-- Крестик был виден только под мышью: с клавиатуры и на сенсорном
             экране снять ссылку было нечем. Теперь проявляется и по фокусу. -->
        <Button
          v-if="canChange"
          type="button"
          variant="ghost"
          size="icon-xs"
          class="group/remove size-6 shrink-0 rounded opacity-0 transition focus-visible:opacity-100 group-hover:opacity-100 motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-3"
          :title="t('Убрать ссылку')"
          :aria-label="t('Убрать ссылку на коммит {v0}', { v0: c.sha })"
          @click="removeCommit(c.fullSha ?? c.sha)"
        ><X class="size-3 text-muted-foreground group-hover/remove:text-foreground" /></Button>
      </span>
      <span v-if="hiddenCommits && !showAllCommits" class="text-xs text-muted-foreground">{{ t('и ещё') }} {{ hiddenCommits }}</span>
    </div>

    <!-- Все MR и ветки задачи: цепочка выше показывает самое свежее, а здесь —
         каждый со своим названием и целевой веткой, как было. -->
    <div v-if="branches.length || mrs.length" class="mt-2 flex items-start gap-2" data-test="git-refs">
      <span class="flex shrink-0 items-center gap-1.5 pt-0.5 text-xs text-muted-foreground" :title="t('Ветки и merge request задачи')">
        <GitMerge class="size-3.5" /> {{ t('Ветки и MR') }} </span>
      <div class="flex min-w-0 flex-1 flex-col gap-1">
        <a
          v-for="m in mrs" :key="`mr-${m.repo}-${m.iid}`"
          :href="m.url" target="_blank" rel="noopener"
          class="flex min-h-6 min-w-0 items-center gap-1.5 hover:underline"
        >
          <span class="shrink-0 font-mono text-xs text-primary">!{{ m.iid }}</span>
          <span class="min-w-0 truncate text-xs">{{ m.title }}</span>
          <span
            class="shrink-0 rounded px-1 py-px text-xs font-medium"
            :class="toneClass(MR_TONE[m.state ?? ''] ?? 'muted')"
          >{{ MR_STATE[m.state ?? ''] ? t(MR_STATE[m.state ?? '']!) : '—' }}</span>
          <span v-if="m.targetBranch" class="shrink-0 font-mono text-xs text-muted-foreground">→ {{ m.targetBranch }}</span>
          <span v-if="manyRepos" class="shrink-0 text-xs text-muted-foreground" :title="m.repo">{{ repoShort(m.repo) }}</span>
        </a>
        <a
          v-for="b in branches" :key="`br-${b.repo}-${b.name}`"
          :href="b.url" target="_blank" rel="noopener"
          class="inline-flex min-h-6 items-center truncate font-mono text-xs text-muted-foreground hover:text-foreground hover:underline"
          :title="b.repo"
        >{{ b.name }}<span v-if="manyRepos" class="font-sans text-xs"> · {{ repoShort(b.repo) }}</span></a>
      </div>
    </div>
  </section>
</template>
