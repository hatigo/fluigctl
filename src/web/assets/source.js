/**
 * Local source documents: multiple text tabs, explicit edit/save per document,
 * revision-safe writes and private backups in the backend. A document keeps its
 * draft while another tab is active; diagrams are handled by the existing
 * single viewer and hide the text tabs without discarding them.
 */
export function initSourceEditor({ $, api, askConfirmation, notice, onSaved, onActivate, onEmpty, onSelect, onCloseExternal } = {}) {
  const editor = $('source-editor');
  const edit = $('source-edit');
  const save = $('source-save');
  const done = $('source-done');
  const mode = $('mode');
  const code = $('code');
  const content = $('content');
  const tabs = $('document-tabs');
  const documents = new Map();
  let active = null, visible = false, busy = false, conflict = false, generation = 0;
  // An open diagram is shown as one more tab. Its viewer lives outside this
  // module, so selecting or closing it goes back to the caller.
  let external = null;
  // Tab clicks go through the caller (which checks the diagram editor before leaving it); without one, activate directly.
  const select = (path) => (onSelect ? onSelect(path) : activate(path));

  const current = () => active ? documents.get(active) : undefined;
  const nameOf = (path) => path.split('/').at(-1) || path;
  const normalized = (doc) => {
    const value = (doc.draft ?? '').replace(/\r\n/g, '\n');
    return doc.eol === '\r\n' ? value.replace(/\n/g, '\r\n') : value;
  };

  function snapshot() {
    const doc = current();
    if (!doc) return;
    if (doc.editing) {
      doc.draft = editor.value;
      doc.scroll = editor.scrollTop;
      doc.dirty = normalized(doc) !== doc.baseline;
    } else {
      doc.scroll = code.scrollTop;
    }
  }

  function renderTabs() {
    tabs.hidden = documents.size === 0 && !external;
    tabs.replaceChildren();
    if (tabs.hidden) return;
    const paths = [...documents.keys(), ...(external ? [external.path] : [])];
    for (const path of paths) {
      const doc = documents.get(path);
      const isExternal = !doc;
      const selected = isExternal ? !visible : visible && path === active;
      const wrapper = document.createElement('div');
      wrapper.className = 'document-tab';
      wrapper.setAttribute('role', 'presentation');
      if (selected) wrapper.setAttribute('aria-selected', 'true');
      const tab = document.createElement('button');
      tab.type = 'button';
      tab.className = 'doc-tab';
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-selected', String(selected));
      tab.setAttribute('aria-controls', 'task-file');
      tab.tabIndex = selected ? 0 : -1;
      tab.dataset.path = path;
      tab.title = path;
      tab.textContent = `${isExternal ? '◇ ' : ''}${nameOf(path)}${doc?.dirty ? ' •' : ''}`;
      tab.addEventListener('click', () => { if (!selected) select(path); });
      tab.addEventListener('keydown', (event) => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const index = paths.indexOf(path);
        const next = event.key === 'Home' ? paths[0] : event.key === 'End' ? paths.at(-1) : paths[(index + (event.key === 'ArrowRight' ? 1 : -1) + paths.length) % paths.length];
        if (next) { select(next); tabs.querySelector(`[data-path="${CSS.escape(next)}"]`)?.focus(); }
      });
      const close = document.createElement('button');
      close.type = 'button';
      close.className = 'doc-close';
      close.setAttribute('aria-label', `Fechar ${nameOf(path)}`);
      close.title = `Fechar ${nameOf(path)}`;
      close.textContent = '×';
      close.addEventListener('click', (event) => { event.stopPropagation(); if (isExternal) onCloseExternal?.(); else void closeTab(path); });
      wrapper.append(tab, close);
      tabs.append(wrapper);
    }
  }

  function update() {
    const doc = current();
    edit.hidden = !doc || doc.editing || busy || !visible;
    save.hidden = !doc?.editing || !visible;
    done.hidden = !doc?.editing || !visible;
    save.disabled = !doc?.dirty || busy || conflict;
    done.disabled = busy;
    editor.disabled = busy;
    if (doc?.editing) {
      mode.textContent = conflict ? 'Código · conflito no disco' : doc.dirty ? 'Código · alterações não salvas' : 'Código editável';
      mode.dataset.tone = conflict || doc.dirty ? 'warning' : 'info';
    } else if (doc) {
      mode.textContent = 'Visualizando · Editar para alterar';
      mode.dataset.tone = 'info';
    }
    renderTabs();
  }

  function activate(path) {
    if (!documents.has(path)) return false;
    if (active === path && visible) { onActivate?.(documents.get(path)); return true; }
    const hadFocus = tabs.contains(document.activeElement);
    snapshot();
    active = path;
    conflict = false;
    const doc = documents.get(path);
    if (doc.editing) {
      editor.value = doc.draft ?? doc.baseline;
      editor.hidden = false;
      code.hidden = true;
    } else {
      content.textContent = doc.baseline;
      code.hidden = false;
      editor.hidden = true;
    }
    visible = true;
    update();
    if (hadFocus) tabs.querySelector(`[data-path="${CSS.escape(path)}"]`)?.focus();
    onActivate?.(doc);
    requestAnimationFrame(() => {
      if (doc.editing) editor.scrollTop = doc.scroll ?? 0;
      else code.scrollTop = doc.scroll ?? 0;
    });
    return true;
  }

  function open(file) {
    if (!documents.has(file.path)) {
      documents.set(file.path, {
        path: file.path,
        baseline: file.content,
        revision: file.revision,
        size: file.size,
        eol: file.content.includes('\r\n') ? '\r\n' : '\n',
        draft: null,
        dirty: false,
        editing: false,
        scroll: 0,
      });
    }
    activate(file.path);
  }

  function hide() {
    if (!visible) return;
    snapshot();
    visible = false;
    editor.hidden = true;
    code.hidden = true;
    update();
  }

  function show() {
    if (active && documents.has(active)) { activate(active); return; }
    const first = documents.keys().next().value;
    if (first) { activate(first); return; }
    onEmpty?.();
  }

  function begin() {
    const doc = current();
    if (!doc || doc.editing) return;
    doc.editing = true;
    doc.draft = doc.baseline.replace(/\r\n/g, '\n');
    doc.dirty = false;
    conflict = false;
    const top = code.scrollTop;
    editor.value = doc.draft;
    editor.hidden = false;
    code.hidden = true;
    update();
    // Setting value puts the caret at the end; keep the reading position instead.
    editor.setSelectionRange(0, 0);
    editor.focus({ preventScroll: true });
    editor.scrollTop = top;
  }

  async function saveNow() {
    const doc = current();
    if (!doc || !doc.dirty || busy || conflict) return false;
    const request = generation, target = doc.path, sent = normalized(doc);
    busy = true;
    update();
    try {
      const result = await api('/api/source/save', { method: 'POST', body: { path: target, content: sent, revision: doc.revision } });
      if (request !== generation || current() !== doc) return false;
      doc.baseline = sent;
      doc.revision = result.revision;
      doc.size = result.size;
      doc.dirty = normalized(doc) !== sent;
      conflict = false;
      content.textContent = sent;
      onSaved?.(result);
      notice(doc.dirty ? 'Versão enviada salva; há alterações posteriores não salvas.' : 'Arquivo salvo no projeto local. Nenhum código foi executado ou publicado.');
      return true;
    } catch (error) {
      if (request !== generation || current() !== doc) return false;
      if (error.status === 409) conflict = true;
      notice(`${error.message}${error.status === 409 ? ' O rascunho permanece no editor; use “Reler arquivo” para revisar a versão do disco.' : ''}`, true);
      return false;
    } finally {
      if (request === generation) { busy = false; update(); }
    }
  }

  async function finish() {
    const doc = current();
    if (!doc?.editing || busy) return;
    if (doc.dirty) {
      const allow = await askConfirmation({ title: 'Descartar alterações do arquivo?', message: 'As alterações não salvas serão perdidas. O arquivo no disco não será alterado.', accept: 'Descartar alterações', danger: true });
      if (!allow) return;
    }
    doc.dirty = false;
    doc.editing = false;
    doc.draft = null;
    conflict = false;
    content.textContent = doc.baseline;
    code.hidden = false;
    editor.hidden = true;
    update();
  }

  async function closeTab(path) {
    const doc = documents.get(path);
    if (!doc) return false;
    if (doc.dirty) {
      const allow = await askConfirmation({ title: 'Descartar alterações do arquivo?', message: `Há alterações não salvas em ${nameOf(path)}. Fechar esta aba descarta o rascunho.`, accept: 'Descartar e fechar', danger: true });
      if (!allow) return false;
    }
    if (path === active) snapshot();
    documents.delete(path);
    if (path === active) {
      const next = documents.keys().next().value ?? null;
      active = null;
      if (next) activate(next);
      else {
        visible = false;
        editor.hidden = true;
        code.hidden = true;
        update();
        onEmpty?.();
      }
    } else update();
    return true;
  }

  function remove(path) {
    if (!documents.has(path)) return;
    documents.delete(path);
    if (path !== active) { update(); return; }
    const next = documents.keys().next().value ?? null;
    active = null;
    if (next) activate(next);
    else {
      visible = false;
      editor.hidden = true;
      code.hidden = true;
      update();
      onEmpty?.();
    }
  }

  function closeAll() {
    ++generation;
    documents.clear();
    active = null;
    visible = false;
    busy = false;
    conflict = false;
    editor.value = '';
    editor.hidden = true;
    code.hidden = true;
    update();
  }

  async function canLeaveAll(action = 'continuar') {
    if (busy) { notice('Aguarde a gravação do arquivo antes de continuar.', true); return false; }
    const dirty = [...documents.values()].filter((doc) => doc.dirty);
    if (!dirty.length) return true;
    const allow = await askConfirmation({
      title: 'Descartar alterações não salvas?',
      message: `${dirty.length === 1 ? 'Há 1 arquivo' : `Há ${dirty.length} arquivos`} com alterações não salvas. Descartá-las e ${action}?`,
      accept: 'Descartar e continuar',
      danger: true,
    });
    if (allow) closeAll();
    return allow;
  }

  async function canLeave(action = 'continuar') {
    const doc = current();
    if (busy) { notice('Aguarde a gravação do arquivo antes de continuar.', true); return false; }
    if (!doc?.dirty) return true;
    const allow = await askConfirmation({ title: 'Descartar alterações do arquivo?', message: `Há alterações não salvas em ${nameOf(doc.path)}. Descartá-las e ${action}?`, accept: 'Descartar e continuar', danger: true });
    if (allow) discard();
    return allow;
  }

  function discard() {
    const doc = current();
    if (!doc) return;
    doc.dirty = false;
    doc.editing = false;
    doc.draft = null;
    conflict = false;
    content.textContent = doc.baseline;
    code.hidden = false;
    editor.hidden = true;
    update();
  }

  edit?.addEventListener('click', begin);
  save?.addEventListener('click', () => void saveNow());
  done?.addEventListener('click', () => void finish());
  editor?.addEventListener('input', () => {
    const doc = current();
    if (!doc) return;
    doc.draft = editor.value;
    doc.dirty = normalized(doc) !== doc.baseline;
    update();
  });
  editor?.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      void saveNow();
    }
  });

  return {
    open, close: closeAll, closeAll, closeTab, remove, activate, has: (path) => documents.has(path),
    hide, show, begin, save: saveNow, finish, canLeave, canLeaveAll, discard,
    hasDirty: () => [...documents.values()].some((doc) => doc.dirty),
    isBusy: () => busy,
    isEditing: () => !!current()?.editing,
    info: (path) => { const d = documents.get(path); return d ? { editing: d.editing, dirty: d.dirty, revision: d.revision } : null; },
    openPaths: () => [...documents.keys()],
    activePath: () => active,
    setExternal(value) { external = value ? { path: value.path } : null; renderTabs(); },
  };
}
