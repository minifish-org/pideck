# Bundled npm runtime

Pideck keeps standalone Node.js and installs npm 12.2.3 from the public npm
registry. The original npm archive is checked against its pinned SHA-512
integrity before extraction.

The adjacent production metadata and lockfile rebuild npm's dependency tree
with `npm ci --ignore-scripts --omit=dev`. Glob 14.0.6, minimatch 11.0.10 and
tar 8.1.7 are pinned through overrides. Development workspaces and scripts
are omitted from this installed metadata.

While npm's [tar 8 migration](https://github.com/npm/cli/issues/10404) is
pending, Pideck applies these changes to the released runtime:

- [npm and libnpmdiff](https://github.com/fabenejr/cli/commit/61792df64535787033e87ddc397ac378a20459a2)
- [pacote](https://github.com/fabenejr/pacote/commit/c8d6f938467e9ead64e68e58a0de114ee3a54219),
  with full gzip checksum verification and tar's decompression ratio limit
  retained through the end of the download
- [node-gyp 13.2.0](https://github.com/nodejs/node-gyp/releases/tag/v13.2.0)
  with built-in tar 8 support and full download verification

`tar-v8.json` records the SHA-256 of the ordered patch and the exact source
bytes before and after each change. Preparation fails if a version or patch
changes those bytes. The npm lockfile pins the official node-gyp package.
Replace the temporary patch with an upstream npm release
that has completed the migration.

`scripts/npm-runtime.mjs` runs installation from a separate verified npm
bootstrap, then copies the patched runtime and its license inventory into the
target Node.js tree. Windows and Unix keep their Node.js npm/npx launchers.

`PIDECK-DEPENDENCIES.json` records every installed npm package, including nested
copies. `PIDECK-THIRD-PARTY-NOTICES.txt` contains their license texts and
attribution, including the version-specific supplements documented in
`licenses/README.md`. Final packaging verifies the inventory and notice hash.

When updating this runtime, review the npm release, refresh the archive
integrity and production lock together, audit the installed package tree, and
exercise npm installation and npx through packaged Pideck. Audit this runtime
separately from the root project.
