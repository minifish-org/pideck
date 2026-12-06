/** @jsxImportSource . */
import { Button, Column, Row, ScrollArea, Text } from "./jsx-runtime";
import { modelKey, transcriptItems } from "./chat";
import { WorkspaceLayout } from "./WorkspaceLayout";
import { MessageInput } from "./composer";
import { Message } from "./Message";
import { sessionRows } from "./navigation";
import type { TerminalController } from "../tui/controller";

export function Workspace({ state, actions }: { state: ReturnType<TerminalController["getState"]>; actions: TerminalController["actions"] }) {
  const { project, session, projects, sessions, models, conversation, selection, composer, draft, loading, run, error } = state;
  const { view } = conversation;
  const { entries, trailingGaps } = transcriptItems(view);
  const { busy, model, canSend, queueing } = composer;
  const configuredModels = models.filter(item => item.configured);
  const draftKey = project && `${project.id}/${state.draftId}`;

  return (
    <WorkspaceLayout navigation={<Column grow gap={1}>
        <Text variant="title">PiDeck</Text>
        <Button label="New session" disabled={!project || !sessions} onPress={() => { void actions.newSession(); }} />
        <ScrollArea label="Workspace navigation" grow>
          <Column>
            {projects?.map(item => (
              <Column key={item.id}>
                <Button label={item.name} variant="session" selected={item.id === project?.id} onPress={() => actions.selectProject(item.id)} />
                {item.id === project?.id && sessionRows(sessions ?? [], session?.id, item => actions.selectSession(item.id))
                  .map(({ session: item, depth, button }) => (
                    <Button key={item.id} {...button} label={`${"  ".repeat(Math.min(depth + 1, 5))}${button.label}`} />
                  ))}
              </Column>
            ))}
          </Column>
        </ScrollArea>
      </Column>} conversation={<Column grow>
        <Column variant="header">
          <Text variant="title">{session?.title ?? project?.name ?? "Open a project folder"}</Text>
          {model && <Text variant="muted">{model.name}</Text>}
        </Column>
        <ScrollArea key={draftKey} label="Conversation" grow followEnd>
          <Column variant="transcript" gap={1}>
            {view?.hasEarlier && <Button label="Load earlier messages" onPress={() => { void actions.loadEarlier(); }} />}
            {entries.map(({ message, gaps }) => (
              <Column key={message.id}>
                {gaps.map(gap => <Button key={gap.after} label="Load messages here" onPress={() => { void actions.loadEarlier(gap); }} />)}
                {Message({ message, selection, api: state.api })}
              </Column>
            ))}
            {trailingGaps.map(gap => <Button key={gap.after} label="Load messages here" onPress={() => { void actions.loadEarlier(gap); }} />)}
            {!project && <Text>{error ?? "Run PiDeck with a local project directory to open it."}</Text>}
            {project && !loading && !entries.length && !conversation.error && <Text>What would you like to work on?</Text>}
            {loading && <Text variant="status">Loading conversation…</Text>}
            {!!conversation.error && <Button label={`Reconnect: ${conversation.error}`} onPress={() => { void actions.reconnect(); }} />}
          </Column>
        </ScrollArea>
        {project && <Column variant="composer">
          {!!run.runStatus && <Text variant="status">{run.runStatus}</Text>}
          {!!(error || view?.error) && <Text variant="status">{(error || view?.error)!}</Text>}
          {!configuredModels.length && <Text variant="muted">Configure a provider API key in your environment.</Text>}
          {configuredModels.length > 0 && (configuredModels.length > 1 || !model?.configured) && !busy && <Button label={`Model: ${model?.name ?? "Choose a model"}`} onPress={() => {
            const index = configuredModels.findIndex(item => modelKey(item) === (model && modelKey(model)));
            actions.selectModel(modelKey(configuredModels[(index + 1) % configuredModels.length]));
          }} />}
          <MessageInput key={draftKey} value={draft.text} queueing={queueing}
            onChange={actions.setDraft} onSubmit={() => { void actions.send(); }} />
          <Row gap={1}>
            <Column grow><Text variant="hint">Enter to send · Ctrl+J for a new line</Text></Column>
            {run.showRunControl && <Button label={run.controlIsContinue ? "Continue" : "Stop"} disabled={!run.runControlEnabled}
              onPress={() => { void (run.controlIsContinue ? actions.continue() : actions.stop()); }} />}
            <Button label={queueing ? "Queue" : "Send"} variant="primary" disabled={loading || !canSend}
              onPress={() => { void actions.send(); }} />
          </Row>
        </Column>}
      </Column>} />
  );
}
