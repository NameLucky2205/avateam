import { AsyncLocalStorage } from 'node:async_hooks';
import type { Role } from './sessions.js';

interface ActingRole { userId: number; role: Role; }
const context = new AsyncLocalStorage<ActingRole>();
const rank: Record<Role,number> = { member:0,admin:1,owner:2 };

export function lowerRole(actual: Role, ceiling: Role): Role {
  return rank[actual] <= rank[ceiling] ? actual : ceiling;
}

/** Потолок относится только к текущему запросу и его актору, а не к учётке. */
export function actingRole(actorId: number | null, actual: Role): Role {
  const current = context.getStore();
  return current && current.userId===actorId ? lowerRole(actual,current.role) : actual;
}

export function runWithActingRole<T>(viewer: ActingRole, fn: () => T): T {
  return context.run({ ...viewer,role:actingRole(viewer.userId,viewer.role) },fn);
}
