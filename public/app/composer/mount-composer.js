// ABOUTME: Composer submit path: resolve the input, then send or run a builtin.
// ABOUTME: A failed send restores the draft, images, and any pending fork check.

import { openRegisteredTree } from "../session/session-tree-host.js";
import { appKeybindings } from "../ui/keybindings.js";
import { randomId } from "../utils/random-id.js";
import {
  armSteer,
  disarmSteer,
  setComposerInput,
  setComposerWorking,
  steerArmed,
} from "./composer-placeholder.js";
import { mountComposerSubmitHandling } from "./composer-submit.js";
import { clearOpenDraft } from "./session-drafts.js";
import { matchCatalogCommand, resolveComposerInput } from "./slash-commands.js";

export { armSteer, disarmSteer };

/**
 * @typedef {import("./slash-commands.js").SlashCommand} SlashCommand
 *
 * @param {{
 *   input: HTMLTextAreaElement | HTMLInputElement,
 *   form: HTMLFormElement | null,
 *   pasteOffload?: { isBusy: () => boolean } | null,
 *   imageAttachments: {
 *     getImages: () => unknown[],
 *     clear: () => void,
 *     setImages: (images: unknown[]) => void,
 *   },
 *   composerAutoResize: { sync: () => void },
 *   commandCompatibility: { beginCommand: (command: unknown) => void },
 *   runtime: {
 *     request: (payload: unknown, target: unknown, opts?: unknown) => Promise<unknown>,
 *   },
 *   messageRenderer: { renderSystemMessage: (text: string) => void },
 *   settingsButton?: HTMLElement | null,
 *   showError: (error: unknown) => void,
 *   isWorking: () => boolean,
 *   getTarget: () => unknown,
 *   getCommandCatalog: () => Map<string, SlashCommand>,
 *   clearPendingFork: () => void,
 *   allowPrompt?: (() => boolean) | null,
 *   piCommands?: Record<string, (args: string) => unknown> | null,
 * }} options
 */
export function mountComposer({
  input,
  form,
  pasteOffload,
  imageAttachments,
  composerAutoResize,
  commandCompatibility,
  runtime,
  messageRenderer,
  settingsButton,
  showError,
  isWorking,
  getTarget,
  getCommandCatalog,
  clearPendingFork,
  allowPrompt,
  piCommands,
}) {
  /**
   * @param {{ altKey: boolean }} options
   */
  async function sendComposerInput({ altKey }) {
    if (pasteOffload?.isBusy()) return;
    const images = imageAttachments.getImages();
    if (!input.value.trim() && images.length === 0) return;
    const value = input.value;
    const commandCatalog = getCommandCatalog();
    const armedSend = steerArmed();
    const intent = resolveComposerInput(value, commandCatalog, {
      working: isWorking(),
      altKey: Boolean(altKey) || armedSend,
      images,
    });
    if (intent.kind === "rejected") {
      const reason = "reason" in intent ? String(intent.reason) : "rejected";
      throw new Error(reason);
    }
    if (intent.kind === "builtin") {
      const action = "action" in intent ? intent.action : undefined;
      const args = "arguments" in intent ? String(intent.arguments ?? "") : "";
      await runBuiltin(action, args);
      input.value = "";
      composerAutoResize.sync();
      clearOpenDraft(sessionIdOf(getTarget()));
      return;
    }
    const catalogCommand = matchCatalogCommand(value, commandCatalog)?.command;
    if (!catalogCommand && allowPrompt && !allowPrompt()) return;
    const command = "command" in intent ? intent.command : undefined;
    input.value = "";
    input.scrollTop = 0;
    composerAutoResize.sync();
    imageAttachments.clear();
    // Open the attribution window before the command runs: an extension command
    // executes immediately over RPC, so a capability report can arrive while the
    // request is still in flight.
    commandCompatibility.beginCommand(catalogCommand);
    try {
      await runtime.request(command, getTarget(), { idempotencyKey: randomId() });
      clearOpenDraft(sessionIdOf(getTarget()));
      if (armedSend) disarmSteer();
      setComposerWorking(isWorking());
    } catch (error) {
      input.value = value;
      composerAutoResize.sync();
      imageAttachments.setImages(images);
      clearPendingFork();
      throw error;
    }
  }

  /**
   * @param {unknown} action
   * @param {string} args
   */
  async function runBuiltin(action, args) {
    const piCommand = typeof action === "string" ? piCommands?.[action] : undefined;
    if (piCommand) {
      await piCommand(args);
      return;
    }
    const binding = appKeybindings()
      .list()
      .find((item) => item.id === action);
    if (binding) {
      binding.run();
      return;
    }
    if (action === "open_settings") settingsButton?.click();
    else if (action === "open_tree") void openRegisteredTree();
    else if (action === "show_help") {
      messageRenderer.renderSystemMessage(
        "Enter sends a prompt. While Pi works, Enter queues the message for after the run and Alt+Enter steers it in after the current step. Use // for a literal slash.",
      );
    }
  }

  setComposerInput(input);
  input.addEventListener("blur", () => {
    if (input.value.trim()) return;
    if (!steerArmed()) return;
    disarmSteer();
    setComposerWorking(isWorking());
  });

  /**
   * @param {unknown} target
   */
  function sessionIdOf(target) {
    if (!target || typeof target !== "object") return "";
    const id = /** @type {{ sessionId?: unknown }} */ (target).sessionId;
    return typeof id === "string" ? id : "";
  }

  mountComposerSubmitHandling({
    input,
    form,
    /**
     * @param {{ altKey: boolean }} options
     */
    onSubmit: ({ altKey }) => {
      sendComposerInput({ altKey }).catch(showError);
    },
  });

  return { sendComposerInput };
}
