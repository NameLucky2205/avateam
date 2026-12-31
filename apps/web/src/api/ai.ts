import { req } from '../http';

// ИИ-агенты: настраиваемые ассистенты с базой знаний (RAG) и тест-площадкой.
export interface AiAgent { id: number; name: string; model: string | null; sourceCount: number; }
export interface AiSource { id: number; title: string; content: string; }
export type AiProviderKind = 'mock' | 'openai' | 'anthropic' | 'openai-compatible';
export interface AiAgentDetail {
  id: number;
  name: string;
  systemPrompt: string;
  model: string | null;
  temperature: number;
  provider: string | null;
  toolsEnabled: boolean;
  sources: AiSource[];
}
export interface AiRunResult {
  text: string;
  usedSources: { id: number; title: string }[];
  // 'general' — источники не совпали с вопросом и приложены лишь как контекст.
  sourcesKind: 'matched' | 'general';
}

/** Действие, предложенное ассистентом: выполняется только по нажатию человека. */
export interface AiAction {
  tool: string;
  version?: number;
  details?: string;
  /** Подпись для человека: поступок, а не вызов инструмента. */
  title: string;
  args: Record<string, unknown>;
  /** Проставлено сервером после успешного выполнения через POST /api/ai/act. */
  executed?: boolean;
  /** Id предложения на сервере (#787). */
  proposalId?: number;
  preview?: { recordId?: number; recordTitle?: string; before: Record<string, unknown> | null; after: Record<string, unknown> };
  proposalStatus?: string;
  expiresAt?: string;
}

/** Запись или статья базы знаний, которых ассистент касался, отвечая. */
export interface AiRecordRef {
  id: number;
  title: string;
  objectTypeKey: string;
  statusName: string | null;
  kind?: 'record' | 'wiki';
  space?: 'wiki' | 'helpdesk';
}

export interface AiChatAnswer {
  text: string;
  chatId: number;
  messageId?: number;
  actions?: AiAction[];
  references?: AiRecordRef[];
  /** Число уникальных ПДн (152-ФЗ), замаскированных перед вызовом LLM и восстановленных локально. */
  piiRedactedCount?: number;
}

export interface AiChatListItem {
  id: number;
  title: string;
  updatedAt: string;
  hasReply?: boolean;
}

export interface AiChatMessage {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  actions?: AiAction[];
  references?: AiRecordRef[];
  piiRedactedCount?: number;
  createdAt: string;
}

export interface AiChatDetail extends AiChatListItem {
  messages: AiChatMessage[];
}

export const aiApi = {
  // --- ИИ-агенты (ассистенты с базой знаний и тест-площадкой) ---
  aiAgents: () => req<AiAgent[]>('/api/ai/agents'),
  aiAgent: (id: number) => req<AiAgentDetail>(`/api/ai/agents/${id}`),
  createAiAgent: (body: { name: string; systemPrompt?: string; model?: string | null; temperature?: number; provider?: string | null; toolsEnabled?: boolean }) =>
    req<AiAgentDetail>('/api/ai/agents', { method: 'POST', body: JSON.stringify(body) }),
  updateAiAgent: (id: number, patch: { name?: string; systemPrompt?: string; model?: string | null; temperature?: number; provider?: string | null; toolsEnabled?: boolean }) =>
    req<AiAgentDetail>(`/api/ai/agents/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  deleteAiAgent: (id: number) => req<{ ok: true }>(`/api/ai/agents/${id}`, { method: 'DELETE' }),
  addAiSource: (agentId: number, body: { title: string; content: string }) =>
    req<AiSource>(`/api/ai/agents/${agentId}/sources`, { method: 'POST', body: JSON.stringify(body) }),
  deleteAiSource: (id: number) => req<{ ok: true }>(`/api/ai/sources/${id}`, { method: 'DELETE' }),
  runAiAgent: (id: number, prompt: string) =>
    req<AiRunResult>(`/api/ai/agents/${id}/run`, { method: 'POST', body: JSON.stringify({ prompt }) }),
  /*
   * Разговор с ассистентом. Без chatId заводится новый — ответ приносит его id,
   * дальше беседа идёт в нём. actions непусто, когда ассистент предлагает
   * изменить данные: выполняет их только aiAct, по нажатию человека.
   */
  aiChat: (prompt: string, opts: { chatId?: number; agentId?: number } = {}) =>
    req<AiChatAnswer>('/api/ai/chat', {
      method: 'POST',
      body: JSON.stringify({ prompt, ...opts }),
    }),
  aiAct: (proposalId: number, decision: 'confirm' | 'reject' = 'confirm') =>
    req<{ ok: true; result?: unknown; rejected?: boolean }>('/api/ai/act', {
      method: 'POST',
      body: JSON.stringify({ proposalId, decision }),
    }),
  aiChats: () => req<AiChatListItem[]>('/api/ai/chats'),
  aiChatHistory: (id: number) => req<AiChatDetail>(`/api/ai/chats/${id}`),
  renameAiChat: (id: number, title: string) =>
    req<{ ok: true }>(`/api/ai/chats/${id}`, { method: 'PATCH', body: JSON.stringify({ title }) }),
  deleteAiChat: (id: number) => req<{ ok: true }>(`/api/ai/chats/${id}`, { method: 'DELETE' }),
  aiFeedback: (messageId: number, rating: 'up' | 'down', reason?: string) =>
    req<{ ok: true }>('/api/ai/messages/' + messageId + '/feedback', { method: 'POST', body: JSON.stringify({ rating, reason }) }),
};
