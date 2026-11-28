// ABOUTME: Lists the recommended packages and which of them are missing.
// ABOUTME: Installing one is left to the package browser.
// ABOUTME: Recommended Pi packages, capability detection, and first-run card copy.

/**
 * @typedef {{
 *   source: string,
 *   name: string,
 *   why: string,
 *   enables: string,
 *   counted?: boolean,
 *   guidedSetup?: boolean,
 * }} RecommendedPackage
 *
 * @typedef {{
 *   packageName?: string | null,
 *   source?: string | null,
 *   disabled?: boolean,
 * }} PackageRef
 *
 * @typedef {{
 *   checkpoints: boolean,
 *   workers: boolean,
 * }} CapabilityState
 *
 * @typedef {keyof CapabilityState} CapabilityFeature
 */

/** @type {RecommendedPackage[]} */
export const RECOMMENDED_PACKAGES = [
  {
    source: "npm:pi-workspace-history",
    name: "pi-workspace-history",
    why: "packages.recommended.checkpoints.why",
    enables: "checkpoints",
  },
  {
    source: "npm:pi-subagents",
    name: "pi-subagents",
    why: "packages.recommended.workers.why",
    enables: "workers",
  },
  {
    source: "npm:pi-web-access",
    name: "pi-web-access",
    why: "packages.recommended.web.why",
    enables: "web",
  },
  {
    source: "npm:surf-cli",
    name: "surf-cli",
    why: "packages.recommended.surf.why",
    enables: "browser",
    counted: false,
    guidedSetup: true,
  },
];

export const FIRST_RUN_KEY = "ui.extensions.firstRunDismissed";

/**
 * @param {PackageRef[]} [packages]
 * @returns {Set<string>}
 */
function installedNames(packages = []) {
  return new Set(
    packages
      .filter((pkg) => pkg && pkg.disabled !== true)
      .map((pkg) => String(pkg.packageName || pkg.source || "").replace(/^npm:/, "")),
  );
}

/**
 * @param {PackageRef[]} [packages]
 * @returns {CapabilityState}
 */
export function capabilityState(packages = []) {
  const names = installedNames(packages);
  return {
    checkpoints: names.has("pi-workspace-history"),
    workers: [...names].some((name) => name.includes("pi-subagents")),
  };
}

/**
 * @param {PackageRef[]} [packages]
 * @returns {RecommendedPackage[]}
 */
/**
 * @param {RecommendedPackage} item
 * @param {Set<string>} names
 */
function isInstalled(item, names) {
  return names.has(item.name) || [...names].some((name) => name.includes(item.name));
}

/**
 * Surf is listed, but it is not part of Install all and not part of the missing count.
 * @param {PackageRef[]} [packages]
 * @returns {RecommendedPackage[]}
 */
export function missingRecommended(packages = []) {
  const names = installedNames(packages);
  return RECOMMENDED_PACKAGES.filter((item) => item.counted !== false && !isInstalled(item, names));
}

/**
 * @param {RecommendedPackage | { name: string }} item
 * @param {PackageRef[]} [packages]
 */
export function recommendedInstalled(item, packages = []) {
  return isInstalled(/** @type {RecommendedPackage} */ (item), installedNames(packages));
}

/**
 * @param {unknown} source
 */
export function hasGuidedSetup(source) {
  const name = String(source || "").replace(/^npm:/, "");
  return RECOMMENDED_PACKAGES.some((item) => item.guidedSetup && item.name === name);
}

/**
 * Installed, and Surf has not registered an extension id.
 * @param {{ guidedSetup?: boolean, extensionId?: string | null } | null | undefined} pkg
 */
export function packageNeedsSetup(pkg) {
  return Boolean(pkg?.guidedSetup) && !String(pkg?.extensionId || "").trim();
}

/**
 * @param {CapabilityFeature} feature
 * @param {PackageRef[]} [packages]
 * @returns {{ source: string, name: string, why: string } | null}
 */
export function createAffordances(feature, packages = []) {
  const caps = capabilityState(packages);
  if (caps[feature]) return null;
  const rec = RECOMMENDED_PACKAGES.find((item) => item.enables === feature);
  return rec ? { source: rec.source, name: rec.name, why: rec.why } : null;
}
