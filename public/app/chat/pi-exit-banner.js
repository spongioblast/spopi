// ABOUTME: The notice above the composer when Pi exits while a run is still going.
// ABOUTME: Restart is the caller's action, the same one the not-responding notice uses.

/** @type {ReturnType<typeof mountPiExitBanner> | null} */
let mounted = null;

/** @returns {ReturnType<typeof mountPiExitBanner> | null} */
export function mountedPiExitBanner() {
  return mounted;
}

/**
 * @param {HTMLElement | null | undefined} inputArea
 * @param {{
 *   t: (key: string, params?: Record<string, unknown>) => string,
 *   onRestart: () => Promise<unknown>,
 * }} deps
 */
export function mountPiExitBanner(inputArea, { t, onRestart }) {
  const banner = document.createElement("div");
  banner.className = "pi-exit-banner hidden";
  banner.setAttribute("role", "alert");
  const text = document.createElement("span");
  text.className = "pi-exit-banner-text";
  text.textContent = t("chat.piExit.message");
  const restart = document.createElement("button");
  restart.type = "button";
  restart.className = "ui-button ui-button--sm ui-button--primary";
  restart.textContent = t("chat.piExit.restart");
  banner.append(text, restart);
  inputArea?.prepend(banner);

  /** @type {string | null} */
  let closedSessionId = null;

  restart.addEventListener("click", () => {
    restart.disabled = true;
    text.textContent = t("chat.piHung.restarting");
    void onRestart().finally(() => {
      restart.disabled = false;
      text.textContent = t("chat.piExit.message");
    });
  });

  const api = {
    /** @param {string} [sessionId] */
    show(sessionId) {
      if (sessionId) closedSessionId = sessionId;
      if (!closedSessionId) closedSessionId = "";
      banner.classList.remove("hidden");
    },
    hide() {
      closedSessionId = null;
      banner.classList.add("hidden");
    },
    /** @param {string | null | undefined} sessionId */
    sync(sessionId) {
      banner.classList.toggle("hidden", !closedSessionId || sessionId !== closedSessionId);
    },
  };
  mounted = api;
  return api;
}
