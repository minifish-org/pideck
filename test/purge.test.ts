import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, defineExtension, defineTask, Harness, UserEntry, type Conversation } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { Metadata, type PendingRemoval } from "../src/host/metadata.js";
import { removeLegacySpills } from "../src/host/tool-output.js";
import { fauxRuntime } from "./support/faux-runtime.js";

const task = defineTask<null, { phase: "finish" }, null>({
  name: "removal-fixture",
  version: 1,
  initial: () => ({ phase: "finish" }),
  phases: {
    finish: async (_task, runtime, ctx) => {
      await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), ctx);
    },
  },
  abort: async (_task, runtime, ctx) => {
    await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
  },
});

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "pideck-purge-"));
  const workspacePath = join(directory, "workspace.sqlite");
  const durablePath = join(directory, "conversations.sqlite");
  const projectDir = join(directory, "project");
  const otherDir = join(directory, "other");
  await Promise.all([mkdir(projectDir), mkdir(otherDir)]);
  const registry = createRegistry();
  registry.install(defineExtension({ name: "removal-test", tasks: [task] }));
  const openNative = async () => Harness.open(await openNodeSqliteStorage(durablePath, { secureDelete: true }), {
    models: createModels(), registry,
  }, context);
  return { directory, workspacePath, durablePath, projectDir, otherDir, openNative, openRuntime: fauxRuntime(directory).open };
}

function append(conversation: Conversation, content: string) {
  return conversation.commit(tx => tx.appendEntry(UserEntry, conversation.id, {
    model: [{ role: "user", content, timestamp: Date.now() }],
  }), context);
}

async function createOwnedConversation(harness: Harness, parent: Conversation) {
  const taskId = await parent.commit(tx => tx.createTask(task, null, { ownership: { kind: "conversation" } }), context);
  const owned = await harness.createConversation({ ownership: { kind: "task", taskId } }, context);
  const { state } = await harness.waitForTask(taskId, context);
  assert.equal(state.outcome.status, "completed");
  return owned;
}

for (const nativeCommitted of [false, true]) {
  test(`startup finishes an interrupted workspace removal ${nativeCommitted ? "after" : "before"} native deletion`, async () => {
    const f = await fixture();
    try {
      const native = await f.openNative();
      const metadata = new Metadata(f.workspacePath);
      let plan: PendingRemoval;
      let survivor: Conversation;
      const deletedContent = "DELETE-" + randomUUID();
      const file = join(f.projectDir, "keep.txt");
      try {
        const project = metadata.addProject(f.projectDir);
        const otherProject = metadata.addProject(f.otherDir);
        const parent = await native.createConversation({ ownership: { kind: "ownerless" } }, context);
        const entry = await append(parent, deletedContent);
        const branch = await parent.fork(entry.id, { ownership: { kind: "ownerless" } }, context);
        const owned = await createOwnedConversation(native, branch);
        await append(owned, deletedContent);
        survivor = await native.createConversation({ ownership: { kind: "ownerless" } }, context);
        await append(survivor, "Unrelated history.");

        metadata.createSession(project.id, parent.id, deletedContent);
        metadata.createSession(project.id, branch.id, "Branch");
        metadata.createSession(otherProject.id, survivor.id, "Keep");
        await writeFile(file, "Project files stay.");
        plan = { projectId: project.id, removeProject: true, roots: [branch.id, parent.id],
          conversations: [parent.id, branch.id, owned.id] };
        metadata.beginRemoval(plan);
        if (nativeCommitted) await native.deleteConversations(plan.roots, context);
      } finally {
        await native.close(context);
        metadata.close();
      }

      const runtime = await f.openRuntime();
      try {
        const projects = runtime.listProjects();
        assert.equal(projects.length, 1);
        assert.equal(projects[0]?.directory, await realpath(f.otherDir));
        assert.deepEqual((await runtime.listSessions(projects[0]!.id)).map(({ title }) => title), ["Keep"]);
        assert.equal(await readFile(file, "utf8"), "Project files stay.");
      } finally {
        await runtime.close();
      }

      const reopened = await f.openNative();
      const metadataAfterRecovery = new Metadata(f.workspacePath);
      try {
        assert.equal(metadataAfterRecovery.pendingRemoval(), undefined);
        for (const id of plan.conversations) assert.equal(await reopened.conversation(id, context), undefined);
        const survivingConversation = await reopened.conversation(survivor.id, context);
        assert.ok(survivingConversation);
        assert.deepEqual((await survivingConversation.entries({}, 10, undefined, context)).items.map(entry => entry.model?.[0].content),
          ["Unrelated history."]);
        const newEntry = await append(survivingConversation, "Can still append.");
        assert.ok(newEntry.id > Math.max(...plan.conversations));
        assert.ok(!(await readFile(f.durablePath)).includes(deletedContent));
        assert.ok(!(await readFile(f.workspacePath)).includes(deletedContent));
      } finally {
        await reopened.close(context);
        metadataAfterRecovery.close();
      }
    } finally {
      await rm(f.directory, { recursive: true, force: true });
    }
  });
}

test("legacy spill cleanup unlinks only exact app-recorded Bash logs, without following symlinks", async () => {
  const spillDir = await mkdtemp(join(tmpdir(), "tmp-"));
  const outsideDir = await mkdtemp(join(tmpdir(), "pideck-outside-"));
  try {
    const log = join(spillDir, "pi-output-" + randomUUID() + ".log");
    const unrelated = join(spillDir, "unrelated.txt");
    const outside = join(outsideDir, "pi-output-" + randomUUID() + ".log");
    const link = join(spillDir, "pi-output-" + randomUUID() + ".log");
    await Promise.all([writeFile(log, "full output"), writeFile(outside, "outside"), writeFile(unrelated, "unrelated")]);
    if (process.platform !== "win32") await symlink(outside, link);

    removeLegacySpills([log, outside, unrelated, link]);
    await assert.rejects(readFile(log), { code: "ENOENT" });
    assert.equal(await readFile(outside, "utf8"), "outside");
    assert.equal(await readFile(unrelated, "utf8"), "unrelated");
    if (process.platform !== "win32") assert.equal(await readFile(link, "utf8"), "outside");
  } finally {
    await rm(spillDir, { recursive: true, force: true });
    await rm(outsideDir, { recursive: true, force: true });
  }
});

test("startup reaps only unmapped creation leaves and preserves surviving native ancestry and work", async () => {
  const f = await fixture();
  try {
    const metadata = new Metadata(f.workspacePath);
    const harness = await f.openNative();
    let removed: Conversation[];
    let kept: Conversation[];
    let descendant: Conversation;
    try {
      const project = metadata.addProject(f.projectDir);
      const nativeRoot = await harness.root(context);
      const mapped = await harness.createConversation({ ownership: { kind: "ownerless" } }, context);
      const point = await append(mapped, "Inherited source.");
      const orphan = await harness.createConversation({ ownership: { kind: "ownerless" } }, context);
      const orphanFork = await mapped.fork(point.id, { ownership: { kind: "ownerless" } }, context);
      const hasWork = await harness.createConversation({ ownership: { kind: "ownerless" } }, context);
      await append(hasWork, "Preserved despite no session mapping.");
      const forkWithWork = await mapped.fork(point.id, { ownership: { kind: "ownerless" } }, context);
      await append(forkWithWork, "Preserved fork with its own work.");
      const ancestor = await mapped.fork(point.id, { ownership: { kind: "ownerless" } }, context);
      descendant = await ancestor.fork(point.id, { ownership: { kind: "ownerless" } }, context);
      const owned = await createOwnedConversation(harness, mapped);
      removed = [orphan, orphanFork];
      kept = [nativeRoot, mapped, hasWork, forkWithWork, ancestor, descendant, owned];
      metadata.createSession(project.id, mapped.id, "Mapped");
      metadata.createSession(project.id, descendant.id, "Mapped descendant");
    } finally {
      await harness.close(context);
      metadata.close();
    }

    for (let restart = 0; restart < 2; restart++) {
      const runtime = await f.openRuntime();
      await runtime.close();
    }

    const reopened = await f.openNative();
    try {
      for (const { id } of removed) assert.equal(await reopened.conversation(id, context), undefined);
      for (const { id } of kept) assert.ok(await reopened.conversation(id, context), "Expected surviving conversation " + id);
      const branch = await reopened.conversation(descendant.id, context);
      assert.deepEqual((await branch?.entries({}, 10, undefined, context))?.items.map(entry => entry.model?.[0].content),
        ["Inherited source."]);
    } finally {
      await reopened.close(context);
    }
  } finally {
    await rm(f.directory, { recursive: true, force: true });
  }
});
