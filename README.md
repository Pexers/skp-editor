# SKP Editor

A web app for editing `.skp` model files in your browser. Your original file
is never changed: you download an edited copy, and every save is checked
before it can be downloaded.

## Features

- **Materials:** rename, replace or download the texture, remove a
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

## Run

Requires Docker.

```sh
docker compose up -d --build
```

Open <http://localhost:8080>, drop in a `.skp` file, edit, **Save changes**,
then **Download .skp**. A downloaded copy can be imported again to keep
editing: use **Import another** or drop it anywhere on the page.

Stop it with `docker compose down`.

## Test

Put a sample model at `fixtures/sample.skp`, then:

```sh
docker compose run --rm --build test
```

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `8080` | HTTP port inside the container |
| `MAX_FILE_MB` | `500` | Maximum upload size |

Uploaded files are kept in memory only and are discarded after an hour of
inactivity.

## How sizes are counted

Components and groups are stored the same way: each has its own definition with
its own geometry, in one flat list. A group is not just a container. Its size is
the geometry drawn directly inside it (faces and edges), plus a small reference
for each component placed in it. A component's geometry is stored once, on its
own card, however many times it is placed. Each copy of a group stores its
geometry again, which is why groups can take up more space than components.
