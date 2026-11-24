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
- **Never swap the group.** When `push diagram` refuses because a group used by
  the diagram does not exist, the answer is to create that group (with the
  human's go-ahead). Never point the task at another group, at `admin` or at
  the requester.
- **Versions.** `process versions` shows which version runs and which ones were
  left in edition by a failed release. The Fluig has no operation to discard
  one; `process release` releases the newest one in edition.
