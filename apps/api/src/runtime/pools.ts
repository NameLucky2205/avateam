/** Attempt every pool even if one close fails, and wait for all of them. */
export async function closePools(pools: readonly { end(): Promise<void> }[]): Promise<void> {
  const results = await Promise.allSettled(pools.map((pool) => Promise.resolve().then(() => pool.end())));
  const failure = results.find((result) => result.status === 'rejected');
  if (failure?.status === 'rejected') throw failure.reason;
}
