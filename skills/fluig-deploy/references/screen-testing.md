# Testing a process on screen

After the request tests pass ([requests-for-testing.md](requests-for-testing.md)),
open the form in a browser to check what only the screen shows: selects built by
JavaScript that must come back selected, cascades, masks, the date picker,
uploads, and the error dialog the user reads. The general method and its safety
rules are in the `screen-testing` skill; this page is what is specific to Fluig.

## Set up the request

- Put the request in the task you want to look at with `fluigctl request start`
  and `move`, passing the fields another system would have sent
  (`--field codColigada=1 --field idmov=...` reproduces a start from the RM).
  Clicking through every earlier task is slow and proves nothing new.
- The task opens for editing only for its assignee. Prefer a task assigned to
  the account the human logs in with. A task assigned to a real person sends
  them a notification: ask first.
- To find real data for a case (a movement with no project, a supplier with no
  e-mail), a read-only console dataset over the RM, when the project has one,
  answers through the Fluig server even when your VPN is down. Pass the query as
  `SENTENCA_B64`; the REST API refuses parameters containing `SELECT`.

## Log in and reach the task

- Open the browser tab visible and let the human type the password.
- **Central de Tarefas**: the magnifier next to "Filtrar", type the request
  number in "Filtrar por solicitação", Enter, then click the task card. The
  magnifier in the left menu is the global search, not this one.
- Direct pages: `/portal/p/<empresa>/pageworkflowview?app_ecm_workflowview_detailsProcessInstanceID=<n>`
  (details, with a **Movimentar** button) and
  `/portal/p/<empresa>/pageworkflowview?processID=<processId>` (start a new
  request). The login redirect drops the query string: navigate again after
  logging in. When navigation aborts, use the workaround in the
  `screen-testing` skill's browser reference.

## The form

- The form is the iframe `#workflowView-cardViewer`. Reach its fields with
  `#workflowView-cardViewer >> internal:control=enter-frame >> #campo`, and read
  them through the iframe's `contentDocument`.
- A select built from a dataset is right when the saved value is selected and is
  one of the loaded options, not an option appended just to hold the value.
  Check the option count and the selected text.
- **Enviar** is `#send-process-button` on the outer page, not in the iframe.
- `validateForm` errors open a modal "Erro ao salvar dados do formulário" with
  the list of fields. Success is a page "Solicitação N movimentada com sucesso"
  (or "iniciada", on a start).
- Uploads: the form's button clicks the outer page's
  `#ecm-navigation-inputFile-clone` from script, so no file chooser appears.
  Upload the file to that input after clicking the form's button (the button
  tells the form which row receives the name). Check the row shows the file name
  and the **Anexos** tab count went up. The document id is written by
  `beforeTaskSave` on send; confirm it with `request show --form`.

## After

Confirm on the server what the screen claimed: `request show <n> --form` for the
activity it reached and the values saved. Then cancel the test requests, close
the tab, and say which notifications already went out.
