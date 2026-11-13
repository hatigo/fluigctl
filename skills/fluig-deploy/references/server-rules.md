# What the server enforces

Measured against Fluig 1.8, and the reason several pushes fail before sending:

- a `fileName` with a subfolder is rejected, so `fluigctl` sends each attachment by its file name alone, as the Fluiggers extension does; the published form still resolves `libs/x.js`. Two files sharing a name in different folders are refused (exit 6)
- the main HTML needs a `<form>` tag
- `events/*.js` become form events; `.metadata` is never published
- `addDataset` on an existing name is refused, so `--create` by mistake is safe
- a dataset update without `--description` preserves the one on the server
- the WCM upload route refuses any `.war` with Java, whatever shape it takes
- the global-event route replaces the whole list, so it is read-modify-write
- the server identifies a WCM application by `application.code`, not by the file
  name; a widget is registered under that code
- a service task with `executionType="1"` (posterior execution) must have at
  least one error capture event attached: the **import succeeds and the release
  fails** with "deve possuir pelo menos um evento de captura de erro anexo",
  leaving the version in edit. Either attach an `intermediateerror` (the task's
  `attachedEvents` points at it, and its `sequenceAttached` is the task's
  sequence) or make the task synchronous with `executionType="0"`
- a form's parent folder is not guessable from the error: a bad `--parent-id`
  answers only "Documento Pai Inválido". Read `parentDocumentId` from an existing
  document before creating a form
