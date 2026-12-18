import {
  Copy,
  ChevronDown,
  ChevronRight,
  Code2,
  ExternalLink,
  FileCode2,
  FileDocument,
  FilePlain,
  FileStyle,
  FileText,
  Folder,
  FolderOpen,
  Globe2,
  Music2,
  FolderPlus,
  Image as ImageIcon,
  TriangleAlert,
  Layers3,
  Spinner,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Palette,
  Trash2,
  X,
  type IconComponent,
} from "./icons.js";
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Tree, type NodeRendererProps, type TreeApi } from "react-arborist";
import { PROJECT_FILE_EDITORS } from "../shared/contracts.js";
import type { LibrarySource, ProjectFileEditor, ProjectFileOpenMode, WorkspaceFile, WorkspaceFileContent } from "../shared/contracts.js";
import { AssetSourceBrowser } from "./asset-source-browser.js";
import { trimmedVideoFile } from "./video-trimmer.js";
import { forgetSourceSearches } from "./library-source-searches.js";
import { isProjectDataPath, isProjectMediaPath } from "../shared/project-layout.js";
import { uploadProjectMedia, createWorkspaceEntry, deleteWorkspaceEntry, getWorkspaceFile, listWorkspaceFiles, renameWorkspaceEntry, listLibrarySources, getWorkspaceAsset } from "./api.js";
import { AssetThumbnail, WorkspaceAssetDialog, assetSortDetail, fileExtension, fileName, filterAssets, hasMediaType, libraryAssetOriginLabel, mediaTypeLabel, type BrowsableAsset, type MediaFilter, type ProjectAssetFilters } from "./asset-browser.js";
import { sortAssets, type AssetSort } from "./asset-sort.js";
import { useNearViewport } from "./asset-gallery.js";
import { AssetSortSelect, ProjectAssetFilterRow, useAssetSort } from "./library-filters.js";
import "./library.css";
import { ProjectRenameDialog } from "./project-rename-dialog.js";
import { HighlightedCode } from "./highlighted-code.js";
import { MarkdownContent } from "./markdown-content.js";
import { isWorkspaceHtml, WorkspaceHtmlPreview } from "./workspace-html-preview.js";
import { WorkspaceEpisodePreview } from "./workspace-episode-preview.js";
import { AssetMedia } from "./asset-gallery.js";
import { useWorkspaceAssetUrl, useWorkspaceImagePreview } from "./use-workspace-asset-url.js";
import { useWorkspaceFiles } from "./use-workspace-files.js";
import { useReadyRuntimeGeneration } from "./runtime-connection.js";
import { t } from "./i18n.js";
import { GitChangesList, useWorkspaceGitChanges, WorkspaceGitDiff } from "./workspace-git-changes.js";
import { Button, CategoryMark, Empty, IconButton, MediaTile, MenuAtPoint, SearchInput, Tabs, type MenuEntry } from "./ui/index.js";
import type { AssetsEditorController, CodeEditorController } from "./editor-control-types.js";
import { nextPaint } from "./page-capture.js";

type WorkspaceContextMenu = { path: string; directory: boolean; x: number; y: number };
type WorkspaceFileChange = { from?: string; to?: string };
type WorkspaceEntryAction = "new-file" | "new-folder" | "rename" | "delete" | "copy-path";

export function workspacePathAfterChange(selectedPath: string | undefined, change: WorkspaceFileChange): string | undefined {
  if (!change.from) return change.to ?? selectedPath;
  if (!selectedPath || (selectedPath !== change.from && !selectedPath.startsWith(`${change.from}/`))) return selectedPath;
  return change.to ? `${change.to}${selectedPath.slice(change.from.length)}` : undefined;
}
/**
 * The file tree neither drags nor drops, so it keeps out of the page's drag and
 * drop. react-dnd's HTML5 backend allows one per window, and two trees that
 * end up with their own (one opened while another is still mounted) would
 * throw "Cannot have two HTML5 backends at the same time".
 */
const NO_DRAG_AND_DROP: NonNullable<ComponentProps<typeof Tree>["dndBackend"]> = () => ({
  setup() {},
  teardown() {},
  connectDragSource: () => () => {},
  connectDragPreview: () => () => {},
  connectDropTarget: () => () => {},
  profile: () => ({}),
});

export function WorkspaceFileBrowser({
  files,
  selectedPath,
  selectedFile,
  loading,
  error,
  onSelect,
  onOpenExternal,
  projectId,
  revision = 0,
  filesRevision = 0,
  imageRevision = revision + filesRevision,
  openFileRequestId,
  onFilesChanged = () => {},
  fileActions,
  renderFile,
  toolbarTarget,
  onDirectoryToggle,
  onSearchChange,
  onRefresh,
  treeLoading = false,
  contentRef,
}: {
  files: WorkspaceFile[];
  selectedPath?: string;
  selectedFile?: WorkspaceFileContent;
  loading: boolean;
  error?: string;
  onSelect: (path: string) => void;
  onOpenExternal?: (path: string, mode: ProjectFileOpenMode) => Promise<void>;
  projectId?: string;
  revision?: number;
  filesRevision?: number;
  imageRevision?: number;
  openFileRequestId?: number;
  onFilesChanged?: (change: WorkspaceFileChange) => void;
  fileActions?: ReactNode;
  renderFile?: (file: WorkspaceFileContent) => ReactNode;
  /** The panel toolbar, where the open file's path and actions go. Without it they get a header. */
  toolbarTarget?: HTMLElement | null;
  onDirectoryToggle?: (directory: string, expanded: boolean) => void;
  onSearchChange?: (term: string) => void;
  onRefresh?: () => void;
  treeLoading?: boolean;
  contentRef?: React.RefObject<HTMLDivElement | null>;
}) {
  // A refresh can move the selection on before the new file arrives. What stays on screen is only ever the selected file.
  const openFile = selectedFile?.path === selectedPath ? selectedFile : undefined;
  const [searchTerm, setSearchTerm] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => onSearchChange?.(searchTerm), searchTerm.trim() ? 200 : 0);
    return () => clearTimeout(timer);
  }, [searchTerm, onSearchChange]);
  const [browserView, setBrowserView] = useState<"files" | "changes">("files");
  const [selectedGitPath, setSelectedGitPath] = useState<string>();
  const git = useWorkspaceGitChanges(projectId, revision, filesRevision);
  const showChanges = browserView === "changes" && git.data?.available;
  useEffect(() => { setBrowserView("files"); }, [projectId, openFileRequestId]);
  useEffect(() => {
    if (!git.data?.available) return;
    const items = git.data.changes;
    setSelectedGitPath((current) => items.some((item) => item.path === current) ? current : items[0]?.path);
  }, [git.data]);
  const tree = useMemo(() => workspaceFileTree(files), [files]);
  const selectedEntry = selectedPath ? files.find((file) => file.path === selectedPath && !file.directory) : undefined;
  const selectedMedia = selectedEntry && hasMediaType(selectedEntry) ? selectedEntry : undefined;
  const [treeElement, setTreeElement] = useState<HTMLDivElement | null>(null);
  const [contextMenu, setContextMenu] = useState<WorkspaceContextMenu>();
  const editors = useInstalledEditors();
  // The tree renders its children as the row component, so a new function on
  // each render would remount every row. The menu reads the latest state instead.
  const rowMenu = useRef({ busy: false, onSelect });
  const renderTreeRow = useCallback((props: NodeRendererProps<WorkspaceFileNode>) => <WorkspaceTreeNode {...props} onContextMenu={projectId ? (node, event) => {
    event.preventDefault();
    event.stopPropagation();
    if (rowMenu.current.busy) return;
    if (node.data.path && !node.data.directory) rowMenu.current.onSelect(node.data.path);
    setContextMenu({
      path: node.data.path ?? node.data.id,
      directory: Boolean(node.data.directory || !node.isLeaf),
      x: event.clientX,
      y: event.clientY,
    });
  } : undefined} />, [projectId]);
  const [entryDialog, setEntryDialog] = useState<{ kind: "rename" | "file" | "folder"; path: string }>();
  const [actionError, setActionError] = useState<string>();
  const [busy, setBusy] = useState(false);
  rowMenu.current = { busy, onSelect };
  const codeElement = useRef<HTMLDivElement>(null);
  const [explorerWidth, setExplorerWidth] = useState(240);
  const explorerResize = useRef<{ clientX: number; width: number; maximum: number; current: number }>(null);
  const treeHeight = useElementHeight(treeElement);
  const fileTree = useRef<TreeApi<WorkspaceFileNode>>(null);
  const revealed = useRef<{ tree: TreeApi<WorkspaceFileNode>; path: string; request?: number }>(null);

  function finishExplorerResize(): void {
    if (explorerResize.current) setExplorerWidth(explorerResize.current.current);
    explorerResize.current = null;
  }

  // Brings a file into view when it is chosen, or when coming back from Changes builds a new tree. Scrolling
  // also opens its folders, so a refresh, which only brings a new list, leaves the tree where the person has it.
  useEffect(() => {
    const tree = fileTree.current;
    if (!selectedPath) revealed.current = null;
    if (!tree || treeLoading || !selectedPath || !files.some((file) => file.path === selectedPath)) return;
    const last = revealed.current;
    if (last?.tree === tree && last.path === selectedPath && last.request === openFileRequestId) return;
    const reveal = { tree, path: selectedPath, request: openFileRequestId };
    let disposed = false;
    let frame: number | undefined;
    void tree.scrollTo(selectedPath)?.then(() => {
      if (disposed) return;
      // Opening a parent can load children and move the row. Only finish the reveal
      // after that render; a pending directory load cancels this attempt.
      frame = requestAnimationFrame(() => {
        if (disposed) return;
        revealed.current = reveal;
        void tree.scrollTo(selectedPath);
        tree.select(selectedPath, { focus: false });
      });
    });
    return () => { disposed = true; if (frame !== undefined) cancelAnimationFrame(frame); };
  }, [files, selectedPath, openFileRequestId, treeHeight, showChanges, treeLoading]);

  async function mutate(operation: () => Promise<WorkspaceFileChange>): Promise<void> {
    if (busy) return;
    setBusy(true);
    setActionError(undefined);
    try { onFilesChanged(await operation()); }
    catch (cause) { setActionError(errorMessage(cause)); }
    finally { setBusy(false); }
  }

  function entryAction(action: WorkspaceEntryAction, entry: WorkspaceContextMenu): void {
    setContextMenu(undefined);
    setActionError(undefined);
    if (!projectId || busy) return;
    if (action === "rename") { setEntryDialog({ kind: "rename", path: entry.path }); return; }
    if (action === "new-file" || action === "new-folder") {
      const parent = entry.directory ? entry.path : entry.path.split("/").slice(0, -1).join("/");
      setEntryDialog({ kind: action === "new-file" ? "file" : "folder", path: parent });
      return;
    }
    if (action === "copy-path") {
      void navigator.clipboard.writeText(entry.path).catch((cause) => setActionError(errorMessage(cause)));
      return;
    }
    if (!window.confirm(entry.directory ? t("workspace.confirmDeleteFolder", { path: entry.path }) : t("workspace.confirmDelete", { path: entry.path }))) return;
    void mutate(async () => { await deleteWorkspaceEntry(projectId, entry.path); return { from: entry.path }; });
  }
  // A right-clicked entry's actions; empty space in the tree offers the first two.
  function entryMenu(entry: WorkspaceContextMenu): MenuEntry[] {
    const act = (action: WorkspaceEntryAction) => () => entryAction(action, entry);
    const openExternal = entry.path ? onOpenExternal : undefined;
    const openOptions = openExternal ? projectEntryOpenOptions(entry.directory, editors) : [];
    return [
      { label: t("workspace.newFile"), icon: <Plus size="sm" />, onSelect: act("new-file") },
      { label: t("workspace.newFolder"), icon: <FolderPlus size="sm" />, onSelect: act("new-folder") },
      ...(entry.path ? [
        "separator" as const,
        { label: t("common.rename"), icon: <Pencil size="sm" />, onSelect: act("rename") },
        { label: t("workspace.copyPath"), icon: <Copy size="sm" />, onSelect: act("copy-path") },
      ] : []),
      ...(openOptions.length ? ["separator" as const] : []),
      ...openOptions.map(({ mode, label, icon: Icon }) => ({ label, icon: <Icon size="sm" />, onSelect: () => {
        setActionError(undefined);
        void openExternal!(entry.path, mode).catch((cause: unknown) => setActionError(errorMessage(cause)));
      } })),
      ...(entry.path ? ["separator" as const, { label: t("common.delete"), icon: <Trash2 size="sm" />, danger: true, onSelect: act("delete") }] : []),
    ];
  }
  const shownFile = openFile && !showChanges ? openFile : undefined;
  const fileTools = shownFile ? <>
    {fileActions}
    {onOpenExternal ? <FileOpenActions path={shownFile.path} onOpen={onOpenExternal} /> : null}
  </> : null;
  const fileHeader = shownFile ? <>
    <span className="file-content-path" title={shownFile.path}>
      {shownFile.path.split("/").map((part, index, parts) => index === parts.length - 1
        ? <span key={index} className="file-content-name">{part}</span>
        : <span key={index}>{part}<span className="file-content-separator">/</span></span>)}
      {shownFile.truncated ? ` ${t("workspace.truncated")}` : ""}
    </span>
    {fileTools}
  </> : null;
  // In a panel's tab strip the file tree already marks the open file, so the
  // strip holds only its actions, and says when the file is cut short.
  const toolbar = toolbarTarget ? createPortal(<>
    <span className="file-content-note">{shownFile?.truncated ? t("workspace.truncated") : null}</span>
    {fileTools}
  </>, toolbarTarget) : null;
  if (loading && !openFile && files.length === 0) return <WorkspaceState loading label={t("workspace.loadingCode")} />;
  if (error && !selectedPath && files.length === 0) return <WorkspaceState error={error} />;
  return <>
    {toolbar}
    <div className="code-view" ref={codeElement} style={{ "--file-explorer-width": `${explorerWidth}px` } as CSSProperties}>
      <div className="file-explorer">
        {git.data?.available || git.error ? <div className="file-explorer-views">
          {git.data?.available ? <nav aria-label={t("workspace.gitViews")}>
            <button type="button" aria-pressed={!showChanges} onClick={() => setBrowserView("files")}>{t("workspace.gitFiles")}</button>
            <button type="button" aria-pressed={Boolean(showChanges)} onClick={() => { setBrowserView("changes"); git.refresh(); }}>
              {t("workspace.gitChanges")}<span className="git-change-count">{git.data.changes.length}</span>
            </button>
          </nav> : <span className="git-changes-note" role="alert">{t("workspace.gitFailed")}</span>}
          <button type="button" className="icon-button" disabled={git.loading} onClick={git.refresh}
            title={t("workspace.gitRefresh")} aria-label={t("workspace.gitRefresh")}>
            <RefreshCw size="xs" className={git.loading ? "spin" : undefined} />
          </button>
        </div> : null}
        {onRefresh && error ? <p className="file-action-error" role="alert">{error}</p> : null}
        <div className="file-explorer-filter">
        <label className="file-filter">
          <Search size="sm" aria-hidden="true" />
          <input
            type="search"
            value={searchTerm}
            onChange={(event) => setSearchTerm(event.target.value)}
            placeholder={t("workspace.filterFiles")}
            aria-label={t("workspace.filterFilesLabel")}
          />
        </label>
        {onRefresh ? <IconButton size="sm" label={t("workspace.refreshFiles")} onClick={onRefresh} disabled={loading}><RefreshCw size="xs" className={loading ? "spin" : undefined} /></IconButton> : null}
        </div>
        {actionError ? <p className="file-action-error" role="alert">{actionError}</p> : null}
        {showChanges ? <GitChangesList data={git.data} loading={git.loading} error={git.error} search={searchTerm}
          selectedPath={selectedGitPath} onSelect={setSelectedGitPath} /> : <div className="file-tree" ref={setTreeElement} onContextMenu={(event) => {
          event.preventDefault();
          if (projectId && !busy) setContextMenu({ path: "", directory: true, x: event.clientX, y: event.clientY });
        }}>
          {treeHeight > 0 ? (
            <Tree
              ref={fileTree}
              data={tree}
              width="100%"
              height={treeHeight}
              rowHeight={24}
              indent={12}
              openByDefault={false}
              selection={selectedPath}
              searchTerm={searchTerm}
              searchMatch={(node, term) => node.data.name.toLocaleLowerCase().includes(term.toLocaleLowerCase())}
              onToggle={(id) => { if (!searchTerm.trim()) onDirectoryToggle?.(id, fileTree.current?.isOpen(id) ?? false); }}
              disableDrag
              disableDrop
              dndBackend={NO_DRAG_AND_DROP}
              disableEdit
              disableMultiSelection
              onActivate={(node) => {
                if (node.data.path && !node.data.directory) onSelect(node.data.path);
                else node.toggle();
              }}
              aria-label={t("workspace.files")}
            >
              {renderTreeRow}
            </Tree>
          ) : null}
        </div>}
      </div>
      <div
        className="file-explorer-resizer"
        role="separator"
        aria-label={t("workspace.resizeExplorer")}
        aria-orientation="vertical"
        onPointerDown={(event) => {
          if (!event.isPrimary || event.button !== 0) return;
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          const width = event.currentTarget.previousElementSibling!.getBoundingClientRect().width;
          const maximum = Math.min(480, codeElement.current!.clientWidth - 241);
          explorerResize.current = { clientX: event.clientX, width, maximum, current: width };
          setContextMenu(undefined);
        }}
        onPointerMove={(event) => {
          const resize = explorerResize.current;
          if (!resize || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
          resize.current = Math.round(Math.max(140, Math.min(resize.maximum, resize.width + event.clientX - resize.clientX)));
          codeElement.current?.style.setProperty("--file-explorer-width", `${resize.current}px`);
        }}
        onPointerUp={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
          finishExplorerResize();
        }}
        onPointerCancel={finishExplorerResize}
        onLostPointerCapture={finishExplorerResize}
      />
      <div className="file-content" aria-label={shownFile?.path} ref={contentRef}>
        {showChanges && projectId ? <WorkspaceGitDiff key={`${projectId}:${selectedGitPath}`} projectId={projectId} path={selectedGitPath} changes={git.data} />
          // A refresh keeps the open file on screen, also when it fails: the next one tries again.
          : openFile ? (
          <>
            {toolbarTarget ? null : <div className="file-content-header">{fileHeader}</div>}
            {selectedMedia && projectId
              ? <WorkspaceMediaPreview projectId={projectId} file={selectedMedia} revision={revision} imageRevision={imageRevision} />
              : openFile.binary
              ? <WorkspaceState label={t("workspace.binaryUnavailable")} />
              : renderFile ? renderFile(openFile)
              : isWorkspaceHtml(openFile.path) ? <WorkspaceHtmlPreview key={openFile.path} projectId={projectId} file={openFile} revision={imageRevision} />
              : <WorkspaceEpisodePreview key={openFile.path} file={openFile}>
                {isMarkdownFile(openFile.path) ? <WorkspaceMarkdownPreview projectId={projectId} revision={imageRevision} file={openFile} onOpenFile={onSelect} />
                  : <HighlightedCode path={openFile.path} content={openFile.content ?? ""} startLine={openFile.startLine} />}
              </WorkspaceEpisodePreview>}
          </>
        ) : error ? <WorkspaceState error={error} /> : loading ? <WorkspaceState loading label={t("workspace.loadingFile")} /> : <WorkspaceState icon={<FolderOpen size="md" />} label={t("workspace.selectFile")} />}
      </div>
    </div>
    <MenuAtPoint point={contextMenu} items={contextMenu ? entryMenu(contextMenu) : []} onClose={() => setContextMenu(undefined)} />
    {entryDialog ? <ProjectRenameDialog title={entryDialog.kind === "rename" ? t("workspace.renameEntry", { name: fileName(entryDialog.path) }) : entryDialog.kind === "file" ? t("workspace.newFile") : t("workspace.newFolder")} name={entryDialog.kind === "rename" ? fileName(entryDialog.path) : ""} onClose={() => setEntryDialog(undefined)} onConfirm={(name) => {
      const entry = entryDialog;
      setEntryDialog(undefined);
      if (!projectId || !name.trim()) return;
      void mutate(async () => {
        if (entry.kind === "rename") return { from: entry.path, to: (await renameWorkspaceEntry(projectId, entry.path, name)).path };
        const created = await createWorkspaceEntry(projectId, entry.path, name, entry.kind);
        return entry.kind === "file" ? { to: created.path } : {};
      });
    }} /> : null}
  </>;
}

interface WorkspaceCodeViewProps {
  projectId: string;
  revision: number;
  openFileRequest?: { path: string; id: number };
  toolbarTarget?: HTMLElement | null;
  enabled?: boolean;
  onFilesChanged?: () => void;
  onControllerReady?: (controller: CodeEditorController | undefined) => void;
}

export function WorkspaceCodeView(props: WorkspaceCodeViewProps) {
  return <WorkspaceCodeContent key={props.projectId} {...props} />;
}

function sameLoadedFile(a: WorkspaceFileContent | undefined, b: WorkspaceFileContent | undefined): boolean {
  if (!a || !b) return false;
  if (a.path !== b.path || a.binary !== b.binary) return false;
  if ((a.startLine ?? 1) !== (b.startLine ?? 1) || a.endLine !== b.endLine || a.totalLines !== b.totalLines) return false;
  if (Boolean(a.truncated) !== Boolean(b.truncated)) return false;
  if (a.revision !== undefined && b.revision !== undefined) return a.revision === b.revision;
  return a.content === b.content && a.size === b.size;
}

function WorkspaceCodeContent({ projectId, revision, openFileRequest, toolbarTarget, enabled = true, onFilesChanged, onControllerReady }: WorkspaceCodeViewProps) {
  const [filesRevision, setFilesRevision] = useState(0);
  const [selectedPath, setSelectedPath] = useState(openFileRequest?.path);
  const listing = useWorkspaceFiles(projectId, revision + filesRevision, selectedPath, enabled);
  const files = listing.files;
  const [selectedFile, setSelectedFile] = useState<WorkspaceFileContent>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const request = useRef(0);
  const handledOpenFileRequest = useRef(openFileRequest?.id);
  const contentContainerRef = useRef<HTMLDivElement>(null);
  const selectedPathRef = useRef(selectedPath);
  const selectedFileRef = useRef(selectedFile);
  const activeViewRef = useRef<{
    path?: string;
    lineRange?: { startLine?: number; endLine?: number };
    explicit?: boolean;
  }>(openFileRequest?.path ? { path: openFileRequest.path, explicit: true } : {});
  const loadedAtRevisionRef = useRef<{ path?: string; refreshKey?: number }>({});
  const controllerBusyRef = useRef(0);
  const currentRefreshKey = revision + filesRevision + listing.refreshRevision;

  useEffect(() => {
    if (!enabled || listing.loading) return;
    // Do not let a background directory refresh overwrite an explicit MCP select/focus in progress,
    // or run before React has flushed a freshly selected path into useWorkspaceFiles.
    if (controllerBusyRef.current > 0 || selectedPathRef.current !== selectedPath) return;
    let disposed = false;
    const currentRequest = ++request.current;
    const currentPath = selectedPathRef.current;
    const result = files;
    const requestedPath = openFileRequest?.path;
    const hasCurrentInTree = Boolean(currentPath && result.some((file) => file.path === currentPath));
    const keepExplicitCurrent = Boolean(
      currentPath && activeViewRef.current.explicit && activeViewRef.current.path === currentPath,
    );
    const nextPath = hasCurrentInTree || keepExplicitCurrent
      ? currentPath
      : requestedPath && result.some((file) => file.path === requestedPath)
      ? requestedPath
      // A hidden file, such as a tool's marker, isn't what to show first.
      : (result.find((file) => !file.directory && !fileName(file.path).startsWith(".")) ?? result.find((file) => !file.directory))?.path;
    const samePathLoaded = Boolean(nextPath && selectedFileRef.current?.path === nextPath);
    // If this exact path was already loaded at the current workspace revision (e.g. directory listing finished
    // right after an explicit MCP jump or user click), keep the loaded slice and scroll position untouched.
    if (
      samePathLoaded
      && loadedAtRevisionRef.current.path === nextPath
      && loadedAtRevisionRef.current.refreshKey === currentRefreshKey
    ) {
      setLoading(false);
      return;
    }
    const preservedRange = nextPath && activeViewRef.current.path === nextPath
      ? activeViewRef.current.lineRange
      : undefined;
    if (!samePathLoaded) {
      setLoading(true);
      setError(undefined);
    }
    void (async () => {
      if (nextPath !== selectedPathRef.current) {
        selectedPathRef.current = nextPath;
        setSelectedPath(nextPath);
      }
      if (!nextPath) {
        activeViewRef.current = {};
        loadedAtRevisionRef.current = {};
        selectedFileRef.current = undefined;
        setSelectedFile(undefined);
        return;
      }
      if (activeViewRef.current.path !== nextPath) {
        activeViewRef.current = { path: nextPath };
      }
      const content = await loadWorkspaceFile(projectId, nextPath, result, preservedRange);
      if (disposed || request.current !== currentRequest) return;
      loadedAtRevisionRef.current = { path: nextPath, refreshKey: currentRefreshKey };
      if (!sameLoadedFile(selectedFileRef.current, content)) {
        selectedFileRef.current = content;
        setSelectedFile(content);
      }
    })().catch((cause) => {
      if (!disposed && request.current === currentRequest) setError(errorMessage(cause));
    }).finally(() => {
      if (!disposed && request.current === currentRequest) setLoading(false);
    });
    return () => { disposed = true; };
  }, [projectId, files, listing.loading, enabled, currentRefreshKey]);

  async function selectFile(
    path: string,
    lineRange?: { startLine?: number; endLine?: number },
    options?: { explicit?: boolean },
  ): Promise<WorkspaceFileContent | undefined> {
    const currentRequest = ++request.current;
    const samePath = selectedFileRef.current?.path === path;
    selectedPathRef.current = path;
    activeViewRef.current = {
      path,
      ...(lineRange ? { lineRange } : {}),
      explicit: options?.explicit ?? true,
    };
    setSelectedPath(path);
    if (!samePath) {
      selectedFileRef.current = undefined;
      setSelectedFile(undefined);
      setLoading(true);
    }
    setError(undefined);
    try {
      const content = await loadWorkspaceFile(projectId, path, files, lineRange);
      if (request.current === currentRequest) {
        selectedFileRef.current = content;
        loadedAtRevisionRef.current = { path, refreshKey: currentRefreshKey };
        const loadedStart = content.startLine ?? 1;
        const hasPartialWindow = Boolean(
          lineRange
          || loadedStart > 1
          || content.truncated
          || (content.totalLines !== undefined && content.endLine !== undefined && content.endLine < content.totalLines),
        );
        activeViewRef.current = {
          path,
          ...(hasPartialWindow && content.startLine !== undefined && content.endLine !== undefined
            ? { lineRange: { startLine: content.startLine, endLine: content.endLine } }
            : lineRange
            ? { lineRange }
            : {}),
          explicit: options?.explicit ?? true,
        };
        setSelectedFile(content);
        return content;
      }
      return undefined;
    } catch (cause) {
      if (request.current === currentRequest) setError(errorMessage(cause));
      return undefined;
    } finally {
      if (request.current === currentRequest) setLoading(false);
    }
  }

  useEffect(() => {
    if (!openFileRequest || handledOpenFileRequest.current === openFileRequest.id) return;
    handledOpenFileRequest.current = openFileRequest.id;
    void selectFile(openFileRequest.path);
  }, [openFileRequest?.id]);

  const latestCode = useRef({ selectedPath, selectedFile, selectFile, files });
  latestCode.current = { selectedPath, selectedFile, selectFile, files };
  useEffect(() => {
    if (!onControllerReady) return;
    const countTextLines = (content: string | undefined): number => {
      if (!content) return 0;
      const trimmed = content.endsWith("\n") ? content.slice(0, -1) : content;
      let count = 1;
      for (let index = trimmed.indexOf("\n"); index !== -1; index = trimmed.indexOf("\n", index + 1)) count += 1;
      return count;
    };
    const measureCodeView = (file: WorkspaceFileContent | undefined, requestedLine?: number) => {
      const activePath = file?.path ?? selectedPathRef.current ?? latestCode.current.selectedPath;
      const loadedStart = file?.startLine ?? 1;
      const loadedCount = countTextLines(file?.content);
      const loadedEnd = file?.endLine ?? (loadedCount > 0 ? loadedStart + loadedCount - 1 : undefined);
      const pre = contentContainerRef.current?.querySelector<HTMLElement>("pre.workspace-code");
      let visibleStartLine: number | undefined;
      let visibleEndLine: number | undefined;
      if (pre && loadedCount > 0) {
        const style = getComputedStyle(pre);
        const parsedLineHeight = Number.parseFloat(style.lineHeight);
        const paddingTop = Number.parseFloat(style.paddingTop) || 0;
        const paddingBottom = Number.parseFloat(style.paddingBottom) || 0;
        const contentHeight = Math.max(0, pre.scrollHeight - paddingTop - paddingBottom);
        const lineHeight = Number.isFinite(parsedLineHeight) && parsedLineHeight > 0
          ? parsedLineHeight
          : (contentHeight > 0 ? contentHeight / loadedCount : 20);
        const viewportHeight = Math.max(lineHeight, pre.clientHeight - paddingTop - paddingBottom);
        const offsetLines = Math.floor(Math.max(0, pre.scrollTop - paddingTop) / lineHeight);
        const shownLines = Math.max(1, Math.ceil(viewportHeight / lineHeight));
        const maxEnd = loadedEnd ?? (loadedStart + loadedCount - 1);
        visibleStartLine = Math.max(loadedStart, Math.min(maxEnd, loadedStart + offsetLines));
        visibleEndLine = Math.max(visibleStartLine, Math.min(maxEnd, visibleStartLine + shownLines - 1));
      }
      const targetVisible = requestedLine !== undefined
        ? Boolean(
            visibleStartLine !== undefined
            && visibleEndLine !== undefined
            && requestedLine >= visibleStartLine
            && requestedLine <= visibleEndLine,
          )
        : undefined;
      const isPartialWindow = Boolean(
        file?.truncated
        || (loadedStart > 1)
        || (file?.totalLines !== undefined && loadedEnd !== undefined && loadedEnd < file.totalLines),
      );
      return {
        ...(activePath ? { selectedPath: activePath } : {}),
        ...(requestedLine !== undefined ? { requestedLine } : {}),
        ...(visibleStartLine !== undefined ? { visibleStartLine } : {}),
        ...(visibleEndLine !== undefined ? { visibleEndLine } : {}),
        ...(loadedCount > 0 ? { loadedStartLine: loadedStart, loadedEndLine: loadedEnd } : {}),
        ...(file?.totalLines !== undefined ? { totalLines: file.totalLines } : {}),
        ...(isPartialWindow ? { truncated: true } : {}),
        ...(targetVisible !== undefined ? { targetVisible } : {}),
      };
    };
    const waitForCodePre = async (targetPath: string, expectedStartLine: number): Promise<HTMLElement | null> => {
      const deadline = Date.now() + 1_500;
      let pre = contentContainerRef.current?.querySelector<HTMLElement>("pre.workspace-code") ?? null;
      while (Date.now() < deadline) {
        await nextPaint();
        pre = contentContainerRef.current?.querySelector<HTMLElement>("pre.workspace-code") ?? null;
        if (
          pre
          && pre.dataset.filePath === targetPath
          && Number(pre.dataset.startLine || "1") === expectedStartLine
        ) {
          return pre;
        }
      }
      return pre;
    };
    onControllerReady({
      getState: () => measureCodeView(selectedFileRef.current ?? latestCode.current.selectedFile),
      async select({ path: nextPath, line }) {
        controllerBusyRef.current += 1;
        try {
          let loaded = selectedFileRef.current ?? latestCode.current.selectedFile;
          const currentPath = selectedPathRef.current ?? latestCode.current.selectedPath;
          const targetPath = nextPath === null ? undefined : (nextPath ?? currentPath);
          if (nextPath === null) {
            request.current += 1;
            selectedPathRef.current = undefined;
            selectedFileRef.current = undefined;
            activeViewRef.current = {};
            setSelectedPath(undefined);
            setSelectedFile(undefined);
            loaded = undefined;
          } else if (nextPath && (nextPath !== currentPath || !loaded || loaded.path !== nextPath)) {
            const directRange = line !== undefined && line > 500
              ? { startLine: Math.max(1, line - 150), endLine: line + 350 }
              : undefined;
            loaded = await latestCode.current.selectFile(nextPath, directRange, { explicit: true });
            // If direct slice overshot a shorter file, fall back to the file's trailing window (or full file).
            if (
              directRange
              && loaded
              && !loaded.binary
              && loaded.totalLines !== undefined
              && loaded.totalLines > 0
              && (loaded.startLine ?? 1) > loaded.totalLines
            ) {
              const fallbackRange = loaded.totalLines > 500
                ? { startLine: Math.max(1, loaded.totalLines - 499), endLine: loaded.totalLines }
                : undefined;
              loaded = await latestCode.current.selectFile(nextPath, fallbackRange, { explicit: true });
            }
          } else if (targetPath && !loaded) {
            const directRange = line !== undefined && line > 500
              ? { startLine: Math.max(1, line - 150), endLine: line + 350 }
              : undefined;
            loaded = await latestCode.current.selectFile(targetPath, directRange, { explicit: true });
          }

          if (targetPath && line !== undefined && loaded && !loaded.binary) {
            const loadedStart = loaded.startLine ?? 1;
            const loadedCount = countTextLines(loaded.content);
            const loadedEnd = loaded.endLine ?? (loadedStart + Math.max(0, loadedCount - 1));
            const hasMoreAfter = Boolean(
              loaded.truncated || (loaded.totalLines !== undefined && loadedEnd < loaded.totalLines),
            );
            // Reload a centered window whenever the requested line falls outside the currently loaded slice (or near its trailing cut).
            if (line < loadedStart || (hasMoreAfter && line > Math.max(loadedStart, loadedEnd - 25))) {
              const windowStart = Math.max(1, line - 150);
              const windowEnd = line + 350;
              const reloaded = await latestCode.current.selectFile(
                targetPath,
                { startLine: windowStart, endLine: windowEnd },
                { explicit: true },
              );
              if (reloaded) loaded = reloaded;
            }
          }

          if (line !== undefined && loaded && !loaded.binary) {
            const isCodeViewer = !isWorkspaceHtml(loaded.path)
              && !isMarkdownFile(loaded.path)
              && !latestCode.current.files.some((entry) => entry.path === loaded!.path && hasMediaType(entry));
            const pre = isCodeViewer
              ? await waitForCodePre(loaded.path, loaded.startLine ?? 1)
              : null;
            if (pre) {
              const loadedStart = Number(pre.dataset.startLine) || loaded.startLine || 1;
              const loadedCount = Number(pre.dataset.lineCount) || countTextLines(loaded.content);
              const style = getComputedStyle(pre);
              const parsedLineHeight = Number.parseFloat(style.lineHeight);
              const paddingTop = Number.parseFloat(style.paddingTop) || 0;
              const paddingBottom = Number.parseFloat(style.paddingBottom) || 0;
              const contentHeight = Math.max(0, pre.scrollHeight - paddingTop - paddingBottom);
              const lineHeight = Number.isFinite(parsedLineHeight) && parsedLineHeight > 0
                ? parsedLineHeight
                : (loadedCount > 0 && contentHeight > 0 ? contentHeight / loadedCount : 20);
              const targetOffset = Math.max(0, line - loadedStart - 2);
              pre.scrollTop = Math.max(0, paddingTop + targetOffset * lineHeight);
              await nextPaint();
            }
          }
          return measureCodeView(loaded, line);
        } finally {
          controllerBusyRef.current -= 1;
        }
      },
    });
    return () => onControllerReady(undefined);
  }, [onControllerReady]);

  return <WorkspaceFileBrowser
    files={files}
    selectedPath={selectedPath}
    selectedFile={selectedFile}
    loading={loading || listing.loading}
    error={error ?? listing.error}
    onSelect={(path) => void selectFile(path)}
    projectId={projectId}
    revision={revision}
    filesRevision={filesRevision}
    imageRevision={revision + filesRevision + listing.refreshRevision}
    openFileRequestId={openFileRequest?.id}
    toolbarTarget={toolbarTarget}
    onDirectoryToggle={listing.toggle}
    onSearchChange={listing.search}
    onRefresh={listing.refresh}
    treeLoading={listing.loading}
    contentRef={contentContainerRef}
    onFilesChanged={(change) => {
      request.current += 1;
      const nextPath = workspacePathAfterChange(selectedPathRef.current, change);
      selectedPathRef.current = nextPath;
      const keepFile = selectedFileRef.current && workspacePathAfterChange(selectedFileRef.current.path, change) === selectedFileRef.current.path;
      if (!keepFile) {
        selectedFileRef.current = undefined;
        activeViewRef.current = nextPath ? { path: nextPath, explicit: true } : {};
        loadedAtRevisionRef.current = {};
      }
      setSelectedPath(nextPath);
      setSelectedFile(keepFile ? selectedFileRef.current : undefined);
      setFilesRevision((value) => value + 1);
      onFilesChanged?.();
    }}
    onOpenExternal={typeof window !== "undefined" && window.ohMyGameDesktop?.openProjectFile
      ? (path, mode) => window.ohMyGameDesktop!.openProjectFile(projectId, path, mode)
      : undefined}
  />;
}

function FileOpenActions({ path, onOpen }: { path: string; onOpen: (path: string, mode: ProjectFileOpenMode) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const actions = useRef<HTMLDivElement>(null);
  const options = projectEntryOpenOptions(false, useInstalledEditors());
  const opener = useProjectEntryOpener(path, onOpen, () => setOpen(false), () => setOpen(true));

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      if (!actions.current?.contains(event.target as Node)) setOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", close);
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [open]);

  return (
    <div className="file-open-actions" ref={actions}>
      <button type="button" disabled={opener.opening} onClick={() => void opener.choose("default")} title={t("workspace.openDefault")} aria-label={t("workspace.openDefaultLabel")}>
        <ExternalLink size="sm" />
      </button>
      <button className="file-open-menu-button" type="button" onClick={() => setOpen((value) => !value)} title={t("workspace.chooseOpen")} aria-label={t("workspace.chooseOpenLabel")} aria-expanded={open} aria-haspopup="menu">
        <ChevronDown size="xs" />
      </button>
      {open ? (
        <div className="file-open-menu" role="menu">
          {options.map(({ mode, label, icon: Icon }) => (
            <button type="button" role="menuitem" disabled={opener.opening} key={mode} onClick={() => void opener.choose(mode)}><Icon size={13} />{label}</button>
          ))}
          {opener.error ? <p className="file-open-error" role="alert">{opener.error}</p> : null}
        </div>
      ) : null}
    </div>
  );
}

function useProjectEntryOpener(
  path: string,
  onOpen: ((path: string, mode: ProjectFileOpenMode) => Promise<void>) | undefined,
  onOpened: () => void,
  onFailed?: () => void,
) {
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string>();

  async function choose(mode: ProjectFileOpenMode): Promise<void> {
    if (opening || !onOpen) return;
    setOpening(true);
    setError(undefined);
    try {
      await onOpen(path, mode);
      onOpened();
    } catch (cause) {
      setError(errorMessage(cause));
      onFailed?.();
    } finally {
      setOpening(false);
    }
  }

  return { opening, error, choose };
}

// Where a file or folder opens outside the app. A folder opens in the file
// manager itself; a file opens in its default app or shows in its folder.
function projectEntryOpenOptions(directory: boolean, editors: readonly ProjectFileEditor[]): Array<{ mode: ProjectFileOpenMode; label: string; icon: IconComponent }> {
  const platform = window.ohMyGameDesktop?.platform;
  return [
    ...(directory ? [{ mode: "default" as const, label: t("workspace.openFolder"), icon: FolderOpen }] : [
      { mode: "default" as const, label: t("workspace.openDefault"), icon: ExternalLink },
      { mode: "reveal" as const, label: t("workspace.showInFolder"), icon: FolderOpen },
    ]),
    ...editors.map((editor) => ({ mode: editor, label: t("workspace.openIn", { app: PROJECT_FILE_EDITORS[editor] }), icon: Code2 })),
    ...(!directory && (platform === "darwin" || platform === "win32") ? [{
      mode: "text-editor" as const,
      label: platform === "darwin" ? t("workspace.openInTextEdit") : t("workspace.openInNotepad"),
      icon: FileText,
    }] : []),
  ];
}

/** The code editors installed on this computer, as the desktop app finds them. */
function useInstalledEditors(): readonly ProjectFileEditor[] {
  const [editors, setEditors] = useState<readonly ProjectFileEditor[]>([]);
  useEffect(() => {
    let live = true;
    void window.ohMyGameDesktop?.installedEditors?.().then((found) => { if (live) setEditors(found); }, () => undefined);
    return () => { live = false; };
  }, []);
  return editors;
}

function WorkspaceMediaPreview({ projectId, file, revision, imageRevision }: {
  projectId: string;
  file: WorkspaceFile & { mediaType: NonNullable<WorkspaceFile["mediaType"]> };
  revision: number;
  imageRevision: number;
}) {
  const image = useWorkspaceImagePreview(file.mediaType === "image" ? projectId : undefined, file.path, imageRevision);
  const other = useWorkspaceAssetUrl(projectId, file.path, revision, undefined, file.mediaType !== "image");
  const preview = file.mediaType === "image" ? image : other;
  return (
    <div className="workspace-media-preview">
      {!preview.url ? (preview.error
        ? <span className="workspace-media-state workspace-media-error" role="alert"><X size="md" />{preview.error}</span>
        : <span className="workspace-media-state"><Spinner size="md" />{t("workspace.loadingPreview")}</span>) : null}
      {preview.url ? <AssetMedia type={file.mediaType} url={preview.url} label={fileName(file.path)} /> : null}
    </div>
  );
}

function WorkspaceMarkdownPreview({ projectId, revision, file, onOpenFile }: {
  projectId?: string;
  revision: number;
  file: WorkspaceFileContent;
  onOpenFile: (path: string) => void;
}) {
  const baseDir = file.path.split("/").slice(0, -1).join("/");
  return <MarkdownContent className="file-content-markdown" text={file.content ?? ""} projectId={projectId} baseDir={baseDir} imageRevision={revision} onOpenWorkspaceFile={onOpenFile} />;
}

function loadWorkspaceFile(
  projectId: string,
  filePath: string,
  files: WorkspaceFile[],
  lineRange?: { startLine?: number; endLine?: number },
): Promise<WorkspaceFileContent> {
  const file = files.find((candidate) => candidate.path === filePath);
  if (file?.directory) return Promise.reject(new Error("Path is a directory"));
  if (file && hasMediaType(file)) {
    return Promise.resolve({ path: file.path, size: file.size, binary: true });
  }
  return getWorkspaceFile(projectId, filePath, lineRange);
}

export interface WorkspaceFileNode {
  id: string;
  name: string;
  path?: string;
  directory?: true;
  children?: WorkspaceFileNode[];
}

interface MutableWorkspaceFileNode {
  id: string;
  name: string;
  path?: string;
  directory?: true;
  children: Map<string, MutableWorkspaceFileNode>;
}

function isMarkdownFile(path: string): boolean {
  const ext = path.split(".").at(-1)?.toLocaleLowerCase();
  return ext === "md" || ext === "markdown";
}

export function workspaceFileTree(files: readonly WorkspaceFile[]): WorkspaceFileNode[] {
  const roots = new Map<string, MutableWorkspaceFileNode>();
  for (const file of files) {
    const parts = file.path.split("/").filter(Boolean);
    let children = roots;
    let currentPath = "";
    for (const [index, name] of parts.entries()) {
      currentPath = currentPath ? `${currentPath}/${name}` : name;
      let node = children.get(name);
      if (!node) {
        node = { id: currentPath, name, children: new Map() };
        children.set(name, node);
      }
      if (index === parts.length - 1) {
        node.path = file.directory ? undefined : file.path;
        if (file.directory) node.directory = true;
      }
      children = node.children;
    }
  }
  return finalizeWorkspaceNodes(roots);
}

function finalizeWorkspaceNodes(nodes: Map<string, MutableWorkspaceFileNode>): WorkspaceFileNode[] {
  return [...nodes.values()]
    .sort((left, right) => Number(Boolean(left.path)) - Number(Boolean(right.path)) || left.name.localeCompare(right.name))
    .map((node) => ({
      id: node.id,
      name: node.name,
      ...(node.path ? { path: node.path } : {}),
      ...(node.directory ? { directory: true as const } : {}),
      ...(node.directory || node.children.size > 0 ? { children: finalizeWorkspaceNodes(node.children) } : {}),
    }));
}

/** A file's icon from its extension, tinted with the kind of file it is. */
function fileIcon(name: string): { icon: IconComponent; tone: string } {
  const extension = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  if (["ts", "tsx", "js", "jsx", "mjs", "cjs", "gd", "cs", "py"].includes(extension)) return { icon: FileCode2, tone: "code" };
  if (["css", "scss"].includes(extension)) return { icon: FileStyle, tone: "video" };
  if (["html", "htm"].includes(extension)) return { icon: Globe2, tone: "data" };
  if (["json", "toml", "yaml", "yml"].includes(extension)) return { icon: FileCode2, tone: "audio" };
  if (["md", "txt"].includes(extension)) return { icon: FileDocument, tone: "document" };
  if (["png", "jpg", "jpeg", "webp", "svg", "gif"].includes(extension)) return { icon: ImageIcon, tone: "image" };
  if (["mp3", "ogg", "wav"].includes(extension)) return { icon: Music2, tone: "audio" };
  return { icon: FilePlain, tone: "text" };
}

function WorkspaceTreeNode({ node, style, onContextMenu }: NodeRendererProps<WorkspaceFileNode> & {
  onContextMenu?: (node: NodeRendererProps<WorkspaceFileNode>["node"], event: React.MouseEvent<HTMLDivElement>) => void;
}) {
  const folder = Boolean(node.data.directory || !node.isLeaf);
  const expandable = folder;
  return (
    <div className={`file-tree-node${node.isSelected ? " file-tree-node-selected" : ""}`} style={style} title={node.id} onContextMenu={(event) => onContextMenu?.(node, event)}>
      {expandable ? <button
        className={`file-tree-toggle${node.isOpen ? " file-tree-toggle-open" : ""}`}
        type="button"
        tabIndex={-1}
        aria-label={node.isOpen ? t("workspace.collapse", { name: node.data.name }) : t("workspace.expand", { name: node.data.name })}
        onClick={(event) => {
          event.stopPropagation();
          node.toggle();
        }}
      >
        <ChevronRight size="sm" aria-hidden="true" />
      </button> : <span className="file-tree-spacer" />}
      {folder ? (
        node.isOpen
          ? <FolderOpen className="file-tree-folder-icon" size="sm" aria-hidden="true" />
          : <Folder className="file-tree-folder-icon" size="sm" aria-hidden="true" />
      ) : (() => {
        const { icon: Icon, tone } = fileIcon(node.data.name);
        return <Icon className={`file-tree-file-icon tone-${tone}`} size={14} aria-hidden="true" />;
      })()}
      <span>{node.data.name}</span>
    </div>
  );
}

function useElementHeight(element: HTMLElement | null): number {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    if (!element) return;
    // Hidden, it measures 0. Keeping the last size keeps what it holds mounted,
    // such as the file tree's open folders.
    const update = () => {
      if (element.clientHeight) setHeight(element.clientHeight);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return height;
}

/** The project's own media; each plugin source's tab is its id, as `publisher/name:source`, which never reads this. */
const PROJECT_ASSETS = "project";

/** Assets beside an asset canvas, which has no game workspace to list its files: listed again each time it shows. */
export function AssetsPanel({ projectId, shown, revision, onShowInCode, onFilesChanged, onControllerReady }: {
  projectId: string;
  shown: boolean;
  revision: number;
  onShowInCode: (path: string) => void;
  onFilesChanged: () => void;
  onControllerReady?: (controller: AssetsEditorController | undefined) => void;
}) {
  const [files, setFiles] = useState<WorkspaceFile[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    if (!shown) return;
    let disposed = false;
    setLoading(true);
    setError(undefined);
    void listWorkspaceFiles(projectId)
      .then((result) => { if (!disposed) setFiles(result); }, (cause: unknown) => { if (!disposed) setError(errorMessage(cause)); })
      .finally(() => { if (!disposed) setLoading(false); });
    return () => { disposed = true; };
  }, [projectId, shown, revision]);
  return <section className="viewer-pane coding-workspace" data-active-tab="assets" aria-label={t("workspace.label")}>
    <AssetsView projectId={projectId} files={files.filter((file) => file.mediaType && !file.directory)} loading={loading} error={error}
      revision={revision} onShowInCode={onShowInCode} onFilesChanged={onFilesChanged} onControllerReady={onControllerReady} />
  </section>;
}

/**
 * The project's media and, when plugins offer them, tabs for their sources:
 * searching one and adding a result puts it in the project.
 */
export function AssetsView(props: {
  projectId?: string;
  files: WorkspaceFile[];
  loading: boolean;
  error?: string;
  revision: number;
  onShowInCode: (path: string) => void;
  /** Lists the project's files again, as after an add or a trim. */
  onFilesChanged?: () => void;
  onControllerReady?: (controller: AssetsEditorController | undefined) => void;
}) {
  const generation = useReadyRuntimeGeneration();
  const [sources, setSources] = useState<LibrarySource[]>([]);
  const [tab, setTab] = useState(PROJECT_ASSETS);
  const [query, setQuery] = useState("");
  // Each source's results added here, by item, for as long as the panel is open.
  const [added, setAdded] = useState<ReadonlyMap<string, ReadonlyMap<string, string>>>(new Map());
  const [shown, setShown] = useState<{ path: string }>();
  // A source that fails to list is left out; the project's own tab still works.
  useEffect(() => {
    let current = true;
    listLibrarySources().then((next) => {
      if (!current) return;
      setSources(next);
      // A source whose plugin went off, or away, searches afresh when it comes back.
      forgetSourceSearches((id) => next.some((candidate) => candidate.id === id));
    }, () => { if (current) setSources([]); });
    return () => { current = false; };
  }, [generation]);
  // A source whose plugin is turned off or removed takes the panel back to the project.
  const source = props.projectId ? sources.find((candidate) => candidate.id === tab) : undefined;
  const tabs = sources.length && props.projectId ? <Tabs label={t("assetSources.tabs")} value={source ? source.id : PROJECT_ASSETS} onChange={setTab} tabs={[
    { value: PROJECT_ASSETS, label: t("assetSources.thisProject") },
    ...sources.map((candidate) => ({ value: candidate.id, label: candidate.title })),
  ]} /> : null;
  if (!source) return <ProjectAssets {...props} tabs={tabs} shown={shown} onSwitchToProject={() => setTab(PROJECT_ASSETS)} />;
  return (
    <div className="assets-view">
      <div className="library-filter-row assets-filter-row">{tabs}</div>
      <AssetSourceBrowser key={source.id} source={source} query={query} projectId={props.projectId!}
        search={<div className="assets-search"><SearchInput size="sm" value={query} onChange={setQuery} label={t("assets.search")} placeholder={t("assets.search")} /></div>}
        added={added.get(source.id) ?? new Map()}
        onAdded={(item, path) => {
          setAdded((current) => new Map(current).set(source.id, new Map(current.get(source.id)).set(item, path)));
          props.onFilesChanged?.();
        }}
        onShow={(path) => {
          // A file deleted since it was added is added again instead.
          if (!props.loading && !props.files.some((file) => file.path === path)) {
            setAdded((current) => new Map(current).set(source.id, new Map([...current.get(source.id) ?? []].filter(([, kept]) => kept !== path))));
            return;
          }
          setTab(PROJECT_ASSETS);
          setShown({ path });
        }} />
    </div>
  );
}

function ProjectAssets({
  projectId,
  files,
  loading,
  error,
  revision,
  onShowInCode,
  tabs,
  shown,
  onFilesChanged,
  onControllerReady,
  onSwitchToProject,
}: {
  projectId?: string;
  files: WorkspaceFile[];
  loading: boolean;
  error?: string;
  revision: number;
  onShowInCode: (path: string) => void;
  tabs: ReactNode;
  /** An asset to open, as one just added from a source; a new object opens it again. */
  shown?: { path: string };
  onFilesChanged?: () => void;
  onControllerReady?: (controller: AssetsEditorController | undefined) => void;
  onSwitchToProject?: () => void;
}) {
  const [mediaFilter, setMediaFilter] = useState<MediaFilter>("all");
  const [query, setQuery] = useState("");
  const [selectedPath, setSelectedPath] = useState<string>();
  const [filters, setFilters] = useState<ProjectAssetFilters>({});
  const [sort, setSort] = useAssetSort("ohmygame:project-assets-sort");
  const latestAssets = useRef({ selectedPath, mediaFilter, query });
  latestAssets.current = { selectedPath, mediaFilter, query };
  useEffect(() => {
    if (!onControllerReady) return;
    onControllerReady({
      getState: () => ({
        ...(latestAssets.current.selectedPath ? { selectedPath: latestAssets.current.selectedPath } : {}),
        mediaFilter: latestAssets.current.mediaFilter,
        query: latestAssets.current.query,
      }),
      select({ path: targetPath, mediaFilter: nextFilter, query: nextQuery }) {
        onSwitchToProject?.();
        const appliedFilter = nextFilter ?? (targetPath ? "all" : latestAssets.current.mediaFilter);
        const appliedQuery = nextQuery ?? (targetPath ? "" : latestAssets.current.query);
        if (nextFilter !== undefined || targetPath) setMediaFilter(appliedFilter);
        if (nextQuery !== undefined || targetPath) {
          setQuery(appliedQuery);
          if (targetPath) setFilters({});
        }
        const appliedPath = targetPath === undefined ? latestAssets.current.selectedPath : targetPath ?? undefined;
        if (targetPath !== undefined) setSelectedPath(appliedPath);
        return {
          ...(appliedPath ? { selectedPath: appliedPath } : {}),
          mediaFilter: appliedFilter,
          query: appliedQuery,
        };
      },
    });
    return () => onControllerReady(undefined);
  }, [onControllerReady, onSwitchToProject]);
  // Of OhMyGame's own folder, only its media and the images sent in conversations are assets; the project's panels show in Code.
  const assets = useMemo(() => files.filter(hasMediaType).filter((file) => !isProjectDataPath(file.path) || isProjectMediaPath(file.path)).map((file) => ({ ...file, projectId: projectId ?? "", revision })), [files, projectId, revision]);
  // Laid out as the Library page: kind tabs with counts, the source and use
  // filters beside them, and tiles below.
  const narrowed = useMemo(() => filterAssets(assets, "all", query, filters), [assets, query, filters]);
  const visibleAssets = useMemo(() => sortAssets(mediaFilter === "all" ? narrowed : narrowed.filter((asset) => asset.mediaType === mediaFilter), sort), [narrowed, mediaFilter, sort]);
  const selectedAsset = assets.find((asset) => asset.path === selectedPath);
  const filtered = Boolean(query.trim()) || (filters.origin ?? "all") !== "all" || (filters.purpose ?? "all") !== "all" || (filters.period ?? "all") !== "all";
  const resetFilters = () => { setQuery(""); setFilters({}); };
  // One just added from a source opens once its file is listed, past any filter.
  useEffect(() => {
    if (!shown) return;
    setMediaFilter("all");
    resetFilters();
    setSelectedPath(shown.path);
  }, [shown]);

  const empty = loading && files.length === 0 ? <WorkspaceState loading label={t("workspace.loadingAssets")} />
    : error ? <WorkspaceState error={error} />
    : !projectId || assets.length === 0 ? <WorkspaceState icon={<Palette size="md" />} label={t("workspace.noMedia")} description={t("workspace.noMediaHint")} />
    : undefined;
  if (empty) return tabs ? <div className="assets-view"><div className="library-filter-row assets-filter-row">{tabs}</div>{empty}</div> : empty;
  // Only the kinds the project has get a tab, and one kind needs none; a
  // tile names its kind and source only where those differ between assets.
  const kinds = ASSET_KINDS.filter((kind) => kind === mediaFilter || assets.some((asset) => asset.mediaType === kind));
  const showKind = mediaFilter === "all" && kinds.length > 1;
  const showOrigin = new Set(assets.map((asset) => asset.origin ?? "workspace")).size > 1;
  return (
    <div className="assets-view">
      {tabs ? <div className="library-filter-row assets-filter-row">{tabs}</div> : null}
      <div className="library-filter-row assets-filter-row">
        {kinds.length > 1 || mediaFilter !== "all" ? <Tabs variant="pills" label={t("assets.mediaTypes")} value={mediaFilter} onChange={setMediaFilter} tabs={[
          { value: "all", label: t("assets.filter.all"), icon: <Layers3 size="sm" />, count: narrowed.length },
          ...kinds.map((kind) => ({ value: kind, label: t(`assets.filter.${kind}`), icon: <CategoryMark category={kind} />, count: narrowed.filter((asset) => asset.mediaType === kind).length })),
        ]} /> : null}
        <span className="library-filter-spacer" />
        <div className="assets-search"><SearchInput size="sm" value={query} onChange={setQuery} label={t("assets.search")} placeholder={t("assets.search")} /></div>
        <ProjectAssetFilterRow assets={assets} filters={filters} onChange={setFilters} />
        {filtered ? <Button size="sm" variant="ghost" onClick={resetFilters}>{t("libraryFilters.reset")}</Button> : null}
        <AssetSortSelect value={sort} onChange={setSort} />
      </div>
      {visibleAssets.length ? <div className="library-tiles">{visibleAssets.map((asset) => (
        <ProjectAssetTile key={asset.path} asset={asset} sort={sort} showKind={showKind} showOrigin={showOrigin} selected={selectedPath === asset.path} onOpen={() => setSelectedPath(asset.path)} />
      ))}</div> : <Empty title={t("assets.noMatch")} action={filtered ? <Button size="sm" onClick={resetFilters}>{t("libraryFilters.reset")}</Button> : undefined} />}
      {selectedAsset ? <WorkspaceAssetDialog
        asset={selectedAsset}
        onClose={() => setSelectedPath(undefined)}
        onShowInCode={() => { setSelectedPath(undefined); onShowInCode(selectedAsset.path); }}
        // A recording, or any video, is cut down here; the kept part is a new video beside it.
        trimmer={selectedAsset.mediaType === "video" && projectId ? {
          loadSource: () => getWorkspaceAsset(projectId, selectedAsset.path),
          onSave: async (video) => {
            const { file, mediaType } = trimmedVideoFile(video, fileName(selectedAsset.path));
            const saved = await uploadProjectMedia(projectId, file, mediaType);
            onFilesChanged?.();
            setSelectedPath(saved.path);
          },
        } : undefined}
      /> : null}
    </div>
  );
}

const ASSET_KINDS = ["image", "video", "audio", "model"] as const;

/**
 * A project asset as a Library tile: the value it is sorted by below the
 * preview, then its kind and where it came from when the list mixes them. A
 * reference always says so.
 */
function ProjectAssetTile({ asset, sort, showKind, showOrigin, selected, onOpen }: { asset: BrowsableAsset; sort: AssetSort; showKind: boolean; showOrigin: boolean; selected: boolean; onOpen: () => void }) {
  const [tile, visible] = useNearViewport<HTMLButtonElement>(asset.mediaType !== "model");
  const extension = fileExtension(asset.path).slice(1).toUpperCase();
  const meta = [
    assetSortDetail(asset, sort),
    showKind ? mediaTypeLabel(asset.mediaType) : undefined,
    asset.purpose === "reference" ? t("assets.reference") : showOrigin ? libraryAssetOriginLabel(asset.origin) : undefined,
  ].filter(Boolean).join(" · ");
  return <MediaTile ref={tile} category={asset.mediaType} name={fileName(asset.path)} selected={selected} onClick={onOpen}
    meta={meta || undefined}
    preview={asset.mediaType === "audio"
      ? <span className="library-file-mark"><CategoryMark category="audio" size={22} />{extension ? <small>{extension}</small> : null}</span>
      : <AssetThumbnail asset={asset} visible={visible} />} />;
}

/** A panel's loading, failed, or nothing-here state; `art` is a game icon for a panel that has nothing yet. */
function WorkspaceState({ title, label, description, error, loading, icon, art, detailsApart }: { title?: string; label?: string; description?: string; error?: string; loading?: boolean; icon?: ReactNode; art?: ReactNode; detailsApart?: boolean }) {
  // A long message, such as a build's output, shows its first line; the rest is in the details.
  const text = error ?? label ?? "";
  const [first, details] = splitMessage(text);
  // With a title of its own, such as a failed preview's, the message reads under it instead of as it.
  return <Empty fill tone={error ? "error" : undefined} art={art}
    icon={loading ? <Spinner size="md" /> : error ? <TriangleAlert size="md" /> : icon}
    title={title ?? (details ? first : text)}
    description={title ? first : description}
    details={detailsApart ? undefined : details} />;
}

/** A long message, such as a build's output: its first line, and the rest for its details. */
function splitMessage(text: string): [string, string | undefined] {
  const [first = "", ...rest] = text.split("\n");
  return [first, rest.join("\n").trim() || undefined];
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
