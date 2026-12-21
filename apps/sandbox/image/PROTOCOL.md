# Machine protocol

The contract between a GraphCore machine (this image) and its two callers: the
backend, and the web client behind the backend's proxy. The machine never
calls GraphCore.

## Ports

| Port | Listens on | What |
|---|---|---|
| 7780 | `0.0.0.0` | Router. The only port the outside reaches. |
| 7781 | `127.0.0.1` | Terminal daemon (WebSocket). |
| 7782 | `127.0.0.1` | Browser daemon (WebSocket). |
| 7783 | `127.0.0.1` | Editor (openvscode-server, no connection token, folder `/workspace`). |
| 7784 | `127.0.0.1` | Agents daemon: the coding agents' sessions (WebSocket for the Agents window, HTTP for `gc-agent`). |
| 9222 | `127.0.0.1` | CDP endpoint for agents inside the machine. Never routed. |
| 8931 | `127.0.0.1` | Playwright MCP onto the same browser, for agents inside the machine; the router's target `mcp` for agents outside it. Never an app port. |

The daemons have no authentication: they trust the router, and the router
trusts whoever reaches it.

## Router

Every request to port 7780, HTTP or WebSocket, carries one header set by
GraphCore's proxy and never by a browser:

    X-GC-Target: terminal | browser | editor | agents | mcp | port:<n>

`<n>` is a decimal port, 1 to 65535, no leading zero. The router removes the
header and forwards the request to `127.0.0.1` on 7781, 7782, 7783, 7784, 8931 or
`<n>` (for `port:<n>`, `[::1]:<n>` is tried when `127.0.0.1:<n>` refuses).

Forwarded unchanged: method, path, query string, body, and all end-to-end
headers. Hop-by-hop headers are dropped in both directions. Bodies stream in
both directions without buffering. For `port:<n>` only:

- `Host` becomes `localhost:<n>`.
- `X-Forwarded-Host` and `X-Forwarded-Proto` are kept if the request has them;
  otherwise they are set to the request's `Host` and to `https`.
- A response `Location` that is an absolute URL on loopback port `<n>`
  (`http://localhost:<n>/x`) becomes the path (`/x`).

For `mcp`, `Host` becomes `127.0.0.1:8931` and `Origin` is dropped: the
server behind it answers its own loopback name and no page in a browser
(Agents in the browser), and whoever comes this way was let in by GraphCore's
proxy. The same for `agents`, with `127.0.0.1:7784`: the Agents window is a
page, and its socket comes with the `Origin` of the window's host, which
GraphCore's proxy has judged before it let the socket in.

`X-GC-Owner: 1` on a request for `agents` says the window is the sandbox
owner's (Signing an agent in). GraphCore's proxy sets it, and drops one a
client sent. The machine trusts it as it trusts `X-GC-Target`.

WebSockets are relayed message by message in both directions, with the
subprotocol the target chose, pings and pongs, and the close code and reason
of whichever side closes first. A side that drops without a close frame closes
the other with 1011 (target dropped) or 1001 (client dropped).

A connection whose outside end is gone without closing (every open one, when
the machine is restored from a snapshot) is closed by the router within about
a minute: by TCP keepalive when it is idle, by a 60 s TCP user timeout when it
is owed data.

| Status | Body | When |
|---|---|---|
| 400 | `{"code":"bad_target"}` | `X-GC-Target` is missing, repeated or malformed, or names a refused port: 7780 to 7784, 2280, 2281, 22220, 9222, 8931, Chromium's own debugging port and the port the Playwright MCP process listens on. |
| 502 | `{"code":"not_listening","target":"port:3000"}` | Nothing accepts connections on the target's port. Answered at once, no retry. `target` is the header value. |
| 502 | `{"code":"upstream_error","target":"port:3000"}` | The target accepted the connection and failed before answering. |
| target's 4xx/5xx | `{"code":"websocket_refused","target":"port:3000"}` | The target answered a WebSocket handshake with an HTTP error. |
| anything else | the target's response | |

### The router's own paths

| Request | Target header | Response |
|---|---|---|
| `GET /__gc/health` | none | 200 `{"ok": true, "daemons": {"terminal": true, "browser": true, "editor": true, "agents": true, "docker": true}}`. Each value is a loopback check made for this request (a TCP connect; for `docker`, `/_ping` on its socket). `ok` is true when all five are. Always 200. |
| `POST /__gc/activity` | any or none | 204. Stamps activity. Other methods: 405. |
| `GET /__gc/activity.js` | any or none | 200, the script below. |

With a target header, `/__gc/health` is forwarded like any other path.

For target `editor`, a `GET` answered with status 200 and `Content-Type:
text/html` gets `<script src="/__gc/activity.js"></script>` inserted before
`</head>` (documents without `</head>`, or larger than 8 MiB, pass unchanged).
If the document has VS Code's `<meta id="vscode-workbench-web-configuration"
data-settings="…">`, the editor's machine settings
(`/root/.openvscode-server/data/Machine/settings.json`, when it is plain JSON
holding an object) are merged into that configuration's
`configurationDefaults`, over any the page had. VS Code reads that file only
after it has picked its theme and what to open, so without this a browser's
first visit gets the defaults the image turns off.
`Content-Length` is corrected; a gzip or deflate body is sent decoded, without
`Content-Encoding`. No other target's responses are modified.

The script listens for `keydown`, `pointerdown`, `wheel` and `paste` in the
capture phase and sends `POST /__gc/activity` at most once every 15 s while
there is input. Idle, it sends nothing.

## Activity

`/var/lib/gc/activity` holds the epoch second of the last activity. It is
written at most once per second and reported by `gc-run status` as
`last_activity`. An open, untouched window of any kind writes nothing.

| Source | Stamps on | Does not stamp on |
|---|---|---|
| `terminal` (the daemon) | A binary frame from a client with at least one input byte. | Connect, resize, output, pings. Frames that hold only the terminal emulator's own reports (answers to device, cursor, mode, colour and version queries; focus in/out). |
| `browser` (the daemon) | Client messages `mouse`, `key`, `wheel`, `navigate`, `back`, `forward`, `reload`, `stop`, `text`, `insert`, `compose`, `copy`, `cut`, `dialog`, `files`, `select`, `takeover`, `restart`, `tab_open`, `tab_switch`, `tab_close`. | Frames, `ack`, `visible`, `resize`, `release`, `handback`, a file's bytes, connect. What a person does in a window an agent is using (it is not passed on). Agents inside the machine, at the CDP endpoint or port 8931: an agent there keeps the machine on as its run does. |
| `mcp` (the router) | A `POST`: an agent outside the machine asking something of the browser. | `GET` (the stream it listens on) and `DELETE`. |
| `editor` (the router) | `POST /__gc/activity`. | Everything else, including the editor's own WebSocket. |
| `port:<n>` (the router) | Any request whose method is not GET, HEAD or OPTIONS. A GET whose `Sec-Fetch-Dest` is `document`; when that header is absent, a GET whose `Accept` starts with `text/html`. | Every other GET (polling, assets, `Sec-Fetch-Dest: iframe`), HEAD, OPTIONS, WebSocket handshakes and traffic. |
| `agents` (the daemon) | Window messages `new`, `send`, `stop`, `answer`, `activity` (a person typing a message not sent yet: the window sends it on input, only while visible, at most every 30 s). | Connect, `open`, `close`, `mode`. `gc-agent` calls other than `wait`. A turn in progress keeps the machine on another way (`gc-run status`'s `agents`). |
| `gc-run start` | Each call. | |
| `gc-run wait` | When it starts waiting and every 30 s while it waits. | |
| `gc-agent wait` | When it starts waiting and every 30 s while it waits. | |

## Terminal WebSocket

Target `terminal`, any path. Query: `s` = session id (default `1`).

A session is one login shell (`bash -l`) on a PTY, in `/workspace`, with
`TERM=xterm-256color` and a UTF-8 locale. It is created on first attach,
outlives its clients, and accepts any number of clients at once; all see the
same output. When the shell exits, or a client sends `close`, the server
closes every client of the session (code 1000) and the next attach with that
id starts a new shell.

A machine holds any number of sessions, and one terminal window shows them all
as its shells. Each client is told the ids of every session on the machine
(`shells`), so a window lists the shells it can switch between. A window opens
a new shell by connecting with an `s` no session has (the web client uses the
next integer), and switches to one by connecting with its id.

| Direction | Frame | Meaning |
|---|---|---|
| server to client | binary | First frame after connecting: the session's scrollback, the last 1 MiB of output at most, empty for a new session. Every later frame: PTY output as it arrives, 256 KiB per frame at most. |
| server to client | text | `{"type":"shells","ids":["1","2",...]}`: the id of every session on the machine, this one included. Integer ids come first in numeric order, then any others in lexicographic order. Sent after the first frame, and to every client of every session whenever a shell starts or ends. A client may get a list it already has; only the newest one counts. |
| client to server | binary | Input bytes for the PTY. |
| client to server | text | `{"type":"resize","cols":<int>,"rows":<int>}`. |
| client to server | text | `{"type":"close"}`: end this session's shell. The server hangs it up (SIGHUP to its process group, then closes the PTY, as closing a terminal window does; the shell passes the hangup on to its jobs), closes every client of the session with 1000 once its last output is sent, and sends the other sessions' clients the new `shells`. |

Any other text frame from a client is ignored. The server pings every 20 s
and drops a client that does not answer within 20 s. Largest client message:
8 MiB.

Clients are fed independently. One that falls more than 4 MiB of output
behind is closed with code 1013 (reason `too far behind`), and cut off 5 s
later if it has not taken the close; the others are not held up. Reconnecting
gets the scrollback.

## Browser WebSocket

Target `browser`, any path. Query:

| Name | Meaning |
|---|---|
| `s` | Window id (default `1`). |
| `v` | Protocol version the client speaks. `2` is this section. Absent or lower: the server sends frames as JSON text (see below) and no `hello`, and the client is taken to be watching for as long as it is connected. |
| `url` | The page a new window opens (default `about:blank`; ignored when the window exists). |
| `w`, `h` | The viewport a new window opens with, in CSS px (default 1280×720; ignored when the window exists). |
| `dpr` | Device pixel ratio wanted, 1 to 2 (default 1; taken from the connection that launches Chromium and fixed until Chromium exits). |

The machine has one Chromium. A window is a set of its pages, its tabs,
created with one on first attach; one tab is shown at a time, and only it is
screencast and takes input. A tab is a page the window's client opened
(`tab_open`), a page a link in one of its tabs opened (a popup), or a page an
agent opened while it last acted in this window. Each joins as the last tab
and is shown. `back` on a popup with no history closes it and shows the page
that opened it. A window outlives its clients; every client of
a window gets its frames. On connect the server sends `hello`, then the
window's last `nav`, its `tabs`, its `cursor` if that is not `default`, its open `dialog`
and `file` request if it has them, and its last frame. If the window's last page or Chromium goes away the
server closes the window's clients; reconnecting creates a new window.

The server does no WebSocket compression, and a proxy in front of it should do
none for this target: frames are JPEG already.

### Frames

A frame is a binary message: a 12-byte header, then a JPEG.

| Bytes | Field |
|---|---|
| 0 | Kind: `1`, a frame. A client ignores other kinds. |
| 1 | Flags: `0`. |
| 2–3 | Reserved. |
| 4–5 | The picture's width in CSS px, big-endian. |
| 6–7 | Its height in CSS px. This is the viewport, and the coordinate space of `mouse`. |
| 8–11 | Sequence number, big-endian, rising. |

The JPEG has up to `dpr` times as many pixels each way as the header says, and
says itself how many: a client draws it at the header's size. While a wheel
turns on a window above 1× the server sends frames with fewer pixels, and a
sharp one a quarter of a second after it stops. The first frames after a
window opens or is resized can have another size; one of the right size
follows.

A client answers each frame with `ack` once it has drawn it (or could not).
It is sent one frame at a time, always the newest: a slow client gets fewer
frames, never old ones. A frame not acked within 2 s is taken as lost and the
next is sent.

A client that did not ask for `v=2` gets each frame as text instead,
`{"type":"frame","data":"<base64 JPEG>","metadata":{…}}`, where `metadata` is
CDP `Page.screencastFrame`'s (`deviceWidth` and `deviceHeight` are the
viewport in CSS px); one that never acks gets every frame.

### What is drawn, and when

Frames cost the machine CPU, so they are made only for someone who can see
them:

- A window is screencast while at least one client says it is `visible`. With
  none, nothing is captured, and after 3 s the page is minimized: its scripts
  run, it draws nothing.
- Chromium draws 30 frames a second on a machine with fewer than four CPUs,
  60 otherwise, and a window is sent at most that many.
- A page that keeps changing by itself while nobody has touched its window for
  5 s is sampled at most 10 times a second instead. Any input brings the full
  rate back at once.
- A window no client has been connected to for 30 min is closed and its
  address kept: the next client finds a new page on that address (its
  history, scroll position and form contents are gone). Chromium exits when
  no window is left and starts again with the next.

### Messages

Everything but a frame, and a file's bytes on their way up, is text, one JSON
object each. Modifier bits (`mods`)
are CDP's: Alt 1, Ctrl 2, Meta 4, Shift 8.

Server to client:

| Message | Meaning |
|---|---|
| `{"type":"hello","v":2,"dpr":<number>,"fps":<number>,"upload":<int>}` | First message to a `v=2` client: the protocol the server speaks, the window's pixel ratio, the most frames a second it sends, and the most bytes it takes in the files of one `files` answer. A client that gets no `hello` is talking to an older server: it sends none of `visible`, `stop`, `insert`, `compose`, `dialog`, `files` or `mouse` `leave`, and reads frames as JSON. |
| `{"type":"nav","url":<string>,"title":<string>,"canGoBack":<bool>,"canGoForward":<bool>,"loading":<bool>}` | The shown page navigated, started or finished loading, another page is now shown, or the page changed its own title or address without navigating (checked once a second while the window is watched; Chromium sends no event for it). Always of the shown tab. `canGoBack` is false on the page a window or a tab opened with: the blank page before it is not history; it is true on a popup with no history (`back` closes it), unless it is the window's last tab. `title` is empty on an `about:` page. |
| `{"type":"tabs","tabs":[{"id":<string>,"url":<string>,"title":<string>},…],"active":<string>}` | The window's tabs, in the order they were opened (showing one does not move it), and the `id` of the shown one. `id` is the page's CDP target id, the same for the page's whole life. `url` and `title` are as in `nav`. Sent to `v=2` clients on connect and whenever a tab opens, closes or is shown, or a tab's address or title changes (a tab not shown is checked once a second while the window is watched, and when it navigates or loads). |
| `{"type":"cursor","value":<string>}` | The CSS cursor the element under the pointer asks for (a keyword; `default` when it asks for none or for an image). Sent when it changes. |
| `{"type":"dialog","id":<int>,"kind":"alert"\|"confirm"\|"prompt"\|"beforeunload","message":<string>,"value":<string>}` | The page stopped to say or ask something, and waits. `value` is what a prompt's field starts with. Until it is answered the page takes no input: `mouse`, `wheel`, `key`, `text`, `insert`, `compose`, `copy`, `cut` and `release` are dropped. A dialog opened while the window has no `v=2` client (none that could answer) is dismissed, unless an agent is connected to the CDP endpoint: then it is the agent's to answer. |
| `{"type":"dialog","id":<int>,"closed":true}` | That dialog was answered, by this client, another, or the page going away. |
| `{"type":"menu","link":<string>,"selection":<bool>,"editable":<bool>}` | A right-click was left to the browser: the page did not prevent `contextmenu`. `link` is the address of the link under it (or empty), `selection` whether text is selected, `editable` whether it was on a field. A client shows a menu of its own. |
| `{"type":"file","id":<int>,"multiple":<bool>,"accept":<string>}` | The page's file field was clicked. Chromium has no dialog to show for it here: a client asks its own person for a file and answers with `files`. `multiple` is whether the field takes several, `accept` its `accept` attribute. Sent to `v=2` clients only, and only while the window has one; a second click before an answer closes the first request and opens another. |
| `{"type":"file","id":<int>,"closed":true}` | That request is no longer open: a client answered it, the field was clicked again, or the page went away. |
| `{"type":"select","id":<int>,"x":<n>,"y":<n>,"width":<n>,"height":<n>,"selected":<int>,"options":[{"label":<string>,"disabled":<bool>,"group":<string>},…]}` | The page's drop-down (`<select>` without `multiple` or `size`) was pressed (left button, Alt+Up/Down, F4 or Space on it). Chromium draws such a list as a popup widget outside the page, which a screencast does not hold, so the page script takes the opening over and the client draws the list itself: `x`,`y`,`width`,`height` are the `<select>`'s box in the page's CSS px (the same as `mouse` coordinates; a field inside a frame is placed in the page), `selected` the index of the chosen option, `options` every option in order (`group` is its `<optgroup>`'s label, or empty). Sent to `v=2` clients only, and not while an agent is using the window; a second list closes the first. |
| `{"type":"select","id":<int>,"closed":true}` | That list is no longer open: it was answered, opened again, or its page navigated or went away. |
| `{"type":"upload","id":<int>,"state":"done"}` | To the client that sent them: its files were given to the page's field. |
| `{"type":"upload","id":<int>,"state":"failed","reason":"too large"\|"not kept"\|"page gone"}` | They were not: more bytes or files than the server takes (`hello`'s `upload`, and 100 files), the machine could not keep them, or the page had gone or moved on by the time they arrived. |
| `{"type":"download","state":"saved","name":<string>,"path":<string>}` | The page downloaded a file, kept at `path` in the machine (`~/Downloads`, or `BROWSER_DOWNLOADS_DIR`; a name already there gets ` (1)`, ` (2)`, …). |
| `{"type":"download","state":"failed","name":<string>}` | A download did not finish. |
| `{"type":"clipboard","text":<string>}` | Answer to `copy` or `cut`, sent to the requesting client only: the text the page put on its clipboard (empty when nothing was selected). |
| `{"type":"agent","state":"driving"\|"held"\|"none"}` | Who the window answers to (Agents in the browser), sent to `v=2` clients when it changes and, unless it is `none`, on connect. `driving`: an agent is using the page, and what a person does here is not passed on. `held`: this window's person took control, and the agent waits. `none`: the person's, as any window is. |
| `{"type":"crash","state":"reopening"\|"crashed"\|"none"}` | Whether the shown page has crashed: its renderer process died (most often the kernel's out-of-memory killer), and Chromium keeps the tab but it takes no input. Sent to `v=2` clients when it changes and, unless it is `none`, on connect. `reopening`: the page is being replaced by a new one at the same address, in its place among the tabs (a new tab `id`), shown if it was; that happens by itself one second after a crash, at most twice a minute across the browser. `crashed`: pages have kept crashing, and this one waits for `reload` or `navigate`. `none`: the shown page works. While it is not `none`, input to the page (`mouse`, `wheel`, `key`, `text`, `insert`, `compose`, `copy`, `cut`, `release`, `select`, `back`, `forward`, `stop`) is dropped; `reload` reopens the page where it was and `navigate` reopens it at `url`. A crashed tab not shown is replaced the same way, and says nothing until it is shown. |
| `{"type":"pointer","kind":"move"\|"down"\|"up","x":<number>,"y":<number>}` | Where an agent moved, pressed or released its mouse in the shown page, in viewport CSS px. Sent to `v=2` clients, for a client to draw the agent's pointer. |

Client to server:

| Message | Meaning |
|---|---|
| `{"type":"ack"}` | The client drew the last frame. |
| `{"type":"visible","value":<bool>}` | Whether the person can see this client's picture (its tab is in front, its window on screen). A `v=2` client starts visible. |
| `{"type":"navigate","url":<string>}` | Go to an absolute URL. Answered by `nav` when the page commits, not waited for. |
| `{"type":"back"}` `{"type":"forward"}` `{"type":"reload"}` `{"type":"stop"}` | History, reload, and stop loading, in the shown tab. |
| `{"type":"tab_open","url":<string>}` | Open a tab, the last, and show it: at `url` (an absolute URL, as `navigate`), or blank when `url` is absent or empty. Ignored while a `dialog` is open. |
| `{"type":"tab_switch","id":<string>}` | Show the tab with that `id`. Ignored while a `dialog` is open, and when no tab has that `id`. |
| `{"type":"tab_close","id":<string>}` | Close the tab with that `id`. When it is the shown one, the tab to its right is shown, else the one to its left. Closing the last tab opens a blank one first: a window always has a tab. Ignored when no tab has that `id`. |
| `{"type":"resize","width":<int>,"height":<int>}` | Viewport size in CSS px, 1 to 8192 each way. |
| `{"type":"mouse","kind":"move"\|"down"\|"up","x":<number>,"y":<number>,"button":"left"\|"middle"\|"right","clickCount":<1-3>,"mods":<int>}` | `x`, `y` in viewport CSS px. `button` (default `left`) and `clickCount` (default 1) apply to `down` and `up`. |
| `{"type":"mouse","kind":"leave"}` | The pointer left the picture: nothing is hovered. Ignored while a button is held (a drag goes on outside). |
| `{"type":"wheel","dx":<number>,"dy":<number>,"ctrl":<bool>,"mods":<int>}` | Scroll by CSS px at the last mouse position. `ctrl` true is a pinch zoom. |
| `{"type":"key","kind":"down"\|"up","key":<string>,"code":<string>,"keyCode":<int>,"location":<0-3>,"mods":<int>,"repeat":<bool>,"text":<string>}` | One key, as the client's own browser reported it: DOM `key`, `code`, `keyCode` and `location`. `text` (on `down`) is what the key types, when it types something: the client's keyboard layout decides, not a table here. Enter without Ctrl, Alt or Meta types a line break by itself. `repeat` marks a held key's repeats. Shift, Control, Alt and Meta are sent as keys of their own, `down` and `up`, and `mods` on every other message says which are held. A message without `code` is v1's: the key is pressed on a US layout. |
| `{"type":"insert","text":<string>}` | Type this text, which came from no key: an input method's commit, a dead key's letter, an emoji picker. |
| `{"type":"compose","text":<string>,"start":<int>,"end":<int>}` | An input method's text so far, shown in the focused field as composition, with the selection inside it. Empty `text` ends it; `insert` commits. |
| `{"type":"text","value":<string>}` | Paste this text into the focused element. |
| `{"type":"copy"}` `{"type":"cut"}` | Copy or cut the selection; answered with `clipboard`. |
| `{"type":"dialog","id":<int>,"accept":<bool>,"text":<string>}` | Answer the dialog with that `id`: accept or dismiss, with a prompt's `text`. Ignored when it is no longer the open one. |
| `{"type":"select","id":<int>,"index":<int>}` | Answer the `select` with that `id`: the option chosen, by its index in `options`. The page's `<select>` takes it as a person's choice does (`selectedIndex`, then `input` and `change` events, and it keeps the focus). Without `index`, or with one that is out of range or disabled, the list is dismissed and the page keeps its value. Ignored when it is no longer the open list. |
| `{"type":"files","id":<int>,"files":[{"name":<string>,"size":<int>},…]}` | Answer the `file` request with that `id`: the files to come, in order, with their sizes in bytes. An empty list is the answer of no file: the request closes and the page is told nothing. Ignored when it is no longer the open request. |
| binary | The bytes of the files just announced, one after another in the order given, cut into messages wherever the client likes. When the last byte is in, the files are given to the page and `upload` says so. Bytes nobody announced are dropped. |
| `{"type":"release"}` | The client lost focus: release every held key and button. |
| `{"type":"takeover"}` | This window's person takes the browser from the agent: answered with `agent` `held`. Until `handback`, what an agent would change is refused, in every page. |
| `{"type":"handback"}` | The person who took control gives it back. Ignored from any other window. |
| `{"type":"restart"}` | Close Chromium and start a new one, for a browser that no longer works. Every window's connection is closed; a window that reconnects gets the new Chromium, at the address its shown tab had (its other tabs are not kept). Taken while an agent is using the window too. |

Files given to a page are kept in the machine, under the browser's own state,
until Chromium exits: a page reads its file when it wants it, not when it is
chosen. A client that disconnects with files half sent leaves nothing behind.

Unknown types are ignored. `tab_open`, `tab_switch` and `tab_close` stamp
activity as `navigate` does. While a window's `agent` state is `driving`, the
messages that stamp activity (Activity) are dropped, `takeover` and an answer
to the page's `dialog` excepted: a person watches until they take control.
Input is applied in the order it was sent. Consecutive queued `mouse` moves collapse to
the last and consecutive `wheel`s add up, and moves and wheels reach the page
no oftener than frames go out; a click or a key queued behind one is not held
back by it. The server pings every 20 s and drops a client that does not
answer within 20 s, and closes one that is more than 512 messages behind.
Largest client message: 8 MiB.

## Agents in the browser

An agent uses the machine's one Chromium, the same pages the browser windows
show, in one of two ways. Both are loopback only and take no credential: who
may reach them from outside is the proxy's to decide, and inside the machine
whoever runs there may.

| Port | Speaks | For |
|---|---|---|
| 9222 | CDP: `GET /json/version`, `/json`, `/json/list`; WebSocket `/devtools/browser`, `/devtools/page/<targetId>` | An agent in the machine with a CDP client of its own (`chromium.connectOverCDP("http://127.0.0.1:9222")`). |
| 8931 | MCP over Streamable HTTP at `/mcp` (`/sse` for older clients): [Playwright MCP](https://github.com/microsoft/playwright-mcp) | An agent in the machine (`http://localhost:8931/mcp`), and through the router's target `mcp` an agent outside it. |

Both refuse, with 403, a request with an `Origin` header (a page in some
browser, the sandbox's own included) or a `Host` other than the port's
loopback name. Chromium's own debugging port is a random loopback port nobody
is given: port 9222 is the only way to it, so everything an agent does is
seen there.

**The MCP server.** The browser daemon holds port 8931 from the moment it
starts. The Playwright MCP process (Node, about 110 MB) is started by the
first request, pointed at port 9222 and so at this browser and no other, and
stopped when no client has been connected and nothing was asked of it for 10
min (`BROWSER_MCP_IDLE_S`), and when Chromium exits; the next request starts
another, which answers a session of the old one's with 404, as MCP has a
client begin a new session. An idle stream is sent a comment every 15 s. The process listens on
a random loopback port of its own, which is refused as an app port and left
out of `gc-run status`. An image without the server answers 503 with JSON
`{"error": …}` saying how to install it; one that does not start, 502. What a
tool saves (a screenshot, a snapshot) goes to `/var/lib/gc/browser/mcp`, and
the tool's answer names the file by its absolute path.

**No window open.** With no browser running, an agent's first command starts
one, at 1×, with no window. Pages it opens are its own until a person opens a
window: the first window opened then shows the page the agent has, not a new
one. Chromium stays up while an agent is connected. Pages an agent opened by
itself are kept for 30 min after the last agent disconnected, as a window is
for its viewer (`BROWSER_IDLE_EXIT_S`), and Chromium exits when neither a
window nor such a page is left.

**A window open.** An agent that is given every page at once (Playwright is)
starts in the page a person is looking at, else the one a person last used.
A command that changes a page (any `Input.*`, navigation, reload, history,
closing or opening a tab, answering a dialog, giving a file field its files)
makes the window showing that page say `agent` `driving`, for 60 s after the
last such command (`BROWSER_AGENT_PRESENT_S`), and show that page if it was
showing another of its own. Mouse events are told to the window's clients as
`pointer`. A
page nobody watches is kept drawing for an agent for 15 s after its last
command (`BROWSER_AGENT_ATTEND_S`) and while a command of its waits for an
answer, then goes to the background as it would with no agent.

**Never an agent's.** Changing the viewport (`Emulation.setDeviceMetricsOverride`,
`Browser.setWindowBounds`) and `Browser.close` are refused with a message
saying whose they are: the size and the browser belong to the people at the
windows.

**A page that crashed.** While a page is `crash` `reopening` or `crashed`
(Browser WebSocket), an `Input.*` command to it on port 9222 is answered with
a CDP error saying the page crashed, most often for want of memory, and
either that it is being reopened in a new tab that takes its place (list the
tabs, select it, try again) or that it was not reopened because pages keep
crashing (free memory, then open the address in a new tab); the next two
scripts in that CDP session are answered as having thrown it, as when a
person has control. The crashed page's own target is closed once its
replacement is open. A crashed page no window shows (an agent's own tab) is
closed.

**Taking control.** After `takeover` from a window's client, until
`handback`:

- On port 9222 a command that changes a page is answered with a CDP error
  whose message tells the agent that the user has control, that reading still
  works, and to wait. The next two scripts in that CDP session are answered
  as having thrown the same message, so a client that retries a refused click
  until it times out (Playwright) reports the message instead.
- On port 8931 a `tools/call` of any tool but the reading ones
  (`browser_snapshot`, `browser_take_screenshot`, `browser_console_messages`,
  `browser_network_requests`, `browser_network_request`, `browser_wait_for`,
  `browser_find`, and `browser_tabs` with `action: "list"`) is answered at
  once with that message as the tool's result, `isError: true`, and is not
  run.
- The window that took control says `held`; every other window says `none`.

The hold ends with `handback`, 30 s after the holder's window lost its last
client (`BROWSER_HOLD_GRACE_S`; a client that comes back keeps it), and 60 s
after the last agent disconnected with none having come back (a hold on
nothing). It is one hold for the whole browser, not one a page. It stops an
agent that plays by the rules: a script run over CDP (`Runtime.evaluate`) is
reading as far as port 9222 can tell, so a CDP client that changes a page
from a script is not stopped there.

## Agents WebSocket

Target `agents`, any path. Text frames, one JSON object each. The Agents
window's view of the machine's coding agents: every session, and the events
of the ones it opens as they happen.

The Agents daemon (`gcd.agents`) is the client of the Agent Client Protocol
(ACP) to each coding agent's adapter, which it starts on its stdio when a
session first needs it, keeps between turns, and stops after 10 minutes with
no turn in progress and no window attached (`GC_AGENTS_IDLE_S`). A
conversation lives in the coding agent's own store (`~/.claude` for Claude
Code), so the harness's own command in a terminal continues the same ones.

| Agent | Title | Adapter | Its plan | Its API key |
|---|---|---|---|---|
| `claude` | Claude Code | `claude-agent-acp`, with `CLAUDE_CODE_EXECUTABLE` naming the image's `claude` | the `CLAUDE_CODE_OAUTH_TOKEN` secret | `ANTHROPIC_API_KEY` |
| `codex` | Codex | `codex-acp`; on a key, told to `authenticate` with `api-key` and run through `gcd/codex-in-memory`, which writes no login | a ChatGPT login, in `~/.codex/auth.json` | `OPENAI_API_KEY` |
| `antigravity` | Antigravity | `agy acp`; on a key, told to `authenticate` with `gemini-api-key` | a Google login, in `~/.gemini/antigravity-cli/antigravity-oauth-token-unified`, or in `antigravity-oauth-token` beside it | `GEMINI_API_KEY` |

- **Installed** is the adapter found on `PATH`. An image without one lists
  the agent with `installed: false`.
- **Environment.** An adapter starts with the daemon's environment, then
  `secrets.env`. When `secrets.env` has changed since it started and no turn
  of its is in progress, it is started again before its next turn: a
  stored secret reaches the next message. So does a change to which keys it
  may use, and to its login.
- **Plan or key.** An agent runs on its API key when the key is stored and
  `agent-keys.json` lets this agent use it (`gc-run allow-keys`), and
  otherwise on its plan. A key it may not use is taken out of its
  environment, under every name its harness reads; other providers' keys
  stay in it. On its key, Claude Code is not given the plan's token. The
  plan's login stays as it is while a key is used. **Signed in** is having
  either.
- **Sessions.** A session's id is `<agent>:<the agent's own id>`. The list
  is each agent's `session/list` merged with the daemon's journals, so a
  session started in a terminal is listed. After an adapter restart a
  session is reattached with `session/resume`, or `session/load` where the
  agent has only that. One turn at a time.
- **Modes.** `auto` is the agent's mode that allows every tool call
  (`bypassPermissions` for Claude Code, `agent-full-access` for Codex): a
  permission the agent asks for anyway is granted by the daemon, with the
  first `allow_once` option. Antigravity has no such mode, so its `auto` is
  the daemon's: it grants every request. `ask` is a mode in which the agent
  asks (`default`; Codex's `workspace-write`); its permission requests go to
  the windows that have the session open, and the session is `needs_input`
  until one answers.
- **Settings.** An agent's ACP session config options (Claude Code: model,
  effort, fast mode, ultracode, mode) are a session's settings, a select's
  groups flattened; an agent with modes and no mode option gets a `mode`
  setting made from its modes. A window sets one with `set`. The agent's own
  mode is the `mode` setting, and the session's `auto` or `ask` follows it:
  `auto` is the allow-everything mode, any other asks. When the agent changes
  mode itself (it leaves plan mode), the session follows. What a person set
  is journaled and set again when an adapter takes the session up again,
  which starts it with the agent's defaults. A new session's settings are
  the agent's `session/options` (asked at most every 5 minutes), in the mode
  an `auto` session gets; what `new` chose is set as the session starts
  (`configOptions` on `session/new`).
- **Commands, context and title.** An agent's slash commands
  (`available_commands_update`), the context used (`usage_update`) and the
  title it gives a session (`session_info_update`) reach the windows that
  have the session open. Its last commands are kept under
  `/var/lib/gc/agents/<agent>/commands.json`, for a new session's box; the
  context used after a turn and the title are journaled. A command runs by
  sending it as the message (`/compact`), as in the agent's own terminal.
- **Images** go with a message when the agent takes them (ACP
  `promptCapabilities.image`): at most 4, PNG, JPEG, GIF or WebP, 5 MB each,
  in base64. They are kept in the session's data file, and a window fetches
  one with `image`.
- **Journal.** For each session the daemon keeps a line a turn and a line a
  step under `/var/lib/gc/agents/` (Files). Streamed text is one `said` (or
  `thought`) step. A session the daemon did not drive has no journal: the
  first read loads it, and the history the agent replays is journaled with
  `via: terminal`, a turn per user message (when each was sent and how long
  it took are not in a replay).
- The daemon refuses with 403 a request with an `Origin` header or a `Host`
  other than `127.0.0.1:7784` or `localhost:7784`, as port 8931 does.

### Signing an agent in

The sandbox's owner signs Codex and Antigravity in from the window. A window
without `X-GC-Owner: 1` is refused with `forbidden`, and is told only that a
login is under way. A login lasts as long as the machine's disk, and whoever
can use the sandbox can use it.

| `login` | Agent | What happens |
|---|---|---|
| `device` | Codex | An adapter of its own is told to `authenticate` with `chat-gpt-device-code`. It gives a link and a one-time code, and waits for the person to finish on that page. |
| `paste` | Antigravity | `agy login --no-browser` runs on a terminal. It prints a link; the code the person brings back (`connect_code`) is typed in. |
| null | Claude Code | None: its plan's token is a secret. |

`connecting` is the login under way: `starting`, `waiting` (`device`: `link`
and `code`), `code` (`paste`: `link`, a code is asked for), `checking`, or
`failed` with an `error` to show. One per agent: a second `connect` takes its
place. After 15 minutes it is given up. A link is passed on only when it is
HTTPS on `auth.openai.com` (Codex) or `accounts.google.com` (Antigravity).
Links, codes and tokens are never logged or journaled, nor in an error.

Server to client:

| Message | Meaning |
|---|---|
| `{"type":"agents","owner":<bool>,"agents":[{"name","title","installed","signed_in","secrets":[…],"auth":Auth}]}` | On connect, and when it changes. `owner`: this window is the owner's. |
| `{"type":"sessions","sessions":[Session…]}` | Every session, newest first. On connect, and on every change. |
| `{"type":"folders","root":<the workspace>,"folders":[<path>…],"more":<int>}` | The folders directly in the workspace (`/workspace`), hidden ones left out, sorted, at most 200, for a new session's folder. On connect, and as the answer to `folders`. |
| `{"type":"started","ref":<the new's ref>,"session":<id>}` | The `new` with that `ref` started this session. |
| `{"type":"history","session","mode","state","turns":[Turn…],"more":<int>,"ask":Ask\|null,"title","settings":Settings}` | Answer to `open`: the last 20 turns in order (those before `before` when it was given), with their steps; `more` is how many earlier turns were not sent; `ask` is an approval still waiting. Opened (not a page of earlier turns), the session is taken up by its agent's adapter, and its settings and commands follow as events. |
| `{"type":"options","agent","options":[Option…]\|null,"commands":[Command…]\|null,"images":<bool>}` | Answer to `options`: what a new session of that agent would have. `null`: the agent did not say. |
| `{"type":"image","session","turn","index","mime","data"}` | Answer to `image`: one image sent with a turn's message, in base64. |
| `{"type":"update","session":<id>,"event":Event}` | One event of a session this socket has open. |
| `{"type":"error","re":<client message type>,"message":<one line>,"code":"conflict"\|"no_secret"\|"not_found"\|"invalid"\|"forbidden"\|"error"}` | A message could not be done. One about signing in also names its `agent`. |

    Auth    = {"using":"api_key"|"plan"|null,"account":<the plan's name>|null,"expired":<bool>,
               "login":"device"|"paste"|null,"provider","key":<its key's name>,"key_allowed":<bool>,
               "connecting":{"state","link","code","error","until":<epoch>}|null}
    Session = {"session","agent","cwd","title","state","mode","turns","updated_at"}
    Turn    = {"turn","via","message","started_at","ended","error","took","images":[{"mime"}],"steps":[Step…]}
    Step    = {"step","kind","title","status","text","input","output","files":[…],
               "diffs":[{"path","old","new"}]|null,"plan":[{"content","status"}]|null,"cut",
               "at":<epoch>|null,"took":<seconds>|null}
    Settings = {"options":[Option…]|null,"commands":[Command…]|null,"usage":Usage|null}
    Option  = {"id","name","description","category","type":"select"|"boolean","value",
               "choices":[{"value","name","description","group"}]}
    Command = {"name","description","hint"}
    Usage   = {"used","size","cost":{"amount","currency"}|null}
    Ask     = {"id","turn","step","title","options":[{"id","name","kind"}]}
    Event   = {"kind":"turn","turn":Turn}                 a turn started (steps empty)
            | {"kind":"step","turn":n,"step":Step}        a step started or changed: replaces that step
            | {"kind":"text","turn":n,"step":k,"append"}  streamed text added to a said or thought step
            | {"kind":"ask","ask":Ask}
            | {"kind":"asked","id"}                       that approval was answered or withdrawn
            | {"kind":"mode","mode"}
            | {"kind":"options","options":[Option…]}      the session's settings changed
            | {"kind":"commands","commands":[Command…]}
            | {"kind":"usage","usage":Usage}              the context used, as the agent says it
            | {"kind":"title","title"}                    the agent named the session
            | {"kind":"end","turn":n,"ended","error","took"}

`state` is `idle`, `working`, `needs_input` or `failed` (the last turn
ended `error`). `via` is `tools` (gc-agent), `window` or `terminal`.
`ended` is `end_turn`, `cancelled`, `refusal`, `max_tokens` or `error`. A
step's `kind` is `said`, `thought`, `plan` or ACP's tool kind (`read`,
`edit`, `execute`, `search`, `fetch`, `think`, `delete`, `move`, `other`);
its `status` is `running`, `ok` or `failed`. `input`, `output` and each side
of a diff are cut at 16384 characters, and `cut` says one was. `diffs` are
an edit's ACP diffs, paths relative to the session's folder. A step seen
live has `at`, when it started, and `took` once it is done (a thought is
done when the next step starts). An option's `category` is ACP's (`model`,
`thought_level`, `mode`, …), or null.

Client to server:

| Message | Meaning |
|---|---|
| `{"type":"open","session":<id>,"before":<turn>}` | Follow the session; answered with `history`. `before` (optional) asks for the page of turns before that one. |
| `{"type":"close","session":<id>}` | Stop following it. |
| `{"type":"new","ref":<string>,"agent","cwd","message","mode":"auto"\|"ask","options":{<id>:<value>},"images":[Image…]}` | Start a session and its first turn; answered with `started` or `error`. `options` (optional) are its settings; a `mode` among them decides `auto` or `ask`. |
| `{"type":"send","session":<id>,"message","images":[Image…]}` | The next turn. With images, the message may be empty. |
| `{"type":"set","session":<id>,"option":<id>,"value"}` | Set one of the session's settings: the model, the effort, the mode… |
| `{"type":"options","agent"}` | Ask what a new session of the agent would have; answered with `options`. |
| `{"type":"image","session":<id>,"turn":n,"index":i}` | Ask for an image sent with a turn's message; answered with `image`. |
| `{"type":"stop","session":<id>}` | Cancel the turn in progress. |
| `{"type":"answer","session":<id>,"id":<ask id>,"option":<option id>}` | Answer an approval. |
| `{"type":"mode","session":<id>,"mode":"auto"\|"ask"}` | Set the session's mode. Switching to `auto` grants an approval still waiting. |
| `{"type":"connect","agent"}` | Sign the agent in (owner). |
| `{"type":"connect_code","agent","code"}` | The code a `paste` login asks for (owner). |
| `{"type":"connect_cancel","agent"}` | Give the login up (owner). |
| `{"type":"disconnect","agent"}` | Sign the agent out of its plan, here and at its provider (owner). `conflict` while it has a turn in progress. |
| `{"type":"folders"}` | Ask again for the workspace's folders; answered with `folders`. |
| `{"type":"activity"}` | A person is typing in the window (Activity). Nothing else is done and nothing is answered. |

Turns a window sends are `via: window`. Unknown types are ignored. The
server pings every 20 s, and closes a client more than 4096 messages behind
with 1013. Largest client message: 16 MiB (its images are in it).

    Image = {"mime":"image/png"|"image/jpeg"|"image/gif"|"image/webp","data":<base64>}

## gc-agent

`/usr/local/bin/gc-agent`, called through the host platform's exec API, as
`gc-run` is. It asks the Agents daemon over loopback (`POST
http://127.0.0.1:7784/v1/<call>` with a JSON object; a refusal is
`{"error":{"code","message"}}` with a 4xx or 5xx status; `GET /v1/working`
is `{"working":<n>}`) and prints one line of JSON on stdout, exit 0.
Errors: one line on stderr, `gc-agent: <message>`, never containing an
environment value, and exit 2 (bad usage, an unknown agent, a folder that
is not one, a turn or step that does not exist), 3 (unknown session), 4 (a
turn in progress), 5 (no secret for the coding agent; the message names
them), 6 (the coding agent is not in this image) or 1 (anything else, the
daemon not running included).

The message is one argument after `--`. It reaches the coding agent as an
ACP prompt: no shell reads it. At most 65536 characters.

`gc-agent list [--agent A] [--cwd DIR] [--state S] [--limit N]`

    {"agents":[{"name","title","installed","signed_in","secrets":[…]}],
     "sessions":[Session…], "more":<int>}

Sessions newest first, at most `N` (default 10, at most 50); `more` is how
many more match.

`gc-agent start [--agent A] [--cwd DIR] -- <message>`

    {"session","agent","cwd","state":"working","turn":1}

`A` defaults to `claude`, `DIR` to `/workspace`. Mode `auto`, `via: tools`.

`gc-agent send --session ID -- <message>`

    {"session","agent","cwd","state":"working","turn":<n>}

`gc-agent wait --session ID --timeout S`

    TurnResult + {"timed_out":<bool>}

    TurnResult = {"session","agent","cwd","state","mode","turn","via",
                  "reply":<at most 4096 chars>|null,"reply_chars":<int>|null,
                  "doing":<the step in progress>|null,"did":Did,"took":<s>,
                  "ended":…|null,"error":<one line>|null}
    Did = {"steps","kinds":{<kind>:<n>},"failed":<failed execute steps>,
           "changed":[<at most 3 files>],"changed_more":<int>}

The latest turn's result, when the session's state leaves `working` (so also
on `needs_input`) or after `S` seconds; at once when no turn is in progress.
A session with no turn: `turn` 0, `reply` null. `reply` is the turn's last
`said` step; `reply_chars` over 4096 means it was cut. `doing` is set only
while working.

`gc-agent stop --session ID`

    TurnResult + {"stopped":<bool>}

`stopped` is false when no turn was in progress. The agent is asked to
cancel; a turn it has not ended after 10 s is ended here.

`gc-agent read --session ID [--turn N] [--steps] [--step K] [--search T] [--offset N] [--limit N]`

One of five shapes. Each list is cut to its bound whatever `--limit` asks;
`offset` is 0-based; a line is cut at 2000 characters (with `…`).

    session  {"level":"session",…Session,"total","offset","turns":[{"turn","via",
              "message":<first line, 160>,"reply":<first line, 160>|null,"did","ended","took"}]}
              the last 10 turns in order; offset counts back from the newest
    turn     {"level":"turn","session","turn","via","ended","error","took","did",
              "message":{"lines":[≤20],"total"},"reply":{"lines":[≤200],"total","offset"}}
    steps    {"level":"steps","session","turn","total","offset",
              "steps":[{"step","kind","title":<one line, 120>,"status","note"}]}     50 at most
    step     {"level":"step","session","turn","step","kind","title","status","files",
              "lines":[≤200],"total","offset"}
              the input, a line "--- output ---", the output (an edit's diffs after it);
              a said, thought or plan step's text; step 0 is the turn's message (kind "message")
    search   {"level":"search","session","turn":<n>|null,"query","more",
              "matches":[{"turn","step","kind","title","status","note"}]}         20 at most

`note` is `exit <n>` for a command that exited non-zero, `failed` or
`interrupted` for another failed step. `search` matches titles, inputs,
outputs and messages, without regard to case.

## gc-run

`/usr/local/bin/gc-run`, called through the host platform's exec API. Each
call prints one line of JSON on stdout and exits 0 (`tail` prints raw bytes).
Errors: a message on stderr, never containing an environment value, and exit
2 (bad usage), 3 (unknown run id; `wait`, `tail`, `kill`) or 1 (anything else).

Run ids: 1 to 128 characters of `A-Z a-z 0-9 . _ -`, starting with a letter
or digit.

`gc-run start --id <id> [--cwd DIR] [--hold] [--env K=V ...] -- <command string>`

    {"id":"<id>","pid":<int|null>,"started":true|false}

Starts `bash -lc "<command string>"` detached, as the leader of its own session
and process group, in `DIR` (default `/workspace`), with stdout and stderr
appended to the run's log. Its environment is the caller's, then
`secrets.env`, then each `--env` pair, then `GC_RUN_ID=<id>`. An id that
already exists is not started again: `started` is false and `pid` is the
existing run's. `pid` is null only if the command could not be started (the
run then exits 127).

`gc-run status`

    {"now":<epoch s>,"last_activity":<epoch s|null>,
     "runs":[{"id":"<id>","state":"running"|"exited","exit_code":<int|null>,
              "hold":<bool>,"started_at":<epoch s>,"ended_at":<epoch s, to the ms|null>}],
     "ports":[<int>],
     "daemons":{"terminal":<bool>,"browser":<bool>,"editor":<bool>,"agents":<bool>,"docker":<bool>},
     "agents":{"working":<int>}}

`runs` is ordered by `started_at`, then id. `exit_code` is the command's exit
status, or 128 + the signal number when a signal ended it. A run whose
processes are gone without a recorded exit (the machine was killed) is
`exited` with `exit_code` and `ended_at` null. Runs that ended more than 7
days ago are deleted by this call. `ports` lists, ascending, the TCP ports
with a listener on any address, without 22, 2280, 2281, 2375, 2376, 7780 to
7784, 8931, 9222, 22220, Chromium's debugging port, the Playwright MCP
process's own port, and sockets held by `dockerd`, `containerd` or `sshd`. `daemons` is as in `/__gc/health`.
`agents.working` is the number of coding-agent sessions with a turn in
progress, asked of the Agents daemon with a half-second timeout: 0 when it
does not answer. A session waiting for a person's approval (`needs_input`)
is not counted.

`gc-run wait --id <id> --timeout <seconds>`

    {"id":"<id>","exit_code":<int|null>,"timed_out":true|false}

Returns when the run has exited or after `<seconds>` (a decimal number).
`timed_out` true means it is still running.

`gc-run tail --id <id> [--bytes N | --lines N]`

The last `N` bytes (default 16384) or last `N` lines of the log, raw, on
stdout.

`gc-run kill --id <id>`

    {"id":"<id>","killed":true|false}

SIGTERM to the run's process group, SIGKILL after 5 s if it is still running.
`killed` is false when the run was not running.

`gc-run sync-secrets`

    {"names":["<NAME>", …]}

Rewrites `secrets.env` from this call's own environment: one line per
variable named `gcs_<backend>_<owner>__<NAME>` (`<backend>` and `<owner>` are
`[a-z0-9]+`, and further `_[a-z0-9]+` words before the `__` are accepted;
`<NAME>` is everything after the first `__` and must be a valid shell variable
name, or it is skipped). Names no longer in the environment
are removed. When two variables give the same `<NAME>`, the one that sorts
first wins. `names` is sorted.

`gc-run allow-keys [<agent>:<NAME> …]`

    {"allowed":{"<agent>":["<NAME>", …]}}

Rewrites `agent-keys.json`: the API keys each coding agent may run on, in
place of what it held. With no pair, none. The host platform calls it with
the sandbox's own setting when the setting changes and when the machine is
created or started. An image without the command exits 2.

## Secrets

`/var/lib/gc/secrets.env` (mode 0600) holds lines `export NAME='placeholder'`.
It reaches processes this way:

- Every login shell sources it through `/etc/profile.d/gc-secrets.sh`:
  terminal sessions, and interactive shells in the editor.
- An interactive bash that is already open reads it again before each command
  and at each prompt (`/etc/bash.bashrc`), and applies it when it has changed:
  it exports the names in it and unsets the names it took from it that are
  gone. So a secret stored, changed or removed reaches an open terminal at its
  next command. It parses the lines `sync-secrets` writes and runs nothing
  from the file. A variable someone exported by hand under a secret's name
  stays until the file next changes. A command typed at a prompt always asks;
  a loop asks once and then at most once a second, so it is not slowed, and
  it has a new secret within about a second. The check costs about 10
  microseconds a command typed at the prompt, most of it what bash charges
  for any `DEBUG` trap; scripts and runs pay nothing. A program that is already
  running keeps the environment it started with, and so does any other
  shell (`sh`, `zsh`): they get the file when they start. A shell inside a
  run does none of this. The check uses bash's `DEBUG` trap and
  `PROMPT_COMMAND`: a shell whose own startup files replace them goes back
  to reading the file only when it starts.
- `gc-run start` reads it for the run it starts.
- The editor process reads it when it starts.
- gc-init writes it at boot from its own environment when that holds any
  `gcs_*__*` variable.

A process already running does not see a later change.

Which API keys a coding agent may use governs the Agents window and
`gc-agent` alone: a shell and a run have every secret, and a `codex` typed
there uses what its own rules say.

## Files

    /var/lib/gc/
      activity             epoch second of the last activity, one line
      secrets.env          see Secrets
      agent-keys.json      {"<agent>":["<NAME>", …]}, the API keys each coding agent may run on; no file: none
      runs/<id>/command    the command string
      runs/<id>/meta.json  {"id","command","cwd","hold","env":[names],"started_at",
                            "supervisor_pid","supervisor_start","pid","pid_start"}
      runs/<id>/log        stdout and stderr, in the order written
      runs/<id>/pid        pid of the run's process group leader
      runs/<id>/exit       the exit code, written when the run ends
      browser/shared/      Chromium's user-data-dir
      agents/<agent>/<session>.jsonl  the Agents daemon's journal of a session (Agents WebSocket)
      agents/<agent>/<session>.data   what its steps said, took and gave, and its images, which the journal points into
      agents/<agent>/commands.json    the agent's slash commands, as it last named them
    /var/log/gc/<name>.log init, dockerd, router, terminal, browser, agents, editor
    /workspace             default working directory of shells, runs and the editor

## Changes from v1

- One port and a target header replace v1's three published ports and
  host-label routing. The daemons listen on loopback only.
- Sessions and windows are named by `s` (default `1`), not `session`
  (required). `token` is gone.
- Terminal: the first frame is always the scrollback, also when it is empty.
  Output frames are 256 KiB at most, and a client more than 4 MiB behind is
  closed with 1013 (v1 sent to clients one after another: a stuck one held up
  the rest).
- Browser: `agent`, `takeover` and `handback` are this protocol's own
  (Agents in the browser), not v1's; `agent` and `pointer` go to `v=2`
  clients only. `canGoBack` is false on a window's first page
  (in v1 it depended on timing), and both flags are read again when Chromium
  cannot answer right after a navigation (v1 sent false for both). A client
  that asks for `v=2` gets binary frames and what v1 had no message for
  (`hello`, `cursor`, `dialog`, `menu`, `download`, `file`, `upload`,
  `nav`'s `loading`; `visible`, `stop`, `insert`, `compose`, `files`,
  `mouse` `leave`, `mods`, a `key` with its `code` and `text`). A client that does not is served as before.
- Not ported: the audio, env-file and Claude bridge endpoints, the injected
  `sandbox-client.js`, `/__gc/port/<n>/` sibling routing, and the removal of
  `X-Frame-Options` and `frame-ancestors` from app responses.
