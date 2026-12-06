import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { credentialFileName, CredentialWorktreeError, openWorkspaceCredentials } from "../src/host/credentials-file";
import { Runtime } from "../src/host/runtime";
import { shellEnvironment } from "../src/host/shell-env";

const apiKey = { type: "api_key", key: "saved-fixture-key" } as const;
const oauth = {
  type: "oauth", access: "fixture-access", refresh: "fixture-refresh",
  expires: 1234, enterpriseUrl: "https://example.invalid",
} as const;

test("local credentials serialize concurrent changes and preserve legacy files across reopen", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pideck-credentials-"));
  try {
    const legacy = ["provider-credentials", "provider-keys.json"].map(file => join(directory, file));
    await Promise.all(legacy.map(path => writeFile(path, "sealed fixture")));
    const first = await openWorkspaceCredentials(directory);
    assert.equal(first.savedConnectionsPending, false);
    assert.deepEqual(await first.list(), []);

    const env = { type: "api_key", env: { CLOUDFLARE_ACCOUNT_ID: "fixture-account" } } as const;
    await Promise.all([
      first.modify("deepseek", async () => apiKey),
      first.modify("github-copilot", async () => oauth),
      first.modify("cloudflare-ai-gateway", async () => env),
    ]);
    const file = join(directory, credentialFileName);
    if (process.geteuid) assert.equal((await stat(file)).mode & 0o777, 0o600);
    await first.close();

    const reopened = await openWorkspaceCredentials(directory);
    assert.equal(reopened.savedConnectionsPending, true);
    assert.deepEqual(await reopened.passive(() => reopened.list()), []);
    assert.deepEqual(await reopened.read("deepseek"), apiKey);
    assert.deepEqual(await reopened.read("github-copilot"), oauth);
    assert.deepEqual(await reopened.read("cloudflare-ai-gateway"), env);
    assert.ok(!JSON.stringify(await reopened.list()).includes(apiKey.key));
    await Promise.all([
      reopened.delete("deepseek"),
      reopened.delete("github-copilot"),
      reopened.delete("cloudflare-ai-gateway"),
    ]);
    await reopened.close();
    await assert.rejects(readFile(file), { code: "ENOENT" });
    assert.deepEqual(await Promise.all(legacy.map(path => readFile(path, "utf8"))), ["sealed fixture", "sealed fixture"]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("a Git worktree must ignore both credential paths and leave them untracked", async t => {
  const root = await mkdtemp(join(tmpdir(), "pideck-git-credentials-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const profile = join(root, "profile data");
  const file = join(profile, credentialFileName);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, env: shellEnvironment(), stdio: "ignore" });
  git("init", "-q");
  const excludes = join(root, ".git", "empty-excludes");
  await writeFile(excludes, "");
  git("config", "core.excludesfile", excludes);
  await mkdir(profile);
  const store = await openWorkspaceCredentials(profile);
  const save = () => store.modify("deepseek", async () => apiKey);

  await assert.rejects(save(), CredentialWorktreeError);
  assert.deepEqual(await readdir(profile), []);

  const ignore = join(root, ".gitignore");
  await writeFile(ignore, `${credentialFileName}\n`);
  await assert.rejects(save(), CredentialWorktreeError);
  assert.deepEqual(await readdir(profile), []);

  await writeFile(ignore, `${credentialFileName}*\n`);
  await save();
  assert.deepEqual(await readdir(profile), [credentialFileName]);

  git("add", "-f", join("profile data", credentialFileName));
  await assert.rejects(store.modify("deepseek", async () => ({ ...apiKey, key: "replacement-fixture-key" })),
    CredentialWorktreeError);
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { deepseek: apiKey });
  await store.close();
});

test("a passive model catalog stays usable until the local credential file is requested", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pideck-lazy-credentials-"));
  const originalOpenAI = process.env.OPENAI_API_KEY;
  const originalAzure = process.env.AZURE_OPENAI_API_KEY;
  delete process.env.OPENAI_API_KEY;
  process.env.AZURE_OPENAI_API_KEY = "ambient-fixture-key";
  let runtime: Runtime | undefined;
  try {
    const file = join(directory, credentialFileName);
    await writeFile(file, "sensitive-fixture-invalid-json", { mode: 0o600 });
    const credentials = await openWorkspaceCredentials(directory);
    runtime = await Runtime.open(directory, {}, undefined, credentials);
    const passive = await runtime.modelCatalog();
    assert.equal(passive.savedConnectionsPending, true);
    assert.ok(passive.models.some(model => model.provider === "azure" && model.configured));
    assert.ok(!passive.models.some(model => model.provider === "openai" && model.configured));

    await assert.rejects(runtime.modelCatalog(true), (error: Error) =>
      error.message.includes("invalid credentials") && !error.message.includes("sensitive-fixture"));
    assert.equal((await runtime.modelCatalog()).savedConnectionsPending, true);

    await writeFile(file, JSON.stringify({ openai: apiKey }));
    const catalog = await runtime.modelCatalog(true);
    assert.equal(catalog.savedConnectionsPending, false);
    assert.ok(catalog.models.some(model => model.provider === "openai" && model.configured));
    assert.ok(!JSON.stringify(catalog).includes(apiKey.key));
  } finally {
    if (originalOpenAI === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = originalOpenAI;
    if (originalAzure === undefined) delete process.env.AZURE_OPENAI_API_KEY;
    else process.env.AZURE_OPENAI_API_KEY = originalAzure;
    await runtime?.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("credential storage rejects unsafe paths and permissions without modifying the target", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pideck-credential-permissions-"));
  const file = join(directory, credentialFileName);
  try {
    await mkdir(file);
    const unavailable = await openWorkspaceCredentials(directory);
    await assert.rejects(unavailable.read("deepseek"), /regular.*0600/);
    await rm(file, { recursive: true });

    if (!process.geteuid) return;
    const contents = JSON.stringify({ deepseek: apiKey });
    const target = join(directory, "private-fixture");
    await writeFile(target, contents, { mode: 0o600 });
    await symlink(target, file);
    const linked = await openWorkspaceCredentials(directory);
    await assert.rejects(linked.read("deepseek"), /regular.*0600/);
    await assert.rejects(linked.delete("deepseek"), /regular.*0600/);
    assert.equal(await readFile(target, "utf8"), contents);
    await rm(file);

    await writeFile(file, contents, { mode: 0o600 });
    await chmod(file, 0o644);
    const tooBroad = await openWorkspaceCredentials(directory);
    await assert.rejects(tooBroad.modify("deepseek", async () => undefined), /regular.*0600/);
    assert.equal(await readFile(file, "utf8"), contents);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("credential refresh completes before close and is available to the next host", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pideck-credential-refresh-"));
  try {
    const first = await openWorkspaceCredentials(directory);
    await first.modify("deepseek", async () => apiKey);
    await first.modify("github-copilot", async () => oauth);
    const refreshing = Promise.withResolvers<void>();
    const finishRefresh = Promise.withResolvers<void>();
    const refreshed = { ...oauth, refresh: "next-fixture-refresh", expires: 12345 };
    const request = first.modify("github-copilot", async current => {
      assert.deepEqual(current, oauth);
      refreshing.resolve();
      await finishRefresh.promise;
      return refreshed;
    });
    await refreshing.promise;
    const closing = first.close();
    await assert.rejects(first.modify("github-copilot", async () => oauth), /closed/);
    finishRefresh.resolve();
    await closing;
    assert.deepEqual(await request, refreshed);

    const reopened = await openWorkspaceCredentials(directory);
    assert.deepEqual(await reopened.read("deepseek"), apiKey);
    assert.deepEqual(await reopened.read("github-copilot"), refreshed);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
