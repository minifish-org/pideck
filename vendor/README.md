# Vendored Pi Durable

`pi-durable-1.10.0-pideck.1.tgz` builds [Pi Durable 1.10.0](https://github.com/earendil-works/pi/tree/23b38e60d3506a7fefc2b31db65e680f4d7a8350/packages/durable)
with the [upstream permanent conversation deletion PR](https://github.com/earendil-works/pi/pull/12562)
at `4a3eb18cb08e81b78bd7a8aea61e736acd5fb1bf`. For the three conflicting files,
`pi-durable-delete-compat.patch` rebases the deletion changes on the new
identity checks, SQLite limits and migrations. The local `pi-durable-drain.patch` adds
the scheduler drain needed for [graceful shutdown](https://github.com/earendil-works/pi/issues/12512).
The archive includes the upstream MIT license and the AGPL-3.0-only license for
Pideck's patches. Chord and Pi AI use their official 1.10.0 releases.

From the repository root, run `npm ci` and then
`node vendor/rebuild-pi-durable.mjs --check` on macOS or Linux with Git and curl.
To regenerate the same archive, omit `--check`. When changing the patches
or compiler, use a new vendored version and update the file dependency before
regenerating `package-lock.json`.
The rebuild verifies the release commit and the upstream diff checksum before compiling.

Pideck's schema 3 already indexed conversation parents for deletion.
Upstream independently used version 3 to convert indexed JSON strings to
plain text. Preserve Pideck's schema 3 and apply the upstream conversion
as schema 4 in the same migration transaction. A stock upstream schema 3
has no parent column and must be rejected before converting strings again.
To roll back, restore the entire profile from a backup taken with Pideck
closed before the first launch of v0.1.22 or later.

## node-gyp 12.4.0

The development toolchain uses `node-gyp-12.4.0-pideck.1.tgz` so native
dependencies can build during `npm ci`. The archive contains the published
node-gyp 12.4.0 source and license, the scoped Tar 8 header-download patch
shared with the bundled npm, and a pinned Tar 8.1.4 dependency. The patch
keeps the full download flowing through the checksum before the headers
are installed. See [upstream node-gyp #3396](https://github.com/nodejs/node-gyp/pull/3396).

Run `node vendor/rebuild-node-gyp.mjs` under the pinned development Node.js
to rebuild the archive after verifying upstream npm integrity. Add
`--check` to compare the rebuilt archive with the checked-in file.
