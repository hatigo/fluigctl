# Testing a process: requests

After publishing a process, run it. The push only proves the server accepted
the files; script errors show only when a request moves.

```sh
fluigctl request start <processId> --server <servidor> --field campo=valor... --comment "teste"
fluigctl request move <n> --to <estado> --server <servidor> [--field campo=valor]... --wait
fluigctl request show <n> --server <servidor> [--form]
fluigctl request cancel <n> --server <servidor> --comment "<motivo>"
fluigctl request start <processId> --server <servidor> --to <estado> [--assignee X] ...   # open straight into a step
fluigctl request start <processId> --server <servidor> --no-send ...                     # create and stay on the start step
fluigctl request clone <n> --server <servidor> [--to <estado>] [--assignee X] [--field campo=valor]... --dry-run
```

- **Clone a real case** instead of filling the form by hand: `request clone`
  copies the form (parent-child rows included, system fields dropped) into a new
  request of the same process, at the original's current step (or `--to`), with
  the assignee it had there (or `--assignee`: login, code, `Pool:Group:x`,
  `Pool:Role:x`). It warns about fields the server did not keep. Cancel it when
  done.
- **"Usuário destino não foi informado!" / "Papel selecionado não encontrado"**:
  the step's assignment mechanism returned nobody valid on this server (custom
  mechanism with different code, or a role/group that exists only in
  production). The error names the mechanism; check it with `pull mechanism` /
  `compare`, or pass `--assignee` with the pool it should return.

- **Ask the human before the first write** (start, move, cancel). On a test
  server, one go-ahead covers the test run. Never on production without the
  human at the terminal.
- **Read failures in `request show`.** A failed service task writes its message
  into the task observation. Fix the script, publish, and open a **new** request:
  a request keeps the scripts of the version it was opened on.
- **Exercise every path:** the error path of each service task (make it fail on
  purpose, then move the handling task back), each gateway branch, and every
  loop until it ends.
- **E-mails are real.** Service tasks that send notifications send them on a
  test server too. Say so before running.
- **Clean up:** cancel the test requests left open on old versions.
