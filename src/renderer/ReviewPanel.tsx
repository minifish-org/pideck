import { parsePatchFiles, type CodeViewLineSelection, type FileDiffMetadata } from "@pierre/diffs";
import { CodeView, FileDiff, Virtualizer, WorkerPoolContextProvider, type CodeViewHandle, type FileDiffOptions } from "@pierre/diffs/react";
import DiffWorker from "@pierre/diffs/worker/worker.js?worker";
import { ArrowLeft, ArrowUpRight } from "lucide-react";
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import type { Project, ReviewFileContents } from "../shared/api";
import { createReview, reviewError as message } from "../ui/review";
import { fileDescription, fileStatus, reviewFiles, ReviewView } from "../ui/ReviewView";
import type { UiNode } from "../ui/jsx-runtime";
import { Icon } from "./Icons";
import { useAppearance } from "./appearance";
import { diffContainsLine, fileLineCount } from "./review-target";
import "./workspace.css";

type DiffStyle = "unified" | "split";
type DiffLayout = "auto" | DiffStyle;
const splitMinimumWidth = 700;
const workerOptions = { workerFactory: () => new DiffWorker(), poolSize: 1, mainThreadMaxCharacters: 12_000 };
const highlighterOptions = {
  theme: { dark: "github-dark-default", light: "github-light-default" },
  preferredHighlighter: "shiki-js", lineDiffType: "word-alt", tokenizeMaxLineLength: 2_000,
} as const;
const diffOptions = {
  ...highlighterOptions,
  // Primer Light already supplies complete line and gutter backgrounds.
  // Keep Pierre's dark blend, but use the light backgrounds directly.
  unsafeCSS: '[data-line-type="change-addition"], [data-line-type="change-deletion"] { --mix-light: 0%; }',
  enableLineSelection: true,
  hunkSeparators: "line-info",
  maxLineDiffLength: 300,
} satisfies FileDiffOptions<undefined, undefined>;
let patchId = 0;

function usePatch(patch: string | null | undefined) {
  return useMemo(() => {
    if (!patch || patch.length > 512 * 1024) return [];
    try {
      return parsePatchFiles(patch, {
        cacheKeyPrefix: `pideck-${++patchId}`, throwOnError: true,
        disableLineMatching: patch.split("\n", 5_001).length > 5_000,
      })
        .flatMap(parsed => parsed.files);
    } catch {
      return [];
    }
  }, [patch]);
}

function PatchView({ patch, files, style, wrap }: { patch: string; files: FileDiffMetadata[]; style: DiffStyle; wrap: boolean }) {
  const appearance = useAppearance();
  if (files.length === 0 || files.every(file => file.hunks.length === 0)) {
    return <pre className="workspace-raw-patch">{patch}</pre>;
  }
  return files.map((file, index) => <FileDiff key={file.cacheKey ?? index} fileDiff={file} className="workspace-diff" options={{
    ...diffOptions,
    themeType: appearance,
    diffStyle: style,
    overflow: wrap ? "wrap" : "scroll",
    disableFileHeader: files.length === 1,
  }} />);
}

function LinkedPatchView({ files, style, line, selectionVersion }: {
  files: FileDiffMetadata[]; style: DiffStyle; line: number; selectionVersion?: number;
}) {
  const appearance = useAppearance();
  const viewer = useRef<CodeViewHandle<undefined, undefined>>(null);
  const items = useMemo(() => files.map((fileDiff, index) => ({
    id: fileDiff.cacheKey ?? String(index), type: "diff" as const, fileDiff,
  })), [files]);
  const id = items.findLast(item => diffContainsLine([item.fileDiff], line))?.id;
  useEffect(() => {
    if (!id) return;
    viewer.current?.setSelectedLines({ id, range: { start: line, end: line, side: "additions" } });
    viewer.current?.scrollTo({ type: "line", id, lineNumber: line, side: "additions", align: "center" });
  }, [id, line, selectionVersion]);
  return <CodeView ref={viewer} className="workspace-review-scroll workspace-diff" items={items}
    options={{ ...diffOptions, hunkSeparators: "line-info", themeType: appearance, diffStyle: style,
      overflow: "wrap", disableFileHeader: files.length === 1 }} />;
}

type PreviewPosition = { top: number; line?: number; offset?: number };

function FilePreview({ projectId, path, line, selectionVersion, revision, visible, initialPosition, onScrollPosition }: {
  projectId: string; path: string; line?: number; selectionVersion?: number; revision: number; visible: boolean; initialPosition?: PreviewPosition;
  onScrollPosition: (position: PreviewPosition) => void;
}) {
  const [result, setResult] = useState<{ value?: ReviewFileContents; error?: string }>();
  const [attempt, setAttempt] = useState(0);
  const [reading, setReading] = useState(true);
  useEffect(() => {
    if (!visible) return;
    const scope = { projectId, path, requestId: crypto.randomUUID() };
    let active = true;
    setReading(true);
    void window.pideck.invoke("review:file", scope).then(
      value => { if (active) { setResult({ value }); setReading(false); } },
      cause => { if (active) { setResult({ error: message(cause) }); setReading(false); } },
    );
    return () => {
      active = false;
      void window.pideck.invoke("review:file-cancel", { projectId, requestId: scope.requestId }).catch(() => {});
    };
  }, [projectId, path, revision, visible, attempt]);
  if (!result) return <p className="workspace-empty" role="status">Reading file…</p>;
  if (result.error) return <ReviewIssue message={result.error} onRetry={() => setAttempt(current => current + 1)} />;
  const contents = result.value?.contents;
  if (contents === null || contents === undefined) return <p className="workspace-empty" role="status">{result.value?.reason}</p>;
  return <PreviewContents path={path} contents={contents} line={line} reading={reading}
    selectionVersion={selectionVersion} initialPosition={initialPosition} visible={visible} onScrollPosition={onScrollPosition} />;
}

function PreviewContents({ path, contents, line, selectionVersion, reading, initialPosition, visible, onScrollPosition }: {
  path: string; contents: string; line?: number; selectionVersion?: number; reading: boolean; initialPosition?: PreviewPosition;
  visible: boolean; onScrollPosition: (position: PreviewPosition) => void;
}) {
  const appearance = useAppearance();
  const viewer = useRef<CodeViewHandle<undefined, undefined>>(null);
  const container = useRef<HTMLDivElement | null>(null);
  const shown = useRef(visible);
  const readingPosition = useRef(initialPosition);
  const resumedLocation = useRef(initialPosition !== undefined);
  const restoring = useRef(false);
  const restoreFrame = useRef<number | undefined>(undefined);
  const scrollAppearance = useRef(appearance);
  const rememberPosition = useCallback((top: number) => {
    const instance = viewer.current?.getInstance();
    const item = instance?.getRenderedItems().find(item => item.id === path && item.type === "file");
    const itemTop = instance?.getTopForItem(path);
    const anchor = item?.type === "file" && itemTop !== undefined ? item.instance.getNumericScrollAnchor(top - itemTop) : undefined;
    const position = { top, ...(anchor && itemTop !== undefined ? { line: anchor.lineNumber, offset: itemTop + anchor.top - top } : {}) };
    readingPosition.current = position;
    onScrollPosition(position);
  }, [onScrollPosition, path]);
  const restorePosition = useCallback(() => {
    if (!shown.current || !restoring.current || restoreFrame.current !== undefined
      || readingPosition.current === undefined || !container.current?.clientHeight) return;
    restoreFrame.current = requestAnimationFrame(() => {
      restoreFrame.current = undefined;
      if (!container.current?.clientHeight || readingPosition.current === undefined) return;
      const instance = viewer.current?.getInstance();
      if (!instance) return;
      const target = readingPosition.current;
      const item = instance.getRenderedItems().find(item => item.id === path && item.type === "file");
      const itemTop = instance.getTopForItem(path);
      const position = target.line !== undefined && item?.type === "file" ? item.instance.getLinePosition(target.line) : undefined;
      const desiredTop = position && itemTop !== undefined ? itemTop + position.top - (target.offset ?? 0) : target.top;
      const boundedTop = Math.max(0, Math.min(desiredTop, instance.getScrollHeight() - instance.getHeight()));
      if (Math.abs(instance.getScrollTop() - boundedTop) <= 1) return;
      if (target.line !== undefined) {
        viewer.current?.scrollTo({ type: "line", id: path, lineNumber: target.line, align: "start", offset: target.offset, behavior: "instant" });
      } else viewer.current?.scrollTo({ type: "position", position: target.top, behavior: "instant" });
    });
  }, [path]);
  const resumeReading = useCallback(() => {
    restoring.current = false;
    if (restoreFrame.current !== undefined) cancelAnimationFrame(restoreFrame.current);
    restoreFrame.current = undefined;
    const top = viewer.current?.getInstance()?.getScrollTop();
    if (top !== undefined) rememberPosition(top);
  }, [rememberPosition]);
  useLayoutEffect(() => {
    shown.current = visible;
    restoring.current = true;
    scrollAppearance.current = appearance;
    if (visible && readingPosition.current !== undefined) restorePosition();
    else if (visible) restoring.current = false;
    return () => {
      if (restoreFrame.current !== undefined) cancelAnimationFrame(restoreFrame.current);
      restoreFrame.current = undefined;
    };
  }, [appearance, restorePosition, visible]);
  useEffect(() => {
    const element = container.current;
    if (!visible || !element) return;
    const onKey = (event: KeyboardEvent) => {
      if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) resumeReading();
    };
    element.addEventListener("wheel", resumeReading, { passive: true });
    element.addEventListener("pointerdown", resumeReading);
    element.addEventListener("keydown", onKey);
    return () => {
      element.removeEventListener("wheel", resumeReading);
      element.removeEventListener("pointerdown", resumeReading);
      element.removeEventListener("keydown", onKey);
    };
  }, [resumeReading, visible]);
  const onRendered = useCallback(() => {
    if (restoring.current) restorePosition();
    else if (shown.current) {
      if (restoreFrame.current !== undefined) cancelAnimationFrame(restoreFrame.current);
      restoreFrame.current = requestAnimationFrame(() => {
        restoreFrame.current = undefined;
        if (!shown.current || restoring.current) return;
        const top = viewer.current?.getInstance()?.getScrollTop();
        if (top !== undefined) rememberPosition(top);
      });
    }
  }, [rememberPosition, restorePosition]);
  const items = useMemo(() => [{ id: path, type: "file" as const,
    file: { name: path, contents, cacheKey: `pideck-file-${++patchId}` } }], [path, contents]);
  const lineCount = fileLineCount(contents);
  const lineExists = line !== undefined && line <= lineCount;
  const [selectedLines, setSelectedLines] = useState<CodeViewLineSelection | null>(() => lineExists && line !== undefined
    ? { id: path, range: { start: line, end: line } } : null);
  const lastLocation = useRef<{ line?: number; selectionVersion?: number; lineExists: boolean;
    instance: ReturnType<CodeViewHandle<undefined, undefined>["getInstance"]> } | undefined>(undefined);
  useEffect(() => {
    if (!visible || reading) return;
    const instance = viewer.current?.getInstance();
    if (!instance) return;
    const previous = lastLocation.current;
    const sameLocation = previous ? previous.line === line && previous.selectionVersion === selectionVersion : resumedLocation.current;
    if (previous?.instance === instance && previous.line === line
      && previous.selectionVersion === selectionVersion && previous.lineExists === lineExists) return;
    lastLocation.current = { line, selectionVersion, lineExists, instance };
    if (!lineExists || line === undefined) {
      if (!sameLocation) setSelectedLines(null);
      return;
    }
    if (!sameLocation) {
      setSelectedLines({ id: path, range: { start: line, end: line } });
      resumeReading();
      viewer.current?.scrollTo({ type: "line", id: path, lineNumber: line, align: "center", behavior: "instant" });
    }
  }, [items, line, lineExists, path, reading, resumeReading, selectionVersion, visible]);
  return <>
    {!reading && line !== undefined && !lineExists && <p className="workspace-empty" role="status">Line {line} is not in this file.</p>}
    {!contents ? <p className="workspace-empty">Empty file.</p>
      : visible && <WorkerPoolContextProvider poolOptions={workerOptions} highlighterOptions={highlighterOptions}>
          <CodeView ref={viewer} className="workspace-review-scroll workspace-diff" items={items}
            selectedLines={selectedLines} onSelectedLinesChange={setSelectedLines}
            containerRef={element => {
              container.current = element;
              if (element) {
                element.dataset.filePreview = path;
                element.setAttribute("aria-busy", String(reading));
              }
            }}
            onScroll={position => {
              if (visible && !restoring.current && scrollAppearance.current === appearance) rememberPosition(position);
            }}
            options={{ ...highlighterOptions, enableLineSelection: true, themeType: appearance, overflow: "wrap", disableFileHeader: true,
              onPostRender: onRendered }} />
        </WorkerPoolContextProvider>}
  </>;
}

function ChangeCount({ files }: { files: FileDiffMetadata[] }) {
  let added = 0;
  let removed = 0;
  for (const { hunks } of files) for (const hunk of hunks) {
    added += hunk.additionLines;
    removed += hunk.deletionLines;
  }
  if (!added && !removed) return null;
  return <span className="workspace-change-count" role="group" aria-label={`${added} added, ${removed} removed`}>
    <span>+{added}</span> <span>−{removed}</span>
  </span>;
}

function ReadOnlyFile() {
  return <span className="workspace-panel-meta" role="img" title="Read-only project file" aria-label="Read-only project file"><Icon name="lock" /></span>;
}

export function InlineDiff({ patch, onOpen }: { patch: string; onOpen: () => void }) {
  const isSmall = patch.length <= 16_384 && patch.split("\n", 46).length <= 45;
  if (!isSmall) {
    return <button type="button" className="workspace-inline-open" onClick={onOpen}>
      Open in Changes <ArrowUpRight size={13} aria-hidden="true" />
    </button>;
  }
  return <InlinePatch patch={patch} />;
}

function InlinePatch({ patch }: { patch: string }) {
  const files = usePatch(patch);
  return <div className="workspace-inline">
    <div className="workspace-inline-header"><ChangeCount files={files} /></div>
    <div className="workspace-inline-scroll"><PatchView patch={patch} files={files} style="unified" wrap={false} /></div>
  </div>;
}

// Read-only reply patches share exactly the same parser, themes and inline
// emphasis as real tool diffs, but have no apply or working-tree actions.
export function ReplyDiff({ patch, split = false, wrap = false }: { patch: string; split?: boolean; wrap?: boolean }) {
  const files = usePatch(patch);
  return <WorkerPoolContextProvider poolOptions={workerOptions} highlighterOptions={highlighterOptions}>
    <div className="markdown-diff-view"><PatchView patch={patch} files={files} style={split ? 'split' : 'unified'} wrap={wrap} /></div>
  </WorkerPoolContextProvider>;
}

type ReviewPanelProps = {
  project: Project;
  visible: boolean;
  overlay: boolean;
  onClose: () => void;
  selectedPath?: string;
  selectedPatch?: string;
  selectedLine?: number;
  onSelectWorkingTreeFile: (path: string) => void;
  rememberedPath?: string;
  onRememberPath?: (path: string | undefined) => void;
  refreshVersion?: number;
  selectionVersion?: number;
};
function ReviewIssue({ message, onRetry }: { message: string; onRetry: () => void }) {
  return <div className="workspace-empty workspace-review-issue">
    <span role="alert">{message}</span>
    <button type="button" className="workspace-action" onClick={onRetry}>Retry</button>
  </div>;
}

export function ReviewPanel(props: ReviewPanelProps) {
  return <ProjectReview key={props.project.id} {...props} />;
}

function ProjectReview({ project, visible, overlay, onClose, selectedPath, selectedPatch, selectedLine, onSelectWorkingTreeFile,
  rememberedPath, onRememberPath, refreshVersion, selectionVersion }: ReviewPanelProps) {
  const [review] = useState(() => createReview(window.pideck, project, {
    selection: { path: selectedPath, patch: selectedPatch, line: selectedLine, version: selectionVersion },
    rememberedPath, rememberPath: onRememberPath, onSelectFile: onSelectWorkingTreeFile,
  }));
  const state = useSyncExternalStore(review.subscribe, review.getState);
  const { file, files, filter, patch, currentPath, currentResult, requestedGitPath, revision, list, path,
    missingRequestedFile, readingDiff, showMessagePatch, messagePath, selection } = state;
  const [layout, setLayout] = useState<DiffLayout>("auto");
  const [wide, setWide] = useState(false);
  const [previewSelection, setPreviewSelection] = useState<{ path: string; selectionVersion?: number }>();
  const panel = useRef<HTMLElement>(null);
  const nav = useRef<HTMLElement>(null);
  const scrollPositions = useRef(new Map<string, number>());
  const previewPositions = useRef(new Map<string, { version?: number; position: PreviewPosition }>());
  const lastRefreshVersion = useRef(refreshVersion);
  const style = layout === "auto" ? (wide ? "split" : "unified") : layout;
  const parsed = usePatch(patch);
  const previewPath = requestedGitPath && requestedGitPath === path
    && ((previewSelection?.path === requestedGitPath && previewSelection.selectionVersion === selection.version)
      || list?.error || missingRequestedFile || (selection.line !== undefined && currentResult
      && !diffContainsLine(parsed, selection.line))) ? requestedGitPath : undefined;
  const view = reviewFiles(state, previewPath);
  const diffKey = showMessagePatch ? `chat-${selection.version}-${view.displayed}` : `git-${view.displayed}`;
  const scrollKey = previewPath ? `file-${previewPath}` : diffKey;
  const savedPreview = previewPositions.current.get(scrollKey);
  const rememberPreviewScroll = useCallback((position: PreviewPosition) => {
    previewPositions.current.set(scrollKey, { version: selection.version, position });
  }, [scrollKey, selection.version]);

  useEffect(() => {
    if (previewPath) setPreviewSelection(current => current?.path === previewPath && current.selectionVersion === selection.version
      ? current : { path: previewPath, selectionVersion: selection.version });
  }, [previewPath, selection.version]);

  useLayoutEffect(() => {
    const element = panel.current;
    if (!element) return;
    const resize = () => {
      if (element.clientWidth > 0) setWide(element.clientWidth >= splitMinimumWidth);
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const saved = scrollPositions.current.get(scrollKey);
    if (saved === undefined || !visible || previewPath) return;
    const scroller = panel.current?.querySelector<HTMLElement>(".workspace-review-scroll");
    if (scroller) scroller.scrollTop = saved;
  }, [previewPath, scrollKey, visible]);

  useEffect(() => {
    review.setSelection({ path: selectedPath, patch: selectedPatch, line: selectedLine, version: selectionVersion }, rememberedPath);
  }, [review, rememberedPath, selectedPath, selectedPatch, selectedLine, selectionVersion]);

  useEffect(() => {
    if (lastRefreshVersion.current === refreshVersion) return;
    lastRefreshVersion.current = refreshVersion;
    if (!visible) return;
    const timer = window.setTimeout(review.refresh, 140);
    return () => window.clearTimeout(timer);
  }, [review, refreshVersion, visible]);

  useEffect(() => {
    if (!visible) return;
    window.addEventListener("focus", review.refresh);
    review.open();
    return () => {
      review.close();
      window.removeEventListener("focus", review.refresh);
    };
  }, [review, visible]);

  useEffect(() => {
    if (visible && (overlay || selectionVersion !== undefined) && !panel.current?.contains(document.activeElement)) {
      panel.current?.focus({ preventScroll: true });
    }
  }, [overlay, selectionVersion, visible]);

  function retryReview() {
    panel.current?.focus({ preventScroll: true });
    review.retry();
  }

  function selectFile(next: string) {
    if (showMessagePatch && files.length === 1) panel.current?.focus({ preventScroll: true });
    setPreviewSelection(undefined);
    review.selectFile(next);
  }

  const layoutControl = !previewPath && parsed.some(item => item.hunks.length > 0) && <div className="workspace-layout">
    <select aria-label="Diff layout" title="Diff layout" value={layout}
      onChange={event => setLayout(event.target.value as DiffLayout)}>
      <option value="auto">Auto layout</option>
      <option value="unified">Unified</option>
      <option value="split">Side by side</option>
    </select>
    <Icon name="down" width={12} height={12} />
  </div>;
  const changeCount = previewPath ? <ReadOnlyFile /> : <ChangeCount files={parsed} />;
  function renderReview(node: UiNode): ReactNode {
    if (node.kind === "column" || node.kind === "row") {
      const children = node.props.children.map((child, index) =>
        <Fragment key={child.key ?? index}>{renderReview(child)}</Fragment>);
      switch (node.props.review) {
        case "title": return <header className="workspace-panel-header">
          {children}{view.selected && <>{changeCount}{layoutControl}</>}
        </header>;
        case "issue": return <div className="workspace-empty workspace-review-issue">{children}</div>;
        case "files": return <nav className="workspace-file-list" aria-label="Changed files" ref={nav} onKeyDown={event => {
          if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
          const items = Array.from(event.currentTarget.querySelectorAll("button"));
          const index = items.findIndex(item => item === document.activeElement);
          const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
            : Math.min(items.length - 1, Math.max(0, index + (event.key === "ArrowDown" ? 1 : -1)));
          event.preventDefault();
          items[next]?.focus();
          items[next]?.click();
        }}>{children}</nav>;
        case "selection": return <div className="workspace-diff-header">{children}{changeCount}{layoutControl}</div>;
        case "document": return previewPath || patch ? children
          : !list?.error && <div className="workspace-review-scroll">{children}</div>;
        default: return children;
      }
    }
    if (node.kind === "button") {
      const { review: action, label, onPress, selected } = node.props;
      if (action?.action === "close") return <button type="button" className="workspace-icon-button workspace-back" onClick={onPress}
        aria-label={label} title="Back to chat (Esc)"><ArrowLeft size={17} aria-hidden="true" /></button>;
      if (action?.action === "file") {
        const label = fileDescription(action.file);
        return <button key={node.key} type="button" title={label} aria-label={label}
          tabIndex={action.tabStop ? 0 : -1} aria-current={selected ? "true" : undefined} onClick={onPress}>
          <Icon name="file" className="workspace-file-icon" />
          <FileLabel path={action.file.path} />
          <FileStatus status={action.file.status} />
        </button>;
      }
      return <button type="button" className="workspace-action" onClick={onPress}>{label}</button>;
    }
    if (node.kind === "textarea") return <div className="workspace-file-filter">
      <input type="search" value={node.props.value} placeholder={node.props.placeholder} aria-label={node.props.label}
        onChange={event => node.props.onChange(event.target.value)} onKeyDown={event => {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            nav.current?.querySelector<HTMLButtonElement>('button[tabindex="0"]')?.focus();
          }
        }} />
    </div>;
    if (node.kind !== "text") return null;
    const value = node.props.children;
    switch (node.props.review) {
      case "counts": case "chat": return <span className="workspace-panel-meta">{value}</span>;
      case "loading": return <p className="workspace-empty" role="status">{value}</p>;
      case "error": return <span role="alert">{value}</span>;
      case "empty": return <p className="workspace-empty">{value}</p>;
      case "filtered": return <p className="workspace-filter-empty">{value}</p>;
      case "diff-state": return <p className="workspace-empty" role={readingDiff ? "status" : undefined}>{value}</p>;
      case "path": return <h3 title={showMessagePatch ? `Patch from chat for ${messagePath}` : file ? fileDescription(file) : value}
        aria-description={file ? fileStatus(file.status) : undefined}>
        <Icon name="file" className="workspace-file-icon" />
        <FileLabel path={value} />
        {file && !view.show && <FileStatus status={file.status} />}
      </h3>;
      case "preview": return previewPath && <FilePreview key={previewPath} projectId={project.id} path={previewPath} line={selection.line}
        selectionVersion={selection.version} revision={revision} visible={visible}
        initialPosition={savedPreview?.version === selection.version ? savedPreview?.position : undefined} onScrollPosition={rememberPreviewScroll} />;
      case "patch": return <WorkerPoolContextProvider poolOptions={workerOptions} highlighterOptions={highlighterOptions}>
        {selection.line && currentPath === requestedGitPath && parsed.length > 0
          ? <LinkedPatchView key={diffKey} files={parsed} style={style} line={selection.line} selectionVersion={selection.version} />
          : <Virtualizer key={diffKey} className="workspace-review-scroll">
            <PatchView patch={value} files={parsed} style={style} wrap />
          </Virtualizer>}
      </WorkerPoolContextProvider>;
      default: return <h2>{value}</h2>;
    }
  }

  return <aside className="workspace-review" id="review-panel" ref={panel} tabIndex={-1} aria-label="Review changes"
    hidden={!visible} data-overlay={overlay || undefined} onScrollCapture={event => {
      if (visible && !previewPath && event.target instanceof HTMLElement && event.target.classList.contains("workspace-review-scroll")) {
        scrollPositions.current.set(scrollKey, event.target.scrollTop);
      }
    }} onKeyDown={event => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    if (event.target instanceof HTMLInputElement && filter) review.setFilter("");
    else onClose();
  }}>
    {renderReview(ReviewView({ state, review, previewPath, onClose: overlay ? onClose : undefined, retry: retryReview, selectFile }))}
  </aside>;
}

function FileStatus({ status }: { status: string }) {
  const code = status.trim();
  return <span className="workspace-file-status" data-status={code[0]} aria-hidden="true">{code}</span>;
}

function FileLabel({ path }: { path: string }) {
  const slash = path.lastIndexOf("/");
  const folder = slash > 0 ? path.slice(0, slash) : "";
  return <span className="workspace-file-label">
    <span className="workspace-file-name">{path.slice(slash + 1)}</span>
    {folder && <span className="workspace-file-detail">{folder}</span>}
  </span>;
}
