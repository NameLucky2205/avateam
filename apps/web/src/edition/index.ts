import { readonly, ref, type DeepReadonly, type Ref } from 'vue';
import {
  canMutateCapability as checkCanMutateCapability,
  communityEditionContext,
  hasCapability as checkHasCapability,
  isCapabilityReadOnly as checkIsCapabilityReadOnly,
  type CapabilityKey,
  type EditionContext,
} from '@avateam/shared';

const editionState: Ref<EditionContext> = ref(communityEditionContext());

/** Readonly reactive edition context hydrated from the API (defaults to Community Edition). */
export const editionContext: DeepReadonly<Ref<EditionContext>> = readonly(editionState);

/** Replace the active edition context with a fresh immutable snapshot. */
export function setEditionContext(ctx: EditionContext): void {
  editionState.value = Object.freeze({
    ...ctx,
    capabilities: Object.freeze([...ctx.capabilities]),
    readOnlyCapabilities: Object.freeze([...ctx.readOnlyCapabilities]),
    limits: ctx.limits ? Object.freeze({ ...ctx.limits }) : null,
  });
}

/** Reset the edition context back to Community Edition defaults (e.g. on logout or in tests). */
export function resetEditionContext(): void {
  editionState.value = communityEditionContext();
}

/** True when the capability is accessible (active, grace, or expired read-only). */
export function hasCapability(cap: CapabilityKey): boolean {
  return checkHasCapability(editionState.value, cap);
}

/** True when the capability allows mutations (active or within grace period). */
export function canMutateCapability(cap: CapabilityKey): boolean {
  return checkCanMutateCapability(editionState.value, cap);
}

/** True when the capability is degraded to read-only after license expiry. */
export function isCapabilityReadOnly(cap: CapabilityKey): boolean {
  return checkIsCapabilityReadOnly(editionState.value, cap);
}

/** True when running an Enterprise Edition build/context. */
export function isEnterprise(): boolean {
  return editionState.value.edition === 'enterprise';
}
