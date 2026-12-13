# Konomi

![Test](https://github.com/blackwaterbread/Konomi/actions/workflows/test.yml/badge.svg)
![GitHub Release](https://img.shields.io/github/v/release/blackwaterbread/Konomi)

[한국어](https://github.com/blackwaterbread/Konomi/blob/main/README.ko.md)

<img width="1798" height="1040" alt="Image" src="https://github.com/user-attachments/assets/165d6f54-aa34-4d59-baa8-5e5f52882075" />
<img width="1798" height="1040" alt="Image" src="https://github.com/user-attachments/assets/64552406-6c62-4c1f-898e-a363ebe7d8aa" />
<img width="1798" height="1040" alt="Image" src="https://github.com/user-attachments/assets/ddc9ffdc-b511-4730-a375-8dcac2f6d53c" />
<img width="1989" height="1090" alt="Image" src="https://github.com/user-attachments/assets/dd556da2-09c6-4942-9fb3-b16ae024fa9f" />

Konomi is an Electron desktop app that scans user-selected folders, extracts image metadata, helps you search and organize your archive, and lets you generate new images with NovelAI in the same place. Rather than being just a viewer, it is designed to unify the full workflow of "generate -> archive -> search -> reuse."

## Key Features

* Local folder-based image management
* Compatibility with NovelAI and WebUI, Midjourney, ComfyUI PNG, WebP metadata
* Search by prompt, tag, resolution, and model
* Favorites, custom categories, and random pick
* Duplicate file detection and duplicate-resolution flow when adding folders
* Hybrid similar-image analysis based on perceptual hash and Jaccard similarity
* Prompt editing that treats prompts like reusable building blocks
* Reusable prompt group system
* Advanced and conditional prompt features
* Image generation through the NovelAI API
* Automatic image generation
* ComfyUI workflow visualization with interactive node graph viewer

## Quick Start

Download the installer for your platform from the [Releases](https://github.com/blackwaterbread/Konomi/releases) page and install it.

## Docker (self-hosted web version)

Konomi also runs as a web app on a NAS or home server: [blackwaterbread/konomi](https://hub.docker.com/r/blackwaterbread/konomi) (amd64, arm64). The library is stored in `/config`, so nothing else is needed.

```bash
docker run -d --name konomi --stop-timeout 30 -p 3000:3000 \
  -v /path/to/your/images:/images \
  -v konomi_data:/config \
  -e PUID=1000 -e PGID=1000 \
  blackwaterbread/konomi:latest
```

Then open `http://<host>:3000`.

* `PUID` / `PGID` (required): the host user and group that own your image folders (`id` on Linux; on Synology usually `PGID=100`). The container does not start without them.
* `/images`: every directory directly under it becomes a folder, including volumes mounted while the container runs (picked up within 60 seconds). To add several, mount each one: `-v /mnt/photos:/images/photos -v /mnt/art:/images/art`.
* `/config`: the database and thumbnail cache. Use a named volume or a folder on a local disk, not an NFS/SMB share (SQLite cannot lock files reliably there).
* Database: a new install uses SQLite. A `/config` created by an earlier version keeps using its built-in MariaDB, with nothing to change. `KONOMI_DB` (below) chooses explicitly; switching starts with an empty library, since there is no migration between the two.
* A read-only mount (`:ro`) is enough for browsing, but deleting images, cleaning up duplicates and saving NovelAI generations need write access.
* Folders are never removed automatically, so a NAS share that is briefly unavailable does not lose favorites or categories. To remove a folder, remove its volume mount, then delete the folder from the sidebar's right-click menu.
* There is no login. Keep it on a trusted network, or put it behind a reverse proxy that requires authentication.

Settings (environment variables; Synology Container Manager lists them in the container's environment settings):

| Variable | Default | Description |
|---|---|---|
| `PUID`, `PGID` | (required) | Host user and group that own your image folders |
| `TZ` | `Asia/Seoul` | Time zone |
| `UMASK` | `022` | Permission mask for files Konomi creates (thumbnails, NovelAI images); `002` makes them group-writable |
| `KONOMI_LOG_LEVEL` | `info` | `debug`, `info`, `warn` or `error` |
| `KONOMI_WORKER_THREADS` | (auto, 4–8) | Threads that read metadata and compute image hashes. Lower it (e.g. `2`) on a NAS with few cores or little memory |
| `KONOMI_DB` | `auto` | `auto`: SQLite for a new `/config`, the built-in MariaDB for one that already holds MariaDB data. `sqlite`, `mariadb` (built-in) or `external` (your own server, see `DATABASE_URL`) choose explicitly. If `/config` holds both, `auto` refuses to start and asks you to choose. The library you switch away from stays in `/config` untouched |
| `DATABASE_URL` | (built-in MariaDB) | With `KONOMI_DB=external`: `mysql://user:password@host:3306/konomi` for your own MariaDB/MySQL; that user must be able to create the database, or create it beforehand |
| `KONOMI_DB_BUFFER_POOL_SIZE` | `128M` | Memory for the built-in MariaDB (only when it runs), e.g. `256M` or `1G` for a large library |
| `KONOMI_PORT` | `3000` | Port inside the container. To use another port on the host, change the port mapping (`-p 8080:3000`) instead |

To build the image yourself, use the `docker-compose.yml` in this repository.

## License

This project is licensed under the [BSD 2-Clause License](https://github.com/blackwaterbread/Konomi/blob/main/LICENSE).