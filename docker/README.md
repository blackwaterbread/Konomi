# Konomi — self-hosted web version

![Status: beta](https://img.shields.io/badge/status-beta-orange)
![GitHub Release](https://img.shields.io/github/v/release/blackwaterbread/Konomi)

> **Beta — preview.** The web version is newer than the desktop app and may be unstable. Features and settings can still change between releases, and some desktop features may behave differently or be missing. Back up your `/config` volume before upgrading, and please report problems on [GitHub Issues](https://github.com/blackwaterbread/Konomi/issues).

[Konomi](https://github.com/blackwaterbread/Konomi) is an AI image gallery: it reads the generation metadata of NovelAI, Stable Diffusion WebUI, ComfyUI and Midjourney images (PNG, and NovelAI WebP), and lets you search them by prompt, tag, resolution and model, keep favorites and categories, find similar images and duplicates, and generate new images through the NovelAI API. This image runs it as a web app on a NAS or home server (amd64, arm64). The desktop app is on the [Releases](https://github.com/blackwaterbread/Konomi/releases) page.

[한국어 안내](https://github.com/blackwaterbread/Konomi/blob/main/README.ko.md#docker-셀프-호스팅-웹-버전)

## Quick start

```bash
docker run -d --name konomi --stop-timeout 30 -p 3000:3000 \
  -v /path/to/your/images:/images \
  -v konomi_data:/config \
  -e PUID=1000 -e PGID=1000 \
  blackwaterbread/konomi:latest
```

Then open `http://<host>:3000`.

With docker compose:

```yaml
services:
  konomi:
    image: blackwaterbread/konomi:latest
    container_name: konomi
    restart: unless-stopped
    stop_grace_period: 30s
    ports:
      - "3000:3000"   # host port : container port
    environment:
      - PUID=1000
      - PGID=1000
      - TZ=Asia/Seoul
    volumes:
      - /path/to/your/images:/images
      - konomi_data:/config

volumes:
  konomi_data:
```

* `PUID` / `PGID` (required): the host user and group that own your image folders (`id` on Linux; on Synology usually `PGID=100`). The container does not start without them.
* Port: to use another host port, change only the left side of the mapping (`-p 3001:3000`, or in Synology Container Manager: local port `3001`, container port `3000`). The container port stays `3000`.
* The first scan runs in the background; the page opens while it runs, with progress in the header.

## Volumes

| Path | What goes there |
|---|---|
| `/images` | Every directory directly under it becomes a folder in the app, including volumes mounted while the container runs (picked up within 60 seconds). To add several, mount each one: `-v /mnt/photos:/images/photos -v /mnt/art:/images/art`. Keep the container-side names stable: a renamed mount is registered as a new folder. |
| `/config` | The database and thumbnail cache. Use a named volume or a folder on a local disk, not an NFS/SMB share (SQLite cannot lock files reliably there). When upgrading, point it at the same volume or folder as before. |

* A read-only mount (`:ro`) is enough for browsing, but deleting images, cleaning up duplicates and saving NovelAI generations need write access. The NovelAI output folder must be under `/images`.
* Folders are never removed automatically, so a share that is briefly unavailable does not lose favorites or categories. To remove a folder, remove its volume mount, then delete the folder from the sidebar's right-click menu.

## Database

* A new install uses **SQLite** (`/config/konomi.db`); nothing else runs in the container.
* A `/config` created by an earlier version keeps using its **built-in MariaDB** (`/config/mysql`), with nothing to change.
* `KONOMI_DB` chooses explicitly: `sqlite`, `mariadb` (built-in) or `external` (your own MariaDB/MySQL through `DATABASE_URL`). Switching starts with an empty library: there is no migration between them, and the library you switch away from stays in `/config` untouched. If `/config` holds both, the default `auto` refuses to start and asks you to choose.
* Leave `DATABASE_URL` alone unless you use `KONOMI_DB=external`. Do not set it to an empty value.

## Settings

Environment variables. Synology Container Manager lists them in the container's environment settings.

| Variable | Default | Description |
|---|---|---|
| `PUID`, `PGID` | (required) | Host user and group that own your image folders |
| `TZ` | `Asia/Seoul` | Time zone |
| `UMASK` | `022` | Permission mask for files Konomi creates (thumbnails, NovelAI images); `002` makes them group-writable |
| `KONOMI_LOG_LEVEL` | `info` | `debug`, `info`, `warn` or `error` |
| `KONOMI_WORKER_THREADS` | (auto, 4–8) | Threads that read metadata and compute image hashes. On a NAS with few cores or little memory, set it to the core count (e.g. `2`) |
| `KONOMI_DB` | `auto` | `auto`: SQLite for a new `/config`, the built-in MariaDB for one that already holds MariaDB data. `sqlite`, `mariadb` or `external` choose explicitly (see Database) |
| `DATABASE_URL` | (built-in MariaDB) | With `KONOMI_DB=external`: `mysql://user:password@host:3306/konomi`. Use the server's LAN address, not `127.0.0.1` (that is the container itself); URL-encode special characters in the password. The user must be able to create the database, or create it beforehand |
| `KONOMI_DB_BUFFER_POOL_SIZE` | `128M` | Memory for the built-in MariaDB (only when it runs), e.g. `256M` or `1G` for a large library |
| `KONOMI_PORT` | `3000` | Port inside the container. To use another host port, change the port mapping instead |

## Upgrading

Pull the new tag and recreate the container with the same volumes and settings. Back up `/config` first while the web version is in beta. Stop the container with `docker stop` (the app finishes its work and closes the database; `--stop-timeout 30` / `stop_grace_period: 30s` gives it time).

## Security

There is no login. Anyone who can reach the port can browse and delete images. Keep it on a trusted network, or put it behind a reverse proxy that requires authentication; the proxy must pass WebSocket connections (`/ws`).

## Source

[github.com/blackwaterbread/Konomi](https://github.com/blackwaterbread/Konomi) · BSD 2-Clause License
