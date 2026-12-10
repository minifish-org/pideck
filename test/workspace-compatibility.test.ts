import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { StoredDraft } from "../src/shared/api";
import { Metadata } from "../src/host/metadata.js";
import { Runtime } from "../src/host/runtime.js";

test("desktop keeps a v0.1.19 draft and its image after the legacy import", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pideck-profile-draft-"));
  const file = join(directory, "workspace.sqlite");
  let metadata = new Metadata(file);
  try {
    const project = metadata.addProject(directory);
    const scope = { projectId: project.id, draftId: "draft" };
    const key = randomUUID();
    const draft: StoredDraft = { text: "Continue writing in the desktop app", model: "openai/example",
      thinking: "high", attachmentsKey: key };
    const images = [{ name: "draft.png", mimeType: "image/png" as const, data: "AA==" }];
    metadata.close();

    // Write the exact on-disk records from the previous release, bypassing the
    // current draft writer so the test catches accidental format changes.
    const old = new DatabaseSync(file);
    try {
      old.prepare("INSERT INTO workspace_drafts (projectId, draftId, draft, written) VALUES (?, ?, ?, 1)")
        .run(project.id, scope.draftId, JSON.stringify(draft));
      old.prepare("INSERT INTO draft_images (projectId, draftId, key, images) VALUES (?, ?, ?, ?)")
        .run(project.id, scope.draftId, `shared:${key}`, JSON.stringify(images));
      old.prepare("INSERT INTO draft_imports (source) VALUES (?)").run("terminal");
    } finally {
      old.close();
    }

    metadata = new Metadata(file);
    metadata.importDrafts("desktop", [{ ...scope, draft: { text: "Obsolete localStorage draft" } }]);
    assert.deepEqual(metadata.listDrafts(), [{ ...scope, draft }]);
    assert.deepEqual(metadata.readDraftImages({ ...scope, key }), images);
  } finally {
    metadata.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("the desktop host still excludes an older client using the workspace lease", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pideck-profile-owner-"));
  let runtime: Runtime | undefined;
  try {
    runtime = await Runtime.open(directory);
    const contender = spawnSync(process.execPath, ["--input-type=module", "-e", `
      import { DatabaseSync } from "node:sqlite";
      const lease = new DatabaseSync(process.argv[1]);
      try { lease.exec("BEGIN EXCLUSIVE"); }
      catch (error) { process.exitCode = error.errcode === 5 ? 5 : 1; }
      finally { lease.close(); }
    `, join(directory, "workspace-owner.sqlite")], { timeout: 2_000 });
    assert.equal(contender.status, 5, contender.stderr?.toString());

    await runtime.close();
    runtime = await Runtime.open(directory);
  } finally {
    await runtime?.close();
    await rm(directory, { recursive: true, force: true });
  }
});
