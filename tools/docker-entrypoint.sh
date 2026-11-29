#!/usr/bin/env bash
# Container entry point.
#
#   serve            set the data up if this volume has none yet, then serve the page (default)
#   setup [options]  fetch and rebuild the data now, then exit; tools/setup.sh options, added
#                    to those in SETUP_ARGS (--refresh picks up a newer ClinVar)
set -euo pipefail

DATA=${HELIX_DATA:-/data}
DONE="$DATA/.setup-done"
cd "$(dirname "$0")/.."

if [ ! -w "$DATA" ]; then
  echo "$DATA is not writable by user $(id -u). For a bind mount: chown $(id -u) the host directory." >&2
  exit 1
fi

run_setup() {
  rm -f "$DONE"
  tools/setup.sh --data-only "$@"
  date -u +%Y-%m-%dT%H:%M:%SZ > "$DONE"
}

case "${1:-serve}" in
  setup)
    shift
    # shellcheck disable=SC2086
    run_setup ${SETUP_ARGS:-} "$@"
    ;;
  serve)
    if [ ! -e "$DONE" ]; then
      echo "No data in $DATA yet: downloading and building it. This happens once."
      # shellcheck disable=SC2086
      run_setup ${SETUP_ARGS:-}
    fi
    # setup made this link; make it again in case the container is new and the volume is not.
    ln -sfn "$DATA/tiles" public/data
    exec node tools/serve.mjs
    ;;
  *)
    exec "$@"
    ;;
esac
