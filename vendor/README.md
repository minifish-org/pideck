# Vendored Pi Durable

`pi-durable-1.7.0-pideck.1.tgz` builds the official Pi Durable 1.7.0 source tagged at
`fb0fe823539f6d04850f6e34748c01f01f212e1f` with the [upstream permanent conversation deletion PR](https://github.com/earendil-works/pi/pull/12562)
at `4a3eb18cb08e81b78bd7a8aea61e736acd5fb1bf`. The local `pi-durable-drain.patch` adds
the scheduler drain needed for [graceful shutdown](https://github.com/earendil-works/pi/issues/12512).
The archive includes the upstream MIT license and the AGPL-3.0-only license for
Pideck's drain patch. The other Pi packages use their official 1.7.0 releases.

From the repository root, run `npm ci` and then
`node vendor/rebuild-pi-durable.mjs --check` on macOS or Linux with Git and curl.
To regenerate the same archive, omit `--check`. When changing the patches
or compiler, use a new vendored version and update the file dependency before
regenerating `package-lock.json`.
The rebuild verifies the release commit and the upstream diff checksum before compiling.

Opening a workspace with this package upgrades its Durable SQLite store to
schema 3. A build with the official 1.7.0 runtime requires a backup taken
before the migration to open that workspace again.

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
