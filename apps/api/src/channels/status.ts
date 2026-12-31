/**
 * Состояние каналов: подключён ли канал и откуда это известно.
 *
 * Настройка каналов живёт в переменных окружения сервера, и в интерфейсе об
 * этом не было сказано ничего: Telegram, WhatsApp, MAX и телефон выглядели
 * одинаково — что настроенные, что нет. Человек видел пустую ленту и не мог
 * понять, «никто не писал» это или «канал не подключён».
 *
 * Значения переменных наружу не отдаются — только факт, что они заданы, имена
 * переменных и адрес приёма. Токен бота остаётся на сервере.
 */
import { i18n, t, type ChannelStatusSummary } from '@avateam/shared';
import { CHANNEL_LABEL, type Channel } from './inbound.js';
import type { ChannelHealthMap } from './health.js';

export interface ChannelStatus extends ChannelStatusSummary {
  channel: Channel;
  /** Какие переменные окружения отвечают за подключение. */
  envVars: readonly string[];
  /** Куда провайдер шлёт входящие. */
  inboundPath: string;
  /** То же, что points, — прежнее имя для старых экранов. */
  bots: number;
}

/** Задана ли переменная окружения непустым значением. */
function has(name: string): boolean {
  return (process.env[name] ?? '').trim().length > 0;
}

const DEFINITIONS: ReadonlyArray<{
  channel: Channel;
  envVars: readonly string[];
  inboundPath: string;
  canSend: boolean;
  hint: string;
}> = [
  {
    channel: 'email',
    // Ящики подключаются по OAuth из «Настройки → Почта», и ключи приложения
    // берутся отсюда же. SMTP на боевом бесполезен: провайдер режет 25/465/587.
    envVars: ['MS_MAIL_CLIENT_ID'],
    inboundPath: '/api/inbound/email/webhook',
    canSend: true,
    hint: i18n('Для подключения ящиков нужен MS_MAIL_CLIENT_ID (приложение Azure AD).'),
  },
  {
    channel: 'telegram',
    envVars: ['TELEGRAM_BOT_TOKEN'],
    inboundPath: '/api/inbound/telegram/webhook',
    canSend: true,
    hint: i18n('Добавьте и подключите бота в «Настройки → Каналы».'),
  },
  {
    channel: 'whatsapp',
    envVars: ['WHATSAPP_TOKEN', 'WHATSAPP_PHONE_ID'],
    inboundPath: '/api/inbound/whatsapp/webhook',
    canSend: true,
    hint: i18n('Подключите интеграцию Wazzup в «Настройки → Каналы».'),
  },
  {
    channel: 'max',
    envVars: ['MAX_BOT_TOKEN'],
    inboundPath: '/api/inbound/max/webhook',
    canSend: true,
    hint: i18n('Добавьте и подключите бота в «Настройки → Каналы».'),
  },
  {
    channel: 'phone',
    envVars: ['ROSTELECOM_CLIENT_ID', 'ROSTELECOM_SIGNING_KEY', 'ROSTELECOM_DOMAIN'],
    inboundPath: '/api/inbound/phone/rostelecom',
    canSend: false,
    hint: i18n('Для приёма звонков подключите «Интеграционный API» Ростелекома и задайте идентификатор, ключ подписи и домен АТС на сервере.'),
  },
];

/**
 * Состояние всех каналов — для журнала и «Настройки → Каналы». health — что
 * известно из данных аккаунта (health.ts): с подключённым ботом канал работает
 * и без переменной окружения; ошибка у подключённого канала — состояние «ошибка»,
 * у неподключённого — он прежде всего не подключён.
 */
export function channelStatuses(health: ChannelHealthMap = {}): ChannelStatus[] {
  return DEFINITIONS.map((d) => {
    const own = health[d.channel] ?? {};
    const points = own.points ?? 0;
    const errors = own.errors ?? [];
    const configured = d.envVars.length === 0 || d.envVars.every(has) || points > 0;
    const state = !configured ? 'disconnected' : errors.length ? 'error' : 'connected';
    return {
      channel: d.channel,
      label: t(CHANNEL_LABEL[d.channel] ?? d.channel),
      state,
      configured,
      canSend: d.canSend && configured,
      envVars: d.envVars,
      inboundPath: d.inboundPath,
      hint: configured ? '' : t(d.hint),
      points,
      bots: points,
      ...(d.channel === 'email' && own.mailSync ? { mailSync: own.mailSync } : {}),
      lastInboundAt: own.lastInboundAt ?? null,
      lastError: errors[0] ? t(errors[0]) : '',
    };
  });
}
