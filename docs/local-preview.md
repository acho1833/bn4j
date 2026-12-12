# Local Docker preview

Run from the checkout root in Windows Git Bash with Docker Desktop running.
This separate Compose project only starts the production HTTP workspace. It
does not use the default Compose file, any database, host environment file,
credentials, bind mounts or data volumes. The labelled sample is a read-only
built-in fixture, not live database data. Database API calls remain unavailable
without server configuration; do not add database credentials for this preview.

```bash
source flow/env.sh
pnpm bn4j status
export PREVIEW_PORT=3177 # choose an unused localhost port
export PREVIEW_REVISION=$(git rev-parse HEAD)
export PREVIEW_IMAGE=bn4j-preview:$PREVIEW_REVISION
docker compose --env-file /dev/null -f compose.preview.yaml config --quiet
docker compose --env-file /dev/null -f compose.preview.yaml build workspace
docker compose --env-file /dev/null -f compose.preview.yaml up -d --no-build --wait workspace
curl --fail http://127.0.0.1:$PREVIEW_PORT/
docker compose --env-file /dev/null -f compose.preview.yaml ps
```

Open `http://127.0.0.1:3177/` in Chrome (or the chosen port). Tab into an
entity row, use arrows and Enter/Space to select, then Tab to “View selected
details” and Enter. Escape from the inspector returns focus to the selected
row. Reload and confirm the sample label and fixture still load. Readiness
checks HTTP `/` inside the container; healthy means the workspace is serving,
not that a database is connected. Only host loopback HTTP is published; no
Bolt listener is added. Node 24.21.0 is digest pinned and pnpm 12.29.0 installs
the frozen lockfile. The build limits Next workers and JavaScript heap; the
runtime has one CPU and 1 GiB limits. Honor Flow holds before building.

Before replacing a verified preview, retain its immutable image ID locally:

```bash
previous=$(docker compose --env-file /dev/null -f compose.preview.yaml images -q workspace)
test -n "$previous" && docker image tag "$previous" bn4j-preview:previous-verified
```

Keep that tag and the revision tag; do not prune them. Rebuild with a new
revision tag and run `up -d --no-build --wait workspace` again. Restart without
rebuilding using `docker compose --env-file /dev/null -f compose.preview.yaml restart workspace`.
Restore the preceding verified image without touching data:

```bash
PREVIEW_IMAGE=bn4j-preview:previous-verified docker compose --env-file /dev/null -f compose.preview.yaml up -d --no-build --wait workspace
```

On the first build there is no preceding image; tag the first verified image
before the next replacement. No `down -v`, volume deletion, registry push or
deployment is needed. Record the exact Git revision, image ID, port and browser
verification in the PR handoff. The existing Neo4j service and its volume are
managed separately and must remain untouched.
