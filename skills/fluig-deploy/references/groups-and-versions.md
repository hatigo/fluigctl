# Groups, users, roles, substitutes and process versions

What used to need the Fluig admin panel. The user registered for the server
must be a Fluig administrator.

```sh
fluigctl group ls --server <servidor>
fluigctl group show <grupo> --server <servidor>        # member ids (matrícula)
fluigctl group users <grupo> --server <servidor>       # members with login and name
fluigctl group add <grupo> --server <servidor> [--description D] [--dry-run]
fluigctl group add-member|remove-member <grupo> <login> --server <servidor> [--dry-run]
fluigctl group update <grupo> --description D --server <servidor> [--dry-run]
fluigctl group delete <grupo> --server <servidor> [--dry-run]

fluigctl role ls --server <servidor> [--search texto]
fluigctl role show <papel> --server <servidor>         # exit 6 if it does not exist, with similar codes
fluigctl role create <papel> --server <servidor> [--description D] [--dry-run]
fluigctl role update <papel> --description D | role delete <papel> --server <servidor> [--dry-run]
fluigctl role add-user|remove-user <papel> <login> --server <servidor> [--dry-run]

fluigctl user ls --server <servidor> [--search <name prefix>] [--role <papel>] [--inactive]
fluigctl user show|groups|roles <login> --server <servidor>
fluigctl user add-role|remove-role <login> <papel> --server <servidor> [--dry-run]
fluigctl user add-group|remove-group <login> <grupo> --server <servidor> [--dry-run]
fluigctl user create <login> --email E --first-name N --last-name S --server <servidor> [--dry-run]
fluigctl user update <login> [--email E] [--first-name N] [--last-name S] [--full-name F] [--set-password] --server <servidor>
fluigctl user activate|deactivate <login> --server <servidor> [--dry-run]

fluigctl replacement ls --server <servidor> [--user <titular>] [--replaced-by <substituto>]
fluigctl replacement show <login> --server <servidor>
fluigctl replacement set <titular> <substituto> --end AAAA-MM-DD [--start AAAA-MM-DD] [--ged] --server <servidor> [--dry-run]
fluigctl replacement remove <titular> <substituto> --server <servidor> [--dry-run]

fluigctl process versions <processId> --server <servidor>
fluigctl process release <processId> --server <servidor> [--dry-run]
fluigctl process states <processId> --server <servidor> [--version N] [--json]
fluigctl process withdraw <processId> --version N --server <servidor> [--dry-run]
fluigctl process delete-version <processId> --version N --server <servidor> [--dry-run]
fluigctl process open-requests [<processId>] --server <servidor> [--lista]
fluigctl process convert-requests <processId> --from N --to M --server <servidor> [--requests 1,2 | --all] [--map 66=29] [--dry-run]
```

- **A role or group missing on one server.** A mechanism or a `Pool:Role:x`
  that works in production and leaves tasks without anyone in homolog usually
  points at a role that only production has. `role show <papel> --server <hml>`
  answers with exit 6 and the similar codes. Creating it is a write: ask.
- **Already as asked is not an error.** Adding someone who is already there,
  removing who is not, deleting what does not exist: "nada foi feito", exit 0.
- **Passwords.** A new user's password comes only from
  `FLUIGCTL_NEW_USER_PASSWORD`, set by the human. Never put a password in an
  argument and never invent one.
- **Substitutes** are a pair (titular, substituto). `set` creates it or changes
  only what you pass. A substitution limited to some processes is refused (the
  SOAP that writes cannot keep that list); that one is for the Fluig screen.
- There is no user deletion in Fluig; `deactivate` blocks the user.

- **Writes change the server.** Creating or deleting a group or role, adding
  or removing a member, changing a user or a substitute and releasing a version
  are server changes. Ask the human before each one, even
  on a disposable server. Production goes through the same guard as pushes.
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
