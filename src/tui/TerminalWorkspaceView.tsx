/** @jsxImportSource ../ui */
import { sessionTitle } from "../shared/session-title";
import { conversationHasContent, modelKey } from "../ui/chat";
import { ConversationView } from "../ui/ConversationView";
import { canAddDraftImages, draftImagesBusy } from "../ui/draft-attachments";
import { AttachmentRecovery, ChooseAttachments, DraftAttachmentList, ManageAttachments } from "../ui/DraftAttachments";
import { Button, Column, Row, ScrollArea, Text, Textarea } from "../ui/jsx-runtime";
import { ReviewView } from "../ui/ReviewView";
import { ModelPickerView } from "../ui/ModelPickerView";
import { QueuedMessagesView } from "../ui/QueuedMessagesView";
import { SessionDetailsView } from "../ui/SessionDetailsView";
import { searchSessions } from "../ui/session-search";
import { WorkspaceNavigation } from "../ui/WorkspaceNavigation";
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
  if (kind === "changes" && state.review && state.reviewState) return <ScrollArea key={kind} label="Changes" grow>
    <ReviewView state={state.reviewState} review={state.review} onClose={actions.closePanel}
      closeFocus={focusRequest} showRefresh refresh={actions.refreshChanges} selectFile={actions.selectReviewFile}
      previewPath={state.reviewFile?.path} filePreview={{
        input: state.reviewFileInput, text: state.reviewFile?.text, line: state.reviewFile?.line,
        loading: state.openingReviewFile, error: state.reviewFileError,
        onOpen: actions.showReviewFileInput, onClose: actions.closeReviewFile, onChange: actions.setReviewFileInput,
        onSubmit: () => { void actions.openReviewFile(); },
      }} />
  </ScrollArea>;
  const { session, conversation: { view }, scope, composer, draft } = state;
  const back = <Button label="Back" focusRequest={kind === "queued" || kind === "changes" ? focusRequest : undefined}
    onPress={actions.closePanel} />;
  const titles = {
    search: "Search sessions", session: session ? "Session actions" : "Project actions", rename: "Rename session", remove: "Delete session",
    models: "Choose a model", queued: "Queued messages", changes: "Changes",
    attachments: "Draft images",
  };
  const submit = () => { void actions.submitSessionPanel(); };
  let inputField;
  let body;

  switch (kind) {
    case "search": {
      const results = searchSessions(state.projects ?? [], state.sessionLists, input);
      const select = ({ project, session }: (typeof results)[number]) => actions.selectSessionFrom(project.id, session.id);
      inputField = <Textarea label="Search sessions" value={input} placeholder="Search by session or project"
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
      inputField = <Textarea label="Session title" value={input} readOnly={pending} focusRequest={focusRequest}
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
      if (canAdd) inputField = <Textarea label="PNG or JPEG path" value={input} placeholder="PNG or JPEG path"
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
    newSessionInToolbar />;
  if (state.panel) return <WorkspaceView navigation={navigation} conversation={<Panel state={state} actions={actions} panel={state.panel} />} />;

  return <WorkspaceView navigation={navigation} conversation={<Column grow>
    <Column variant="header">
      <Text variant="title">{session?.title ?? project?.name ?? "Open a project folder"}</Text>
      <Row>
        <Column grow><Text variant="hint">{[model?.name, "Wheel or drag scrollbar"].filter(Boolean).join(" · ")}</Text></Column>
        {project && <Button label="Changes" onPress={() => void actions.openPanel("changes")} />}
        {project && <Button label="Actions" onPress={() => void actions.openPanel("session")} />}
      </Row>
    </Column>
    {state.notice ? <Text variant="status">{state.notice}</Text> : null}
    <ConversationView key="conversation" view={view} selection={selection} api={state.api}
      transcript={{
        key: project && `${project.id}/${state.draftId}`, connected, loading,
        empty: connected && !loading && !busy && !agentCompacting && !conversationHasContent(view) && !view?.error,
        emptyText: project ? undefined : error ?? "Run PiDeck with a local project directory to open it.",
        connectionError: conversation.error ?? undefined, onEarlier: actions.loadEarlier, onReconnect: actions.reconnect,
        scrollToLatest: state.scrollToLatest, collapseTools: true, toolDisclosure: state.toolDisclosure,
        onToolExpand: actions.setToolExpanded, onCancelTool: canCancelTool ? actions.cancelTool : undefined,
        onFork: selection && connected && !scope?.forking ? actions.fork : undefined,
        onReview: project ? actions.reviewTool : undefined,
      }}
      composer={project && {
        value: queueEdit?.text ?? draft.text, queueing, editing: Boolean(queueEdit), opening: Boolean(queueEdit && !queueEditReady),
        readOnly: inputReadOnly, focusRequest: state.focusComposer,
        onChange: actions.setDraft, onSubmit: actions.send, canSubmit: !loading && (queueEdit ? canSaveQueue : canSend),
        onCancelEdit: queueEdit && queueEditReady ? actions.cancelQueueEdit : undefined,
        run, onRunControl: run.controlIsContinue ? actions.continue : actions.stop,
        status: error ?? view?.error, hint: "Enter send · Ctrl+J newline · Tab focus",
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
  </Column>} />;
}
