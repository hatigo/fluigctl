import { lineDiff } from '/diff.js';
import { initRm } from '/rm.js';
import { initSql } from '/sql.js';
import { initDiag } from '/diag.js';
import { initAtividade } from '/atividade.js';
import { initAlteracoes } from '/alteracoes.js';
import { initProcessos } from '/processos.js';
import { initPendentes } from '/pendentes.js';
import { initApis } from '/apis.js';
import { initParaAgente } from '/para-agente.js';
import { initSimulador } from '/sim.js';
import { initDatasetImport } from '/import.js';
import { initWorkbench } from '/workbench.js';
import { initOperations } from '/operations.js';
import { initFolderBrowser } from '/folders.js';
import { initSourceEditor } from '/source.js';
import { initArtifactPublisher } from '/artifacts.js';

(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const status = $('status');
  let token = location.hash.slice(1);
  history.replaceState(null, '', location.pathname);
  try {
    if (/^[a-f0-9]{64}$/.test(token)) sessionStorage.setItem('fluigctl-session', token);
    else token = sessionStorage.getItem('fluigctl-session') || '';
  } catch { /* Initial URL still works when session storage is disabled. */ }
  let workspace = null, contextBusy = false, fileBusy = false;
  let exportPlan = null, exportOperation = null, exportBusy = false, exportUnresolved = false, exportLocked = false, exportGeneration = 0, exportPhase = '';
  let reviewExportTarget = null, lastExportReceipt = null, exportShowingReceipt = false, exportStatusUnknown = false;
  let selected = '';
  let fileRequest = 0;
  let treeGeneration = 0;
  let editor = null;
  let bridgeSequence = 0;
  let serverDirty = false, serverBusy = false, serverOperation = '';
  let processosArea = null, alteracoesArea = null, rmArea = null, sqlArea = null, diagArea = null, simArea = null, atividadeArea = null, pendentesArea = null, apisArea = null, apisRmArea = null, importArea = null, sourceArea = null, artifactArea = null, workbench = null, operations = null, receiptReturn = null, currentArea = 'project', returnArea = 'project';
  let activeTask = 'file', taskReturn = 'file';
  const expandedPaths = new Set();
  const pendingQueries = new Map();

  let confirmationPending = false;
  // One modal at a time, no queued permissions. Every asynchronous caller must
  // recheck its captured selection before applying a confirmed action.
  function askConfirmation({ title, message, details = [], accept = 'Confirmar', danger = false }) {
    if (confirmationPending) return Promise.resolve(false);
    confirmationPending = true;
    const dialog = $('confirmation-dialog'), previousFocus = document.activeElement;
    $('confirmation-title').textContent = title;
    $('confirmation-message').textContent = message;
    $('confirmation-accept').textContent = accept;
    $('confirmation-icon').textContent = danger ? '!' : '?';
    dialog.dataset.danger = String(danger);
    const list = $('confirmation-details');
    list.replaceChildren(); list.hidden = !details.length;
    for (const [label, value] of details) {
      const dt = document.createElement('dt'), dd = document.createElement('dd');
      dt.textContent = label; dd.textContent = value; list.append(dt, dd);
    }
    return new Promise((resolve) => {
      const finish = (allow) => {
        $('confirmation-form').removeEventListener('submit', submit);
        dialog.removeEventListener('cancel', cancel);
        dialog.removeEventListener('close', close);
        if (dialog.open) dialog.close();
        confirmationPending = false;
        if (previousFocus?.isConnected && !previousFocus.closest('[hidden]') && !previousFocus.disabled) previousFocus.focus({ preventScroll: true });
        resolve(allow);
      };
      const submit = (event) => { event.preventDefault(); finish(event.submitter?.value === 'accept'); };
      const cancel = (event) => { event.preventDefault(); finish(false); };
      const close = () => { if (!dialog.open) finish(false); };
      $('confirmation-form').addEventListener('submit', submit);
      dialog.addEventListener('cancel', cancel);
      dialog.addEventListener('close', close);
      try { dialog.showModal(); $('confirmation-cancel').focus(); } catch { finish(false); }
    });
  }

  let artifactOptionsPending = false;
  function askArtifactOptions({ title, message, fields = [] }) {
    if (artifactOptionsPending) return Promise.resolve(null);
    artifactOptionsPending = true;
    const dialog = $('artifact-options-dialog'), form = $('artifact-options-form'), previousFocus = document.activeElement;
    $('artifact-options-title').textContent = title;
    $('artifact-options-message').textContent = message || '';
    const container = $('artifact-options-fields');
    container.replaceChildren();
    const inputs = new Map();
    for (const field of fields) {
      const label = document.createElement('label');
      let input;
      if (field.type === 'select') {
        input = document.createElement('select');
        for (const option of field.options || []) input.appendChild(new Option(option.label, option.value));
        input.value = field.value ?? '';
        label.append(document.createTextNode(field.label), input);
      } else if (field.type === 'checkbox') {
        label.className = 'option-check';
        input = document.createElement('input');
        input.type = 'checkbox';
        input.checked = field.value !== false;
        label.append(input, document.createTextNode(field.label));
      } else {
        input = document.createElement('input');
        input.type = field.type === 'number' ? 'number' : 'text';
        if (field.type === 'number') input.min = String(field.min ?? 1);
        if (field.maxlength) input.maxLength = field.maxlength;
        input.value = field.value == null ? '' : String(field.value);
        input.required = field.required !== false;
        label.append(document.createTextNode(field.label), input);
      }
      input.id = field.id;
      input.name = field.id;
      inputs.set(field.id, input);
      container.append(label);
    }
    return new Promise((resolve) => {
      const finish = (values) => {
        form.removeEventListener('submit', submit);
        dialog.removeEventListener('cancel', cancel);
        dialog.removeEventListener('close', close);
        if (dialog.open) dialog.close();
        artifactOptionsPending = false;
        if (previousFocus?.isConnected && !previousFocus.disabled && !previousFocus.closest('[hidden]')) previousFocus.focus({ preventScroll: true });
        resolve(values);
      };
      const submit = (event) => {
        event.preventDefault();
        if (!form.reportValidity()) return;
        const values = {};
        for (const [id, input] of inputs) values[id] = input.type === 'checkbox' ? input.checked : input.type === 'number' ? Number(input.value) : input.value.trim();
        finish(values);
      };
      const cancel = (event) => { event.preventDefault(); finish(null); };
      const close = () => { if (!dialog.open) finish(null); };
      form.addEventListener('submit', submit);
      dialog.addEventListener('cancel', cancel);
      dialog.addEventListener('close', close);
      try {
        dialog.showModal();
        const first = container.querySelector('input, select');
        (first || $('artifact-options-cancel')).focus();
      } catch { finish(null); }
    });
  }

  addEventListener('message', async (event) => {
    if (!editor || event.source !== $('diagram-frame').contentWindow) return;
    const url = new URL(editor.url), data = event.data;
    if (event.origin !== url.origin || data?.editor !== url.pathname) return;
    if (['fluigctl:diagram-pending', 'fluigctl:diagram-state'].includes(data.type) && typeof data.pending === 'boolean') {
      editor.pending = data.pending;
      $('mode').textContent = data.pending ? 'Diagrama · campos não salvos' : 'Diagrama editável';
      $('mode').dataset.tone = data.pending ? 'warning' : 'info';
      $('project-tab-state').textContent = data.pending ? ' · rascunho' : '';
      const query = pendingQueries.get(data.request);
      if (data.type === 'fluigctl:diagram-state' && typeof data.saving === 'boolean' && query?.editor === editor) query.complete({ pending: data.pending, saving: data.saving });
    }
    if (data.type === 'fluigctl:diagram-confirm-shutdown' && Number.isSafeInteger(data.request) && data.request > 0) {
      const current = editor;
      const allow = await askConfirmation({ title: 'Descartar alterações do diagrama?', message: 'Há alterações não salvas no painel. Encerrar o editor descarta esses campos.', accept: 'Descartar e encerrar', danger: true });
      if (editor !== current || event.source !== $('diagram-frame').contentWindow) return;
      event.source.postMessage({ type: 'fluigctl:diagram-confirmed', editor: url.pathname, request: data.request, allow }, url.origin);
    }
  });

  function queryPending(current) {
    const request = ++bridgeSequence, url = new URL(current.url);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pendingQueries.delete(request); reject(new Error('O editor não respondeu.')); }, 2500);
      pendingQueries.set(request, { editor: current, complete(value) { clearTimeout(timer); pendingQueries.delete(request); resolve(value); } });
      $('diagram-frame').contentWindow.postMessage({ type: 'fluigctl:diagram-query', editor: url.pathname, request }, url.origin);
    });
  }

  async function canLeaveEditor(request, action = 'trocar/reler o arquivo') {
    if (sourceArea?.isBusy()) { notice('Aguarde a gravação do arquivo antes de trocar ou reler o arquivo.', true); return false; }
    const current = editor;
    if (!current) return true;
    let state;
    try { state = await queryPending(current); } catch { state = null; }
    if (request !== fileRequest || current !== editor) return false;
    if (state?.saving) { notice('Aguarde a gravação do diagrama antes de trocar ou reler o arquivo.'); return false; }
    if (state?.pending === false) return true;
    const allow = await askConfirmation({ title: 'Descartar alterações do diagrama?', message: state === null
      ? `O editor não respondeu. Continuar para ${action} pode descartar campos não salvos.`
      : `Há alterações não salvas nos campos do diagrama. Descartá-las e ${action}?`, accept: 'Descartar e continuar', danger: true });
    return allow && request === fileRequest && current === editor;
  }

  addEventListener('beforeunload', (event) => {
    if (editor?.pending || sourceArea?.hasDirty() || sourceArea?.isBusy() || serverDirty || serverOperation === 'saving' || exportBusy || exportUnresolved || rmArea?.hasPending() || importArea?.blocks()) { event.preventDefault(); event.returnValue = ''; }
  });

  function closeSession(session, keepalive = false) {
    return api(`/api/diagram/close?session=${encodeURIComponent(session)}`, { method: 'POST', keepalive });
  }

  function clearEditor(keepalive = false) {
    const old = editor;
    editor = null;
    $('diagram-frame').removeAttribute('src');
    $('diagram-viewer').hidden = true;
    $('code').hidden = true;
    $('mode').textContent = 'Visualizando · Editar para alterar';
    $('mode').dataset.tone = 'info';
    $('project-tab-state').textContent = '';
    sourceArea?.setExternal(null);
    if (old) void closeSession(old.session, keepalive).catch(() => {});
  }
  /** Closing the diagram tab: same guard as leaving the editor, then back to the code tabs (or the empty view). */
  async function closeDiagramTab() {
    const request = ++fileRequest;
    if (!editor || !(await canLeaveEditor(request)) || request !== fileRequest) return;
    clearEditor();
    sourceArea?.show();
  }

  function showEditor(session) {
    const url = new URL(session.url);
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.origin === location.origin || url.username || url.password || url.search || url.hash || !/^\/[a-f0-9]{48}\/$/.test(url.pathname)) throw new Error('Endereço do editor inválido.');
    editor = { ...session, pending: false };
    $('code').hidden = true;
    $('diagram-viewer').hidden = false;
    $('file-state').hidden = true;
    $('mode').textContent = 'Diagrama editável';
    sourceArea?.setExternal({ path: selected });
    // The original editor lives on a separate origin and cannot read our token.
    $('diagram-frame').src = url.href;
  }

  function notice(message, error = false) {
    status.textContent = message;
    status.dataset.tone = error ? 'error' : 'info';
  }
  // An error belongs to the action that caused it; leaving that file or area should not keep it on screen.
  function clearStaleError() {
    if (status.dataset.tone === 'error') notice('Projeto local · código editável localmente e editor de diagramas disponível.');
  }

  /** One explicit central task at a time. Panel visibility never owns domain state. */
  function setTask(task, options = {}) {
    if (task === 'import' && options.returnTo) taskReturn = options.returnTo;
    if (task === 'file') taskReturn = 'file';
    activeTask = task;
    workbench?.setTask(task);
  }

  function comparisonFresh() {
    return !!comparisonResult && comparisonPath !== '' && selected === comparisonPath && comparisonContext === workspace?.revision;
  }

  function showComparisonTask() {
    if (!comparisonPath) { setTask('file'); return false; }
    $('dataset-comparison').hidden = false;
    $('dataset-export').hidden = true;
    $('compare-dataset').setAttribute('aria-expanded', 'true');
    setTask('comparison');
    reviewActivity();
    return true;
  }

  function leaveImportTask() {
    const comparison = taskReturn === 'comparison' && comparisonFresh();
    taskReturn = 'file';
    if (comparison) showComparisonTask();
    else setTask('file');
  }

  function updateReceiptNavigation() {
    // Presentation only: the Operations drawer reads narrow domain snapshots.
    // It never performs a request or mutates receipt lifecycle.
    operations?.update();
  }

  async function api(path, options = {}) {
    let response, result;
    try {
      response = await fetch(path, {
        method: options.method || 'GET', keepalive: options.keepalive || false,
        headers: { authorization: `Bearer ${token}`, ...(workspace && /^\/api\/(?:project|alteracoes|processos|tree|file|diagram|source|artifacts|forms|diagrams|wcm|catalog|exports|imports|rm\/sentences|rm\/sql|rm\/apis|fluig\/sql|apis|diag|propostas|tarefas)(?:[/?]|$)/.test(path) ? { 'x-fluigctl-context': workspace.revision } : {}), ...(options.body ? { 'content-type': 'application/json' } : {}) }, cache: 'no-store',
        body: options.body ? JSON.stringify(options.body) : undefined,
        signal: AbortSignal.timeout(options.timeout || 8000),
      });
      // Headers alone are not an acknowledgement: the body may be interrupted too.
      result = await response.json();
    } catch {
      const error = new Error('Sem conexão com o fluigctl. Confira o terminal e tente atualizar.');
      error.network = true;
      throw error;
    }
    if (!response.ok) {
      const error = new Error(result.error || 'Não foi possível concluir a operação.');
      error.status = response.status;
      throw error;
    }
    return result;
  }

  function busyIndicator(element, busy) {
    element.dataset.loading = String(busy);
    element.setAttribute('aria-busy', String(busy));
  }

  function note(list, message) {
    const item = document.createElement('li');
    item.className = 'tree-note';
    item.textContent = message;
    list.appendChild(item);
  }

  function showFileState(kind, title, description) {
    $('file-state').hidden = false;
    $('file-state').dataset.kind = kind;
    $('file-state-icon').textContent = kind === 'error' ? '!' : kind === 'loading' ? '◌' : '◇';
    $('file-state-title').textContent = title;
    $('file-state-description').textContent = description;
    $('file-state-guide').hidden = true;
    $('code').hidden = true;
  }

  function artifactKind(path) {
    if (/^events\/[^/]+\.js$/.test(path)) return 'event';
    if (/^mechanisms\/[^/]+\.js$/.test(path)) return 'mechanism';
    if (/^forms\/[^/]+\//.test(path)) return 'form';
    if (/^workflow\/diagrams\/[^/]+\.process$/.test(path)) return 'diagram';
    if (/^wcm\/(widget|layout)\/[^/]+\//.test(path)) return 'wcm';
    return '';
  }

  function updateArtifactAction() {
    const kind = artifactKind(selected);
    const button = $('artifact-publish');
    button.hidden = !kind;
    button.disabled = !kind || !workspace?.server || contextBusy || fileBusy || !!sourceArea?.hasDirty();
    button.title = !kind ? '' : !workspace?.server ? 'Selecione uma Conexão Fluig para publicar' : kind === 'form' ? 'Preparar e revisar a publicação deste formulário' : kind === 'diagram' ? 'Preparar e revisar a publicação deste processo' : kind === 'wcm' ? 'Preparar e revisar a publicação desta aplicação WCM' : 'Preparar e revisar a publicação deste artefato';
    $('publish-hint').hidden = !selected || !!kind || !!comparisonPath;
  }

  // Form preview: the same preview as `fluigctl form open`, in an iframe on the
  // file view. One at a time; switching files or context closes it.
  const isFormHtml = (path) => /^forms\/[^/]+\/[^/]+\.html?$/i.test(path || '');
  let formPreview = null;
  function closeFormPreview() {
    if (!formPreview) return;
    const restore = formPreview;
    formPreview = null;
    $('form-preview').hidden = true;
    $('form-preview-frame').src = 'about:blank';
    $('code').hidden = restore.code;
    $('source-editor').hidden = restore.editor;
    $('form-preview-open').hidden = !isFormHtml(selected);
    void api('/api/forms/preview/close', { method: 'POST', body: {} }).catch(() => {});
  }
  async function openFormPreview() {
    if (!isFormHtml(selected) || formPreview) return;
    if (sourceArea?.hasDirty()) { notice('Salve ou descarte as alterações do arquivo antes de visualizar.', true); return; }
    const path = selected, button = $('form-preview-open');
    button.disabled = true;
    busyIndicator(button, true);
    try {
      const result = await api('/api/forms/preview', { method: 'POST', body: { path }, timeout: 30000 });
      if (selected !== path) { void api('/api/forms/preview/close', { method: 'POST', body: {} }).catch(() => {}); return; }
      formPreview = { code: $('code').hidden, editor: $('source-editor').hidden };
      $('code').hidden = true;
      $('source-editor').hidden = true;
      button.hidden = true;
      $('form-preview-frame').src = result.url;
      $('form-preview').hidden = false;
      $('form-preview').scrollIntoView({ block: 'start' });
      notice(result.datasets ? 'Preview aberto. Datasets consultam a Conexão Fluig selecionada, só leitura.' : 'Preview aberto sem Conexão Fluig: chamadas de dataset devolvem erro explícito.');
    } catch (error) { notice(error.message, true); }
    finally { button.disabled = false; busyIndicator(button, false); }
  }

  function activateDocument(doc) {
    closeFormPreview();
    if (doc.path !== selected) clearStaleError();
    selected = doc.path;
    comparisonPath = datasetId(doc.path) ? doc.path : '';
    $('file-name').textContent = doc.path.split('/').at(-1);
    $('file-path').textContent = doc.path;
    $('file-path').hidden = false;
    $('file-info').textContent = `${doc.size} bytes · UTF-8 · edição local explícita`;
    void diagArea?.conferirArquivo(doc.path);
    $('compare-dataset').hidden = !comparisonPath;
    $('export-dataset').hidden = !comparisonPath;
    $('pedir-revisao').hidden = false;
    $('file-state').hidden = true;
    $('diagram-viewer').hidden = true;
    $('reload-file').disabled = false;
    $('artifact-status').hidden = true;
    $('artifact-status').textContent = '';
    artifactArea?.dismissReview();
    updateArtifactAction();
    $('form-preview-open').hidden = !isFormHtml(doc.path);
    catalogActivity(catalogBusy);
    for (const button of document.querySelectorAll('#files [data-file], #proc-painel [data-file]')) {
      button.setAttribute('aria-current', String(button.dataset.file === doc.path));
    }
  }

  function emptyDocument() {
    closeFormPreview();
    selected = '';
    comparisonPath = '';
    $('file-name').textContent = 'Nenhum arquivo aberto';
    $('file-path').hidden = true;
    $('compare-dataset').hidden = true;
    $('export-dataset').hidden = true;
    $('reload-file').disabled = true;
    $('artifact-status').hidden = true;
    $('artifact-status').textContent = '';
    artifactArea?.dismissReview();
    updateArtifactAction();
    $('file-info').textContent = 'Selecione um arquivo no explorador (ou no painel do processo) para começar.';
    void diagArea?.conferirArquivo('');
    $('pedir-revisao').hidden = true;
    showFileState('empty', 'Nenhum arquivo aberto', 'Selecione um arquivo no explorador (ou no painel do processo) para começar.');
    catalogActivity(catalogBusy);
  }

  async function openFile(path, options = {}) {
    if (exportBusy || exportUnresolved || importArea?.blocks()) { notice('Aguarde ou consulte o resultado da transferência antes de trocar o arquivo.', true); return; }
    const request = ++fileRequest;
    const isDiagram = path.toLowerCase().endsWith('.process');
    const reload = options.reload === true;
    if (isDiagram) {
      if (!(await canLeaveEditor(request)) || request !== fileRequest) return;
      sourceArea?.hide();
    } else if (!reload && sourceArea?.has(path)) {
      if (editor) {
        if (!(await canLeaveEditor(request)) || request !== fileRequest) return;
        clearEditor();
      }
      endReceiptDetour();
      importArea?.fileChanged();
      setTask('file');
      invalidateCatalog();
      comparisonPath = '';
      sourceArea.activate(path);
      return;
    } else {
      if (reload && sourceArea?.has(path)) {
        if (sourceArea.isBusy()) { notice('Aguarde a gravação do arquivo antes de reler.', true); return; }
        if (!(await sourceArea.canLeave('reler o arquivo')) || request !== fileRequest) return;
        sourceArea.remove(path);
      }
      if (editor) {
        if (!(await canLeaveEditor(request)) || request !== fileRequest) return;
        clearEditor();
      }
    }
    // A confirmed explicit file navigation ends the receipt detour first, so a
    // hidden preparation is settled by its owner instead of orphaned.
    endReceiptDetour();
    importArea?.fileChanged();
    fileBusy = true;
    contextActivity();
    invalidateCatalog();
    comparisonPath = '';
    setTask('file');
    $('compare-dataset').hidden = true;
    $('export-dataset').hidden = true;
    selected = path;
    $('file-name').textContent = path.split('/').at(-1);
    $('file-path').textContent = path;
    $('file-path').hidden = false;
    $('artifact-status').hidden = true;
    $('artifact-status').textContent = '';
    artifactArea?.dismissReview();
    updateArtifactAction();
    $('file-info').textContent = 'Buscando a versão atual no disco.';
    showFileState('loading', 'Abrindo arquivo…', 'O conteúdo é lido diretamente do projeto local.');
    document.querySelector('.viewer').setAttribute('aria-busy', 'true');
    $('reload-file').disabled = true;
    $('reload-file').textContent = 'Lendo…';
    busyIndicator($('reload-file'), true);
    for (const button of document.querySelectorAll('#files [data-file], #proc-painel [data-file]')) {
      button.setAttribute('aria-current', button.dataset.file === path ? 'true' : 'false');
    }
    notice('Lendo arquivo…');
    try {
      const file = await api(`/api/${isDiagram ? 'diagram/open' : 'file'}?path=${encodeURIComponent(path)}`, isDiagram ? { method: 'POST' } : {});
      if (request !== fileRequest) {
        if (isDiagram) void closeSession(file.session).catch(() => {});
        return;
      }
      if (isDiagram) {
        try { showEditor(file); }
        catch (error) { void closeSession(file.session).catch(() => {}); throw error; }
        $('file-info').textContent = 'Mesmo editor do diagram open. Clique em Editar para habilitar alterações, gravadas automaticamente no projeto. Desfazer/refazer ficam no painel.';
        notice('Diagrama interativo aberto. Edições do painel gravam os arquivos locais.');
        return;
      }
      const messages = {
        binary: 'Conteúdo binário ou codificação não UTF-8: não exibido.',
        'too-large': 'Arquivo acima do limite de 512 KiB: não exibido.',
        unsupported: 'Formato sem visualização de texto nesta etapa.',
      };
      $('file-info').textContent = `${file.size} bytes · ${file.kind === 'text' ? 'UTF-8 · edição local explícita' : messages[file.kind]}`;
      // Even authored HTML/SVG/JavaScript is text, never inserted as markup.
      if (file.kind === 'text') {
        sourceArea?.open({ path, content: file.content, revision: file.revision, size: file.size });
        notice('Arquivo consultado. Use “Editar” para alterar o texto e “Salvar” para gravar; nada é executado.');
      } else {
        sourceArea?.hide();
        showFileState('unsupported', 'Prévia indisponível', messages[file.kind] || 'Este formato não tem visualização de texto.');
      }
    } catch (error) {
      if (request !== fileRequest) return;
      $('file-info').textContent = 'O arquivo não foi carregado.';
      showFileState('error', 'Não foi possível abrir o arquivo', error.message);
      notice(error.message, true);
    } finally {
      if (request === fileRequest) {
        fileBusy = false;
        exportActivity();
        $('reload-file').disabled = false;
        $('reload-file').textContent = 'Reler arquivo';
        busyIndicator($('reload-file'), false);
        document.querySelector('.viewer').setAttribute('aria-busy', 'false');
      }
    }
  }

  async function loadDirectory(path, list, generation) {
    const result = await api(`/api/tree?path=${encodeURIComponent(path)}`);
    if (generation !== treeGeneration) return;
    list.replaceChildren();
    if (!result.entries.length) note(list, 'Nenhum arquivo visível nesta pasta.');
    for (const entry of result.entries) {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'file-button';
      const icon = document.createElement('span'), label = document.createElement('span');
      icon.className = 'file-icon';
      icon.setAttribute('aria-hidden', 'true');
      icon.textContent = entry.kind === 'directory' ? '' : entry.name.toLowerCase().endsWith('.process') ? '◇' : '·';
      label.className = 'file-label';
      label.textContent = entry.name;
      button.append(icon, label);
      button.title = entry.path;
      item.appendChild(button);
      list.appendChild(item);
      if (entry.kind === 'file') {
        button.dataset.file = entry.path;
        button.dataset.diagram = String(entry.name.toLowerCase().endsWith('.process'));
        button.setAttribute('aria-current', selected === entry.path ? 'true' : 'false');
        button.addEventListener('click', () => void openFile(entry.path));
      } else {
        let children, loaded = false;
        const expanded = (open) => {
          button.setAttribute('aria-expanded', String(open));
          if (open) expandedPaths.add(entry.path); else expandedPaths.delete(entry.path);
          if (children) children.hidden = !open;
        };
        const openDirectory = async () => {
          if (!children) {
            children = document.createElement('ul');
            children.setAttribute('aria-label', entry.path);
            item.appendChild(children);
          }
          expanded(true);
          if (loaded) return;
          button.disabled = true;
          busyIndicator(button, true);
          children.setAttribute('aria-busy', 'true');
          children.replaceChildren();
          note(children, 'Carregando…');
          try { await loadDirectory(entry.path, children, generation); loaded = true; }
          catch (error) {
            children.replaceChildren();
            note(children, `${error.message} Clique na pasta para tentar novamente.`);
          } finally { button.disabled = false; busyIndicator(button, false); children.setAttribute('aria-busy', 'false'); }
        };
        button.setAttribute('aria-expanded', 'false');
        button.addEventListener('click', () => {
          if (loaded && !children.hidden) expanded(false);
          else void openDirectory();
        });
        if (expandedPaths.has(entry.path)) await openDirectory();
      }
    }
    if (result.truncated) note(list, 'Listagem limitada. Há mais itens nesta pasta do que o limite da interface permite exibir.');
  }

  /** A raiz do explorador: as pastas do disco, ou só os arquivos do processo escolhido nas abas. */
  async function mostrarRaiz(generation) {
    // A árvore não espera a lista de processos: sem uma aba de processo guardada, as duas leituras andam juntas.
    const processos = processosArea.carregar();
    if (!processosArea.ativaGuardada()) { await Promise.all([processos, loadDirectory('', $('files'), generation)]); }
    else await processos;
    if (generation !== treeGeneration) return;
    // Numa aba de processo, a área principal mostra o painel do processo e o explorador de pastas fica escondido; em Todos, é a árvore de sempre.
    const emProcesso = processosArea.ativo();
    $('project-panel').dataset.processo = emProcesso ? 'ativo' : '';
    if (emProcesso) processosArea.desenhar();
    else {
      $('proc-painel').hidden = true;
      if (processosArea.ativaGuardada() || $('files').children.length === 0) await loadDirectory('', $('files'), generation);
    }
  }

  async function refresh() {
    const generation = ++treeGeneration;
    $('refresh').disabled = true;
    $('refresh').textContent = 'Atualizando…';
    busyIndicator($('refresh'), true);
    $('files').setAttribute('aria-busy', 'true');
    $('files').replaceChildren();
    note($('files'), 'Carregando…');
    notice('Atualizando arquivos…');
    try {
      await mostrarRaiz(generation);
      if (generation === treeGeneration) notice('Projeto local · código editável localmente e editor de diagramas disponível.');
    } catch (error) {
      if (generation !== treeGeneration) return;
      $('files').replaceChildren();
      note($('files'), error.message);
      notice(error.message, true);
    } finally {
      if (generation === treeGeneration) { $('refresh').disabled = false; $('refresh').textContent = 'Atualizar'; busyIndicator($('refresh'), false); $('files').setAttribute('aria-busy', 'false'); }
    }
  }

  /** Releitura da árvore sem apagar a lista antes: usada quando o disco mudou por fora. */
  async function atualizarArvoreEmSilencio() {
    if (!workspace || $('refresh').disabled) return;
    const generation = ++treeGeneration;
    try { await mostrarRaiz(generation); } catch { /* a próxima consulta tenta de novo */ }
  }

  $('diagram-fullscreen').addEventListener('click', () => {
    void $('diagram-frame').requestFullscreen().catch(() => notice('Não foi possível abrir em tela cheia.', true));
  });
  addEventListener('pagehide', () => clearEditor(true));
  $('refresh').addEventListener('click', () => void refresh());
  $('reload-file').addEventListener('click', () => { if (selected) void openFile(selected, { reload: true }); });

  async function start() {
    if (!/^[a-f0-9]{64}$/.test(token)) {
      notice('Sessão ausente. Abra o endereço completo fornecido pelo fluigctl no terminal.', true);
      return;
    }
    try {
      if (await loadWorkspace()) { await refresh(); alteracoesArea?.start(); }
      try {
        const pending = JSON.parse(sessionStorage.getItem('fluigctl-export-operation') || 'null');
        if (pending?.session === token) exportOperation = pending.operation;
        else if (pending) sessionStorage.removeItem('fluigctl-export-operation');
      } catch { /* Recovery still works in the current page. */ }
      if (exportOperation && /^[a-f0-9]{32}$/.test(exportOperation)) { exportUnresolved = true; await recoverExport(); }
      await rmArea.restore();
      await importArea.restore();
    } catch (error) { notice(error.message, true); }
  }
  let serverCatalog = null, serverMode = 'create', serverBaseline = '', editingServer = null;
  function serverNotice(message, tone = 'info') {
    $('servers-status').textContent = message;
    $('servers-status').dataset.tone = tone;
  }
  function serverValues() {
    return {
      name: $('server-name').value, host: $('server-host').value, port: $('server-port').value,
      username: $('server-username').value, passwordEnv: $('server-password-env').value,
      ssl: $('server-ssl').checked, prod: $('server-prod').checked,
    };
  }
  function updateServerDraft() {
    serverDirty = !$('server-form').hidden && (JSON.stringify(serverValues()) !== serverBaseline || $('server-password').value.length > 0);
    $('server-draft').hidden = !serverDirty;
    $('server-tab-state').textContent = serverBusy ? ' · em andamento' : serverDirty ? ' · rascunho' : '';
    const name = $('server-name').value;
    $('server-password-env').placeholder = name ? `FLUIG_${name.toUpperCase().replace(/-/g, '_')}_PASSWORD` : 'Padrão do nome do servidor';
  }
  function serverActivity(operation = '') {
    serverOperation = operation;
    serverBusy = !!operation;
    $('server-fields').disabled = serverBusy;
    $('server-new').disabled = serverBusy || !serverCatalog;
    $('servers-refresh').disabled = serverBusy;
    $('servers-recovery').disabled = serverBusy;
    $('server-save').textContent = operation === 'saving' ? 'Validando e salvando…' : 'Validar e salvar';
    $('server-test').textContent = operation === 'testing' ? 'Testando…' : 'Testar conexão';
    busyIndicator($('server-save'), operation === 'saving');
    busyIndicator($('server-test'), operation === 'testing');
    busyIndicator($('servers-refresh'), operation === 'loading');
    $('server-form').setAttribute('aria-busy', String(serverBusy));
    $('servers-list').setAttribute('aria-busy', String(operation === 'loading'));
    for (const button of $('servers-list').querySelectorAll('button')) button.disabled = serverBusy || exportBusy || exportUnresolved;
    updateServerDraft();
    exportActivity();
  }
  const discardServer = async () => !serverDirty || askConfirmation({ title: 'Descartar o rascunho do servidor?', message: 'Os campos não salvos deste cadastro serão perdidos. O cadastro já gravado não será alterado.', accept: 'Descartar rascunho', danger: true });
  function hideServerForm() {
    $('server-form').reset();
    $('server-form').hidden = true;
    $('server-empty').hidden = false;
    editingServer = null;
    updateServerDraft();
    for (const button of $('servers-list').querySelectorAll('button')) button.setAttribute('aria-pressed', 'false');
  }
  async function editServer(server) {
    if (serverBusy || !(await discardServer()) || serverBusy) return;
    $('server-form').reset();
    serverMode = server ? 'edit' : 'create';
    editingServer = server?.name ?? null;
    for (const field of ['name', 'host', 'port', 'username', 'passwordEnv']) {
      const id = field === 'passwordEnv' ? 'password-env' : field;
      $(`server-${id}`).value = server?.[field] ?? (field === 'port' ? 443 : '');
    }
    $('server-name').readOnly = !!server;
    $('server-ssl').checked = server?.ssl ?? true;
    $('server-prod').checked = !!server?.prod;
    $('server-prod').disabled = !!server?.prod;
    $('server-heading').textContent = server ? `Editar ${server.name}` : 'Novo servidor';
    $('server-identity').textContent = server ? `Empresa ${server.companyId} · usuário ${server.userCode}. Identidade será conferida novamente.` : 'Empresa e código de usuário serão descobertos no login.';
    $('server-form').hidden = false;
    $('server-empty').hidden = true;
    $('servers-recovery').hidden = true;
    serverBaseline = JSON.stringify(serverValues());
    updateServerDraft();
    for (const button of $('servers-list').querySelectorAll('button')) button.setAttribute('aria-pressed', String(button.dataset.server === editingServer));
    serverNotice(server ? 'Edite os campos e valide antes de salvar. Senha vazia conserva a credencial atual.' : 'Preencha o endereço e o login. A conexão só será consultada após sua confirmação.');
    // Abrir um cadastro existente não põe o cursor num campo: uma tecla perdida não deve alterar um servidor real.
    (server ? $('server-heading') : $('server-name')).focus();
  }
  function renderServers() {
    $('servers-list').replaceChildren();
    $('server-count').textContent = String(serverCatalog.servers.length);
    for (const server of serverCatalog.servers) {
      const item = document.createElement('li'), button = document.createElement('button');
      button.type = 'button';
      button.className = 'server-card';
      button.disabled = serverBusy || exportBusy || exportUnresolved;
      button.dataset.server = server.name;
      button.setAttribute('aria-pressed', String(server.name === editingServer));
      const heading = document.createElement('span'), name = document.createElement('strong');
      heading.className = 'server-card-heading';
      name.textContent = server.name;
      heading.appendChild(name);
      if (server.prod) {
        const badge = document.createElement('span');
        badge.className = 'production-badge';
        badge.textContent = 'PRODUÇÃO';
        heading.appendChild(badge);
      }
      const address = document.createElement('span'), user = document.createElement('span');
      address.className = 'server-address';
      address.textContent = server.url;
      user.className = 'server-user';
      user.textContent = `Login: ${server.username}`;
      button.append(heading, address, user);
      button.addEventListener('click', () => editServer(server));
      item.appendChild(button);
      $('servers-list').appendChild(item);
    }
    if (!serverCatalog.servers.length) note($('servers-list'), 'Nenhuma conexão ainda. Use Novo servidor para começar.');
  }
  async function loadServers() {
    if (serverBusy || !(await discardServer()) || serverBusy) return;
    serverActivity('loading');
    $('servers-recovery').hidden = true;
    serverNotice('Carregando cadastro…', 'busy');
    try {
      serverCatalog = await api('/api/servers');
      hideServerForm();
      renderServers();
      $('server-empty-title').textContent = serverCatalog.servers.length ? 'Selecione uma conexão' : 'Seu primeiro servidor';
      $('server-empty-description').textContent = serverCatalog.servers.length ? 'Revise endereços e credenciais sem sair do seu projeto. Trocar de área preserva seus rascunhos.' : 'Use Novo servidor para cadastrar uma conexão. Nenhum login é feito ao abrir esta lista.';
      if (workspace) await loadWorkspace();
      serverNotice('Cadastro carregado. Selecione um servidor ou crie um novo.');
    } catch (error) {
      serverNotice(error.message, 'error');
      $('servers-recovery').hidden = false;
    } finally { serverActivity(); }
  }
  async function submitServer(save) {
    if (serverBusy || exportBusy || exportUnresolved || importArea?.blocks() || !serverCatalog || !$('server-form').reportValidity()) return;
    const values = serverValues();
    const target = `${values.ssl ? 'https' : 'http'}://${values.host}:${values.port}`;
    const body = {
      revision: serverCatalog.revision, mode: serverMode,
      name: values.name, host: values.host, port: Number(values.port), ssl: values.ssl,
      username: values.username, prod: values.prod,
      ...(values.passwordEnv ? { passwordEnv: values.passwordEnv } : {}),
      ...($('server-password').value ? { password: $('server-password').value } : {}),
    };
    const allow = await askConfirmation({ title: save ? 'Validar e salvar servidor?' : 'Testar conexão?', message: save
      ? 'Será feito login e consulta de sessão/usuário antes de salvar o cadastro global. Nenhum artefato será publicado.'
      : 'Será feito login e consulta de sessão/usuário. O cadastro não será salvo e nenhum artefato será publicado.',
      details: [['Servidor', values.name], ['Destino', target], ['Login', values.username], ['Ambiente', values.prod ? 'PRODUÇÃO' : 'Não marcado como produção']], accept: save ? 'Validar e salvar' : 'Testar conexão' });
    if (!allow || serverBusy || exportBusy || exportUnresolved || importArea?.blocks() || serverCatalog?.revision !== body.revision || serverMode !== body.mode || JSON.stringify(values) !== JSON.stringify(serverValues()) || (body.password || '') !== $('server-password').value) { delete body.password; return; }
    const hadPassword = !!body.password;
    $('server-password').value = '';
    $('servers-recovery').hidden = true;
    serverActivity(save ? 'saving' : 'testing');
    serverNotice(save ? 'Validando credenciais antes de salvar. Aguarde…' : 'Verificando login, sessão e identidade. Aguarde…', 'busy');
    // A lost acknowledgement can still mean the config changed. Revoke previews before sending.
    if (save) invalidateCatalog(true);
    try {
      const result = await api(`/api/servers/${save ? 'save' : 'test'}`, { method: 'POST', body, timeout: 20000 });
      $('server-identity').textContent = `Empresa ${result.companyId} · usuário ${result.userCode}${result.prod ? ' · PRODUÇÃO' : ''}`;
      if (save) {
        invalidateCatalog(true);
        // Only refresh metadata after an acknowledged save. Never retry the write.
        hideServerForm();
        serverCatalog = null;
        $('servers-list').replaceChildren();
        $('server-count').textContent = '—';
        $('server-empty-title').textContent = 'Cadastro salvo';
        $('server-empty-description').textContent = 'Credenciais validadas e cadastro atualizado. Nenhum artefato foi publicado.';
        try {
          serverCatalog = await api('/api/servers');
          renderServers();
          serverNotice(`Cadastro de ${values.name} salvo. Você já pode selecionar outra conexão.`, 'success');
        } catch {
          serverNotice('Cadastro salvo, mas não foi possível atualizar a lista. Recarregue o cadastro; não repita a gravação.', 'success');
          $('servers-recovery').hidden = false;
        }
      } else serverNotice(`Conexão confirmada · empresa ${result.companyId} · usuário ${result.userCode}. Nada foi salvo.${hadPassword ? ' Redigite a senha fornecida se quiser salvar.' : ' Salvar fará uma nova validação.'}`, 'success');
    } catch (error) {
      if (save) invalidateCatalog(true);
      const recovery = error.network && save ? ' O resultado da gravação pode ser incerto. Confira o cadastro antes de repetir.' : error.status === 409 ? ' Rascunho preservado. Recarregue o cadastro para revisar a versão atual.' : ' Os campos não secretos foram preservados.';
      serverNotice(error.message + recovery, 'error');
      $('servers-recovery').hidden = !(error.network || error.status === 409);
    } finally {
      delete body.password;
      serverActivity();
      if (save) await loadWorkspace();
    }
  }
  $('servers-refresh').addEventListener('click', () => void loadServers());
  $('servers-recovery').addEventListener('click', () => void loadServers());
  $('server-new').addEventListener('click', () => { if (serverCatalog) editServer(null); });
  $('server-cancel').addEventListener('click', async () => {
    if (serverBusy || !(await discardServer()) || serverBusy) return;
    hideServerForm();
    serverNotice('Edição fechada. Nenhuma alteração foi gravada.');
    $('server-new').focus();
  });
  $('server-form').addEventListener('input', updateServerDraft);
  $('server-form').addEventListener('change', updateServerDraft);
  $('server-form').addEventListener('submit', (event) => { event.preventDefault(); void submitServer(true); });
  $('server-test').addEventListener('click', () => void submitServer(false));

  let activeDiff = null, activeSideRows = null, diffPage = 0, diffChange = -1;
  const diffPageSize = 200;

  // Derive aligned, read-only cells from the same bounded lineDiff response.
  // No second diff algorithm and no unbounded LCS: one visual row pairs one
  // deletion with one insertion; remaining cells are explicitly one-sided.
  function comparisonSideRows(diff) {
    const rows = [];
    let deletes = [], inserts = [];
    const cell = (row, line) => row ? { line: row[line] ?? null, text: row.text, ending: row.ending } : null;
    const flush = () => {
      const count = Math.max(deletes.length, inserts.length);
      for (let index = 0; index < count; index++) {
        const left = deletes[index] || null, right = inserts[index] || null;
        rows.push({ kind: left && right ? 'changed' : left ? 'only-local' : 'only-remote', left, right });
      }
      deletes = []; inserts = [];
    };
    for (const row of diff.rows) {
      if (row.kind === 'equal') {
        flush();
        rows.push({ kind: 'equal', left: cell(row, 'oldLine'), right: cell(row, 'newLine') });
      } else if (row.kind === 'delete') deletes.push(cell(row, 'oldLine'));
      else inserts.push(cell(row, 'newLine'));
    }
    flush();
    return rows;
  }

  function appendSideCell(fragment, side, cell, kind) {
    const line = document.createElement('div');
    line.className = `diff-side-cell ${kind === 'equal' ? 'diff-equal' : kind === 'local' ? 'diff-delete' : kind === 'remote' ? 'diff-insert' : 'diff-empty'}`;
    line.dataset.side = side;
    line.dataset.label = side === 'local' ? 'LOCAL · WORKSPACE' : 'FLUIG · CONEXÃO';
    if (!cell) {
      line.setAttribute('aria-hidden', 'true');
      fragment.appendChild(line);
      return;
    }
    for (const [className, text] of [['diff-number', cell.line ?? ''], ['diff-sign', kind === 'equal' ? ' ' : side === 'local' ? '−' : '+'], ['diff-text', cell.text]]) {
      const part = document.createElement('span');
      part.className = className;
      part.textContent = String(text);
      line.appendChild(part);
    }
    if (cell.ending !== '\n') {
      const ending = document.createElement('span');
      ending.className = 'diff-ending';
      ending.textContent = cell.ending === '\r\n' ? 'CRLF' : cell.ending === '\r' ? 'CR' : 'Sem quebra final';
      line.appendChild(ending);
    }
    fragment.appendChild(line);
  }

  function diffPageRender() {
    if (!activeDiff || activeDiff.limited) return;
    const start = diffPage * diffPageSize, fragment = document.createDocumentFragment();
    if (activeSideRows) {
      const rows = activeSideRows.slice(start, start + diffPageSize);
      const local = document.createElement('div'), remote = document.createElement('div');
      local.className = 'diff-side-header'; local.textContent = $('diff-left-title').textContent;
      remote.className = 'diff-side-header'; remote.textContent = $('diff-right-title').textContent;
      fragment.append(local, remote);
      for (const row of rows) {
        appendSideCell(fragment, 'local', row.left, row.kind === 'equal' ? 'equal' : row.left ? 'local' : 'empty');
        appendSideCell(fragment, 'fluig', row.right, row.kind === 'equal' ? 'equal' : row.right ? 'remote' : 'empty');
      }
      $('diff-lines').replaceChildren(fragment);
      $('diff-page').textContent = `Página ${diffPage + 1} de ${Math.max(1, Math.ceil(activeSideRows.length / diffPageSize))} · ${activeSideRows.length} linhas`;
      $('diff-previous').disabled = diffPage === 0;
      $('diff-next').disabled = start + diffPageSize >= activeSideRows.length;
      $('diff-change').disabled = !activeDiff.added && !activeDiff.removed;
      return;
    }
    const rows = activeDiff.rows.slice(start, start + diffPageSize);
    for (const [index, row] of rows.entries()) {
      const line = document.createElement('div');
      line.className = `diff-line diff-${row.kind}`;
      line.dataset.row = String(start + index);
      for (const [className, text] of [['diff-number', row.oldLine ?? ''], ['diff-number', row.newLine ?? ''], ['diff-sign', { equal: ' ', delete: '−', insert: '+' }[row.kind]], ['diff-text', row.text]]) {
        const part = document.createElement('span');
        part.className = className;
        part.textContent = String(text);
        line.appendChild(part);
      }
      if (row.ending !== '\n') {
        const ending = document.createElement('span');
        ending.className = 'diff-ending';
        ending.textContent = row.ending === '\r\n' ? 'CRLF' : row.ending === '\r' ? 'CR' : 'Sem quebra final';
        line.appendChild(ending);
      }
      fragment.appendChild(line);
    }
    $('diff-lines').replaceChildren(fragment);
    $('diff-page').textContent = `Página ${diffPage + 1} de ${Math.max(1, Math.ceil(activeDiff.rows.length / diffPageSize))} · ${activeDiff.rows.length} linhas`;
    $('diff-previous').disabled = diffPage === 0;
    $('diff-next').disabled = start + diffPageSize >= activeDiff.rows.length;
    $('diff-change').disabled = !activeDiff.added && !activeDiff.removed;
  }
  function showDiff(local, remote, exporting = false) {
    const left = exporting ? 'Servidor atual' : 'Local · workspace', right = exporting ? 'Código local a enviar' : 'Fluig · conexão';
    $('diff-title').textContent = exporting ? `Diff · ${left} → ${right}` : `Diff · ${left} ↔ ${right}`;
    $('diff-legend').textContent = exporting
      ? `− ${left} / + ${right} · somente leitura`
      : '− Local / + Fluig · somente leitura';
    $('diff-left-title').textContent = `${left} · texto completo`;
    $('diff-right-title').textContent = `${right} · texto completo`;
    $('diff-left-text').setAttribute('aria-label', `Código ${left} completo`);
    $('diff-right-text').setAttribute('aria-label', `Código ${right} completo`);
    activeDiff = lineDiff(local, remote);
    activeSideRows = exporting || activeDiff.limited ? null : comparisonSideRows(activeDiff);
    $('diff-lines').classList.toggle('diff-side-by-side', !exporting);
    diffPage = 0;
    diffChange = -1;
    $('catalog-local').textContent = local;
    $('catalog-remote').textContent = remote;
    $('diff-texts').hidden = !activeDiff.limited;
    $('diff-lines').hidden = activeDiff.limited;
    $('diff-pagination').hidden = activeDiff.limited;
    $('diff-warning').hidden = !activeDiff.limited && !activeDiff.grouped;
    $('diff-warning').textContent = activeDiff.limited ? 'Diff detalhada limitada a 20.000 linhas no total. Os dois textos completos estão abaixo, sem truncamento.' : 'Trecho extenso: alterações agrupadas para manter a interface responsiva. Os conteúdos e números de linha são exatos, mas o agrupamento pode não ser mínimo.';
    $('diff-summary').textContent = activeDiff.limited ? 'Textos completos' : `−${activeDiff.removed} / +${activeDiff.added} linhas`;
    diffPageRender();
    $('code-diff').hidden = false;
    $('diff-lines').scrollTop = 0;
  }
  $('diff-previous').addEventListener('click', () => { diffPage--; diffPageRender(); $('diff-lines').scrollTop = 0; });
  $('diff-next').addEventListener('click', () => { diffPage++; diffPageRender(); $('diff-lines').scrollTop = 0; });
  $('diff-change').addEventListener('click', () => {
    const changes = activeDiff.rows.flatMap((row, index) => row.kind !== 'equal' && (index === 0 || activeDiff.rows[index - 1].kind === 'equal') ? [index] : []);
    diffChange = (diffChange + 1) % changes.length;
    const row = changes[diffChange];
    diffPage = Math.floor(row / diffPageSize);
    diffPageRender();
    const target = $('diff-lines').querySelector(`[data-row="${row}"]`) || $('diff-lines').querySelector('.diff-side-cell.diff-delete, .diff-side-cell.diff-insert');
    target?.scrollIntoView({ block: 'nearest' });
  });

  let catalogServers = null, catalogBusy = false, catalogGeneration = 0, comparisonPath = '';
  let comparisonState = 'idle', comparisonResult = null, comparisonContext = '';
  function datasetId(path) {
    return /^datasets\/(?:[^/]+\/)*([A-Za-z_][A-Za-z0-9_.-]{0,127})\.js$/.exec(path)?.[1] || '';
  }
  function catalogNotice(message, tone = 'info') {
    $('catalog-status').textContent = message;
    $('catalog-status').dataset.tone = tone;
  }
  function updateComparisonIdentity() {
    const target = comparisonResult?.server || workspace?.servers.find((server) => server.name === workspace.server);
    const localName = workspace?.project.name || $('project-name').textContent || 'Projeto local';
    const id = datasetId(comparisonPath);
    $('comparison-local-name').textContent = localName;
    $('comparison-local-path').textContent = comparisonPath || 'Nenhum dataset selecionado';
    $('comparison-remote-name').textContent = target?.name || 'Sem conexão · trabalho local';
    $('comparison-remote-address').textContent = target?.url || '';
    $('comparison-remote-artifact').textContent = id ? `Dataset CUSTOM ${id}` : 'Dataset CUSTOM não selecionado';
  }
  function clearComparison() {
    $('catalog-comparison').hidden = true;
    $('code-diff').hidden = true;
    activeDiff = null;
    activeSideRows = null;
    $('diff-lines').replaceChildren();
    $('diff-lines').classList.remove('diff-side-by-side');
    $('catalog-local').textContent = '';
    $('catalog-remote').textContent = '';
    $('comparison-actions').hidden = true;
    $('review-export').hidden = true;
    $('catalog-normalization').hidden = true;
    if (comparisonPath && selected === comparisonPath) $('code').hidden = false;
  }
  /**
   * State is explicit, never inferred from CSS. entering the task only resets
   * the read-only result; it never queries the Fluig.
   */
  function setComparisonState(state, title, message, tone = 'info') {
    comparisonState = state;
    if (state !== 'result' && state !== 'equal') {
      comparisonResult = null;
      comparisonContext = '';
    }
    $('comparison-state').dataset.state = state;
    $('comparison-state-title').textContent = title;
    $('comparison-state-message').textContent = message;
    $('comparison-actions').hidden = true;
    $('review-export').hidden = true;
    updateComparisonIdentity();
    catalogNotice(message, tone);
    reviewActivity();
  }
  function renderComparisonResult(result) {
    comparisonState = result.exact ? 'equal' : 'result';
    comparisonResult = result;
    comparisonContext = workspace?.revision || '';
    $('comparison-state').dataset.state = comparisonState;
    $('comparison-state-title').textContent = result.exact ? 'Nada a transferir' : 'Diferenças encontradas';
    $('comparison-state-message').textContent = result.exact
      ? 'O conteúdo local e o código no Fluig são idênticos byte a byte, incluindo BOM e fins de linha.'
      : result.status === 'equal'
        ? 'Textos diferentes, equivalentes pela normalização do CLI. Revise os bytes antes de transferir.'
        : 'Há diferenças. Somente leitura: esta comparação não autoriza transferência.';
    $('comparison-actions').hidden = result.exact;
    $('comparison-import').hidden = result.exact;
    $('review-export').hidden = result.exact;
    $('catalog-name').textContent = result.id;
    $('catalog-result').textContent = result.exact ? 'Código idêntico' : 'Há diferenças no código';
    $('catalog-result').dataset.tone = result.exact ? 'info' : 'warning';
    $('catalog-target').textContent = `${result.server.name} · ${result.server.url} · ${result.server.username}${result.server.prod ? ' · PRODUÇÃO' : ''}`;
    $('catalog-path').textContent = `Arquivo do projeto: ${result.path}`;
    $('catalog-description').textContent = result.description;
    showDiff(result.local, result.remote);
    $('catalog-normalization').hidden = result.status !== 'equal' || result.exact;
    $('code').hidden = true;
    $('catalog-comparison').hidden = false;
    updateComparisonIdentity();
    catalogNotice(`Comparação de ${result.id} concluída. Nenhum arquivo foi gravado.`, 'success');
    reviewActivity();
  }
  function invalidateCatalog(serversChanged = false) {
    invalidateExport();
    ++catalogGeneration;
    comparisonState = 'idle'; comparisonResult = null; comparisonContext = '';
    clearComparison();
    $('dataset-comparison').hidden = true;
    $('compare-dataset').setAttribute('aria-expanded', 'false');
    if (serversChanged) catalogServers = null;
    updateComparisonIdentity();
    updateReceiptNavigation();
    // A discarded export review must not leave an empty central task. A retained
    // receipt stays reachable through its explicit header navigation.
    if (activeTask === 'export' && !exportBusy && !exportUnresolved) setTask('file');
    catalogActivity(catalogBusy);
  }
  function catalogActivity(busy, operation = 'comparing') {
    catalogBusy = busy;
    $('compare-dataset').disabled = busy || contextBusy || !comparisonPath;
    $('catalog-query').disabled = busy || contextBusy || !workspace?.server || !comparisonPath || (!catalogServers && comparisonState !== 'error');
    $('comparison-import').disabled = busy || contextBusy || exportBusy || exportUnresolved || exportLocked || !comparisonFresh();
    $('review-export').disabled = busy || contextBusy || exportBusy || exportUnresolved || serverBusy || exportLocked || !comparisonFresh();
    contextActivity();
    $('catalog-query').textContent = busy && operation === 'comparing' ? 'Comparando…' : contextBusy ? 'Carregando contexto…' : 'Consultar versão no Fluig';
    busyIndicator($('catalog-query'), busy && operation === 'comparing');
    busyIndicator($('compare-dataset'), busy || contextBusy);
    $('catalog-source').setAttribute('aria-busy', String(busy || contextBusy));
    exportActivity();
  }
  function contextActivity() {
    const busy = contextBusy || fileBusy || catalogBusy || serverBusy || exportBusy || exportUnresolved || rmArea?.blocksContext() || importArea?.blocks();
    $('workspace-context').setAttribute('aria-busy', String(contextBusy));
    $('context-project').disabled = busy || !workspace;
    $('context-open').disabled = busy || !workspace;
    $('context-folder-submit').disabled = busy;
    $('catalog-server').disabled = busy || !workspace?.servers.length;
    busyIndicator($('context-open'), contextBusy);
    $('context-folder-form').setAttribute('aria-busy', String(contextBusy));
    rmArea?.contextActivity();
    importArea?.update();
    $('server-fields').disabled = serverBusy || exportBusy || exportUnresolved || !!importArea?.blocks();
    if (importArea?.blocks()) $('rms-fields').disabled = true;
    updateReceiptNavigation();
    updateArtifactAction();
    workbench?.update();
  }
  /** Os últimos clientes escolhidos (no máximo 6), do mais novo para o mais antigo; `atual` entra na frente. Só o navegador guarda. */
  function lembrarCliente(atual) {
    let lista = [];
    try { lista = JSON.parse(localStorage.getItem('fluigctl.clientes-recentes') || '[]').filter((n) => typeof n === 'string'); } catch { lista = []; }
    if (atual) lista = [atual, ...lista.filter((n) => n !== atual)].slice(0, 6);
    try { localStorage.setItem('fluigctl.clientes-recentes', JSON.stringify(lista)); } catch { /* sem armazenamento: a lista só não persiste */ }
    return lista;
  }
  function adoptWorkspace(next) {
    const previous = workspace, projectChanged = previous && previous.project.id !== next.project.id;
    const comparisonOpen = activeTask === 'comparison' && !$('dataset-comparison').hidden;
    const exportOpen = activeTask === 'export';
    const restoreExportReceipt = exportOpen && (!!lastExportReceipt || !!exportOperation) && (exportUnresolved || exportLocked);
    workspace = next;
    catalogServers = { servers: next.servers, revision: next.serversRevision };
    rmArea?.contextChanged(previous, next);
    if (!previous) rmArea?.carregarServidores();
    sqlArea?.contextChanged();
    apisArea?.contextChanged();
    apisRmArea?.contextChanged();
    if (previous && (previous.server !== next.server || previous.project.id !== next.project.id)) { diagArea?.contextChanged(); pendentesArea?.contextChanged(); processosArea?.contextChanged(); }
    if (previous && previous.revision !== next.revision) closeFormPreview();
    if (previous && previous.revision !== next.revision) {
      importArea?.contextChanged();
      invalidateCatalog();
      if (comparisonOpen && !projectChanged && comparisonPath) {
        $('dataset-comparison').hidden = false;
        $('dataset-export').hidden = true;
        $('compare-dataset').setAttribute('aria-expanded', 'true');
        setTask('comparison');
        setComparisonState('idle',
          workspace.server ? 'Consulta remota ainda não iniciada' : 'Escolha uma Conexão Fluig para comparar',
          workspace.server ? 'A conexão ou o contexto mudou. Confira o destino e use “Consultar versão no Fluig”. Selecionar uma conexão não inicia a consulta.' : 'Selecione uma Conexão Fluig no Contexto. O trabalho local continua disponível.',
          'info');
      } else if (exportOpen && !restoreExportReceipt && !projectChanged) setTask('file');
    }
    $('context-project').replaceChildren(...next.projects.map((project) => new Option(`${project.name} · ${project.path}`, project.path)));
    $('context-project').value = next.project.path;
    $('context-project').title = next.project.path;
    // Os clientes usados por último vêm primeiro (a troca no suporte é frequente). A lista é só do navegador, uma conveniência.
    const recentes = lembrarCliente(next.server);
    const opcao = (server) => new Option(`${server.name} · ${server.url}${server.prod ? ' · PRODUÇÃO' : ''}`, server.name);
    $('catalog-server').replaceChildren(new Option('Sem conexão · trabalho local', ''));
    const dosRecentes = recentes.map((nome) => next.servers.find((server) => server.name === nome)).filter(Boolean);
    if (dosRecentes.length) {
      const grupo = document.createElement('optgroup'); grupo.label = 'Usados por último';
      for (const server of dosRecentes) grupo.appendChild(opcao(server));
      $('catalog-server').appendChild(grupo);
    }
    const outros = next.servers.filter((server) => !dosRecentes.includes(server));
    if (outros.length) {
      const grupo = document.createElement('optgroup'); grupo.label = dosRecentes.length ? 'Os demais' : 'Conexões';
      for (const server of outros) grupo.appendChild(opcao(server));
      $('catalog-server').appendChild(grupo);
    }
    $('catalog-server').value = next.server || '';
    const target = next.servers.find((server) => server.name === next.server);
    const faixa = $('prod-banner'); faixa.hidden = !target?.prod; faixa.textContent = target?.prod ? `PRODUÇÃO · ${target.name} · ler é livre; escrever pede a senha` : '';
    $('context-environment').textContent = target ? target.prod ? 'PRODUÇÃO' : 'Não marcado como produção' : 'Local';
    $('context-environment').dataset.tone = target?.prod ? 'warning' : 'info';
    $('context-status').textContent = next.serversError || (target ? 'Consultas usam a Conexão Fluig. Publicações exigem revisão e confirmação.' : 'Arquivos locais disponíveis. Selecione uma Conexão Fluig para consultas remotas.');
    $('comparison-context').textContent = target ? `Conexão Fluig: ${target.name} · ${target.url}${target.prod ? ' · PRODUÇÃO' : ''}` : 'Selecione uma Conexão Fluig no Contexto para comparar.';
    $('project-name').textContent = next.project.name;
    document.title = `${next.project.name} — fluigctl`;
    if (projectChanged) {
      ++fileRequest; ++treeGeneration; alteracoesArea?.reset();
      fileBusy = false; selected = ''; comparisonPath = '';
      expandedPaths.clear(); clearEditor(); sourceArea?.closeAll();
      $('content').textContent = ''; $('file-name').textContent = 'Nenhum arquivo aberto';
      $('file-path').hidden = true; $('compare-dataset').hidden = true; $('export-dataset').hidden = true; $('reload-file').disabled = true;
      $('file-info').textContent = 'Selecione um arquivo no explorador (ou no painel do processo) para começar.';
      showFileState('empty', 'Explore seu projeto', 'Projeto ativo alterado. O servidor anterior foi desmarcado por segurança.');
      setTask('file');
    }
    updateComparisonIdentity();
    if (restoreExportReceipt && !projectChanged) showExportReceipt();
    updateReceiptNavigation();
    workbench?.update();
    return projectChanged;
  }
  async function loadWorkspace() {
    if (contextBusy) return false;
    contextBusy = true; contextActivity(); catalogActivity(catalogBusy);
    $('context-status').textContent = 'Carregando contexto local…';
    try {
      const changed = adoptWorkspace(await api('/api/context'));
      if (changed) await refresh();
      return true;
    } catch (error) { $('context-status').textContent = `${error.message} Atualize a página para recarregar o contexto; nenhuma operação será repetida.`; return false; }
    finally { contextBusy = false; contextActivity(); catalogActivity(catalogBusy); }
  }
  async function selectContext(kind, value) {
    if (!workspace || contextBusy || catalogBusy || serverBusy || fileBusy || exportBusy || exportUnresolved || rmArea?.blocksContext() || importArea?.blocks()) return;
    const previous = workspace;
    if (kind === 'server' && value === previous.server) return;
    const previousStatus = $('context-status').textContent;
    const progress = kind === 'project' ? 'Trocando projeto ativo…' : 'Selecionando servidor ativo…';
    $('context-status').textContent = progress;
    contextBusy = true; contextActivity(); catalogActivity(catalogBusy);
    try {
      if (kind === 'project') {
        if (!(await askConfirmation({ title: 'Trocar o projeto ativo?', message: 'O editor atual será encerrado e o servidor será desmarcado. Nenhum arquivo será transferido.', details: [['Pasta', value]], accept: 'Abrir projeto' })) || workspace !== previous) return;
        if (!(await canLeaveEditor(++fileRequest, 'trocar o projeto'))) return;
        if (!(await (sourceArea?.canLeaveAll('trocar o projeto') ?? true))) return;
      }
      const next = await api('/api/context', { method: 'POST', body: { revision: previous.revision, kind, value, ...(kind === 'server' ? { serversRevision: previous.serversRevision } : {}) }, timeout: 25000 });
      const changed = adoptWorkspace(next);
      if (changed) await refresh();
    } catch (error) {
      // Recover metadata only. A lost acknowledgement never retries selection or a transfer.
      try { const changed = adoptWorkspace(await api('/api/context')); if (changed) await refresh(); } catch { /* Keep old controls/version; scoped APIs will reject stale access. */ }
      $('context-status').textContent = `${error.message} Confira o contexto exibido antes de tentar novamente.`;
    } finally {
      if (workspace === previous) {
        $('context-project').value = previous.project.path; $('catalog-server').value = previous.server || '';
        if ($('context-status').textContent === progress) $('context-status').textContent = previousStatus;
      }
      contextBusy = false; contextActivity(); catalogActivity(catalogBusy);
    }
  }
  $('context-project').addEventListener('change', () => void selectContext('project', $('context-project').value));
  $('catalog-server').addEventListener('change', () => void selectContext('server', $('catalog-server').value || null));
  $('context-folder-form').addEventListener('submit', (event) => {
    event.preventDefault();
    if (!$('context-folder-form').reportValidity()) return;
    // Close the switcher before asking for the project-change confirmation so
    // two modal dialogs are never stacked.
    $('workspace-dialog').close();
    $('context-open').focus();
    void selectContext('project', $('context-folder').value);
  });
  async function openComparisonTask() {
    if (sourceArea?.hasDirty()) { notice('Salve ou descarte as alterações do arquivo antes de comparar.', true); return; }
    const path = comparisonPath, generation = catalogGeneration;
    if (!path) return;
    $('dataset-comparison').hidden = false;
    $('dataset-export').hidden = true;
    $('compare-dataset').setAttribute('aria-expanded', 'true');
    setTask('comparison');
    setComparisonState('idle',
      workspace?.server ? 'Consulta remota ainda não iniciada' : 'Escolha uma Conexão Fluig para comparar',
      workspace?.server ? 'Abrir esta tarefa ou selecionar uma conexão não consulta o Fluig. Use “Consultar versão no Fluig”.' : 'Selecione uma Conexão Fluig no Contexto. O trabalho local continua disponível.',
      'info');
    exportActivity();
    $('dataset-review').scrollIntoView({ block: 'nearest' });
    const loaded = await loadWorkspace();
    // A query started by the user while metadata was still loading owns the
    // result. Never reset it from this late entry continuation.
    if (!loaded || generation !== catalogGeneration || comparisonPath !== path || activeTask !== 'comparison' || comparisonState !== 'idle') return;
    setComparisonState('idle',
      workspace?.server ? 'Consulta remota ainda não iniciada' : 'Escolha uma Conexão Fluig para comparar',
      workspace?.server ? 'A consulta só começa em “Consultar versão no Fluig”. Ela é somente leitura e não autoriza escrita.' : 'Selecione uma Conexão Fluig no Contexto. O trabalho local continua disponível.',
      'info');
    exportActivity();
    if (!workspace?.server) $('catalog-server').focus();
  }
  async function queryCatalog(event) {
    event?.preventDefault();
    if (catalogBusy || contextBusy || exportBusy || exportUnresolved || exportLocked || importArea?.blocks() || !workspace?.server || !comparisonPath || !$('catalog-source').reportValidity()) return;
    if (!catalogServers) {
      // After a stale-configuration refusal, the explicit query action may reload
      // metadata only. It never starts a remote read from a selection change.
      const path = comparisonPath;
      if (!(await loadWorkspace()) || comparisonPath !== path || !catalogServers || !workspace?.server) return;
    }
    const path = comparisonPath, id = datasetId(path), context = workspace.revision;
    const target = catalogServers.servers.find((server) => server.name === workspace.server);
    if (!target || !id) return;
    const generation = ++catalogGeneration;
    clearComparison();
    setComparisonState('loading', 'Consultando versão no Fluig…', `Lendo ${id} somente para comparação. Nenhum arquivo será gravado.`, 'busy');
    catalogActivity(true);
    try {
      const listing = await api('/api/catalog/datasets/list', { method: 'POST', body: { server: target.name, revision: catalogServers.revision }, timeout: 25000 });
      if (generation !== catalogGeneration || context !== workspace?.revision || selected !== path || comparisonPath !== path) return;
      if (!listing.items.some((item) => item.id === id && item.importable)) throw new Error(`O dataset ${id} não está disponível como CUSTOM neste servidor. Nenhum arquivo foi gravado.`);
      catalogNotice(`Carregando o código remoto de ${id}…`, 'busy');
      const result = await api('/api/catalog/datasets/prepare', { method: 'POST', body: { catalog: listing.catalog, id }, timeout: 25000 });
      if (generation !== catalogGeneration || context !== workspace?.revision || selected !== path || comparisonPath !== path) return;
      if (result.path !== path || result.local === null) throw new Error('O arquivo local mudou de destino ou foi removido durante a consulta. Reabra o arquivo no projeto antes de comparar.');
      renderComparisonResult(result);
    } catch (error) {
      if (generation !== catalogGeneration) return;
      if (error.status === 409) catalogServers = null;
      setComparisonState('error', 'Não foi possível ler a versão remota', error.message + (error.status === 409 ? ' Use Comparar com servidor para recarregar o cadastro, selecione o servidor e inicie uma nova comparação.' : ''), 'error');
    } finally { catalogActivity(false); }
  }
  $('compare-dataset').addEventListener('click', () => {
    if (catalogBusy || exportBusy || exportUnresolved || exportLocked || !comparisonPath) return;
    invalidateExport();
    void openComparisonTask();
  });
  $('comparison-close').addEventListener('click', () => {
    invalidateCatalog();
    setTask('file');
    $('comparison-actions').hidden = true;
    $('review-export').hidden = true;
    (catalogBusy ? $('reload-file') : $('compare-dataset')).focus();
  });
  $('catalog-source').addEventListener('submit', (event) => void queryCatalog(event));

  function rememberExport(operation) {
    try { if (operation) sessionStorage.setItem('fluigctl-export-operation', JSON.stringify({ session: token, operation })); else sessionStorage.removeItem('fluigctl-export-operation'); } catch { /* No automatic retry when storage is unavailable. */ }
  }
  function exportNotice(message, tone = 'info') { $('export-status').textContent = message; $('export-status').dataset.tone = tone; }
  function reviewActivity() {
    const exporting = !$('dataset-export').hidden, comparing = !$('dataset-comparison').hidden;
    const differing = comparing && comparisonState === 'result' && !!comparisonResult && !comparisonResult.exact;
    const receiptState = $('dataset-export').dataset.state;
    // A terminal receipt may still offer a new preparation (the domain already
    // did this); an unresolved receipt or an old receipt beside a live plan must
    // not expose any write action from the receipt view.
    const receiptBlocksActions = exportShowingReceipt && (!['verified', 'failed'].includes(receiptState) || !!exportPlan);
    $('dataset-review').setAttribute('aria-busy', String(exporting ? exportBusy : catalogBusy || contextBusy));
    $('catalog-source').hidden = !comparing || exporting;
    $('export-actions').hidden = !exporting;
    $('export-steps').hidden = !exporting;
    $('review-title').textContent = exporting ? 'Publicar no Fluig' : comparisonPath.split('/').at(-1) || 'Comparar com servidor';
    $('review-kind').textContent = exporting ? 'Atualização existente' : 'Somente leitura';
    const target = (exporting ? reviewExportTarget?.server : null) || workspace?.servers.find((item) => item.name === workspace.server);
    const path = exporting ? reviewExportTarget?.path || comparisonPath : comparisonPath;
    // The comparison identity strip already names local and remote destinations;
    // the repeated full-path sentence stays in the DOM for export review only.
    $('review-destination').hidden = !exporting;
    $('review-destination').textContent = exporting
      ? target ? `Origem: ${reviewExportTarget?.project || workspace?.project.path || 'Workspace'} / ${path} → Destino: Fluig / ${target.name} / ${target.url} / ${datasetId(path)}${target.prod ? ' · PRODUÇÃO' : ''}` : 'Selecione uma Conexão Fluig no Contexto.'
      : `Local: ${workspace?.project.path || 'Workspace'} / ${path || 'dataset não selecionado'} ↔ Fluig: ${target ? `${target.name} / ${target.url} / ${datasetId(path)}${target.prod ? ' · PRODUÇÃO' : ''}` : 'sem conexão'}`;
    const publishing = exportShowingReceipt || (exportBusy && exportPhase === 'execute') || receiptState === 'verified' || exportUnresolved || exportLocked;
    const step = publishing ? 'publish' : exportPlan ? 'review' : 'prepare';
    for (const item of $('export-steps').children) {
      if (item.dataset.step === step) item.setAttribute('aria-current', 'step'); else item.removeAttribute('aria-current');
    }
    $('export-help').hidden = receiptBlocksActions || !!exportPlan || exportUnresolved || exportLocked || receiptState === 'verified';
    $('comparison-actions').hidden = !differing;
    $('comparison-import').hidden = !differing;
    $('review-export').hidden = !differing;
    $('comparison-import').disabled = !differing || catalogBusy || contextBusy || exportBusy || exportUnresolved || serverBusy || exportLocked || !comparisonFresh();
    $('review-export').disabled = !differing || catalogBusy || contextBusy || exportBusy || exportUnresolved || serverBusy || exportLocked || !comparisonFresh();
    $('export-prepare').hidden = receiptBlocksActions || (!!exportPlan && !exportPlan.equal) || (exportBusy && exportPhase === 'execute') || exportUnresolved || exportLocked;
    $('export-prepare').textContent = exportPlan?.equal ? 'Atualizar revisão' : receiptState === 'verified' ? 'Preparar nova exportação' : 'Preparar exportação';
    $('export-execute').hidden = receiptBlocksActions || ((!exportPlan || exportPlan.equal) && !(exportBusy && exportPhase === 'execute'));
    $('compare-dataset').setAttribute('aria-expanded', String(comparing));
    if (comparing || exporting) $('code').hidden = true;
  }
  function exportActivity() {
    reviewActivity();
    const active = exportBusy || exportUnresolved || importArea?.blocks(), busy = active || contextBusy || fileBusy || catalogBusy || serverBusy;
    $('export-dataset').disabled = busy || !comparisonPath;
    $('export-dataset').setAttribute('aria-expanded', String(!$('dataset-export').hidden));
    $('export-prepare').disabled = active || contextBusy || fileBusy || catalogBusy || serverBusy || exportLocked || !workspace?.server || !comparisonPath;
    $('export-execute').disabled = busy || exportLocked || !exportPlan || exportPlan.equal;
    $('export-close').disabled = active;
    $('compare-dataset').disabled = busy || !comparisonPath;
    $('catalog-query').disabled = busy || !workspace?.server || !comparisonPath || (!catalogServers && comparisonState !== 'error');
    $('reload-file').disabled = active || fileBusy || !selected;
    $('server-fields').disabled = serverBusy || active;
    $('server-new').disabled = serverBusy || active || !serverCatalog;
    for (const button of $('servers-list').querySelectorAll('button')) button.disabled = serverBusy || active;
    $('export-recover').hidden = !exportOperation;
    busyIndicator($('export-prepare'), exportBusy && exportPhase === 'prepare');
    busyIndicator($('export-execute'), exportBusy && exportPhase === 'execute');
    $('export-execute').textContent = exportBusy && exportPhase === 'execute' ? 'Publicando…' : 'Publicar…';
    $('dataset-export').setAttribute('aria-busy', String(exportBusy));
    contextActivity();
  }
  function invalidateExport() {
    ++exportGeneration;
    const old = exportPlan; exportPlan = null;
    exportShowingReceipt = false;
    if (old) void api('/api/exports/dataset/discard', { method: 'POST', body: { operation: old.operation } }).catch(() => {});
    if (!exportBusy && !exportUnresolved) {
      $('dataset-export').hidden = true;
      if (!exportLocked) { reviewExportTarget = null; $('dataset-export').dataset.state = ''; $('export-target').textContent = ''; $('export-description').textContent = ''; $('export-expiry').textContent = ''; $('export-command').hidden = true; $('export-backup').hidden = true; $('export-details').open = false; }
    }
    exportActivity();
  }
  function exportTarget(result) {
    reviewExportTarget = result;
    $('export-target').textContent = `Destino confirmado: ${result.project} · ${result.path} → ${result.server.name} · ${result.server.url} · ${result.server.username}`;
  }
  function currentExportReceipt() {
    if (!lastExportReceipt) return null;
    // A newer operation identity must never inherit the previous target/state.
    if (exportOperation && lastExportReceipt.operation !== exportOperation) return null;
    return lastExportReceipt;
  }
  /** Presentation-only receipt; lifecycle state belongs to exportReceipt(). */
  function renderExportReceipt(result) {
    exportShowingReceipt = true;
    $('dataset-export').hidden = false;
    $('dataset-comparison').hidden = true;
    if (result.server) exportTarget(result);
    else { reviewExportTarget = null; $('export-target').textContent = 'Alvo original indisponível nesta sessão.'; }
    $('dataset-export').dataset.state = result.state;
    $('export-backup').textContent = result.backup ? `Cópia anterior: ${result.backup}` : '';
    $('export-backup').hidden = !result.backup;
    $('export-description').textContent = '';
    $('export-expiry').textContent = '';
    $('export-command').hidden = true;
    exportNotice(result.message, result.state === 'verified' ? 'success' : result.state === 'executing' || result.state === 'prepared' ? 'busy' : 'error');
    exportActivity();
  }
  function renderExportUnknown(operation, text) {
    // Only metadata from this exact operation may be reused. Never borrow the
    // Fluig connection currently selected in the header as the old target.
    const known = lastExportReceipt?.operation === operation ? lastExportReceipt : null;
    exportShowingReceipt = true;
    $('dataset-export').hidden = false;
    $('dataset-comparison').hidden = true;
    if (known?.server) exportTarget(known);
    else { reviewExportTarget = null; $('export-target').textContent = 'Alvo original indisponível: os dados desta exportação não foram recuperados nesta sessão.'; }
    $('dataset-export').dataset.state = 'unknown';
    $('export-backup').textContent = known?.backup ? `Cópia anterior: ${known.backup}` : '';
    $('export-backup').hidden = !known?.backup;
    $('export-description').textContent = '';
    $('export-expiry').textContent = '';
    $('export-command').hidden = true;
    exportNotice(text, 'error');
    exportActivity();
  }
  /** Restore the reviewed plan after visiting a retained receipt. */
  function renderExportPlan() {
    if (!exportPlan) return false;
    exportShowingReceipt = false;
    $('dataset-export').hidden = false;
    $('dataset-comparison').hidden = true;
    $('dataset-export').dataset.state = '';
    exportTarget(exportPlan);
    setCreateDescription(exportPlan.description, exportPlan.action === 'create', true);
    $('export-description').textContent = exportPlan.action === 'create' ? `Dataset novo: será criado com a descrição "${exportPlan.description}".` : `Descrição preservada: ${exportPlan.description}`;
    $('export-expiry').textContent = `Preparação válida até ${new Date(exportPlan.expiresAt).toLocaleTimeString()}. O código remoto e a descrição serão conferidos novamente antes do envio. O Fluig não oferece bloqueio contra publicações externas simultâneas.`;
    $('export-command').hidden = true;
    showDiff(exportPlan.remote, exportPlan.local, true);
    $('code').hidden = true;
    exportNotice(exportPlan.equal ? 'O código já é exatamente igual. Nenhum envio é necessário.' : exportPlan.action === 'create' ? 'Dataset novo: revise o código abaixo. Criar enviará o conteúdo local para o destino confirmado.' : 'Revise as alterações abaixo. Publicar substituirá o código do servidor pelo código local.');
    exportActivity();
    return true;
  }
  function renderExportIdle() {
    exportShowingReceipt = false;
    $('dataset-export').hidden = false;
    $('dataset-comparison').hidden = true;
    $('dataset-export').dataset.state = '';
    reviewExportTarget = null;
    $('export-target').textContent = '';
    $('export-description').textContent = '';
    $('export-expiry').textContent = '';
    $('export-command').hidden = true;
    $('export-backup').hidden = true;
    setCreateDescription(datasetId(comparisonPath) || '', true, false);
    exportNotice(workspace?.server ? 'Prepare a exportação para revisar fonte, descrição e destino antes de publicar.' : 'Selecione uma Conexão Fluig no Contexto. A fonte local não será alterada.');
    exportActivity();
    return true;
  }
  function exportReceipt(result) {
    exportStatusUnknown = false;
    lastExportReceipt = result;
    exportBusy = result.state === 'executing';
    exportPhase = exportBusy ? 'execute' : '';
    exportUnresolved = !['verified', 'failed', 'uncertain'].includes(result.state);
    exportLocked = result.state === 'uncertain';
    exportOperation = exportUnresolved ? result.operation : null;
    rememberExport(exportUnresolved || exportLocked ? result.operation : null);
    renderExportReceipt(result);
    setTask('export');
    updateReceiptNavigation();
  }
  /** Presentation-only receipt; never reads status or discards a plan. */
  function presentExportReceipt() {
    if (!exportOperation && !lastExportReceipt) return false;
    const retained = currentExportReceipt();
    if (exportStatusUnknown) renderExportUnknown(exportOperation, 'Resultado ainda não consultado. Use Consultar resultado; não reenvie.');
    else if (retained) renderExportReceipt(retained);
    else renderExportUnknown(exportOperation, 'Resultado ainda não consultado. Use Consultar resultado; não reenvie.');
    setTask('export');
    $('dataset-review').scrollIntoView({ block: 'nearest' });
    return true;
  }
  /** Presentation-only navigation; returns a restore handle for prior work. */
  function showExportReceipt() {
    if (!exportOperation && !lastExportReceipt) return null;
    const previous = { plan: exportPlan, idle: activeTask === 'export' && !exportPlan && !exportUnresolved && !exportLocked, showingReceipt: exportShowingReceipt };
    if (!presentExportReceipt()) return null;
    return () => {
      // A plan captured by the detour is only restorable while it is still the
      // same live preparation. Context/TTL invalidation must fall back instead
      // of leaving an empty export task or a hidden authorization.
      if (previous.plan) return exportPlan === previous.plan ? renderExportPlan() : false;
      if (previous.idle) return renderExportIdle();
      if (previous.showingReceipt) return true;
      exportShowingReceipt = false;
      return true;
    };
  }
  function exportOperationsSnapshot() {
    const retained = currentExportReceipt();
    const operation = exportOperation || retained?.operation || null;
    if (!retained && !operation) return null;
    return {
      domain: 'export',
      state: exportStatusUnknown ? 'unknown' : retained?.state || 'unknown',
      operation,
      artifact: retained?.id || null,
      target: retained?.server ? {
        from: `${retained.project} / ${retained.path}`,
        to: `Fluig / ${retained.server.name} · ${retained.server.url}`,
      } : null,
    };
  }
  async function recoverExport() {
    if (!exportOperation) return;
    const operation = exportOperation;
    $('export-recover').disabled = true;
    busyIndicator($('export-recover'), true);
    try { exportReceipt(await api(`/api/exports/dataset/status?operation=${encodeURIComponent(operation)}`)); }
    catch {
      exportBusy = false; exportPhase = ''; exportUnresolved = true; exportStatusUnknown = true;
      renderExportUnknown(operation, 'Resultado não confirmado. Não reenvie: use Consultar resultado ou confira o servidor. Uma nova preparação invalida a autorização anterior, mas não cancela um envio já iniciado.');
    } finally { $('export-recover').disabled = false; busyIndicator($('export-recover'), false); }
  }
  function setCreateDescription(value, visible = true, disabled = false) {
    $('export-create-description-field').hidden = !visible;
    $('export-create-description').value = value || '';
    $('export-create-description').disabled = disabled;
  }
  async function prepareExport(options = {}) {
    if (exportBusy || contextBusy || catalogBusy || serverBusy || importArea?.blocks() || exportLocked || exportUnresolved || !comparisonPath || !workspace?.server) return;
    const fromComparison = options.fromComparison === true;
    if (fromComparison && (!comparisonResult || comparisonResult.exact || !comparisonFresh() || comparisonResult.path !== comparisonPath || selected !== comparisonPath)) {
      setComparisonState('error', 'Comparação desatualizada', 'Consulte novamente a versão no Fluig antes de iniciar a publicação. Nenhuma preparação foi criada.', 'error');
      return;
    }
    const path = fromComparison ? comparisonResult.path : comparisonPath, context = workspace.revision;
    const target = workspace.servers.find((item) => item.name === workspace.server);
    if (!target || exportUnresolved) return;
    invalidateExport();
    const generation = ++exportGeneration;
    if (fromComparison) {
      ++catalogGeneration;
      comparisonState = 'idle'; comparisonResult = null; comparisonContext = '';
      clearComparison();
    }
    $('dataset-comparison').hidden = true; $('dataset-export').hidden = false;
    setTask('export');
    setCreateDescription($('export-create-description').value || datasetId(path) || '', true, false);
    $('export-command').hidden = true; $('export-expiry').textContent = ''; $('export-description').textContent = '';
    // The previous plan's diff is not the one being prepared now.
    $('code-diff').hidden = true;
    exportTarget({ project: workspace.project.path, path, server: target });
    exportBusy = true; exportPhase = 'prepare'; exportActivity(); exportNotice('Consultando o destino e preparando o código exato a enviar…', 'busy');
    try {
      const description = $('export-create-description').value.trim();
      const result = await api('/api/exports/dataset/prepare', { method: 'POST', body: { path, ...(description ? { description } : {}) }, timeout: 40000 });
      if (generation !== exportGeneration || context !== workspace.revision || comparisonPath !== path) {
        if (result.operation) void api('/api/exports/dataset/discard', { method: 'POST', body: { operation: result.operation } }).catch(() => {});
        exportNotice('O contexto mudou durante a preparação. Nada foi enviado. Prepare novamente.', 'error'); return;
      }
      if (result.blocked) {
        $('export-command').hidden = false; $('export-command').textContent = `${result.dryRunCommand}\n${result.command}`;
        exportNotice(result.message, 'error'); return;
      }
      exportPlan = { ...result, context }; exportOperation = null; exportUnresolved = false; rememberExport(null);
      exportTarget(result);
      setCreateDescription(result.description, result.action === 'create', true);
      $('export-description').textContent = result.action === 'create' ? `Dataset novo: será criado com a descrição "${result.description}".` : `Descrição preservada: ${result.description}`;
      $('export-expiry').textContent = `Preparação válida até ${new Date(result.expiresAt).toLocaleTimeString()}. O código remoto e a descrição serão conferidos novamente antes do envio. O Fluig não oferece bloqueio contra publicações externas simultâneas.`;
      showDiff(result.remote, result.local, true); $('code').hidden = true;
      exportNotice(result.equal ? 'O código já é exatamente igual. Nenhum envio é necessário.' : result.action === 'create' ? 'Dataset novo: revise o código abaixo. Criar enviará o conteúdo local para o destino confirmado.' : 'Revise as alterações abaixo. Publicar substituirá o código do servidor pelo código local.');
    } catch (error) {
      if (error.status === 409) await loadWorkspace();
      exportNotice(`${error.message} Nenhuma publicação foi solicitada nesta preparação.`, 'error');
    } finally { exportBusy = false; exportPhase = ''; exportActivity(); }
  }
  function expireExport() {
    invalidateExport(); clearComparison(); $('dataset-export').hidden = false;
    exportNotice('A preparação expirou. Prepare novamente.', 'error'); exportActivity();
  }
  async function executeExport() {
    const plan = exportPlan;
    if (!plan || exportBusy || exportUnresolved || importArea?.blocks() || exportLocked || contextBusy || serverBusy || catalogBusy || comparisonPath !== plan.path || workspace.revision !== plan.context) return;
    if (Date.now() >= plan.expiresAt) { expireExport(); return; }
    if (!(await askConfirmation({ title: plan.action === 'create' ? 'Criar dataset no servidor?' : 'Publicar dataset existente?', message: plan.action === 'create'
      ? `O dataset ainda não existe no destino. Ele será criado com o código local revisado e a descrição padrão "${plan.description}". Nenhum dataset será executado.`
      : 'O código atual do servidor será substituído pelo código local revisado. A descrição será preservada e uma cópia privada do código anterior será guardada. O dataset não será executado.',
      details: [['Projeto', plan.project], ['Arquivo', plan.path], ['Dataset', plan.id], ['Servidor', plan.server.name], ['Destino', plan.server.url], ['Login', plan.server.username]], accept: plan.action === 'create' ? 'Criar dataset' : 'Publicar dataset', danger: true }))) return;
    if (exportPlan !== plan || exportBusy || exportUnresolved || importArea?.blocks() || exportLocked || contextBusy || serverBusy || catalogBusy || comparisonPath !== plan.path || workspace.revision !== plan.context) return;
    if (Date.now() >= plan.expiresAt) { expireExport(); return; }
    exportPlan = null;
    // The snapshot must say "executing" while the dispatch is in flight, never
    // borrow a previous verified receipt or invent progress.
    exportReceipt({ ...plan, operation: plan.operation, state: 'executing', message: 'Revalidando e exportando para o destino confirmado. Não feche a página…' });
    try { exportReceipt(await api('/api/exports/dataset/execute', { method: 'POST', body: { operation: plan.operation }, timeout: 40000 })); }
    catch { await recoverExport(); }
  }
  $('export-dataset').addEventListener('click', () => {
    if (sourceArea?.hasDirty()) { notice('Salve ou descarte as alterações do arquivo antes de exportar.', true); return; }
    if (exportBusy || exportUnresolved || exportLocked || catalogBusy || contextBusy || !comparisonPath) {
      if (exportLocked || exportUnresolved) showExportReceipt();
      return;
    }
    const path = comparisonPath;
    setCreateDescription(datasetId(path) || '', true, false);
    invalidateCatalog();
    void loadWorkspace().then((loaded) => {
      if (!loaded || path !== comparisonPath) return;
      $('dataset-export').hidden = false;
      $('dataset-comparison').hidden = true;
      setTask('export');
      if (!exportLocked) exportNotice(workspace.server ? 'Prepare a exportação para revisar fonte, descrição e destino antes de publicar.' : 'Selecione uma Conexão Fluig no Contexto. A fonte local não será alterada.');
      exportActivity(); $('dataset-review').scrollIntoView({ block: 'nearest' });
    });
  });
  $('review-export').addEventListener('click', () => void prepareExport({ fromComparison: true }));
  $('export-close').addEventListener('click', () => {
    if (exportBusy || exportUnresolved) return;
    // Operações restores the exact prior area/task and any reviewed plan.
    if (returnFromOperationReceipt()) return;
    invalidateExport();
    clearComparison();
    setTask('file');
    ($('export-dataset').hidden ? $('refresh') : $('export-dataset')).focus();
  });
  $('export-prepare').addEventListener('click', () => void prepareExport());
  $('export-execute').addEventListener('click', () => void executeExport());
  $('export-recover').addEventListener('click', () => void recoverExport());

  sqlArea = initSql({ $, api, askConfirmation, context: () => workspace?.server });
  diagArea = initDiag({ $, api, context: () => workspace?.server });
  initParaAgente({ $, api, aoEnviar: () => pendentesArea?.recarregar() });
  $('pedir-revisao').addEventListener('click', () => document.dispatchEvent(new CustomEvent('fluigctl:para-agente', { detail: { tipo: 'revisar', arquivo: selected, ...(workspace?.server ? { servidor: workspace.server } : {}) } })));
  apisArea = initApis({ $, api, askConfirmation, conexao: () => workspace?.server });
  apisRmArea = initApis({ $, api, conexao: () => $('rmf-server').value, prefixo: 'apisrm', rota: '/api/rm/apis', servidores: () => api('/api/rm/servers'), opcaoCli: 'rm', rotuloConexao: 'Conexão RM' });
  $('rmf-server').addEventListener('change', () => apisRmArea?.contextChanged());
  pendentesArea = initPendentes({ $, api, conexao: () => workspace?.server, projeto: () => workspace?.project.path });
  atividadeArea = initAtividade({ $, api, ehProducao: (nome) => !!catalogServers?.servers.find((s) => s.name === nome)?.prod, projeto: () => workspace?.project.path });
  // Canal SSE autenticado por cabeçalho Bearer (sem token em URL): atualiza Pendentes, Política e Atividade na hora.
  (function ouvirEventos() {
    let atraso = 1500;
    async function conectar() {
      try {
        const res = await fetch('/api/events', { headers: { authorization: `Bearer ${token}` }, cache: 'no-store' });
        if (!res.ok || !res.body) throw new Error('sse');
        atraso = 1500;
        const leitor = res.body.getReader(), dec = new TextDecoder();
        let resto = '';
        for (;;) {
          const { done, value } = await leitor.read();
          if (done) break;
          resto += dec.decode(value, { stream: true });
          const blocos = resto.split('\n\n');
          resto = blocos.pop() ?? '';
          for (const bloco of blocos) {
            const linha = bloco.split('\n').find((l) => l.startsWith('data:'));
            if (!linha) continue;
            try {
              const { canal } = JSON.parse(linha.slice(5).trim());
              if (canal === 'pendentes') pendentesArea?.recarregar();
              else if (canal === 'atividade') atividadeArea?.recarregar();
              else if (canal === 'politica') pendentesArea?.recarregarPolitica();
            } catch { /* quadro ignorado */ }
          }
        }
      } catch { /* fallback: o polling das abas cobre enquanto reconecta */ }
      setTimeout(() => { if (!document.hidden) void conectar(); else document.addEventListener('visibilitychange', () => void conectar(), { once: true }); }, atraso);
      atraso = Math.min(atraso * 2, 15_000);
    }
    void conectar();
  })();
  rmArea = initRm({ $, api, askConfirmation, workspace: () => workspace, session: token, onActivity: contextActivity, contextReady: () => !!workspace && !contextBusy && !importArea?.blocks(), onReceiptClose: returnFromOperationReceipt });
  importArea = initDatasetImport({ $, api, askConfirmation, workspace: () => workspace, session: token,
    ready: () => !!workspace && !contextBusy && !fileBusy && !catalogBusy && !serverBusy && !exportBusy && !exportUnresolved && !rmArea?.blocksContext(),
    changed: exportActivity,
    showTask: (task, options) => setTask(task, options),
    leaveTask: leaveImportTask,
    onReceiptClose: returnFromOperationReceipt,
    imported: async (path) => {
      const context = workspace?.revision;
      expandedPaths.add('datasets'); const parent = path.slice(0, path.lastIndexOf('/')); expandedPaths.add(parent); await refresh();
      if (workspace?.revision === context && selected === path) {
        if (comparisonResult && comparisonPath === path) invalidateCatalog();
        showFileState('info', 'Arquivo atualizado pela importação', 'Use Reler arquivo para abrir a versão atual do disco.');
      }
    },
  });
  $('comparison-import').addEventListener('click', () => {
    if (sourceArea?.hasDirty()) { notice('Salve ou descarte as alterações do arquivo antes de importar.', true); return; }
    if (catalogBusy || exportBusy || exportUnresolved || exportLocked || !comparisonFresh() || !comparisonResult || comparisonResult.exact) return;
    void importArea.open(comparisonResult.id, { returnTo: 'comparison' });
  });
  function operationsSnapshot() {
    return [exportOperationsSnapshot(), importArea?.operationsSnapshot(), rmArea?.operationsSnapshot(), artifactArea?.operationsSnapshot()].filter(Boolean);
  }
  function focusReceipt(domain) {
    const id = domain === 'rm' ? 'rmf-receipt-heading' : domain === 'import' ? 'import-receipt-heading' : domain === 'artifact' ? 'artifact-status' : 'review-title';
    $(id)?.focus({ preventScroll: true });
  }
  function revealReceipt(domain) {
    if (domain === 'rm') {
      showArea('rm', { refresh: false });
      if (rmArea?.revealReceipt() === false) return false;
      focusReceipt('rm');
      return true;
    }
    showArea('project', { refresh: false });
    if (domain === 'import') {
      if (importArea?.revealReceipt() === false) return false;
      focusReceipt('import');
      return true;
    }
    if (domain === 'export') {
      if (!presentExportReceipt()) return false;
      focusReceipt('export');
      return true;
    }
    if (domain === 'artifact') {
      if (!artifactArea?.hasReceipt()) return false;
      void artifactArea.revealReceipt().then(() => focusReceipt('artifact'));
      return true;
    }
    return false;
  }
  /**
   * End a receipt detour by restoring the single work state captured when it
   * began. Explicit navigation uses this too, so a prior plan/handle is either
   * restored by its owner or normalized by the existing invalidation rules; it
   * is never left hidden behind a stale closure.
   */
  function endReceiptDetour() {
    if (!receiptReturn) return false;
    const saved = receiptReturn;
    receiptReturn = null;
    const restored = saved.restore?.() !== false;
    showArea(saved.area, { refresh: false });
    if (saved.task === 'comparison') {
      if (comparisonFresh()) showComparisonTask();
      else setTask('file');
    } else if ((saved.task === 'import' || saved.task === 'export') && !restored) setTask('file');
    else setTask(saved.task);
    return true;
  }
  /**
   * "Ver resultado" only reveals an existing domain receipt. The prior area and
   * central task are captured so the domain's back action can restore them
   * without reopening, re-preparing or reading anything.
   */
  function openOperationReceipt(domain) {
    if (receiptReturn) {
      if (receiptReturn.domain === domain) {
        // Same retained receipt: reveal it again without recapturing work or
        // replacing the original restore handle.
        return revealReceipt(domain);
      }
      // Switching domains first restores the previous presentation. The next
      // receipt therefore captures the one original work state, not another
      // receipt detour.
      endReceiptDetour();
    }
    const previous = { area: currentArea, task: activeTask };
    let restore = null;
    if (domain === 'export') {
      restore = showExportReceipt();
      if (!restore) return false;
      showArea('project', { refresh: false });
      focusReceipt('export');
    } else if (domain === 'import') {
      restore = importArea?.showReceipt();
      if (!restore) return false;
      showArea('project', { refresh: false });
      focusReceipt('import');
    } else if (domain === 'rm') {
      restore = rmArea?.showReceipt();
      if (!restore) return false;
      showArea('rm', { refresh: false });
      focusReceipt('rm');
    } else if (domain === 'artifact') {
      // The publication receipt lives on the file view: reopening that file is
      // the whole presentation, so there is no hidden work to restore later.
      if (!artifactArea?.hasReceipt()) return false;
      showArea('project', { refresh: false });
      setTask('file');
      void artifactArea.revealReceipt().then(() => focusReceipt('artifact'));
      return true;
    } else return false;
    receiptReturn = { ...previous, domain, restore };
    return true;
  }
  function returnFromOperationReceipt() {
    if (!endReceiptDetour()) return false;
    // The drawer is closed; focus returns to its persistent entry instead of a
    // hidden row or a panel that may have been unmounted.
    $('operations-open')?.focus({ preventScroll: true });
    return true;
  }
  operations = initOperations({ snapshot: operationsSnapshot, openReceipt: openOperationReceipt, history: async () => (await api('/api/operations/history')).entries });
  updateReceiptNavigation();
  const areas = ['project', 'rm', 'sql', 'qualidade', 'sim', 'suporte', 'servidor-log', 'servidor-lentas', 'servidor-comparar', 'servidor-dataset', 'apis', 'apisrm', 'mudancas', 'pendentes', 'atividade', 'servers'];
  const areasDeDiagnostico = ['qualidade', 'suporte', 'servidor-log', 'servidor-lentas', 'servidor-comparar', 'servidor-dataset', 'mudancas'];
  function showArea(area, options = {}) {
    if (area !== currentArea) clearStaleError();
    if (area !== 'servers') returnArea = area;
    currentArea = area;
    $('workspace-context').dataset.area = area;
    $('context-summary').dataset.area = area;
    for (const name of areas) {
      const active = name === area;
      $(`${name}-tab`).setAttribute('aria-selected', String(active));
      $(`${name}-tab`).tabIndex = active ? 0 : -1;
      $(`${name}-panel`).hidden = !active;
    }
    // Hiding a panel never disposes its editor or discards a form draft.
    if (area === 'servers' && !serverCatalog && !serverBusy) void loadServers();
    // Receipt return passes refresh:false so it never re-reads RM metadata/locals.
    if (area === 'rm' && options.refresh !== false) rmArea.showFeatures();
    if (area === 'sql') sqlArea?.show();
    if (area === 'sim') simArea?.show();
    if (area === 'apis') apisArea?.show();
    if (area === 'apisrm') apisRmArea?.show();
    if (area === 'atividade') atividadeArea?.show(); else atividadeArea?.hide();
    if (area === 'pendentes') pendentesArea?.show(); else pendentesArea?.hide();
    if (areasDeDiagnostico.includes(area)) diagArea?.show(area); else diagArea?.hide();
    workbench?.setArea(area);
  }
  /**
   * Settings are a detour, not a destination: remember the actual work area and
   * restore it without reopening, re-preparing or querying anything. Central task
   * state belongs to its own module and stays mounted while settings are shown.
   */
  function openConnections() {
    if (currentArea !== 'servers') returnArea = currentArea;
    showArea('servers');
  }
  function returnToWork() {
    showArea(areas.includes(returnArea) ? returnArea : 'project');
  }
  function activateArea(area) {
    // Explicit navigation ends the "return to prior work" promise of an open
    // receipt. Restore its owner's presentation before switching so no plan or
    // restore handle stays hidden; the receipt itself remains retained.
    endReceiptDetour();
    if (area === 'servers') openConnections(); else showArea(area);
  }
  $('servers-return').addEventListener('click', returnToWork);
  for (const area of areas) {
    $(`${area}-tab`).addEventListener('click', () => activateArea(area));
    $(`${area}-tab`).addEventListener('keydown', (event) => {
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const forward = ['ArrowRight', 'ArrowDown'].includes(event.key);
      const next = event.key === 'Home' ? areas[0] : event.key === 'End' ? areas.at(-1) : areas[(areas.indexOf(area) + (forward ? 1 : -1) + areas.length) % areas.length];
      activateArea(next);
      $(`${next}-tab`).focus();
    });
  }
  function contextSummary() {
    const target = workspace?.servers.find((server) => server.name === workspace.server);
    return {
      project: { name: workspace?.project.name || $('project-name').textContent, path: workspace?.project.path || '' },
      fluig: { name: workspace?.server || '', url: target?.url || '', prod: !!target?.prod },
      rm: rmArea?.summary() || { active: true },
    };
  }
  processosArea = initProcessos({ $, api, conexao: () => workspace?.server, abrir: (path) => void openFile(path), selectedPath: () => selected, trocou: () => void refresh(), redesenhar: () => { if (processosArea.ativo()) processosArea.desenhar(); }, publicar: (filtro) => { diagArea?.filtrarMudancas(filtro); showArea('mudancas'); } });
  simArea = initSimulador({ container: $('sim-root'), api, getConnection: () => (workspace?.server ? { server: workspace.server, revision: workspace.serversRevision } : null) });
  alteracoesArea = initAlteracoes({ $, api, sourceArea: () => sourceArea, selectedPath: () => selected, atualizarArvore: () => void atualizarArvoreEmSilencio(), reler: (path) => openFile(path, { reload: true }), abrir: (path) => void openFile(path), aviso: notice });
  sourceArea = initSourceEditor({
    $, api, askConfirmation, notice,
    onSaved: (result) => { $('file-info').textContent = `${result.size} bytes · UTF-8 · edição local explícita`; },
    onActivate: activateDocument,
    onSelect: (path) => { void openFile(path); },
    onCloseExternal: () => { void closeDiagramTab(); },
    onEmpty: emptyDocument,
  });
  artifactArea = initArtifactPublisher({
    api, askConfirmation, notice, session: token,
    hasDirty: () => !!sourceArea?.hasDirty(),
    askOptions: askArtifactOptions,
    openPath: (path) => openFile(path),
    onChange: () => updateReceiptNavigation(),
    status: (message, tone) => {
      const element = $('artifact-status');
      element.hidden = false;
      element.textContent = message;
      element.dataset.tone = tone;
    },
  });
  void artifactArea.restore();
  $('form-preview-open').addEventListener('click', () => { void openFormPreview(); });
  $('form-preview-close').addEventListener('click', closeFormPreview);
  $('import-open').addEventListener('click', (event) => {
    if (!sourceArea?.hasDirty()) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    notice('Salve ou descarte as alterações do arquivo antes de importar.', true);
  }, true);
  workbench = initWorkbench({ summary: contextSummary, openConnections });
  initFolderBrowser({
    api,
    currentPath: () => workspace?.project.path || '',
    recent: () => workspace?.projects || [],
  });
  void start();
})();
