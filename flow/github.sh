#!/usr/bin/env bash
# Project-local gh adapter. Only use the authenticated personal GitHub account.
set -euo pipefail
export GH_HOST=github.com GH_REPO=acho1833/bn4j GH_PROMPT_DISABLED=1
if ! gh auth status --hostname github.com >/dev/null 2>&1; then
  set +x
  token=$(printf 'protocol=https\nhost=github.com\nusername=acho1833\n\n' |
    GCM_INTERACTIVE=never git credential fill | sed -n 's/^password=//p')
  export GH_TOKEN="${token:?GitHub sign-in required}"
fi
[[ $(gh api user --jq .login) == acho1833 ]] || exit 1
[[ $(gh repo view --json visibility --jq .visibility) == PRIVATE ]] || exit 1
case "${1:-}" in
  labels)
    for label in ready in-progress blocked review; do
      gh label create "$label" --color 3869a4
    done ;;
  issue|pr|status) gh "$@" ;;
  *) echo 'Use labels (initial setup), issue, pr or status' >&2; exit 2 ;;
esac
