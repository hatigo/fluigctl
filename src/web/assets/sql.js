import { analisar, aplicar, sugerir } from '/sql-complete.js';
import { celula, paraCsv, paraJson } from '/tabela.js';
import { paraXlsx } from '/xlsx.js';

/**
 * Aba "Consulta SQL": editor de texto com autocomplete do dicionário do RM ou do Fluig. Só lê arquivos do
 * próprio fluigctl (nada é consultado por tecla: o dicionário do Fluig e a lista de tabelas do RM vêm uma vez;
 * as colunas de cada tabela do RM, na primeira vez que a consulta a cita). Tudo vai ao DOM por textContent.
 */
export function initSql({ $, api, askConfirmation }) {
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
  const selected = () => catalogs[engine()]?.servers.find((s) => s.name === $('sql-server').value);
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
    $('sql-server').disabled = running || !catalog?.servers.length;
    $('sql-run').disabled = running || !runnable();
    const text = !server ? ''
      : server.prod ? (engine() === 'rm'
        ? 'RM de produção: a consulta livre grava uma sentença de trabalho no RM e não roda aqui. Grave a consulta como sentença e use fluigctl sentence run.'
        : `Servidor de produção: a tela não executa SQL neste destino. Use o terminal: fluigctl sql run --server ${server.name} --query "SELECT ..."`)
      : engine() === 'rm' ? 'Ao executar, o fluigctl grava o SQL numa sentença de trabalho dele neste RM (ZZ.FLCTL.*, uma por pessoa e máquina) e a executa. Só SELECT.'
      : 'Ao executar, o fluigctl usa o dataset dsFluigctlSql deste Fluig (se faltar, a tela pede para instalar). Esse dataset não tem chave nem restrição de usuário. Só SELECT.';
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
    const server = $('sql-server').value, catalog = catalogs[engine()];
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
    finally { running = false; syncControls(); }
  }
  $('sql-run').addEventListener('click', () => void run());
  $('sql-server').addEventListener('change', syncControls);
  $('sql-csv').addEventListener('click', () => { if (result) download(fileName('csv'), paraCsv({ colunas: result.columns, linhas: result.rows }, { separador: ';', bom: true }), 'text/csv;charset=utf-8'); });
  $('sql-xlsx').addEventListener('click', () => { if (result) download(fileName('xlsx'), paraXlsx({ colunas: result.columns, linhas: result.rows }).bytes, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'); });
  $('sql-json').addEventListener('click', () => { if (result) download(fileName('json'), paraJson({ colunas: result.columns, linhas: result.rows }), 'application/json;charset=utf-8'); });
  editor.addEventListener('keydown', (event) => { if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); void run(); } });

  return {
    /** Chamado ao abrir a aba: carrega o dicionário da base escolhida. */
    show() { void loadDictionary(engine()); void loadServers(); },
  };
}
