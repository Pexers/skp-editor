# AGENTS.md

Guidance for AI agents and contributors working on this repository.

## Always use Docker

Run, build and test this project **only through Docker Compose**. Do not run
`npm install`, `npm test` or `node` on the host, and do not commit a host
`node_modules/` or `public/vendor/`.

| Task | Command |
|---|---|
| Build and start the app (static site on nginx) | `docker compose up -d --build` |
| Open the UI | <http://localhost:8080> |
| View logs | `docker compose logs -f skp-editor` |
| Stop | `docker compose down` |
| Run the tests | `docker compose run --rm --build test` |

The tests need a sample model at `fixtures/sample.skp` (git-ignored and mounted
read-only into the test container). Without it, the tests are skipped.

When dependencies change, update `package.json` and regenerate
`package-lock.json` inside a container, for example:
`docker run --rm -v "$PWD":/app -w /app node:20-alpine npm install --package-lock-only`.

## Commits

Every commit is credited to Copilot as co-author by the `commit-msg` hook in
`.githooks/`. Enable it once per clone:

```sh
git config core.hooksPath .githooks
```

## Tests: core behaviour only

Keep `test/` limited to the core guarantees of the file format layer:

- an unedited save reproduces the input byte-for-byte;
- edits (names, authors) persist after reopening;
- maximum compression changes no entry's content;
- texture edits keep entry names, order and image formats;
- verification rejects output that changed outside the requested edits.

Do **not** add tests for specific UI features, individual edge cases, or
one-off regression tests. Add a test only when it protects one of the core
guarantees above, or a new guarantee of the same level.

## Naming

The app is called **SKP Editor**. Write `.skp` when referring to the file
format in code, UI text, comments and docs. Do not mention the name of the
desktop application that creates these files.

Use **nested** / **nested in** consistently for component and group hierarchy
in code, UI text, comments and docs (not "inner", "grouped", or "inside").

## The output must always open in the desktop application

Every downloaded file must be importable into the desktop application that
reads `.skp` files. Prefer conservative, widely supported encodings:

- Keep the container layout: same header, same entries, same order, same
  compression method per entry. Only standard deflate is used.
- Images keep their original file name and format. JPEGs are written as
  baseline (not progressive) and PNGs as standard non-palette PNG; MozJPEG
  defaults to progressive, so always encode with `progressive: false` and
  `baseline: true` (`public/lib/images.js`). Only `.jpg`,
  `.jpeg` and `.png` textures are rewritten. `verifySave` rejects any
  rewritten image that breaks these rules.
- Do not remove, add or rename entries, and do not change `model.dat`
  structure beyond what `verifySave` allows.
- Before releasing a new kind of edit, open an edited file in the desktop
  application by hand. The automated checks can't do this.

## Never corrupt a file

- Every save must go through `SkpFile.saveSafely` (`public/lib/skp.js`). It edits a
  private copy and runs `verifySave` (`public/lib/verify.js`) before anything is
  returned. Do not add another save path.
- `verifySave` allows changes only to component and group definition names,
  the attribute block of a definition's own entity (where authors live), and
  the material files being edited. Attributes on placed copies are protected.
  Other entries
  may be recompressed, but their uncompressed content must stay
  byte-identical. If you add a new kind of edit, widen the verifier for
  exactly that field and nothing else.
- A material's display name lives only in its `material.xml`. Its material
  record in `model.dat` (tag `0x32c8`) must never change: its name (tag
  `0x32cc`) is the key of its `materials/<key>/` folder, and changing it makes
  the material load blank (white). Materials have no authors. The verifier
  rejects any change to a material record.
- The worker keeps only verified buffers. A failed save must leave the last
  good version in place.
- Untouched ZIP entries and `model.dat` records are written back byte-for-byte.
  Keep it that way.

## Layout

The app is a static site with no server-side code and no bundler, deployed to
GitHub Pages by `.github/workflows/pages.yml`. Model files never leave the
browser. `public/lib/` is plain ES modules that run both in the browser and in
Node (for the tests): use `Uint8Array` and `public/lib/bytes.js`, not `Buffer`
or other Node-only APIs.

- `public/lib/zip.js`: ZIP reader and writer that keeps unedited entries byte-for-byte.
- `public/lib/tlv.js`: lazy parser for the `model.dat` record tree (2-byte tag, 4-byte length).
- `public/lib/skp.js`: materials, components, authors, texture optimization and removal, 3D→2D, `saveSafely`.
- `public/lib/verify.js`: independent check of every saved file.
- `public/lib/images.js`: JPEG/PNG decoding and encoding (jSquash WebAssembly), resizing, tinting.
- `public/lib/bytes.js`: byte helpers shared by the modules above.
- `public/worker.js`: Web Worker that holds the open file and runs import, save and download.
- `public/app.js`, `public/colors.js`: UI and the palette for colour naming.
- `public/styles.css`: use the colour tokens in `:root`, not hard-coded colours;
  the dark palette is in `:root[data-theme="dark"]`. A script in
  `index.html` sets `data-theme` before first paint (saved choice, else the
  system setting).
- `scripts/vendor.js`: copies fflate and jSquash from `node_modules` into
  `public/vendor/` (generated during the Docker build, git-ignored).
- `.github/assets/`: images used only on GitHub (README logo, social preview).
  Not deployed; images the site loads go in `public/`.
