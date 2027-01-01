import type { UsageReportEntry } from "../../connection/ports.js";

export interface UsageName {
  /** For the Provider usage view: `Claude (Work) (ada@example.com)`. */
  full: string;
  /** For the status bar: `claude (work)`. */
  short: string;
}

/** How to name each report: the source alone, or its account too when the source has several. */
export function usageNames(
  reports: readonly UsageReportEntry[],
): (entry: UsageReportEntry) => UsageName {
  const names = new Map<string, UsageName>();
  for (const logins of bySource(reports).values()) {
    const several = logins.length > 1;
    const full = distinct(logins, several ? accountName : sourceName);
    const short = distinct(logins, several ? shortName : sourceName);
    logins.forEach((entry, index) => {
      names.set(entry.id, {
        full: full[index] ?? entry.sourceLabel,
        short: (short[index] ?? entry.sourceLabel).toLowerCase(),
      });
    });
  }
  return (entry) =>
    names.get(entry.id) ?? {
      full: entry.sourceLabel,
      short: entry.sourceLabel.toLowerCase(),
    };
}

function bySource(reports: readonly UsageReportEntry[]) {
  const groups = new Map<string, UsageReportEntry[]>();
  for (const entry of reports) {
    const group = groups.get(entry.sourceId);
    if (group) group.push(entry);
    else groups.set(entry.sourceId, [entry]);
  }
  return groups;
}

/** Numbers every login when their names would not tell them apart. */
function distinct(
  logins: readonly UsageReportEntry[],
  name: (entry: UsageReportEntry) => string,
): string[] {
  const names = logins.map(name);
  return new Set(names).size === names.length
    ? names
    : names.map((text, index) => `${text} ${index + 1}`);
}

function sourceName(entry: UsageReportEntry): string {
  return entry.sourceLabel;
}

/** The providers that run on a login, each naming the source: `Claude (Work)`. */
function providerNames(entry: UsageReportEntry): string | null {
  const source = entry.sourceLabel;
  const labels = (entry.providerInstances ?? []).map(({ label }) =>
    label.toLowerCase().startsWith(source.toLowerCase())
      ? label
      : `${source} (${label})`,
  );
  return labels.length ? labels.join(" · ") : null;
}

function accountName(entry: UsageReportEntry): string {
  const name = providerNames(entry) ?? entry.sourceLabel;
  return entry.account.label ? `${name} (${entry.account.label})` : name;
}

function shortName(entry: UsageReportEntry): string {
  const providers = providerNames(entry);
  if (providers) return providers;
  const mailbox = entry.account.label?.split("@")[0];
  return mailbox ? `${entry.sourceLabel} (${mailbox})` : entry.sourceLabel;
}
