# Dataset administration and the job scheduler

What the Datasets screen and the Task Scheduler of the Fluig panel do, from
the terminal. Reads take `--json`; writes take `--dry-run`.

```sh
fluigctl dataset ls --server <servidor> [--search texto] [--type custom|generated|builtin] [--json]
fluigctl dataset structure <id> --server <servidor> [--allow-run] [--json]
fluigctl dataset info <id> --server <servidor> [--json]
fluigctl dataset history <id> --server <servidor> [--limit 3] [--version N] [--source] [--json]
fluigctl dataset draft-check <id> --server <servidor> [--json]
fluigctl dataset restore <id> --version N --server <servidor> [--discard-draft] [--dry-run]
fluigctl dataset enable|disable|delete <id> --server <servidor> [--dry-run]
fluigctl dataset sync|sync-enable <id> --server <servidor> [--dry-run] [--json]
fluigctl dataset sync-disable|sync-reset <id> --server <servidor> --clear-cache [--dry-run] [--json]
fluigctl job reschedule [jobId] --dataset <id> --cron "<Quartz>" --server <servidor> [--description D] [--dry-run] [--json]
fluigctl job ls --server <servidor> [--dataset <id>] [--json]
fluigctl job run <jobId> | --dataset <id> --server <servidor> [--dry-run]
fluigctl job add --dataset <id> --cron "<Quartz>" --server <servidor> [--description D] [--dry-run]
fluigctl job delete <jobId> | --dataset <id> --server <servidor> [--dry-run]
```

- **Columns before a query:** `dataset structure` gives the columns and types
  without running the dataset. For a CUSTOM dataset without `defineStructure`
  it refuses (exit 6): the server may run `createDataset` to answer. Do not
  pass `--allow-run` unless you know the dataset only reads.
- **"Is it scheduled?" is `dataset info`.** Scheduled means two things:
  "Sincronizar com o servidor" (`serverOffline`) on in the dataset AND a
  sync job (type 23) in the scheduler. `info` shows both and warns when one is
  missing. Use `dataset sync-enable` to enable caching and `job add` for the first schedule.
- Use `job reschedule` to change the schedule. It verifies the new job before removing the old one.
  Both can run briefly. Check `job ls` before retrying a failed change.
- Use `job delete` to stop scheduling and keep cached data. Both `sync-reset` and `sync-disable` erase cached data.
  Use `dataset sync` to request a run now.
- **Job ids have spaces** (`"datasetId:dsXThu Oct 29 15:58:15 BOT 2026"`):
  quote them, or use `--dataset <id>` when the dataset has one job. The job
  type the server needs comes from the listing; never guess it.
- **Cron is Quartz**, 6 or 7 fields, with `?` in day-of-month or day-of-week:
  `"0 00 02 1/1 * ? *"` is 02:00 every day.
- **History is immutable and carries the whole source.** `history` shows who,
  when and size; `--source` prints the code. A secret that was ever in a
  dataset is still readable there: never put one in, and tell the human if
  you find one.
- **Rolling back is `dataset restore`, not a push of old code.** It keeps the
  current version in the history, saves a local copy first and checks the
  result. It refuses when there is an unpublished draft (someone editing in
  the screen); `--discard-draft` is the human's call.
- **Drafts.** `push dataset` warns (stderr, `aviso:`) when the dataset has an
  unpublished draft: someone publishing it later undoes your push. Stop and
  tell the human before pushing over it.
- **`disable` is reversible, `delete` is not.** Delete only CUSTOM datasets
  (GENERATED and BUILTIN are refused with exit 2), only when the human asked
  for deletion. It saves a copy of the code and lists sync jobs left orphaned:
  delete those with `job delete` too.
- Every write here changes the server: ask the human first, even on a
  disposable server. Production goes through the same guard as pushes.
- **In production, scheduling and deleting a job are proposals.** An agent's
  `job add` or `job delete` there is refused with exit 5 and the exact
  command to propose:
  `fluigctl propose job add --dataset <id> --cron "<Quartz>" --server <prod> [--description D] [--motivo "..."]`
  or `fluigctl propose job delete <jobId> | --dataset <id> --server <prod>`
  (MCP `fluig_propose` with `acao: job_add` and `dataset`, `cron`,
  `descricao`, or `acao: job_delete` and `jobId` or `dataset`). Then call
  `fluig_approve` with the id: the card shows what `--dry-run` shows and,
  for `job add`, warns when the dataset already has a sync job (approving
  would duplicate it) or has "Sincronizar com o servidor" off. `job run` and
  the `dataset restore|enable|disable|delete` writes have no `propose` form:
  in production the human runs them.
