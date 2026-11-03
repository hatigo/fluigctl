import { lineDiff } from '/diff.js';
import { initRm } from '/rm.js';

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
  let reviewExportTarget = null;
  let selected = '';
  let fileRequest = 0;
  let treeGeneration = 0;
  let editor = null;
  let bridgeSequence = 0;
  let serverDirty = false, serverBusy = false, serverOperation = '';
  let rmArea = null;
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
    if (editor?.pending || serverDirty || serverOperation === 'saving' || exportBusy || exportUnresolved || rmArea?.hasPending()) { event.preventDefault(); event.returnValue = ''; }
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
    $('mode').textContent = 'Código somente leitura';
    $('mode').dataset.tone = 'info';
    $('project-tab-state').textContent = '';
    if (old) void closeSession(old.session, keepalive).catch(() => {});
  }

  function showEditor(session) {
    const url = new URL(session.url);
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.origin === location.origin || url.username || url.password || url.search || url.hash || !/^\/[a-f0-9]{48}\/$/.test(url.pathname)) throw new Error('Endereço do editor inválido.');
    editor = { ...session, pending: false };
    $('code').hidden = true;
    $('diagram-viewer').hidden = false;
    $('file-state').hidden = true;
    $('mode').textContent = 'Diagrama editável';
    // The original editor lives on a separate origin and cannot read our token.
    $('diagram-frame').src = url.href;
  }

  function notice(message, error = false) {
    status.textContent = message;
    status.dataset.tone = error ? 'error' : 'info';
  }

  async function api(path, options = {}) {
    let response, result;
    try {
      response = await fetch(path, {
        method: options.method || 'GET', keepalive: options.keepalive || false,
        headers: { authorization: `Bearer ${token}`, ...(workspace && /^\/api\/(?:project|tree|file|diagram|catalog|exports|rm\/sentences)(?:[/?]|$)/.test(path) ? { 'x-fluigctl-context': workspace.revision } : {}), ...(options.body ? { 'content-type': 'application/json' } : {}) }, cache: 'no-store',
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

  async function openFile(path) {
    if (exportBusy || exportUnresolved) { notice('Aguarde ou consulte o resultado da exportação antes de trocar o arquivo.', true); return; }
    const request = ++fileRequest;
    if (!(await canLeaveEditor(request)) || request !== fileRequest) return;
    selected = path;
    fileBusy = true;
    contextActivity();
    invalidateCatalog();
    comparisonPath = '';
    $('compare-dataset').hidden = true;
    $('export-dataset').hidden = true;
    clearEditor();
    $('content').textContent = '';
    $('file-name').textContent = path.split('/').at(-1);
    $('file-path').textContent = path;
    $('file-path').hidden = false;
    $('file-info').textContent = 'Buscando a versão atual no disco.';
    showFileState('loading', 'Abrindo arquivo…', 'O conteúdo é lido diretamente do projeto local.');
    document.querySelector('.viewer').setAttribute('aria-busy', 'true');
    $('reload-file').disabled = true;
    $('reload-file').textContent = 'Lendo…';
    busyIndicator($('reload-file'), true);
    for (const button of $('files').querySelectorAll('[data-file]')) {
      button.setAttribute('aria-current', button.dataset.file === path ? 'true' : 'false');
    }
    notice('Lendo arquivo…');
    try {
      const isDiagram = path.toLowerCase().endsWith('.process');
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
      $('file-info').textContent = `${file.size} bytes · ${file.kind === 'text' ? 'UTF-8 · somente leitura' : messages[file.kind]}`;
      // Even authored HTML/SVG/JavaScript is text, never inserted as markup.
      if (file.kind === 'text') {
        $('content').textContent = file.content;
        comparisonPath = datasetId(path) ? path : '';
        $('compare-dataset').hidden = !comparisonPath;
        $('export-dataset').hidden = !comparisonPath;
        catalogActivity(catalogBusy);
        $('code').hidden = false;
        $('file-state').hidden = true;
      } else showFileState('unsupported', 'Prévia indisponível', messages[file.kind] || 'Este formato não tem visualização de texto.');
      notice('Arquivo consultado. Use “Reler arquivo” para buscar alterações no disco.');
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
      await loadDirectory('', $('files'), generation);
      if (generation === treeGeneration) notice('Projeto local · código somente leitura e editor de diagramas disponível.');
    } catch (error) {
      if (generation !== treeGeneration) return;
      $('files').replaceChildren();
      note($('files'), error.message);
      notice(error.message, true);
    } finally {
      if (generation === treeGeneration) { $('refresh').disabled = false; $('refresh').textContent = 'Atualizar'; busyIndicator($('refresh'), false); $('files').setAttribute('aria-busy', 'false'); }
    }
  }

  $('diagram-fullscreen').addEventListener('click', () => {
    void $('diagram-frame').requestFullscreen().catch(() => notice('Não foi possível abrir em tela cheia.', true));
  });
  addEventListener('pagehide', () => clearEditor(true));
  $('refresh').addEventListener('click', () => void refresh());
  $('reload-file').addEventListener('click', () => { if (selected) void openFile(selected); });

  async function start() {
    if (!/^[a-f0-9]{64}$/.test(token)) {
      notice('Sessão ausente. Abra o endereço completo fornecido pelo fluigctl no terminal.', true);
      return;
    }
    try {
      if (await loadWorkspace()) await refresh();
      try {
        const pending = JSON.parse(sessionStorage.getItem('fluigctl-export-operation') || 'null');
        if (pending?.session === token) exportOperation = pending.operation;
        else if (pending) sessionStorage.removeItem('fluigctl-export-operation');
      } catch { /* Recovery still works in the current page. */ }
      if (exportOperation && /^[a-f0-9]{32}$/.test(exportOperation)) { exportUnresolved = true; await recoverExport(); }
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
    (server ? $('server-host') : $('server-name')).focus();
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
    if (serverBusy || exportBusy || exportUnresolved || !serverCatalog || !$('server-form').reportValidity()) return;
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
    if (!allow || serverBusy || exportBusy || exportUnresolved || serverCatalog?.revision !== body.revision || serverMode !== body.mode || JSON.stringify(values) !== JSON.stringify(serverValues()) || (body.password || '') !== $('server-password').value) { delete body.password; return; }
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

  let activeDiff = null, diffPage = 0, diffChange = -1;
  const diffPageSize = 200;
  function diffPageRender() {
    if (!activeDiff || activeDiff.limited) return;
    const start = diffPage * diffPageSize, rows = activeDiff.rows.slice(start, start + diffPageSize);
    const fragment = document.createDocumentFragment();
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
    const left = exporting ? 'Servidor atual' : 'Local', right = exporting ? 'Código local a enviar' : 'Remoto';
    $('diff-title').textContent = `Diff · ${left} → ${right}`;
    $('diff-legend').textContent = `− ${left} / + ${right} · somente leitura`;
    $('diff-left-title').textContent = `${left} · texto completo`;
    $('diff-right-title').textContent = `${right} · texto completo`;
    $('diff-left-text').setAttribute('aria-label', `Código ${left} completo`);
    $('diff-right-text').setAttribute('aria-label', `Código ${right} completo`);
    activeDiff = lineDiff(local, remote);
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
    $('diff-lines').querySelector(`[data-row="${row}"]`).scrollIntoView({ block: 'nearest' });
  });

  let catalogServers = null, catalogBusy = false, catalogGeneration = 0, comparisonPath = '';
  function datasetId(path) {
    return /^datasets\/(?:[^/]+\/)*([A-Za-z_][A-Za-z0-9_.-]{0,127})\.js$/.exec(path)?.[1] || '';
  }
  function catalogNotice(message, tone = 'info') {
    $('catalog-status').textContent = message;
    $('catalog-status').dataset.tone = tone;
    $('catalog-status').classList.toggle('sr-only', tone === 'success');
  }
  function clearComparison() {
    $('catalog-comparison').hidden = true;
    $('code-diff').hidden = true;
    activeDiff = null;
    $('diff-lines').replaceChildren();
    $('catalog-local').textContent = '';
    $('catalog-remote').textContent = '';
    if (comparisonPath && selected === comparisonPath) $('code').hidden = false;
  }
  function invalidateCatalog(serversChanged = false) {
    invalidateExport();
    ++catalogGeneration;
    clearComparison();
    $('dataset-comparison').hidden = true;
    $('compare-dataset').setAttribute('aria-expanded', 'false');
    if (serversChanged) catalogServers = null;
    catalogActivity(catalogBusy);
  }
  function catalogActivity(busy, operation = 'comparing') {
    catalogBusy = busy;
    $('compare-dataset').disabled = busy || contextBusy || !comparisonPath;
    $('catalog-query').disabled = busy || contextBusy || !workspace?.server || !catalogServers || !comparisonPath;
    contextActivity();
    $('catalog-query').textContent = busy && operation === 'comparing' ? 'Comparando…' : contextBusy ? 'Carregando contexto…' : 'Comparar';
    busyIndicator($('catalog-query'), busy && operation === 'comparing');
    busyIndicator($('compare-dataset'), busy || contextBusy);
    $('catalog-source').setAttribute('aria-busy', String(busy || contextBusy));
    exportActivity();
  }
  function contextActivity() {
    const busy = contextBusy || fileBusy || catalogBusy || serverBusy || exportBusy || exportUnresolved;
    $('workspace-context').setAttribute('aria-busy', String(contextBusy));
    $('context-project').disabled = busy || !workspace;
    $('context-open').disabled = busy || !workspace;
    $('context-folder-submit').disabled = busy;
    $('catalog-server').disabled = busy || !workspace?.servers.length;
    busyIndicator($('context-open'), contextBusy);
    $('context-folder-form').setAttribute('aria-busy', String(contextBusy));
  }
  function adoptWorkspace(next) {
    const previous = workspace, projectChanged = previous && previous.project.id !== next.project.id;
    workspace = next;
    if (previous && previous.revision !== next.revision) {
      const open = !$('dataset-comparison').hidden;
      invalidateCatalog();
      if (open && !projectChanged) {
        $('dataset-comparison').hidden = false;
        $('compare-dataset').setAttribute('aria-expanded', 'true');
        catalogNotice('Contexto alterado. Confira o servidor ativo e inicie uma nova comparação.');
      }
    }
    catalogServers = { servers: next.servers, revision: next.serversRevision };
    $('context-project').replaceChildren(...next.projects.map((project) => new Option(`${project.name} · ${project.path}`, project.path)));
    $('context-project').value = next.project.path;
    $('context-project').title = next.project.path;
    $('catalog-server').replaceChildren(new Option('Sem servidor · trabalho local', ''));
    for (const server of next.servers) $('catalog-server').appendChild(new Option(`${server.name} · ${server.url}${server.prod ? ' · PRODUÇÃO' : ''}`, server.name));
    $('catalog-server').value = next.server || '';
    const target = next.servers.find((server) => server.name === next.server);
    $('context-environment').textContent = target ? target.prod ? 'PRODUÇÃO' : 'Não marcado como produção' : 'Local';
    $('context-environment').dataset.tone = target?.prod ? 'warning' : 'info';
    $('context-status').textContent = next.serversError || (target ? 'Consultas usam o servidor ativo. Publicações exigem revisão e confirmação.' : 'Arquivos locais disponíveis. Selecione um servidor para consultas remotas.');
    $('comparison-context').textContent = target ? `Servidor ativo: ${target.name} · ${target.url}${target.prod ? ' · PRODUÇÃO' : ''}` : 'Selecione um servidor ativo no cabeçalho para comparar.';
    $('project-name').textContent = next.project.name;
    document.title = `${next.project.name} — fluigctl`;
    if (projectChanged) {
      ++fileRequest; ++treeGeneration;
      fileBusy = false; selected = ''; comparisonPath = '';
      expandedPaths.clear(); clearEditor();
      $('content').textContent = ''; $('file-name').textContent = 'Nenhum arquivo aberto';
      $('file-path').hidden = true; $('compare-dataset').hidden = true; $('export-dataset').hidden = true; $('reload-file').disabled = true;
      $('file-info').textContent = 'Selecione um arquivo no explorador para começar.';
      showFileState('empty', 'Explore seu projeto', 'Projeto ativo alterado. O servidor anterior foi desmarcado por segurança.');
    }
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
    if (!workspace || contextBusy || catalogBusy || serverBusy || fileBusy || exportBusy || exportUnresolved) return;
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
      }
      const next = await api('/api/context', { method: 'POST', body: { revision: previous.revision, kind, value, ...(kind === 'server' ? { serversRevision: previous.serversRevision } : {}) }, timeout: 25000 });
      const changed = adoptWorkspace(next);
      $('context-folder-form').hidden = true;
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
  $('context-open').addEventListener('click', () => { $('context-folder-form').hidden = false; $('context-folder').focus(); });
  $('context-folder-cancel').addEventListener('click', () => { $('context-folder-form').hidden = true; $('context-open').focus(); });
  $('context-folder-form').addEventListener('submit', (event) => { event.preventDefault(); if ($('context-folder-form').reportValidity()) void selectContext('project', $('context-folder').value); });
  async function loadCatalogServers() {
    const path = comparisonPath;
    if (!(await loadWorkspace()) || comparisonPath !== path || !path) return;
    $('dataset-comparison').hidden = false;
    $('compare-dataset').setAttribute('aria-expanded', 'true');
    catalogNotice(workspace.server ? 'Comparação somente leitura com o servidor ativo.' : 'Selecione um servidor ativo no cabeçalho para comparar.');
    exportActivity();
    if (!workspace.server) $('catalog-server').focus();
    else await queryCatalog();
  }
  async function queryCatalog(event) {
    event?.preventDefault();
    if (catalogBusy || contextBusy || exportBusy || exportUnresolved || !workspace?.server || !catalogServers || !comparisonPath || !$('catalog-source').reportValidity()) return;
    const path = comparisonPath, id = datasetId(path);
    const target = catalogServers.servers.find((server) => server.name === workspace.server);
    if (!target || !id) return;
    const generation = ++catalogGeneration;
    clearComparison();
    catalogActivity(true);
    catalogNotice(`Consultando ${id} no Fluig e comparando com o arquivo selecionado…`, 'busy');
    try {
      const listing = await api('/api/catalog/datasets/list', { method: 'POST', body: { server: target.name, revision: catalogServers.revision }, timeout: 25000 });
      if (generation !== catalogGeneration) return;
      if (!listing.items.some((item) => item.id === id && item.importable)) throw new Error(`O dataset ${id} não está disponível como CUSTOM neste servidor. Nenhum arquivo foi gravado.`);
      catalogNotice(`Carregando o código remoto de ${id}…`, 'busy');
      const result = await api('/api/catalog/datasets/prepare', { method: 'POST', body: { catalog: listing.catalog, id }, timeout: 25000 });
      if (generation !== catalogGeneration || selected !== path || comparisonPath !== path) return;
      if (result.path !== path || result.local === null) throw new Error('O arquivo local mudou de destino ou foi removido durante a consulta. Reabra o arquivo no projeto antes de comparar.');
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
      catalogNotice(`Comparação de ${id} concluída. Nenhum arquivo foi gravado.`, 'success');
    } catch (error) {
      if (generation !== catalogGeneration) return;
      if (error.status === 409) catalogServers = null;
      catalogNotice(error.message + (error.status === 409 ? ' Use Comparar com servidor para recarregar o cadastro, selecione o servidor e inicie uma nova comparação.' : ''), 'error');
    } finally { catalogActivity(false); }
  }
  $('compare-dataset').addEventListener('click', () => {
    if (catalogBusy || exportBusy || exportUnresolved || !comparisonPath) return;
    invalidateExport();
    $('dataset-comparison').hidden = false;
    $('compare-dataset').setAttribute('aria-expanded', 'true');
    exportActivity();
    $('dataset-review').scrollIntoView({ block: 'nearest' });
    void loadCatalogServers();
  });
  $('comparison-close').addEventListener('click', () => { invalidateCatalog(); (catalogBusy ? $('reload-file') : $('compare-dataset')).focus(); });
  $('catalog-source').addEventListener('submit', (event) => void queryCatalog(event));

  function rememberExport(operation) {
    try { if (operation) sessionStorage.setItem('fluigctl-export-operation', JSON.stringify({ session: token, operation })); else sessionStorage.removeItem('fluigctl-export-operation'); } catch { /* No automatic retry when storage is unavailable. */ }
  }
  function exportNotice(message, tone = 'info') { $('export-status').textContent = message; $('export-status').dataset.tone = tone; }
  function reviewActivity() {
    const exporting = !$('dataset-export').hidden, comparing = !$('dataset-comparison').hidden;
    $('dataset-review').hidden = !exporting && !comparing;
    $('dataset-review').setAttribute('aria-busy', String(exporting ? exportBusy : catalogBusy || contextBusy));
    $('catalog-source').hidden = !comparing || exporting;
    $('export-actions').hidden = !exporting;
    $('export-steps').hidden = !exporting;
    $('review-title').textContent = exporting ? 'Exportar para servidor' : 'Comparar com servidor';
    $('review-kind').textContent = exporting ? 'Atualização existente' : 'Somente leitura';
    const target = (exporting ? reviewExportTarget?.server : null) || workspace?.servers.find((item) => item.name === workspace.server);
    const path = exporting ? reviewExportTarget?.path || comparisonPath : comparisonPath;
    $('review-destination').textContent = target ? `${datasetId(path)} → ${target.name} · ${target.url}${target.prod ? ' · PRODUÇÃO' : ''}` : 'Selecione um servidor ativo no cabeçalho.';
    const publishing = (exportBusy && exportPhase === 'execute') || $('dataset-export').dataset.state === 'verified' || exportUnresolved || exportLocked;
    const step = publishing ? 'publish' : exportPlan ? 'review' : 'prepare';
    for (const item of $('export-steps').children) {
      if (item.dataset.step === step) item.setAttribute('aria-current', 'step'); else item.removeAttribute('aria-current');
    }
    $('export-help').hidden = !!exportPlan || exportUnresolved || exportLocked || $('dataset-export').dataset.state === 'verified';
    $('comparison-help').hidden = !$('catalog-comparison').hidden;
    $('review-export').hidden = !comparing || $('catalog-comparison').hidden;
    $('review-export').disabled = catalogBusy || contextBusy || exportBusy || exportUnresolved || serverBusy || exportLocked;
    $('export-prepare').hidden = (!!exportPlan && !exportPlan.equal) || (exportBusy && exportPhase === 'execute') || exportUnresolved || exportLocked;
    $('export-prepare').textContent = exportPlan?.equal ? 'Atualizar revisão' : $('dataset-export').dataset.state === 'verified' ? 'Preparar nova exportação' : 'Preparar exportação';
    $('export-execute').hidden = (!exportPlan || exportPlan.equal) && !(exportBusy && exportPhase === 'execute');
    $('compare-dataset').setAttribute('aria-expanded', String(comparing));
    if (comparing || exporting) $('code').hidden = true;
  }
  function exportActivity() {
    reviewActivity();
    const active = exportBusy || exportUnresolved, busy = active || contextBusy || fileBusy || catalogBusy || serverBusy;
    $('export-dataset').disabled = busy || !comparisonPath;
    $('export-dataset').setAttribute('aria-expanded', String(!$('dataset-export').hidden));
    $('export-prepare').disabled = exportBusy || contextBusy || fileBusy || catalogBusy || serverBusy || exportLocked || !workspace?.server || !comparisonPath;
    $('export-execute').disabled = busy || exportLocked || !exportPlan || exportPlan.equal;
    $('export-close').disabled = active;
    $('compare-dataset').disabled = busy || !comparisonPath;
    $('catalog-query').disabled = busy || !workspace?.server || !catalogServers || !comparisonPath;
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
  function exportReceipt(result) {
    $('dataset-export').hidden = false;
    if (result.server) exportTarget(result);
    exportBusy = result.state === 'executing';
    exportPhase = exportBusy ? 'execute' : '';
    exportUnresolved = !['verified', 'failed', 'uncertain'].includes(result.state);
    exportLocked = result.state === 'uncertain';
    exportOperation = exportUnresolved ? result.operation : null;
    rememberExport(exportUnresolved || exportLocked ? result.operation : null);
    $('dataset-comparison').hidden = true;
    $('dataset-export').dataset.state = result.state;
    $('export-backup').textContent = result.backup ? `Cópia anterior: ${result.backup}` : '';
    $('export-backup').hidden = !result.backup;
    exportNotice(result.message, result.state === 'verified' ? 'success' : result.state === 'executing' || result.state === 'prepared' ? 'busy' : 'error');
    exportActivity();
  }
  async function recoverExport() {
    if (!exportOperation) return;
    const operation = exportOperation;
    $('export-recover').disabled = true;
    busyIndicator($('export-recover'), true);
    try { exportReceipt(await api(`/api/exports/dataset/status?operation=${encodeURIComponent(operation)}`)); }
    catch {
      exportBusy = false; exportPhase = ''; exportUnresolved = true;
      $('dataset-export').hidden = false;
      exportNotice('Resultado não confirmado. Não reenvie: use Consultar resultado ou confira o servidor. Uma nova preparação invalida a autorização anterior, mas não cancela um envio já iniciado.', 'error');
      exportActivity();
    } finally { $('export-recover').disabled = false; busyIndicator($('export-recover'), false); }
  }
  async function prepareExport() {
    if (exportBusy || contextBusy || catalogBusy || serverBusy || exportLocked || !comparisonPath || !workspace?.server) return;
    const path = comparisonPath, context = workspace.revision;
    const target = workspace.servers.find((item) => item.name === workspace.server);
    if (!target || exportUnresolved) return;
    invalidateExport();
    const generation = ++exportGeneration;
    clearComparison(); $('dataset-comparison').hidden = true; $('dataset-export').hidden = false;
    $('export-command').hidden = true; $('export-expiry').textContent = ''; $('export-description').textContent = '';
    exportTarget({ project: workspace.project.path, path, server: target });
    exportBusy = true; exportPhase = 'prepare'; exportActivity(); exportNotice('Consultando o dataset existente e preparando o código exato a enviar…', 'busy');
    try {
      const result = await api('/api/exports/dataset/prepare', { method: 'POST', body: { path }, timeout: 40000 });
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
      $('export-description').textContent = `Descrição preservada: ${result.description}`;
      $('export-expiry').textContent = `Preparação válida até ${new Date(result.expiresAt).toLocaleTimeString()}. O código remoto e a descrição serão conferidos novamente antes do envio. O Fluig não oferece bloqueio contra publicações externas simultâneas.`;
      showDiff(result.remote, result.local, true); $('code').hidden = true;
      exportNotice(result.equal ? 'O código já é exatamente igual. Nenhum envio é necessário.' : 'Revise as alterações abaixo. Publicar substituirá o código do servidor pelo código local.');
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
    if (!plan || exportBusy || exportUnresolved || exportLocked || contextBusy || serverBusy || catalogBusy || comparisonPath !== plan.path || workspace.revision !== plan.context) return;
    if (Date.now() >= plan.expiresAt) { expireExport(); return; }
    if (!(await askConfirmation({ title: 'Publicar dataset existente?', message: 'O código atual do servidor será substituído pelo código local revisado. A descrição será preservada e uma cópia privada do código anterior será guardada. O dataset não será executado.',
      details: [['Projeto', plan.project], ['Arquivo', plan.path], ['Dataset', plan.id], ['Servidor', plan.server.name], ['Destino', plan.server.url], ['Login', plan.server.username]], accept: 'Publicar dataset', danger: true }))) return;
    if (exportPlan !== plan || exportBusy || exportUnresolved || exportLocked || contextBusy || serverBusy || catalogBusy || comparisonPath !== plan.path || workspace.revision !== plan.context) return;
    if (Date.now() >= plan.expiresAt) { expireExport(); return; }
    exportPlan = null; exportOperation = plan.operation; exportUnresolved = true; exportBusy = true; exportPhase = 'execute';
    rememberExport(plan.operation); exportActivity(); exportNotice('Revalidando e exportando para o destino confirmado. Não feche a página…', 'busy');
    try { exportReceipt(await api('/api/exports/dataset/execute', { method: 'POST', body: { operation: plan.operation }, timeout: 40000 })); }
    catch { await recoverExport(); }
  }
  $('export-dataset').addEventListener('click', () => {
    if (exportBusy || exportUnresolved || catalogBusy || contextBusy || !comparisonPath) return;
    const path = comparisonPath;
    invalidateCatalog();
    void loadWorkspace().then((loaded) => {
      if (!loaded || path !== comparisonPath) return;
      $('dataset-export').hidden = false;
      if (!exportLocked) exportNotice(workspace.server ? 'Prepare a exportação para revisar fonte, descrição e destino antes de publicar.' : 'Selecione um servidor ativo no cabeçalho. A fonte local não será alterada.');
      exportActivity(); $('dataset-review').scrollIntoView({ block: 'nearest' });
    });
  });
  $('review-export').addEventListener('click', () => void prepareExport());
  $('export-close').addEventListener('click', () => { if (exportBusy || exportUnresolved) return; invalidateExport(); clearComparison(); ($('export-dataset').hidden ? $('refresh') : $('export-dataset')).focus(); });
  $('export-prepare').addEventListener('click', () => void prepareExport());
  $('export-execute').addEventListener('click', () => void executeExport());
  $('export-recover').addEventListener('click', () => void recoverExport());

  rmArea = initRm({ $, api, askConfirmation, workspace: () => workspace });
  const areas = ['project', 'rm', 'servers'];
  function showArea(area) {
    for (const name of areas) {
      const active = name === area;
      $(`${name}-tab`).setAttribute('aria-selected', String(active));
      $(`${name}-tab`).tabIndex = active ? 0 : -1;
      $(`${name}-panel`).hidden = !active;
    }
    // Hiding a panel never disposes its editor or discards a form draft.
    if (area === 'servers' && !serverCatalog && !serverBusy) void loadServers();
    if (area === 'rm') rmArea.showFeatures();
  }
  for (const area of areas) {
    $(`${area}-tab`).addEventListener('click', () => showArea(area));
    $(`${area}-tab`).addEventListener('keydown', (event) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const next = event.key === 'Home' ? areas[0] : event.key === 'End' ? areas.at(-1) : areas[(areas.indexOf(area) + (event.key === 'ArrowRight' ? 1 : -1) + areas.length) % areas.length];
      showArea(next);
      $(`${next}-tab`).focus();
    });
  }
  void start();
})();
