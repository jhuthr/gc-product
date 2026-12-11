# GraphCore machine: the secrets attached to it, as `gc-run sync-secrets` wrote
# them (lines of: export NAME='placeholder'; the host platform substitutes the
# real value on the wire). Every new login shell sources the file, so a secret
# attached later reaches the next shell without restarting anything. A shell
# that is already open gets it from /etc/bash.bashrc (base/bashrc).
#
# Skipped inside a run: `gc-run start` has applied the file already, with the
# run's own --env on top, and sourcing it again would undo that.
# (GC_STATE_DIR moves the state directory for the tests only.)
if [ -z "${GC_RUN_ID:-}" ] && [ -r "${GC_STATE_DIR:-/var/lib/gc}/secrets.env" ]; then
    . "${GC_STATE_DIR:-/var/lib/gc}/secrets.env"
fi
