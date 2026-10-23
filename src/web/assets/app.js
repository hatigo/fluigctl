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
  let selected = '';
  let fileRequest = 0;
  let treeGeneration = 0;
  let editor = null;
  let bridgeSequence = 0;
  let serverDirty = false, serverBusy = false, serverOperation = '';
  const expandedPaths = new Set();
  const pendingQueries = new Map();

  addEventListener('message', (event) => {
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
      const allow = confirm('Há alterações não salvas no painel. Encerrar o editor e descartá-las?');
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

  async function canLeaveEditor(request) {
    const current = editor;
    if (!current) return true;
    let state;
    try { state = await queryPending(current); } catch { state = null; }
    if (request !== fileRequest || current !== editor) return false;
    if (state?.saving) { notice('Aguarde a gravação do diagrama antes de trocar ou reler o arquivo.'); return false; }
    return state?.pending === false || confirm(state === null
      ? 'O editor não respondeu. Trocar de arquivo pode descartar campos não salvos. Continuar?'
      : 'Há alterações não salvas nos campos do diagrama. Descartá-las e trocar/reler o arquivo?');
  }

  addEventListener('beforeunload', (event) => {
    if (editor?.pending || serverDirty || serverOperation === 'saving') { event.preventDefault(); event.returnValue = ''; }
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
        headers: { authorization: `Bearer ${token}`, ...(options.body ? { 'content-type': 'application/json' } : {}) }, cache: 'no-store',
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
    const request = ++fileRequest;
    if (!(await canLeaveEditor(request)) || request !== fileRequest) return;
    selected = path;
    clearEditor();
    $('content').textContent = '';
    $('file-name').textContent = path.split('/').at(-1);
    $('file-path').textContent = path;
    $('file-path').hidden = false;
    $('file-info').textContent = 'Buscando a versão atual no disco.';
    showFileState('loading', 'Abrindo arquivo…', 'O conteúdo é lido diretamente do projeto local.');
    document.querySelector('.viewer').setAttribute('aria-busy', 'true');
    $('reload-file').disabled = true;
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
        $('reload-file').disabled = false;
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
          children.setAttribute('aria-busy', 'true');
          children.replaceChildren();
          note(children, 'Carregando…');
          try { await loadDirectory(entry.path, children, generation); loaded = true; }
          catch (error) {
            children.replaceChildren();
            note(children, `${error.message} Clique na pasta para tentar novamente.`);
          } finally { button.disabled = false; children.setAttribute('aria-busy', 'false'); }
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
      if (generation === treeGeneration) { $('refresh').disabled = false; $('files').setAttribute('aria-busy', 'false'); }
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
      const project = await api('/api/project');
      $('project-name').textContent = project.name;
      document.title = `${project.name} — fluigctl`;
      await refresh();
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
    $('server-form').setAttribute('aria-busy', String(serverBusy));
    $('servers-list').setAttribute('aria-busy', String(operation === 'loading'));
    for (const button of $('servers-list').querySelectorAll('button')) button.disabled = serverBusy;
    updateServerDraft();
  }
  const discardServer = () => !serverDirty || confirm('Descartar os campos não salvos do cadastro de servidor?');
  function hideServerForm() {
    $('server-form').reset();
    $('server-form').hidden = true;
    $('server-empty').hidden = false;
    editingServer = null;
    updateServerDraft();
    for (const button of $('servers-list').querySelectorAll('button')) button.setAttribute('aria-pressed', 'false');
  }
  function editServer(server) {
    if (serverBusy || !discardServer()) return;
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
    if (serverBusy || !discardServer()) return;
    serverActivity('loading');
    $('servers-recovery').hidden = true;
    serverNotice('Carregando cadastro…', 'busy');
    try {
      serverCatalog = await api('/api/servers');
      hideServerForm();
      renderServers();
      $('server-empty-title').textContent = serverCatalog.servers.length ? 'Selecione uma conexão' : 'Seu primeiro servidor';
      $('server-empty-description').textContent = serverCatalog.servers.length ? 'Revise endereços e credenciais sem sair do seu projeto. Trocar de área preserva seus rascunhos.' : 'Use Novo servidor para cadastrar uma conexão. Nenhum login é feito ao abrir esta lista.';
      serverNotice('Cadastro carregado. Selecione um servidor ou crie um novo.');
    } catch (error) {
      serverNotice(error.message, 'error');
      $('servers-recovery').hidden = false;
    } finally { serverActivity(); }
  }
  async function submitServer(save) {
    if (serverBusy || !serverCatalog || !$('server-form').reportValidity()) return;
    const target = `${$('server-ssl').checked ? 'https' : 'http'}://${$('server-host').value}:${$('server-port').value}`;
    const action = save ? 'Validar credenciais e salvar o cadastro global?' : 'Testar conexão sem salvar o cadastro?';
    if (!confirm(`${action}\n\nServidor: ${$('server-name').value}\nDestino: ${target}\nLogin: ${$('server-username').value}${$('server-prod').checked ? '\nAmbiente: PRODUÇÃO' : ''}\n\nSerá feito login e consulta de sessão/usuário. Nenhum artefato será publicado.`)) return;
    const values = serverValues();
    const body = {
      revision: serverCatalog.revision, mode: serverMode,
      name: values.name, host: values.host, port: Number(values.port), ssl: values.ssl,
      username: values.username, prod: values.prod,
      ...(values.passwordEnv ? { passwordEnv: values.passwordEnv } : {}),
      ...($('server-password').value ? { password: $('server-password').value } : {}),
    };
    const hadPassword = !!body.password;
    $('server-password').value = '';
    $('servers-recovery').hidden = true;
    serverActivity(save ? 'saving' : 'testing');
    serverNotice(save ? 'Validando credenciais antes de salvar. Aguarde…' : 'Verificando login, sessão e identidade. Aguarde…', 'busy');
    try {
      const result = await api(`/api/servers/${save ? 'save' : 'test'}`, { method: 'POST', body, timeout: 20000 });
      $('server-identity').textContent = `Empresa ${result.companyId} · usuário ${result.userCode}${result.prod ? ' · PRODUÇÃO' : ''}`;
      if (save) {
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
      const recovery = error.network && save ? ' O resultado da gravação pode ser incerto. Confira o cadastro antes de repetir.' : error.status === 409 ? ' Rascunho preservado. Recarregue o cadastro para revisar a versão atual.' : ' Os campos não secretos foram preservados.';
      serverNotice(error.message + recovery, 'error');
      $('servers-recovery').hidden = !(error.network || error.status === 409);
    } finally {
      delete body.password;
      serverActivity();
    }
  }
  $('servers-refresh').addEventListener('click', () => void loadServers());
  $('servers-recovery').addEventListener('click', () => void loadServers());
  $('server-new').addEventListener('click', () => { if (serverCatalog) editServer(null); });
  $('server-cancel').addEventListener('click', () => {
    if (serverBusy || !discardServer()) return;
    hideServerForm();
    serverNotice('Edição fechada. Nenhuma alteração foi gravada.');
    $('server-new').focus();
  });
  $('server-form').addEventListener('input', updateServerDraft);
  $('server-form').addEventListener('change', updateServerDraft);
  $('server-form').addEventListener('submit', (event) => { event.preventDefault(); void submitServer(true); });
  $('server-test').addEventListener('click', () => void submitServer(false));

  const areas = ['project', 'servers'];
  function showArea(area) {
    for (const name of areas) {
      const active = name === area;
      $(`${name}-tab`).setAttribute('aria-selected', String(active));
      $(`${name}-tab`).tabIndex = active ? 0 : -1;
      $(`${name}-panel`).hidden = !active;
    }
    // Hiding a panel never disposes its editor or discards a form draft.
    if (area === 'servers' && !serverCatalog && !serverBusy) void loadServers();
  }
  for (const area of areas) {
    $(`${area}-tab`).addEventListener('click', () => showArea(area));
    $(`${area}-tab`).addEventListener('keydown', (event) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const next = event.key === 'Home' ? 'project' : event.key === 'End' ? 'servers' : areas[1 - areas.indexOf(area)];
      showArea(next);
      $(`${next}-tab`).focus();
    });
  }
  void start();
})();
