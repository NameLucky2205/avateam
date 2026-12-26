import type { Request } from 'express';

interface ReadResponse {
  destroyed: boolean;
  writableEnded: boolean;
  once(event: 'close', listener: () => void): unknown;
  off(event: 'close', listener: () => void): unknown;
}

/** Includes clients that disconnected while asynchronous authentication was still running. */
export async function withWorkflowReadCancellation<T>(
  req: Pick<Request, 'aborted'>,
  res: ReadResponse,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T | undefined> {
  const controller = new AbortController();
  const closed = () => { if (!res.writableEnded) controller.abort(); };
  res.once('close', closed);
  if (req.aborted || res.destroyed) controller.abort();
  try {
    if (!controller.signal.aborted) return await work(controller.signal);
  } catch (error) {
    if (!controller.signal.aborted) throw error;
  } finally {
    res.off('close', closed);
  }
}
