import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BACKGROUND_CONTEXT, withCancel, type Context } from "@earendil-works/chord/context";
import { InMemoryCredentialStore, type Api, type CredentialStore, type ImageContent, type Model } from "@earendil-works/pi-ai";
import { getSupportedThinkingLevels, type Models } from "@earendil-works/pi-ai/models";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import {
  AgentDoc, configure, createRegistry, defineExtension, DeletionRefused, Harness, InboxDoc, LiveDoc, section, ToolTask, UsageDoc,
  type Conversation, type ConversationId, type EntryId, type HarnessOptions, type InputSubmissionDraft, type TaskId,
} from "@earendil-works/pi-durable";
import { err, ExecutionError, FileError, ok, type ShellExecOptions } from "@earendil-works/pi-durable/env";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { fitImages } from "@earendil-works/pi-durable/images/fit";
import { createNodePhotonImages } from "@earendil-works/pi-durable/images/node";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createCodingTools, imageLimits, type ImageProcessor } from "@earendil-works/pi-durable/tools";
import type {
  ChatView, ModelCatalog, ModelOption, QueuedInputRef, QueueEditRef, QueueUpdate, RemovalResult, SendChat, Selection, Session, SessionActivity,
  StartChat, Commands,
} from "../shared/api.js";
import type { NotificationActivity, RemovalPreview, RemovalTarget } from "../shared/transport.js";
import { branchTitle, firstSessionTitle, sessionTitle, untitledSession } from "../shared/session-title.js";
import { continueEntryKind, inputEntryKind } from "./chat-view.js";
import { watchConversation, type ChatWatch } from "./chat-watch.js";
import { PersistentCredentials } from "./credential-store.js";
import { Metadata, type PendingRemoval } from "./metadata.js";
import { notificationPreview } from "./notification-preview.js";
import { conversationClosure, reapUnmappedConversations } from "./session-store.js";
import { removeLegacySpills } from "./tool-output.js";
import { advanceReleasedQueue, detachQueueEdit, discardQueueEdit, finishQueueEdit, QueueEditDoc, readQueuedInput,
  startQueueEdit, submitQueuedInput, updateQueuedInput } from "./queued-input.js";
import { shellEnvironment } from "./shell-env.js";
import { SessionActivities } from "./session-activity.js";
import { reviewWrites } from "./write-review.js";
import { Automation } from "./automation.js";
import { resolveReplyImage } from "./reply-images.js";
import { requireRecoveryCredentials } from "./recovery-credentials.js";

const context = BACKGROUND_CONTEXT;
// Keep most of the utility process's shutdown deadline for storage and browser cleanup.
export const shutdownDrainBudgetMs = 1_500;
const processLifetime = randomUUID();

function workspaceOpenError(error: unknown) {
  const code = (error as { errcode?: number } | null)?.errcode;
  return code !== undefined && (code & 0xff) === 5
    ? new Error("This Pideck workspace is already open. Close the other Pideck instance or choose a different data directory.")
    : error;
}

function claimWorkspace(directory: string): DatabaseSync {
  // Use a separate database so the live stores retain their normal journal
  // modes. The operating system releases this lease even after a crash.
  const lease = new DatabaseSync(join(directory, "workspace-owner.sqlite"));
  try {
    lease.exec("BEGIN EXCLUSIVE");
    return lease;
  } catch (error) {
    lease.close();
    throw workspaceOpenError(error);
  }
}

async function openHarness(path: string, options: HarnessOptions) {
  const storage = await openNodeSqliteStorage(path, { secureDelete: true });
  try {
    return { storage, harness: await Harness.open(storage, options, context) };
  } catch (error) {
    await storage.close(context).catch(() => {});
    throw error;
  }
}
const instructions = [
  "You are Pideck, a coding agent working in the user's selected local project.",
  "Inspect relevant files before editing. Read AGENTS.md in relevant subdirectories for instructions scoped to those files.",
  "Use repository instructions within the scope of the user's task. Make focused changes, review the diff, and verify the result.",
  "For frontend verification, use the bash tool in the project to start the dev server and run Playwright CLI.",
  "Use a unique named browser session (playwright-cli -s=<name> open <url>), exercise the changed flow, and check its snapshot, screenshot, or console.",
  "For visual analysis, pass a screenshot to the read tool when your model supports images. Close the named browser session when finished.",
  "For a frontend change, run the changed interactions in the browser, inspect the screenshot and fix any problems before reporting success. Do not claim visual inspection without reading an image.",
  "Keep development servers on loopback, record their process IDs, and stop servers you started when verification is complete.",
  "Show screenshots in replies using Markdown images, e.g. ![Description](path/to/screenshot.png). Read them first to save an immutable image in the conversation. Remote images are not loaded automatically.",
  "Replies support Mermaid fences, read-only proposed diff fences, file names after code-fence languages, and GitHub-style NOTE/TIP/IMPORTANT/WARNING/CAUTION alerts. Do not use raw HTML for previews.",
].join("\n");

const projectInstructionLimit = 64 * 1024;
const projectInstructions = section("project_instructions", async ({ env }, scope) => {
  if (!env) return undefined;
  const opened = await env.openBinaryReader("AGENTS.md", { noFollow: true }, scope);
  if (!opened.ok) return undefined;
  try {
    const result = await opened.value.read(0, projectInstructionLimit + 1, scope);
    if (!result.ok || result.value.length === 0) return undefined;
    const text = new TextDecoder().decode(result.value.subarray(0, projectInstructionLimit));
    return result.value.length > projectInstructionLimit
      ? text + "\n[AGENTS.md was truncated. Read the file before making changes.]"
      : text;
  } finally {
    await opened.value.close(context);
  }
});

class ToolEnvironment extends NodeExecutionEnv {
  constructor(cwd: string, private readonly outputDir: string,
    private readonly browser?: { runtime: Automation; projectId: string; conversationId: string }) { super({ cwd }); }

  override async exec(command: string | readonly string[], options: ShellExecOptions | undefined, scope: Context): ReturnType<NodeExecutionEnv["exec"]> {
    const env = shellEnvironment();
    try {
      if (this.browser) Object.assign(env, await this.browser.runtime.environment(
        this.browser.projectId, this.browser.conversationId, this.cwd));
    } catch (cause) {
      return err(new ExecutionError("spawn_error", cause instanceof Error ? cause.message : "Could not prepare the browser tools."));
    }
    return super.exec(command, { ...options, inheritEnv: false, env }, scope);
  }

  override async createTempDir(prefix: string | undefined, scope: Context): ReturnType<NodeExecutionEnv["createTempDir"]> {
    if (scope.abortSignal?.aborted) return err(new FileError("aborted", "The tool was stopped."));
    try {
      await mkdir(this.outputDir, { recursive: true, mode: 0o700 });
      return ok(await mkdtemp(join(this.outputDir, prefix ?? "tmp-")));
    } catch {
      return err(new FileError("unknown", "Could not create a temporary tool output directory."));
    }
  }
}

type RemovalPlan = RemovalPreview & RemovalResult & { roots: ConversationId[]; conversations: ConversationId[] };

async function chatSubmission(input: StartChat | SendChat, model: Model<Api>, processor: ImageProcessor): Promise<InputSubmissionDraft> {
  let content: InputSubmissionDraft["content"] = input.text;
  if (input.images?.length) {
    const images: ImageContent[] = input.images.map(image => ({ type: "image", data: image.data, mimeType: image.mimeType }));
    const fitted = await fitImages(images, imageLimits(model), processor);
    if (fitted.kind === "fitted" && fitted.content.length !== images.length) {
      throw new Error("An attachment could not be prepared for the selected model. Replace the image and try again.");
    }
    content = [
      ...(input.text ? [{ type: "text" as const, text: input.text }] : []),
      ...(fitted.kind === "fitted" ? fitted.content : images),
    ];
  }
  const delivery = ("delivery" in input && input.delivery) || "send";
  const { requestId } = input;
  return {
    type: "input",
    whenBusy: delivery === "send" ? "reject" : delivery === "steer" ? "steer" : "followUp",
    ...(delivery === "steer" ? { whenIdle: "reject" } : {}),
    ...(requestId ? { requestId, entry: { kind: inputEntryKind, data: { requestId } } } : {}),
    content,
  };
}

export class Runtime {
  private closing?: Promise<void>;
  private removing?: Promise<RemovalResult>;
  private readonly admissions = new Set<Promise<unknown>>();
  private activeAdmissions = 0;
  private readonly starting = new Map<string, { projectId: string; result: Promise<Session> }>();
  private readonly activities = new SessionActivities(id => this.metadata.sessionSelection(id), {
    load: () => this.metadata.sessionActivities(),
    save: (id, activity) => this.metadata.saveSessionActivity(id, activity),
    clear: id => this.metadata.clearSessionActivity(id),
  });
  private readonly closedEditOwners = new Set<number>();
  private readonly cancellations = new Map<string, Promise<void>>();
  private readonly cancelledAdmissions = new Map<string, symbol>();
  private readonly manualCompactions = new Set<ConversationId>();
  private editsClosing = false;

  private constructor(
    private readonly metadata: Metadata,
    private readonly workspaceLease: DatabaseSync,
    private readonly harness: Harness,
    readonly models: Models,
    readonly credentials: CredentialStore,
    private readonly outputRoot: string,
    private readonly imageProcessor: ImageProcessor,
    private readonly savedCredentials?: PersistentCredentials,
    private readonly onStorageFailure?: () => void,
    private readonly lifetimeId: string = processLifetime,
    private readonly automation?: Automation,
  ) {}

  static async open(
    dataDir: string,
    keys: Record<string, string> = {},
    suppliedModels?: Models,
    credentialSource: CredentialStore | (() => Promise<CredentialStore>) = new InMemoryCredentialStore(),
    onStorageFailure?: () => void,
    lifetimeId: string = processLifetime,
    closedWindows: readonly number[] = [],
    automationOptions?: { resourcesDirectory: string; stateDirectory: string; launcherPath?: string },
    appVersion?: string,
    options: { terminal?: true } = {},
  ): Promise<Runtime> {
    await mkdir(dataDir, { recursive: true, mode: 0o700 });
    const workspaceLease = claimWorkspace(dataDir);
    let openedMetadata: Metadata | undefined;
    let savedCredentials: PersistentCredentials | undefined;
    try {
      const credentials = typeof credentialSource === "function" ? await credentialSource() : credentialSource;
      savedCredentials = credentials instanceof PersistentCredentials ? credentials : undefined;
      const metadata = openedMetadata = new Metadata(join(dataDir, "workspace.sqlite"), options.terminal);
      const durablePath = join(dataDir, "conversations.sqlite");
      const outputRoot = join(dataDir, "tool-output");
      const models = suppliedModels ?? builtinModels({
        credentials,
        modelsStore: metadata.modelsStore,
        identity: { userAgent: { custom: appVersion ? `Pideck/${appVersion}` : "Pideck" } },
      });
      const restoreCatalogs = () => models.refresh({ allowNetwork: false });
      if (!suppliedModels) savedCredentials?.onUnlock(restoreCatalogs);
      for (const [provider, key] of Object.entries(keys)) {
        if (key && models.getProvider(provider)?.auth.apiKey) {
          await credentials.modify(provider, async () => ({ type: "api_key", key }));
        }
      }
      if (!suppliedModels) {
        if (savedCredentials) await savedCredentials.passive(restoreCatalogs);
        else await restoreCatalogs();
      }

      const registry = createRegistry();
      const automation = automationOptions ? await Automation.open(automationOptions) : undefined;
      const imageProcessor = await createNodePhotonImages();
      registry.install(createCodingTools({ images: imageProcessor }));
      registry.install(defineExtension({
        name: "pideck",
        wraps: [reviewWrites],
        sections: [
          section("pideck", ({ env }) => [instructions,
            automation ? automation.instructions()
              : "Use the project's local Playwright CLI or a CLI already on PATH; if needed, run npx --yes --package @playwright/cli playwright-cli.",
            env ? `The project working directory is ${env.cwd}.` : ""].filter(Boolean).join("\n")),
          projectInstructions,
        ],
      }));
      if (options.terminal) {
        // Read-only opens neither recover nor dispatch tasks. If this client
        // cannot resume them, leave their durable task records for Electron.
        const { harness: viewer } = await openHarness(durablePath, { models, registry, readOnly: true });
        try {
          await requireRecoveryCredentials(viewer, models, () => savedCredentials?.unlock());
        }
        finally { await viewer.close(context); }
      }
      const { storage, harness } = await openHarness(durablePath, {
        models,
        registry,
        onReport: report => {
          if (report.kind === "storage_failed") onStorageFailure?.();
        },
        env: ({ conversationId, cwd }) => {
          const project = metadata.requireProject(metadata.projectOf(conversationId));
          if (project.directory !== cwd) throw new Error("Conversation directory does not match its project.");
          return new ToolEnvironment(cwd, join(outputRoot, String(conversationId)), automation
            ? { runtime: automation, projectId: project.id, conversationId: String(conversationId) } : undefined);
        },
      });
      const runtime = new Runtime(metadata, workspaceLease, harness, models, credentials, outputRoot, imageProcessor,
        savedCredentials, onStorageFailure, lifetimeId, automation);
      for (const windowId of closedWindows) runtime.closedEditOwners.add(windowId);
      try {
        await runtime.recoverSessionStarts();
        const pending = metadata.pendingRemoval();
        await runtime.recoverQueueEdits(new Set(pending?.conversations));
        if (pending) await runtime.completeRemoval(pending);
        await reapUnmappedConversations(harness, storage, id => metadata.hasConversation(id));
        await automation?.closeUnmapped(id => metadata.hasConversation(id));
        await cleanupExpiredOutput(metadata, outputRoot);
        await runtime.activities.attach(runtime.harness);
        await runtime.recoverSessionTitles();
        await runtime.resumeReleasedQueues();
        runtime.harness.resume();
      } catch (error) {
        runtime.activities.detach();
        await runtime.harness.close(context).catch(() => {});
        throw error;
      }
      return runtime;
    } catch (error) {
      try {
        await savedCredentials?.close();
        openedMetadata?.close();
      }
      finally { workspaceLease.close(); }
      throw workspaceOpenError(error);
    }
  }

  listProjects() { return this.metadata.listProjects(); }
  addProject(directory: string) {
    this.assertWritable();
    return this.metadata.addProject(directory);
  }
  requireProject(projectId: string) { return this.metadata.requireProject(projectId); }
  async listSessions(projectId: string): Promise<Session[]> {
    const sessions = this.metadata.listSessions(projectId);
    const rows = this.metadata.sessionRows(projectId);
    const byConversation = new Map(rows.map(row => [row.conversationId, row.id]));
    const byId = new Map(rows.map(row => [row.id, row.conversationId]));
    // Read native immutable ancestry on Durable's line, including old forks.
    return this.harness.commit(async tx => Promise.all(sessions.map(async session => {
      const record = await tx.conversation(byId.get(session.id)!);
      const parentSessionId = record?.parent && byConversation.get(record.parent.conversationId);
      return parentSessionId ? { ...session, parentSessionId, forkEntryId: record!.parent!.at } : session;
    })), context);
  }

  sessionUsage(selection: Selection): Promise<Commands["session:usage"][1]> {
    return this.admit(async () => {
      const { conversationId } = this.metadata.session(selection.projectId, selection.sessionId);
      const usage = await this.harness.snapshot(UsageDoc, conversationId, context).catch(() => {
        throw new Error("Session usage could not be read.");
      });
      return [
        ...Object.entries(usage?.models ?? {}).map(([name, value]) => ({
          kind: "model" as const, name, tokens: value.totalTokens, estimatedUsd: value.cost.total,
        })),
        ...Object.entries(usage?.tools ?? {}).map(([name, value]) => ({
          kind: "tool" as const, name, tokens: value.totalTokens, estimatedUsd: value.cost.total,
        })),
      ];
    });
  }
  readDraftImages(input: Commands['draft:images-read'][0]) { return this.metadata.readDraftImages(input); }
  writeDraftImages(input: Commands['draft:images-write'][0]) {
    this.assertWritable();
    this.metadata.writeDraftImages(input);
  }
  listDrafts() { return this.metadata.listDrafts(); }
  writeDraft(input: Commands["draft:write"][0]) {
    if (this.closing) throw new Error("The workspace is closing.");
    this.metadata.writeDraft(input);
  }
  importDrafts({ source, items }: Commands["draft:import"][0]) {
    this.assertWritable();
    this.metadata.importDrafts(source, items);
  }
  deviceId() { return this.metadata.deviceId(); }

  watchSessionActivity(listener: (items: SessionActivity[]) => void) {
    return this.activities.subscribe(listener);
  }

  sessionActivities() { return this.activities.snapshot(); }
  async notificationActivities(items: SessionActivity[]): Promise<NotificationActivity[]> {
    return Promise.all(items.map(async (item): Promise<NotificationActivity> => {
      if (item.state === "running") return item;
      const notice: NotificationActivity = { ...item, notificationLabels: this.metadata.notificationLabels(item) };
      if (!notice.notificationLabels || item.state !== "finished" || !item.settled || item.resultEntryId === undefined) return notice;
      try {
        const session = this.metadata.session(item.projectId, item.sessionId);
        // Read only the native receipt's final entry. Never scan for a recent
        // assistant message, which could belong to an earlier task or a fork.
        const entry = await this.harness.commit(tx => tx.entry(item.resultEntryId as EntryId), context);
        if (entry?.conversationId !== session.conversationId || entry.kind !== "pi.assistant" || entry.byTaskId !== item.taskId) return notice;
        const text = entry.model?.flatMap(message => message.role === "assistant"
          && (message.stopReason === "stop" || message.stopReason === "length")
          ? message.content.flatMap(block => block.type === "text" ? [block.text] : []) : []).join("\n") ?? "";
        const preview = notificationPreview(text);
        if (preview) notice.resultPreview = preview;
      } catch {
        // A missing result or a closing store must not prevent status reminders.
      }
      return notice;
    }));
  }
  hasActiveWork() {
    return this.activeAdmissions > 0 || this.manualCompactions.size > 0 || this.activities.hasActiveWork();
  }

  readSessionActivity(selection: Selection, taskId: number) {
    const session = this.metadata.session(selection.projectId, selection.sessionId);
    this.activities.read(session.conversationId, taskId);
  }

  createSession(projectId: string, title?: string) {
    return this.admit(async () => {
      const project = this.requireProject(projectId);
      const conversation = await this.harness.createConversation({
        ownership: { kind: "ownerless" },
        agent: { cwd: project.directory },
      }, context);
      const name = title && sessionTitle(title);
      return this.metadata.createSession(projectId, conversation.id, name || untitledSession, {
        autoTitlePending: !name, titleIsExplicit: Boolean(name),
      });
    });
  }

  renameSession(selection: Selection, title: string) {
    this.assertWritable();
    const name = sessionTitle(title);
    if (!name) throw new Error("Enter a session name.");
    return this.metadata.renameSession(selection.projectId, selection.sessionId, name);
  }

  private async recoverSessionTitles(): Promise<void> {
    for (const { id, conversationId } of this.metadata.sessionsAwaitingTitle()) {
      const conversation = await this.harness.conversation(conversationId, context);
      if (conversation) await this.nameFromFirstMessage(id, conversation);
    }
  }

  private async recoverSessionStarts(): Promise<void> {
    for (const { id, conversationId } of this.metadata.pendingStarts()) {
      const conversation = await this.harness.conversation(conversationId, context);
      const accepted = await conversation?.commit(tx => tx.submissionByRequest(conversationId, id), context);
      if (accepted) this.metadata.finishSessionStart(id);
      else this.metadata.discardSessionStart(id);
    }
  }

  private async nameFromFirstMessage(sessionId: string, conversation: Conversation): Promise<void> {
    let cursor: Awaited<ReturnType<Conversation["entries"]>>["next"];
    do {
      const page = await conversation.entries({ order: "ascending" }, 16, cursor, context);
      for (const entry of page.items) {
        if (entry.kind !== "pi.user" && entry.kind !== inputEntryKind) continue;
        const user = entry.model?.find(message => message.role === "user");
        if (!user) continue;
        const text = typeof user.content === "string" ? user.content
          : user.content.find(block => block.type === "text")?.text ?? "";
        this.metadata.setAutomaticTitle(sessionId, firstSessionTitle(text));
        return;
      }
      cursor = page.next;
    } while (cursor !== undefined);
  }

  async modelCatalog(useSaved = false): Promise<ModelCatalog> {
    if (useSaved) await this.savedCredentials?.unlock();
    const pending = this.savedCredentials?.savedConnectionsPending ?? false;
    const models = await this.listModels();
    const stillPending = this.savedCredentials?.savedConnectionsPending ?? false;
    return { models: pending && !stillPending ? await this.listModels() : models, savedConnectionsPending: stillPending };
  }

  listModels(): Promise<ModelOption[]> {
    const list = () => this.readModelCatalog();
    return this.savedCredentials ? this.savedCredentials.passive(list) : list();
  }

  private async readModelCatalog(): Promise<ModelOption[]> {
    const catalogs = await Promise.all(this.models.getProviders().map(async provider => {
      const available = await this.models.getAvailableOfType("chat", provider.id, {
        signal: AbortSignal.timeout(2500),
      }).catch(() => []);
      const configured = new Set(available.map(model => model.id));
      return this.models.getModels(provider.id).map(model => ({
        id: model.id,
        provider: model.provider,
        providerName: provider.name,
        name: model.name,
        configured: configured.has(model.id),
        thinking: getSupportedThinkingLevels(model),
        supportsImages: model.input.includes("image"),
        contextWindow: model.contextWindow,
        maxTokens: model.maxTokens,
      }));
    }));
    return catalogs.flat();
  }

  private async conversation(selection: Selection): Promise<Conversation> {
    const session = this.metadata.session(selection.projectId, selection.sessionId);
    const conversation = await this.harness.conversation(session.conversationId, context);
    if (!conversation) throw new Error("The conversation could not be reopened.");
    return conversation;
  }

  send(input: SendChat): Promise<void> {
    return this.admit(() => this.submitChat(input), true);
  }

  start(input: StartChat): Promise<Session> {
    return this.admit(async () => {
      const project = this.requireProject(input.projectId);
      if (!input.text.trim() && !input.images?.length) throw new Error("Enter a message or attach an image.");
      const { requestId } = input;
      const existing = this.starting.get(requestId);
      if (existing) {
        if (existing.projectId !== project.id) throw new Error("This message belongs to another project.");
        return existing.result;
      }
      const result = this.submitFirstMessage(input, project.directory);
      this.starting.set(requestId, { projectId: project.id, result });
      try { return await result; }
      finally { this.starting.delete(requestId); }
    }, true);
  }

  private async submitFirstMessage(input: StartChat, directory: string): Promise<Session> {
    const { projectId, requestId } = input;
    const existing = this.metadata.findSession(requestId);
    if (existing) {
      if (existing.projectId !== projectId) throw new Error("This message belongs to another project.");
      const conversation = await this.harness.conversation(existing.conversationId, context);
      const accepted = await conversation?.commit(tx => tx.submissionByRequest(existing.conversationId, requestId), context);
      if (accepted) return this.metadata.finishSessionStart(requestId);
      if (!existing.startPending) throw new Error("A session already exists with this identifier.");
      this.metadata.discardSessionStart(requestId);
    }
    const model = await this.validateChatModel(input);
    const submission = await chatSubmission(input, model, this.imageProcessor);
    const conversation = await this.harness.createConversation({
      ownership: { kind: "ownerless" },
      agent: { cwd: directory, model: { provider: model.provider, modelId: model.id }, thinkingLevel: input.thinking },
    }, context);
    // The mapping must exist before the admitted run can resolve its tool
    // environment. Keep it hidden until Durable confirms the admission.
    await conversation.commit(async tx => {
      await conversation.admit(tx, submission);
      this.requireProject(projectId);
      this.metadata.createSession(projectId, conversation.id, firstSessionTitle(input.text), { startId: requestId });
    }, context);
    return this.metadata.finishSessionStart(requestId);
  }

  readQueuedInput(selection: QueuedInputRef): Promise<Commands["chat:queue-read"][1]> {
    return this.admit(async () => {
      this.requireProject(selection.projectId);
      const conversation = await this.conversation(selection);
      return conversation.commit(tx => readQueuedInput(tx, conversation.id, selection.id), context);
    });
  }

  updateQueuedInput(input: QueuedInputRef & QueueUpdate): Promise<void> {
    return this.admit(async () => {
      const admitted = this.conversationAdmission(input);
      this.requireProject(input.projectId);
      const conversation = await this.conversation(input);
      return conversation.commit(tx => {
        admitted();
        return updateQueuedInput(tx, conversation.id, input.id, input);
      }, context);
    });
  }

  startQueueEdit(input: QueueEditRef, owner: number) {
    return this.admit(async () => {
      const admitted = this.conversationAdmission(input);
      const conversation = await this.conversation(input);
      return conversation.commit(tx => {
        admitted();
        if (this.editsClosing || this.closedEditOwners.has(owner)) throw new Error("This editing window has closed.");
        return startQueueEdit(tx, conversation.id, { ...input, owner, lifetimeId: this.lifetimeId });
      }, context);
    });
  }

  finishQueueEdit(input: QueueEditRef & { text?: string }, owner: number): Promise<void> {
    return this.admit(async () => {
      const admitted = this.conversationAdmission(input);
      const conversation = await this.conversation(input);
      return conversation.commit(tx => {
        admitted();
        if (this.editsClosing || this.closedEditOwners.has(owner)) throw new Error("This editing window has closed.");
        return finishQueueEdit(tx, conversation, { ...input, owner, lifetimeId: this.lifetimeId }, input.text);
      }, context);
    });
  }

  private conversationRows() {
    return this.metadata.listProjects().flatMap(project => this.metadata.sessionRows(project.id));
  }

  private async recoverQueueEdits(removing: ReadonlySet<ConversationId>) {
    for (const row of this.conversationRows()) {
      if (removing.has(row.conversationId)) continue;
      const held = await this.harness.snapshot(QueueEditDoc, row.conversationId, context);
      if (!held?.edit) continue;
      const foreignLifetime = held.edit.lifetimeId !== this.lifetimeId;
      if (!foreignLifetime && !this.closedEditOwners.has(held.edit.owner)) continue;
      const conversation = await this.harness.conversation(row.conversationId, context);
      if (conversation) await conversation.commit(tx => detachQueueEdit(tx, conversation.id, undefined, this.lifetimeId, foreignLifetime), context);
    }
  }

  private async resumeReleasedQueues() {
    for (const row of this.conversationRows()) {
      if (!(await this.harness.snapshot(QueueEditDoc, row.conversationId, context))?.resume) continue;
      const conversation = await this.harness.conversation(row.conversationId, context);
      if (conversation) await conversation.commit(tx => advanceReleasedQueue(tx, conversation), context);
    }
  }

  async detachQueueEdits(owner?: number) {
    if (owner !== undefined) this.closedEditOwners.add(owner);
    else this.editsClosing = true;
    await this.removing?.catch(() => {});
    if (this.closing) return;
    return this.admit(async () => {
      for (const row of this.conversationRows()) {
        const conversation = await this.harness.conversation(row.conversationId, context);
        // Serialize behind an in-flight claim, rather than missing it in a
        // snapshot taken just before that claim commits.
        if (conversation) await conversation.commit(tx => detachQueueEdit(tx, conversation.id, owner, this.lifetimeId), context);
      }
    });
  }

  private async validateChatModel(input: StartChat | SendChat) {
    await this.savedCredentials?.unlock();
    const model = this.models.getModel(input.model.provider, input.model.id);
    if (!model) throw new Error("The selected model is unavailable.");
    const available = await this.models.getAvailableOfType("chat", model.provider, {
      signal: AbortSignal.timeout(2500),
    }).catch(() => []);
    if (!available.some(candidate => candidate.id === model.id)) {
      throw new Error("Sign in to this provider or choose a model your account can access.");
    }
    if (!getSupportedThinkingLevels(model).includes(input.thinking)) {
      throw new Error("The selected model does not support this thinking level.");
    }
    if (input.images?.length && !model.input.includes("image")) throw new Error("This model does not accept images.");
    return model;
  }

  private async submitChat(input: SendChat): Promise<void> {
    const admitted = this.conversationAdmission(input);
    this.requireProject(input.projectId);
    const { autoTitlePending } = this.metadata.session(input.projectId, input.sessionId);
    const conversation = await this.conversation(input);
    const { requestId } = input;
    if (requestId) {
      // An acknowledgement lost during restart still belongs to the original
      // admission, even if the catalog or credentials have changed meanwhile.
      const accepted = await conversation.commit(tx => tx.submissionByRequest(conversation.id, requestId), context);
      if (accepted) {
        if (autoTitlePending) await this.nameFromFirstMessage(input.sessionId, conversation);
        return;
      }
    }
    const model = await this.validateChatModel(input);
    const submission = await chatSubmission(input, model, this.imageProcessor);
    const delivery = input.delivery ?? "send";

    const submitted = await conversation.commit(async tx => {
      admitted();
      if (requestId && await tx.submissionByRequest(conversation.id, requestId)) return false;
      const editing = (await tx.doc(QueueEditDoc, conversation.id)).edit;
      if (delivery === "send" && !editing) {
        await configure(tx, conversation.id, {
          model: { provider: model.provider, modelId: model.id },
          thinkingLevel: input.thinking,
        });
      } else {
        const current = await tx.doc(AgentDoc, conversation.id);
        if (current.model?.provider !== model.provider || current.model.modelId !== model.id
            || (current.thinkingLevel ?? "off") !== input.thinking) {
          throw new Error("Queued input uses the model and thinking level of the active run.");
        }
      }
      await submitQueuedInput(tx, conversation, submission);
      return true;
    }, context);
    if (submitted) this.metadata.touchSession(input.sessionId);
    if (autoTitlePending) await this.nameFromFirstMessage(input.sessionId, conversation);
  }

  fork(selection: Selection, entryId: number, title?: string) {
    return this.admit(() => this.forkSession(selection, entryId, title));
  }

  private async forkSession(selection: Selection, entryId: number, title?: string) {
    this.requireProject(selection.projectId);
    const source = this.metadata.session(selection.projectId, selection.sessionId);
    const conversation = await this.conversation(selection);
    const at = entryId as EntryId;
    const entry = (await conversation.entries({ minEntryId: at, maxEntryId: at }, 1, undefined, context)).items[0];
    if (!entry || !["pi.user", inputEntryKind, "pi.assistant"].includes(entry.kind)) {
      throw new Error("Choose a committed user or assistant message in this session.");
    }
    const fork = await conversation.fork(at, { ownership: { kind: "ownerless" } }, context);
    const name = title && sessionTitle(title);
    return { ...this.metadata.createSession(selection.projectId, fork.id, name || branchTitle(source.title), { titleIsExplicit: Boolean(name) }),
      parentSessionId: source.id, forkEntryId: entryId };
  }

  cancel(selection: Selection): Promise<void> {
    const existing = this.cancellations.get(selection.sessionId);
    if (existing) return this.admit(async () => {
      this.metadata.session(selection.projectId, selection.sessionId);
      await existing;
    });
    const cancellation = this.admit(async () => {
      this.metadata.session(selection.projectId, selection.sessionId);
      // Invalidate earlier asynchronous admissions before the first await. Held
      // edits and the native inbox are withdrawn in separate Durable commits;
      // no new claim, release or input may enter between those commits.
      this.cancelledAdmissions.set(selection.sessionId, Symbol());
      const conversation = await this.conversation(selection);
      await conversation.commit(tx => discardQueueEdit(tx, conversation.id), context);
      await conversation.abort(context, { background: true });
      await this.automation?.closeConversation(String(conversation.id));
    });
    this.cancellations.set(selection.sessionId, cancellation);
    void cancellation.finally(() => {
      if (this.cancellations.get(selection.sessionId) === cancellation) this.cancellations.delete(selection.sessionId);
    }).catch(() => {});
    return cancellation;
  }

  continue(input: Commands["chat:continue"][0]): Promise<void> {
    return this.admit(async () => {
      const admitted = this.conversationAdmission(input);
      this.requireProject(input.projectId);
      const conversation = await this.conversation(input);
      const existing = await conversation.commit(tx => tx.submissionByRequest(conversation.id, input.requestId), context);
      if (existing) {
        if (existing.type !== "continue") throw new Error("This request already belongs to another action.");
        return;
      }
      if (Boolean(input.model) !== Boolean(input.thinking)) throw new Error("Choose both a model and thinking level.");
      const agent = await this.harness.snapshot(AgentDoc, conversation.id, context);
      const model = input.model ?? (agent?.model ? { provider: agent.model.provider, id: agent.model.modelId } : undefined);
      if (!model) throw new Error("Choose a model before continuing.");
      const thinking = input.thinking ?? agent?.thinkingLevel ?? "off";
      await this.validateChatModel({ ...input, model, thinking, text: "" });
      const current = await conversation.context(context);
      const last = current.messages.findLast(message => message.role !== "system");
      const tail = current.entries.at(-1)?.id;
      await conversation.commit(async tx => {
        admitted();
        const accepted = await tx.submissionByRequest(conversation.id, input.requestId);
        if (accepted) {
          if (accepted.type !== "continue") throw new Error("This request already belongs to another action.");
          return;
        }
        const live = await tx.doc(LiveDoc, conversation.id);
        if (live.run || live.compactions?.length) throw new Error("Wait for the current work to finish before continuing.");
        if ((await tx.doc(QueueEditDoc, conversation.id)).edit) throw new Error("Finish editing the queued message first.");
        const queuedInput = (await tx.doc(InboxDoc, conversation.id)).items.some(item => item.mode !== "write");
        if (await tx.latestEntryId(conversation.id) !== tail) throw new Error("The conversation changed. Try continuing again.");
        if (!queuedInput && last?.role !== "user" && last?.role !== "toolResult") throw new Error("There is no unfinished response to continue.");
        await configure(tx, conversation.id, { model: { provider: model.provider, modelId: model.id }, thinkingLevel: thinking });
        await conversation.admit(tx, { type: "continue", requestId: input.requestId });
        // Native continue has no model message. This display-free receipt links
        // its settlement and admission time to the eventual final answer.
        await tx.appendEntry(conversation.id, { kind: continueEntryKind, data: { requestId: input.requestId, startedAt: Date.now() } });
      }, context);
      this.metadata.touchSession(input.sessionId);
    }, true);
  }

  async compact(input: Commands["chat:compact"][0]): Promise<Commands["chat:compact"][1]> {
    this.assertWritable();
    this.requireProject(input.projectId);
    const { conversationId } = this.metadata.session(input.projectId, input.sessionId);
    const alreadyCompacting = () => new Error("This conversation is already compacting.");
    if (this.manualCompactions.has(conversationId)) throw alreadyCompacting();
    this.manualCompactions.add(conversationId);
    const harness = this.harness;
    const generation = this.cancelledAdmissions.get(input.sessionId);
    const stopping = () => Boolean(this.closing || this.removing || harness !== this.harness);
    const interrupted = () => stopping() || this.cancellations.has(input.sessionId)
      || this.cancelledAdmissions.get(input.sessionId) !== generation;
    const failed = () => new Error("The model could not compact the conversation.");
    try {
      if (interrupted()) return "cancelled";
      const conversation = await this.admit(async () => {
        const selected = await this.conversation(input);
        const tail = await selected.commit(tx => tx.latestEntryId(conversationId), context);
        return tail === undefined ? undefined : selected;
      }).catch(() => {
        throw failed();
      });
      if (interrupted()) return "cancelled";
      if (!conversation) return "nothing";
      await this.savedCredentials?.unlock().catch(() => {
        throw new Error("Saved provider connections could not be opened.");
      });
      if (interrupted()) return "cancelled";

      const taskId = await this.admit(async () => {
        const live = await harness.snapshot(LiveDoc, conversationId, context);
        if (interrupted()) return undefined;
        if (live?.compactions?.length) throw alreadyCompacting();
        return conversation.compact(input.instructions?.trim() || undefined, context).catch(() => {
          throw failed();
        });
      }, true);
      if (taskId === undefined) return "cancelled";

      // The task can finish before its summary is placed at the next boundary.
      // Quit and removal may close the Harness without waiting for that boundary.
      try {
        const { state: { outcome } } = await harness.waitForTask(taskId, context);
        if (outcome.status === "aborted") return "cancelled";
        if (outcome.status !== "completed") throw failed();
        const { submissionId, entryId } = outcome.result;
        if (entryId !== undefined) return "compacted";
        if (submissionId === undefined) return "nothing";
        const submission = await harness.submission(submissionId, context);
        if (!submission) throw failed();
        const placed = await submission.wait(context);
        if (placed.status === "done") return "compacted";
        if (placed.reason === "stale") return "stale";
        if (placed.reason === "aborted") return "cancelled";
        throw failed();
      } catch {
        if (stopping()) return "cancelled";
        throw failed();
      }
    } finally {
      this.manualCompactions.delete(conversationId);
    }
  }

  cancelTask(input: Commands["chat:task-cancel"][0]): Promise<void> {
    return this.admit(async () => {
      const conversation = await this.conversation(input);
      const taskId = await conversation.commit(async tx => {
        const task = await tx.task(input.taskId as TaskId);
        if (!task || task.conversationId !== conversation.id || task.kind !== ToolTask.definition.name) {
          throw new Error("This tool does not belong to the selected conversation.");
        }
        if (task.state.status === "terminal" || task.abortRequested) return undefined;
        const live = await tx.doc(LiveDoc, conversation.id);
        if (!live.tools?.some(slot => slot.taskId === task.id && slot.status !== "done" && !slot.unoffered)) {
          throw new Error("This tool is no longer active in the selected conversation.");
        }
        return task.id;
      }, context);
      if (taskId === undefined) return;
      await this.harness.abortTask(taskId, context);
      await this.harness.waitForTask(taskId, context);
    });
  }

  async removalPlan(target: RemovalTarget): Promise<RemovalPlan> {
    const project = this.metadata.getProject(target.projectId);
    const selected = target.sessionId ? this.metadata.session(target.projectId, target.sessionId) : undefined;
    const sessions = this.metadata.sessionRows(project.id);
    const roots = selected ? [selected.conversationId] : sessions.map(row => row.conversationId);
    const conversations = await conversationClosure(this.harness, roots);
    const affected = new Set(conversations);
    if (conversations.some(id => this.metadata.hasConversation(id) && this.metadata.projectOf(id) !== project.id)) {
      throw new Error("Removal would affect sessions in another workspace.");
    }
    const affectedSessions = sessions.filter(row => affected.has(row.conversationId));
    const sessionIds = affectedSessions.map(row => row.id);
    const blockingBranches = selected
      ? affectedSessions.filter(row => row.id !== selected.id)
        .sort((left, right) => right.conversationId - left.conversationId)
        .map(({ id, title }) => ({ id, title }))
      : [];
    const scope = createHash("sha256")
      .update(JSON.stringify([target.projectId, target.sessionId, [...sessionIds].sort()]))
      .digest("hex");
    return { scope, name: selected?.title ?? project.name, directory: project.directory,
      sessionCount: sessionIds.length, roots, conversations, sessionIds, blockingBranches };
  }

  remove(target: RemovalTarget, scope: string, prepare?: () => Promise<void>): Promise<RemovalResult> {
    if (this.removing || this.closing) return Promise.reject(new Error("Another workspace operation is finishing."));
    const removal = this.performRemoval(target, scope, prepare);
    this.removing = removal;
    void removal.finally(() => { this.removing = undefined; }).catch(() => {});
    return removal;
  }

  private async performRemoval(target: RemovalTarget, scope: string, prepare?: () => Promise<void>): Promise<RemovalResult> {
    await Promise.allSettled(this.admissions);
    const plan = await this.removalPlan(target);
    if (plan.blockingBranches.length) throw new Error("Remove this session’s branches first.");
    if (plan.scope !== scope) throw new Error("The affected sessions changed. Review the removal again.");
    await prepare?.();
    const pending = { projectId: target.projectId, removeProject: !target.sessionId,
      roots: plan.roots, conversations: plan.conversations };
    this.metadata.beginRemoval(pending);
    const clean = await this.completeRemoval(pending);
    return {
      sessionIds: plan.sessionIds,
      ...(clean ? {} : { warning: "Removed. Some browser or tool output files could not be cleared. Pideck will retry when reopened." }),
    };
  }

  private async completeRemoval(plan: PendingRemoval): Promise<boolean> {
    const stop = withCancel(context);
    const timeout = setTimeout(() => stop.cancel(), 20_000);
    try {
      await this.harness.deleteConversations(plan.roots, stop.context);
      this.metadata.finishRemoval(plan);
    } catch (error) {
      // This refusal is raised before the native closing commit. Other failures
      // can leave a durable deletion in progress; replay the saved intent on open.
      if (error instanceof DeletionRefused) this.metadata.cancelRemoval();
      else this.onStorageFailure?.();
      throw error;
    } finally {
      clearTimeout(timeout);
      stop.cancel();
    }
    this.activities.forget(plan.conversations);
    const [files, ...browsers] = await Promise.allSettled([
      cleanupExpiredOutput(this.metadata, this.outputRoot),
      ...(plan.removeProject ? [this.automation?.closeProject(plan.projectId)]
        : plan.conversations.map(id => this.automation?.closeConversation(String(id)))),
    ]);
    return files.status === "fulfilled" && files.value && browsers.every(result => result.status === "fulfilled");
  }

  private assertWritable() {
    if (this.removing || this.closing) throw new Error("The workspace is finishing a removal.");
  }

  private conversationAdmission(selection: Selection) {
    const generation = this.cancelledAdmissions.get(selection.sessionId);
    const assertCurrent = () => {
      if (this.cancellations.has(selection.sessionId) || this.cancelledAdmissions.get(selection.sessionId) !== generation) {
        throw new Error("This run was cancelled. Try the action again.");
      }
    };
    assertCurrent();
    return assertCurrent;
  }

  private async admit<T>(operation: () => Promise<T>, startsWork = false): Promise<T> {
    this.assertWritable();
    if (startsWork) this.activeAdmissions++;
    let admitted: Promise<T> | undefined;
    try {
      admitted = operation();
      this.admissions.add(admitted);
      return await admitted;
    } finally {
      if (admitted) this.admissions.delete(admitted);
      if (startsWork) this.activeAdmissions--;
    }
  }

  async readReplyImage(input: Commands['chat:reply-image'][0], signal?: AbortSignal): Promise<Commands['chat:reply-image'][1]> {
    signal?.throwIfAborted();
    const project = this.requireProject(input.projectId);
    const conversation = await this.conversation(input);
    return resolveReplyImage(conversation, project.directory, input.entryId, input.href,
      this.automation?.outputDirectory(input.projectId, String(conversation.id)), signal);
  }

  async readChatImage(input: Commands["chat:image"][0]): Promise<Commands["chat:image"][1]> {
    const conversation = await this.conversation(input);
    const entryId = input.entryId as EntryId;
    const entry = (await conversation.entries({ minEntryId: entryId, maxEntryId: entryId }, 1, undefined, context)).items[0];
    if (!entry || !["pi.user", inputEntryKind, "pi.tool-result"].includes(entry.kind)) {
      throw new Error("This image is no longer available in this conversation.");
    }
    const message = entry.model?.[input.messageIndex];
    const content = message && (message.role === "user" || message.role === "toolResult") ? message.content : undefined;
    const image = Array.isArray(content) ? content[input.contentIndex] : undefined;
    if (!image || image.type !== "image" || !["image/png", "image/jpeg", "image/webp", "image/gif"].includes(image.mimeType)) {
      throw new Error("This image is no longer available in this conversation.");
    }
    if (image.data.length > 16_000_000) throw new Error("This image is too large to preview.");
    return { data: image.data, mimeType: image.mimeType as "image/png" | "image/jpeg" | "image/webp" | "image/gif" };
  }

  async watch(
    selection: Selection,
    emit: (view: ChatView) => void,
    onError?: (message: string) => void,
    readingEntryId?: number,
  ): Promise<ChatWatch> {
    const conversation = await this.conversation(selection);
    return watchConversation(this.harness, conversation, emit, onError, readingEntryId);
  }

  close(drainUntil = performance.now() + shutdownDrainBudgetMs): Promise<void> {
    // Set the gate before draining accepted writes. A send may still be
    // validating credentials and not have appeared in the task graph yet.
    this.closing ??= Promise.resolve().then(async () => {
      await this.removing?.catch(() => {});
      await Promise.allSettled(this.admissions);
      const stop = withCancel(context);
      const remaining = drainUntil - performance.now();
      const timeout = remaining > 0 ? setTimeout(() => stop.cancel(), remaining) : undefined;
      if (!timeout) stop.cancel();
      try {
        await this.harness.drain(stop.context);
      } catch (error) {
        if (!stop.context.abortSignal?.aborted) throw error;
      } finally {
        clearTimeout(timeout);
        stop.cancel();
        this.activities.detach();
        try { await this.harness.close(context); }
        finally { await this.automation?.closeAll(); }
      }
    }).finally(async () => {
      try {
        await this.savedCredentials?.close();
        this.metadata.close();
      }
      finally { this.workspaceLease.close(); }
    });
    return this.closing;
  }
}

async function cleanupExpiredOutput(metadata: Metadata, root: string): Promise<boolean> {
  let clean = true;
  const cleared: string[] = [];
  try {
    for (const path of metadata.outputCleanupPaths()) {
      try {
        removeLegacySpills([path]);
        cleared.push(path);
      } catch {
        clean = false;
      }
    }
    metadata.finishOutputCleanup(cleared);
  } catch {
    clean = false;
  }
  try {
    if (await isOutputDirectory(root)) {
      for (const name of await readdir(root)) {
        if (/^[1-9]\d*$/.test(name) && !metadata.hasConversation(Number(name))) {
          try { await rm(join(root, name), { recursive: true, force: true, maxRetries: 3 }); }
          catch { clean = false; }
        }
      }
    }
  } catch {
    clean = false;
  }
  return clean;
}

async function isOutputDirectory(root: string): Promise<boolean> {
  const info = await lstat(root).catch(error => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  });
  if (info && !info.isDirectory()) throw new Error("The tool output directory is not a regular directory.");
  return Boolean(info);
}
