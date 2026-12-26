import { AsyncLocalStorage } from 'node:async_hooks';

// Защита от рекурсивного каскада автоматизаций:
// workflow -> мутация записи (updateRecord/setStatus/createRecord) -> domain_event -> workflow.
// emit сохраняет глубину из AsyncLocalStorage в payload до фиксации транзакции.
// Каждое сообщение хранит свой маркер независимо от задержки и порядка доставки.

/** Максимальная глубина каскада workflow -> событие -> workflow. */
export const MAX_WORKFLOW_CASCADE_DEPTH = 2;

export interface WorkflowCascadeFrame {
  depth: number;
  workflowId?: number;
}

const cascadeStorage = new AsyncLocalStorage<WorkflowCascadeFrame>();

/** Текущая глубина каскада в AsyncLocalStorage (0 вне исполнения workflow). */
export function getWorkflowCascadeDepth(): number {
  return cascadeStorage.getStore()?.depth ?? 0;
}

/** Выполнить функцию в контексте заданной глубины каскада workflow. */
export function runInWorkflowCascade<T>(
  frame: WorkflowCascadeFrame,
  fn: () => Promise<T>
): Promise<T> {
  return cascadeStorage.run(frame, fn);
}

/** Прочитать глубину каскада из payload доменного события (0, если не задана). */
export function extractPayloadCascadeDepth(payload: Record<string, unknown>): number {
  const raw = payload._workflowDepth ?? payload.workflowCascadeDepth;
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0) return raw;
  if (typeof raw === 'string' && raw.trim()) {
    const n = Number(raw);
    if (Number.isInteger(n) && n >= 0) return n;
  }
  return 0;
}

export interface CascadeCheckResult {
  blocked: boolean;
  depth: number;
  reason?: 'causedByWorkflow' | 'max_depth';
}

/**
 * Проверить, можно ли запускать автоматизации по входящему событию.
 * Возвращает текущую глубину каскада и признак блокировки.
 */
export function resolveIncomingCascadeDepth(
  payload: Record<string, unknown>
): CascadeCheckResult {
  const payloadDepth = extractPayloadCascadeDepth(payload);
  const alsDepth = getWorkflowCascadeDepth();
  const depth = Math.max(payloadDepth, alsDepth);

  if (payload.causedByWorkflow === true) {
    return {
      blocked: true,
      depth: Math.max(depth, MAX_WORKFLOW_CASCADE_DEPTH),
      reason: 'causedByWorkflow',
    };
  }

  if (depth >= MAX_WORKFLOW_CASCADE_DEPTH) {
    return { blocked: true, depth, reason: 'max_depth' };
  }

  return { blocked: false, depth };
}
