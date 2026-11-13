# Pulling from a server

When someone published straight to the server and the repository is behind,
bring it back instead of copying code from the portal:

```sh
fluigctl pull process <processId> --server <servidor> --dry-run
fluigctl pull dataset <nome> --server <servidor> --dry-run
fluigctl pull diagram <processId> --server <servidor> --dry-run
fluigctl pull form forms/formFoo --server <servidor> --dry-run
fluigctl pull widget <code> --server <servidor> --dry-run
fluigctl pull event [<eventId>] --server <servidor> --dry-run
fluigctl pull mechanism [<id>] --server <servidor> --dry-run
```

`pull process` writes each event of the published definition to
`workflow/scripts/<prefixo>.<evento>.js`, with the same prefix as `push process`.
`pull dataset` writes to the existing `datasets/**/<nome>.js`, or
`datasets/<nome>.js`; factory datasets (`BUILTIN`) and two local files with the
name are refused (exit 6). `pull diagram` converts the published definition back
into `workflow/diagrams/<id>.process`, covering states, assignments, gateways,
events, subprocesses, extended properties, form fields, attachment rules,
graphical components, lanes, flows and bends, drawn with the Studio look
(annotations and subprocesses still show without colour). It refuses (exit 6) a definition
carrying data the `.process` cannot represent — an error event bound to a state
that does not exist, or a terminal end event with `notifyAuthorityDelay=true`.
That refusal is deliberate: Studio would silently drop the event or write
`false`, so publishing after a pull would change the process.

`pull event` and `pull mechanism` write the files `push event` and
`push mechanism` read; without an id they bring every one the server has. The
name and description of a mechanism stay on the server, so the push preserves
them from there.

`pull widget` needs the Fluiggers helper widget installed on the server, because
Fluig has no route to download an installed widget. Without it the command
refuses with exit 3 and points at `--instalar-helper`, which **publishes that
helper on the client's server** — third-party code, and a write. Ask the human
before using it; it does not work with `--dry-run`, by design. The pulled tree
drops nothing silently: entries with no place in the folder are listed, and a
widget with Java comes back with its classes in `src/main/java`, which the push
will then refuse — that pair does not round-trip, and Studio is the way back.

`pull layout` does not exist: Fluig exposes no route to list or download
layouts. The helper queries `WHERE APPLICATION_TYPE = 'widget'`, and layouts,
though in the same table, are out of its reach.

A local file that differs from the server is never replaced silently: without
`--overwrite` nothing is written and it exits 6 listing the files. Show the human
the difference before adding `--overwrite` — the local one may be unpublished
work.
