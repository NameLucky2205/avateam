<script setup lang="ts">
import { computed, defineAsyncComponent } from 'vue';
import { CE_LIMITS } from '@avateam/shared';
import { editionComponentRegistry } from '@edition';
import { Badge } from '@/components/ui/badge';
import { editionContext, isEnterprise } from '../../edition';
import { t } from '@/i18n';

const EnterpriseLicenseDetails = editionComponentRegistry.LicenseDetails
  ? defineAsyncComponent(editionComponentRegistry.LicenseDetails)
  : null;

const ctx = computed(() => editionContext.value);
const enterprise = computed(() => isEnterprise());

const planTitle = computed(() => {
  switch (ctx.value.plan) {
    case 'enterprise': return 'Enterprise';
    case 'pro': return 'Pro';
    case 'cloud': return 'Cloud';
    default: return 'Community Edition (Apache-2.0)';
  }
});

const limits = computed(() => ctx.value.limits ?? CE_LIMITS);
</script>

<template>
  <div class="space-y-4" data-testid="edition-panel">
    <div class="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/30 px-4 py-3">
      <div>
        <div class="text-xs text-muted-foreground">{{ t('Активная редакция') }}</div>
        <div class="mt-0.5 text-base font-semibold text-foreground">{{ planTitle }}</div>
      </div>
      <Badge :variant="enterprise ? 'default' : 'secondary'">
        {{ enterprise ? 'Commercial' : 'Open Source' }}
      </Badge>
    </div>

    <component :is="EnterpriseLicenseDetails" v-if="enterprise && EnterpriseLicenseDetails" />

    <div v-else class="space-y-3">
      <p class="text-sm text-muted-foreground"> {{ t('Вы используете бесплатную') }} <strong>Community Edition</strong> {{ t('без ограничений по числу сотрудников и записей. Коммерческие модули') }} <strong>Pro</strong> {{ t('и') }} <strong>Enterprise</strong> {{ t('подключаются офлайн-ключом Ed25519 без привязки к внешним серверам.') }} </p>

      <div class="grid gap-2.5 sm:grid-cols-3">
        <div class="rounded-lg border border-border bg-card p-3">
          <div class="text-xs text-muted-foreground">{{ t('Сценарии автоматизации') }}</div>
          <div class="mt-1 text-lg font-semibold tabular-nums text-foreground">{{ t('до {count}', { count: limits.maxBasicWorkflows }) }}</div>
          <div class="text-xs text-muted-foreground">{{ t('Безлимит в Pro') }}</div>
        </div>
        <div class="rounded-lg border border-border bg-card p-3">
          <div class="text-xs text-muted-foreground">{{ t('RAG ИИ-агенты') }}</div>
          <div class="mt-1 text-lg font-semibold tabular-nums text-foreground">{{ t('до {count}', { count: limits.maxRagAgents }) }}</div>
          <div class="text-xs text-muted-foreground">{{ t('Безлимит в Pro') }}</div>
        </div>
        <div class="rounded-lg border border-border bg-card p-3">
          <div class="text-xs text-muted-foreground">{{ t('Боты каналов') }}</div>
          <div class="mt-1 text-lg font-semibold tabular-nums text-foreground">{{ limits.maxTelegramBots }} Telegram</div>
          <div class="text-xs text-muted-foreground">{{ t('Telegram + MAX + WhatsApp в Pro') }}</div>
        </div>
      </div>

      <div class="pt-1">
        <a
          href="https://avateam.ru/pricing"
          target="_blank"
          rel="noopener noreferrer"
          class="inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline"
        > {{ t('Сравнить Community, Pro и Enterprise →') }} </a>
      </div>
    </div>
  </div>
</template>
