/**
 * Claude's Fast and Ultracode, off on every agent the TUI starts, so a daemon default
 * (`config.json`, a remembered choice) never turns them on. Other providers get nothing:
 * they may reject options they do not know.
 */
export function newAgentFeatureValues(
  provider: string,
): { featureValues: Record<string, boolean> } | Record<string, never> {
  return provider === "claude"
    ? { featureValues: { fast_mode: false, ultracode: false } }
    : {};
}
