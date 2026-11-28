// ABOUTME: Words for a Surf connection test, shared by the setup dialog and the package row.
// ABOUTME: A closed browser is the common failure, so it gets a sentence instead of Surf's raw error.

import { t } from "../i18n/i18n.js";

/**
 * @typedef {{ ok?: boolean, detail?: string, reason?: string }} SurfProbe
 */

/**
 * @param {SurfProbe | null | undefined} probe
 * @returns {string}
 */
export function surfTestText(probe) {
  if (probe?.ok) return t("packages.surf.working");
  if (probe?.reason === "browser_closed") return t("packages.surf.browserClosed");
  if (probe?.reason === "timeout") return t("packages.surf.timedOut");
  return probe?.detail || t("packages.surf.failed");
}

/**
 * Runs the live test. A host error becomes a failed probe, so the caller always gets an answer.
 * @param {{ surfStatus?: (options?: { test?: boolean }) => Promise<unknown> } | null | undefined} control
 * @returns {Promise<{ probe: SurfProbe, status: Record<string, unknown> | null }>}
 */
export async function runSurfTest(control) {
  if (typeof control?.surfStatus !== "function") {
    return { probe: { ok: false }, status: null };
  }
  try {
    const result = await control.surfStatus({ test: true });
    const status =
      result && typeof result === "object" ? /** @type {Record<string, unknown>} */ (result) : null;
    const raw =
      status?.test && typeof status.test === "object"
        ? /** @type {Record<string, unknown>} */ (status.test)
        : null;
    return {
      probe: {
        ok: Boolean(raw?.ok),
        detail: raw?.detail ? String(raw.detail) : "",
        reason: raw?.reason ? String(raw.reason) : "",
      },
      status,
    };
  } catch (error) {
    return {
      probe: { ok: false, detail: error instanceof Error ? error.message : String(error || "") },
      status: null,
    };
  }
}
