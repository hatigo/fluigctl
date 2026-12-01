# Pushing

Always dry-run first against a server you have not pushed to in this session.
It resolves the target and prints it without sending anything.

```sh
fluigctl push dataset datasets/dsFoo.js --server <servidor> --dry-run
fluigctl push dataset datasets/dsFoo.js --server <servidor>
```

A dataset that does not exist on the server is refused; add `--create` and
`--description` only when creating one is actually intended.

Before it sends anything, `push dataset`, `event`, `mechanism`, `process`, `diagram`
and `form` run `fluigctl lint` on the files they are about to publish and print the
findings on stderr, errors first. That is a warning, never a block: read it, fix
what is an error (a test switch left on, `disabled`, ES5 syntax, a `const` in a
loop) and push again. `--no-lint` turns it off, and only the human decides that.

Forms **must** state what happens to the version — there is no default:

```sh
fluigctl push form forms/formFoo --server <servidor> --keep-version   # overwrite in place
fluigctl push form forms/formFoo --server <servidor> --new-version    # next version, previous stays readable
```

**A new field needs a new version.** Each field is a column in the form's
database table, and Fluig refuses a new field with `--keep-version` ("O
formulário possui alterações na estrutura e precisa ter a versão alterada").
Without a new field (layout, events, a new option in an existing select or
radio), keep the version. The push compares the local HTML with the published
form, so the dry-run already refuses `--keep-version` with a new field and names
it; `--new-version` prints the new fields.

The target form is resolved by `--document-id`, then the folder's numeric
prefix, then the Fluig Studio `.metadata` in the folder (the documentId of each
past export, checked against the server), then the folder name. The folder name
lies — `forms/formReembolso` is document 902 on the Cetenco HML, and the form
named `formReembolso` (676) is a different one. Read every `aviso:` line of the
dry-run, and if the target is not the form the process uses, stop and pass
`--document-id`.

An update keeps the server's form name and descriptor field; the dry-run prints
both. Change them only on purpose, with `--description` / `--description-field`.

A dataset update keeps the server's description, saves the previous code under
`~/.local/state/fluigctl/backups/` and checks afterwards that the server returns
the local code (exit 7 if not). The dry-run says when the server already has it.

After publishing a dataset, run it once on the same server. A script error
(a helper that was not copied into the file, for instance) is invisible to the
push and only shows when the dataset runs:

```sh
fluigctl dataset run dsFoo --server <servidor> --where CAMPO=valor [--fields a,b] [--json]
```

It only reads. Empty content means the dataset does not exist, its script
threw, or the query names a column the dataset does not have; the command tells
which one, and lists the columns.

A new form starts from `form new`, which writes the folder the way Studio does
(style guide, `<form name="form">`, one panel with the fields, and
`events/validateForm.js` for the fields marked `!`). Select and radio carry
their options in the type:

```sh
fluigctl form new formNovo --title "Pedido" --field "pedido!:text:Pedido" \
  --field "valor!:number:Valor" \
  --field "decisao!:radio(aprovado=Aprovar|reprovado=Reprovar):Decisão"
```

The preview reads the Style Guide from a local cache and serves it without
contacting the server on open, with reload on save. Bootstrap is validated
against `fluig-localdev`: each asset is resolved through an ordered candidate
list (there the main CSS came from the `-flat` path,
`/style-guide/css/fluig-style-guide-flat.min.css`, 626925 bytes) and 182 files
were cached. CSS-referenced assets missing on the server are recorded as ignored
without aborting the bootstrap. A browserless offline demonstration was run
against that real cache (open, reload on save, reuse on reopen, close) without
contacting the server.

```sh
fluigctl form bootstrap --server <servidor>
fluigctl form open forms/formNovo --server <servidor>
fluigctl form close forms/formNovo
```

`form bootstrap` downloads the CSS, jQuery and `fluig-style-guide.min.js` (plus
what the CSS references) into `~/.local/state/fluigctl/form/styleguide`. Once the
cache exists, `form open` runs the form in an isolated loopback iframe and
serves the assets from the cache, without contacting the server; without the
cache it refuses and tells you to run the bootstrap, instead of downloading on
every open.

`form open` also accepts `--modo ADD|MOD|VIEW` (default ADD), `--atividade <n>`
(default 0) and `--usuario <login>` (default `preview`). Those values form a
SIMULATED context injected before the form's own scripts. The frame gains the
API forms expect: `getValue`/`setValue` (and `form.getValue`/`setValue`),
`form.getFormMode`, `form.getChildrenIndexes`, `getAtividade`/`getMode`/
`getUser`, plus `wdkAddChild`/`fnWdkRemoveChild` for parent-child tables (`___N`
suffix, hidden template row). FLUIGC components use the
`__fluigPreview.calendar`/`__fluigPreview.select` bridge, which calls the real
`FLUIGC` loaded from the cached `fluig-style-guide.min.js`. With `--server
<alias>`, the form's `DatasetFactory.getDataset(...)` reaches the real server
through the control bridge: the frame sends the request over the control port,
the local process queries the dataset REST route and returns columns/values —
the frame gets no cookie and makes no network calls. Without `--server` the call
returns an explicit error and no fabricated data. Server events
(`displayFields`/`enableFields`/`validateForm`) are still NOT executed, and
server-dependent FLUIGC components degrade. Datasets are not cached and a query
may have server side effects, so prefer read-only datasets. None of this was
exercised in a real browser.

`persistenceType` and the parent folder cannot be changed after the form is
created. Without flags, `push form --create` takes the folder where all of the
server's forms are (it refuses when they are in more than one and lists them),
the dataset `ds<nome>` and the persistence `list` (a table in the database), and
prints what it took. Read it in the dry-run. **Never create a form with
`--persistence-type form`**: it has no table (`COD_LISTA 0`), so queries by
`documentid` and `tablename` are ignored and return every request's rows (a real
production incident). The command refuses `form` unless `--sem-tabela` is given;
do not add that flag on your own. After a real `--create` it reads the new
document's `metaListId` and fails if it is 0. `fluigctl form check --server <nome>`
(read-only) lists the forms already created without a table:

```sh
fluigctl push form forms/formNovo --server <servidor> --create --dry-run
fluigctl push form forms/formNovo --server <servidor> --create \
  [--parent-id <pasta>] [--dataset-name dsformNovo]
```

A new process links to it by name: `fluigctl diagram new <processId> --name
"<nome>" --form formNovo`; `push diagram --create` resolves the name to the
form's documentId on the target server.

### New feature in production (proposal with creation flags)

An agent never pushes to production; it proposes, and the human approves in the
`fluig_approve` dialog (an Approve/Decline card; Decline returns `recusada`:
ask in the chat what to change before proposing again). That includes creating artifacts that do not exist on
the server yet: `fluigctl propose push` accepts the same creation and version
flags as the direct push, stores them in the proposal, shows them in
`fluigctl proposals show` and in the dialog ("CRIAR formulário formX na pasta
1297906, dataset dsformX, persistência list"), and the approval simulates with
`--dry-run` and then runs exactly that:

```sh
# one proposal per artifact (flags apply to the single path)
fluigctl propose push dataset datasets/dsFoo.js --server <prod> --create --description "Foo"
fluigctl propose push form forms/formFoo --server <prod> --create --parent-id 1297906 [--dataset-name dsformFoo]
fluigctl propose push mechanism mechanisms/mecFoo.js --server <prod> --create --name "Foo"
fluigctl propose push diagram workflow/diagrams/Foo.process --server <prod> --create
# an existing form: version and documentId
fluigctl propose push form forms/formFoo --server <prod> [--document-id 902] --keep-version|--new-version

# or the whole feature in one proposal: each flag applies to the path right before it,
# and the approval runs dataset -> form -> diagram (the diagram finds the form by name)
fluigctl propose push datasets/dsFoo.js --create --description "Foo" \
  forms/formFoo --create --parent-id 1297906 \
  workflow/diagrams/Foo.process --create --server <prod> --motivo "..."
```

Then call `fluig_approve` with the id. The MCP tool `fluig_propose` takes the
same options as fields: `criar`, `pastaPai`, `nomeDataset`, `persistencia`,
`semTabela`, `documentId`, `versao` (`manter`|`nova`), `descricao`, `nome`; with
several `alvos`, put them in `opcoesPorAlvo` keyed by the path. The safety rules
of the direct push hold: `--persistence-type form` is refused without
`--sem-tabela` (do not add it on your own), `--keep-version`/`--new-version` and
`--document-id` do not combine with `--create`, `--parent-id`, `--dataset-name`,
`--persistence-type` and `--sem-tabela` need `--create`, and after a real form
creation the `metaListId` is checked (0 fails the proposal). Without version
flags, an existing form's version is decided by the simulation (a new field
means a new version). A new form proposed without `--create` shows in the
simulation that it has to be proposed again with `--create`. The diagram's
simulation converts offline: whether the process already exists and whether its
form is on the server is only checked at execution. Changing a proposed file
afterwards still makes the approval refuse: propose again.

### Form records to production (copy proposal)

Form records (cards: catalogs, parameter tables) are data, not files, so they do
not go by `push`. Create or fix them on a non-production server, check them with
`form records show <form> <cardId> --server <hml> --json`, then copy:

```sh
# direct, on a non-production target (or by the human in a terminal)
fluigctl form records copy --from <hml> --from-form 999503 --to <hml2> --to-form 2217848 [--where status=S]... [--key codigo] [--dry-run] [--json]
# production: the agent proposes, the human approves in fluig_approve
fluigctl propose form records copy --from <hml> --from-form 999503 --to <prod> --to-form 2217848 --key codigo --motivo "..."
```

- What is copied: every parent field and every parent-child row, **without the
  system fields** (`companyid`, `masterid`, `documentid`, `cardid`, `version`,
  `tableid`, `rowId`, `anonymization_*`, `metadata#*`). The target form must have
  every field name (checked before writing; the same form, same version).
- `--where campo=valor` filters the source (repeat for "and"). `--key campo`
  skips, and lists, the records whose value of that field already exists on the
  target, so running or proposing again does not duplicate. Every source record
  needs a value there, and it must be unique in the source.
- `--dry-run` lists what would be created: each record (key, name-like fields)
  and its row count per table, plus the skipped keys. Nothing is sent.
- The proposal reads the source **when proposing** and stores the records (and a
  sha256 fingerprint of them) in the proposal file: the human approves exactly
  that, even if the source changes later; a tampered proposal file is refused.
  `fluig_approve` simulates on the target (field names, skipped keys) and shows N
  records with their row counts in the dialog; on Approve it creates them one by
  one, each read back (fields and rows), and reads all of them again at the end
  (row count per record and table). MCP `fluig_propose`: `acao:
  "form_records_copy"`, `servidor` (target), `origem`, `formOrigem`,
  `formDestino`, `where` (array), `chave`.
- A direct `form records copy` (or `create`/`update`/`delete`) by an agent
  against production exits 5; for the copy the error prints the exact propose
  command. Form events (displayFields, validateForm) do not run on this path.
- How the rows are written: in the same REST v2 `POST
  /ecm-forms/api/v2/cardindex/<form>/cards` body as the parent, as
  `tableid___N` + `campo___N` (N numbered across the whole record). If the server
  creates the card without them, they go in a `PUT` right after (the same body
  format that keeps rows on update), and the record only counts as created when
  `/childrens` reads back the rows as sent. A copy that stops halfway says which
  cards were already created; with `--key`, running it again skips them.

`form records create`/`update` also write rows, from `--fields-file`: `{"campo":
"v", "tabela": [{"campoDaLinha": "v"}, ...]}` (a list is a table) or the output
of `form records show --json` as is. On `update`, a table given replaces that
table's rows; other tables are kept.

A process push publishes only the scripts in `workflow/scripts/` into a process
that already exists on the server. Like Studio, the script prefix is the name of
the `.process` file whose id is the given process id (they differ when a process
was renamed); without such a file, the id itself. The diagram, activities and
assignments go through `push diagram`; a process missing on the server is
refused (exit 3). It creates a new version and releases it unless you pass
`--no-release`:

```sh
fluigctl push process <processId> --server <servidor> --dry-run
fluigctl push process <processId> --server <servidor> [--no-release]
```

A diagram push publishes the whole `.process` (diagram, activities,
assignments, scripts and the diagram image). `--create` creates a process that
does not exist yet. **A diagram is never published or republished without a
form**: an empty `cardIndex` is refused (exit 6), even in `--dry-run` — link the
form in Studio or set `cardIndex` to the documentId of a form on the server.

The converter covers pool, lane, group, start, user, service, script and e-mail
tasks, the four gateways, intermediate events (timer, conditional, signal, error
and link), subprocess (common and ad hoc), annotation, document, database, flows
and bends, descriptor fields, application configuration, attachment rules and
attachment security, and extended properties. Of the 95 `.process` files in a
real set of workspaces, all 95 convert.

What it still refuses is what the format cannot express or the server will not
release, with exit 6 before any network call and naming the reason:

- a mechanism named on a gateway branch with no configuration — the server
  answers "possui um mecanismo que não foi configurado" at release, so the
  diagram is incomplete in Studio too
- a script file whose name is not `<arquivo>.<evento>.js` for that process
- a flow with neither a source nor a target, or a condition pointing at a state
  the gateway has no flow to

Do not edit the `.process` to get around a refusal: it lists what is missing, and
the answer is usually Studio. A subprocess calls another process by id: the target
must already exist on the destination server. The volume and the business periods
(expedientes) named in the `.process` must also exist there, or the push stops
with exit 6 before writing — register them in the destination's control panel or
fix the diagram in Studio. The category is free text and is not checked.

```sh
fluigctl diagram check workflow/diagrams/<processo>.process --group suporte_processos
fluigctl push diagram workflow/diagrams/<processo>.process --server <servidor> --dry-run
fluigctl push diagram workflow/diagrams/<processo>.process --server <servidor>
```

`diagram check` comes first.
- **What it checks:** the pictogram (references by position, anchors against
  connections, connections against flows, a font on every text and points on
  every gateway diamond — without them Studio cannot open the file — and the
  Studio look on every shape — without it Studio shows a grey canvas; `--fix`
  adds all three), elements with no outgoing or no
  incoming flow (a request that reaches a dead end stays stuck), and the service-task recovery pattern.
- **Error dot left behind:** when Studio opens a diagram it resizes the tasks
  but leaves the attached error events where they were. `--fix` moves a dot
  that no longer touches its task back onto the bottom-right corner. A dot that
  still touches the card is the author's choice and stays.
- **Why it comes first:** the dry-run looks only at the model. A `.process`
  edited by an agent can pass the dry-run, publish, and still fail to open in
  Studio.
- **On exit 6,** fix the file before pushing.
- **`--except <id>`** is only for a service task the human explicitly exempted
  from the pattern.

Read the publish result: `ok=true` with `activityError=[]` and `flowError=[]`
means the new version was released cleanly. To check that a process actually
runs, open and move a request through
`POST /process-management/api/v2/processes/<id>/start` and
`POST /process-management/api/v2/requests/<n>/move` (body: `movementSequence`
of the open task, `assignee`, `targetState` = the numeric suffix of the target's
id in the `.process`, optional `formFields`), from a session logged into the
portal — only on a homolog server and only when the user asked for it. The
fluigctl README has a full worked example (the test process, with a user task,
a service task and a gateway). A released version cannot be removed through the
API and a request can only be cancelled, never deleted: publishing a throwaway
process leaves it on the server until someone removes it in the portal.

A widget push takes the widget folder, packs the `.war` in memory as the
Fluiggers extension does, and sends it. There is no `--create`: the server
installs or updates.

```sh
fluigctl push widget wcm/widget/<nome> --server <servidor> --dry-run
fluigctl push widget wcm/widget/<nome> --server <servidor>
```

Installation is asynchronous — success means the server accepted the `.war`,
not that the widget is live. To verify, fetch
`/<context-root>/resources/js/<nome>.js` from the server and compare it with
the local file. A folder that is not a widget, or a symlink, is refused with
exit 3.

**The target is the `application.code` in `src/main/resources/application.info`,
not the folder name and not the `.war` file name.** A package sent as
`DSA001semClasses.war` was registered as `DSA_001_java_gestao_contrato`. The push
names the war after the code and warns when the folder disagrees; without
`application.code` it refuses (exit 3) before the network.

**A widget with files in `src/main/java` cannot be published at all, and it is
not a matter of compiling.** The WCM upload route refuses any `.war` carrying
Java — loose class, renamed package, classes inside a `.jar`, or with the
`Dependencies` manifest the Maven build declares — answering `500 Existe uma
declaração de componente repetida na lista de recursos da widget`. The same
package without the classes goes up with 200. `fluigctl` refuses with exit 6
before sending; publish that widget through Studio, and do not "fix" it by
dropping the classes, which would upload a version without its Java, silently.

A WCM layout is the same kind of application, and goes up by the same route:

```sh
fluigctl push layout wcm/layout/<nome> --server <servidor> --dry-run
fluigctl push layout wcm/layout/<nome> --server <servidor>
```

What separates a widget from a layout is `application.type` in the same
`application.info`, and each command requires its own: a layout sent by
`push widget` would install a layout as a widget, and the server accepts it. The
wrong command is refused with exit 6, naming the right one.

Global events and attribution mechanisms are JavaScript published over REST, not
through Studio:

```sh
fluigctl push event events/<eventId>.js --server <servidor> --dry-run
fluigctl push mechanism mechanisms/<id>.js --server <servidor> --dry-run
```

**The global-event route replaces the whole list on the server.** Sending one
event deletes the others, so `fluigctl` reads the list, swaps its entry and sends
the list back — and a read that fails is refused rather than becoming an empty
list, which would wipe every event on the client's server. Both commands verify
by re-reading. A mechanism that does not exist needs `--create`; without it the
push refuses (exit 6). On update, `name`, `description`, `controlClass`,
`assignmentType` and `configurationClass` come from the server, not from the
file — `--name` and `--description` are the only overrides. The server compiles a
global event on write, and a syntax error comes back with the event name and the
line.

## RM records (DataServer)

A record in the RM (an employee, a financial entry, a movement) is written through
the DataServer, never by SQL: `SaveRecord` runs the RM business layer (formulas,
consistency checks, numbering, apportionment). Same RM registration as the
sentences (`fluigctl rm add`), no Fluig in between:

```sh
fluigctl rm dataserver schema <DataServer> --rm <rm> [--sistema P]       # the contract: tables, fields, required
fluigctl rm dataserver read <DataServer> --rm <rm> --key "1;00123" > reg.xml   # or --filter "PFUNC.CHAPA='00123'"
fluigctl rm dataserver save <DataServer> --rm <rm> --xml reg.xml --dry-run
```

- **Start from a real record**: `read` it, edit only what must change, `save --dry-run`, show the human the
  dry-run, then save. Never build the XML from memory.
- `save` checks the XML against `GetSchema` first and refuses a table or field the DataServer does not have
  (the RM would drop it silently and answer success). A missing required field is only a warning.
- The context defaults to `CODCOLIGADA=1;CODSISTEMA=G;CODUSUARIO=<registered user>`. Use the DataServer's
  system (`P` for payroll, `F` for Fluxus, `T` for stock...) with `--sistema`, or `--context` for the whole string.
- Success is the saved key (`1;00123`). An RM error comes back as text with a .NET stack trace (exit 7, the
  message without the stack). An answer that is neither also exits 7: `read` the record before re-sending,
  or you may duplicate it.
- Decimal separators follow the RM server culture: compare with a value you read before writing one back.
- A production RM asks for the typed password; without a terminal the save is refused (exit 5). It is the
  human's write.
