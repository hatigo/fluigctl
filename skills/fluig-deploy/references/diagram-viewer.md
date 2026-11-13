# Showing a diagram while you work

When the human asks to see or follow changes to a `.process`, start the local
viewer for that exact file:

```sh
fluigctl diagram open workflow/diagrams/<processo>.process
```

The command opens the browser even when an agent invokes it, then returns
immediately while the viewer stays in the background. Do not add `--no-open`
when the human asked to see it. The drawing updates whenever you write a valid
`.process`; an invalid intermediate write leaves the last valid drawing visible
and shows the error. Running `open` again reuses the same viewer. The human can
click or keyboard-select pools, lanes, activities, events, gateways, flows and
artifacts to inspect friendly properties. Selection follows the same object ID
across your writes; XML serialization blobs from Studio are deliberately not
shown or sent to the browser.

The URL contains a local access token. It is safe to show to the human in this
session, but do not publish it in logs, issues or commits. When they ask to stop:

```sh
fluigctl diagram close workflow/diagrams/<processo>.process
```

The viewer has an **edit mode** that the human turns on with **Editar**. In it
they can:
- rename an element from the property panel;
- move tasks, events and gateways, by dragging or with the arrow keys. An
  attached error event moves with its task;
- route flows: drag, add or remove bendpoints, or straighten into right angles
  by the layout recipe. They can straighten one flow, all the flows of an
  element, or every flow in the diagram ("Endireitar todas", a single undoable
  edit).
- edit properties in the panel:
  - make a service task automatic;
  - set a human task's assignment: Pool Grupo, Grupo, Pool Papel, Usuário,
    Campo Formulário, Executor Atividade, or a custom mechanism;
  - edit a gateway's conditions per outgoing flow, as field rules (equal / not
    equal) or as an expression.

  Assignment and condition blobs are only rewritten in Studio's exact format.
  When the panel cannot round-trip one, it shows it read-only.
- add elements from the "+ Adicionar…" menu: human task, exclusive gateway,
  parallel gateway and parallel join, start, end, a lone service task, an
  intermediate **timer**, or a **service task with recovery**. Choosing a timer
  exposes an accessible minutes input (30 initially); use a positive integer
  before clicking the diagram. Existing timer durations remain read-only. The last one creates the
  whole recovery pattern at once: the task, the error event, the handling task
  in `suporte_processos`, and both flows. A new service task gets its script at
  `workflow/scripts/<process>.<id>.js`: a skeleton that logs "not implemented
  yet", never an empty function. Implement it before pushing. Undo removes the
  script only if it is still the generated one; an existing file is never
  overwritten.
- connect two elements, by dragging the blue handle on the right of the
  selected one, or with "Ligar a…" and a click on the target. The new flow is
  routed by the recipe. The router goes around cards in the way, through the
  corridor above them, so no line crosses a card.
- remove the selected element or flow (button or Delete). Its flows go too,
  and so does a service task's attached error event. Every position reference
  is renumbered. The gateway condition for a target that lost its flow is
  dropped. Removal is refused for pool and lanes, for an element another
  task's assignment uses, for one side of a link pair, and for a gateway whose
  conditions the panel cannot rewrite. A removed service task's script stays
  on disk.
- resize a lane (panel field or the handle on its bottom edge) or the pool
  width. Everything below the lane moves with it, and the pool follows.
  Shrinking is refused if it would cut an element that fits today.
- **Organizar:** re-lay out the whole diagram by the layout recipe, as one
  undoable edit. It keeps every element in its lane, puts the flow in
  chronological columns, places each recovery pair by the recipe, sizes each
  lane to its content and routes every flow. Running it twice gives the same
  result. Every edit writes the `.process` directly and goes through the same
safeguards:
- **Hash check.** The edit only applies to the text the screen was drawn from.
  If the file changed, the edit is refused and the screen refreshes.
- **Text patch.** The change touches only what is being edited: the `name`, a
  shape's `x`/`y`, a flow's `<bendpoints>`, or the one property attribute. Nothing else in the file is rewritten.
- **Structure check.** `diagram check` must find no structural error that the
  file did not already have.
- **Atomic write.**
- **Undo and redo** (`Ctrl+Z` / `Ctrl+Shift+Z`), up to 30 levels. They refuse
  once someone else has written to the file.

If the human edits, expect the file to change under you. Re-read it before your
next write, so you do not overwrite their edit. Outside edit mode the viewer is
read-only.

Do not claim the viewer can do more than this. The "+ Adicionar" menu creates only the types listed above.
