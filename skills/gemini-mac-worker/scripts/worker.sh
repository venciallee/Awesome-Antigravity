#!/bin/sh
# Run from the parent repository. Only prepare writes a worker checkout.
set -eu
fail() { echo "$*" >&2; exit 1; }
usage() { fail "usage: worker.sh prepare NEW_FOLDER | wait FOLDER PREVIOUS_SHA [SECONDS]"; }
[ "$#" -ge 2 ] || usage
folder=$2
case "$folder" in /*) ;; *) folder=$PWD/$folder ;; esac
case "$1" in
prepare)
    [ "$#" = 2 ] || usage
    root=$(git rev-parse --show-toplevel)
    base=$(git rev-parse --verify HEAD)
    parent=$(cd "$(dirname "$folder")" && pwd -P)
    case "$parent/" in "$root/"*) fail "Choose a folder outside the parent repository" ;; esac
    mkdir "$folder"
    git init -q -b gemini-task "$folder"
    git -C "$folder" fetch -q --no-tags --depth=1 "$root" "$base"
    git -C "$folder" checkout -q -B gemini-task FETCH_HEAD
    git -C "$folder" config user.name "Coding Agent"
    git -C "$folder" config user.email "agent@users.noreply.github.com"
    if [ -d "$folder/.githooks" ]; then
        git -C "$folder" config core.hooksPath .githooks
    fi
    printf 'folder=%s\nprevious=%s\n' "$folder" "$base"
    ;;
wait)
    [ "$#" = 3 ] || [ "$#" = 4 ] || usage
    previous=$3
    seconds=${4:-300}
    case "$seconds" in ''|*[!0-9]*) usage ;; esac
    case "$previous" in ''|*[!0-9a-f]*) usage ;; esac
    worker_git() { git -C "$folder" "$@"; }
    [ "$(worker_git rev-parse --verify "$previous^{commit}")" = "$previous" ] || usage
    end=$(( $(date +%s) + seconds ))
    while :; do
        [ "$(worker_git symbolic-ref --short HEAD)" = gemini-task ] || fail "Unexpected branch"
        tip=$(worker_git rev-parse HEAD)
        if [ "$tip" != "$previous" ]; then
            [ "$(worker_git show -s --format=%P "$tip")" = "$previous" ] ||
                fail "Expected one new commit directly on the previous SHA. Inspect history."
            changes=$(worker_git status --porcelain)
            if [ -z "$changes" ]; then
                printf 'candidate=%s\n' "$tip"
                worker_git diff --stat "$previous" "$tip"
                exit 0
            fi
        fi
        if [ "$(date +%s)" -ge "$end" ]; then
            echo "No clean handoff yet. Check the Gemini Task." >&2
            exit 2
        fi
        sleep 2
    done
    ;;
*) usage ;;
esac
