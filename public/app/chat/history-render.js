// ABOUTME: Draws turns as prompt, one work row, then the final answer, live and from history.
// ABOUTME: Only the newest turns are mounted until the reader scrolls up; a same-id snapshot is not drawn again.

/**
 * @typedef {{
 *   type?: string,
 *   text?: string,
 *   id?: string,
 *   name?: string,
 *   arguments?: Record<string, unknown>,
 * }} HistoryContentBlock
 *
 * @typedef {{
 *   role?: string,
 *   type?: string,
 *   content?: string | HistoryContentBlock[],
 *   toolCallId?: string,
 *   isError?: boolean,
 *   usage?: unknown,
 *   timestamp?: number,
 *   entryId?: string,
 *   targetId?: string,
 *   replacement?: unknown,
 * }} HistoryEntry
 *
 * @typedef {{
 *   wrapper: HTMLElement,
 *   body: HTMLElement,
 *   setLabel: (text: string) => void,
 *   setStreaming: (isStreaming: boolean) => void,
 *   markDone: () => void,
 *   flagThinkingOnly: () => void,
 * }} ProcessDetailsGroup
 *
 * @typedef {{
 *   clear: () => void,
 *   createHistoryCard: (
 *     toolExecution: { toolCallId?: string, toolName?: string, args?: Record<string, unknown> },
 *     targetContainer?: HTMLElement | null,
 *   ) => void,
 *   addHistoryResult: (toolCallId?: string, result?: HistoryEntry, isError?: boolean) => void,
 *   setLiveTarget?: (host: HTMLElement | null) => void,
 * }} HistoryToolRenderer
 *
 * @typedef {{
 *   clear: () => void,
 *   renderWelcome: () => void,
 *   renderUserMessage: (message: HistoryEntry, isHistory?: boolean) => unknown,
 *   renderAssistantMessage: (
 *     message: unknown,
 *     isStreaming?: boolean,
 *     isHistory?: boolean,
 *     targetContainer?: HTMLElement | null,
 *   ) => HTMLElement | null | undefined | void,
 *   renderError: (errorMessage: string) => void,
 *   forceScrollToBottom: () => void,
 *   setThinkingHost?: (messageElement: HTMLElement, host: HTMLElement | null) => void,
 * }} HistoryMessageRenderer
 *
 * @typedef {{
 *   workbench: { setContextMessages?: (messages: HistoryEntry[]) => void },
 *   messagesElement: HTMLElement,
 *   extensionUi: { requeueForegroundPrompt: () => boolean },
 *   messageRenderer: HistoryMessageRenderer,
 *   toolRenderer: HistoryToolRenderer,
 *   captureExpandedProcessGroups: (container: ParentNode) => Set<number>,
 *   createProcessDetailsGroup: (options?: { expanded?: boolean }) => ProcessDetailsGroup,
 *   summarizeProcessGroup: (stepCount: number, toolCallCount: number) => string,
 *   logMessagesDom: (label: string, extra?: Record<string, unknown>) => void,
 *   t: (key: string, params?: Record<string, unknown>) => string,
 *   getSessionId: () => string | null | undefined,
 *   loadHistoryPage?: ((query: Record<string, unknown>) => Promise<unknown>) | null,
 *   applyActiveSearchHighlight: (options?: { scrollToFirst?: boolean }) => number,
 *   extractAssistantError: (
 *     message: HistoryEntry,
 *     options?: { fallback?: string },
 *   ) => string | null,
 *   getLiveProcessGroup: () => ProcessDetailsGroup | null,
 *   setLiveProcessGroup: (group: ProcessDetailsGroup | null) => void,
 * }} HistoryRendererDeps
 */

import { summarizeMessageRoles } from "../session/session-log.js";
import { chatFollow } from "../ui/chat-follow.js";
import {
  anchoredScrollTop,
  earlierMessageStart,
  messageChainId,
  messageIndexForQuery,
  sameMessageChain,
  tailMessageStart,
  turnCountBefore,
  turnRanges,
  turnStartContaining,
  userCountBefore,
} from "./history-window.js";
import { setHistoryWindow } from "./history-window-host.js";
import { forgetChangedPaths, mountReviewCard } from "./turn-block.js";
import { changedFilesInRange, earlierUserEntryIds, turnProjectRoot } from "./turn-files.js";
import { ensureNewestRestore } from "./turn-meta.js";

/**
 * @param {HistoryEntry[]} messages
 * @param {number} start
 * @param {number} end
 * @param {(message: HistoryEntry, options?: { fallback?: string }) => string | null} extractAssistantError
 * @param {string} fallback
 * @returns {string | null}
 */
function lastAssistantErrorInRange(messages, start, end, extractAssistantError, fallback) {
  for (let i = end - 1; i >= start; i -= 1) {
    if (messages[i]?.role === "assistant") {
      return extractAssistantError(messages[i], { fallback });
    }
  }
  return null;
}

/**
 * @param {unknown} content
 * @returns {string}
 */
function assistantTextOf(content) {
  if (!Array.isArray(content)) return "";
  return content
    .filter((block) => block?.type === "text")
    .map((block) => block.text ?? "")
    .join("\n")
    .trim();
}

/**
 * @param {unknown} content
 * @returns {{ processBlocks: HistoryContentBlock[], answerBlocks: HistoryContentBlock[] }}
 */
function splitFinalAssistantBlocks(content) {
  if (!Array.isArray(content)) return { processBlocks: [], answerBlocks: [] };
  let lastNonTextIdx = -1;
  for (let i = 0; i < content.length; i++) {
    if (content[i]?.type !== "text") lastNonTextIdx = i;
  }
  return {
    processBlocks: content.slice(0, lastNonTextIdx + 1),
    answerBlocks: content.slice(lastNonTextIdx + 1),
  };
}

/**
 * @param {HistoryContentBlock[]} blocks
 * @param {Map<string | undefined, HistoryEntry>} toolResults
 * @param {HTMLElement} targetContainer
 * @param {HistoryToolRenderer} toolRenderer
 * @returns {number}
 */
function renderToolCallBlocks(blocks, toolResults, targetContainer, toolRenderer) {
  let count = 0;
  for (const block of blocks) {
    if (block?.type !== "toolCall") continue;
    count += 1;
    toolRenderer.createHistoryCard(
      { toolCallId: block.id, toolName: block.name, args: block.arguments ?? {} },
      targetContainer,
    );
    const result = toolResults.get(block.id);
    if (result) toolRenderer.addHistoryResult(block.id, result, result.isError);
  }
  return count;
}

/**
 * @param {HistoryRendererDeps} options
 */
export function createHistoryRenderer({
  workbench,
  messagesElement,
  extensionUi,
  messageRenderer,
  toolRenderer,
  captureExpandedProcessGroups,
  createProcessDetailsGroup,
  summarizeProcessGroup,
  logMessagesDom,
  t,
  getSessionId,
  loadHistoryPage = null,
  applyActiveSearchHighlight,
  extractAssistantError,
  getLiveProcessGroup,
  setLiveProcessGroup,
}) {
  /** @type {HistoryEntry[]} */
  let paintedMessages = [];
  let paintedEditKey = "";
  /** @type {HistoryEntry[]} */
  let storedMessages = [];
  /** @type {HistoryEntry[]} */
  let storedEdits = [];
  /** @type {Array<[number, number]>} */
  let storedTurns = [];
  let renderedStart = 0;
  let usersBeforeOrigin = 0;
  let turnsBeforeOrigin = 0;
  let userIndexBase = 0;
  let revealing = false;

  if (messagesElement && messagesElement.dataset.historyWindowBound !== "1") {
    messagesElement.dataset.historyWindowBound = "1";
    messagesElement.addEventListener(
      "scroll",
      () => {
        if (revealing || !hasEarlier()) return;
        if (messagesElement.scrollTop > 64) return;
        if (messagesElement.scrollHeight <= messagesElement.clientHeight + 8) return;
        if (chatFollow(messagesElement).pinned) return;
        revealEarlier();
      },
      { passive: true },
    );
    messagesElement.addEventListener("click", (event) => {
      const target = event.target;
      if (!(target instanceof Element) || !target.closest(".earlier-messages")) return;
      event.preventDefault();
      revealEarlier();
    });
  }

  /**
   * @param {unknown} entries
   * @returns {boolean}
   */
  /**
   * @param {unknown} entries
   * @returns {HistoryEntry[]}
   */
  function roleMessages(entries) {
    return /** @type {HistoryEntry[]} */ (
      (Array.isArray(entries) ? entries : []).filter((entry) => entry?.role)
    );
  }

  /**
   * @param {unknown} entries
   * @returns {HistoryEntry[]}
   */
  function editMessages(entries) {
    return /** @type {HistoryEntry[]} */ (
      (Array.isArray(entries) ? entries : []).filter((entry) => entry?.type === "context_edit")
    );
  }

  function hasEarlier() {
    return renderedStart > 0 || usersBeforeOrigin > 0 || turnsBeforeOrigin > 0;
  }

  /**
   * @param {HistoryEntry[]} messages
   * @returns {string}
   */
  function firstEntryId(messages) {
    for (const message of messages) {
      const id = messageChainId(message);
      if (id) return id;
    }
    return "";
  }

  /**
   * @param {unknown} entries
   * @param {{ paged?: boolean, usersBefore?: number, turnsBefore?: number } | null} [meta]
   */
  function renderHistory(entries, meta) {
    if (meta?.paged) {
      return paintPaged(entries, meta, { scrollBottom: true });
    }
    const messages = roleMessages(entries);
    const turns = turnRanges(messages);
    const start = tailMessageStart(turns);
    if (loadHistoryPage && start > 0) {
      return paintPaged(
        messages.slice(start),
        {
          paged: true,
          usersBefore: userCountBefore(messages, start),
          turnsBefore: turnCountBefore(turns, start),
        },
        { scrollBottom: true },
      );
    }
    return paintFull(entries);
  }

  /** @param {unknown} entries */
  function paintFull(entries) {
    const messages = roleMessages(entries);
    const contextEdits = /** @type {HistoryEntry[]} */ (
      (Array.isArray(entries) ? entries : []).filter((entry) => entry?.type === "context_edit")
    );
    workbench.setContextMessages?.(messages);
    const editKey = contextEdits
      .map((edit) => `${edit.targetId || ""}:${edit.replacement == null ? 0 : 1}`)
      .join("|");
    if (sameMessageChain(paintedMessages, messages) && editKey === paintedEditKey) {
      console.info("[spopi] session load: renderHistory skipped same chain", {
        sessionId: getSessionId(),
        messageCount: messages.length,
      });
      return false;
    }
    console.info("[spopi] session load: renderHistory start", {
      sessionId: getSessionId(),
      messageCount: messages.length,
      roles: summarizeMessageRoles(messages),
      existingChildCount: messagesElement?.children?.length ?? null,
    });
    const hadInFlightPrompt = extensionUi.requeueForegroundPrompt();
    const expandedProcessGroups = captureExpandedProcessGroups(messagesElement);
    messageRenderer.clear();
    toolRenderer.clear();
    forgetChangedPaths();
    setLiveProcessGroup(null);
    if (messages.length === 0) {
      paintedMessages = [];
      paintedEditKey = editKey;
      storedMessages = [];
      storedEdits = [];
      storedTurns = [];
      renderedStart = 0;
      usersBeforeOrigin = 0;
      turnsBeforeOrigin = 0;
      userIndexBase = 0;
      publishWindow();
      paintEarlierRow();
      messageRenderer.renderWelcome();
      applyActiveSearchHighlight({ scrollToFirst: false });
      ensureNewestRestore(messagesElement, t);
      logMessagesDom("renderHistory empty", { sessionId: getSessionId() });
      return hadInFlightPrompt;
    }

    const userIds = messages
      .filter((message) => message.role === "user" && message.entryId)
      .map((message) => message.entryId || "");
    const projectRoot = turnProjectRoot();

    /** @type {Map<string | undefined, HistoryEntry>} */
    const toolResults = new Map();
    for (const message of messages) {
      if (message.role === "toolResult") toolResults.set(message.toolCallId, message);
    }

    const turns = turnRanges(messages);
    storedMessages = messages;
    storedEdits = contextEdits;
    storedTurns = turns;
    renderedStart = tailMessageStart(turns);
    usersBeforeOrigin = 0;
    turnsBeforeOrigin = 0;
    userIndexBase = 0;
    const visibleTurns = turns.filter(([from]) => from >= renderedStart);
    renderTurnRange(
      messages,
      visibleTurns,
      toolResults,
      userIds,
      projectRoot,
      expandedProcessGroups,
    );
    finishHistoryPaint(messages, contextEdits, hadInFlightPrompt, editKey);
    return hadInFlightPrompt;
  }

  /**
   * @param {HistoryEntry[]} messages
   * @param {Array<[number, number]>} range
   * @param {Map<string | undefined, HistoryEntry>} toolResults
   * @param {string[]} userIds
   * @param {string} projectRoot
   * @param {Set<number>} expandedProcessGroups
   */
  function renderTurnRange(
    messages,
    range,
    toolResults,
    userIds,
    projectRoot,
    expandedProcessGroups,
  ) {
    let processGroupIndex = 0;
    let nextUserIndex = userIndexBase + userCountBefore(messages, range[0]?.[0] ?? 0);
    for (const [start, end] of range) {
      const anchor = messages[start];
      let bodyStart = start;
      if (anchor.role === "user") {
        const node = messageRenderer.renderUserMessage(anchor, true);
        if (node instanceof HTMLElement) node.dataset.userIndex = String(nextUserIndex);
        nextUserIndex += 1;
        bodyStart = start + 1;
      }

      let finalAssistantIdx = -1;
      for (let i = end - 1; i >= bodyStart; i--) {
        if (messages[i].role === "assistant" && assistantTextOf(messages[i].content)) {
          finalAssistantIdx = i;
          break;
        }
      }

      /** @type {ProcessDetailsGroup | null} */
      let group = null;
      let stepCount = 0;
      let toolCallCount = 0;
      const ensureGroup = () => {
        if (!group) {
          group = createProcessDetailsGroup({
            expanded: expandedProcessGroups.has(processGroupIndex),
          });
          processGroupIndex += 1;
          messagesElement.appendChild(group.wrapper);
        }
        return group;
      };

      for (let i = bodyStart; i < end; i++) {
        const message = messages[i];
        if (message.role !== "assistant") continue;
        if (i === finalAssistantIdx) {
          const { processBlocks, answerBlocks } = splitFinalAssistantBlocks(message.content);
          const isUnterminatedTurn = answerBlocks.length === 0 && i === messages.length - 1;
          if (isUnterminatedTurn) {
            const leadingText = processBlocks.filter((b) => b.type === "text");
            if (leadingText.length > 0) {
              messageRenderer.renderAssistantMessage(
                {
                  content: leadingText,
                  usage: message.usage,
                  timestamp: message.timestamp,
                  entryId: message.entryId,
                },
                false,
                true,
              );
            }
            const remainingProcessBlocks = processBlocks.filter((b) => b.type !== "text");
            if (remainingProcessBlocks.some((b) => b.type === "thinking")) {
              const el = messageRenderer.renderAssistantMessage(
                { content: remainingProcessBlocks, usage: message.usage },
                false,
                true,
                ensureGroup().body,
              );
              if (el) stepCount += 1;
            }
            if (remainingProcessBlocks.some((b) => b.type === "toolCall")) {
              toolCallCount += renderToolCallBlocks(
                remainingProcessBlocks,
                toolResults,
                ensureGroup().body,
                toolRenderer,
              );
            }
          } else {
            if (processBlocks.some((b) => b.type === "text" || b.type === "thinking")) {
              const el = messageRenderer.renderAssistantMessage(
                { content: processBlocks, usage: message.usage },
                false,
                true,
                ensureGroup().body,
              );
              if (el) stepCount += 1;
            }
            if (processBlocks.some((b) => b.type === "toolCall")) {
              toolCallCount += renderToolCallBlocks(
                processBlocks,
                toolResults,
                ensureGroup().body,
                toolRenderer,
              );
            }
          }
          if (answerBlocks.length > 0) {
            messageRenderer.renderAssistantMessage(
              {
                content: answerBlocks,
                usage: message.usage,
                timestamp: message.timestamp,
                entryId: message.entryId,
              },
              false,
              true,
            );
          }
        } else {
          const processGroup = ensureGroup();
          const el = messageRenderer.renderAssistantMessage(
            message,
            false,
            true,
            processGroup.body,
          );
          if (el) stepCount += 1;
          toolCallCount += renderToolCallBlocks(
            /** @type {HistoryContentBlock[]} */ (message.content ?? []),
            toolResults,
            processGroup.body,
            toolRenderer,
          );
        }
      }

      const turnError = lastAssistantErrorInRange(
        messages,
        bodyStart,
        end,
        extractAssistantError,
        t("messages.providerError"),
      );
      if (turnError) messageRenderer.renderError(turnError);
      const turnGroup = /** @type {ProcessDetailsGroup | null} */ (group);
      if (turnGroup) {
        if (turnGroup.body.children.length > 0) {
          turnGroup.setLabel(summarizeProcessGroup(stepCount, toolCallCount));
          turnGroup.flagThinkingOnly();
        } else turnGroup.wrapper.remove();
      }
      const userEntryId = anchor.role === "user" ? anchor.entryId : undefined;
      mountReviewCard(
        messagesElement,
        {
          files: changedFilesInRange(messages, bodyStart, end, toolResults, projectRoot),
          userEntryId,
          fallbackEntryIds: earlierUserEntryIds(userIds, userEntryId || ""),
        },
        t,
      );
    }
  }

  /**
   * @param {HistoryEntry[]} messages
   * @param {HistoryEntry[]} contextEdits
   * @param {boolean} hadInFlightPrompt
   * @param {string} editKey
   */
  function finishHistoryPaint(messages, contextEdits, hadInFlightPrompt, editKey) {
    paintedMessages = messages;
    paintedEditKey = editKey;
    publishWindow();
    paintEarlierRow();
    ensureNewestRestore(messagesElement, t);
    const highlighted = applyActiveSearchHighlight();
    renderContextEdits(contextEdits);
    if (highlighted === 0) messageRenderer.forceScrollToBottom();
    logMessagesDom("renderHistory complete", {
      sessionId: getSessionId(),
      inputCount: messages.length,
      renderedFrom: renderedStart,
      turnCount: storedTurns.length - turnCountBefore(storedTurns, renderedStart),
      highlighted,
    });
    return hadInFlightPrompt;
  }

  function paintEarlierRow() {
    const existing = messagesElement.querySelector(":scope > .earlier-messages");
    const hiddenTurns = turnsBeforeOrigin + turnCountBefore(storedTurns, renderedStart);
    const hiddenUsers = usersBeforeOrigin + userCountBefore(storedMessages, renderedStart);
    if (hiddenTurns <= 0 && hiddenUsers <= 0) {
      existing?.remove();
      messagesElement.dataset.hiddenTurns = "0";
      messagesElement.dataset.hiddenUsers = "0";
      return;
    }
    /** @type {HTMLButtonElement} */
    const row = existing instanceof HTMLButtonElement ? existing : document.createElement("button");
    row.type = "button";
    row.className = "earlier-messages";
    const label = t("chat.earlierMessages");
    row.textContent = label;
    row.title = label;
    if (!existing) messagesElement.prepend(row);
    else if (messagesElement.firstElementChild !== row) messagesElement.prepend(row);
    messagesElement.dataset.hiddenTurns = String(hiddenTurns);
    messagesElement.dataset.hiddenUsers = String(hiddenUsers);
  }

  function publishWindow() {
    setHistoryWindow({
      hiddenUserCount: () => usersBeforeOrigin + userCountBefore(storedMessages, renderedStart),
      revealEntry: (entryId) => {
        const index = storedMessages.findIndex((message) => messageChainId(message) === entryId);
        if (index >= 0) return revealThrough(index);
        if (!loadHistoryPage) return false;
        return Promise.resolve(loadHistoryPage({ aroundEntryId: entryId })).then((page) =>
          showFetched(/** @type {{ messages?: unknown }} */ (page), { scrollToEntry: entryId }),
        );
      },
      revealQuery: (query) => {
        const index = messageIndexForQuery(storedMessages, query);
        if (index >= 0) return revealThrough(index);
        if (!loadHistoryPage) return false;
        return Promise.resolve(loadHistoryPage({ aroundQuery: query })).then((page) =>
          showFetched(/** @type {{ messages?: unknown }} */ (page), { scrollToQuery: query }),
        );
      },
      revealIndex: (index) => revealThrough(index),
    });
  }

  /** @param {number} messageIndex @returns {boolean} */
  function revealThrough(messageIndex) {
    if (!storedTurns.length || messageIndex < 0 || messageIndex >= storedMessages.length)
      return false;
    if (messageIndex >= renderedStart) return true;
    const from = turnStartContaining(storedTurns, messageIndex);
    return prependRange(from);
  }

  function revealEarlier() {
    if (revealing || !hasEarlier()) return false;
    if (renderedStart > 0) {
      const from = earlierMessageStart(storedTurns, renderedStart);
      if (from >= renderedStart) return false;
      return prependRange(from);
    }
    const entryId = firstEntryId(storedMessages);
    if (!entryId || !loadHistoryPage) return false;
    revealing = true;
    return Promise.resolve(loadHistoryPage({ beforeEntryId: entryId }))
      .then((page) => {
        const record =
          /** @type {{ messages?: unknown[], usersBefore?: number, turnsBefore?: number } | null} */ (
            page
          );
        if (!record?.messages?.length) return false;
        prependFetched(record);
        return true;
      })
      .finally(() => {
        revealing = false;
      });
  }

  /**
   * @param {{ messages?: unknown, usersBefore?: number, turnsBefore?: number } | null | undefined} page
   * @param {{ scrollToEntry?: string, scrollToQuery?: string }} focus
   */
  function showFetched(page, focus) {
    if (!page?.messages) return false;
    paintPaged(
      page.messages,
      { ...page, paged: true },
      {
        scrollBottom: false,
        scrollToEntry: focus.scrollToEntry || "",
        scrollToQuery: focus.scrollToQuery || "",
      },
    );
    return true;
  }

  /**
   * @param {{ messages?: unknown, usersBefore?: number, turnsBefore?: number }} page
   */
  function prependFetched(page) {
    const batch = roleMessages(page.messages);
    if (!batch.length || !messagesElement) return;
    const previousTop = messagesElement.scrollTop;
    const previousHeight = messagesElement.scrollHeight;
    const before = messagesElement.childElementCount;
    const turns = turnRanges(batch);
    userIndexBase = page.usersBefore || 0;
    const userIds = batch
      .filter((message) => message.role === "user" && message.entryId)
      .map((message) => message.entryId || "");
    const toolResults = new Map();
    for (const message of batch) {
      if (message.role === "toolResult") toolResults.set(message.toolCallId, message);
    }
    renderTurnRange(batch, turns, toolResults, userIds, turnProjectRoot(), new Set());
    const added = [...messagesElement.children].slice(before);
    let after = messagesElement.querySelector(":scope > .earlier-messages");
    if (!(after instanceof HTMLElement)) messagesElement.prepend(...added);
    else {
      for (const node of added) {
        after.after(node);
        after = /** @type {HTMLElement} */ (node);
      }
    }
    usersBeforeOrigin = page.usersBefore || 0;
    turnsBeforeOrigin = page.turnsBefore || 0;
    userIndexBase = usersBeforeOrigin;
    storedMessages = [...batch, ...storedMessages];
    storedEdits = [...editMessages(page.messages), ...storedEdits];
    storedTurns = turnRanges(storedMessages);
    renderedStart = 0;
    paintEarlierRow();
    messagesElement.scrollTop = anchoredScrollTop(
      previousTop,
      previousHeight,
      messagesElement.scrollHeight,
    );
    renderContextEdits(editMessages(page.messages));
  }

  /**
   * @param {unknown} entries
   * @param {{ paged?: boolean, usersBefore?: number, turnsBefore?: number }} meta
   * @param {{ scrollBottom?: boolean, scrollToEntry?: string, scrollToQuery?: string }} options
   */
  function paintPaged(entries, meta, options) {
    const messages = roleMessages(entries);
    const contextEdits = editMessages(entries);
    workbench.setContextMessages?.(messages);
    const editKey = contextEdits
      .map((edit) => `${edit.targetId || ""}:${edit.replacement == null ? 0 : 1}`)
      .join("|");
    if (sameMessageChain(paintedMessages, messages) && editKey === paintedEditKey) {
      console.info("[spopi] session load: renderHistory skipped same chain", {
        sessionId: getSessionId(),
        messageCount: messages.length,
      });
      return false;
    }
    console.info("[spopi] session load: renderHistory start", {
      sessionId: getSessionId(),
      messageCount: messages.length,
      roles: summarizeMessageRoles(messages),
      existingChildCount: messagesElement?.children?.length ?? null,
    });
    const hadInFlightPrompt = extensionUi.requeueForegroundPrompt();
    const expandedProcessGroups = captureExpandedProcessGroups(messagesElement);
    messageRenderer.clear();
    toolRenderer.clear();
    forgetChangedPaths();
    setLiveProcessGroup(null);
    usersBeforeOrigin = meta.usersBefore || 0;
    turnsBeforeOrigin = meta.turnsBefore || 0;
    userIndexBase = usersBeforeOrigin;
    storedMessages = messages;
    storedEdits = contextEdits;
    storedTurns = turnRanges(messages);
    renderedStart = 0;
    if (messages.length === 0) {
      publishWindow();
      paintEarlierRow();
      messageRenderer.renderWelcome();
      applyActiveSearchHighlight({ scrollToFirst: false });
      ensureNewestRestore(messagesElement, t);
      logMessagesDom("renderHistory empty", { sessionId: getSessionId() });
      return hadInFlightPrompt;
    }
    const userIds = messages
      .filter((message) => message.role === "user" && message.entryId)
      .map((message) => message.entryId || "");
    const toolResults = new Map();
    for (const message of messages) {
      if (message.role === "toolResult") toolResults.set(message.toolCallId, message);
    }
    renderTurnRange(
      messages,
      storedTurns,
      toolResults,
      userIds,
      turnProjectRoot(),
      expandedProcessGroups,
    );
    paintedMessages = messages;
    paintedEditKey = editKey;
    publishWindow();
    paintEarlierRow();
    ensureNewestRestore(messagesElement, t);
    const highlighted = applyActiveSearchHighlight({ scrollToFirst: false });
    renderContextEdits(contextEdits);
    if (options.scrollToEntry) {
      const node = messagesElement.querySelector(
        `[data-entry-id="${String(options.scrollToEntry).replaceAll('"', "")}"]`,
      );
      if (node instanceof HTMLElement) node.scrollIntoView({ block: "center" });
    } else if (options.scrollBottom !== false && highlighted === 0) {
      messageRenderer.forceScrollToBottom();
    }
    logMessagesDom("renderHistory complete", {
      sessionId: getSessionId(),
      inputCount: messages.length,
      renderedFrom: usersBeforeOrigin,
      turnCount: storedTurns.length,
      highlighted,
    });
    return hadInFlightPrompt;
  }

  /** @param {number} from @returns {boolean} */
  function prependRange(from) {
    if (from >= renderedStart || revealing) return false;
    revealing = true;
    const previousTop = messagesElement.scrollTop;
    const previousHeight = messagesElement.scrollHeight;
    const before = messagesElement.childElementCount;
    const range = storedTurns.filter(([start]) => start >= from && start < renderedStart);
    const userIds = storedMessages
      .filter((message) => message.role === "user" && message.entryId)
      .map((message) => message.entryId || "");
    const toolResults = new Map();
    for (const message of storedMessages) {
      if (message.role === "toolResult") toolResults.set(message.toolCallId, message);
    }
    renderTurnRange(storedMessages, range, toolResults, userIds, turnProjectRoot(), new Set());
    const added = [...messagesElement.children].slice(before);
    let after = messagesElement.querySelector(":scope > .earlier-messages");
    if (!(after instanceof HTMLElement)) {
      messagesElement.prepend(...added);
    } else {
      for (const node of added) {
        after.after(node);
        after = /** @type {HTMLElement} */ (node);
      }
    }
    const previousStart = renderedStart;
    renderedStart = from;
    paintEarlierRow();
    messagesElement.scrollTop = anchoredScrollTop(
      previousTop,
      previousHeight,
      messagesElement.scrollHeight,
    );
    renderContextEdits(
      storedEdits.filter((edit) => {
        const index = storedMessages.findIndex(
          (message) => messageChainId(message) === edit.targetId,
        );
        return index >= from && index < previousStart;
      }),
    );
    ensureNewestRestore(messagesElement, t);
    revealing = false;
    return true;
  }

  /**
   * @param {HistoryEntry[]} edits
   */
  function renderContextEdits(edits) {
    for (const edit of edits) {
      const targetId = edit?.targetId;
      if (!targetId || !messagesElement) continue;
      const anchor = messagesElement.querySelector(
        `[data-entry-id="${String(targetId).replaceAll('"', "")}"]`,
      );
      const note = document.createElement("div");
      note.className = "context-edit-note";
      note.textContent =
        edit.replacement == null ? t("chat.contextEdit.omitted") : t("chat.contextEdit.replaced");
      if (anchor) anchor.after(note);
      else if (!storedMessages.some((message) => messageChainId(message) === targetId)) {
        messagesElement.append(note);
      }
    }
  }

  /**
   * The running turn's work row. It is created once, right after the prompt, and never
   * moves. Thinking and tool cards stream into it; only the final answer sits below it.
   */
  function showLiveProcessIndicator() {
    if (getLiveProcessGroup()?.wrapper.isConnected) return;
    const live = createProcessDetailsGroup();
    live.setLabel(t("chat.live.thinking"));
    live.setStreaming(true);
    setLiveProcessGroup(live);
    messagesElement.appendChild(live.wrapper);
    toolRenderer.setLiveTarget?.(live.body);
    messageRenderer.forceScrollToBottom();
  }

  /**
   * Where a new step's text streams. An opened row is a live chat of the work, so text
   * streams inside it; a closed row keeps the text below it, where it can be read.
   * @returns {HTMLElement | null}
   */
  function streamHost() {
    const live = getLiveProcessGroup();
    if (!live?.wrapper.isConnected) return null;
    return live.wrapper.classList.contains("expanded") ? live.body : null;
  }

  /**
   * The final answer belongs below the row, even if it streamed inside an opened row.
   * @param {HTMLElement | null | undefined} element
   */
  function releaseAnswer(element) {
    const live = getLiveProcessGroup();
    if (!element?.isConnected || !live || element.parentElement !== live.body) return;
    live.wrapper.after(element);
  }

  /**
   * @param {HTMLElement | null | undefined} element a streaming assistant message
   */
  function adoptStreamingMessage(element) {
    const live = getLiveProcessGroup();
    if (!element || !live) return;
    messageRenderer.setThinkingHost?.(element, live.body);
  }

  /**
   * A step that ended in a tool call is work, not the answer: its text joins the row.
   * @param {HTMLElement | null | undefined} element
   */
  function foldStepIntoLiveTurn(element) {
    const live = getLiveProcessGroup();
    if (!element?.isConnected || !live) return;
    live.body.appendChild(element);
  }

  /**
   * An answered question splits the running turn. The work so far stays in the row
   * above the card; a new row below it takes what follows, so the card keeps its place
   * instead of sinking under everything Pi does next.
   * @param {Element | null | undefined} anchor the answered card
   */
  function continueLiveTurnBelow(anchor) {
    const live = getLiveProcessGroup();
    if (!live?.wrapper.isConnected || !anchor?.isConnected) return;
    const after = live.wrapper.compareDocumentPosition(anchor) & Node.DOCUMENT_POSITION_FOLLOWING;
    if (!after) return;
    finishLiveTurn({ markDone: false });
    showLiveProcessIndicator();
  }

  /** @param {string} text */
  function setLiveStep(text) {
    const live = getLiveProcessGroup();
    if (live && text) live.setLabel(text);
  }

  /**
   * The turn ended: the row stops pulsing and names what happened. Nothing is moved.
   * @param {{ markDone?: boolean }} [options]
   */
  function finishLiveTurn({ markDone = true } = {}) {
    const live = getLiveProcessGroup();
    toolRenderer.setLiveTarget?.(null);
    setLiveProcessGroup(null);
    if (!live) return;
    const body = live.body;
    const toolCallCount = body.querySelectorAll(":scope > .tool-card").length;
    const stepCount = body.querySelectorAll(
      ":scope > .thinking-block, :scope > .message.assistant",
    ).length;
    if (stepCount + toolCallCount === 0) {
      live.wrapper.remove();
      return;
    }
    live.setLabel(summarizeProcessGroup(stepCount, toolCallCount));
    live.flagThinkingOnly();
    if (markDone) live.markDone();
    else live.setStreaming(false);
  }

  return {
    renderHistory,
    showLiveProcessIndicator,
    streamHost,
    releaseAnswer,
    adoptStreamingMessage,
    foldStepIntoLiveTurn,
    continueLiveTurnBelow,
    setLiveStep,
    finishLiveTurn,
  };
}

/**
 * Snapshot hydration renders through the store. Live token updates stay on the
 * event path so a streaming delta does not rebuild the column.
 * @param {{
 *   subscribe: (fn: (state: { transcript: { messages: unknown[] } }, action: { type?: string, messages?: unknown[], historyPage?: unknown }) => void) => unknown,
 *   lastHistoryResult?: unknown,
 * }} runtime
 * @param {(messages: unknown[], page?: unknown) => unknown} render
 */
export function watchTranscript(runtime, render) {
  return runtime.subscribe((state, action) => {
    if (action?.type !== "snapshot") return;
    const messages = action.messages ?? state.transcript.messages;
    runtime.lastHistoryResult = render(messages, action.historyPage);
  });
}
