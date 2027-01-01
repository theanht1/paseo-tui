import { expect, test } from "vitest";
import type { UsageReportEntry } from "../../connection/ports.js";
import { usageNames } from "./usage-names.js";

function login(
  id: string,
  options: { account?: string; providers?: string[]; source?: string } = {},
): UsageReportEntry {
  const source = options.source ?? "Claude";
  return {
    id,
    sourceId: source.toLowerCase(),
    sourceLabel: source,
    account: options.account ? { label: options.account } : {},
    ...(options.providers
      ? {
          providerInstances: options.providers.map((label) => ({
            id: label,
            label,
          })),
        }
      : {}),
    fetchedAt: "2026-11-04T11:59:00Z",
    report: { status: "available", windows: [] },
  };
}
function names(...reports: UsageReportEntry[]) {
  const named = usageNames(reports);
  return reports.map((entry) => {
    const { full, short } = named(entry);
    return [full, short];
  });
}

test("a provider with one account keeps its plain name", () => {
  expect(
    names(
      login("secret-1", { account: "ada@example.com", providers: ["Work"] }),
      login("secret-2", { source: "Codex" }),
    ),
  ).toEqual([
    ["Claude", "claude"],
    ["Codex", "codex"],
  ]);
});

test("accounts of one provider are told apart by provider name and account", () => {
  expect(
    names(
      login("secret-1", { account: "ada@example.com", providers: ["Claude"] }),
      login("secret-2", {
        account: "ada@work.example",
        providers: ["Claude (Work)", "Claude (Team)"],
      }),
    ),
  ).toEqual([
    ["Claude (ada@example.com)", "claude"],
    [
      "Claude (Work) · Claude (Team) (ada@work.example)",
      "claude (work) · claude (team)",
    ],
  ]);
});

test("accounts without a provider name use the mailbox in the status bar", () => {
  expect(
    names(
      login("secret-1", { account: "ada@example.com" }),
      login("secret-2", { account: "bo@example.com" }),
    ),
  ).toEqual([
    ["Claude (ada@example.com)", "claude (ada)"],
    ["Claude (bo@example.com)", "claude (bo)"],
  ]);
});

test("accounts that would read the same are numbered, never shown by id", () => {
  expect(names(login("secret-1"), login("secret-2"))).toEqual([
    ["Claude 1", "claude 1"],
    ["Claude 2", "claude 2"],
  ]);
});
