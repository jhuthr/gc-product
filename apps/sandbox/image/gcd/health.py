"""
Quick loopback checks of the machine's daemons, shared by the router's
/__gc/health and `gc-run status`. Standard library only, and bounded: every
check has its own short timeout, so a hung daemon costs a fraction of a second.
"""
import os
import socket

from . import daemon_ports

DOCKER_SOCKET = "/var/run/docker.sock"
TCP_TIMEOUT = 0.25
DOCKER_TIMEOUT = 0.5


def tcp_listening(port: int, timeout: float = TCP_TIMEOUT) -> bool:
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=timeout):
            return True
    except OSError:
        return False


def docker_ready(path: "str | None" = None, timeout: float = DOCKER_TIMEOUT) -> bool:
    """dockerd answers /_ping. A bare connect is not enough: the socket exists
    before the daemon has finished starting."""
    path = path or os.environ.get("GC_DOCKER_SOCKET") or DOCKER_SOCKET
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as s:
            s.settimeout(timeout)
            s.connect(path)
            s.sendall(b"GET /_ping HTTP/1.0\r\nHost: docker\r\n\r\n")
            status = s.recv(64).split(b"\r\n", 1)[0]
            return b" 200 " in status + b" "
    except OSError:
        return False


def check_daemons(ports: "dict[str, int] | None" = None) -> "dict[str, bool]":
    ports = ports or daemon_ports()
    result = {name: tcp_listening(port) for name, port in ports.items()}
    result["docker"] = docker_ready()
    return result
