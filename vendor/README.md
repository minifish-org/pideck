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
