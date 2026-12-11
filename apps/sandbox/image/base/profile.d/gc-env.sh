# GraphCore machine: the environment of every login shell and, through
# /etc/bash.bashrc, of every interactive bash (the editor's terminals).

# Claude Code refuses some modes as root unless it is told it runs in a sandbox.
export IS_SANDBOX=1

if [ -z "${LANG:-}" ]; then
    export LANG=en_US.UTF-8
fi

# Tools installed for the user (Claude Code's native build) live in
# ~/.local/bin, and /etc/profile resets PATH for login shells.
if [ -d "${HOME:-/root}/.local/bin" ]; then
    case ":${PATH}:" in
        *":${HOME:-/root}/.local/bin:"*) ;;
        *) PATH="${HOME:-/root}/.local/bin:${PATH}" ;;
    esac
    export PATH
fi
