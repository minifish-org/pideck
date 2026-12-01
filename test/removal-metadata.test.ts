import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { ConversationId } from "@earendil-works/pi-durable";
import { Metadata, type PendingRemoval } from "../src/host/metadata.js";

test("a recorded removal survives reopening and finalizes only its confirmed workspace rows", async () => {
  const root = await mkdtemp(join(tmpdir(), "pideck-removal-metadata-"));
  const firstDirectory = join(root, "first");
  const otherDirectory = join(root, "other");
  await Promise.all([mkdir(firstDirectory), mkdir(otherDirectory)]);
  const file = join(root, "workspace.sqlite");
  let metadata = new Metadata(file);
  try {
    const targetProject = metadata.addProject(firstDirectory);
    const otherProject = metadata.addProject(otherDirectory);
    const targetConversation = 100 as ConversationId;
    const survivingConversation = 101 as ConversationId;
    const ownedConversation = 102 as ConversationId;
    const foreignConversation = 200 as ConversationId;
    const target = metadata.createSession(targetProject.id, targetConversation, "Remove");
    const survivor = metadata.createSession(targetProject.id, survivingConversation, "Survives session removal");
    const foreign = metadata.createSession(otherProject.id, foreignConversation, "Survives workspace removal");
    const plan: PendingRemoval = { projectId: targetProject.id, removeProject: false,
      roots: [targetConversation], conversations: [targetConversation, ownedConversation] };
    const draft = { projectId: targetProject.id, draftId: target.id, key: randomUUID() };
    const projectDraft = { projectId: targetProject.id, draftId: "draft", key: randomUUID() };
    const images = [{ name: "image.png", mimeType: "image/png" as const, data: "AA==" }];
    metadata.writeDraftImages({ ...draft, images });
    metadata.writeDraftImages({ ...projectDraft, images });
    metadata.saveSessionActivity(targetConversation, { taskId: 300, state: "finished", settled: true });

    assert.throws(() => metadata.beginRemoval({ ...plan, conversations: [...plan.conversations, foreignConversation] }),
      /another workspace/);
    assert.throws(() => metadata.beginRemoval({ ...plan, removeProject: true }), /affected sessions changed/);
    assert.throws(() => metadata.beginRemoval({ ...plan, removeProject: true, roots: [], conversations: [] }),
      /affected sessions changed/);
    metadata.beginRemoval(plan);
    metadata.cancelRemoval();
    assert.equal(metadata.pendingRemoval(), undefined);
    assert.equal(metadata.session(targetProject.id, target.id).id, target.id);
    metadata.beginRemoval(plan);
    assert.throws(() => metadata.beginRemoval(plan), /another workspace removal is pending/i);

    metadata.close();
    metadata = new Metadata(file);
    assert.deepEqual(metadata.pendingRemoval(), plan);
    assert.throws(() => metadata.finishRemoval({ ...plan, conversations: [targetConversation] }), /recorded plan/);
    assert.deepEqual(metadata.pendingRemoval(), plan);
    assert.equal(metadata.session(targetProject.id, target.id).id, target.id);
    metadata.finishRemoval(plan);

    assert.equal(metadata.pendingRemoval(), undefined);
    assert.deepEqual(metadata.sessionActivities(), []);
    assert.equal(metadata.findSession(target.id), undefined);
    assert.equal(metadata.session(targetProject.id, survivor.id).id, survivor.id);
    assert.equal(metadata.session(otherProject.id, foreign.id).id, foreign.id);
    assert.deepEqual(metadata.readDraftImages(projectDraft), images);

    const inspector = new DatabaseSync(file, { readOnly: true });
    try {
      assert.equal(inspector.prepare("SELECT 1 FROM draft_images WHERE projectId = ? AND draftId = ?")
        .get(targetProject.id, target.id), undefined);
    } finally {
      inspector.close();
    }

    const workspace: PendingRemoval = { ...plan, removeProject: true,
      roots: [survivingConversation], conversations: [survivingConversation] };
    metadata.beginRemoval(workspace);
    metadata.finishRemoval(workspace);
    assert.deepEqual(metadata.listProjects(), [otherProject]);
    assert.deepEqual(metadata.listSessions(otherProject.id), [foreign]);
  } finally {
    metadata.close();
    await rm(root, { recursive: true, force: true });
  }
});
