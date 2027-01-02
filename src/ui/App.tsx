import { homedir } from "node:os";
import type {
  ConnectionState,
  PaseoAgent,
  PaseoApi,
  PaseoTerminal,
} from "@getpaseo/client";
import { getAgentWaitingOn } from "@getpaseo/protocol/agent-state-bucket";
import { measureEditText } from "@opentui/core";
import {
  useKeyboard,
  useRenderer,
  useTerminalDimensions,
} from "@opentui/react";
import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  AgentAttachmentsPort,
  AgentFilesPort,
  CompletionPort,
  DirectoryPort,
  HistoryEntry,
  ProviderSubagent,
  TerminalStreamPort,
} from "../connection/ports.js";
import { type AgentQueues, submitPrompt } from "../state/agent-queue.js";
import type { AgentsSnapshot } from "../state/agents-store.js";
import type {
  AgentBackgroundWorkState,
  BackgroundWorkStore,
} from "../state/background-work.js";
import { type HostHealthEntry, healthNotices } from "../state/host-health.js";
import type {
  WorkspaceLabels,
  WorkspaceLabelsSnapshot,
} from "../state/label-catalog.js";
import type { AgentsPort } from "../state/ports.js";
import type { ProviderSubagentStore } from "../state/provider-subagents.js";
import type { TimelineRegistry } from "../state/timeline-registry.js";
import {
  createTimelineStore,
  type TimelineStore,
} from "../state/timeline-store.js";
import type { UsageStore } from "../state/usage-store.js";
import { AgentPane } from "./agent/AgentPane.js";
import { agentName, shortPath } from "./agent/agent-display.js";
import type { AgentTools } from "./agent/agent-tools.js";
import {
  type ArchivedViews,
  type ArchivedWorkspace,
  addArchivedView,
  historyOpenTarget,
  mutatesAgent,
  pruneArchivedViews,
  removeArchivedView,
  type UnarchiveState,
  withArchivedViews,
} from "./agent/archived-views.js";
import {
  agentIndicator,
  attentionQueue,
  attentionWait,
  createAttentionTracker,
  groupIndicator,
  type Indicator,
  nextAttention,
  workspaceBucket,
} from "./agent/attention.js";
import {
  advanceHold,
  type BucketHold,
  displayedBuckets,
  releaseHold,
} from "./agent/bucket-hold.js";
import {
  type ClearedUsage,
  canClear,
  clearSessionStep,
  usageSinceClear,
} from "./agent/clear-session.js";
import { contextWindow } from "./agent/context-window.js";
import {
  filterNote,
  filterProjects,
  pruneFilter,
} from "./agent/label-filter.js";
import {
  type ReadAction,
  readAction,
  unreadWorkspaceIds,
  type WorkspaceReadActions,
} from "./agent/read-state.js";
import { Sidebar } from "./agent/Sidebar.js";
import {
  pinnedMove,
  type SidebarGrouping,
  sidebarSections,
  unpinnedOrder,
  unpinnedProjects,
} from "./agent/sidebar-sections.js";
import type { ThinkingPreference } from "./agent/thinking-preference.js";
import { labelChips } from "./agent/workspace-meta.js";
import type { ClipboardImages } from "./attachments/clipboard-image.js";
import { createPromptAttachments } from "./attachments/prompt-attachments.js";
import { BackgroundWorkPopup } from "./background-work/BackgroundWorkPopup.js";
import { backgroundWorkPill } from "./background-work/background-work.js";
import { promptJumpStep } from "./command-center/agent-history.js";
import type { AgentToolsContext } from "./command-center/agent-tools-context.js";
import { CommandCenter } from "./command-center/CommandCenter.js";
import type { CreateDeps } from "./command-center/create-agent.js";
import {
  type LabelCommandContext,
  workspaceLabelsStep,
} from "./command-center/label-commands.js";
import { paletteColumns } from "./command-center/palette-size.js";
import {
  PINS_UNSUPPORTED,
  type WorkspacePinActions,
} from "./command-center/pin-commands.js";
import {
  type CommandItem,
  type CommandRegistry,
  type CommandStep,
  createCommandRegistry,
} from "./command-center/registry.js";
import {
  type SessionHistory,
  type SessionHistoryContext,
  sessionHistoryStep,
} from "./command-center/session-history.js";
import {
  builtinSource,
  type ManageCommands,
} from "./command-center/sources.js";
import type { Versions } from "./command-center/version.js";
import type { UsageConfig } from "./config/user-config.js";
import {
  type ClipboardWriter,
  copyText,
  type SystemClipboard,
} from "./copy/clipboard.js";
import type { Browser } from "./file-links/browser.js";
import { type FileLinks, FileLinksContext } from "./file-links/context.js";
import { DEFAULT_FILE_EDITOR } from "./file-links/editor-terminal.js";
import { fileOpen, systemOpen } from "./file-links/file-open.js";
import {
  type ChatLink,
  type FileLink,
  fileResolver,
  timelineLinks,
} from "./file-links/links.js";
import type { LocalCopies } from "./file-links/local-copy.js";
import { openOutside } from "./file-links/open-outside.js";
import { createPathVerifier } from "./file-links/verify.js";
import type { HostsPort } from "./hosts/hosts.js";
import { BINDINGS } from "./input/bindings.js";
import { createKeyRouter, KeyRouterContext } from "./input/key-router.js";
import {
  type Action,
  actionMode,
  type Binding,
  type Context,
  globalAction,
  interrupt as interruptMode,
  type Mode,
  paletteReturnMode,
  parsePrefix,
  promptChordAction,
  type Stroke,
  shortcutFor,
  terminalInputAction,
} from "./input/keymap.js";
import { confirmQuit } from "./input/quit-confirmation.js";
import { useKeymap } from "./input/use-keymap.js";
import {
  type LabelFilterMemory,
  sessionLabelFilterMemory,
} from "./layout/label-filter-memory.js";
import type { LayoutMemory } from "./layout/layout-memory.js";
import {
  cycleMainFocus,
  isMainViewLayout,
  leaveMainLayout,
  listVisible,
  MAIN_PANE,
  type MainRegion,
  type MainView,
  mainViewRects,
  moveMainFocus,
  NO_MAIN_VIEW,
  nextArrangement,
  OTHER_PANE,
  resizeMainView,
  settleMainLayout,
} from "./layout/main-view.js";
import { type OrderMemory, sessionOrderMemory } from "./layout/order-memory.js";
import { PaneFrame } from "./layout/PaneFrame.js";
import { createPaneTimelines } from "./layout/pane-timelines.js";
import { createPendingAgents } from "./layout/pending-agents.js";
import { sidebarWidth as clampSidebarWidth } from "./layout/sidebar-width.js";
import {
  assign,
  clearFocused,
  closePane,
  computeRects,
  cycleFocus,
  focusIndex,
  initialLayout,
  type Layout,
  moveFocus,
  type PaneContent,
  type PaneNode,
  paneAgentId,
  panes,
  paneTerminalId,
  split,
  toggleZoom,
} from "./layout/split-tree.js";
import {
  createManagementController,
  type ManagementContext,
} from "./management-controller.js";
import {
  type AttentionNotification,
  createAttentionNotifier,
} from "./notify/attention-notifier.js";
import { ManagementOverlayView } from "./overlays/ManagementOverlayView.js";
import { ShortcutPopup } from "./overlays/ShortcutPopup.js";
import type { Focus } from "./permission/permission-focus.js";
import { PreviewOverlay } from "./preview/PreviewOverlay.js";
import type { PreviewTarget } from "./preview/preview.js";
import { cachedCommands } from "./prompt/command-cache.js";
import {
  editedPrompt,
  PROMPT_DIR,
  promptEditorTerminal,
  promptFileName,
} from "./prompt/pane-editor.js";
import { createPromptDrafts, withAppended } from "./prompt/prompt-drafts.js";
import { createImageCache, ImageCacheContext } from "./render/image-cache.js";
import {
  backgroundProp,
  foregroundProp,
  ThemeContext,
} from "./render/theme.js";
import { StatusBar } from "./StatusBar.js";
import { HeartbeatsPopup } from "./schedules/HeartbeatsPopup.js";
import {
  heartbeatsPill,
  selectAgentHeartbeats,
} from "./schedules/heartbeats.js";
import {
  createHeartbeatsStore,
  type HeartbeatsSnapshot,
} from "./schedules/heartbeats-store.js";
import { schedulesStep } from "./schedules/schedule-commands.js";
import { type ScheduleHosts, scheduleDeps } from "./schedules/schedule-deps.js";
import { operationStatus, statusLabel } from "./status-hints.js";
import { SubagentPill } from "./subagents/SubagentPill.js";
import { SubagentPopup } from "./subagents/SubagentPopup.js";
import {
  type PaneSubagents,
  type ProviderView,
  paneSubagents,
  popupRows,
  type SubagentPopupRow,
} from "./subagents/subagent-popup.js";
import { createSubagentTimelines } from "./subagents/subagent-timelines.js";
import {
  agentsWithRunningSubagents,
  parentAgentId,
  providerHeader,
  providerSubagentIndicator,
  type SubagentEntry,
} from "./subagents/subagents.js";
import {
  type OpenTerminalsContext,
  openTerminalsStep,
} from "./terminal/open-terminals.js";
import { TerminalPane } from "./terminal/TerminalPane.js";
import {
  createTerminalAttention,
  terminalIndicator,
} from "./terminal/terminal-activity.js";
import { toBlocks } from "./timeline/blocks.js";
import {
  type TimelineControls,
  TimelineView,
} from "./timeline/TimelineView.js";
import { type ExternalStore, useStore } from "./use-store.js";
import {
  type ClosedTab,
  closedTab,
  takeClosed,
} from "./workspace/closed-tabs.js";
import { DEFAULT_DIFF_TOOL, diffToolTab } from "./workspace/diff-tool.js";
import {
  REVIEW_PROMPT,
  reviewTarget,
  usesHunk,
} from "./workspace/hunk-review.js";
import {
  canBeMain,
  focusedTab,
  mainViewLayout,
  moveOther,
  otherPaneHint,
  otherTabs,
  paneStrip,
  promote,
  reconcileMainView,
  showTab,
  toggleMainView,
} from "./workspace/main-view-tabs.js";
import type { NewWorkspaceMemory } from "./workspace/new-workspace-memory.js";
import { OthersList } from "./workspace/OthersList.js";
import { canReopen } from "./workspace/reopen.js";
import type { WorkspaceActions } from "./workspace/workspace-actions.js";
import type { DirectorySnapshot } from "./workspace/workspace-directory.js";
import { DEFAULT_EDITOR } from "./workspace/workspace-editor.js";
import {
  createWorkspaceNavigation,
  reconcileWorkspaceLayout,
} from "./workspace/workspace-navigation.js";
import {
  cycleTab,
  projectMove,
  projectTree,
  type SubagentTab,
  subagentTab,
  tabMove,
  tabName,
  tabWorkspaceId,
  type WorkspaceRow,
  type WorkspaceTab,
  workspaceMove,
  workspaceTabs,
} from "./workspace/workspaces.js";
import {
  type WorkspaceScripts,
  workspaceScriptsCommand,
} from "./workspace-runtime/workspace-scripts.js";
import {
  type WorkspaceSetups,
  workspaceSetupCommand,
} from "./workspace-runtime/workspace-setup.js";
export interface AppProps {
  label: string;
  connection: ExternalStore<ConnectionState>;
  agents: ExternalStore<AgentsSnapshot>;
  directory: ExternalStore<DirectorySnapshot>;
  terminals?: Pick<PaseoApi["terminals"], "ref">;
  terminalStream?: TerminalStreamPort;
  management?: WorkspaceActions;
  refresh?(): Promise<void>;
  /** Asks every host to rediscover its providers (Refresh providers). */
  refreshProviders?(): Promise<void>;
  thinkingPreference?: ThinkingPreference;
  timelines: TimelineRegistry;
  /** Each agent's messages waiting on its host. */
  queues: AgentQueues;
  prefix?: Stroke;
  catalog?: Pick<
    AgentsPort,
    "providers" | "models" | "modes" | "onProvidersChange" | "profiles"
  >;
  /** Reload, provider switch, profiles, session import and subagent archive. */
  agentTools?: AgentTools;
  commands?: CommandRegistry;
  clearAttention?(agentId: string): Promise<void>;
  /** Marks workspaces read or unread; absent without a daemon connection. */
  workspaceRead?: WorkspaceReadActions;
  /** Pins workspaces to the sidebar top; absent without a daemon connection. */
  workspacePins?: WorkspacePinActions;
  /** Scripts and services of each workspace's `paseo.json`. */
  workspaceScripts?: WorkspaceScripts;
  /** Setup progress and output of each workspace. */
  workspaceSetup?: WorkspaceSetups;
  /** Slash-command and @file suggestions for the prompt. */
  completions?: CompletionPort;
  /** Daemon-side directory listings; enables file links in timelines. */
  directories?: DirectoryPort;
  /** Reads files on an agent's host: previews, and opening files that live on another machine. */
  agentFiles?: AgentFilesPort;
  /** Takes prompt attachments on the agent's host; without it, attaching is refused. */
  attachmentHost?: AgentAttachmentsPort;
  /** Reads an image off this machine's clipboard (Ctrl-V). */
  clipboardImages?: ClipboardImages;
  /** Temp copies of remote files for the OS opener. */
  localCopies?: LocalCopies;
  /** Defaults to the renderer's OSC 52 writer. */
  clipboard?: ClipboardWriter;
  /** The local clipboard (pbcopy, wl-copy, xclip…); OSC 52 is still sent alongside. */
  systemClipboard?: SystemClipboard;
  /** The local OS opener: chat URLs (F hints, clicks) and non-text files such as images and PDFs. */
  browser?: Browser;
  /** True when the agent runs on another machine, so its `localhost` is not this one. */
  isRemoteAgent?(agentId: string): boolean;
  /** Provider-owned subagents; absent when the daemon lacks `providerSubagents`. */
  subagents?: Pick<
    ProviderSubagentStore,
    "getSnapshot" | "subscribe" | "track" | "timelinePort"
  >;
  /** Running background tasks of agents; absent when the daemon lacks `agentBackgroundWork`. */
  backgroundWork?: Pick<
    BackgroundWorkStore,
    "getSnapshot" | "subscribe" | "track" | "stopItem" | "dismissStop" | "retry"
  >;
  /** Desktop notification for an agent that starts waiting while you look elsewhere. */
  notify?(notification: AttentionNotification): void;
  /** Shell command the diff tab runs in the workspace (`g d`). */
  diffTool?: string;
  /** Shell command the editor tab runs on the workspace (`g e`). */
  editor?: string;
  /** Command that opens a file from the chat in a terminal tab (`F`, clicks). */
  fileEditor?: string;
  /** The effective key table (defaults plus config `keys`). */
  bindings?: readonly Binding[];
  /** Per-workspace split layouts and tabs, kept across restarts. */
  layouts?: LayoutMemory;
  /** The user's project, workspace and tab order, kept across restarts. */
  order?: OrderMemory;
  /** Every host's workspace labels; absent without a daemon connection. */
  labels?: WorkspaceLabels;
  /** The sidebar's label filter, kept across restarts. */
  labelFilter?: LabelFilterMemory;
  newWorkspaceMemory?: NewWorkspaceMemory;
  /** Provider usage meters; absent when the daemon reports no usage. */
  usage?: UsageStore;
  usageConfig?: UsageConfig;
  /** Each host's schedules for the Command Center's Schedules view. */
  schedules?: ScheduleHosts;
  /** Past sessions across hosts (`H`); archived ones open view-only. */
  history?: SessionHistory;
  /** True while the jump modifier is held; the sidebar then shows each workspace's number. */
  positionHints?: ExternalStore<boolean>;
  /** Every host; absent with a single daemon connection (tests). */
  hosts?: HostsPort;
  /** Every host's health; a drop and a recovery each show one notice. */
  hostHealth?: ExternalStore<readonly HostHealthEntry[]>;
  versions?: Versions;
  /** The workspace the window shows, so host-less requests go to its host. */
  onActiveWorkspace?(workspaceId: string | null): void;
  onExit(): void;
}
/** A prompt being edited in a pane's editor terminal. */
interface PromptEdit {
  agentId: string;
  workspace: WorkspaceRow;
  /** The prompt's file under {@link PROMPT_DIR} on the workspace's host. */
  name: string;
  original: string;
  resolve(text: string): void;
}
const NO_ATTACHMENTS: AgentAttachmentsPort = {
  refusal: () => "Attachments are not available",
  upload: () => Promise.reject(Error("Attachments are not available")),
  searchForge: () => Promise.reject(Error("Attachments are not available")),
};
const NO_CLIPBOARD_IMAGES: ClipboardImages = {
  read: async () => ({ kind: "none" }),
};
export function App({
  label,
  connection,
  agents,
  directory,
  terminals,
  terminalStream,
  management,
  thinkingPreference,
  refresh,
  refreshProviders,
  timelines,
  queues,
  prefix = DEFAULT_PREFIX,
  onExit,
  commands,
  catalog,
  agentTools,
  clearAttention = async () => {},
  workspaceRead,
  workspacePins,
  workspaceScripts,
  workspaceSetup,
  completions,
  directories,
  agentFiles,
  attachmentHost = NO_ATTACHMENTS,
  clipboardImages = NO_CLIPBOARD_IMAGES,
  localCopies,
  clipboard,
  systemClipboard,
  browser,
  isRemoteAgent = () => false,
  subagents,
  backgroundWork,
  notify,
  diffTool = DEFAULT_DIFF_TOOL,
  editor = DEFAULT_EDITOR,
  fileEditor = DEFAULT_FILE_EDITOR,
  bindings = BINDINGS,
  layouts,
  order,
  labels = NO_LABELS,
  labelFilter,
  newWorkspaceMemory,
  usage,
  usageConfig,
  schedules,
  history,
  positionHints = NO_HINTS,
  hosts,
  hostHealth = NO_HOST_HEALTH,
  versions,
  onActiveWorkspace,
}: AppProps) {
  const renderer = useRenderer();
  const router = useMemo(() => createKeyRouter(), []);
  const clipboardWriter: ClipboardWriter = clipboard ?? renderer;
  const [notice, setNotice] = useState<{ text: string; ms?: number } | null>(
    null,
  );
  const [drafts] = useState(() =>
    createPromptDrafts((text) =>
      measureEditText(text, { widthMethod: renderer.widthMethod }),
    ),
  );
  const [attachments] = useState(() =>
    createPromptAttachments(attachmentHost, clipboardImages),
  );
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), notice.ms ?? 2500);
    return () => clearTimeout(timer);
  }, [notice]);
  function copy(text: string) {
    void copyText(clipboardWriter, systemClipboard ?? null, text).then(
      (message) => {
        if (message) setNotice({ text: message });
      },
    );
  }
  const health = useStore(hostHealth);
  const previousHealth = useRef(health);
  useEffect(() => {
    const notices = healthNotices(previousHealth.current, health);
    previousHealth.current = health;
    if (notices.length) setNotice({ text: notices.join(" · ") });
  }, [health]);
  /** Usage comes from the startup host; while it is offline it waits. */
  const startupUnavailable = () =>
    connection.getSnapshot().status === "connected" ? null : HOST_UNAVAILABLE;
  const copyRef = useRef(copy);
  copyRef.current = copy;
  useEffect(() => {
    function selected() {
      const selection = renderer.getSelection();
      if (selection && !selection.isDragging)
        copyRef.current(selection.getSelectedText());
    }
    renderer.on("selection", selected);
    return () => {
      renderer.off("selection", selected);
    };
  }, [renderer]);
  /** Ctrl-G edits the prompt in an editor terminal on the agent's host; that needs terminals. */
  const canEditPrompt = Boolean(management && terminals && terminalStream);
  const registry = useMemo(
    () => commands ?? createCommandRegistry(),
    [commands],
  );
  const returnMode = useRef<Mode>({ kind: "normal", pending: "" });
  /** A key binding's label from the effective table (`g d`, `Ctrl-B z`). */
  function shortcut(action: Action) {
    return shortcutFor(action, bindings, prefixLabel(prefix));
  }
  const context = useContext(ThemeContext);
  if (!context) throw Error("ThemeContext required");
  const { theme } = context;
  const { width, height } = useTerminalDimensions();
  const { groups, error } = useStore(agents);
  const directoryState = useStore(directory);
  const orderMemory = useMemo(() => order ?? sessionOrderMemory(), [order]);
  const storedOrder = useStore(orderMemory);
  const projects = useMemo(
    () =>
      projectTree(
        directoryState.projects,
        directoryState.workspaces,
        storedOrder,
      ),
    [directoryState, storedOrder],
  );
  const workspaces = useMemo(
    () => projects.flatMap((project) => project.workspaces),
    [projects],
  );
  const labelState = useStore(labels);
  const filterMemory = useMemo(
    () => labelFilter ?? sessionLabelFilterMemory(),
    [labelFilter],
  );
  const filterKeys = useStore(filterMemory);
  const allLabels = labelState.merged(null);
  useEffect(() => {
    filterMemory.set(
      pruneFilter(
        filterMemory.getSnapshot(),
        labelState.merged(null),
        labelState.authoritative,
      ),
    );
  }, [filterMemory, labelState]);
  const navigation = useMemo(
    () => createWorkspaceNavigation(layouts?.tabs(), orderMemory.getSnapshot),
    [layouts, orderMemory],
  );
  const navigationState = useStore(navigation);
  const cursorWorkspace = navigationState.cursorId;
  const activeWorkspace = navigationState.workspaceId;
  const [closedTabs, setClosedTabs] = useState<ReadonlySet<string>>(new Set());
  const flat = useMemo(
    () =>
      groups
        .flatMap((g) => g.agents)
        .filter((agent) => !closedTabs.has(`agent:${agent.id}`)),
    [groups, closedTabs],
  );
  /** Prompt editors running inside a pane: the agent whose prompt it edits → its terminal. */
  const [paneEditors, setPaneEditors] = useState<ReadonlyMap<string, string>>(
    new Map(),
  );
  /** What each prompt editor terminal is editing, and who waits for the result. */
  const promptEdits = useRef(new Map<string, PromptEdit>());
  // An agent that went away (closed, archived) takes its prompt editor and the prompt's file with it.
  useEffect(() => {
    for (const [agentId, terminalId] of paneEditors) {
      if (
        groups.some((group) =>
          group.agents.some((a) => a.id === agentId && a.archivedAt == null),
        )
      )
        continue;
      const edit = promptEdits.current.get(terminalId);
      promptEdits.current.delete(terminalId);
      setPaneEditors((previous) => {
        const next = new Map(previous);
        next.delete(agentId);
        return next;
      });
      setClosedTabs(
        (previous) => new Set([...previous, `terminal:${terminalId}`]),
      );
      void terminals
        ?.ref(terminalId)
        .kill()
        .catch(() => undefined);
      if (!edit) continue;
      void management
        ?.removeHostFile(edit.workspace, PROMPT_DIR, edit.name)
        .catch(() => undefined);
      edit.resolve(edit.original);
    }
  }, [paneEditors, groups, terminals, management]);
  const isTerminalTab = useCallback(
    (terminal: PaseoTerminal) =>
      !closedTabs.has(`terminal:${terminal.id}`) &&
      // A prompt editor belongs to its pane: it is never a tab.
      ![...paneEditors.values()].includes(terminal.id),
    [closedTabs, paneEditors],
  );
  const visibleTerminals = useMemo(
    () => directoryState.terminals.filter(isTerminalTab),
    [directoryState.terminals, isTerminalTab],
  );
  const [layout, setLayout] = useState(initialLayout);
  /** Each workspace's main view; while one is on, `layout` holds its two panes. */
  const [mainViews, setMainViews] = useState<ReadonlyMap<string, MainView>>(
    () => layouts?.mainViews() ?? new Map(),
  );
  /** The open workspace's split layout, set aside while its main view is on. */
  const parkedLayout = useRef<Layout | null>(null);
  const [providerViews, setProviderViews] = useState<
    ReadonlyMap<string, ProviderView>
  >(new Map());
  /** Provider subagent chats opened as tabs; client-side, closing archives nothing. */
  const [subagentTabs, setSubagentTabs] = useState<readonly SubagentTab[]>([]);
  const [archivedViews, setArchivedViews] = useState<ArchivedViews>(new Map());
  const [unarchiving, setUnarchiving] = useState<
    ReadonlyMap<string, UnarchiveState>
  >(new Map());
  /** Archived views whose workspace is archived too, by agent id. */
  const [sessionWorkspaces, setSessionWorkspaces] = useState<
    ReadonlyMap<string, ArchivedWorkspace>
  >(new Map());
  /** Agents restored from the Workspace archived callout, opened once their workspace is back. */
  const restoring = useRef(new Set<string>());
  /** Tabs closed in this run, oldest first (Reopen closed tab). */
  const closedStack = useRef<readonly ClosedTab[]>([]);
  const archivedList = useMemo(
    () => [...archivedViews.values()],
    [archivedViews],
  );
  /** Listed agents plus open archived views: what panes and tabs look agents up in. */
  const viewable = useMemo(
    () => withArchivedViews(flat, archivedViews),
    [flat, archivedViews],
  );
  useEffect(() => {
    // An unarchived agent's live listing takes over its view (same tab slot).
    setArchivedViews((previous) => pruneArchivedViews(previous, flat));
    setUnarchiving((previous) => pruneArchivedViews(previous, flat));
    setSessionWorkspaces((previous) => pruneArchivedViews(previous, flat));
  }, [flat]);
  /** The Command Center's first step when a key opens it on one (History). */
  const [paletteStep, setPaletteStep] = useState<CommandStep | undefined>();
  const [focus, setFocus] = useState<Focus>({ pane: "list" }),
    [mode, setMode] = useState<Mode>({ kind: "normal", pending: "" });
  const [promptEdit, setPromptEdit] = useState(0);
  const [help, setHelp] = useState(false),
    [preview, setPreview] = useState<PreviewTarget | null>(null),
    [sidebarVisible, setSidebarVisible] = useState(true),
    [numbers, setNumbers] = useState(false);
  const [searchStatuses, setSearchStatuses] = useState<
    ReadonlyMap<string, string>
  >(new Map());
  const controls = useRef(new Map<string, TimelineControls>());
  const paneTimelines = useMemo(
    () => createPaneTimelines(timelines),
    [timelines],
  );
  useEffect(() => () => paneTimelines.close(), [paneTimelines]);
  const stores = useStore(paneTimelines);
  const pending = useMemo(() => createPendingAgents(), []);
  const images = useMemo(
    () => (agentFiles ? createImageCache(agentFiles) : null),
    [agentFiles],
  );
  const [createError, setCreateError] = useState<{ message: string } | null>(
    null,
  );
  useEffect(() => {
    if (!createError) return;
    const timer = setTimeout(() => setCreateError(null), 5000);
    return () => clearTimeout(timer);
  }, [createError]);
  const verifier = useMemo(
    () => (directories ? createPathVerifier(directories) : null),
    [directories],
  );
  /** Editor terminal tabs; when one exits, input leaves with it. */
  const editorTabs = useRef(new Set<string>());
  /** The file each editor tab was opened with, by tab key. */
  const editorFiles = useRef(new Map<string, string>());
  const quitDeadline = useRef<number | null>(null);
  const [quitNotice, setQuitNotice] = useState<number | null>(null);
  const [requestedWidth, setRequestedWidth] = useState<number | undefined>();
  useEffect(() => {
    if (quitNotice === null) return;
    const timer = setTimeout(
      () => {
        quitDeadline.current = null;
        setQuitNotice(null);
      },
      Math.max(0, quitNotice - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [quitNotice]);
  function interrupt() {
    const result = confirmQuit(quitDeadline.current, Date.now());
    if (result.quit) onExit();
    else {
      quitDeadline.current = result.deadline;
      setQuitNotice(result.deadline);
    }
  }
  const all = panes(layout);
  useEffect(() => {
    pending.prune(panes(layout), viewable, Date.now());
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Timers can fire a little before Date.now() reaches the expiry; sweep again until none is fresh.
    function sweep() {
      const now = Date.now();
      setLayout((previous) => pending.clearMissing(previous, viewable, now));
      const wait = pending.untilExpiry(now);
      if (wait !== null) timer = setTimeout(sweep, wait);
    }
    sweep();
    return () => clearTimeout(timer);
  }, [pending, viewable, layout]);
  useEffect(() => {
    paneTimelines.sync(panes(layout), viewable);
  }, [paneTimelines, layout, viewable]);
  useEffect(() => {
    if (focus.pane !== "prompt") setMode({ kind: "normal", pending: "" });
  }, [focus]);
  useEffect(() => {
    if (!numbers) return;
    const timer = setTimeout(() => setNumbers(false), 1000);
    return () => clearTimeout(timer);
  }, [numbers]);
  /** An archived workspace whose sessions are open view-only; it occupies no sidebar row. */
  const detachedWorkspaceId =
    activeWorkspace &&
    !workspaces.some((workspace) => workspace.id === activeWorkspace) &&
    archivedList.some((agent) => agent.workspaceId === activeWorkspace)
      ? activeWorkspace
      : null;
  const activeWorkspaceId = detachedWorkspaceId
    ? null
    : (workspaces.find((workspace) => workspace.id === activeWorkspace)?.id ??
      workspaces[0]?.id ??
      null);
  useEffect(() => {
    onActiveWorkspace?.(activeWorkspaceId);
  }, [onActiveWorkspace, activeWorkspaceId]);
  const offlineWorkspaces = directoryState.offline;
  const wasOffline = useRef(offlineWorkspaces);
  useEffect(() => {
    const before = wasOffline.current;
    wasOffline.current = offlineWorkspaces;
    if (!before) return;
    for (const agent of groups.flatMap((group) => group.agents))
      if (
        agent.workspaceId &&
        before.has(agent.workspaceId) &&
        !offlineWorkspaces?.has(agent.workspaceId)
      )
        timelines.reopen(agent.id);
  }, [offlineWorkspaces, groups, timelines]);
  function hostOffline(workspaceId: string | null | undefined) {
    return workspaceId ? (offlineWorkspaces?.has(workspaceId) ?? false) : false;
  }
  const tabsWorkspaceId = detachedWorkspaceId ?? activeWorkspaceId;
  const tabs = useMemo(
    () =>
      workspaceTabs(
        tabsWorkspaceId,
        flat,
        visibleTerminals,
        subagentTabs,
        archivedList,
        storedOrder,
      ),
    [
      tabsWorkspaceId,
      flat,
      visibleTerminals,
      subagentTabs,
      archivedList,
      storedOrder,
    ],
  );
  /** The open sidebar workspace: the one main view applies to. */
  const mainWorkspaceId =
    activeWorkspace !== null && activeWorkspace === activeWorkspaceId
      ? activeWorkspaceId
      : null;
  const view =
    (mainWorkspaceId ? mainViews.get(mainWorkspaceId) : undefined) ??
    NO_MAIN_VIEW;
  /** Main view is on screen: its two panes are what `layout` holds. */
  const mainOn = view.on && isMainViewLayout(layout);
  const others = useMemo(
    () => otherTabs(tabs, view.mainAgentId),
    [tabs, view.mainAgentId],
  );
  // The other pane shows a provider subagent row through its parent; main never shows one.
  useEffect(() => {
    if (!mainOn) return;
    const row = others.find((tab) => tab.key === view.other);
    const wanted =
      row?.kind === "subagent"
        ? {
            parentAgentId: row.descriptor.parentAgentId,
            subagentId: row.descriptor.id,
          }
        : null;
    setProviderViews((previous) => {
      const shown = previous.get(OTHER_PANE);
      const settled = wanted
        ? shown?.parentAgentId === wanted.parentAgentId &&
          shown.subagentId === wanted.subagentId
        : !shown;
      if (settled && !previous.has(MAIN_PANE)) return previous;
      const next = new Map(previous);
      next.delete(MAIN_PANE);
      if (wanted) next.set(OTHER_PANE, wanted);
      else next.delete(OTHER_PANE);
      return next;
    });
  }, [mainOn, others, view.other]);
  /** Stores the open workspace's main view and shows it, optionally moving pane focus. */
  function showMainView(
    next: MainView,
    focusPane: typeof MAIN_PANE | typeof OTHER_PANE | null,
  ) {
    if (!mainWorkspaceId) return;
    const workspaceId = mainWorkspaceId;
    const pendingIds = new Set(pending.ids());
    setMainViews((previous) => new Map(previous).set(workspaceId, next));
    setLayout((previous) => {
      const shown = mainViewLayout(
        next,
        tabs,
        pendingIds,
        isMainViewLayout(previous) ? previous : null,
      );
      return focusPane && shown.focusedId !== focusPane
        ? { ...shown, focusedId: focusPane, zoomedId: null }
        : shown;
    });
  }
  // Keeps main view pointing at tabs that exist as agents come and go.
  useEffect(() => {
    if (!mainWorkspaceId || !view.on) return;
    const pendingIds = new Set(pending.ids());
    const next = reconcileMainView(view, tabs, pendingIds);
    if (next !== view) {
      setMainViews((previous) => new Map(previous).set(mainWorkspaceId, next));
      return;
    }
    setLayout((previous) =>
      isMainViewLayout(previous)
        ? mainViewLayout(view, tabs, pendingIds, previous)
        : previous,
    );
  }, [mainWorkspaceId, view, tabs, pending]);
  const current = all.find((p) => p.id === layout.focusedId);
  const focusedAgentId = paneAgentId(current);
  const focusedTerminalId = paneTerminalId(current);
  useEffect(() => {
    if (mainOn) {
      // Main view: the selected tab is whatever the focused pane shows, a terminal included.
      const shown = focusedTab(
        view,
        tabs,
        layout.focusedId === OTHER_PANE ? "other" : "main",
      );
      if (shown && navigation.getSnapshot().tab?.key !== shown.key)
        navigation.selectTab(shown);
    } else if (current) {
      let shown: WorkspaceTab | undefined;
      if (current.content.kind === "agent") {
        const { agentId } = current.content;
        const provider = providerViews.get(current.id);
        const subagent =
          provider && provider.parentAgentId === agentId
            ? subagentTabs.find(
                (candidate) =>
                  candidate.descriptor.parentAgentId ===
                    provider.parentAgentId &&
                  candidate.descriptor.id === provider.subagentId,
              )
            : undefined;
        if (
          subagent &&
          workspaces.some((workspace) => workspace.id === subagent.workspaceId)
        )
          shown = subagent;
        else {
          const assigned = viewable.find((agent) => agent.id === agentId);
          if (
            assigned &&
            workspaces.some(
              (workspace) => workspace.id === assigned.workspaceId,
            )
          )
            shown = {
              kind: "agent",
              key: `agent:${assigned.id}`,
              agent: assigned,
            };
        }
      } else if (current.content.kind === "terminal") {
        const { terminalId } = current.content;
        const terminal = visibleTerminals.find(
          (candidate) => candidate.id === terminalId,
        );
        if (
          terminal &&
          workspaces.some((workspace) => workspace.id === terminal.workspaceId)
        )
          shown = {
            kind: "terminal",
            key: `terminal:${terminal.id}`,
            terminal,
          };
      }
      if (shown && navigation.getSnapshot().tab?.key !== shown.key)
        navigation.selectTab(shown);
    }
    const before = navigation.getSnapshot().tab;
    const next = navigation.reconcile(
      workspaces,
      flat,
      visibleTerminals,
      subagentTabs,
      archivedList,
    );
    if (
      before &&
      next.tab?.key !== before.key &&
      editorTabs.current.delete(before.key)
    ) {
      setMode({ kind: "normal", pending: "" });
      setFocus({ pane: "timeline" });
      // A tool that ran in main view's other pane hands focus back to the pane it came from.
      if (
        mainOn &&
        mainWorkspaceId &&
        next.tab &&
        tabWorkspaceId(next.tab) === mainWorkspaceId
      ) {
        const target = showTab(view, next.tab);
        const shown = target.pane === "other" ? target.view : view;
        const paneId = target.pane === "main" ? MAIN_PANE : OTHER_PANE;
        const pendingIds = new Set(pending.ids());
        if (shown !== view)
          setMainViews((previous) =>
            new Map(previous).set(mainWorkspaceId, shown),
          );
        setLayout((previous) => {
          const panes = mainViewLayout(
            shown,
            tabs,
            pendingIds,
            isMainViewLayout(previous) ? previous : null,
          );
          return panes.focusedId === paneId
            ? panes
            : { ...panes, focusedId: paneId, zoomedId: null };
        });
      }
    }
    setLayout((previous) =>
      reconcileWorkspaceLayout(previous, {
        agents: viewable,
        terminals: visibleTerminals,
        // Main view places tabs itself: the main pane only ever shows main.
        tab: view.on ? null : next.tab,
        // Archived views stay put like pending agents, even if their workspace went away.
        pendingAgentIds: new Set([...pending.ids(), ...archivedViews.keys()]),
        isWorkspaceRemoved: navigation.isWorkspaceRemoved,
      }),
    );
  }, [
    navigation,
    pending,
    workspaces,
    flat,
    viewable,
    archivedList,
    archivedViews,
    visibleTerminals,
    subagentTabs,
    current,
    providerViews,
    view.on,
    mainOn,
    view,
    tabs,
    layout.focusedId,
    mainWorkspaceId,
  ]);
  /** The workspace whose layout is on screen; switching swaps in its remembered layout. */
  const layoutOwner = useRef<string | null>(null);
  const openWorkspaceId = navigationState.workspaceId;
  const openTabKey = navigationState.tab?.key ?? null;
  useEffect(() => {
    const ownerView =
      (openWorkspaceId ? mainViews.get(openWorkspaceId) : undefined) ??
      NO_MAIN_VIEW;
    const pendingIds = new Set(pending.ids());
    const entering = mainWorkspaceId === openWorkspaceId && view.on;
    if (layoutOwner.current === openWorkspaceId) {
      // The screen follows the workspace's main view, however it came to be on or off
      // (a workspace listed after its agent was opened, a workspace turned archived view).
      const settle = settleMainLayout(entering, layout);
      if (settle === "enter") {
        parkedLayout.current = layout;
        setLayout(mainViewLayout(view, tabs, pendingIds, null));
        return;
      }
      if (settle === "leave") {
        setLayout(leaveMainLayout(layout, parkedLayout.current));
        parkedLayout.current = null;
        return;
      }
      if (openWorkspaceId)
        layouts?.record(
          openWorkspaceId,
          parkedLayout.current ?? layout,
          openTabKey,
          ownerView,
        );
      return;
    }
    layoutOwner.current = openWorkspaceId;
    // Leaving a workspace in main view: its splits, not its two main-view panes, carry over.
    const leaving = parkedLayout.current ?? layout;
    parkedLayout.current = null;
    if (!openWorkspaceId) {
      if (leaving !== layout) setLayout(leaving);
      return;
    }
    const tab = navigation.getSnapshot().tab;
    const tabContent: PaneContent | null =
      tab?.kind === "agent"
        ? { kind: "agent", agentId: tab.agent.id }
        : tab?.kind === "terminal"
          ? { kind: "terminal", terminalId: tab.terminal.id }
          : null;
    // Splits parked under main view stay untouched: the opened tab shows in main view instead.
    const restored =
      layouts?.restore(openWorkspaceId, {
        agentIds: new Set(flat.map((agent) => agent.id)),
        terminalIds: new Set(visibleTerminals.map((terminal) => terminal.id)),
        tabContent: entering ? null : tabContent,
      }) ?? null;
    // Nothing remembered: the splits carry over, showing the tab just opened.
    const base =
      restored ??
      (!entering && tabContent && leaving !== layout
        ? assign(leaving, tabContent)
        : leaving);
    if (restored) setProviderViews(new Map());
    if (!entering) {
      if (base !== layout) setLayout(base);
      return;
    }
    parkedLayout.current = base;
    // Back in the pane you left: the workspace's remembered tab says which.
    const target = tab ? showTab(view, tab) : null;
    const next = target?.pane === "other" ? target.view : view;
    if (next !== view)
      setMainViews((previous) => new Map(previous).set(openWorkspaceId, next));
    const shown = mainViewLayout(next, tabs, pendingIds, null);
    setLayout(
      target?.pane === "other" ? { ...shown, focusedId: OTHER_PANE } : shown,
    );
  }, [
    layouts,
    navigation,
    openWorkspaceId,
    openTabKey,
    layout,
    flat,
    visibleTerminals,
    mainViews,
    mainWorkspaceId,
    view,
    tabs,
    pending,
  ]);
  const timeline =
    current && focusedAgentId
      ? (stores.get(`${current.id}:${focusedAgentId}`) ?? null)
      : null;
  const clearAttentionRef = useRef(clearAttention);
  clearAttentionRef.current = clearAttention;
  const attention = useMemo(
    () => createAttentionTracker((id) => clearAttentionRef.current(id)),
    [],
  );
  const acknowledged = useStore(attention);
  const viewedAgent =
    focus.pane === "list"
      ? undefined
      : flat.find((agent) => agent.id === focusedAgentId);
  useEffect(() => {
    attention.view(viewedAgent ?? null);
  }, [attention, viewedAgent]);
  const terminalAttention = useMemo(() => createTerminalAttention(), []);
  const viewedTerminals = useStore(terminalAttention);
  const viewedTerminal =
    focus.pane === "list"
      ? undefined
      : directoryState.terminals.find(
          (terminal) => terminal.id === focusedTerminalId,
        );
  useEffect(() => {
    if (viewedTerminal)
      terminalAttention.view({
        id: viewedTerminal.id,
        activity: viewedTerminal.activity ?? null,
      });
  }, [terminalAttention, viewedTerminal]);
  const terminalFocused = useRef(true);
  useEffect(() => {
    const focused = () => {
      terminalFocused.current = true;
    };
    const blurred = () => {
      terminalFocused.current = false;
    };
    renderer.on("focus", focused);
    renderer.on("blur", blurred);
    return () => {
      renderer.off("focus", focused);
      renderer.off("blur", blurred);
    };
  }, [renderer]);
  const notifier = useMemo(() => createAttentionNotifier(), []);
  const liveAgents = useMemo(
    () => flat.filter((agent) => agent.archivedAt == null),
    [flat],
  );
  const descriptors = useStore(subagents ?? NO_SUBAGENTS);
  const runningSubagents = useMemo(
    () => agentsWithRunningSubagents(liveAgents, descriptors),
    [liveAgents, descriptors],
  );
  const viewedAgentId = viewedAgent?.id;
  useEffect(() => {
    if (!notify) return;
    for (const notification of notifier.update(
      liveAgents,
      acknowledged,
      (agentId) => terminalFocused.current && agentId === viewedAgentId,
    ))
      notify(notification);
  }, [notify, notifier, liveAgents, acknowledged, viewedAgentId]);
  const [grouping, setGrouping] = useState<SidebarGrouping>("project");
  const realBuckets = new Map(
    workspaces.map((workspace) => [
      workspace.id,
      workspaceBucket(
        liveAgents.filter((agent) => agent.workspaceId === workspace.id),
        acknowledged,
        runningSubagents,
      ),
    ]),
  );
  const [bucketHold, setBucketHold] = useState<BucketHold | null>(null);
  const currentHold = advanceHold(bucketHold, activeWorkspaceId, realBuckets);
  if (currentHold !== bucketHold) setBucketHold(currentHold);
  const buckets = displayedBuckets(currentHold, realBuckets);
  const sections = sidebarSections(
    filterProjects(projects, filterKeys),
    buckets,
    grouping,
    storedOrder.pinned,
  );
  /** Workspaces in sidebar order: what j/k, [ ] and Cmd/Alt-digits walk. */
  const sidebarOrder = sections.flatMap((section) => section.workspaces);
  /** The workspace under the sidebar cursor, among the rows the filter shows. */
  const selectedWorkspace =
    sidebarOrder.find((workspace) => workspace.id === cursorWorkspace) ??
    (detachedWorkspaceId ? null : (sidebarOrder[0] ?? null));
  const hinting = useStore(positionHints);
  const waiting = attentionQueue(liveAgents, acknowledged).map((agent) => ({
    agent,
    reason: attentionWait(agent, acknowledged)?.body ?? "",
  }));
  function clearProviderView(paneId: string) {
    setProviderViews((previous) => {
      if (!previous.has(paneId)) return previous;
      const next = new Map(previous);
      next.delete(paneId);
      return next;
    });
  }
  function open(agent: PaseoAgent, targetPaneId = layout.focusedId) {
    const tab: WorkspaceTab = {
      kind: "agent",
      key: `agent:${agent.id}`,
      agent,
    };
    // In main view the main pane only ever shows main: other agents open below it.
    const target =
      mainOn && agent.workspaceId === mainWorkspaceId
        ? showTab(view, tab)
        : null;
    const paneId =
      target?.pane === "main"
        ? MAIN_PANE
        : target?.pane === "other"
          ? OTHER_PANE
          : targetPaneId;
    const showing = all.find((pane) => pane.id === paneId);
    clearProviderView(paneId);
    navigation.selectTab(tab);
    if (target?.pane === "main") showMainView(view, MAIN_PANE);
    else if (target?.pane === "other") showMainView(target.view, OTHER_PANE);
    else setLayout((l) => assign(l, { kind: "agent", agentId: agent.id }));
    setFocus({
      pane:
        mode.kind === "palette" && returnMode.current.kind === "insert"
          ? "prompt"
          : "timeline",
    });
    if (paneAgentId(showing) === agent.id) {
      timelines.reopen(agent.id);
      const request = stores.get(`${paneId}:${agent.id}`)?.getSnapshot()
        .pendingPermissions[0];
      // An archived view shows no permission prompts to answer.
      if (request && agent.archivedAt == null)
        setFocus({ pane: "permission", requestId: request.id });
    }
  }
  /** A History row: a listed live agent opens as usual, anything else as a view-only archived view. */
  function openFromHistory({ agent, workspaceName }: HistoryEntry) {
    reopenAgentTab(agent.id);
    const target = historyOpenTarget(agent, flat, workspaces);
    if (target.kind === "live") {
      open(target.agent);
      const { workspaceId } = target.agent;
      // Unarchived before its workspace was: bring the workspace back to the sidebar.
      if (workspaceId && !workspaces.some((row) => row.id === workspaceId))
        history?.restoreWorkspace(target.agent).catch((error: unknown) =>
          setNotice({
            text: `Could not restore workspace ${workspaceName ?? shortPath(agent.cwd)}: ${error instanceof Error ? error.message : String(error)}`,
          }),
        );
      return;
    }
    setArchivedViews((previous) => addArchivedView(previous, target.agent));
    setUnarchiving((previous) => {
      const next = new Map(previous);
      next.delete(target.agent.id);
      return next;
    });
    if (target.workspace) openWorkspace(target.workspace);
    else {
      // Its own single pane, so no active workspace's panes come along.
      if (detachedWorkspaceId !== target.agent.workspaceId)
        setLayout(initialLayout());
      inspectArchivedWorkspace(target.agent);
    }
    // View-only: closing the Command Center must not land in insert mode.
    returnMode.current = { kind: "normal", pending: "" };
    open(target.agent);
  }
  /** A tab closed this run (archiving its agent) comes back once History opens or unarchives it. */
  function reopenAgentTab(agentId: string) {
    setClosedTabs((previous) => {
      if (!previous.has(`agent:${agentId}`)) return previous;
      const next = new Set(previous);
      next.delete(`agent:${agentId}`);
      return next;
    });
  }
  function setArchivedWorkspace(
    agentId: string,
    workspace: ArchivedWorkspace | null,
  ) {
    setSessionWorkspaces((previous) => {
      const next = new Map(previous);
      if (workspace) next.set(agentId, workspace);
      else next.delete(agentId);
      return next;
    });
  }
  /** Shows the Workspace archived callout for a session whose workspace is not in the sidebar. */
  function inspectArchivedWorkspace(agent: PaseoAgent) {
    if (!history) return;
    setArchivedWorkspace(agent.id, { kind: "checking" });
    history.inspectWorkspace(agent).then(
      (recovery) =>
        setArchivedWorkspace(
          agent.id,
          recovery.kind === "active" ? null : recovery,
        ),
      (error: unknown) =>
        setArchivedWorkspace(agent.id, {
          kind: "unavailable",
          message: error instanceof Error ? error.message : String(error),
        }),
    );
  }
  useEffect(() => {
    for (const agentId of restoring.current) {
      const live = flat.find(
        (agent) => agent.id === agentId && agent.archivedAt == null,
      );
      const workspace =
        live && workspaces.find((row) => row.id === live.workspaceId);
      if (!live || !workspace) continue;
      restoring.current.delete(agentId);
      openWorkspace(workspace);
      open(live);
    }
  });
  function setUnarchiveState(agentId: string, state: UnarchiveState) {
    setUnarchiving((previous) => new Map(previous).set(agentId, state));
  }
  function unarchive(agent: PaseoAgent) {
    if (!history || unarchiving.get(agent.id)?.kind === "pending") return;
    setUnarchiveState(agent.id, { kind: "pending" });
    reopenAgentTab(agent.id);
    if (sessionWorkspaces.has(agent.id)) restoring.current.add(agent.id);
    history.unarchive(agent).catch((error: unknown) =>
      setUnarchiveState(agent.id, {
        kind: "failed",
        message: error instanceof Error ? error.message : String(error),
      }),
    );
  }
  /** The tab a pane shows: its terminal, its provider subagent, or its agent. */
  function paneTabKey(pane: PaneNode | undefined): string | null {
    if (!pane) return null;
    if (pane.content.kind === "terminal")
      return `terminal:${pane.content.terminalId}`;
    if (pane.content.kind === "empty") return null;
    const view = providerViews.get(pane.id);
    return view && view.parentAgentId === pane.content.agentId
      ? `subagent:${view.parentAgentId}:${view.subagentId}`
      : `agent:${pane.content.agentId}`;
  }
  const tabKey = paneTabKey(current);
  function openTab(tab: WorkspaceTab, targetPaneId = layout.focusedId) {
    if (tab.kind === "agent") open(tab.agent, targetPaneId);
    else if (tab.kind === "subagent") {
      const { parentAgentId, id } = tab.descriptor;
      const inMainView = mainOn && tab.workspaceId === mainWorkspaceId;
      navigation.selectTab(tab);
      if (inMainView) showMainView({ ...view, other: tab.key }, OTHER_PANE);
      else
        setLayout((l) => assign(l, { kind: "agent", agentId: parentAgentId }));
      setProviderViews((previous) =>
        new Map(previous).set(inMainView ? OTHER_PANE : targetPaneId, {
          parentAgentId,
          subagentId: id,
        }),
      );
      setFocus({ pane: "timeline" });
    } else {
      navigation.selectTab(tab);
      if (mainOn && tab.terminal.workspaceId === mainWorkspaceId)
        showMainView({ ...view, other: tab.key }, OTHER_PANE);
      else {
        clearProviderView(targetPaneId);
        setLayout((l) =>
          assign(l, { kind: "terminal", terminalId: tab.terminal.id }),
        );
      }
      setFocus({ pane: "timeline" });
    }
  }
  function openWorkspace(workspace: WorkspaceRow) {
    const tab = navigation.selectWorkspace(
      workspace,
      flat,
      visibleTerminals,
      subagentTabs,
      archivedList,
    );
    if (tab) openTab(tab);
    else setLayout(clearFocused);
  }
  function splitFocused(direction: "right" | "down") {
    if (mainOn) {
      refuseMainViewLayoutChange();
      return;
    }
    const from = layout.focusedId;
    const next = split(layout, direction);
    setLayout(next);
    const view = providerViews.get(from);
    if (view)
      setProviderViews((previous) =>
        new Map(previous).set(next.focusedId, view),
      );
    setFocus({ pane: "timeline" });
  }
  function splitTab(tab: WorkspaceTab, direction: "right" | "down") {
    if (mainOn) {
      refuseMainViewLayoutChange();
      return;
    }
    const next = split(layout, direction);
    const targetId = next.focusedId;
    if (tab.kind === "agent") {
      setLayout(assign(next, { kind: "agent", agentId: tab.agent.id }));
      clearProviderView(targetId);
    } else if (tab.kind === "terminal") {
      setLayout(
        assign(next, { kind: "terminal", terminalId: tab.terminal.id }),
      );
      clearProviderView(targetId);
    } else {
      setLayout(
        assign(next, {
          kind: "agent",
          agentId: tab.descriptor.parentAgentId,
        }),
      );
      setProviderViews((previous) =>
        new Map(previous).set(targetId, {
          parentAgentId: tab.descriptor.parentAgentId,
          subagentId: tab.descriptor.id,
        }),
      );
    }
    navigation.selectTab(tab);
    setFocus({ pane: "timeline" });
  }
  function closeSplit(paneId: string) {
    if (mainOn) {
      refuseMainViewLayoutChange();
      return;
    }
    setLayout((l) => closePane(l, paneId));
    clearProviderView(paneId);
    if (paneId === layout.focusedId) {
      setMode({ kind: "normal", pending: "" });
      setFocus({ pane: "timeline" });
    }
  }
  function splitAndRun(run: () => void) {
    if (mainOn) {
      refuseMainViewLayoutChange();
      return;
    }
    if (!workspaces.some((workspace) => workspace.id === activeWorkspaceId))
      return;
    setLayout((l) => split(l, "right"));
    setFocus({ pane: "timeline" });
    run();
  }
  useEffect(() => {
    if (openWorkspaceId) layouts?.recordOpen(openWorkspaceId);
  }, [layouts, openWorkspaceId]);
  /** The workspace open when the app last closed and its tab, until it reopens or you open another. */
  const [reopenTarget] = useState(() => {
    const id = layouts?.openWorkspace() ?? null;
    return id ? { id, tab: layouts?.tabs().get(id) ?? null } : null;
  });
  const reopening = useRef(reopenTarget);
  useEffect(() => {
    const target = reopening.current;
    if (target === null) return;
    if (openWorkspaceId !== null) {
      reopening.current = null;
      return;
    }
    const workspace = workspaces.find((row) => row.id === target.id);
    if (
      !workspace ||
      !canReopen(
        target.tab,
        workspaceTabs(
          target.id,
          flat,
          visibleTerminals,
          subagentTabs,
          archivedList,
          storedOrder,
        ),
      )
    )
      return;
    reopening.current = null;
    openWorkspace(workspace);
  });
  const sidebarShown = sidebarVisible && !mainOn;
  const sidebarWidth = sidebarShown
    ? clampSidebarWidth(width, requestedWidth)
    : 0;
  const area = {
    x: 0,
    y: 0,
    width: Math.max(0, width - sidebarWidth),
    height: Math.max(0, height - 1 - (error || directoryState.error ? 1 : 0)),
  };
  const mainRects = mainOn ? mainViewRects(area, view) : null;
  const rects = mainRects
    ? new Map([
        [MAIN_PANE, mainRects.main],
        [OTHER_PANE, mainRects.other],
      ])
    : computeRects(layout, area);
  const tabIndicators = new Map<string, Indicator>([
    ...flat.map((agent): [string, Indicator] => [
      `agent:${agent.id}`,
      agentIndicator(agent, acknowledged, runningSubagents),
    ]),
    ...descriptors.map((descriptor): [string, Indicator] => [
      `subagent:${descriptor.parentAgentId}:${descriptor.id}`,
      providerSubagentIndicator(descriptor),
    ]),
    ...directoryState.terminals.map((terminal): [string, Indicator] => [
      `terminal:${terminal.id}`,
      terminalIndicator(
        { id: terminal.id, activity: terminal.activity ?? null },
        viewedTerminals,
      ),
    ]),
  ]);
  const [subagentPopup, setSubagentPopup] = useState<string | null>(null);
  const backgroundWorkStates = useStore(backgroundWork ?? NO_BACKGROUND_WORK);
  const [backgroundWorkPopup, setBackgroundWorkPopup] = useState<string | null>(
    null,
  );
  const heartbeatsStore = useMemo(
    () =>
      schedules
        ? createHeartbeatsStore(schedules, (text) => setNotice({ text }))
        : null,
    [schedules],
  );
  const heartbeatsState = useStore(heartbeatsStore ?? NO_HEARTBEATS);
  const [heartbeatsPopup, setHeartbeatsPopup] = useState<string | null>(null);
  const heartbeatCountsKey = liveAgents
    .map((agent) => `${agent.id}:${agent.backgroundWork?.heartbeatCount ?? 0}`)
    .join(",");
  useEffect(() => {
    if (!heartbeatsStore) return;
    void heartbeatsStore.refresh();
    const timer = setInterval(() => void heartbeatsStore.refresh(), 60_000);
    return () => clearInterval(timer);
  }, [heartbeatsStore]);
  const lastHeartbeatCounts = useRef(heartbeatCountsKey);
  useEffect(() => {
    if (lastHeartbeatCounts.current === heartbeatCountsKey) return;
    lastHeartbeatCounts.current = heartbeatCountsKey;
    void heartbeatsStore?.refresh();
  }, [heartbeatsStore, heartbeatCountsKey]);
  const wasPalette = useRef(false);
  useEffect(() => {
    const isPalette = mode.kind === "palette";
    if (wasPalette.current && !isPalette) void heartbeatsStore?.refresh();
    wasPalette.current = isPalette;
  }, [heartbeatsStore, mode.kind]);
  /** The provider subagent a pane shows instead of its agent, while still valid. */
  function providerView(pane: PaneNode): ProviderSubagent | null {
    const agentId = paneAgentId(pane);
    if (!agentId) return null;
    const view = providerViews.get(pane.id);
    if (!view || view.parentAgentId !== agentId) return null;
    return (
      descriptors.find(
        (descriptor) =>
          descriptor.parentAgentId === view.parentAgentId &&
          descriptor.id === view.subagentId,
      ) ?? null
    );
  }
  function subagentsFor(pane: PaneNode): PaneSubagents | null {
    const agentId = paneAgentId(pane);
    if (!agentId) return null;
    const descriptor = providerView(pane);
    return paneSubagents(
      flat.find((agent) => agent.id === agentId),
      descriptor
        ? { parentAgentId: descriptor.parentAgentId, subagentId: descriptor.id }
        : null,
      flat,
      descriptors,
    );
  }
  const subagentTimelines = useMemo(
    () =>
      subagents
        ? createSubagentTimelines((parentAgentId, subagentId) =>
            createTimelineStore(
              subagents.timelinePort(parentAgentId, subagentId),
            ),
          )
        : null,
    [subagents],
  );
  useEffect(() => {
    subagentTimelines?.retain(providerViews.values());
  }, [subagentTimelines, providerViews]);
  useEffect(() => () => subagentTimelines?.close(), [subagentTimelines]);
  useEffect(() => {
    if (!subagents) return;
    for (const agent of liveAgents) subagents.track(agent.id);
    for (const pane of panes(layout)) {
      const agentId = paneAgentId(pane);
      if (agentId) subagents.track(agentId);
    }
  }, [subagents, liveAgents, layout]);
  useEffect(() => {
    if (!backgroundWork) return;
    for (const pane of panes(layout)) {
      const agentId = paneAgentId(pane);
      if (agentId) backgroundWork.track(agentId);
    }
  }, [backgroundWork, layout]);
  function openBackgroundWork(index: number, paneId: string, agentId: string) {
    if (paneId !== layout.focusedId) setLayout((l) => focusIndex(l, index));
    setHelp(false);
    setSubagentPopup(null);
    setHeartbeatsPopup(null);
    backgroundWork?.track(agentId);
    setBackgroundWorkPopup(agentId);
  }
  function openHeartbeats(index: number, paneId: string, agentId: string) {
    if (paneId !== layout.focusedId) setLayout((l) => focusIndex(l, index));
    setHelp(false);
    setSubagentPopup(null);
    setBackgroundWorkPopup(null);
    void heartbeatsStore?.refresh();
    setHeartbeatsPopup(agentId);
  }
  function openSubagents(index: number, paneId: string) {
    if (paneId !== layout.focusedId) setLayout((l) => focusIndex(l, index));
    setHelp(false);
    setBackgroundWorkPopup(null);
    setHeartbeatsPopup(null);
    setSubagentPopup(paneId);
  }
  function chooseSubagent(paneId: string, row: SubagentPopupRow) {
    setSubagentPopup(null);
    const pane = all.find((candidate) => candidate.id === paneId);
    const view = pane ? subagentsFor(pane) : null;
    if (!view) return;
    function showAgent(agent: PaseoAgent | undefined) {
      clearProviderView(paneId);
      if (!agent) return;
      // In main view the parent may be main itself: route it like any opened tab.
      if (mainOn || agent.id !== paneAgentId(pane)) open(agent, paneId);
      else
        navigation.selectTab({
          kind: "agent",
          key: `agent:${agent.id}`,
          agent,
        });
    }
    if (row.kind === "parent")
      showAgent(flat.find((agent) => agent.id === row.agentId));
    else if (row.entry.kind === "paseo") showAgent(row.entry.agent);
    else {
      const { descriptor } = row.entry;
      const parent = flat.find((agent) => agent.id === view.parentId);
      const workspaceId = parent?.workspaceId ?? activeWorkspaceId;
      if (!workspaceId) return;
      const tab =
        subagentTabs.find(
          (candidate) =>
            candidate.descriptor.parentAgentId === descriptor.parentAgentId &&
            candidate.descriptor.id === descriptor.id,
        ) ?? subagentTab(workspaceId, descriptor);
      setSubagentTabs((previous) =>
        previous.some((candidate) => candidate.key === tab.key)
          ? previous
          : [...previous, tab],
      );
      openTab(tab, paneId);
    }
    setFocus({ pane: "timeline" });
  }
  /** A pane's strip lists the tabs of its content's workspace (the active one when empty). */
  function paneTabs(workspaceId: string | null | undefined) {
    return workspaceId && workspaceId !== activeWorkspaceId
      ? workspaceTabs(
          workspaceId,
          flat,
          visibleTerminals,
          subagentTabs,
          archivedList,
          storedOrder,
        )
      : tabs;
  }
  function rememberClosed(tab: WorkspaceTab) {
    const closed = closedTab(tab);
    if (!closed) return;
    closedStack.current = [...closedStack.current, closed];
    const key = shortcut({ type: "tab.reopen" });
    if (closed.kind === "agent" && key)
      setNotice({ text: `Closed ${tabName(tab)} · ${key} reopens it` });
  }
  function reopenClosedTab() {
    const taken = takeClosed(closedStack.current, (closed) => {
      if (closed.kind !== "subagent")
        return !viewable.some((agent) => agent.id === closed.agent.id);
      return (
        !subagentTabs.some((tab) => tab.key === closed.key) &&
        viewable.some((agent) => agent.id === closed.descriptor.parentAgentId)
      );
    });
    if (!taken) {
      setNotice({ text: "No closed tab to reopen" });
      return;
    }
    const { tab: closed, rest } = taken;
    closedStack.current = rest;
    if (closed.kind === "subagent") {
      setSubagentTabs((previous) => [...previous, closed]);
      openTab(closed);
      return;
    }
    const { agent } = closed;
    if (closed.kind === "archived") {
      openFromHistory({ agent, projectName: null, workspaceName: null });
      return;
    }
    if (!history) {
      closedStack.current = [...rest, closed];
      setNotice({ text: "No host is connected" });
      return;
    }
    setNotice({ text: `Reopening ${agentName(agent)}…` });
    history
      .unarchive(agent)
      .then(() => refresh?.())
      .then(
        () => {
          restoring.current.add(agent.id);
          reopenAgentTab(agent.id);
        },
        (error: unknown) => {
          // At the bottom, so that it does not keep the older ones from reopening.
          closedStack.current = [closed, ...closedStack.current];
          setNotice({
            text: `! Could not reopen ${agentName(agent)}: ${error instanceof Error ? error.message : String(error)}`,
          });
        },
      );
  }
  const managementInputs: ManagementContext = {
    projects: directoryState.projects,
    agents: flat,
    workspaces,
    workspace:
      workspaces.find((workspace) => workspace.id === activeWorkspaceId) ??
      null,
    // With main view's list focused, tab actions (close, rename) act on its selected row.
    tab:
      tabs.find(
        (tab) =>
          tab.key === (mainOn && focus.pane === "list" ? view.other : tabKey),
      ) ?? null,
    catalog: catalog ?? null,
    thinkingPreference,
    actions: management,
    ...(hosts ? { hosts } : {}),
    ...(directoryState.hosts
      ? {
          placements: (projectId: string) =>
            directoryState.hosts?.placements.get(projectId) ?? [],
        }
      : {}),
    occupied: () => reading,
    undoShortcut: () => shortcut({ type: "workspace.undoArchive" }),
    notify: (text, ms) =>
      setNotice({ text, ...(ms === undefined ? {} : { ms }) }),
    ...(newWorkspaceMemory ? { newWorkspaceMemory } : {}),
    refresh: async () => {
      await refresh?.();
    },
    siblings: (tab) => {
      const id = tabWorkspaceId(tab);
      const main = id === null ? undefined : mainViews.get(id);
      return {
        tabs: paneTabs(id),
        mainAgentId: main?.on ? main.mainAgentId : null,
      };
    },
    show: openTab,
    closed(tab) {
      rememberClosed(tab);
      if (tab.kind === "agent" && archivedViews.has(tab.agent.id)) {
        setArchivedViews((previous) =>
          removeArchivedView(previous, tab.agent.id),
        );
        const leaving =
          detachedWorkspaceId &&
          !archivedList.some(
            (agent) =>
              agent.id !== tab.agent.id &&
              agent.workspaceId === detachedWorkspaceId,
          );
        if (leaving) {
          const last = navigation.lastWorkspaceId();
          const back =
            workspaces.find((workspace) => workspace.id === last) ??
            workspaces[0];
          if (back) openWorkspace(back);
        }
        setMode({ kind: "normal", pending: "" });
        setFocus({ pane: "timeline" });
        return;
      }
      if (tab.kind === "subagent") {
        setSubagentTabs((previous) =>
          previous.filter((candidate) => candidate.key !== tab.key),
        );
        const parent = flat.find(
          (agent) => agent.id === tab.descriptor.parentAgentId,
        );
        if (tabKey === tab.key && parent) open(parent);
        setMode({ kind: "normal", pending: "" });
        return;
      }
      setClosedTabs((previous) => new Set([...previous, tab.key]));
      setMode({ kind: "normal", pending: "" });
      setFocus({ pane: "timeline" });
    },
    opened(result) {
      if (result.tab && result.file)
        editorFiles.current.set(result.tab.key, result.file);
      if (result.tab?.kind === "terminal" && result.input) {
        const openedTerminalId = result.tab.terminal.id;
        editorTabs.current.add(result.tab.key);
        navigation.selectTab(result.tab, tabKey ?? undefined);
        if (mainOn && result.tab.terminal.workspaceId === mainWorkspaceId)
          showMainView({ ...view, other: result.tab.key }, OTHER_PANE);
        else
          setLayout((l) =>
            assign(l, { kind: "terminal", terminalId: openedTerminalId }),
          );
        setFocus({ pane: "prompt" });
        // Closing the Command Center restores this mode.
        returnMode.current = { kind: "insert" };
        setMode({ kind: "insert" });
      } else if (result.tab) {
        if (result.tab.kind === "agent")
          pending.add(result.tab.agent.id, Date.now());
        openTab(result.tab);
        if (result.tab.kind === "agent") {
          setFocus({ pane: "prompt" });
          returnMode.current = { kind: "insert" };
          setMode({ kind: "insert" });
        }
      } else if (result.workspace) openWorkspace(result.workspace);
    },
  };
  const managementContext = useRef(managementInputs);
  managementContext.current = managementInputs;
  const manager = useMemo(
    () => createManagementController(() => managementContext.current),
    [],
  );
  const managementState = useStore(manager);
  const reading =
    mode.kind !== "normal" ||
    focus.pane === "permission" ||
    help ||
    preview !== null ||
    subagentPopup !== null ||
    backgroundWorkPopup !== null ||
    heartbeatsPopup !== null;
  const free = !reading && managementState.overlay.kind === "closed";
  useEffect(() => {
    if (free) manager.showUnread();
  }, [manager, free]);
  const operation = operationStatus(managementState);
  /** The agent's workspace, else the active one. */
  function workspaceOf(agentId: string) {
    const owner = flat.find((agent) => agent.id === agentId);
    return (
      workspaces.find((workspace) => workspace.id === owner?.workspaceId) ??
      workspaces.find((workspace) => workspace.id === activeWorkspaceId)
    );
  }
  function openWithSystem(agentId: string, how: ReturnType<typeof systemOpen>) {
    void openOutside(agentId, how, {
      browser,
      files: agentFiles,
      copies: localCopies,
      notify: (text) => setNotice({ text }),
    }).then((error) => {
      if (error) setNotice({ text: error });
    });
  }
  function openFile(agentId: string, link: FileLink) {
    const workspace = workspaceOf(agentId);
    if (!workspace) return;
    const how = fileOpen(link.path, {
      remote: isRemoteAgent(agentId),
      home: homedir(),
      preview: agentFiles !== undefined,
    });
    if (how.kind === "preview") {
      setPreview({
        agentId,
        link: { path: link.path, line: link.line, col: link.col },
        view: how.view,
      });
      return;
    }
    if (how.kind === "editor") {
      manager.openFile(workspace, link, fileEditor);
      return;
    }
    openWithSystem(agentId, how);
  }
  function openLink(agentId: string, link: ChatLink) {
    if (link.kind === "file") {
      openFile(agentId, link);
      return;
    }
    if (!browser) {
      setNotice({ text: `No browser to open ${link.url}` });
      return;
    }
    const local =
      isRemoteAgent(agentId) && LOCALHOST.test(new URL(link.url).hostname)
        ? "Opened locally; localhost refers to this machine"
        : null;
    void browser.open(link.url).then((error) => {
      const text = error ?? local;
      if (text) setNotice({ text });
    });
  }
  const openFileRef = useRef(openLink);
  openFileRef.current = openLink;
  const fileLinks = useMemo<FileLinks | null>(
    () =>
      verifier
        ? {
            verifier,
            open: (agentId, link) => openFileRef.current(agentId, link),
            notify: (text) => setNotice({ text }),
          }
        : null,
    [verifier],
  );
  /** Where normal-mode keys land; main view's list has its own keys. */
  const keyContext: Context =
    focus.pane !== "list" ? "pane" : mainOn ? "others" : "sidebar";
  /** Which of main view's three regions has focus. */
  const mainRegion: MainRegion =
    focus.pane === "list"
      ? "list"
      : layout.focusedId === OTHER_PANE
        ? "other"
        : "main";
  function focusMainRegion(region: MainRegion) {
    if (region === "list") {
      // Focus never sits on a hidden list: show it, and drop the zoom that covers it.
      showMainView(view.listShown ? view : { ...view, listShown: true }, null);
      setLayout((l) => (l.zoomedId ? { ...l, zoomedId: null } : l));
      setFocus({ pane: "list" });
      return;
    }
    const paneId = region === "main" ? MAIN_PANE : OTHER_PANE;
    setLayout((l) =>
      l.focusedId === paneId ? l : { ...l, focusedId: paneId, zoomedId: null },
    );
    setFocus({ pane: "timeline" });
  }
  function refuseMainViewLayoutChange() {
    setNotice({
      text: `Leave main view (${shortcut({ type: "main.toggle" }) ?? "Toggle main view"}) to split or close panes`,
    });
  }
  /** Makes `tab`'s agent the workspace's main agent, turning main view on. */
  function promoteTab(tab: WorkspaceTab | undefined) {
    if (!mainWorkspaceId) return;
    if (!tab || !canBeMain(tab)) {
      setNotice({ text: "Only a live agent can be main" });
      return;
    }
    if (!mainOn) parkedLayout.current = layout;
    showMainView(promote(view, tab.agent.id), MAIN_PANE);
    setFocus({ pane: "timeline" });
  }
  function act(action: Action) {
    if (focusedArchived && mutatesAgent(action)) {
      viewOnly();
      return;
    }
    // From the Command Center, an action that starts a mode returns to it on close.
    const entered = mode.kind === "palette" ? actionMode(action) : null;
    if (entered) returnMode.current = entered;
    switch (action.type) {
      case "exit":
        onExit();
        break;
      case "workspace.create":
        manager.createWorkspace();
        break;
      case "workspace.rename":
        if (selectedWorkspace) manager.renameWorkspace(selectedWorkspace);
        break;
      case "tab.create":
        setHelp(false);
        setMode({ kind: "normal", pending: "" });
        manager.createTab();
        break;
      case "tab.close":
        manager.closeTab();
        break;
      case "tab.reopen":
        reopenClosedTab();
        break;
      case "tab.createTerminal":
        setHelp(false);
        manager.createTerminalTab();
        break;
      case "tab.rename":
        manager.renameCurrentTab();
        break;
      case "diff.open":
        setHelp(false);
        manager.openDiffTool(diffTool, visibleTerminals);
        break;
      case "review.send": {
        const step = sendReview();
        if (!step) break;
        manager.close();
        setHelp(false);
        setPaletteStep(step);
        returnMode.current = paletteReturnMode(mode);
        setMode({ kind: "palette" });
        break;
      }
      case "workspace.editor":
        setHelp(false);
        manager.openEditor(editor, visibleTerminals);
        break;
      case "palette.open":
        manager.close();
        setHelp(false);
        if (mode.kind !== "palette") {
          setPaletteStep(undefined);
          returnMode.current = paletteReturnMode(mode);
          setMode({ kind: "palette" });
        }
        break;
      case "palette.close":
        if (returnMode.current.kind === "insert")
          setFocus({ pane: "timeline" });
        returnMode.current = { kind: "normal", pending: "" };
        setMode({ kind: "normal", pending: "" });
        break;
      case "copy.start":
        if (!timeline) {
          returnMode.current = { kind: "normal", pending: "" };
          setMode({ kind: "normal", pending: "" });
        } else controls.current.get(layout.focusedId)?.act(action);
        break;
      case "prompt.edit":
        if (!timeline || !canEditPrompt) break;
        returnMode.current = { kind: "insert" };
        if (mode.kind !== "palette") setMode({ kind: "insert" });
        setFocus({ pane: "prompt" });
        setPromptEdit((count) => count + 1);
        break;
      case "copy.exit":
      case "hint.cancel":
        setMode({ kind: "normal", pending: "" });
        break;
      case "hint.start":
        if (!timeline) {
          returnMode.current = { kind: "normal", pending: "" };
          setMode({ kind: "normal", pending: "" });
        } else controls.current.get(layout.focusedId)?.act(action);
        break;
      case "quit":
        interrupt();
        break;
      case "tab.cycle": {
        // In main view the tab keys walk the others list; main is reached by focus.
        const tab = mainOn
          ? cycleTab(others, view.other, action.delta)
          : cycleTab(tabs, tabKey, action.delta);
        if (tab) openTab(tab);
        break;
      }
      case "tab.move": {
        const change =
          activeWorkspaceId && tabKey
            ? tabMove(
                tabs,
                storedOrder,
                activeWorkspaceId,
                tabKey,
                action.delta,
              )
            : null;
        if (change) orderMemory.apply(change);
        break;
      }
      case "sidebar.move":
      case "sidebar.moveProject": {
        if (selectedWorkspace?.pinnedAt != null) {
          if (filterKeys.length) {
            setNotice({ text: "Clear the label filter to reorder" });
            break;
          }
          if (action.type === "sidebar.moveProject") {
            setNotice({ text: "Reorder pinned workspaces with J / K" });
            break;
          }
          const change = pinnedMove(
            projects,
            storedOrder,
            selectedWorkspace.id,
            action.delta,
          );
          navigation.cursor(selectedWorkspace.id);
          if (change) orderMemory.apply(change);
          break;
        }
        if (grouping === "status") {
          setNotice({ text: "Reorder in project grouping (S)" });
          break;
        }
        if (filterKeys.length) {
          setNotice({ text: "Clear the label filter to reorder" });
          break;
        }
        if (!selectedWorkspace) break;
        const move =
          action.type === "sidebar.move" ? workspaceMove : projectMove;
        const change = move(
          unpinnedProjects(projects),
          storedOrder,
          selectedWorkspace.id,
          action.delta,
        );
        // The cursor stays on the moved row.
        navigation.cursor(selectedWorkspace.id);
        if (change) orderMemory.apply(change);
        break;
      }
      case "tab.select": {
        const tab = (mainOn ? others : tabs)[action.index];
        if (tab) openTab(tab);
        break;
      }
      case "workspace.select": {
        const workspace = sidebarOrder[action.index];
        if (workspace) openWorkspace(workspace);
        break;
      }
      case "workspace.last": {
        const last = workspaces.find(
          (workspace) => workspace.id === navigation.lastWorkspaceId(),
        );
        if (last) openWorkspace(last);
        else setNotice({ text: "No previous workspace" });
        break;
      }
      case "workspace.cycle": {
        const count = sidebarOrder.length;
        const index = sidebarOrder.findIndex(
          (workspace) => workspace.id === activeWorkspace,
        );
        const workspace =
          sidebarOrder[
            index < 0
              ? action.delta > 0
                ? 0
                : count - 1
              : (index + action.delta + count) % count
          ];
        if (workspace) openWorkspace(workspace);
        break;
      }
      case "attention.next": {
        const agent = nextAttention(
          waiting.map((entry) => entry.agent),
          focusedAgentId,
        );
        if (agent) open(agent);
        break;
      }
      case "workspace.toggleRead": {
        const kind = selectedWorkspace
          ? readActionFor(selectedWorkspace)?.kind
          : undefined;
        if (selectedWorkspace && kind) markWorkspace(selectedWorkspace, kind);
        break;
      }
      case "workspace.togglePin":
        if (selectedWorkspace) togglePin(selectedWorkspace);
        break;
      case "workspace.labels":
        if (mode.kind !== "palette" && selectedWorkspace)
          openLabels(selectedWorkspace);
        break;
      case "sidebar.toggleGrouping":
        setGrouping((value) => (value === "project" ? "status" : "project"));
        break;
      case "help":
        setHelp((v) => !v);
        break;
      case "sidebar.toggle":
        // In main view the others list stands in for the sidebar; only stacked has room for it.
        if (mainOn && view.arrangement === "side")
          setNotice({
            text: `The Others list shows when main view is stacked (${shortcut({ type: "main.arrange" }) ?? "Command Center"})`,
          });
        else if (mainOn)
          showMainView({ ...view, listShown: !view.listShown }, null);
        else setSidebarVisible((v) => !v);
        setFocus({ pane: "timeline" });
        break;
      case "main.arrange":
        if (!mainOn) {
          setNotice({
            text: `Main view is off (${shortcut({ type: "main.toggle" }) ?? "Toggle main view"})`,
          });
          break;
        }
        showMainView(
          { ...view, arrangement: nextArrangement(view.arrangement) },
          null,
        );
        // Side by side has no list to keep focus on.
        if (focus.pane === "list") setFocus({ pane: "timeline" });
        break;
      case "main.toggle": {
        if (!mainWorkspaceId) break;
        const next = toggleMainView(view, tabs, new Set(pending.ids()));
        if (next.on) {
          parkedLayout.current = layout;
          // What you were looking at stays on screen: as main, or as the selected other.
          const onScreen = tabs.find((tab) => tab.key === tabKey);
          const keep =
            onScreen && onScreen.key !== `agent:${next.mainAgentId}`
              ? onScreen.key
              : null;
          showMainView(
            keep ? { ...next, other: keep } : next,
            keep ? OTHER_PANE : MAIN_PANE,
          );
        } else {
          setMainViews((previous) =>
            new Map(previous).set(mainWorkspaceId, next),
          );
          setLayout(leaveMainLayout(layout, parkedLayout.current));
          parkedLayout.current = null;
        }
        setFocus({ pane: "timeline" });
        break;
      }
      case "focus.toggleSidebar":
        if (mainOn) {
          // Stacked, this is the list; side by side there is none, so it is the other pane.
          if (view.arrangement === "side")
            focusMainRegion(mainRegion === "main" ? "other" : "main");
          else if (focus.pane === "list") setFocus({ pane: "timeline" });
          else focusMainRegion("list");
          break;
        }
        setSidebarVisible(true);
        setFocus(
          focus.pane === "list" ? { pane: "timeline" } : { pane: "list" },
        );
        break;
      case "main.promote":
        promoteTab(
          mainOn && focus.pane === "list"
            ? others.find((tab) => tab.key === view.other)
            : tabs.find((tab) => tab.key === tabKey),
        );
        break;
      case "insert":
        if (timeline || focusedTerminalId) setFocus({ pane: "prompt" });
        break;
      case "history.open":
        if (!history || mode.kind === "palette") break;
        manager.close();
        setHelp(false);
        setPaletteStep(sessionHistoryStep(historyContext(history)));
        returnMode.current = paletteReturnMode(mode);
        setMode({ kind: "palette" });
        break;
      case "terminals.open":
        if (mode.kind === "palette") break;
        if (!visibleTerminals.length) {
          setNotice({ text: "No open terminals" });
          break;
        }
        manager.close();
        setHelp(false);
        setPaletteStep(openTerminalsStep(openTerminalsContext()));
        returnMode.current = paletteReturnMode(mode);
        setMode({ kind: "palette" });
        break;
      case "workspace.undoArchive":
        void manager.undoArchive();
        break;
      case "agent.unarchive":
        if (focusedArchived) unarchive(focusedArchived);
        break;
      case "prompts.open": {
        if (mode.kind === "palette" || !timeline || !focusedAgent) break;
        const focusedPane = all.find((pane) => pane.id === layout.focusedId);
        if (focusedPane && providerView(focusedPane)) {
          setNotice({ text: "Open the parent agent to browse its prompts" });
          break;
        }
        const step = promptJumpStep({
          agent: focusedAgent,
          store: timeline,
          goto: gotoPrompt,
        });
        if (!step) {
          setNotice({ text: "Update the Paseo daemon to browse prompts" });
          break;
        }
        manager.close();
        setHelp(false);
        setPaletteStep(step);
        returnMode.current = paletteReturnMode(mode);
        setMode({ kind: "palette" });
        break;
      }
      case "agent.clear": {
        if (mode.kind === "palette" || !timeline) break;
        const focusedPane = all.find((pane) => pane.id === layout.focusedId);
        if (focusedPane && providerView(focusedPane)) {
          setNotice({ text: "Open the parent agent to clear its session" });
          break;
        }
        const agentId = focusedId;
        if (!agentId || !commandPort) {
          setNotice({ text: "This agent has no /clear command" });
          break;
        }
        const openClear = (step: CommandStep) => {
          manager.close();
          setHelp(false);
          setPaletteStep(step);
          returnMode.current = paletteReturnMode(mode);
          setMode({ kind: "palette" });
        };
        if (clearStep) openClear(clearStep);
        else
          commandPort.commands({ kind: "agent", agentId }).then(
            (list) => {
              if (canClear(list)) openClear(clearStepFor(agentId, timeline));
              else setNotice({ text: "This agent has no /clear command" });
            },
            (error: unknown) =>
              setNotice({
                text: `Could not list commands: ${error instanceof Error ? error.message : String(error)}`,
              }),
          );
        break;
      }
      case "queue.edit":
      case "prompt.pasteImage":
        if (!timeline) break;
        // What it adds lands in the prompt, so editing continues there.
        if (mode.kind === "palette") returnMode.current = { kind: "insert" };
        else setMode({ kind: "insert" });
        setFocus({ pane: "prompt" });
        controls.current.get(layout.focusedId)?.act(action);
        break;
      case "normal":
        setFocus({ pane: "timeline" });
        break;
      // The list actions move the sidebar cursor, or in main view the others list's selection.
      case "list.move":
        if (mainOn) showMainView(moveOther(view, tabs, action.delta), null);
        else navigation.moveCursor(sidebarOrder, action.delta);
        break;
      case "list.edge": {
        if (mainOn) {
          const span = others.length;
          showMainView(
            moveOther(view, tabs, action.edge === "top" ? -span : span),
            null,
          );
          break;
        }
        const next =
          action.edge === "top" ? sidebarOrder[0] : sidebarOrder.at(-1);
        if (next) navigation.cursor(next.id);
        break;
      }
      case "list.half":
        if (mainOn)
          showMainView(
            moveOther(
              view,
              tabs,
              action.dir *
                Math.max(1, Math.floor((mainRects?.list?.height ?? 0) / 2)),
            ),
            null,
          );
        else
          navigation.moveCursor(
            sidebarOrder,
            action.dir * Math.max(1, Math.floor(height / 2)),
          );
        break;
      case "list.open": {
        if (mainOn) {
          const row = others.find((tab) => tab.key === view.other);
          if (row) openTab(row);
        } else if (selectedWorkspace) openWorkspace(selectedWorkspace);
        break;
      }
      case "pane.split":
        splitFocused(action.direction);
        break;
      case "pane.close":
        closeSplit(layout.focusedId);
        break;
      case "pane.splitTerminal":
        setHelp(false);
        splitAndRun(() => manager.createTerminalTab());
        break;
      case "pane.splitEditor":
        setHelp(false);
        splitAndRun(() => manager.openEditor(editor, visibleTerminals));
        break;
      case "pane.splitDiff":
        setHelp(false);
        splitAndRun(() => manager.openDiffTool(diffTool, visibleTerminals));
        break;
      case "pane.next": {
        if (mainOn) {
          focusMainRegion(cycleMainFocus(mainRegion, listVisible(view)));
          break;
        }
        const move = cycleFocus(
          focus.pane === "list" ? "sidebar" : "pane",
          layout,
          sidebarVisible,
        );
        if (move.target === "sidebar") setFocus({ pane: "list" });
        else {
          setLayout(move.layout);
          setFocus({ pane: "timeline" });
        }
        break;
      }
      case "pane.focus": {
        if (mainOn) {
          focusMainRegion(
            moveMainFocus(mainRegion, action.direction, view.arrangement),
          );
          break;
        }
        const move = moveFocus(
          focus.pane === "list" ? "sidebar" : "pane",
          layout,
          action.direction,
          rects,
        );
        if (move.target === "sidebar") {
          setSidebarVisible(true);
          setFocus({ pane: "list" });
        } else {
          setLayout(move.layout);
          setFocus({ pane: "timeline" });
        }
        break;
      }
      case "pane.select":
        setLayout((l) => focusIndex(l, action.index));
        setNumbers(false);
        setFocus({ pane: "timeline" });
        break;
      case "pane.zoom":
        setLayout(toggleZoom);
        // Zoom hides main view's list, so focus goes to the zoomed pane.
        if (mainOn && focus.pane === "list") setFocus({ pane: "timeline" });
        break;
      case "subagents.open":
        if (current && subagentsFor(current)) openSubagents(0, current.id);
        break;
      case "backgroundWork.open": {
        const agentId = current ? paneAgentId(current) : null;
        const agent = agentId
          ? flat.find((candidate) => candidate.id === agentId)
          : undefined;
        if (
          current &&
          agent &&
          backgroundWorkPill(
            backgroundWorkStates.get(agent.id),
            agent.backgroundWork,
          )
        ) {
          openBackgroundWork(0, current.id, agent.id);
        }
        break;
      }
      case "heartbeats.open": {
        const agentId = current ? paneAgentId(current) : null;
        if (
          current &&
          agentId &&
          selectAgentHeartbeats(heartbeatsState.items, agentId).length > 0
        ) {
          openHeartbeats(0, current.id, agentId);
        }
        break;
      }
      case "pane.numbers":
        setNumbers(true);
        break;
      default:
        controls.current.get(layout.focusedId)?.act(action);
    }
  }
  const workspaceTargets = workspaces.map((workspace) => ({
    key: workspace.id,
    cwd: workspace.workspaceDirectory ?? workspace.projectRootPath,
    label: workspace.title || workspace.name,
  }));
  const focusedWorkspaceId =
    activeWorkspaceId ??
    flat.find((agent) => agent.id === focusedAgentId)?.workspaceId ??
    visibleTerminals.find((terminal) => terminal.id === focusedTerminalId)
      ?.workspaceId;
  const createAgent: CreateDeps | undefined =
    catalog && management
      ? {
          thinkingPreference,
          providers: () => catalog.providers(),
          models: (provider) => catalog.models(provider),
          modes: (provider) => catalog.modes(provider),
          onProvidersChange: (listener) => catalog.onProvidersChange(listener),
          profiles: async () => catalog.profiles?.() ?? [],
          async create(workspaceId, input) {
            const workspace = workspaces.find(
              (candidate) => candidate.id === workspaceId,
            );
            if (!workspace) throw Error("That workspace no longer exists");
            return management.createAgent(workspace, input);
          },
          workspaces: workspaceTargets,
          defaultWorkspace:
            workspaceTargets.find(
              (workspace) => workspace.key === focusedWorkspaceId,
            ) ?? null,
          opened(agent) {
            pending.add(agent.id, Date.now());
            open(agent);
          },
          failed(message) {
            setCreateError({ message });
          },
        }
      : undefined;
  const focusedAgent = viewable.find((a) => a.id === focusedAgentId);
  const focusedArchived =
    focusedAgent?.archivedAt != null ? focusedAgent : undefined;
  const [clearable, setClearable] = useState<ReadonlySet<string>>(new Set());
  const [clearedUsage, setClearedUsage] = useState<
    ReadonlyMap<string, ClearedUsage>
  >(new Map());
  const focusedId = focusedAgent?.id;
  const focusedProvider = focusedAgent?.provider;
  const commandPort = useMemo(
    () => (completions ? cachedCommands(completions) : undefined),
    [completions],
  );
  const usedTokens = focusedAgent?.lastUsage?.contextWindowUsedTokens;
  useEffect(() => {
    if (!commandPort || !focusedId || !focusedProvider) return;
    let live = true;
    const source = { kind: "agent", agentId: focusedId } as const;
    commandPort.opened?.(source);
    commandPort.commands(source).then(
      (list) => {
        if (live)
          setClearable((previous) => {
            const next = new Set(previous);
            if (canClear(list)) next.add(focusedId);
            else next.delete(focusedId);
            return next;
          });
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [commandPort, focusedId, focusedProvider]);
  const focusedClearedUsage = focusedId
    ? clearedUsage.get(focusedId)
    : undefined;
  useEffect(() => {
    if (
      focusedId &&
      focusedClearedUsage &&
      focusedClearedUsage.usedTokens !== usedTokens
    )
      setClearedUsage((previous) => {
        const next = new Map(previous);
        next.delete(focusedId);
        return next;
      });
  }, [focusedId, focusedClearedUsage, usedTokens]);
  function clearStepFor(agentId: string, store: TimelineStore) {
    return clearSessionStep(store, () =>
      setClearedUsage((previous) =>
        new Map(previous).set(agentId, { usedTokens }),
      ),
    );
  }
  const clearStep =
    focusedId && timeline && clearable.has(focusedId)
      ? clearStepFor(focusedId, timeline)
      : undefined;
  function viewOnly() {
    returnMode.current = { kind: "normal", pending: "" };
    setMode({ kind: "normal", pending: "" });
    setFocus({ pane: "timeline" });
    setNotice({ text: "This agent is archived; press u to unarchive" });
  }
  /** Scrolls the focused pane to a prompt of the prompt index `epoch`. */
  function gotoPrompt(epoch: string, seq: number) {
    controls.current
      .get(layout.focusedId)
      ?.act({ type: "timeline.goto", epoch, seq });
  }
  /** A rewind finishes later: read what is focused then, not when it started. */
  const focusedPane = useRef({ paneId: layout.focusedId, agentId: focusedId });
  focusedPane.current = { paneId: layout.focusedId, agentId: focusedId };
  function restorePrompt(agentId: string, text: string) {
    const { paneId, agentId: shown } = focusedPane.current;
    const restore =
      shown === agentId
        ? controls.current.get(paneId)?.restoreDraft
        : undefined;
    if (!restore) {
      setNotice({
        text: "Rewound, but the agent is no longer focused so its prompt was not restored",
      });
      return;
    }
    restore(text);
    returnMode.current = { kind: "insert" };
    setFocus({ pane: "prompt" });
    setMode((current) =>
      current.kind === "palette" ? current : { kind: "insert" },
    );
  }
  function historyContext(source: SessionHistory): SessionHistoryContext {
    return { history: source, now: Date.now, open: openFromHistory };
  }
  const chatFiles =
    verifier && focusedAgent && timeline
      ? {
          list: () =>
            fileResolver(
              timelineLinks(
                toBlocks(timeline.getSnapshot().rows),
                focusedAgent.cwd,
              ),
              focusedAgent.cwd,
              (path) => verifier.status(path) === "file",
            ).files(),
          open: (link: FileLink) => openFile(focusedAgent.id, link),
        }
      : undefined;
  function openLabels(workspace: WorkspaceRow) {
    const step = workspaceLabelsStep({
      ...labelContext(),
      workspaceId: workspace.id,
    });
    manager.close();
    if (typeof step === "string") {
      setNotice({ text: step });
      return;
    }
    setHelp(false);
    setPaletteStep(step);
    returnMode.current = paletteReturnMode(mode);
    setMode({ kind: "palette" });
  }
  function labelContext(): LabelCommandContext {
    return {
      labels,
      filter: filterMemory,
      workspace: selectedWorkspace,
      row: (id) =>
        directory.getSnapshot().workspaces.find((row) => row.id === id),
      subscribeRows: directory.subscribe,
      report: (text) => setNotice({ text }),
    };
  }
  /** The open list outlives this render, so it reads the directory and opens through refs. */
  const terminalTabs = useRef({ isTerminalTab, openTab, splitTab });
  terminalTabs.current = { isTerminalTab, openTab, splitTab };
  function openTerminalsContext(): OpenTerminalsContext {
    return {
      terminals: () =>
        directory
          .getSnapshot()
          .terminals.filter(terminalTabs.current.isTerminalTab),
      workspace(id) {
        const { workspaces, projects, hosts } = directory.getSnapshot();
        const row = workspaces.find((workspace) => workspace.id === id);
        if (!row) return null;
        const project = projects.find(
          ({ projectId }) => projectId === row.projectId,
        );
        const host = hosts?.labels.get(id);
        return {
          name: row.title || row.name,
          place: [
            ...(project
              ? [project.projectCustomName || project.projectDisplayName]
              : row.projectId === null
                ? ["No project"]
                : []),
            ...(host ? [host] : []),
          ],
        };
      },
      editors: [editor, fileEditor],
      subscribe: directory.subscribe,
      open(tab) {
        // Closing the Command Center restores this mode: keys reach the app, not the terminal.
        returnMode.current = { kind: "normal", pending: "" };
        terminalTabs.current.openTab(tab);
      },
      openInSplit(tab) {
        returnMode.current = { kind: "normal", pending: "" };
        terminalTabs.current.splitTab(tab, "right");
      },
    };
  }
  /** A script's terminal, which the directory may not list yet. */
  async function openScriptTerminal(id: string) {
    const listed = () =>
      directory.getSnapshot().terminals.find((terminal) => terminal.id === id);
    try {
      if (!listed()) await refresh?.();
      const terminal = listed();
      if (!terminal) throw Error("The script's terminal has ended");
      openTerminalsContext().open({
        kind: "terminal",
        key: `terminal:${id}`,
        terminal,
      });
    } catch (error) {
      reportFailure(error);
    }
  }
  /** Scripts and setup log of the open workspace. */
  function workspaceItems(): CommandItem[] {
    const workspace = workspaces.find((row) => row.id === activeWorkspaceId);
    if (!workspace) return [];
    const { id } = workspace;
    const name = workspace.title || workspace.name;
    const notify = (text: string) => setNotice({ text });
    const focusedTab = managementInputs.tab;
    return [
      ...(focusedTab
        ? [
            {
              id: "close-other-tabs",
              group: "Actions" as const,
              title: "Close other tabs",
              subtitle: `Keep ${tabName(focusedTab)}`,
              keywords: ["close", "archive", "others", "tabs"],
              run(): undefined {
                manager.closeOtherTabs(focusedTab);
              },
            },
          ]
        : []),
      ...(workspaceScripts
        ? [
            workspaceScriptsCommand({
              workspace: { id, name },
              scripts: workspaceScripts,
              terminalOpen: (terminalId) =>
                directory
                  .getSnapshot()
                  .terminals.some((terminal) => terminal.id === terminalId),
              openTerminal: (terminalId) => void openScriptTerminal(terminalId),
              openUrl: (url) => openLink(id, { kind: "url", raw: url, url }),
              copy,
              notify,
            }),
          ]
        : []),
      ...(workspaceSetup &&
      (workspace.setupStatus != null || !workspaceSetup.supported(id))
        ? [
            workspaceSetupCommand({
              workspace: {
                id,
                name,
                directory:
                  workspace.workspaceDirectory ?? workspace.projectRootPath,
              },
              setup: workspaceSetup,
              columns: () => paletteColumns(renderer.width),
              notify,
            }),
          ]
        : []),
    ];
  }
  function manageCommands(): ManageCommands {
    return {
      workspace:
        workspaces.find((workspace) => workspace.id === activeWorkspaceId) ??
        null,
      hosts: hosts !== undefined,
      archiveWorkspace: (workspace) => manager.archiveWorkspace(workspace),
      undoableArchive: manager.undoableArchive(),
      undoArchive: () => void manager.undoArchive(),
      transferWorkspace: (workspace) => manager.transferWorkspace(workspace),
      addProject: () => manager.addProject(),
      listProjects: () => manager.listProjects(),
      removeProject: () => manager.removeProject(),
      listHosts: () => manager.listHosts(),
      addHost: () => manager.addHost(),
      forkWorkspace: (seed) => manager.seededWorkspaceStep(seed),
    };
  }
  function workspacePaths() {
    const workspace = workspaces.find(
      (candidate) => candidate.id === activeWorkspaceId,
    );
    return {
      workspace: workspace
        ? (workspace.workspaceDirectory ?? workspace.projectRootPath)
        : null,
      file: focusedTerminalId
        ? (editorFiles.current.get(`terminal:${focusedTerminalId}`) ?? null)
        : null,
      copy,
    };
  }
  function reportFailure(error: unknown) {
    setNotice({ text: error instanceof Error ? error.message : String(error) });
  }
  function readActionFor(workspace: WorkspaceRow) {
    return workspaceRead
      ? readAction(
          buckets.get(workspace.id) ?? "done",
          workspaceRead.canMarkUnread(workspace.id),
        )
      : null;
  }
  function markWorkspace(workspace: WorkspaceRow, kind: ReadAction["kind"]) {
    if (!workspaceRead) return;
    if (kind === "read") {
      setBucketHold(releaseHold(currentHold, [workspace.id]));
      workspaceRead.markRead([workspace.id]).catch(reportFailure);
      return;
    }
    if (viewedAgent?.workspaceId === workspace.id) attention.hold(viewedAgent);
    workspaceRead.markUnread(workspace.id).then(
      () => attention.settle(),
      (error: unknown) => {
        attention.release();
        reportFailure(error);
      },
    );
  }
  function setPinned(workspace: WorkspaceRow, pinned: boolean) {
    if (!workspacePins?.canPin(workspace.id)) {
      setNotice({ text: PINS_UNSUPPORTED });
      return;
    }
    workspacePins.setPinned(workspace.id, pinned).then(() => {
      const change = pinned
        ? null
        : unpinnedOrder(orderMemory.getSnapshot(), workspace.id);
      if (change) orderMemory.apply(change);
    }, reportFailure);
  }
  function togglePin(workspace: WorkspaceRow) {
    setPinned(workspace, workspace.pinnedAt == null);
  }
  function markAllRead() {
    const ids = unreadWorkspaceIds(buckets);
    if (workspaceRead && ids.length) {
      setBucketHold(releaseHold(currentHold, ids));
      workspaceRead.markRead(ids).catch(reportFailure);
    }
  }
  const refreshAllProviders = refreshProviders
    ? () => {
        setNotice({ text: "Refreshing providers…" });
        refreshProviders().then(
          () => setNotice({ text: "Providers refreshed" }),
          (error: unknown) =>
            setNotice({
              text: `Refresh providers failed: ${error instanceof Error ? error.message : String(error)}`,
            }),
        );
      }
    : undefined;
  async function submitReview(agent: PaseoAgent) {
    const result = await submitPrompt(timelines, queues, agent, REVIEW_PROMPT);
    const name = agentName(agent);
    setNotice({
      text:
        result.kind === "failed"
          ? `Could not send the review to ${name}: ${result.message}`
          : `Review ${result.kind} ${result.kind === "sent" ? "to" : "for"} ${name}`,
    });
  }
  /** Sends the selected workspace's Hunk review; returns a step when the user must pick the agent. */
  function sendReview(): CommandStep | undefined {
    if (!usesHunk(diffTool)) {
      setNotice({ text: "Set diffTool to hunk in the config to send reviews" });
      return;
    }
    if (!selectedWorkspace) return;
    const { id } = selectedWorkspace;
    if (!diffToolTab(id, visibleTerminals, diffTool)) {
      setNotice({
        text: `Open Hunk with ${shortcut({ type: "diff.open" }) ?? "Open changes"} first`,
      });
      return;
    }
    const main = mainViews.get(id);
    const target = reviewTarget(id, flat, main?.on ? main.mainAgentId : null);
    switch (target.kind) {
      case "agent":
        void submitReview(target.agent);
        return;
      case "none":
        setNotice({ text: "No agent in this workspace" });
        return;
      case "choose":
        return {
          kind: "choice",
          title: "Send Hunk review to",
          items: () =>
            target.agents.map((agent) => ({
              id: `review:${agent.id}`,
              group: "Agents",
              title: agentName(agent),
              subtitle: `${agent.provider} · ${agent.status}`,
              run(): undefined {
                void submitReview(agent);
              },
            })),
        };
    }
  }
  /** The subagent whose chat the focused pane shows: a provider's, or a Paseo child agent. */
  function openSubagent(): SubagentEntry | null {
    const descriptor = current ? providerView(current) : null;
    if (descriptor) return { kind: "provider", descriptor };
    return focusedAgent && !focusedArchived && parentAgentId(focusedAgent)
      ? { kind: "paseo", agent: focusedAgent }
      : null;
  }
  function agentToolsContext(tools: AgentTools): AgentToolsContext {
    const turn = timeline?.getSnapshot().turn.kind;
    return {
      tools,
      agent: focusedArchived ? undefined : focusedAgent,
      running:
        focusedAgent?.status === "running" ||
        turn === "running" ||
        turn === "stopping",
      queued: focusedAgent
        ? queues.forAgent(focusedAgent.id).getSnapshot().items.length
        : 0,
      workspace:
        workspaceTargets.find(({ key }) => key === focusedWorkspaceId) ?? null,
      subagents: current ? subagentsFor(current) : null,
      openSubagent: openSubagent(),
      now: Date.now,
      run(message, work, failed) {
        if (manager.getSnapshot().operation.kind === "running") {
          setNotice({ text: "Wait for the current operation to finish" });
          failed?.();
        } else
          manager.run(message, async () => {
            try {
              const text = await work();
              setNotice({ text });
            } catch (error) {
              failed?.();
              throw error;
            }
          });
      },
      keepText: (agentId, text) =>
        drafts.change(agentId, (draft, measure) =>
          withAppended(draft, text, measure),
        ),
      recover(agentId) {
        timelines.rebind((agent) => agent.id === agentId);
        commandPort?.opened?.({ kind: "agent", agentId });
      },
      async opened(agent) {
        reopenAgentTab(agent.id);
        await refresh?.();
        managementContext.current.opened({
          tab: { kind: "agent", key: `agent:${agent.id}`, agent },
        });
      },
    };
  }
  /** The builtin Command Center source's view of this render. */
  function builtinContext() {
    return {
      agentTools: agentTools && agentToolsContext(agentTools),
      version: versions ? { versions, hosts: hostHealth } : undefined,
      files: chatFiles,
      createAgent,
      groups,
      waiting,
      workspaces,
      focusedAgent,
      focusedStore: timeline,
      queued: focusedAgent
        ? queues.forAgent(focusedAgent.id).getSnapshot().items.length
        : 0,
      models: catalog?.models,
      prefixLabel: prefixLabel(prefix),
      bindings,
      schedules:
        schedules &&
        scheduleDeps(schedules.hosts(), {
          notify: (text) => setNotice({ text }),
          agents: flat,
          focusedAgent,
          open,
          createAgent,
        }),
      usage,
      usageConfig,
      unavailable: startupUnavailable,
      paths: workspacePaths(),
      manage: manageCommands(),
      labels: labelContext(),
      workspaceItems: workspaceItems(),
      read: workspaceRead && {
        workspace: selectedWorkspace,
        action: selectedWorkspace ? readActionFor(selectedWorkspace) : null,
        unread: unreadWorkspaceIds(buckets).length,
        mark: markWorkspace,
        markAll: markAllRead,
      },
      pins: workspacePins && {
        workspace: selectedWorkspace,
        canPin: (id: string) => workspacePins.canPin(id),
        toggle: togglePin,
      },
      history: history && historyContext(history),
      openTerminals: openTerminalsContext(),
      clear: clearStep,
      clearedUsage: focusedClearedUsage,
      unarchive() {
        if (focusedArchived) unarchive(focusedArchived);
      },
      goto: gotoPrompt,
      restorePrompt,
      ...(usesHunk(diffTool) ? { sendReview } : {}),
      refreshProviders: refreshAllProviders,
      attach:
        focusedAgent && timeline
          ? {
              attachments: attachments.forAgent(focusedAgent.id),
              cwd: focusedAgent.cwd,
              base: process.cwd(),
              home: homedir(),
              notify: (text: string) => setNotice({ text }),
              prompt() {
                returnMode.current = { kind: "insert" };
                setFocus({ pane: "prompt" });
              },
            }
          : undefined,
      open,
      changeLayout(change: (layout: Layout) => Layout) {
        if (mainOn) refuseMainViewLayoutChange();
        else setLayout(change);
      },
      workspace(workspace: WorkspaceRow) {
        setSidebarVisible(true);
        openWorkspace(workspace);
      },
      act,
    };
  }
  const builtin = builtinContext();
  const sourceContext = useRef(builtin);
  sourceContext.current = builtin;
  useEffect(
    () =>
      registry.register({
        id: "builtin",
        items: () => builtinSource(sourceContext.current).items(),
      }),
    [registry],
  );
  /** Help, the file preview or a management overlay holds input; panes stay rendered but inactive. */
  const blocked =
    help || preview !== null || managementState.overlay.kind !== "closed";
  /** The prompt editor in the focused pane, when it shows its agent's own chat. */
  const focusedPaneEditor =
    focusedAgentId && current && !providerView(current)
      ? (paneEditors.get(focusedAgentId) ?? null)
      : null;
  const terminalInput =
    (focusedTerminalId !== null || focusedPaneEditor !== null) &&
    focus.pane === "prompt" &&
    mode.kind === "insert" &&
    !blocked;
  const overlayOpen = blocked || mode.kind === "palette";
  useKeyboard((event) => {
    if (terminalInput) {
      if (event.ctrl && event.name === "]") {
        event.preventDefault();
        event.stopPropagation();
        setMode({ kind: "normal", pending: "" });
        setFocus({ pane: "timeline" });
        return;
      }
      const action = terminalInputAction(event, bindings);
      if (action) {
        event.preventDefault();
        event.stopPropagation();
        act(action);
      }
      return;
    }
    if (router.route(event)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (
      managementState.overlay.kind === "confirm-close" ||
      managementState.overlay.kind === "confirm-archive" ||
      managementState.overlay.kind === "message"
    )
      return;
    const always = globalAction(event, bindings);
    if (always) {
      event.preventDefault();
      event.stopPropagation();
      // Whatever the shortcut opens takes the keyboard from the preview.
      setPreview(null);
      act(always);
      return;
    }
    if (
      focus.pane === "permission" &&
      !help &&
      preview === null &&
      subagentPopup === null &&
      backgroundWorkPopup === null &&
      heartbeatsPopup === null &&
      managementState.overlay.kind === "closed" &&
      mode.kind !== "palette"
    ) {
      const chord = promptChordAction(event, bindings);
      if (chord) {
        event.preventDefault();
        event.stopPropagation();
        act(chord);
        return;
      }
    }
    if (event.ctrl && event.name === "c") {
      event.preventDefault();
      event.stopPropagation();
      if (managementState.overlay.kind === "wizard") {
        manager.close();
        setMode({ kind: "normal", pending: "" });
        return;
      }
      const result = interruptMode(mode);
      setMode(result.mode);
      if (result.action) act(result.action);
      return;
    }
  });
  /**
   * Ctrl-G: edits the prompt in the file editor, in a terminal on the agent's host that
   * fills the agent's pane and no more. Resolves with the edited prompt when the editor exits.
   */
  function editPromptInPane(agent: PaseoAgent) {
    return async (text: string): Promise<string> => {
      const workspace = workspaces.find(
        (candidate) => candidate.id === agent.workspaceId,
      );
      if (!management || !workspace) return text;
      const name = promptFileName(crypto.randomUUID());
      try {
        // Proves the edited prompt can be read back before anything is typed into an editor.
        await management.readHostFile(workspace, PROMPT_DIR, name);
        const terminal = await management.openFile(
          workspace,
          promptEditorTerminal(fileEditor, `${PROMPT_DIR}/${name}`, text),
        );
        return await new Promise<string>((resolve) => {
          promptEdits.current.set(terminal.id, {
            agentId: agent.id,
            workspace,
            name,
            original: text,
            resolve,
          });
          setPaneEditors((previous) =>
            new Map(previous).set(agent.id, terminal.id),
          );
          setFocus({ pane: "prompt" });
          setMode({ kind: "insert" });
        });
      } catch (error) {
        setNotice({
          text: error instanceof Error ? error.message : String(error),
        });
        return text;
      }
    };
  }
  /** The editor exited: the saved file becomes the prompt, and the file goes. */
  async function finishPromptEdit(terminalId: string) {
    const edit = promptEdits.current.get(terminalId);
    if (!edit) return;
    promptEdits.current.delete(terminalId);
    setClosedTabs(
      (previous) => new Set([...previous, `terminal:${terminalId}`]),
    );
    setPaneEditors((previous) => {
      const next = new Map(previous);
      next.delete(edit.agentId);
      return next;
    });
    let saved: string | null = null;
    try {
      saved =
        (await management?.readHostFile(
          edit.workspace,
          PROMPT_DIR,
          edit.name,
        )) ?? null;
      if (saved !== null)
        await management?.removeHostFile(edit.workspace, PROMPT_DIR, edit.name);
    } catch (error) {
      setNotice({
        text: error instanceof Error ? error.message : String(error),
      });
    }
    edit.resolve(editedPrompt(edit.original, saved));
  }
  /** The prompt editor filling an agent's pane; null when the agent has none open. */
  function promptEditorBody(
    agentId: string,
    active: boolean,
    focusPane: () => void,
  ) {
    const terminalId = paneEditors.get(agentId);
    if (!terminalId || !terminals || !terminalStream) return null;
    return (
      <TerminalPane
        key={terminalId}
        terminal={terminals.ref(terminalId)}
        stream={terminalStream}
        paneFocused={active}
        onFocus={focusPane}
        onExit={() => void finishPromptEdit(terminalId)}
        focused={
          active &&
          !overlayOpen &&
          focus.pane === "prompt" &&
          mode.kind === "insert"
        }
      />
    );
  }
  /** A terminal pane's body; `active` when the pane has focus. */
  function terminalBody(
    paneId: string,
    termId: string,
    terminal: PaseoTerminal | undefined,
    focusedPane: boolean,
    active: boolean,
    focusPane: () => void,
  ) {
    if (!terminals || !terminalStream) return null;
    if (hostOffline(terminal?.workspaceId ?? activeWorkspaceId))
      return <text fg={foregroundProp(theme.muted)}>{HOST_OFFLINE}</text>;
    const handle = terminals.ref(termId);
    return (
      <TerminalPane
        key={termId}
        terminal={handle}
        stream={terminalStream}
        surfaceId={
          focusedPane ? "terminal-surface" : `terminal-surface:${paneId}`
        }
        paneFocused={active}
        onFocus={() => {
          if (mainOn) focusMainRegion("other");
          else {
            if (!focusedPane) {
              focusPane();
              setFocus({ pane: "timeline" });
            } else if (focus.pane === "list") setFocus({ pane: "timeline" });
          }
        }}
        onExit={() => {
          // Close now; the daemon's terminal list drops it a moment later.
          const key = `terminal:${termId}`;
          setClosedTabs((previous) => new Set([...previous, key]));
          void refresh?.();
        }}
        focused={
          active &&
          !overlayOpen &&
          focus.pane === "prompt" &&
          mode.kind === "insert"
        }
      />
    );
  }
  useKeymap(
    numbers ? { kind: "prefix" } : mode,
    keyContext,
    setMode,
    act,
    !terminalInput &&
      !help &&
      preview === null &&
      subagentPopup === null &&
      backgroundWorkPopup === null &&
      heartbeatsPopup === null &&
      managementState.overlay.kind === "closed" &&
      mode.kind !== "palette" &&
      focus.pane !== "permission",
    prefix,
    bindings,
  );
  return (
    <FileLinksContext value={fileLinks}>
      <ImageCacheContext value={images}>
        <KeyRouterContext value={router}>
          <box
            flexDirection="column"
            width={width}
            height={height}
            backgroundColor={
              theme.fg ? undefined : backgroundProp(theme.codeBg)
            }
          >
            <box flexDirection="row" flexGrow={1} minHeight={0}>
              {sidebarShown ? (
                <Sidebar
                  width={sidebarWidth}
                  focused={focus.pane === "list" && !overlayOpen}
                  onResize={setRequestedWidth}
                  sections={sections}
                  labels={(workspace) =>
                    labelChips(workspace, labelState.host(workspace.id))
                  }
                  pending={
                    new Map(
                      workspaces.map((workspace) => [
                        workspace.id,
                        liveAgents
                          .filter((agent) => agent.workspaceId === workspace.id)
                          .reduce(
                            (sum, agent) =>
                              sum + agent.pendingPermissions.length,
                            0,
                          ),
                      ]),
                    )
                  }
                  indicators={
                    new Map(
                      workspaces.map((workspace) => [
                        workspace.id,
                        groupIndicator(
                          flat.filter(
                            (agent) =>
                              agent.workspaceId === workspace.id &&
                              agent.archivedAt == null,
                          ),
                          acknowledged,
                          runningSubagents,
                        ),
                      ]),
                    )
                  }
                  selectedId={selectedWorkspace?.id ?? null}
                  openId={activeWorkspaceId}
                  onSelect={openWorkspace}
                  onCreate={(project) =>
                    project
                      ? manager.createWorkspace(project)
                      : manager.createProjectlessWorkspace()
                  }
                  onContext={(workspace, x, y) =>
                    manager.menu({ kind: "workspace", workspace }, x, y)
                  }
                  {...(directoryState.hosts
                    ? { hosts: directoryState.hosts.labels }
                    : {})}
                  {...(directoryState.offline
                    ? { offline: directoryState.offline }
                    : {})}
                  positions={
                    hinting
                      ? new Map(
                          sidebarOrder
                            .slice(0, 9)
                            .map((workspace, index) => [
                              workspace.id,
                              index + 1,
                            ]),
                        )
                      : undefined
                  }
                />
              ) : null}
              <box
                width={area.width}
                height={area.height}
                flexDirection="column"
              >
                {mainRects?.list && !layout.zoomedId ? (
                  <OthersList
                    rect={mainRects.list}
                    tabs={others}
                    indicators={tabIndicators}
                    selected={view.other}
                    focused={focus.pane === "list" && !overlayOpen}
                    onSelect={(tab) => {
                      showMainView({ ...view, other: tab.key }, null);
                      setFocus({ pane: "list" });
                    }}
                    onContext={(tab, x, y) =>
                      manager.menu({ kind: "tab", tab }, x, y)
                    }
                  />
                ) : null}
                {mainRects && !layout.zoomedId
                  ? (["main", "list"] as const).map((handle) => {
                      const rect = mainRects.handles[handle];
                      return rect ? (
                        <box
                          key={handle}
                          id={
                            handle === "main"
                              ? "main-view-divider"
                              : "others-list-divider"
                          }
                          position="absolute"
                          zIndex={1}
                          left={rect.x}
                          top={rect.y}
                          width={rect.width}
                          height={rect.height}
                          onMouseDown={(event) => {
                            event.preventDefault();
                            event.stopPropagation();
                          }}
                          onMouseDrag={(event) => {
                            // The pane area starts at the screen's top left while main view hides the sidebar.
                            showMainView(
                              resizeMainView(view, area, handle, {
                                x: event.x,
                                y: event.y,
                              }),
                              null,
                            );
                            event.preventDefault();
                            event.stopPropagation();
                          }}
                        />
                      ) : null;
                    })
                  : null}
                {all.map((pane, index) => {
                  const rect =
                    layout.zoomedId === pane.id ? area : rects.get(pane.id);
                  if (!rect) return null;
                  const paneAgent = paneAgentId(pane);
                  const paneTerm = paneTerminalId(pane);
                  const agent = paneAgent
                    ? viewable.find((a) => a.id === paneAgent)
                    : undefined;
                  const terminal = paneTerm
                    ? visibleTerminals.find((t) => t.id === paneTerm)
                    : undefined;
                  const store = paneAgent
                    ? stores.get(`${pane.id}:${paneAgent}`)
                    : undefined;
                  const focusedPane = pane.id === layout.focusedId;
                  const provider = providerView(pane);
                  const paneView = subagentsFor(pane);
                  const paneActive =
                    focusedPane && focus.pane !== "list" && !overlayOpen;
                  function focusPane() {
                    if (!focusedPane) setLayout((l) => focusIndex(l, index));
                  }
                  return (
                    <PaneFrame
                      key={pane.id}
                      paneId={pane.id}
                      rect={rect}
                      visible={!layout.zoomedId || layout.zoomedId === pane.id}
                      focusedPane={focusedPane}
                      active={paneActive}
                      number={numbers ? index : null}
                      tabs={
                        mainOn
                          ? paneStrip(
                              view,
                              tabs,
                              pane.id === MAIN_PANE ? "main" : "other",
                            )
                          : paneTabs(
                              agent?.workspaceId ?? terminal?.workspaceId,
                            )
                      }
                      indicators={tabIndicators}
                      selectedTab={paneTabKey(pane)}
                      onMouseDown={() => {
                        if (!focusedPane) {
                          focusPane();
                          setFocus({ pane: "timeline" });
                        } else if (focus.pane === "list")
                          setFocus({ pane: "timeline" });
                      }}
                      onSelectTab={(tab) => {
                        focusPane();
                        openTab(tab, pane.id);
                      }}
                      onCloseTab={(tab) => manager.closeTab(tab)}
                      onCreateTab={() => {
                        focusPane();
                        act({ type: "tab.create" });
                      }}
                      onTabContext={(tab, x, y) =>
                        manager.menu({ kind: "tab", tab }, x, y)
                      }
                      {...(!mainOn && all.length > 1
                        ? { onClosePane: () => closeSplit(pane.id) }
                        : {})}
                    >
                      {paneTerm !== null ? (
                        terminalBody(
                          pane.id,
                          paneTerm,
                          terminal,
                          focusedPane,
                          paneActive,
                          focusPane,
                        )
                      ) : provider && subagentTimelines ? (
                        <box flexDirection="column" flexGrow={1} minHeight={0}>
                          <TimelineView
                            key={`subagent:${provider.id}`}
                            store={subagentTimelines.get(provider)}
                            agent={providerHeader(provider, agent?.cwd ?? "")}
                            working={provider.status === "running"}
                            paneFocused={paneActive}
                            focused={
                              paneActive &&
                              focus.pane === "timeline" &&
                              mode.kind === "normal"
                            }
                            controls={(value) => {
                              if (value) controls.current.set(pane.id, value);
                              else controls.current.delete(pane.id);
                            }}
                            copying={paneActive && mode.kind === "copy"}
                            hinting={paneActive && mode.kind === "hint"}
                            onHintDone={() =>
                              setMode({ kind: "normal", pending: "" })
                            }
                            onCopy={(effect) => {
                              setMode({ kind: "normal", pending: "" });
                              if (effect.kind === "yank")
                                copyRef.current(effect.text);
                            }}
                            onSearchStatus={(status) =>
                              setSearchStatuses((previous) =>
                                previous.get(pane.id) === status
                                  ? previous
                                  : new Map(previous).set(pane.id, status),
                              )
                            }
                          />
                          {paneView ? (
                            <SubagentPill
                              view={paneView}
                              onOpen={() => openSubagents(index, pane.id)}
                            />
                          ) : null}
                        </box>
                      ) : agent && hostOffline(agent.workspaceId) ? (
                        <text fg={foregroundProp(theme.muted)}>
                          {HOST_OFFLINE}
                        </text>
                      ) : agent && store ? (
                        <>
                          <box
                            flexDirection="column"
                            flexGrow={1}
                            minHeight={0}
                            visible={!paneEditors.has(agent.id)}
                          >
                            <AgentPane
                              subagents={paneView}
                              onOpenSubagents={() =>
                                openSubagents(index, pane.id)
                              }
                              backgroundWork={backgroundWorkPill(
                                backgroundWorkStates.get(agent.id),
                                agent.backgroundWork,
                              )}
                              onOpenBackgroundWork={() =>
                                openBackgroundWork(index, pane.id, agent.id)
                              }
                              heartbeats={heartbeatsPill(
                                selectAgentHeartbeats(
                                  heartbeatsState.items,
                                  agent.id,
                                ),
                              )}
                              onOpenHeartbeats={() =>
                                openHeartbeats(index, pane.id, agent.id)
                              }
                              working={
                                runningSubagents.has(agent.id) ||
                                getAgentWaitingOn(agent) > 0
                              }
                              key={`${agent.id}`}
                              store={store}
                              agent={agent}
                              focused={
                                focusedPane &&
                                focus.pane !== "list" &&
                                !blocked &&
                                (mode.kind !== "palette" ||
                                  returnMode.current.kind === "insert")
                              }
                              focus={focus}
                              mode={
                                mode.kind === "palette"
                                  ? returnMode.current
                                  : mode
                              }
                              setFocus={setFocus}
                              setMode={setMode}
                              height={rect.height - 3}
                              width={rect.width - 2}
                              prefix={prefix}
                              controls={(value) => {
                                if (value) controls.current.set(pane.id, value);
                                else controls.current.delete(pane.id);
                              }}
                              drafts={drafts}
                              attachments={attachments}
                              completions={commandPort}
                              editPrompt={
                                canEditPrompt
                                  ? editPromptInPane(agent)
                                  : undefined
                              }
                              editRequest={
                                pane.id === layout.focusedId ? promptEdit : 0
                              }
                              onCopy={(effect) => {
                                setMode({ kind: "normal", pending: "" });
                                if (effect.kind === "yank")
                                  copyRef.current(effect.text);
                              }}
                              onSearchStatus={(status) =>
                                setSearchStatuses((previous) =>
                                  previous.get(pane.id) === status
                                    ? previous
                                    : new Map(previous).set(pane.id, status),
                                )
                              }
                              unarchive={unarchiving.get(agent.id)}
                              archivedWorkspace={sessionWorkspaces.get(
                                agent.id,
                              )}
                              onUnarchive={() => unarchive(agent)}
                              queue={
                                agent.archivedAt == null
                                  ? queues.forAgent(agent.id)
                                  : undefined
                              }
                              onNotice={(text) => setNotice({ text })}
                              shortcut={shortcut}
                              stopShortcut={
                                shortcut({ type: "stop" }) ?? "the stop key"
                              }
                            />
                          </box>
                          {promptEditorBody(agent.id, paneActive, focusPane)}
                        </>
                      ) : (
                        <text fg={foregroundProp(theme.fg)}>
                          {(mainOn && pane.id === OTHER_PANE
                            ? otherPaneHint(
                                view,
                                tabs,
                                shortcut({ type: "tab.create" }) ?? "Ctrl-K",
                              )
                            : null) ??
                            (paneAgent
                              ? "Loading…"
                              : "No agent. Pick one in the sidebar (Tab) or Ctrl-K.")}
                        </text>
                      )}
                    </PaneFrame>
                  );
                })}
              </box>
            </box>
            {subagentPopup !== null ? (
              <SubagentPopup
                rows={popupRows(
                  (() => {
                    const pane = all.find((p) => p.id === subagentPopup);
                    return pane ? subagentsFor(pane) : null;
                  })(),
                )}
                onSelect={(row) => chooseSubagent(subagentPopup, row)}
                onClose={() => setSubagentPopup(null)}
              />
            ) : null}
            {backgroundWorkPopup !== null ? (
              <BackgroundWorkPopup
                state={backgroundWorkStates.get(backgroundWorkPopup)}
                onStop={(item) => {
                  void backgroundWork?.stopItem(backgroundWorkPopup, item);
                }}
                onDismiss={(token) =>
                  backgroundWork?.dismissStop(backgroundWorkPopup, token)
                }
                onRetry={() => backgroundWork?.retry(backgroundWorkPopup)}
                onClose={() => setBackgroundWorkPopup(null)}
              />
            ) : null}
            {heartbeatsPopup !== null ? (
              <HeartbeatsPopup
                entries={selectAgentHeartbeats(
                  heartbeatsState.items,
                  heartbeatsPopup,
                )}
                pending={heartbeatsState.pending}
                onRunNow={(entry) => {
                  void heartbeatsStore?.runOnce(
                    entry.hostId,
                    entry.schedule.id,
                  );
                }}
                onTogglePause={(entry, paused) => {
                  void heartbeatsStore?.togglePause(
                    entry.hostId,
                    entry.schedule.id,
                    paused,
                  );
                }}
                onManage={() => {
                  setHeartbeatsPopup(null);
                  if (!schedules || mode.kind === "palette") return;
                  manager.close();
                  setHelp(false);
                  setPaletteStep(
                    schedulesStep(
                      scheduleDeps(schedules.hosts(), {
                        notify: (text) => setNotice({ text }),
                        agents: flat,
                        focusedAgent,
                        open,
                        createAgent,
                      }),
                    ),
                  );
                  returnMode.current = paletteReturnMode(mode);
                  setMode({ kind: "palette" });
                }}
                onClose={() => setHeartbeatsPopup(null)}
              />
            ) : null}
            {help ? (
              <ShortcutPopup
                prefix={prefixLabel(prefix)}
                bindings={bindings}
                onClose={() => setHelp(false)}
              />
            ) : null}
            {preview && agentFiles ? (
              <PreviewOverlay
                target={preview}
                files={agentFiles}
                onClose={() => setPreview(null)}
                onEdit={() => {
                  setPreview(null);
                  const workspace = workspaceOf(preview.agentId);
                  if (workspace)
                    manager.openFile(workspace, preview.link, fileEditor);
                }}
                onOpen={() =>
                  openWithSystem(
                    preview.agentId,
                    systemOpen(preview.link.path, {
                      remote: isRemoteAgent(preview.agentId),
                      home: homedir(),
                    }),
                  )
                }
              />
            ) : null}
            <ManagementOverlayView
              overlay={managementState.overlay}
              manager={manager}
              registry={registry}
              completions={commandPort}
              onLabels={openLabels}
              canPin={(workspace) =>
                workspacePins?.canPin(workspace.id) ?? false
              }
              onPin={(workspace, pinned) => {
                manager.close();
                setPinned(workspace, pinned);
              }}
              readAction={readActionFor}
              onMark={(workspace, kind) => {
                manager.close();
                markWorkspace(workspace, kind);
              }}
              canMakeMain={(tab) =>
                canBeMain(tab) &&
                tab.agent.workspaceId === mainWorkspaceId &&
                !(mainOn && tab.agent.id === view.mainAgentId)
              }
              onMakeMain={(tab) => {
                manager.close();
                promoteTab(tab);
              }}
              canSplit={() => !mainOn}
              onSplit={(tab, direction) => {
                manager.close();
                splitTab(tab, direction);
              }}
            />
            {mode.kind === "palette" ? (
              <CommandCenter
                registry={registry}
                initialStep={paletteStep}
                completions={commandPort}
                shortcut={shortcut}
                onClose={() => setMode(returnMode.current)}
              />
            ) : null}
            {error || directoryState.error ? (
              <text fg={foregroundProp(theme.error)}>
                {error || directoryState.error}
              </text>
            ) : null}
            <StatusBar
              loading={operation.running}
              onHelp={() => {
                manager.close();
                setPreview(null);
                setHelp(true);
              }}
              label={statusLabel({
                label,
                quitPending: quitNotice !== null,
                notice: notice?.text ?? null,
                operation: operation.text,
                createError: createError?.message ?? null,
                filter: filterNote(filterKeys, allLabels),
              })}
              connection={connection}
              usage={usage}
              usageConfig={usageConfig}
              contextWindow={contextWindow(
                usageSinceClear(focusedAgent?.lastUsage, focusedClearedUsage),
              )}
              timeline={timeline}
              mode={mode}
              terminalInput={terminalInput}
              context={keyContext}
              searchStatus={searchStatuses.get(layout.focusedId) ?? ""}
              bindings={bindings}
            />
          </box>
        </KeyRouterContext>
      </ImageCacheContext>
    </FileLinksContext>
  );
}
const DEFAULT_PREFIX = parsePrefix("C-b");
const LOCALHOST = /^(localhost|127(\.\d+){3}|\[::1\]|0\.0\.0\.0)$/i;
const NO_LABEL_VIEW: WorkspaceLabelsSnapshot = {
  host: () => ({ kind: "unsupported" }),
  merged: () => [],
  catalogs: [],
  failed: [],
  supported: false,
  authoritative: false,
};
const NO_LABELS: WorkspaceLabels = {
  subscribe: () => () => {},
  getSnapshot: () => NO_LABEL_VIEW,
  setAssignment: noHost,
  update: noHost,
  inspectDelete: noHost,
  delete: noHost,
  reload: noHost,
};
async function noHost(): Promise<never> {
  throw Error("No host is connected");
}
const NO_HINTS: ExternalStore<boolean> = {
  subscribe: () => () => {},
  getSnapshot: () => false,
};
const NO_PROVIDER_SUBAGENTS: readonly ProviderSubagent[] = [];
const NO_HEALTH: readonly HostHealthEntry[] = [];
const NO_HOST_HEALTH: ExternalStore<readonly HostHealthEntry[]> = {
  subscribe: () => () => {},
  getSnapshot: () => NO_HEALTH,
};
const HOST_UNAVAILABLE = "Unavailable · host offline, reconnecting…";
const HOST_OFFLINE = "host offline, reconnecting…";
const NO_SUBAGENTS: ExternalStore<readonly ProviderSubagent[]> = {
  subscribe: () => () => {},
  getSnapshot: () => NO_PROVIDER_SUBAGENTS,
};
const EMPTY_BACKGROUND_WORK: ReadonlyMap<string, AgentBackgroundWorkState> =
  new Map();
const NO_BACKGROUND_WORK: ExternalStore<
  ReadonlyMap<string, AgentBackgroundWorkState>
> = {
  subscribe: () => () => {},
  getSnapshot: () => EMPTY_BACKGROUND_WORK,
};
const EMPTY_HEARTBEATS: HeartbeatsSnapshot = {
  items: [],
  pending: new Set(),
};
const NO_HEARTBEATS: ExternalStore<HeartbeatsSnapshot> = {
  subscribe: () => () => {},
  getSnapshot: () => EMPTY_HEARTBEATS,
};
function prefixLabel(prefix: Stroke) {
  return `Ctrl-${prefix.name.toUpperCase()}`;
}
