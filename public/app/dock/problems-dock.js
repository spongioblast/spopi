// ABOUTME: Problems dock lists the project check's findings, grouped by file.
// ABOUTME: Each check run replaces the last one; a row opens that file.

/**
 * @typedef {import("./verify-findings.js").Finding} Finding
 * @typedef {import("./verify-findings.js").CheckReport} CheckReport
 * @typedef {{
 *   t?: (key: string, params?: Record<string, unknown>) => string,
 *   onOpenFile?: (path: string, line?: number) => void,
 *   onChange?: () => void,
 * }} MountProblemsDockOptions
 * @typedef {{
 *   setCheckReport: (report: CheckReport) => void,
 *   clear: () => void,
 * }} ProblemsDockApi
 */

const CHECK_STATUS_KEYS = {
  passed: "dock.check.passed",
  failed: "dock.check.failed",
  "could-not-run": "dock.check.couldNotRun",
};

/**
 * @param {HTMLElement | Element | null | undefined} root
 * @param {MountProblemsDockOptions} [options]
 * @returns {ProblemsDockApi | null}
 */
export function mountProblemsDock(root, { t = (key) => key, onOpenFile, onChange } = {}) {
  if (!root || !("replaceChildren" in root)) return null;
  const host = /** @type {HTMLElement} */ (root);
  const checkLine = document.createElement("p");
  checkLine.className = "problems-check-status";
  checkLine.hidden = true;
  const list = document.createElement("div");
  list.className = "problems-list";
  host.replaceChildren(checkLine, list);

  /** @type {Finding[]} */
  let checkFindings = [];

  const grouped = () => {
    /** @type {Map<string, Finding[]>} */
    const groups = new Map();
    for (const finding of checkFindings) {
      const existing = groups.get(finding.file);
      if (existing) existing.push(finding);
      else groups.set(finding.file, [finding]);
    }
    return groups;
  };

  /**
   * @param {Finding} finding
   */
  const renderRow = (finding) => {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "problem-row";
    row.dataset.severity = finding.severity;
    const severity = document.createElement("span");
    severity.className = "problem-severity";
    severity.textContent = t(`dock.problemSeverity.${finding.severity}`);
    const message = document.createElement("span");
    message.className = "problem-message";
    message.textContent = finding.message;
    row.append(severity, message);
    const meta = [finding.source, finding.code].filter(Boolean).join(" ");
    if (meta) {
      const source = document.createElement("span");
      source.className = "problem-meta";
      source.textContent = meta;
      row.append(source);
    }
    if (finding.line > 0) {
      const loc = document.createElement("span");
      loc.className = "problem-loc";
      loc.textContent = `${finding.line}:${finding.column}`;
      row.append(loc);
    }
    row.addEventListener("click", () => {
      onOpenFile?.(finding.file, finding.line > 0 ? finding.line : undefined);
    });
    return row;
  };

  const render = () => {
    list.replaceChildren();
    for (const [file, findings] of grouped()) {
      const group = document.createElement("section");
      group.className = "problem-file";
      const head = document.createElement("div");
      head.className = "problem-file-head";
      const path = document.createElement("span");
      path.className = "problem-path";
      path.textContent = file;
      const count = document.createElement("span");
      count.className = "problem-count";
      count.textContent = String(findings.length);
      head.append(path, count);
      group.append(head);
      for (const finding of findings) group.append(renderRow(finding));
      list.append(group);
    }
  };

  return {
    /** @param {CheckReport} report */
    setCheckReport(report) {
      checkFindings = report.findings;
      checkLine.hidden = false;
      checkLine.dataset.status = report.status;
      checkLine.textContent = t(CHECK_STATUS_KEYS[report.status], {
        command: report.command,
        count: report.findings.length,
      });
      render();
      onChange?.();
    },
    clear() {
      checkFindings = [];
      checkLine.hidden = true;
      render();
      onChange?.();
    },
  };
}
