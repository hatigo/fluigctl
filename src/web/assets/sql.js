import { analisar, aplicar, sugerir } from '/sql-complete.js';
import { celula, paraCsv, paraJson } from '/tabela.js';
import { paraXlsx } from '/xlsx.js';

/**
 * Aba "Consulta SQL": editor de texto com autocomplete do dicionário do RM ou do Fluig. Só lê arquivos do
 * próprio fluigctl (nada é consultado por tecla: o dicionário do Fluig e a lista de tabelas do RM vêm uma vez;
 * as colunas de cada tabela do RM, na primeira vez que a consulta a cita). Tudo vai ao DOM por textContent.
 */
export function initSql({ $, api, askConfirmation, context: headerServer }) {
  const editor = $('sql-editor'), list = $('sql-suggest'), engineSelect = $('sql-engine');
  const dictionaries = { fluig: null, rm: null };
  const rmColumns = new Map(); // tabela -> colunas | 'carregando' | 'ausente'
  let items = [], active = -1, context = null, loadingEngine = null;
  const engine = () => engineSelect.value;

  const status = (text, tone = 'info') => { $('sql-status').textContent = text; $('sql-status').dataset.tone = tone; };

  async function loadDictionary(which) {
    if (dictionaries[which] || loadingEngine === which) return;
    loadingEngine = which;
    status(`Carregando o dicionário do ${which === 'fluig' ? 'Fluig' : 'RM'}…`, 'busy');
    try {
      if (which === 'fluig') {
        const { tables } = await api('/api/db/fluig');
        const byName = new Map(tables.map((t) => [t.n, t.c.map(([nome, tipo, descricao]) => ({ nome, tipo, descricao }))]));
        dictionaries.fluig = { tabelas: tables.map((t) => ({ nome: t.n, descricao: t.d })), colunas: (nome) => byName.get(nome) };
      } else {
        const { tables } = await api('/api/db/rm/tables');
        dictionaries.rm = { tabelas: tables, colunas: (nome) => { const c = rmColumns.get(nome); return Array.isArray(c) ? c : undefined; } };
      }
      status(`Dicionário do ${which === 'fluig' ? 'Fluig' : 'RM'} carregado: ${dictionaries[which].tabelas.length} tabelas. Digite depois de FROM ou use Ctrl+Espaço.`, 'info');
    } catch (error) {
      status(error.message, 'error');
    } finally {
      loadingEngine = null;
      if (document.activeElement === editor) refresh();
    }
  }

  /** As colunas de uma tabela do RM vêm da primeira vez que a consulta a cita. */
  async function ensureRmColumns(names) {
    for (const name of names) {
      if (rmColumns.has(name)) continue;
      rmColumns.set(name, 'carregando');
      try {
        const r = await api(`/api/db/rm/table?name=${encodeURIComponent(name)}`);
        rmColumns.set(name, r.columns.map(([nome, descricao]) => ({ nome, descricao })));
      } catch { rmColumns.set(name, 'ausente'); }
      if (document.activeElement === editor) refresh();
    }
  }

  function close() { items = []; active = -1; list.hidden = true; list.replaceChildren(); editor.setAttribute('aria-expanded', 'false'); editor.removeAttribute('aria-activedescendant'); }
  function highlight(index) {
    active = index;
    [...list.children].forEach((child, i) => { child.setAttribute('aria-selected', String(i === index)); if (i === index) child.scrollIntoView({ block: 'nearest' }); });
    if (index >= 0) editor.setAttribute('aria-activedescendant', `sql-suggest-${index}`); else editor.removeAttribute('aria-activedescendant');
  }
  function render() {
    list.replaceChildren();
    items.forEach((item, index) => {
      const row = document.createElement('li'), name = document.createElement('strong'), detail = document.createElement('span'), kind = document.createElement('small');
      row.id = `sql-suggest-${index}`; row.setAttribute('role', 'option'); row.dataset.index = String(index);
      kind.textContent = item.tipo === 'tabela' ? 'tabela' : item.tipo === 'coluna' ? 'coluna' : 'SQL';
      name.textContent = item.texto; detail.textContent = item.detalhe;
      row.append(kind, name, detail);
      row.addEventListener('mousedown', (event) => { event.preventDefault(); accept(index); });
      list.appendChild(row);
    });
    list.hidden = items.length === 0;
    editor.setAttribute('aria-expanded', String(items.length > 0));
    highlight(items.length ? 0 : -1);
  }
  function refresh(force = false) {
    const dictionary = dictionaries[engine()];
    if (!dictionary) { close(); void loadDictionary(engine()); return; }
    const cursor = editor.selectionStart;
    context = analisar(editor.value, cursor);
    if (engine() === 'rm') void ensureRmColumns([...new Set(context.tabelas.map((t) => t.tabela))].filter((n) => dictionary.tabelas.some((t) => t.nome === n)));
    if (context.tipo === 'nenhum' || (!force && context.prefixo === '' && context.tipo === 'palavra')) { close(); return; }
    // Sem prefixo só abre depois de FROM/JOIN/ponto ou a pedido (Ctrl+Espaço); letra digitada abre sempre.
    items = sugerir(context, { tabelas: () => dictionary.tabelas, colunas: dictionary.colunas });
    render();
  }
  function accept(index) {
    const item = items[index];
    if (!item || !context) return;
    const result = aplicar(editor.value, editor.selectionStart, context, item);
    editor.value = result.texto;
    editor.setSelectionRange(result.cursor, result.cursor);
    close();
    editor.focus();
  }

  editor.addEventListener('input', () => refresh());
  editor.addEventListener('click', close);
  editor.addEventListener('blur', () => setTimeout(close, 100));
  editor.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.code === 'Space') { event.preventDefault(); refresh(true); return; }
    if (list.hidden) return;
    if (event.key === 'ArrowDown') { event.preventDefault(); highlight((active + 1) % items.length); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); highlight((active - 1 + items.length) % items.length); }
    else if (event.key === 'Enter' || event.key === 'Tab') { event.preventDefault(); accept(active); }
    else if (event.key === 'Escape') { event.preventDefault(); close(); }
  });
  engineSelect.addEventListener('change', () => { close(); void loadDictionary(engine()); syncControls(); void loadServers(); });


  /* ------------------------------ Execução ------------------------------ */
  const ON_SCREEN = 200;
  const catalogs = { rm: null, fluig: null }, endpoints = { rm: '/api/rm/servers', fluig: '/api/servers' };
  let running = false, result = null;
  const clear = (el) => el.replaceChildren();
  /** No Fluig o servidor é a Conexão Fluig do cabeçalho; só o RM tem seletor próprio (o cadastro de RM é outro). */
  const serverName = () => (engine() === 'fluig' ? headerServer() || '' : $('sql-server').value);
  const selected = () => catalogs[engine()]?.servers.find((s) => s.name === serverName());
  const runnable = () => !!selected() && !selected().prod;

  async function loadServers() {
    const which = engine();
    try {
      catalogs[which] = await api(endpoints[which]);
    } catch (error) { status(error.message, 'error'); return; }
    if (engine() !== which) return;
    const select = $('sql-server'), previous = select.value, catalog = catalogs[which];
    clear(select);
    if (!catalog.servers.length) select.append(new Option(which === 'rm' ? 'Nenhum RM cadastrado' : 'Nenhum servidor Fluig cadastrado', ''));
    else {
      select.append(new Option(which === 'rm' ? 'Escolha o RM…' : 'Escolha o servidor…', ''));
      for (const server of catalog.servers) select.append(new Option(server.name + (server.prod ? ' (produção)' : ''), server.name));
      if (catalog.servers.some((s) => s.name === previous)) select.value = previous;
    }
    syncControls();
  }
  function syncControls() {
    const catalog = catalogs[engine()], server = selected();
    $('sql-server-rotulo').hidden = engine() === 'fluig';
    $('sql-server').disabled = running || !catalog?.servers.length;
    $('sql-run').disabled = running || !runnable();
    const text = engine() === 'fluig' && !headerServer() ? 'Escolha uma Conexão Fluig no cabeçalho para executar.'
      : !server ? ''
      : server.prod ? (engine() === 'rm'
        ? 'RM de produção: a consulta livre grava uma sentença de trabalho no RM e não roda aqui. Grave a consulta como sentença e use fluigctl sentence run.'
        : `Servidor de produção: a tela não executa SQL neste destino. Use o terminal: fluigctl sql run --server ${server.name} --query "SELECT ..."`)
      : engine() === 'rm' ? 'Ao executar, o fluigctl grava o SQL numa sentença de trabalho dele neste RM (ZZ.FLCTL.*, uma por pessoa e máquina) e a executa. Só SELECT.'
      : `Servidor: ${server.name} (a Conexão Fluig do cabeçalho). Ao executar, o fluigctl usa o dataset dsFluigctlSql deste Fluig (se faltar, a tela pede para instalar). Esse dataset não tem chave nem restrição de usuário. Só SELECT.`;
    $('sql-note').hidden = !text; $('sql-note').textContent = text;
  }
  function renderResult() {
    const table = $('sql-table');
    clear(table);
    const head = document.createElement('thead'), row = document.createElement('tr');
    for (const column of result.columns) { const th = document.createElement('th'); th.scope = 'col'; th.textContent = column; row.appendChild(th); }
    head.appendChild(row);
    const body = document.createElement('tbody');
    for (const line of result.rows.slice(0, ON_SCREEN)) {
      const tr = document.createElement('tr');
      for (const column of result.columns) { const td = document.createElement('td'), text = celula(line[column]); td.textContent = text; td.title = text; tr.appendChild(td); }
      body.appendChild(tr);
    }
    table.append(head, body);
    const shown = Math.min(result.rows.length, ON_SCREEN);
    $('sql-summary').textContent = `${result.total} linha(s) em ${result.executionTime} ms` + (shown < result.rows.length ? ` · ${shown} na tela` : '') + (result.truncated ? ` · guardo as primeiras ${result.rows.length}` : '');
    $('sql-csv').disabled = $('sql-xlsx').disabled = $('sql-json').disabled = result.columns.length === 0;
    $('sql-result').hidden = false;
  }
  function download(name, content, type) {
    const url = URL.createObjectURL(new Blob([content], { type }));
    const a = document.createElement('a');
    a.href = url; a.download = name; a.hidden = true;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }
  const fileName = (extension) => `consulta-${new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-')}.${extension}`;

  const label = () => (engine() === 'rm' ? 'RM' : 'Fluig');
  async function execute(allowInstall) {
    const server = serverName(), catalog = catalogs[engine()];
    const path = engine() === 'rm' ? '/api/rm/sql/run' : '/api/fluig/sql/run';
    const r = await api(path, { method: 'POST', body: { server, revision: catalog.revision, sql: editor.value }, timeout: 130000 });
    if (r.blocked) { status(r.message, 'error'); return; }
    if (r.needsInstall) {
      if (!allowInstall) { status(r.message, 'error'); return; }
      const url = selected()?.url || server;
      const allow = await askConfirmation({
        title: 'Instalar o dataset de consulta SQL?',
        message: `Para executar SQL no Fluig, o fluigctl publica o dataset dsFluigctlSql em ${server}. Ele roda SELECT no banco do Fluig e NÃO tem chave nem restrição de usuário: quem consulta datasets deste servidor consegue ler o banco. A barreira contra escrita é uma lista de palavras, não uma garantia: o ideal é o usuário do banco do Fluig ser só de leitura.`,
        details: [['Servidor', server], ['Endereço', url], ['Dataset', 'dsFluigctlSql (somente leitura, validado no servidor)']],
        accept: 'Instalar e executar', danger: true,
      });
      if (!allow) { status('Instalação cancelada. Nada foi publicado.', 'info'); return; }
      status('Instalando o dataset no Fluig…', 'busy');
      const done = await api('/api/fluig/sql/install', { method: 'POST', body: { server, revision: catalog.revision }, timeout: 130000 });
      if (done.blocked) { status(done.message, 'error'); return; }
      status('Executando no Fluig…', 'busy');
      return execute(false);
    }
    result = r; renderResult();
    status(r.total === 0 ? 'A consulta não retornou registros.'
      : engine() === 'rm' ? `Executado em ${r.server.name} pela sentença de trabalho ${r.workSentence}.`
      : `Executado em ${r.server.name} pelo dataset dsFluigctlSql.`, 'success');
  }
  async function run() {
    if (running || !runnable()) return;
    close();
    if (!editor.value.trim()) { status('Escreva a consulta.', 'error'); return; }
    running = true; syncControls(); $('sql-result').hidden = true; result = null;
    status(`Executando no ${label()}…`, 'busy');
    try { await execute(true); }
    catch (error) { status(error.message, 'error'); }
    finally { running = false; syncControls(); loadedText = editor.value; if ($('sql-history-box').open) void loadHistory(); }
  }
  $('sql-run').addEventListener('click', () => void run());
  $('sql-server').addEventListener('change', syncControls);
  $('sql-csv').addEventListener('click', () => { if (result) download(fileName('csv'), paraCsv({ colunas: result.columns, linhas: result.rows }, { separador: ';', bom: true }), 'text/csv;charset=utf-8'); });
  $('sql-xlsx').addEventListener('click', () => { if (result) download(fileName('xlsx'), paraXlsx({ colunas: result.columns, linhas: result.rows }).bytes, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'); });
  $('sql-json').addEventListener('click', () => { if (result) download(fileName('json'), paraJson({ colunas: result.columns, linhas: result.rows }), 'application/json;charset=utf-8'); });
  editor.addEventListener('keydown', (event) => { if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); void run(); } });

  /* ------------------------ Consultas salvas e histórico ------------------------ */
  const HISTORY_SHOWN = 50;
  let savedItems = [], openSaved = null, loadedText = '';
  const post = (path, body = {}) => api(path, { method: 'POST', body });
  const baseName = (b) => (b === 'rm' ? 'RM' : 'Fluig');

  /** Põe um SQL no editor, trocando a base e o servidor se vieram junto; pergunta antes de descartar o que foi digitado e não executado nem salvo. */
  async function putInEditor(sql, base, server) {
    if (editor.value.trim() && editor.value !== loadedText) {
      const ok = await askConfirmation({ title: 'Substituir o que está no editor?', message: 'O editor tem um texto que não foi executado nem salvo. Abrir esta consulta o substitui.', accept: 'Substituir', danger: true });
      if (!ok) return false;
    }
    close();
    if (base && base !== engine()) { engineSelect.value = base; void loadDictionary(base); await loadServers(); }
    if (server && base !== 'fluig' && engine() !== 'fluig' && [...$('sql-server').options].some((o) => o.value === server)) $('sql-server').value = server;
    editor.value = sql; loadedText = sql;
    syncControls();
    editor.focus();
    return true;
  }

  function renderSaved() {
    const select = $('sql-saved'), folders = $('sql-save-folders');
    clear(select); clear(folders);
    $('sql-saved-count').textContent = String(savedItems.length);
    if (!savedItems.length) select.append(new Option('Nenhuma consulta salva', ''));
    else {
      select.append(new Option('Escolha uma consulta…', ''));
      const groups = new Map();
      for (const item of savedItems) { if (!groups.has(item.folder)) groups.set(item.folder, []); groups.get(item.folder).push(item); }
      for (const [folder, list] of groups) {
        const parent = folder ? Object.assign(document.createElement('optgroup'), { label: folder }) : select;
        for (const item of list) parent.append(new Option(item.name, item.path));
        if (folder) { select.append(parent); folders.append(new Option(folder)); }
      }
    }
    if (openSaved && savedItems.some((i) => i.path === openSaved.path)) select.value = openSaved.path;
    $('sql-saved-open').disabled = !savedItems.length;
    $('sql-saved-update').disabled = !openSaved;
  }
  async function loadSaved() {
    try { savedItems = (await post('/api/sql/saved/list')).items; } catch (error) { status(error.message, 'error'); return; }
    renderSaved();
  }
  async function openFromSaved() {
    const path = $('sql-saved').value;
    if (!path) { status('Escolha uma consulta salva.', 'error'); return; }
    try {
      const r = await post('/api/sql/saved/read', { path });
      if (!(await putInEditor(r.sql, r.base, null))) return;
      openSaved = { path: r.path, revision: r.revision };
      const item = savedItems.find((i) => i.path === r.path);
      $('sql-save-name').value = item?.name ?? ''; $('sql-save-folder').value = item?.folder ?? '';
      renderSaved();
      status(`Aberta ${r.path}${r.base ? ` (base ${baseName(r.base)})` : ''}.`, 'info');
    } catch (error) { status(error.message, 'error'); }
  }
  async function saveQuery(update) {
    const sql = editor.value;
    if (!sql.trim()) { status('Escreva a consulta antes de salvar.', 'error'); return; }
    try {
      const body = update ? { path: openSaved.path, revision: openSaved.revision, base: engine(), sql } : { name: $('sql-save-name').value.trim(), base: engine(), sql, ...($('sql-save-folder').value.trim() ? { folder: $('sql-save-folder').value.trim() } : {}) };
      const r = await post('/api/sql/saved/save', body);
      openSaved = { path: r.path, revision: r.revision }; loadedText = sql;
      await loadSaved();
      status(r.created ? `Consulta salva em ${r.path}.` : `Consulta atualizada em ${r.path}.`, 'success');
    } catch (error) { status(error.message, 'error'); }
  }

  function renderHistory(entries) {
    const list = $('sql-history');
    clear(list);
    $('sql-history-count').textContent = String(entries.length);
    $('sql-history-clear').disabled = !entries.length;
    if (!entries.length) { const li = document.createElement('li'); li.className = 'directory-note'; li.textContent = 'Nada executado ainda.'; list.append(li); return; }
    for (const entry of entries.slice(0, HISTORY_SHOWN)) {
      const li = document.createElement('li'), button = document.createElement('button'), meta = document.createElement('span'), code = document.createElement('code');
      button.type = 'button'; button.className = 'sql-history-item'; button.dataset.ok = String(entry.ok);
      const when = new Date(entry.at);
      meta.className = 'sql-history-meta';
      meta.textContent = [when.toLocaleString(), baseName(entry.base), entry.server, entry.ok ? `${entry.rows ?? 0} linha(s)` : `falhou: ${entry.message ?? 'erro'}`, entry.ms === undefined ? '' : `${entry.ms} ms`].filter(Boolean).join(' · ');
      code.className = 'sql-history-sql'; code.textContent = entry.sql.replace(/\s+/g, ' ').trim();
      button.title = entry.truncated ? 'O SQL passou de 20 mil caracteres e foi guardado cortado: não dá para reexecutar daqui.' : entry.sql;
      button.disabled = !!entry.truncated;
      button.addEventListener('click', () => void putInEditor(entry.sql, entry.base, entry.server).then((done) => { if (done) status('SQL do histórico no editor. Nada foi executado.', 'info'); }));
      button.append(meta, code); li.append(button); list.append(li);
    }
  }
  async function loadHistory() {
    try { renderHistory((await post('/api/sql/history')).entries); } catch (error) { status(error.message, 'error'); }
  }
  async function clearHistory() {
    const ok = await askConfirmation({ title: 'Limpar o histórico?', message: 'Apaga o histórico de execuções desta máquina. As consultas salvas não são afetadas.', accept: 'Limpar', danger: true });
    if (!ok) return;
    try { renderHistory((await post('/api/sql/history/clear')).entries); status('Histórico limpo.', 'info'); } catch (error) { status(error.message, 'error'); }
  }

  $('sql-saved-open').addEventListener('click', () => void openFromSaved());
  $('sql-saved-update').addEventListener('click', () => { if (openSaved) void saveQuery(true); });
  $('sql-save-new').addEventListener('click', () => void saveQuery(false));
  $('sql-saved').addEventListener('change', () => { $('sql-saved-open').disabled = !$('sql-saved').value; });
  $('sql-history-clear').addEventListener('click', () => void clearHistory());
  $('sql-history-box').addEventListener('toggle', () => { if ($('sql-history-box').open) void loadHistory(); });

  return {
    /** Chamado ao abrir a aba: carrega o dicionário da base escolhida, os servidores, as consultas salvas e o histórico. */
    show() { void loadDictionary(engine()); void loadServers(); void loadSaved(); void loadHistory(); },
    /** A Conexão Fluig do cabeçalho mudou: vale para a base Fluig. */
    contextChanged() { syncControls(); },
  };
}
