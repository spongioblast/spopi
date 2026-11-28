// ABOUTME: In-window session switch paints the on-disk transcript, then hydrates Pi's snapshot.
// ABOUTME: A newer navigationGeneration must abort a stale disk read or hydrate.

import { appRoutePath } from "../utils/router.js";

/**
 * @typedef {{
 *   getTarget: () => { workspaceId: string, sessionId: string },
 *   nextGeneration: () => number,
 *   getGeneration: () => number,
 *   setStatus: (kind: string) => void,
 *   loadBootstrapTarget: (route: { name: string, workspaceId: string, sessionId: string }) => Promise<object>,
 *   setDiskHistoryFallback: (value: null) => void,
 *   loadDiskHistory?: (sessionId: string, generation: number) => Promise<void>,
 *   adoptTarget: (target: object, opts?: { updateRoute?: boolean }) => Promise<void>,
 *   history: { pushState: (state: null, title: string, url: string) => void },
 *   runtime: { request: (cmd: object, target?: object) => Promise<unknown> },
 *   hydrateSnapshotOnce: () => Promise<void>,
 * }} SwitchSessionContext
 */

/**
 * @param {string} sessionId
 * @param {SwitchSessionContext} ctx
 * @returns {Promise<void>}
 */
export async function switchSessionTo(sessionId, ctx) {
  if (!sessionId || sessionId === ctx.getTarget().sessionId) return;
  const generation = ctx.nextGeneration();
  ctx.setStatus("loading");
  const workspaceId = ctx.getTarget().workspaceId;
  const nextTarget = await ctx.loadBootstrapTarget({ name: "session", workspaceId, sessionId });
  if (generation !== ctx.getGeneration()) return;
  ctx.setDiskHistoryFallback(null);
  await ctx.adoptTarget(nextTarget, { updateRoute: false });
  if (generation !== ctx.getGeneration()) return;
  const target = ctx.getTarget();
  ctx.history.pushState(
    null,
    "",
    appRoutePath({ name: "session", workspaceId: target.workspaceId, sessionId: target.sessionId }),
  );
  if (generation !== ctx.getGeneration()) return;
  try {
    await ctx.loadDiskHistory?.(target.sessionId, generation);
    if (generation !== ctx.getGeneration()) return;
    await ctx.hydrateSnapshotOnce();
    if (generation !== ctx.getGeneration()) return;
  } catch (error) {
    if (generation !== ctx.getGeneration()) return;
    console.warn("[switchSession] session history failed to load:", error);
    ctx.setStatus("connected");
  }
}
