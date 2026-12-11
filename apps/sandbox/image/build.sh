#!/usr/bin/env bash
# Build the machine images locally.
#
#   ./build.sh                      both, base first
#   ./build.sh base                 gc-sandbox-base:dev
#   ./build.sh standard             gc-sandbox-standard:dev, on the base already built
#   ./build.sh base --platform linux/amd64 [any other `docker build` option]
#
# BASE_TAG and STANDARD_TAG rename the results, for keeping two architectures
# side by side:  BASE_TAG=gc-sandbox-base:amd64 ./build.sh base --platform linux/amd64
set -euo pipefail
cd "$(dirname "$0")"

BASE_TAG="${BASE_TAG:-gc-sandbox-base:dev}"
STANDARD_TAG="${STANDARD_TAG:-gc-sandbox-standard:dev}"

what=all
if [[ $# -gt 0 && $1 != -* ]]; then
    what=$1
    shift
fi

build_base() {
    docker build --file base/Dockerfile --tag "$BASE_TAG" "$@" .
}

build_standard() {
    # FROM a local tag: needs a builder that sees local images (the default
    # `docker` driver does; a docker-container builder does not).
    docker build --file standard/Dockerfile --build-arg "BASE=$BASE_TAG" --tag "$STANDARD_TAG" "$@" standard
}

case "$what" in
    base) build_base "$@" ;;
    standard) build_standard "$@" ;;
    all) build_base "$@"; build_standard "$@" ;;
    *)
        echo "usage: $0 [base|standard] [--platform linux/amd64|linux/arm64] [docker build options]" >&2
        exit 2
        ;;
esac
