/**
 * Local source editor: explicit edit mode, explicit save and conflict-safe
 * revision checks. It never executes code, never auto-saves and never touches
 * files other than the one opened by the project reader. The backend remains
 * authoritative for path, revision, size and private backup rules.
 */
export function initSourceEditor({ $, api, askConfirmation, notice, onSaved } = {}) {
  const editor = $('source-editor');
  const edit = $('source-edit');
  const save = $('source-save');
  const done = $('source-done');
  const mode = $('mode');
  const code = $('code');
  const content = $('content');
  let path = '', revision = '', baseline = '', eol = '\n';
  let dirty = false, busy = false, editing = false, generation = 0, conflict = false;

  function update() {
    edit.hidden = !path || editing || busy;
    save.hidden = !editing;
    done.hidden = !editing;
    save.disabled = !dirty || busy || conflict;
    done.disabled = busy;
    editor.disabled = busy;
    if (editing) {
      mode.textContent = conflict ? 'Código · conflito no disco' : dirty ? 'Código · alterações não salvas' : 'Código editável';
      mode.dataset.tone = conflict || dirty ? 'warning' : 'info';
    } else if (path) {
      mode.textContent = 'Código somente leitura';
      mode.dataset.tone = 'info';
    }
  }

  function normalized() {
    const value = editor.value.replace(/\r\n/g, '\n');
    return eol === '\r\n' ? value.replace(/\n/g, '\r\n') : value;
  }

  function open(file) {
    ++generation;
    path = file.path;
    revision = file.revision;
    baseline = file.content;
    eol = baseline.includes('\r\n') ? '\r\n' : '\n';
    dirty = false; busy = false; editing = false; conflict = false;
    editor.value = '';
    editor.hidden = true;
    code.hidden = false;
    update();
  }

  function close() {
    ++generation;
    path = ''; revision = ''; baseline = ''; eol = '\n';
    dirty = false; busy = false; editing = false; conflict = false;
    editor.value = '';
    editor.hidden = true;
    update();
  }

  function begin() {
    if (!path || editing) return;
    editing = true;
    conflict = false;
    editor.value = baseline.replace(/\r\n/g, '\n');
    editor.hidden = false;
    code.hidden = true;
    update();
    editor.focus();
  }

  async function saveNow() {
    if (!path || !dirty || busy || conflict) return false;
    const request = generation, target = path, sent = normalized();
    busy = true;
    update();
    try {
      const result = await api('/api/source/save', { method: 'POST', body: { path: target, content: sent, revision } });
      if (request !== generation || path !== target) return false;
      baseline = sent;
      revision = result.revision;
      content.textContent = sent;
      // The user may have typed while the request was in flight; keep that newer
      // draft marked as unsaved instead of pretending it was persisted.
      dirty = normalized() !== sent;
      onSaved?.(result);
      notice(dirty ? 'Versão enviada salva; há alterações posteriores não salvas.' : 'Arquivo salvo no projeto local. Nenhum código foi executado ou publicado.');
      return true;
    } catch (error) {
      if (request !== generation || path !== target) return false;
      if (error.status === 409) conflict = true;
      notice(`${error.message}${error.status === 409 ? ' O rascunho permanece no editor; use “Reler arquivo” para revisar a versão do disco.' : ''}`, true);
      return false;
    } finally {
      if (request === generation) { busy = false; update(); }
    }
  }

  async function finish() {
    if (!editing || busy) return;
    if (dirty) {
      const allow = await askConfirmation({ title: 'Descartar alterações do arquivo?', message: 'As alterações não salvas serão perdidas. O arquivo no disco não será alterado.', accept: 'Descartar alterações', danger: true });
      if (!allow) return;
    }
    dirty = false; conflict = false; editing = false;
    editor.hidden = true;
    code.hidden = false;
    update();
  }

  async function canLeave(action = 'continuar') {
    if (busy) { notice('Aguarde a gravação do arquivo antes de continuar.', true); return false; }
    if (!dirty) return true;
    const allow = await askConfirmation({ title: 'Descartar alterações do arquivo?', message: `Há alterações não salvas em ${path}. Descartá-las e ${action}?`, accept: 'Descartar e continuar', danger: true });
    if (allow) discard();
    return allow;
  }

  function discard() {
    dirty = false; conflict = false; editing = false;
    editor.hidden = true;
    code.hidden = false;
    update();
  }

  edit?.addEventListener('click', begin);
  save?.addEventListener('click', () => void saveNow());
  done?.addEventListener('click', () => void finish());
  editor?.addEventListener('input', () => {
    if (!dirty) { dirty = true; update(); }
  });
  editor?.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      void saveNow();
    }
  });

  return { open, close, begin, save: saveNow, finish, canLeave, discard, hasDirty: () => dirty, isBusy: () => busy, isEditing: () => editing };
}
