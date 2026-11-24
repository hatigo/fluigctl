# Groups and process versions

What used to need the Fluig admin panel:

```sh
fluigctl group ls --server <servidor>
fluigctl group show <grupo> --server <servidor>
fluigctl group add <grupo> --server <servidor> [--description D] [--dry-run]
fluigctl group add-member <grupo> <login> --server <servidor> [--dry-run]
fluigctl process versions <processId> --server <servidor>
fluigctl process release <processId> --server <servidor> [--dry-run]
fluigctl process states <processId> --server <servidor> [--version N] [--json]
fluigctl process withdraw <processId> --version N --server <servidor> [--dry-run]
fluigctl process delete-version <processId> --version N --server <servidor> [--dry-run]
fluigctl process open-requests [<processId>] --server <servidor> [--lista]
fluigctl process convert-requests <processId> --from N --to M --server <servidor> [--requests 1,2 | --all] [--map 66=29] [--dry-run]
```

- **Writes change the server.** Creating a group, adding a member, releasing,
  withdrawing or deleting a version and converting requests are server
  changes. Ask the human before each one, even on a disposable server.
  Production goes through the same guard as pushes; an agent proposes there.
- **Never swap the group.** When `push diagram` refuses because a group used by
  the diagram does not exist, the answer is to create that group (with the
  human's go-ahead). Never point the task at another group, at `admin` or at
  the requester.
- **Versions.** `process versions` shows which version runs and which ones were
  left in edition by a failed release. `process release` releases the newest one
  in edition. `process withdraw` takes a released version off the air (the way
  to undo a bad publish). `process delete-version` deletes a version that is not
  released, not the only one and has no open request; it refuses the others
  before sending anything (deleting the only version deletes the whole process).
- **What a version does.** `process states` lists each step with its sequence,
  type, deadline and who receives it: the attribution mechanism and its
  configuration (group, role, form field, previous executor). A step marked
  `[CUSTOMIZADO: id]` is decided by code; when it returns nobody the step stalls.
  Read the mechanism with `fluigctl pull mechanism <id> --server <servidor>`.
- **Converting requests is destructive.** It finishes the open tasks and creates
  new ones in the target step; a wrong mapping loses work in progress, with no
  undo. Run it first without `--requests`/`--all` (or with `--dry-run`): it shows,
  per occupied step, where it goes (the same sequence in the target version;
  `--map origem=destino` fills or overrides) and refuses with exit 6 when an
  occupied step has no target. Read the warnings (name, type or attribution that
  changes), show the plan to the human and convert only what they approved. It
  converts one request at a time, re-reads each one and stops at the first that
  fails.
