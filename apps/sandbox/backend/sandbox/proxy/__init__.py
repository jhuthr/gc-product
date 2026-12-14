"""The preview proxy (docs/SANDBOX_TDD.md, Preview proxy): the one way a
browser reaches a sandbox's machine.

Every window and every preview port has a host of its own on the preview
domain: `terminal-<id>`, `browser-<id>`, `agents-<id>`, `editor-<id>`, `p<port>-<id>`. A
request to one is let through only with something the proxy itself gave out
after the backend, asked as the viewer, allowed what the window needs:

    POST /__gc/session     the app page hands the viewer over (their bearer
                           token, from one of the deployment's web origins);
                           the answer is a ticket good once, for 30 seconds
    GET  /__gc/enter       a frame or a tab trades a ticket for a session
                           cookie on this host, and goes on to `next`
    WebSocket upgrade      terminal, browser and agents sockets carry a ticket in
                           `Sec-WebSocket-Protocol`; they use no cookie

An agent outside the sandbox reaches its browser at `mcp-<id>/mcp` (Playwright
MCP), with its own bearer token on every request and nothing else: the backend
is asked, as that token, what a terminal would need, and the token goes no
further than the proxy.

It keeps nothing about a sandbox but where its machine was a moment ago and
which agents' tokens the backend let in within the last minute, and decides
nothing about access itself. Run it with `manage.py sandbox_proxy`."""
