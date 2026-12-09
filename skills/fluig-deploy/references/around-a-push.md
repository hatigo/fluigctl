# Around a push: diff, compare, back up, read the log, find the users

```sh
fluigctl diff [arquivo|pasta...] --server <servidor> [--patch] [--json]
fluigctl compare --from <origem> --to <destino> [--only datasets,eventos,mecanismos,processos] [--show datasets:dsFoo]
fluigctl pull all --server <servidor> --into <pasta nova fora do git> [--dry-run]
fluigctl logs --server <servidor> [--lines N] [--grep texto] [--level ERROR] [--since 10m] [--follow]
fluigctl usages <dataset | código de sentença | mecanismo | processo> [--indireto] [--so-codigo]
```

- **`diff`** compares the local files with what is published on one server:
  datasets, global events, mechanisms, forms (attachments and events) and process
  scripts. Each file is `igual`, `diferente`, `so-local` (the push would need
  `--create`, or, for a process script, `push diagram`), `so-servidor` or `erro`
  (not read: never "equal"; the command exits 7). With no path, or a whole type
  folder, it also lists what exists only on the server (not whole processes).
  `--patch` prints the line diff (`-` server, `+` local), which can contain
  sensitive data. It only reads, production included. Run it before pushing over a
  server you have not touched in this session: a `diferente` you did not cause is
  someone else's change, and a push would overwrite it — ask the human first.
- **`compare`** says what differs between two servers (datasets, global events,
  mechanisms and, with `--only processos`, process scripts): what is only at the
  origin is what is missing at the destination. It only reads, production included.
  Run it before promoting from homologation to production, and read "ilegível"
  items as "not compared", never as equal.
- **`pull all`** is the backup to take before changing a client's server. The folder
  must be new or empty and **outside a git repository** (server code often has a
  password written in it): the command lists the files that look like that, by
  name only. Never copy a backup folder into the repository, and never print the
  values it points at.
- **`logs`** reads the end of the server's `server.log` through the dataset
  `dsFluigctlLog`, to see what your `log.info`/`log.error` wrote after a test.
  Both `dsFluigctlLog` and `dsFluigctlSql` (`fluigctl sql install`) restrict
  access to active Fluig administrators (`colleague.adminUser = true`) or
  members of the `fluigctl` group, and are installed only when the human asked
  (never on a production server from a session — the install asks for a typed
  password).
- **`usages`** finds where something is used in the local repository before you
  change it. `getDataset(variavel)` calls cannot be resolved, so "no use found" is
  not proof that nobody uses it; the command lists those calls.
