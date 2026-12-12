# Dependency upgrade fixtures

`pi-1.5.0.json` is a SQL schema-and-row export of synthetic Pideck stores
created **with the installed Pi 1.5.0 packages before the dependency upgrade**
(release commit `f9a26365568127461c47a07a37dcb42c140a3ac5`). It contains no real
provider credentials, user conversations, or project files.

`pi-1.7.0-pideck.1.json` captures the same workflow with the installed
v0.1.21 dependencies at `ec9df34939cbeba61d7389f29201a895be6b2af1`.
It also preserves the original SQLite indexes, including Pideck's schema 3
parent index, so the schema 4 string conversion runs against the shipped layout.

The capture used the faux provider and real SQLite storage to:

- complete a built-in `write` tool call and an assistant response;
- fork that completed conversation;
- hold a follow-up input in the native queue-edit document;
- admit a separate request, begin generation in a child process, and terminate
  the child with `SIGKILL` without closing the stores.

The export retains both `workspace.sqlite` and `conversations.sqlite`, including
the interrupted generation's native task/checkpoint records. Both exports
normalize the project path (`__PIDECK_PROJECT__`) and directory device/inode
values. The 1.7.0 export also replaces the synthetic queue edit UUID with
a fixed test UUID in both the held document and the expected selection.
The test supplies a new real directory identity at restoration and defers
foreign-key validation until all exported rows have been restored.

`dependency-upgrade.test.ts` opens these old stores with the currently pinned
libraries and checks history, tool results, fork boundaries, native request
recovery without duplicate admission, held queue editing, watch reattachment,
cancellation, and another store reopen. It also checks atomic rollback on
malformed data and rejects the incompatible upstream schema 3. Keep these
exports intact when capturing new fixtures with later releases.
