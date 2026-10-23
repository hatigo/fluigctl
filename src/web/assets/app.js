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
  const pendingQueries = new Map();

  addEventListener('message', (event) => {
    if (!editor || event.source !== $('diagram-frame').contentWindow) return;
    const url = new URL(editor.url), data = event.data;
    if (event.origin !== url.origin || data?.editor !== url.pathname) return;
    if (['fluigctl:diagram-pending', 'fluigctl:diagram-state'].includes(data.type) && typeof data.pending === 'boolean') {
      editor.pending = data.pending;
      $('mode').textContent = data.pending ? 'Diagrama · campos não salvos' : 'Diagrama editável';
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
    if (editor?.pending) { event.preventDefault(); event.returnValue = ''; }
  });

  function closeSession(session, keepalive = false) {
    return api(`/api/diagram/close?session=${encodeURIComponent(session)}`, { method: 'POST', keepalive });
  }

  function clearEditor(keepalive = false) {
    const old = editor;
    editor = null;
    $('diagram-frame').removeAttribute('src');
    $('diagram-viewer').hidden = true;
    $('code').hidden = false;
    $('mode').textContent = 'Código somente leitura';
    if (old) void closeSession(old.session, keepalive).catch(() => {});
  }

  function showEditor(session) {
    const url = new URL(session.url);
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.origin === location.origin || url.username || url.password || url.search || url.hash || !/^\/[a-f0-9]{48}\/$/.test(url.pathname)) throw new Error('Endereço do editor inválido.');
    editor = { ...session, pending: false };
    $('code').hidden = true;
    $('diagram-viewer').hidden = false;
    $('mode').textContent = 'Diagrama editável';
    // The original editor lives on a separate origin and cannot read our token.
    $('diagram-frame').src = url.href;
  }

  function notice(message, error = false) {
    status.textContent = message;
    status.classList.toggle('error', error);
  }

  async function api(path, options = {}) {
    let response;
    try {
      response = await fetch(path, {
        method: options.method || 'GET', keepalive: options.keepalive || false,
        headers: { authorization: `Bearer ${token}` }, cache: 'no-store',
        signal: AbortSignal.timeout(8000),
      });
    } catch { throw new Error('Sem conexão com o fluigctl. Confira o terminal e tente atualizar.'); }
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Não foi possível ler o projeto.');
    return result;
  }

  function note(list, message) {
    const item = document.createElement('li');
    item.className = 'tree-note';
    item.textContent = message;
    list.appendChild(item);
  }

  async function openFile(path) {
    const request = ++fileRequest;
    if (!(await canLeaveEditor(request)) || request !== fileRequest) return;
    selected = path;
    clearEditor();
    $('content').textContent = '';
    $('file-name').textContent = path;
    $('file-info').textContent = 'Lendo arquivo…';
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
      if (file.kind === 'text') $('content').textContent = file.content;
      notice('Arquivo consultado. Use “Reler arquivo” para buscar alterações no disco.');
    } catch (error) {
      if (request !== fileRequest) return;
      $('file-info').textContent = error.message;
      notice(error.message, true);
    } finally {
      if (request === fileRequest) $('reload-file').disabled = false;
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
      button.textContent = `${entry.kind === 'directory' ? '▸' : '·'} ${entry.name}`;
      item.appendChild(button);
      list.appendChild(item);
      if (entry.kind === 'file') {
        button.dataset.file = entry.path;
        button.setAttribute('aria-current', selected === entry.path ? 'true' : 'false');
        button.addEventListener('click', () => void openFile(entry.path));
      } else {
        let children;
        button.setAttribute('aria-expanded', 'false');
        button.addEventListener('click', async () => {
          if (children) {
            children.hidden = !children.hidden;
            button.setAttribute('aria-expanded', String(!children.hidden));
            button.textContent = `${children.hidden ? '▸' : '▾'} ${entry.name}`;
            return;
          }
          children = document.createElement('ul');
          children.setAttribute('aria-label', entry.path);
          item.appendChild(children);
          button.disabled = true;
          button.setAttribute('aria-expanded', 'true');
          button.textContent = `▾ ${entry.name}`;
          note(children, 'Carregando…');
          try { await loadDirectory(entry.path, children, generation); }
          catch (error) { children.replaceChildren(); note(children, error.message); }
          finally { button.disabled = false; }
        });
      }
    }
    if (result.truncated) note(list, 'Listagem limitada. Há mais itens nesta pasta do que o limite da interface permite exibir.');
  }

  async function refresh() {
    const generation = ++treeGeneration;
    $('refresh').disabled = true;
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
    } finally { if (generation === treeGeneration) $('refresh').disabled = false; }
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
  void start();
})();
