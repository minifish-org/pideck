/** @jsxImportSource . */
import type { Project, Session, SessionActivity } from "../shared/api";
import type { Drafts } from "./draft";
import { newSessionDraft } from "./draft";
import { sessionTree } from "./session-tree";
import { Button, Column, Row, ScrollArea, Text } from "./jsx-runtime";

export type NavigationRegion =
  | { kind: "heading" | "project-controls" | "sessions" | "session-error" | "sessions-loading" | "project-error" }
  | { kind: "project"; project: Project; active: boolean; expanded: boolean };

export type NavigationAction =
  | { kind: "search" | "open" | "toggle" | "project" | "retry-sessions" | "retry-projects" }
  | { kind: "new-session"; unsent: boolean }
  | { kind: "session"; session: Session; depth: number; parentId?: string; parentTitle?: string; childId?: string;
      status?: string; activity?: SessionActivity["state"] };

const activityLabels = { running: "Running", finished: "Finished", attention: "Needs attention" } as const;

type Props = {
  projects: readonly Project[] | undefined;
  sessionLists: Readonly<Record<string, readonly Session[]>>;
  projectId?: string;
  sessionId?: string;
  drafts?: Drafts;
  activity?: Record<string, SessionActivity>;
  projectsError?: string;
  sessionErrors?: Record<string, string>;
  isExpanded: (projectId: string) => boolean;
  onSelectProject: (projectId: string) => void;
  onSelectSession: (projectId: string, sessionId: string) => void;
  onToggleProject?: (projectId: string, expanded: boolean) => void;
  canCreateSession: (projectId: string) => boolean;
  onNewSession: (projectId: string) => void;
  canSearch?: boolean;
  onSearch: () => void;
  canOpenProject?: boolean;
  onOpenProject?: () => void;
  onRetryProjects?: () => void;
  onRetrySessions?: (projectId: string) => void;
  newSessionInToolbar?: boolean;
};

export function WorkspaceNavigation({
  projects, sessionLists, projectId, sessionId, drafts, activity, projectsError, sessionErrors,
  isExpanded, onSelectProject, onSelectSession, onToggleProject, canCreateSession, onNewSession,
  canSearch, onSearch, canOpenProject, onOpenProject, onRetryProjects, onRetrySessions, newSessionInToolbar,
}: Props) {
  function newSession(id: string) {
    const draft = drafts?.[id]?.[newSessionDraft];
    const unsent = Boolean(draft?.text.trim() || draft?.attachments.length);
    return <Button label={unsent ? "Resume unsent draft" : "New session"} navigation={{ kind: "new-session", unsent }}
      disabled={!canCreateSession(id)} onPress={() => onNewSession(id)} />;
  }

  return <Column grow gap={1}>
    <Column navigation={{ kind: "heading" }}>
      <Text variant="title">PiDeck</Text>
      <Text variant="hint">Projects &amp; sessions</Text>
      <Button label="Search sessions" navigation={{ kind: "search" }} disabled={canSearch === false} onPress={onSearch} />
      {onOpenProject && <Button label="Open folder…" navigation={{ kind: "open" }} disabled={canOpenProject === false}
        onPress={onOpenProject} />}
      {newSessionInToolbar && projectId ? newSession(projectId) : null}
    </Column>
    <ScrollArea label="Workspace navigation" grow>
      <Column>
        {projects?.map(project => {
          const { id, name } = project;
          const active = id === projectId;
          const expanded = isExpanded(id);
          const sessions = sessionLists[id];
          const rows = expanded && sessions ? sessionTree(sessions) : [];
          const children = new Map<string, string>();
          const titles = new Map(expanded ? sessions?.map(session => [session.id, session.title]) : []);
          for (const session of (expanded ? sessions : undefined) ?? []) {
            if (session.parentSessionId && !children.has(session.parentSessionId)) children.set(session.parentSessionId, session.id);
          }
          return <Column key={id} navigation={{ kind: "project", project, active, expanded }}>
            <Row navigation={{ kind: "project-controls" }}>
              {onToggleProject && <Button label={`${expanded ? "Collapse" : "Expand"} ${name}`} navigation={{ kind: "toggle" }}
                onPress={() => onToggleProject(id, !expanded)} />}
              <Button label={name} navigation={{ kind: "project" }} variant="session" selected={active && (!expanded || !sessionId)}
                onPress={() => onSelectProject(id)} />
              {!newSessionInToolbar && newSession(id)}
            </Row>
            {expanded && <Column navigation={{ kind: "sessions" }}>
              {rows.map(({ session, depth, parentId, hasChildren }) => {
                const sessionDraft = drafts?.[id]?.[session.id];
                const state = activity?.[session.id]?.state;
                const hasDraft = Boolean(sessionDraft?.text || sessionDraft?.attachments.length);
                const status = state ? activityLabels[state] : hasDraft ? "Unsent draft" : undefined;
                return <Button key={session.id} label={session.title} variant="session" selected={active && session.id === sessionId}
                  navigation={{ kind: "session", session, depth, parentId, parentTitle: parentId && titles.get(parentId),
                    childId: hasChildren ? children.get(session.id) : undefined, status, activity: state }}
                  onPress={() => onSelectSession(id, session.id)} />;
              })}
              {sessionErrors?.[id] ? <Row navigation={{ kind: "session-error" }}>
                <Text variant="status">Could not load sessions.</Text>
                {onRetrySessions && <Button label="Retry" navigation={{ kind: "retry-sessions" }} onPress={() => onRetrySessions(id)} />}
              </Row> : !sessions ? <Column navigation={{ kind: "sessions-loading" }}>
                <Text variant="status">Loading sessions…</Text>
              </Column> : null}
            </Column>}
          </Column>;
        })}
        {Boolean(projectsError) && <Row navigation={{ kind: "project-error" }}>
          <Text variant="status">Could not refresh projects.</Text>
          {onRetryProjects && <Button label="Retry" navigation={{ kind: "retry-projects" }} onPress={onRetryProjects} />}
        </Row>}
      </Column>
    </ScrollArea>
  </Column>;
}
