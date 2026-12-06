/** @jsxImportSource ../ui */
import { sessionTitle } from "../shared/session-title";
import { conversationHasContent, modelKey } from "../ui/chat";
import { ConversationView } from "../ui/ConversationView";
import { canAddDraftImages, draftImagesBusy } from "../ui/draft-attachments";
import { AttachmentRecovery, ChooseAttachments, DraftAttachmentList, ManageAttachments } from "../ui/DraftAttachments";
import { Button, Column, Dialog, Input, ScrollArea, Text } from "../ui/jsx-runtime";
import { ReviewView } from "../ui/ReviewView";
import { ModelPickerView } from "../ui/ModelPickerView";
import { QueuedMessagesView } from "../ui/QueuedMessagesView";
import { SessionDetailsView } from "../ui/SessionDetailsView";
import { searchSessions } from "../ui/session-search";
import { WorkspaceNavigation } from "../ui/WorkspaceNavigation";
import { WorkspaceHeader } from "../ui/WorkspaceHeader";
import { WorkspaceView } from "../ui/WorkspaceView";
import type { TerminalController } from "./controller";

type State = ReturnType<TerminalController["getState"]>;
type Actions = TerminalController["actions"];

function Panel({ state, actions, panel }: { state: State; actions: Actions; panel: NonNullable<State["panel"]> }) {
  const { kind, input, focusRequest, pending, error } = panel;
  if (kind === "details") return <ScrollArea key={kind} label="Session details" grow>
    {panel.details && <SessionDetailsView name={state.session?.title ?? ""} state={panel.details.controller.getState()}
      details={panel.details.controller} onClose={actions.closePanel} closeFocus={focusRequest} closeLabel="Back" />}
  </ScrollArea>;
  if (kind === "project-remove") {
    const plan = panel.removal;
    const executing = Boolean(pending && plan);
    return <Column key={kind} grow gap={1}>
      <Text variant="title">Remove project</Text>
      <ScrollArea label="Project removal details" grow>
        <Column gap={1}>
          {error ? <Text variant="status">{error}</Text> : plan ? <Column gap={1}>
            <Text>{`Remove “${plan.name}” and its ${plan.sessionCount} ${plan.sessionCount === 1 ? "session" : "sessions"}?`}</Text>
            <Text>Pideck stops active work and permanently removes the project’s saved data.</Text>
            <Text>{`Files in ${plan.directory} will be kept.`}</Text>
          </Column> : <Text variant="status">Reviewing the project…</Text>}
        </Column>
      </ScrollArea>
      <Button label="Keep project" focusRequest={focusRequest} disabled={executing} onPress={actions.closePanel} />
      {error ? <Button label="Review removal again" disabled={pending} onPress={() => void actions.openPanel("project-remove")} />
        : <Button label={executing ? "Removing…" : "Remove project"} disabled={pending || !plan} onPress={actions.submitProjectRemoval} />}
    </Column>;
  }
  const { session, conversation: { view }, scope, composer, draft } = state;
  const back = <Button label="Back" focusRequest={kind === "queued" ? focusRequest : undefined}
    onPress={actions.closePanel} />;
  const titles = {
    search: "Search sessions", session: session ? "Session actions" : "Project actions", rename: "Rename session", remove: "Delete session",
    models: "Choose a model", queued: "Queued messages",
    attachments: "Draft images", "project-add": "Add project",
  };
  const submit = () => { void actions.submitSessionPanel(); };
  let inputField;
  let body;

  switch (kind) {
    case "project-add": {
      const open = () => { void actions.submitProject(); };
      inputField = <Input label="Project directory" value={input} placeholder="Project directory"
        maxLength={4096} readOnly={pending} focusRequest={focusRequest} onChange={actions.setPanelInput} onSubmit={open} />;
      body = <Button label={pending ? "Opening…" : "Open project"} variant="primary" disabled={pending || !input.trim()} onPress={open} />;
      break;
    }
    case "search": {
      const results = searchSessions(state.projects ?? [], state.sessionLists, input);
      const select = ({ project, session }: (typeof results)[number]) => actions.selectSessionFrom(project.id, session.id);
      inputField = <Input label="Search sessions" value={input} placeholder="Search by session or project"
        focusRequest={focusRequest} onChange={actions.setPanelInput} onSubmit={() => { if (results[0]) select(results[0]); }} />;
      body = results.length ? results.map(result =>
        <Button key={result.session.id} variant="session" label={`${result.session.title} · ${result.project.name}`} onPress={() => select(result)} />)
        : <Text variant="muted">No matching sessions.</Text>;
      break;
    }
    case "session":
      body = <Column gap={1}>
        {session && <Button label="Session details" focusRequest={focusRequest} onPress={() => void actions.openPanel("details")} />}
        {session && <Button label="Rename" onPress={() => void actions.openPanel("rename")} />}
        {session && <Button label="Delete…" onPress={() => void actions.openPanel("remove")} />}
        {state.canRemoveProject && <Button label="Remove project…" focusRequest={!session ? focusRequest : undefined}
          onPress={() => void actions.openPanel("project-remove")} />}
      </Column>;
      break;
    case "rename":
      inputField = <Input label="Session title" value={input} readOnly={pending} focusRequest={focusRequest}
        onChange={actions.setPanelInput} onSubmit={submit} />;
      body = <Button label="Save title" variant="primary" disabled={pending || !sessionTitle(input)} onPress={submit} />;
      break;
    case "remove":
      body = <Column gap={1}>
        <Text>{`Delete “${session?.title ?? ""}” and its conversation history?`}</Text>
        <Button label={pending ? "Deleting…" : "Delete session"} disabled={pending} onPress={submit} />
        <Button label="Keep session" focusRequest={focusRequest} onPress={actions.closePanel} />
      </Column>;
      break;
    case "models":
      return <Column key={kind} grow gap={1}>
        <Text variant="title">{titles.models}</Text>
        <ModelPickerView models={state.models} selected={composer.model} thinking={composer.thinking}
          query={input} focusRequest={focusRequest} onQuery={actions.setPanelInput}
          onChoose={option => actions.selectModel(modelKey(option))} onThinkingChange={actions.selectThinking} onClose={actions.closePanel}
          load={panel} onRetry={state.savedConnectionsPending ? actions.loadModels : undefined}
          empty="Configure a provider API key or sign in from Pideck on desktop." />
        {back}
      </Column>;
    case "attachments": {
      const supported = Boolean(composer.canAttach && composer.model?.supportsImages);
      const canAdd = canAddDraftImages(draft, supported);
      const disabled = draftImagesBusy(draft);
      if (canAdd) inputField = <Input label="PNG or JPEG path" value={input} placeholder="PNG or JPEG path"
        readOnly={disabled} focusRequest={focusRequest} onChange={actions.setPanelInput} onSubmit={actions.attachImage} />;
      body = <Column gap={1}>
        {canAdd && <ChooseAttachments draft={draft} supported={supported} ready={Boolean(input.trim())} onChoose={actions.attachImage} />}
        <AttachmentRecovery draft={draft} focusRequest={focusRequest} onRestore={actions.restoreAttachments}
          onDiscard={actions.discardUnavailableImages} />
        <DraftAttachmentList images={draft.attachments} disabled={disabled} onRemove={actions.removeImage} />
      </Column>;
      break;
    }
    case "queued":
      body = <QueuedMessagesView items={view?.queued ?? []} canSteer={Boolean(view?.canSteerQueued)}
        enabled={composer.canManageQueue}
        state={scope?.queueUpdate ?? {}} editingId={draft.queueEdit?.id} showHeading={false}
        onEdit={actions.editQueued} onUpdate={actions.updateQueue} onDismiss={actions.dismissQueueError} />;
      break;
  }
  const status = error ?? (kind === "attachments" ? state.error : kind === "queued" ? scope?.error : undefined);

  return <Column key={kind} grow gap={1}>
    <Text variant="title">{titles[kind]}</Text>
    {inputField}
    {status ? <Text variant="status">{status}</Text> : null}
    <ScrollArea label={titles[kind]} grow>
      <Column gap={1}>{body}</Column>
    </ScrollArea>
    {kind !== "remove" && back}
  </Column>;
}

function Changes({ state, actions }: { state: State; actions: Actions }) {
  const { changes, reviewState } = state;
  if (!changes || !reviewState) return null;
  const { file, fileInput, error, requestId, focusRequest, review } = changes;
  return <ScrollArea key="changes" label="Changes" grow>
    <ReviewView state={reviewState} review={review} onClose={actions.closeChanges}
      closeFocus={focusRequest} showRefresh refresh={actions.refreshChanges} selectFile={actions.selectReviewFile}
      previewPath={file?.path} filePreview={{ input: fileInput, text: file?.text, line: file?.line,
        loading: Boolean(requestId), error,
        onOpen: actions.showReviewFileInput, onClose: actions.closeReviewFile, onChange: actions.setReviewFileInput,
        onSubmit: () => { void actions.openReviewFile(); },
      }} />
  </ScrollArea>;
}

export function Workspace({ state, actions }: { state: State; actions: Actions }) {
  const { project, session, projects, sessionLists, conversation, selection, composer, draft, loading, run, error, scope } = state;
  const { view } = conversation;
  const { busy, agentCompacting, model, canSend, canSaveQueue, canChooseModel, canCancelTool, inputReadOnly, queueing, queueEditReady } = composer;
  const { queueEdit } = draft;
  const count = view?.queued?.length ?? 0;
  const connected = !session || conversation.connected;
  const navigation = <WorkspaceNavigation projects={projects} sessionLists={sessionLists} projectId={project?.id}
    sessionId={session?.id} drafts={state.drafts} projectsError={state.projectsError} sessionErrors={state.sessionErrors}
    isExpanded={id => state.expanded.get(id) ?? project?.id === id}
    onSelectProject={actions.selectProject} onSelectSession={actions.selectSessionFrom} onToggleProject={actions.toggleProject}
    canCreateSession={id => Boolean(sessionLists[id])} onNewSession={actions.newSession} canSearch={Boolean(projects?.length)}
    onSearch={() => void actions.openPanel("search")} onRetryProjects={actions.refreshProjects} onRetrySessions={actions.refreshSessions}
    openProjectLabel="Add project" onOpenProject={() => void actions.openPanel("project-add")} />;
  const { navigationMode, changesMode } = state;
  const header = <WorkspaceHeader project={project} session={session} navigationVisible={navigationMode !== "hidden"}
    onToggleNavigation={project && actions.toggleNavigation} navigationFocus={state.navigationFocus}
    onRenameSession={session && (() => void actions.openPanel("rename"))}
    changesOpen={changesMode !== "hidden"} changesFocus={state.changesFocus} onToggleChanges={project && actions.toggleChanges}
    onSessionActions={project && (() => void actions.openPanel("session"))} />;
  const changes = state.changes && <Changes state={state} actions={actions} />;
  const overlay = navigationMode === "overlay"
    ? <Dialog key="project-drawer" placement="navigation" onClose={actions.closeNavigation}>
      <Column grow gap={1}>
        <Button label="Close sidebar" onPress={actions.closeNavigation} />
        {navigation}
      </Column>
    </Dialog>
    : state.panel
      ? <Dialog key={state.panel.kind} onClose={actions.closePanel}>
        <Panel state={state} actions={actions} panel={state.panel} />
      </Dialog>
      : undefined;
  const chat = <Column grow>
    {state.notice ? <Text variant="status">{state.notice}</Text> : null}
    {!project && <Button label="Add project" variant="primary" onPress={() => void actions.openPanel("project-add")} />}
    <ConversationView key="conversation" view={view} selection={selection} api={state.api}
      transcript={{
        key: project && `${project.id}/${state.draftId}`, connected, loading,
        empty: connected && !loading && !busy && !agentCompacting && !conversationHasContent(view) && !view?.error,
        emptyText: project ? undefined : error ?? "Open a local project to get started.",
        connectionError: conversation.error ?? undefined, onEarlier: actions.loadEarlier, onReconnect: actions.reconnect,
        scrollToLatest: state.scrollToLatest, collapseTools: true, toolDisclosure: state.toolDisclosure,
        onToolExpand: actions.setToolExpanded, onCancelTool: canCancelTool ? actions.cancelTool : undefined,
        onFork: selection && connected && !scope?.forking ? actions.fork : undefined,
        onReview: project ? actions.reviewTool : undefined,
      }}
      composer={project && {
        value: queueEdit?.text ?? draft.text, queueing, editing: Boolean(queueEdit), opening: Boolean(queueEdit && !queueEditReady),
        readOnly: inputReadOnly, focusRequest: state.panel || navigationMode === "overlay" ? undefined : state.focusComposer,
        onChange: actions.setDraft, onSubmit: actions.send, canSubmit: !loading && (queueEdit ? canSaveQueue : canSend),
        onCancelEdit: queueEdit && queueEditReady ? actions.cancelQueueEdit : undefined,
        run, onRunControl: run.controlIsContinue ? actions.continue : actions.stop,
        status: error ?? view?.error, hint: [model?.name, "Enter send · Ctrl+J newline · Tab focus"].filter(Boolean).join(" · "),
        queued: count > 0 ? <Button label={`Queued messages (${count})`} onPress={() => void actions.openPanel("queued")} /> : undefined,
        modelControls: canChooseModel ? <Button label="Model" onPress={() => void actions.openPanel("models")} /> : undefined,
        notice: queueEdit && !queueEditReady && Boolean(draft.error)
          ? <Button label="Retry opening queued message" onPress={actions.retryQueueEdit} /> : undefined,
        attachmentPreview: queueEdit
          ? DraftAttachmentList({ images: queueEditReady ? scope?.queueImages ?? [] : [], queued: true, listKey: queueEdit.token }) ?? undefined
          : ManageAttachments({ draft, supported: Boolean(composer.canAttach && model?.supportsImages),
            onManage: () => void actions.openPanel("attachments") }) ?? undefined,
      }}
    />
  </Column>;
  return <WorkspaceView header={header} navigation={navigationMode === "docked" ? navigation : undefined}
    conversation={changesMode === "overlay" ? changes : chat} tools={changesMode === "docked" ? changes : undefined} overlay={overlay} />;
}
