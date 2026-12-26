// Значки каналов связи — одни и те же в журнале коммуникаций и в списке
// обращений, чтобы почта или Telegram узнавались с одного взгляда везде.
import type { CommunicationChannel } from '@avateam/shared';
import { Mail, MessageCircle, MessageSquare, Phone, Send, type DsIcon } from '@/components/icons';

export const CHANNEL_ICONS: Readonly<Record<CommunicationChannel, DsIcon>> = {
  phone: Phone, email: Mail, telegram: Send, whatsapp: MessageCircle, max: MessageSquare,
};
