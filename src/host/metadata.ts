import { randomUUID } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { basename } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ModelsStore, ModelsStoreEntry } from "@earendil-works/pi-ai";
import type { ConversationId } from "@earendil-works/pi-durable";
import type {
  DraftImage, DraftImageRef, DraftImportSource, Project, Selection, Session, SessionActivity, StoredDraft,
  StoredDraftItem, StoredDraftScope,
} from "../shared/api.js";
import type { NotificationActivity } from "../shared/transport.js";
import { maxDraftImageEncoding, maxDraftImages } from "../ui/draft.js";

type DirectoryIdentity = { directory: string; device: string; inode: string };
type ProjectRow = DirectoryIdentity & Project;
type SessionRow = Session & { conversationId: ConversationId; autoTitlePending: 0 | 1; titleIsExplicit: 0 | 1; startPending: 0 | 1 };
type SessionCreation = { autoTitlePending?: boolean; titleIsExplicit?: boolean; startId?: string };
export type StoredSessionActivity = Omit<SessionActivity, keyof Selection> & { conversationId: ConversationId };
export type PendingRemoval = {
  projectId: string;
  removeProject: boolean;
  roots: ConversationId[];
  conversations: ConversationId[];
};
type RemovalRow = { projectId: string; removeProject: 0 | 1; roots: string; conversations: string };

function mergeLegacyDrafts(first: StoredDraft, second: StoredDraft, attachmentsKey?: string): StoredDraft {
  // Legacy drafts have no per-draft timestamp. Retain distinct unsent text
  // while preferring the first known queue lease.
  const queueEdit = first.queueEdit?.loading && second.queueEdit?.id === first.queueEdit.id
    ? second.queueEdit : first.queueEdit ?? second.queueEdit;
  const unused = queueEdit === first.queueEdit ? second.queueEdit : first.queueEdit;
  const editText = unused && unused.text !== queueEdit?.text && unused.text !== unused.original ? unused.text : "";
  const text = [...new Set([first.text, second.text, editText].filter(Boolean))].join("\n\n");
  return {
    text, queueEdit, attachmentsKey,
    model: first.model ?? second.model, thinking: first.thinking ?? second.thinking,
    pendingRequestId: text === first.text && attachmentsKey === first.attachmentsKey ? first.pendingRequestId
      : text === second.text && attachmentsKey === second.attachmentsKey ? second.pendingRequestId : undefined,
  };
}

function inspectDirectory(path: string): DirectoryIdentity {
  let directory: string;
  try {
    directory = realpathSync(path);
    const info = statSync(directory, { bigint: true });
    if (info.isDirectory()) {
      return { directory, device: info.dev.toString(), inode: info.ino.toString() };
    }
  } catch {
    // The same user-facing error covers a removed or inaccessible directory.
  }
  throw new Error("The project directory is unavailable.");
}

function sameDirectory(row: DirectoryIdentity, current: DirectoryIdentity): boolean {
  return row.directory === current.directory && row.device === current.device && row.inode === current.inode;
}

function presentProject(row: ProjectRow): Project {
  return {
    id: row.id,
    name: row.name,
    directory: row.directory,
    createdAt: row.createdAt,
  };
}

function presentSession(row: SessionRow): Session {
  const { conversationId: _conversationId, autoTitlePending: _autoTitlePending, titleIsExplicit: _titleIsExplicit, startPending: _startPending, ...session } = row;
  return session;
}

export class Metadata {
  private readonly db: DatabaseSync;

  constructor(path: string, exclusive = false) {
    this.db = new DatabaseSync(path);
    try {
      // The terminal and older desktop builds share this file. Hold an actual
      // SQLite lock before opening Durable, including when the other owner
      // predates the separate workspace lease.
      if (exclusive) this.db.exec("PRAGMA locking_mode = EXCLUSIVE");
      this.db.exec("PRAGMA journal_mode = WAL");
      if (exclusive) this.db.exec("BEGIN EXCLUSIVE; COMMIT");
      this.db.exec(`
        PRAGMA foreign_keys = ON;
        PRAGMA secure_delete = ON;

        CREATE TABLE IF NOT EXISTS projects (
          id TEXT PRIMARY KEY,
          directory TEXT NOT NULL UNIQUE,
          name TEXT NOT NULL,
          device TEXT NOT NULL,
          inode TEXT NOT NULL,
          createdAt INTEGER NOT NULL,
          trusted INTEGER NOT NULL DEFAULT 0 CHECK (trusted IN (0, 1))
        ) STRICT;

        CREATE TABLE IF NOT EXISTS sessions (
          id TEXT PRIMARY KEY,
          projectId TEXT NOT NULL REFERENCES projects(id),
          conversationId INTEGER NOT NULL UNIQUE,
          title TEXT NOT NULL,
          createdAt INTEGER NOT NULL,
          updatedAt INTEGER NOT NULL,
          autoTitlePending INTEGER NOT NULL DEFAULT 0 CHECK (autoTitlePending IN (0, 1)),
          titleIsExplicit INTEGER NOT NULL DEFAULT 0 CHECK (titleIsExplicit IN (0, 1)),
          startPending INTEGER NOT NULL DEFAULT 0 CHECK (startPending IN (0, 1))
        ) STRICT;
        CREATE INDEX IF NOT EXISTS project_sessions ON sessions(projectId, updatedAt DESC);

        CREATE TABLE IF NOT EXISTS session_activity (
          conversationId INTEGER PRIMARY KEY REFERENCES sessions(conversationId) ON DELETE CASCADE,
          taskId INTEGER NOT NULL,
          state TEXT NOT NULL CHECK (state IN ('running', 'finished', 'attention')),
          settled INTEGER NOT NULL CHECK (settled IN (0, 1)),
          resultEntryId INTEGER
        ) STRICT;

        CREATE TABLE IF NOT EXISTS model_catalogs (
          provider TEXT PRIMARY KEY,
          catalog TEXT NOT NULL
        ) STRICT;

        CREATE TABLE IF NOT EXISTS draft_images (
          projectId TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          draftId TEXT NOT NULL,
          key TEXT NOT NULL,
          images TEXT NOT NULL,
          PRIMARY KEY (projectId, draftId, key)
        ) STRICT;

        CREATE TABLE IF NOT EXISTS workspace_drafts (
          projectId TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          draftId TEXT NOT NULL,
          draft TEXT,
          written INTEGER NOT NULL CHECK (written IN (0, 1)),
          PRIMARY KEY (projectId, draftId)
        ) STRICT;

        CREATE TABLE IF NOT EXISTS draft_imports (source TEXT PRIMARY KEY NOT NULL) STRICT;

        CREATE TABLE IF NOT EXISTS installation (
          singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
          deviceId TEXT NOT NULL
        ) STRICT;

        CREATE TABLE IF NOT EXISTS tool_output_cleanup (path TEXT PRIMARY KEY) STRICT;

        CREATE TABLE IF NOT EXISTS pending_removal (
          singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
          projectId TEXT NOT NULL,
          removeProject INTEGER NOT NULL CHECK (removeProject IN (0, 1)),
          roots TEXT NOT NULL CHECK (json_type(roots) = 'array'),
          conversations TEXT NOT NULL CHECK (json_type(conversations) = 'array')
        ) STRICT;
      `);
      if (!this.db.prepare("SELECT 1 FROM pragma_table_info('sessions') WHERE name = 'autoTitlePending'").get()) {
        this.db.exec("ALTER TABLE sessions ADD COLUMN autoTitlePending INTEGER NOT NULL DEFAULT 0 CHECK (autoTitlePending IN (0, 1))");
      }
      if (!this.db.prepare("SELECT 1 FROM pragma_table_info('sessions') WHERE name = 'startPending'").get()) {
        this.db.exec("ALTER TABLE sessions ADD COLUMN startPending INTEGER NOT NULL DEFAULT 0 CHECK (startPending IN (0, 1))");
      }
      if (!this.db.prepare("SELECT 1 FROM pragma_table_info('sessions') WHERE name = 'titleIsExplicit'").get()) {
        // Older profiles contain both manual and prompt-derived titles with no
        // recorded provenance. Do not mark them as explicitly named.
        this.db.exec("ALTER TABLE sessions ADD COLUMN titleIsExplicit INTEGER NOT NULL DEFAULT 0 CHECK (titleIsExplicit IN (0, 1))");
      }
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  private requireDraft(projectId: string, draftId: string) {
    this.requireProject(projectId);
    if (draftId !== 'draft') this.session(projectId, draftId);
  }

  readDraftImages({ projectId, draftId, key }: DraftImageRef): DraftImage[] {
    this.requireDraft(projectId, draftId);
    const row = this.db.prepare('SELECT images FROM draft_images WHERE projectId = ? AND draftId = ? AND key = ?')
      .get(projectId, draftId, `shared:${key}`);
    if (!row) throw new Error('Saved draft images are unavailable.');
    return JSON.parse(String(row.images));
  }

  writeDraftImages({ projectId, draftId, key, images }: DraftImageRef & { images: DraftImage[] }): void {
    this.requireDraft(projectId, draftId);
    const retained = this.draftRow({ projectId, draftId })?.draft?.attachmentsKey;
    if (!images.length) return;
    this.db.prepare('INSERT OR IGNORE INTO draft_images (projectId, draftId, key, images) VALUES (?, ?, ?, ?)')
      .run(projectId, draftId, `shared:${key}`, JSON.stringify(images));
    // Keep the currently published snapshot and the most recent staged writes.
    this.db.prepare(`DELETE FROM draft_images WHERE projectId = ? AND draftId = ? AND key GLOB 'shared:*'
      AND key != ? AND rowid NOT IN (SELECT rowid FROM draft_images WHERE projectId = ? AND draftId = ?
        AND key GLOB 'shared:*' ORDER BY rowid DESC LIMIT 2)`)
      .run(projectId, draftId, retained ? `shared:${retained}` : '', projectId, draftId);
  }

  listDrafts(): StoredDraftItem[] {
    const rows = this.db.prepare("SELECT projectId, draftId, draft FROM workspace_drafts WHERE draft IS NOT NULL")
      .all() as (StoredDraftScope & { draft: string })[];
    return rows.map(({ projectId, draftId, draft }) => ({ projectId, draftId, draft: JSON.parse(draft) as StoredDraft }));
  }

  private draftRow({ projectId, draftId }: StoredDraftScope) {
    const row = this.db.prepare("SELECT draft, written FROM workspace_drafts WHERE projectId = ? AND draftId = ?")
      .get(projectId, draftId) as { draft: string | null; written: number } | undefined;
    return row && { draft: row.draft ? JSON.parse(row.draft) as StoredDraft : null, written: row.written === 1 };
  }

  private mergeLegacyImages({ projectId, draftId }: StoredDraftScope, first?: string, second?: string) {
    if (!first || !second || first === second) return first ?? second;
    const snapshot = this.db.prepare("SELECT images FROM draft_images WHERE projectId = ? AND draftId = ? AND key = ?");
    function read(key: string) {
      try {
        const row = snapshot.get(projectId, draftId, `shared:${key}`);
        const images = row && JSON.parse(String(row.images)) as DraftImage[];
        return Array.isArray(images) && images.every(image => typeof image?.data === "string") ? images : undefined;
      } catch {
        return undefined;
      }
    }
    const base = read(first);
    const incoming = read(second);
    if (!base || !incoming) return first;
    const combined = [...base];
    for (const image of incoming) {
      if (!combined.some(saved => saved.data === image.data && saved.mimeType === image.mimeType && saved.name === image.name)) {
        combined.push(image);
      }
    }
    if (combined.length === base.length || combined.length > maxDraftImages
      || combined.reduce((size, image) => size + image.data.length, 0) > maxDraftImageEncoding) return first;
    const key = randomUUID();
    this.db.prepare("INSERT INTO draft_images (projectId, draftId, key, images) VALUES (?, ?, ?, ?)")
      .run(projectId, draftId, `shared:${key}`, JSON.stringify(combined));
    return key;
  }

  private hasDraftScope({ projectId, draftId }: StoredDraftScope) {
    return Boolean(draftId === "draft" ? this.db.prepare("SELECT 1 FROM projects WHERE id = ?").get(projectId)
      : this.db.prepare("SELECT 1 FROM sessions WHERE projectId = ? AND id = ?").get(projectId, draftId));
  }

  private storeDraft({ projectId, draftId }: StoredDraftScope, draft: StoredDraft | null, written: boolean) {
    const edit = draft?.queueEdit;
    const queueEdit = edit && { id: edit.id, token: edit.token, text: edit.text, original: edit.original,
      hasImages: edit.hasImages, loading: edit.loading };
    const record = draft && { text: draft.text, model: draft.model, thinking: draft.thinking,
      pendingRequestId: draft.pendingRequestId, attachmentsKey: draft.attachmentsKey, queueEdit };
    this.db.prepare(`INSERT INTO workspace_drafts (projectId, draftId, draft, written)
      VALUES (?, ?, ?, ?) ON CONFLICT(projectId, draftId)
      DO UPDATE SET draft = excluded.draft, written = excluded.written`)
      .run(projectId, draftId, record ? JSON.stringify(record) : null, Number(written));
  }

  writeDraft({ draft, ...scope }: StoredDraftScope & { draft: StoredDraft | null }): void {
    if (!this.hasDraftScope(scope)) return;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const previous = this.draftRow(scope)?.draft?.attachmentsKey;
      if (draft?.attachmentsKey && draft.attachmentsKey !== previous && scope.draftId !== "draft") {
        // A new session can inherit unsent attachments added after a lost
        // start reply. Keep immutable snapshots scoped to the destination.
        const key = `shared:${draft.attachmentsKey}`;
        this.db.prepare(`INSERT OR IGNORE INTO draft_images (projectId, draftId, key, images)
          SELECT projectId, ?, key, images FROM draft_images WHERE projectId = ? AND draftId = 'draft' AND key = ?`)
          .run(scope.draftId, scope.projectId, key);
      }
      this.storeDraft(scope, draft, true);
      if (previous && previous !== draft?.attachmentsKey) {
        this.db.prepare("DELETE FROM draft_images WHERE projectId = ? AND draftId = ? AND key = ?")
          .run(scope.projectId, scope.draftId, `shared:${previous}`);
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  importDrafts(source: DraftImportSource, items: StoredDraftItem[]): void {
    if (this.db.prepare("SELECT 1 FROM draft_imports WHERE source = ?").get(source)) return;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const { projectId, draftId, draft: incoming } of items) {
        const scope = { projectId, draftId };
        if (!this.hasDraftScope(scope)) continue;
        const previous = this.draftRow(scope);
        if (previous?.written) continue;
        if (incoming.attachmentsKey) {
          const key = incoming.attachmentsKey;
          const legacy = source === "terminal" ? `terminal:${key}` : key;
          this.db.prepare(`INSERT OR IGNORE INTO draft_images (projectId, draftId, key, images)
            SELECT projectId, draftId, ?, images FROM draft_images WHERE projectId = ? AND draftId = ? AND key = ?`)
            .run(`shared:${key}`, projectId, draftId, legacy);
        }
        const draft = previous?.draft ? mergeLegacyDrafts(previous.draft, incoming,
          this.mergeLegacyImages(scope, previous.draft.attachmentsKey, incoming.attachmentsKey)) : incoming;
        this.storeDraft(scope, draft, false);
      }
      this.db.prepare("INSERT INTO draft_imports (source) VALUES (?)").run(source);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  listProjects(): Project[] {
    const rows = this.db.prepare("SELECT * FROM projects ORDER BY rowid DESC").all() as ProjectRow[];
    return rows.map(presentProject);
  }

  addProject(path: string): Project {
    const current = inspectDirectory(path);
    // Keep the legacy column readable by older builds. Registration and
    // directory identity are the authorization in the current build.
    const row = this.db.prepare(`
      INSERT INTO projects (id, directory, name, device, inode, createdAt, trusted) VALUES (?, ?, ?, ?, ?, ?, 1)
      ON CONFLICT(directory) DO UPDATE SET
        device = excluded.device,
        inode = excluded.inode,
        trusted = 1
      RETURNING *
    `).get(randomUUID(), current.directory, basename(current.directory) || current.directory,
      current.device, current.inode, Date.now());
    return presentProject(row as ProjectRow);
  }

  private project(id: string): ProjectRow {
    const row = this.db.prepare("SELECT * FROM projects WHERE id = ?").get(id) as ProjectRow | undefined;
    if (!row) throw new Error("Project not found.");
    return row;
  }

  getProject(id: string): Project {
    return presentProject(this.project(id));
  }

  requireProject(id: string): Project {
    const row = this.project(id);
    if (!sameDirectory(row, inspectDirectory(row.directory))) {
      throw new Error("The project folder changed. Open it again to continue.");
    }
    return presentProject(row);
  }

  listSessions(projectId: string): Session[] {
    return this.sessionRows(projectId).filter(row => !row.startPending).map(presentSession);
  }

  sessionRows(projectId: string): SessionRow[] {
    this.project(projectId);
    return this.db.prepare(
      "SELECT * FROM sessions WHERE projectId = ? ORDER BY updatedAt DESC, rowid DESC",
    ).all(projectId) as SessionRow[];
  }

  createSession(projectId: string, conversationId: ConversationId, title: string, {
    autoTitlePending = false, titleIsExplicit = false, startId,
  }: SessionCreation = {}): Session {
    const now = Date.now();
    const session = { id: startId ?? randomUUID(), projectId, title, createdAt: now, updatedAt: now };
    this.db.prepare(
      "INSERT INTO sessions (id, projectId, conversationId, title, createdAt, updatedAt, autoTitlePending, titleIsExplicit, startPending) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(session.id, projectId, conversationId, title, session.createdAt, session.updatedAt,
      Number(autoTitlePending), Number(titleIsExplicit), Number(startId !== undefined));
    return session;
  }

  pendingStarts(): Pick<SessionRow, "id" | "conversationId">[] {
    return this.db.prepare("SELECT id, conversationId FROM sessions WHERE startPending = 1").all() as
      Pick<SessionRow, "id" | "conversationId">[];
  }

  findSession(id: string): SessionRow | undefined {
    return this.db.prepare("SELECT * FROM sessions WHERE id = ?").get(id) as SessionRow | undefined;
  }

  finishSessionStart(id: string): Session {
    const row = this.db.prepare("UPDATE sessions SET startPending = 0 WHERE id = ? RETURNING *").get(id) as SessionRow;
    return presentSession(row);
  }

  discardSessionStart(id: string): void {
    this.db.prepare("DELETE FROM sessions WHERE id = ? AND startPending = 1").run(id);
  }

  touchSession(sessionId: string): void {
    this.db.prepare("UPDATE sessions SET updatedAt = ? WHERE id = ?").run(Date.now(), sessionId);
  }

  sessionsAwaitingTitle(): Pick<SessionRow, "id" | "conversationId">[] {
    return this.db.prepare("SELECT id, conversationId FROM sessions WHERE autoTitlePending = 1").all() as
      Pick<SessionRow, "id" | "conversationId">[];
  }

  setAutomaticTitle(sessionId: string, title: string): void {
    this.db.prepare("UPDATE sessions SET title = ?, autoTitlePending = 0, titleIsExplicit = 0 WHERE id = ? AND autoTitlePending = 1")
      .run(title, sessionId);
  }

  renameSession(projectId: string, sessionId: string, title: string): Session {
    const row = this.db.prepare(
      "UPDATE sessions SET title = ?, autoTitlePending = 0, titleIsExplicit = 1 WHERE projectId = ? AND id = ? AND startPending = 0 RETURNING *",
    ).get(title, projectId, sessionId) as SessionRow | undefined;
    if (!row) throw new Error("Session not found in this project.");
    return presentSession(row);
  }

  session(projectId: string, sessionId: string): SessionRow {
    const row = this.db.prepare(
      "SELECT * FROM sessions WHERE projectId = ? AND id = ? AND startPending = 0",
    ).get(projectId, sessionId) as SessionRow | undefined;
    if (!row) throw new Error("Session not found in this project.");
    return row;
  }

  projectOf(conversationId: ConversationId): string {
    const row = this.db.prepare(
      "SELECT projectId FROM sessions WHERE conversationId = ?",
    ).get(conversationId);
    if (!row) throw new Error("Conversation is not attached to a project.");
    return row.projectId as string;
  }

  sessionSelection(conversationId: ConversationId): { projectId: string; sessionId: string } | undefined {
    return this.db.prepare("SELECT projectId, id AS sessionId FROM sessions WHERE conversationId = ?")
      .get(conversationId) as { projectId: string; sessionId: string } | undefined;
  }

  notificationLabels({ projectId, sessionId }: Selection): NotificationActivity["notificationLabels"] {
    const row = this.db.prepare(`
      SELECT CASE WHEN projects.name <> projects.directory THEN projects.name ELSE '' END AS projectName,
        sessions.title AS sessionTitle
      FROM sessions JOIN projects ON projects.id = sessions.projectId
      WHERE sessions.id = ? AND sessions.projectId = ? AND sessions.startPending = 0
    `).get(sessionId, projectId) as { projectName: string; sessionTitle: string } | undefined;
    return row && { projectName: row.projectName, sessionTitle: row.sessionTitle };
  }

  hasConversation(conversationId: number): boolean {
    return this.db.prepare("SELECT 1 FROM sessions WHERE conversationId = ?").get(conversationId) !== undefined;
  }

  sessionActivities(): StoredSessionActivity[] {
    const rows = this.db.prepare("SELECT * FROM session_activity").all();
    return rows.map(row => ({
      conversationId: row.conversationId as ConversationId,
      taskId: row.taskId as number,
      state: row.state as SessionActivity["state"],
      settled: Boolean(row.settled),
      ...(row.resultEntryId === null ? {} : { resultEntryId: row.resultEntryId as number }),
    }));
  }

  saveSessionActivity(conversationId: ConversationId, activity: Omit<StoredSessionActivity, "conversationId">): void {
    // An asynchronous Durable receipt must never recreate a removed session.
    this.db.prepare(`
      INSERT INTO session_activity (conversationId, taskId, state, settled, resultEntryId)
      SELECT conversationId, ?, ?, ?, ? FROM sessions WHERE conversationId = ?
      ON CONFLICT(conversationId) DO UPDATE SET
        taskId = excluded.taskId, state = excluded.state,
        settled = excluded.settled, resultEntryId = excluded.resultEntryId
    `).run(activity.taskId, activity.state, Number(activity.settled), activity.resultEntryId ?? null, conversationId);
  }

  clearSessionActivity(conversationId: ConversationId): void {
    this.db.prepare("DELETE FROM session_activity WHERE conversationId = ?").run(conversationId);
  }

  private removalRow(): RemovalRow | undefined {
    return this.db.prepare("SELECT projectId, removeProject, roots, conversations FROM pending_removal WHERE singleton = 1")
      .get() as RemovalRow | undefined;
  }

  pendingRemoval(): PendingRemoval | undefined {
    const row = this.removalRow();
    if (!row) return undefined;
    const plan = { projectId: row.projectId, removeProject: Boolean(row.removeProject),
      roots: JSON.parse(row.roots) as ConversationId[], conversations: JSON.parse(row.conversations) as ConversationId[] };
    this.verifyRemoval(plan);
    return plan;
  }

  private verifyRemoval({ projectId, removeProject, roots, conversations }: PendingRemoval) {
    this.project(projectId);
    const rootIds = new Set(roots);
    const affected = new Set(conversations);
    const changed = () => new Error("The affected sessions changed. Review the removal again.");
    if ((!removeProject && rootIds.size !== 1) || (rootIds.size === 0 && affected.size !== 0)
      || rootIds.size !== roots.length || affected.size !== conversations.length
      || roots.some(id => !affected.has(id)) || conversations.some(id => !Number.isSafeInteger(id) || id < 1)) throw changed();
    const mapped = this.db.prepare(`
      SELECT projectId, conversationId FROM sessions WHERE conversationId IN (SELECT value FROM json_each(?))
    `).all(JSON.stringify(conversations));
    if (mapped.some(row => row.projectId !== projectId)) throw new Error("Removal would affect sessions in another workspace.");
    if (mapped.length !== rootIds.size || mapped.some(row => !rootIds.has(row.conversationId as ConversationId))
      || (removeProject && this.sessionRows(projectId).length !== mapped.length)) throw changed();
  }

  // Record the intent before Durable starts deleting in its own database.
  beginRemoval(plan: PendingRemoval): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (this.removalRow()) throw new Error("Another workspace removal is pending.");
      this.verifyRemoval(plan);
      this.db.prepare(`
        INSERT INTO pending_removal (singleton, projectId, removeProject, roots, conversations)
        VALUES (1, ?, ?, ?, ?)
      `).run(plan.projectId, Number(plan.removeProject), JSON.stringify(plan.roots), JSON.stringify(plan.conversations));
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  finishRemoval(plan: PendingRemoval): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.removalRow();
      const conversations = JSON.stringify(plan.conversations);
      if (!row || row.projectId !== plan.projectId || Boolean(row.removeProject) !== plan.removeProject
        || row.roots !== JSON.stringify(plan.roots) || row.conversations !== conversations) {
        throw new Error("The workspace removal does not match the recorded plan.");
      }
      this.verifyRemoval(plan);
      this.db.prepare(`
        DELETE FROM workspace_drafts WHERE projectId = ? AND draftId IN (
          SELECT id FROM sessions WHERE projectId = ? AND conversationId IN (SELECT value FROM json_each(?))
        )
      `).run(plan.projectId, plan.projectId, conversations);
      this.db.prepare(`
        DELETE FROM draft_images WHERE projectId = ? AND draftId IN (
          SELECT id FROM sessions WHERE projectId = ? AND conversationId IN (SELECT value FROM json_each(?))
        )
      `).run(plan.projectId, plan.projectId, conversations);
      this.db.prepare(`
        DELETE FROM sessions WHERE projectId = ? AND conversationId IN (SELECT value FROM json_each(?))
      `).run(plan.projectId, conversations);
      if (plan.removeProject) this.db.prepare("DELETE FROM projects WHERE id = ?").run(plan.projectId);
      this.db.exec("DELETE FROM pending_removal WHERE singleton = 1; COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  }

  cancelRemoval(): void {
    this.db.exec("DELETE FROM pending_removal WHERE singleton = 1");
  }

  outputCleanupPaths(): string[] {
    return this.db.prepare("SELECT path FROM tool_output_cleanup").all().map(row => row.path as string);
  }

  finishOutputCleanup(paths: string[]): void {
    if (!paths.length) return;
    this.db.prepare("DELETE FROM tool_output_cleanup WHERE path IN (SELECT value FROM json_each(?))")
      .run(JSON.stringify(paths));
    this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  }

  readonly modelsStore: ModelsStore = {
    read: async (provider, options) => {
      options?.signal?.throwIfAborted();
      const row = this.db.prepare("SELECT catalog FROM model_catalogs WHERE provider = ?").get(provider);
      return row && JSON.parse(row.catalog as string) as ModelsStoreEntry;
    },
    write: async (provider, catalog, options) => {
      options?.signal?.throwIfAborted();
      this.db.prepare(`
        INSERT INTO model_catalogs (provider, catalog) VALUES (?, ?)
        ON CONFLICT(provider) DO UPDATE SET catalog = excluded.catalog
      `).run(provider, JSON.stringify(catalog));
    },
    delete: async (provider, options) => {
      options?.signal?.throwIfAborted();
      this.db.prepare("DELETE FROM model_catalogs WHERE provider = ?").run(provider);
    },
  };

  deviceId(): string {
    const query = this.db.prepare("SELECT deviceId FROM installation WHERE singleton = 1");
    const existing = query.get();
    if (existing) return existing.deviceId as string;
    const deviceId = randomUUID();
    this.db.prepare("INSERT INTO installation (singleton, deviceId) VALUES (1, ?)").run(deviceId);
    return deviceId;
  }

  close(): void {
    this.db.close();
  }
}
