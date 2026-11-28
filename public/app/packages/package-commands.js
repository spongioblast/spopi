// ABOUTME: Puts a package slash command into the open chat composer.
// ABOUTME: It does not send. With no chat, the caller leaves the button disabled.

/**
 * @param {unknown} name
 * @returns {string}
 */
export function packageCommandText(name) {
  const trimmed = String(name || "")
    .trim()
    .replace(/^\//, "");
  return trimmed ? `/${trimmed}` : "";
}

/**
 * @param {HTMLTextAreaElement | HTMLInputElement | null | undefined} input
 * @param {unknown} name
 * @returns {boolean}
 */
export function insertPackageCommand(input, name) {
  if (!input) return false;
  const text = packageCommandText(name);
  if (!text) return false;
  input.value = text;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.focus();
  if (typeof input.setSelectionRange === "function") {
    input.setSelectionRange(text.length, text.length);
  }
  return true;
}
