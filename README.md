# SKP Editor

A web app for editing `.skp` model files in your browser. Your original file
is never changed: you download an edited copy, and every save is checked
before it can be downloaded.

## Features

- **Materials:** rename, set authors, replace or download the texture, remove a
  texture (keeps its average colour), convert 3D materials to 2D, name by colour.
- **Components and groups:** rename, set authors, spot duplicates.
- **Filter**, **Sort** (name or size) and **Actions** menus for each tab,
  including find & replace and bulk author edits.
- **File size:** see what takes up space, then shrink textures and recompress
  the file.

## Run

Requires Docker.

```sh
docker compose up -d --build
```

Open <http://localhost:8080>, drop in a `.skp` file, edit, **Save changes**,
then **Download .skp**.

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
