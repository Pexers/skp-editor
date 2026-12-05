<div align="center">

<h1><img src=".github/assets/logo.svg" alt="SKP Editor" width="147" height="28.5"></h1>

**Messy `.skp` model? Clean it up. Shrink the file. Get back to designing.**

[![Deploy](https://github.com/Pexers/skp-editor/actions/workflows/pages.yml/badge.svg)](https://github.com/Pexers/skp-editor/actions/workflows/pages.yml)
[![License](https://img.shields.io/github/license/Pexers/skp-editor)](LICENSE)

[**Open the editor**](https://pexers.github.io/skp-editor/) ·
[Report a bug](https://github.com/Pexers/skp-editor/issues) ·
[Request a feature](https://github.com/Pexers/skp-editor/issues)

</div>

---

SKP Editor is a free, open-source web app for editing `.skp` model files.
Rename materials and components, set authors, see what makes a file heavy
and make it smaller, all without installing anything.

- **Private by design.** Everything runs on your device. Your file is never
  uploaded anywhere, and the site has no server-side code.
- **Safe.** Your original file is never changed. You download an edited
  copy, and every save is checked against the original before it can be
  downloaded.
- **Open.** Every line of code is here, so you can check exactly what
  happens to your file.

| Materials | Components |
| :---: | :---: |
| ![Materials tab with file size breakdown and bulk actions menu](.github/assets/screenshot-materials.png) | ![Components tab with hierarchy tree and bulk actions menu](.github/assets/screenshot-components.png) |
| *File size breakdown, 3D and 2D previews, and bulk actions.* | *Resizable hierarchy tree, author editing, placement badges, and bulk actions.* |

## Table of contents

- [Features](#features)
- [Getting started](#getting-started)
- [Supported `.skp` versions](#supported-skp-versions)
- [How it works](#how-it-works)
- [Contributing](#contributing)
- [License](#license)

## Features

**Materials**

- Rename materials, or name them automatically by their colour.
- Download a material's texture, remove it (keeping its average colour), or
  convert a 3D material to 2D.
- 3D materials are previewed as a cube and 2D materials as a flat swatch.
  Colourised materials (textures recoloured with the material colour) show
  the recoloured swatch stored in the file, not the raw image.
- Materials have no authors, and tag colours (e.g. `Layer_Layer0`) are not
  listed.

**Components and groups**

- Rename them, set authors and spot duplicates. A renamed item shows its
  previous name, with a link to restore it.
- Each card shows where it is placed. **Nested** marks items that only appear
  nested in another component or group, and the **Placement** filter shows
  items at the top level, nested in a component, or nested in a group.
- Browse the resizable **Hierarchy** tree on the left to see what is nested in
  what.

**File size**

- See what takes up space, then shrink textures and recompress the file.
- **Reduce file size** lists exactly what it will do before you apply it.
  Only JPG and PNG textures are rewritten; other formats are left untouched.

**Appearance**

- Light and dark themes. It starts with your system setting; the button in
  the top bar switches between light and dark and remembers your choice.

## Getting started

### Online

Open **[pexers.github.io/skp-editor](https://pexers.github.io/skp-editor/)**,
drop in a `.skp` file, edit, click **Save changes**, then **Download .skp**.
To edit another file, or a downloaded copy, click the logo to start over.

Requires a recent desktop browser (Chrome, Edge, Firefox or Safari 16.4+),
with enough memory for a few copies of the model.

### Run it locally

Requires [Docker](https://docs.docker.com/get-docker/).

```sh
git clone https://github.com/Pexers/skp-editor.git
cd skp-editor
docker compose up -d --build
```

Open <http://localhost:8080>. Stop it with `docker compose down`.

## Supported `.skp` versions

The only `.skp` format version tested so far is **27.0.0**, as recorded in
the test model's file header. This is a file format version, not an
application release number. There is no verified compatibility range yet.

Older or newer `.skp` files may open, but the editor may not recognize every
record. A successful import or save does not confirm full compatibility.
Keep the original and check that the edited copy opens and looks as expected
in the application you use to view the model.

## How it works

A `.skp` file is a short header followed by a ZIP archive. The model itself
is in `model.dat`, and textures and thumbnails are separate entries.

The site is static files only. Reading, editing, checking and recompressing
the file all happen in a background thread of the browser tab (a Web Worker).
Textures are re-encoded with WebAssembly builds of MozJPEG and a PNG encoder
([jSquash](https://github.com/jamsinclair/jSquash)), and ZIP compression uses
[fflate](https://github.com/101arrowz/fflate). Closing the tab discards
everything.

Every save edits a private copy and is then checked by an independent
verifier. Only the parts you asked to change may differ; everything else
must stay byte-for-byte identical. If the check fails, the save is rejected
and your last good version is kept.

## Contributing

Contributions are welcome! Bug reports, ideas and pull requests all help.

1. For bugs, [open an issue](https://github.com/Pexers/skp-editor/issues)
   describing what you did, what you expected and what happened. Mention
   the `.skp` version if you know it. Please don't attach models you're not
   allowed to share.
2. For larger changes, open an issue first so we can agree on the approach.
3. Fork the repository, create a branch, make your change and run the
   tests.
4. Open a pull request.

Before you start, read [AGENTS.md](AGENTS.md). It explains the rules that
keep edited files safe to open, such as:

- every save goes through `saveSafely` and the verifier;
- untouched entries and records are written back byte-for-byte;
- a new kind of edit widens the verifier for exactly that field and nothing
  else.

## License

Released under the [Apache License 2.0](LICENSE).

Made by [Pexers](https://github.com/Pexers). If SKP Editor saved you some
time, consider giving it a ⭐.