import type { PaseoProject } from "@getpaseo/client";
import type { WorkspaceLabelDefinition } from "@getpaseo/protocol/workspace-labels";
import { type ScrollBoxRenderable, TextAttributes } from "@opentui/core";
import { Fragment, useContext, useEffect, useRef } from "react";
import {
  backgroundProp,
  foregroundProp,
  labelColor,
  scrollbarOptions,
  ThemeContext,
} from "../render/theme.js";
import { projectKey, type WorkspaceRow } from "../workspace/workspaces.js";
import type { Indicator } from "./attention.js";
import type { SidebarSection } from "./sidebar-sections.js";
import { StatusGlyph } from "./WorkingIndicator.js";
import { hostTag, setupTag, workspaceMeta } from "./workspace-meta.js";
export interface AgentListProps {
  sections: readonly SidebarSection[];
  indicators: ReadonlyMap<string, Indicator>;
  /** Pending permission and question requests per workspace. */
  pending: ReadonlyMap<string, number>;
  selectedId: string | null;
  openId: string | null;
  onSelect(workspace: WorkspaceRow): void;
  /** Null creates a workspace with no project. */
  onCreate?(project: PaseoProject | null): void;
  onContext?(workspace: WorkspaceRow, x: number, y: number): void;
  /** Jump numbers shown while the jump modifier is held (Cmd on macOS, Alt elsewhere). */
  positions?: ReadonlyMap<string, number>;
  /** Each workspace's host name, shown when several hosts are merged. */
  hosts?: ReadonlyMap<string, string>;
  /** Workspaces whose host is offline: dimmed and tagged until it reconnects. */
  offline?: ReadonlySet<string>;
  /** A workspace's label chips, shown at the end of its row. */
  labels?(workspace: WorkspaceRow): readonly WorkspaceLabelDefinition[];
}
export function AgentList({
  sections,
  indicators,
  pending,
  selectedId,
  openId,
  onSelect,
  onCreate,
  onContext,
  positions,
  hosts,
  offline,
  labels,
}: AgentListProps) {
  const scroll = useRef<ScrollBoxRenderable>(null);
  useEffect(() => {
    if (selectedId)
      scroll.current?.scrollChildIntoView(`workspace:${selectedId}`);
  }, [selectedId]);
  const context = useContext(ThemeContext);
  if (!context) throw Error("ThemeContext required");
  const { theme } = context;
  return (
    <scrollbox
      ref={scroll}
      flexGrow={1}
      scrollX={false}
      scrollbarOptions={scrollbarOptions(theme)}
    >
      {sections.length === 0 ? (
        <text fg={foregroundProp(theme.muted)}>
          No projects. Open a repository in Paseo.
        </text>
      ) : (
        sections.map((section, sectionIndex) => (
          <box key={section.key} flexDirection="column" flexShrink={0}>
            {sectionIndex > 0 ? (
              <box
                height={1}
                flexShrink={0}
                border={["top"]}
                borderColor={foregroundProp(theme.muted)}
              />
            ) : null}
            {section.kind === "project" ? (
              <box height={1} flexDirection="row">
                <text
                  minWidth={0}
                  flexGrow={1}
                  wrapMode="none"
                  fg={foregroundProp(theme.accent)}
                >
                  <strong>
                    {section.project
                      ? section.project.projectCustomName ||
                        section.project.projectDisplayName
                      : "No project"}
                  </strong>
                </text>
                <text
                  id={`project-add:${projectKey(section.project)}`}
                  width={3}
                  flexShrink={0}
                  fg={foregroundProp(theme.accent)}
                  onMouseDown={(event) => {
                    event.stopPropagation();
                    if (event.button === 0) onCreate?.(section.project);
                  }}
                >
                  {" "}
                  +{" "}
                </text>
              </box>
            ) : (
              <text
                height={1}
                wrapMode="none"
                fg={foregroundProp(theme.accent)}
              >
                <strong>{section.title}</strong> {section.workspaces.length}
              </text>
            )}
            {section.workspaces.map((workspace, index) => {
              const meta = workspaceMeta(workspace);
              const setup = setupTag(workspace);
              const count = pending.get(workspace.id) ?? 0;
              return (
                <Fragment key={workspace.id}>
                  {index > 0 ? (
                    <box
                      height={1}
                      flexShrink={0}
                      marginLeft={1}
                      marginRight={1}
                      border={["top"]}
                      borderColor={foregroundProp(theme.faint)}
                    />
                  ) : null}
                  <box
                    id={`workspace:${workspace.id}`}
                    height={meta || setup ? 2 : 1}
                    flexDirection="column"
                    backgroundColor={backgroundProp(
                      workspace.id === selectedId
                        ? theme.cursorBg
                        : workspace.id === openId
                          ? theme.selectionBg
                          : "",
                    )}
                    onMouseDown={(event) => {
                      event.stopPropagation();
                      if (event.button === 2)
                        onContext?.(workspace, event.x, event.y);
                      else if (event.button === 0) onSelect(workspace);
                    }}
                  >
                    <box height={1} flexDirection="row">
                      <text
                        minWidth={0}
                        flexGrow={1}
                        wrapMode="none"
                        attributes={workspace.id === selectedId ? 1 : 0}
                        fg={foregroundProp(
                          workspace.id === selectedId
                            ? theme.cursorFg
                            : offline?.has(workspace.id)
                              ? theme.muted
                              : theme.fg,
                        )}
                      >
                        {" "}
                        <StatusGlyph
                          indicator={
                            indicators.get(workspace.id) ?? { kind: "none" }
                          }
                          idle={workspace.id === openId ? "›" : " "}
                          {...(workspace.id === selectedId
                            ? { color: theme.cursorFg }
                            : {})}
                        />
                        {count > 1 ? count : ""}{" "}
                        {workspace.title || workspace.name}
                        {labels?.(workspace).map((label) => (
                          <span
                            key={label.name}
                            fg={foregroundProp(
                              workspace.id === selectedId
                                ? theme.cursorFg
                                : labelColor(theme, label.color),
                            )}
                          >
                            {` ●${label.name}`}
                          </span>
                        ))}
                      </text>
                      {positions?.has(workspace.id) ? (
                        <text
                          flexShrink={0}
                          fg={foregroundProp(theme.accent)}
                          attributes={TextAttributes.BOLD}
                        >
                          {` ${positions.get(workspace.id)} `}
                        </text>
                      ) : hosts?.has(workspace.id) ||
                        offline?.has(workspace.id) ? (
                        <text
                          id={`workspace-host:${workspace.id}`}
                          flexShrink={0}
                          wrapMode="none"
                          fg={foregroundProp(
                            workspace.id === selectedId
                              ? theme.cursorFg
                              : theme.muted,
                          )}
                        >
                          {` ${[
                            hostTag(hosts?.get(workspace.id) ?? ""),
                            offline?.has(workspace.id) ? "offline" : "",
                          ]
                            .filter(Boolean)
                            .join(" ")} `}
                        </text>
                      ) : null}
                    </box>
                    {meta || setup ? (
                      <text
                        id={`workspace-meta:${workspace.id}`}
                        wrapMode="none"
                        fg={foregroundProp(theme.muted)}
                      >
                        {"   "}
                        {meta}
                        {meta && setup ? " · " : ""}
                        {setup ? (
                          <span fg={foregroundProp(theme.status[setup.tone])}>
                            {setup.text}
                          </span>
                        ) : null}
                      </text>
                    ) : null}
                  </box>
                </Fragment>
              );
            })}
          </box>
        ))
      )}
    </scrollbox>
  );
}
