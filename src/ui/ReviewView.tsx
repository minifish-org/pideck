/** @jsxImportSource . */
import type { ReviewFile } from "../shared/api";
import { Button, Column, Row, Text, Textarea } from "./jsx-runtime";
import type { ReviewController, ReviewState } from "./review";

export type ReviewRegion = "title" | "issue" | "files" | "selection" | "document";
export type ReviewText = "counts" | "loading" | "error" | "filtered" | "path" | "chat" | "patch" | "preview" | "diff-state" | "empty";
export type ReviewAction =
  | { action: "close" | "refresh" | "retry" }
  | { action: "file"; file: ReviewFile; tabStop: boolean };
type FilePreviewActions = {
  input?: { value: string; focusRequest: number };
  error?: string; loading?: boolean; text?: string; line?: number;
  onOpen: () => void;
  onClose: () => void;
  onChange: (value: string) => void;
  onSubmit: () => void;
};

export function reviewFiles(state: ReviewState, previewPath?: string) {
  const { files, filter, currentPath, missingRequestedFile, showMessagePatch, messagePath, requestedGitPath } = state;
  const query = filter.trim().toLocaleLowerCase();
  const visible = files.filter(candidate => !query || candidate.path.toLocaleLowerCase().includes(query));
  const show = files.length > 1 || (files.length > 0 && (showMessagePatch || missingRequestedFile)) || Boolean(filter);
  return {
    visible, show, query,
    active: visible.find(candidate => candidate.path === currentPath) ?? visible[0],
    selected: show && visible.some(candidate => candidate.path === currentPath),
    displayed: previewPath ?? (showMessagePatch ? messagePath : currentPath ?? (missingRequestedFile ? requestedGitPath : undefined)),
  };
}

export function ReviewView({ state, review, previewPath, filePreview, onClose, closeFocus,
  retry, selectFile, showRefresh = false, refresh }: {
  state: ReviewState;
  review: ReviewController;
  previewPath?: string;
  filePreview?: FilePreviewActions;
  onClose?: () => void;
  closeFocus?: number;
  retry?: () => void;
  selectFile?: (path: string) => void;
  showRefresh?: boolean;
  refresh?: () => void;
}) {
  const view = reviewFiles(state, previewPath);
  const { list, files, filter, currentPath, currentResult, patch, readingDiff, showMessagePatch, watchError } = state;
  const { displayed } = view;
  const select = selectFile ?? review.selectFile;
  const tryAgain = retry ?? review.retry;
  const issue = !previewPath && (list?.error ?? (watchError && !currentResult?.error ? "Automatic updates are unavailable." : undefined));
  return <Column gap={1}>
    <Row key="title" review="title" gap={1}>
      {onClose && <Button label="Back to chat" focusRequest={closeFocus} review={{ action: "close" }} onPress={onClose} />}
      <Text variant="title">Changes</Text>
      {files.length > 0 && <Text variant="muted" review="counts">{`${files.length} ${files.length === 1 ? "file" : "files"}`}</Text>}
      {showRefresh && <Button label="Refresh changes" review={{ action: "refresh" }} onPress={refresh ?? review.refresh} />}
    </Row>
    {filePreview && <Row key="project-file-actions" gap={1}>
      <Button label="Open project file…" onPress={filePreview.onOpen} />
      {(previewPath || filePreview.input) && <Button label="Back to changes" onPress={filePreview.onClose} />}
    </Row>}
    {filePreview?.input && <Textarea key="project-file" label="Project file path" placeholder="Path or path#L1"
      value={filePreview.input.value} focusRequest={filePreview.input.focusRequest} readOnly={filePreview.loading}
      onChange={filePreview.onChange} onSubmit={filePreview.onSubmit} />}
    {filePreview?.loading && <Text variant="status">Reading project file…</Text>}
    {filePreview?.error && <Text variant="status">{filePreview.error}</Text>}
    {!list && !showMessagePatch
      ? <Text key="loading" variant="status" review="loading">Reading changes…</Text>
      : <Column key="body" gap={1}>
          {issue && <Row key="issue" gap={1} review="issue">
            <Text variant="status" review="error">{issue}</Text>
            <Button label="Retry" review={{ action: "retry" }} onPress={tryAgain} />
          </Row>}
          {view.show && (files.length > 7 || Boolean(filter)) && <Textarea key="filter" label="Filter changed files" value={filter}
            placeholder="Filter changed files…" onChange={review.setFilter} onSubmit={() => { if (view.active) select(view.active.path); }} />}
          {view.show && <Column key="files" review="files">
            {view.visible.map(file => <Button key={file.path} label={`${file.status.trim()} ${file.path}`}
              review={{ action: "file", file, tabStop: file === view.active }} selected={file.path === currentPath}
              onPress={() => select(file.path)} />)}
            {Boolean(view.query) && view.visible.length === 0 && <Text variant="muted" review="filtered">No matching paths.</Text>}
          </Column>}
          {displayed ? <Column key="current" gap={1}>
            {!view.selected && <Row key="selection" review="selection" gap={1}>
              <Text variant="label" review="path">{displayed}</Text>
              {showMessagePatch && <Text variant="muted" review="chat">From chat</Text>}
            </Row>}
            <Column key="document" review="document" gap={1}>
              {previewPath ? (filePreview ? <Column gap={1}>
                <Text variant="muted">{`Read-only project file${filePreview.line ? ` · Line ${filePreview.line}` : ""}`}</Text>
                {filePreview.text && <Text>{filePreview.text}</Text>}
              </Column> : <Text variant="muted" review="preview">Read-only project file</Text>)
                : patch ? <Text review="patch">{patch}</Text>
                  : !list?.error && (currentResult?.error
                    ? <Row review="issue" gap={1}>
                        <Text variant="status" review="error">{currentResult.error}</Text>
                        <Button label="Retry" review={{ action: "retry" }} onPress={tryAgain} />
                      </Row>
                    : <Text variant="muted" review="diff-state">{readingDiff ? "Reading diff…"
                      : currentResult?.value?.reason ?? "This file has no current Git changes."}</Text>)}
            </Column>
          </Column> : !list?.error && <Text variant="muted" review="empty">No Git changes in this project.</Text>}
        </Column>}
  </Column>;
}

export function fileStatus(status: string) {
  if (status === "??") return "Untracked";
  if (/U|AA|DD/.test(status)) return "Merge conflict";
  const [index, worktree] = status;
  const labels: Record<string, string> = { A: "Added", M: "Modified", D: "Deleted", R: "Renamed", C: "Copied", T: "Type changed", "?": "Untracked" };
  return [labels[index] && `Staged ${labels[index].toLowerCase()}`,
    labels[worktree] && `Working tree ${labels[worktree].toLowerCase()}`].filter(Boolean).join(" · ");
}

export function fileDescription({ path, oldPath, status }: ReviewFile) {
  return `${oldPath ? `${oldPath} → ` : ""}${path} · ${fileStatus(status)}`;
}
