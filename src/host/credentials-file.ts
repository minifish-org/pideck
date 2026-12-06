import type { Credential } from "@earendil-works/pi-ai";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { lstat, open, realpath, rename, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { PersistentCredentials } from "./credential-store.js";
import { shellEnvironment } from "./shell-env.js";

type Credentials = Record<string, Credential>;

export const credentialFileName = "provider-credentials.json";
const credentialMode = 0o600;
const providerId = /^[a-z0-9][a-z0-9-]{0,63}$/;
const run = promisify(execFile);

export class CredentialWorktreeError extends Error {
  constructor() {
    super(`Use a profile outside Git or ignore ${credentialFileName} and its temporary files. Git must leave both paths untracked.`);
  }
}

export async function openWorkspaceCredentials(dataDir: string): Promise<PersistentCredentials> {
  const file = join(dataDir, credentialFileName);
  const saved = await lstat(file).then(() => true, error => error.code !== "ENOENT");
  let writes = Promise.resolve();

  // The workspace lease excludes other hosts. Serialize the file replacement
  // across providers while pi-ai retains its per-provider refresh locks.
  function persist(provider: string, credential: Credential | null) {
    const write = writes.then(async () => {
      if (!providerId.test(provider) || credential !== null && !isCredential(credential)) {
        throw new Error("Invalid provider credential.");
      }
      const records = await readRecords(file);
      if (credential === null) delete records[provider];
      else records[provider] = credential;
      await saveRecords(file, records);
    });
    writes = write.catch(() => {});
    return write;
  }

  return new PersistentCredentials({}, persist, saved ? async () => {
    await writes;
    return readRecords(file);
  } : undefined);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isCredential(value: unknown): value is Credential {
  if (!isObject(value)) return false;
  if (value.type === "oauth") {
    return typeof value.access === "string" && typeof value.refresh === "string" && Number.isFinite(value.expires);
  }
  return value.type === "api_key" && (value.key === undefined || typeof value.key === "string")
    && (value.env === undefined || isObject(value.env) && Object.values(value.env).every(item => typeof item === "string"));
}

function requirePrivateFile(details: Stats) {
  const user = process.geteuid?.();
  if (!details.isFile() || user !== undefined && (details.uid !== user || (details.mode & 0o7777) !== credentialMode)) {
    throw new Error(`Use a regular ${credentialFileName} file you own with permissions 0600.`);
  }
}

function fileReadError(): never {
  throw new Error("The local provider credential file could not be read.");
}

async function readRecords(file: string): Promise<Credentials> {
  const records: Credentials = Object.create(null);
  const details = await lstat(file).catch(error => {
    if (error.code !== "ENOENT") fileReadError();
    return undefined;
  });
  if (!details) return records;
  requirePrivateFile(details);
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(fileReadError);
  let text: string;
  try {
    requirePrivateFile(await handle.stat().catch(fileReadError));
    text = await handle.readFile("utf8").catch(fileReadError);
  } finally {
    await handle.close().catch(fileReadError);
  }
  try {
    const value: unknown = JSON.parse(text);
    if (!isObject(value)) throw new Error();
    for (const [provider, credential] of Object.entries(value)) {
      if (!providerId.test(provider) || !isCredential(credential)) throw new Error();
      records[provider] = credential;
    }
  } catch {
    throw new Error(`The ${credentialFileName} file contains invalid credentials.`);
  }
  return records;
}

async function requireIgnoredCredentials(directory: string, temporary: string): Promise<void> {
  try {
    // Regular profiles need no Git installation. A linked worktree's .git
    // marker is a file, so existence is sufficient for the preflight.
    for (let ancestor = directory; ; ancestor = dirname(ancestor)) {
      const marker = await lstat(join(ancestor, ".git")).catch(error => {
        if (error.code !== "ENOENT") throw error;
      });
      if (marker) break;
      if (dirname(ancestor) === ancestor) return;
    }
    await Promise.all([credentialFileName, basename(temporary)].map(path => run("git", [
      "--no-pager", "-c", "core.fsmonitor=false", "check-ignore", "--quiet", "--", path,
    ], {
      cwd: directory, windowsHide: true, timeout: 5_000, maxBuffer: 16 * 1024,
      env: { ...shellEnvironment(), LC_ALL: "C", GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" },
    })));
  } catch {
    throw new CredentialWorktreeError();
  }
}

async function saveRecords(file: string, records: Credentials): Promise<void> {
  if (!Object.keys(records).length) {
    await unlink(file).catch(error => {
      if (error.code !== "ENOENT") throw new Error("The local provider credential file could not be removed.");
    });
    return;
  }
  const writeError = () => new Error("The local provider credential file could not be written.");
  const directory = await realpath(dirname(file)).catch(() => { throw writeError(); });
  const target = join(directory, credentialFileName);
  const temporary = `${target}.${randomUUID()}.tmp`;
  await requireIgnoredCredentials(directory, temporary);
  const handle = await open(temporary, "wx", credentialMode).catch(() => { throw writeError(); });
  try {
    try {
      if (process.geteuid) await handle.chmod(credentialMode);
      await handle.writeFile(JSON.stringify(records), "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, target);
  } catch {
    throw writeError();
  } finally {
    await unlink(temporary).catch(() => {});
  }
}
