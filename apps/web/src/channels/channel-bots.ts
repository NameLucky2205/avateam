// Боты мессенджеров для обращений: список, добавление, подключение приёма.
// Токен уходит на сервер один раз при добавлении и обратно не возвращается.
import type { ChannelStatusSummary } from '@avateam/shared';
import { req } from '../http';
import { i18n, t } from '@/i18n';

/** whatsapp — интеграция Wazzup по ключу API со всеми её номерами. */
export type BotChannel = 'telegram' | 'max' | 'whatsapp';

/** Куда попадают новые обращения бота (в Планфиксе — шаблон и доп. исполнители). */
export interface BotRouting {
  teamId: number | null;
  projectId: number | null;
  assigneeIds: number[];
}

export interface ChannelBot extends BotRouting {
  id: number;
  channel: BotChannel;
  username: string;
  title: string;
  greeting: string;
  isActive: boolean;
  connected: boolean;
  connectedAt: string | null;
  lastError: string;
}

export const BOT_CHANNELS: ReadonlyArray<{ key: BotChannel; label: string; color: string; tokenLabel: string; tokenHint: string }> = [
  { key: 'telegram', label: 'Telegram', color: '#2aabee', tokenLabel: i18n('Токен бота'), tokenHint: i18n('Токен выдаёт @BotFather командой /newbot.') },
  { key: 'max', label: 'MAX', color: '#6c5ce7', tokenLabel: i18n('Токен бота'), tokenHint: i18n('Токен — в business.max.ru, раздел «Чат-боты».') },
  {
    key: 'whatsapp', label: 'WhatsApp', color: '#25d366', tokenLabel: i18n('Ключ API Wazzup'),
    tokenHint: i18n('Ключ — в личном кабинете Wazzup: «Интеграции» → «API». У аккаунта Wazzup одна интеграция: пока номера подключены к Планфиксу, сюда их не перенести без отключения там.'),
  },
];

const json = (body: unknown): RequestInit => ({ body: JSON.stringify(body) });

export const channelBotsApi = {
  list: () => req<ChannelBot[]>('/api/channel-bots'),
  add: (input: { channel: BotChannel; token: string; greeting: string } & BotRouting) =>
    req<ChannelBot>('/api/channel-bots', { method: 'POST', ...json(input) }),
  update: (id: number, patch: Partial<BotRouting> & { greeting?: string; isActive?: boolean }) =>
    req<ChannelBot>(`/api/channel-bots/${id}`, { method: 'PATCH', ...json(patch) }),
  connect: (id: number, force = false) =>
    req<ChannelBot>(`/api/channel-bots/${id}/connect`, { method: 'POST', ...json({ force }) }),
  disconnect: (id: number) => req<ChannelBot>(`/api/channel-bots/${id}/disconnect`, { method: 'POST', ...json({}) }),
  remove: (id: number) => req<{ ok: true }>(`/api/channel-bots/${id}`, { method: 'DELETE' }),
};

/** Состояние бота одной фразой — для строки списка. */
export function botState(bot: Pick<ChannelBot, 'isActive' | 'connected'>): { text: string; tone: 'ok' | 'off' | 'warn' } {
  if (!bot.connected) return { text: t('Не подключён: сообщения не принимаются'), tone: 'warn' };
  if (!bot.isActive) return { text: t('Выключен: сообщения не превращаются в обращения'), tone: 'off' };
  return { text: t('Принимает сообщения'), tone: 'ok' };
}

/** Состояние каналов для журнала и «Настройки → Каналы» — слова к нему в channel-status.ts. */
export const loadChannelStatuses = (): Promise<ChannelStatusSummary[]> => req<ChannelStatusSummary[]>('/api/channels/status');
