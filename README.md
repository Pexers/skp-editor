# SKP Editor

A web app for editing `.skp` model files in your browser. Everything runs on
your device: the file is never uploaded anywhere. Your original file is never
changed: you download an edited copy, and every save is checked before it can
be downloaded.

## Supported `.skp` versions

The only `.skp` format version tested so far is **27.0.0**, as recorded in
the test model's file header. This is a file format version, not an
application release number. There is no verified compatibility range yet.

Older or newer `.skp` files may open, but the editor may not recognize every
record. A successful import or save does not confirm full compatibility.
Keep the original and check that the edited copy opens and looks as expected
in the application you use to view the model.

## Features

- **Materials:** rename, download the texture, remove a
  texture (keeps its average colour), convert 3D materials to 2D, name by colour.
  3D materials are previewed as a cube and 2D materials as a flat swatch.
  Colourised materials (textures recoloured with the material colour) show the
  recoloured swatch stored in the file, not the raw image. Materials have no
  authors, and tag colours (e.g. `Layer_Layer0`) are not listed, as in the
  desktop application.
- **Components and groups:** rename, set authors, spot duplicates. A renamed
  item shows its previous name, with a link to restore it. Each card says
  which components or groups it's placed inside. **Inner** marks items placed
  inside a component and **Grouped** items placed inside a group; the desktop
  application shows them inside their parent in the Outliner. The
  **Placement** filter shows items at the top level, inside a component, or
  inside a group.
- **Filter**, **Sort** (by size, largest first, by default; or by name) and
  **Actions** menus for each tab, including find & replace and bulk author
  edits for components.
- **File size:** see what takes up space, then shrink textures and recompress
  the file. **Reduce file size** lists exactly what it will do before you
  apply it. Only JPG and PNG textures are rewritten; other formats are left
  untouched.

## How it works

The site is static files only, with no server-side code. Reading, editing,
checking and recompressing the file all happen in a background thread of the
browser tab (a Web Worker). Textures are re-encoded with WebAssembly builds of
MozJPEG and a PNG encoder ([jSquash](https://github.com/jamsinclair/jSquash)),
and ZIP compression uses [fflate](https://github.com/101arrowz/fflate). Closing
the tab discards everything.

Requires a recent desktop browser (Chrome, Edge, Firefox or Safari 16.4+), with
enough memory for a few copies of the model.

## Run

Requires Docker.

```sh
docker compose up -d --build
```

Open <http://localhost:8080>, drop in a `.skp` file, edit, **Save changes**,
then **Download .skp**. A downloaded copy can be imported again to keep
editing: use **Import another** or drop it anywhere on the page.

Stop it with `docker compose down`.

## Deploy to GitHub Pages

The workflow in `.github/workflows/pages.yml` builds the site and publishes it
on every push to `main`. Enable it once in the repository's **Settings → Pages
→ Build and deployment**, by setting **Source** to **GitHub Actions**. It can
also be started by hand from the **Actions** tab.

## Test

Put a sample model at `fixtures/sample.skp`, then:

```sh
docker compose run --rm --build test
```

The tests run the same modules the browser loads, in Node.

## How sizes are counted

Components and groups are stored the same way: each has its own definition with
its own geometry, in one flat list. A group is not just a container. Its size is
the geometry drawn directly inside it (faces and edges), plus a small reference
for each component placed in it. A component's geometry is stored once, on its
own card, however many times it is placed. Each copy of a group stores its
geometry again, which is why groups can take up more space than components.
