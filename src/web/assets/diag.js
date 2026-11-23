/**
 * Áreas Qualidade (lint e onde é usado), Solicitações (fila, busca, diagnóstico e visão geral) e Servidor (log, integrações lentas e comparação, uma área cada). Tudo só lê. O texto que vem do servidor, do banco ou
 * dos arquivos do projeto vai ao DOM por textContent, nunca como HTML.
 */
import { paraXlsx } from '/xlsx.js';

export function initDiag({ $, api, context }) {
  /** As ferramentas de cada área do menu (Qualidade, Solicitações e Servidor): cada área tem o seu painel, o seu seletor e as suas seções. */
  const FERRAMENTAS = { qualidade: ['lint', 'usos'], suporte: ['fila'], 'servidor-log': ['log'], 'servidor-lentas': ['integracoes'], 'servidor-comparar': ['comparar'], 'servidor-dataset': ['dataset'], mudancas: ['mudancas'] };
  const kinds = Object.values(FERRAMENTAS).flat();
  const areaDe = (k) => Object.keys(FERRAMENTAS).find((a) => FERRAMENTAS[a].includes(k));
  /** Cada área volta à última ferramenta que você usou nela. */
  const ultimaDaArea = { qualidade: 'lint', suporte: 'fila', 'servidor-log': 'log', 'servidor-lentas': 'integracoes', 'servidor-comparar': 'comparar', 'servidor-dataset': 'dataset', mudancas: 'mudancas' };
  const usaContexto = (k) => k === 'mudancas' || k === 'dataset' || k === 'log' || k === 'integracoes' || k === 'saude' || k === 'fila' || k === 'busca' || k === 'solicitacao';
  /** O servidor destas ferramentas é a Conexão Fluig do Contexto; a tela não tem outro seletor. */
  const contextServer = () => context() || '';
  const contextIsProd = () => !!catalog?.servers.find((s) => s.name === contextServer())?.prod;
  const status = (text, tone = 'info') => { $('diag-status').textContent = text; $('diag-status').dataset.tone = tone; $('diag-status').hidden = !text; };
  const ateAs = () => `Atualizado às ${new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}.`;
  const clear = (el) => el.replaceChildren();
  const el = (tag, className, text) => { const e = document.createElement(tag); if (className) e.className = className; if (text !== undefined) e.textContent = text; return e; };

  let currentKind = 'lint';
  function showKind(kind) {
    const area = areaDe(kind);
    for (const k of FERRAMENTAS[area]) {
      const active = k === kind;
      $(`diag-kind-${k}`).setAttribute('aria-selected', String(active));
      $(`diag-kind-${k}`).tabIndex = active ? 0 : -1;
      $(`diag-${k}`).hidden = !active;
    }
    // A linha da conexão e a mensagem de estado são uma só; moram no painel da área que está aberta.
    $(`${area}-panel`).querySelector('.diag-slot').append($('diag-conn'), $('diag-status'));
    ultimaDaArea[area] = kind;
    if (kind !== 'log') stopFollow();
    currentKind = kind; status(''); if (kind !== 'fila') pararAtualizacao(); syncControls();
    if (kind === 'dataset') void loadServers().then(carregarListaDeDatasets);
    if (kind === 'mudancas') void loadServers().then(autoVerMudancas);
    if (kind === 'fila') void loadServers().then(autoListar);
    else if (kind === 'comparar' || kind === 'log' || kind === 'integracoes') void loadServers();
    if (kind === 'lint') void loadRules();
  }
  for (const k of kinds) {
    $(`diag-kind-${k}`).addEventListener('click', () => showKind(k));
    $(`diag-kind-${k}`).addEventListener('keydown', (event) => {
      const irmaos = FERRAMENTAS[areaDe(k)], i = irmaos.indexOf(k);
      const next = event.key === 'ArrowRight' ? (i + 1) % irmaos.length : event.key === 'ArrowLeft' ? (i - 1 + irmaos.length) % irmaos.length : -1;
      if (next < 0) return;
      event.preventDefault(); showKind(irmaos[next]); $(`diag-kind-${irmaos[next]}`).focus();
    });
  }
  const post = (path, body = {}) => api(path, { method: 'POST', body, timeout: 130000 });

  /* ------------------------------ Conferir código ------------------------------ */
  let lint = null, rulesLoaded = false;
  async function loadRules() {
    if (rulesLoaded) return;
    try {
      const { regras } = await post('/api/diag/regras');
      const list = $('diag-lint-regras'); clear(list);
      for (const r of regras) {
        const li = el('li', 'diag-item'), sev = el('span', 'diag-sev', r.severidade), body = el('div');
        sev.dataset.nivel = r.severidade;
        body.append(el('strong', '', r.id), el('div', '', `${r.aplica}: ${r.descricao}`));
        li.append(sev, body); list.append(li);
      }
      rulesLoaded = true;
    } catch (error) { status(error.message, 'error'); }
  }
  const LINT_SHOWN = 500;
  function renderLint() {
    const list = $('diag-lint-list'); clear(list);
    const showErrors = $('diag-lint-erros').checked, showWarnings = $('diag-lint-avisos').checked;
    const items = lint.achados.filter((a) => (a.severidade === 'erro' ? showErrors : showWarnings));
    for (const a of items.slice(0, LINT_SHOWN)) {
      const li = el('li', 'diag-item'), sev = el('span', 'diag-sev', a.severidade), body = el('div');
      sev.dataset.nivel = a.severidade;
      body.append(el('div', 'diag-where', `${a.arquivo}:${a.linha}:${a.coluna}  ${a.regra}`), el('div', '', a.mensagem));
      li.append(sev, body); list.append(li);
    }
    if (items.length > LINT_SHOWN) list.append(el('li', 'directory-note', `Mostrando ${LINT_SHOWN} de ${items.length}. Rode fluigctl lint no terminal para ver todos.`));
    if (!items.length) list.append(el('li', 'directory-note', lint.achados.length ? 'Nenhum achado com esses filtros.' : 'Nenhum achado.'));
    $('diag-lint-summary').hidden = false;
    $('diag-lint-summary').textContent = `${lint.conferidos} arquivo(s) conferido(s): ${lint.erros} erro(s), ${lint.avisos} aviso(s)${lint.truncado ? ' (a lista foi cortada em 2.000)' : ''}.`;
    $('diag-lint-filters').hidden = false;
  }
  async function runLint() {
    $('diag-lint-run').disabled = true; status('Conferindo o projeto…', 'busy');
    try { lint = await post('/api/diag/lint', { escopo: $('diag-lint-escopo').value }); renderLint(); status(lint.erros ? `${lint.erros} erro(s) e ${lint.avisos} aviso(s).` : lint.avisos ? `Sem erros; ${lint.avisos} aviso(s).` : 'Nada a apontar.', lint.erros ? 'error' : 'success'); }
    catch (error) { status(error.message, 'error'); }
    finally { $('diag-lint-run').disabled = false; }
  }
  $('diag-lint-run').addEventListener('click', () => void runLint());
  $('diag-lint-erros').addEventListener('change', () => lint && renderLint());
  $('diag-lint-avisos').addEventListener('change', () => lint && renderLint());

  /* ------------------------------ Onde é usado ------------------------------ */
  function renderNode(node, container, soCodigo) {
    const box = el('div', 'diag-node');
    const noise = new Set(['mensagem', 'comentario']);
    const uses = node.usos.filter((u) => !(soCodigo && noise.has(u.tipo)));
    const head = el('div', 'diag-group', `${node.nome}${node.definidoEm.length ? `  (definido em ${node.definidoEm.join(', ')})` : ''}`);
    box.append(head, el('div', 'directory-note', uses.length ? `${uses.length} uso(s) em ${new Set(uses.map((u) => u.arquivo)).size} arquivo(s)` : 'Nenhum uso.'));
    const list = el('ul', 'diag-list');
    for (const u of uses) {
      const li = el('li', 'diag-item'), tag = el('span', 'diag-sev', u.tipo), body = el('div');
      tag.dataset.nivel = u.tipo === 'chamada' ? 'erro' : 'aviso';
      body.append(el('div', 'diag-where', `${u.arquivo}:${u.linha}`), el('div', 'diag-code', u.trecho));
      li.append(tag, body); list.append(li);
    }
    box.append(list);
    if (node.indiretos.length) { const tree = el('div', 'diag-tree'); for (const n of node.indiretos) renderNode(n, tree, soCodigo); box.append(tree); }
    container.append(box);
  }
  async function runUsos() {
    const nome = $('diag-usos-nome').value.trim();
    if (!nome) { status('Escreva o nome a procurar.', 'error'); return; }
    $('diag-usos-run').disabled = true; status('Procurando no projeto…', 'busy');
    try {
      const r = await post('/api/diag/usos', { nome, indireto: $('diag-usos-indireto').checked });
      const out = $('diag-usos-result'); clear(out);
      renderNode(r.arvore, out, $('diag-usos-codigo').checked);
      if (r.totalDinamicas) out.append(el('p', 'directory-note', `Aviso: ${r.totalDinamicas} chamada(s) de getDataset com o nome em variável (não dá para saber qual dataset): ${r.chamadasDinamicas.slice(0, 5).map((d) => `${d.arquivo}:${d.linha}`).join(', ')}. Um uso por aí não aparece acima, então "nenhum uso" não prova que ninguém usa.`));
      status(`${r.arquivosLidos} arquivo(s) lido(s).`, 'success');
    } catch (error) { status(error.message, 'error'); }
    finally { $('diag-usos-run').disabled = false; }
  }
  $('diag-usos-run').addEventListener('click', () => void runUsos());
  $('diag-usos-nome').addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); void runUsos(); } });

  /* ------------------------------ Servidores (comparar e log) ------------------------------ */
  let catalog = null;
  async function loadServers() {
    try { catalog = await api('/api/servers'); } catch (error) { status(error.message, 'error'); return; }
    for (const id of ['diag-cmp-from', 'diag-cmp-to']) {
      const select = $(id), previous = select.value; clear(select);
      select.append(new Option(catalog.servers.length ? 'Escolha o servidor…' : 'Nenhum servidor Fluig cadastrado', ''));
      for (const server of catalog.servers) { const o = new Option(server.name + (server.prod ? ' (PRODUÇÃO)' : ''), server.name); select.append(o); }
      if (catalog.servers.some((s) => s.name === previous)) select.value = previous;
    }
    syncControls();
  }
  function syncControls() {
    const from = $('diag-cmp-from').value, to = $('diag-cmp-to').value;
    $('diag-cmp-run').disabled = !catalog || !from || !to || from === to;
    const conn = $('diag-conn'), nome = contextServer(), prod = contextIsProd();
    const ok = !!catalog && !!nome;
    conn.hidden = !usaContexto(currentKind);
    conn.dataset.prod = prod ? 'true' : 'false';
    conn.textContent = !nome ? 'Escolha uma Conexão Fluig no Contexto para usar esta ferramenta.'
      : prod ? `Conexão Fluig: ${nome} · PRODUÇÃO. Aqui só se lê; nada é alterado.`
      : `Conexão Fluig: ${nome}. Para trocar, use o seletor do Contexto.`;
    $('diag-log-run').disabled = !ok;
    $('diag-log-follow').disabled = $('diag-log-run').disabled;
    $('diag-fila-run').disabled = !ok;
    $('diag-saude-run').disabled = !ok;
    $('diag-int-run').disabled = !ok;
    $('diag-busca-run').disabled = !ok;
    $('diag-sol-run').disabled = !ok;
    $('ds-rodar').disabled = !ok;
    $('mud-atualizar').disabled = !ok;
  }
  for (const id of ['diag-cmp-from', 'diag-cmp-to']) $(id).addEventListener('change', () => { stopFollow(); syncControls(); });

  /* ------------------------------ Comparar servidores ------------------------------ */
  let compareId = null;
  const ROTULOS = [['diferentes', 'diferente'], ['soDescricao', 'só a descrição'], ['soNaOrigem', 'só na origem'], ['soNoDestino', 'só no destino'], ['ilegiveis', 'ilegível']];
  function renderCompare(r) {
    const out = $('diag-cmp-result'); clear(out); $('diag-cmp-diff').hidden = true;
    for (const [tipo, g] of Object.entries(r.grupos)) {
      const parts = [`${g.iguais.length} iguais`, ...ROTULOS.filter(([c]) => g[c].length).map(([c, rot]) => `${g[c].length} ${rot}`)];
      out.append(el('div', 'diag-group', `${tipo}: ${parts.join(' · ')}`));
      for (const [campo, rotulo] of ROTULOS) for (const nome of g[campo]) {
        const row = el('div', 'diag-cmp-row'); row.append(el('span', 'diag-sev', rotulo), el('span', 'diag-code', nome));
        if (campo === 'diferentes') { const b = el('button', 'button-small', 'Ver diferença'); b.type = 'button'; b.addEventListener('click', () => void showDiff(tipo, nome)); row.append(b); }
        out.append(row);
      }
    }
  }
  async function runCompare() {
    const tipos = ['datasets', 'eventos', 'mecanismos', ...($('diag-cmp-processos').checked ? ['processos'] : [])];
    $('diag-cmp-run').disabled = true; status('Lendo os dois servidores…', 'busy');
    try {
      const r = await post('/api/diag/comparar', { from: $('diag-cmp-from').value, to: $('diag-cmp-to').value, revision: catalog.revision, tipos });
      compareId = r.id; renderCompare(r);
      status(`Comparado ${r.de} (${r.urlOrigem}) com ${r.para} (${r.urlDestino}).`, 'success');
    } catch (error) { status(error.message, 'error'); }
    finally { syncControls(); }
  }
  async function showDiff(tipo, nome) {
    const pre = $('diag-cmp-diff');
    try {
      const r = await post('/api/diag/diferenca', { id: compareId, tipo, nome });
      clear(pre); pre.hidden = false;
      pre.append(el('div', 'diag-where', `--- ${r.de} ${tipo}:${nome}\n+++ ${r.para} ${tipo}:${nome}`));
      if (r.igual) pre.append(el('div', '', '(o código é igual; só a descrição difere)'));
      r.trechos.forEach((t, i) => {
        if (i > 0) pre.append(el('div', 'diag-where', '...'));
        for (const l of t) pre.append(el('div', l.marca === '+' ? 'mais' : l.marca === '-' ? 'menos' : '', `${l.marca}${l.texto}`));
      });
      pre.scrollIntoView({ block: 'nearest' });
    } catch (error) { status(error.message, 'error'); }
  }
  $('diag-cmp-run').addEventListener('click', () => void runCompare());

  /* ------------------------------ Log do servidor ------------------------------ */
  let position = null, timer = null, entries = [];
  const MAX_ENTRIES = 3000;
  function logParams(extra = {}) {
    const p = { server: contextServer(), revision: catalog.revision, linhas: Number($('diag-log-linhas').value) || 200, ...extra };
    if ($('diag-log-grep').value) p.grep = $('diag-log-grep').value;
    if ($('diag-log-nivel').value) p.nivel = $('diag-log-nivel').value;
    return p;
  }
  /** Só o que falhou chama atenção: ERROR/FATAL em vermelho e WARN em âmbar; o resto fica como está. O texto segue sendo `entradas.join("\n")`. */
  const NIVEL_DO_LOG = /^\S+\s+\S+\s+(ERROR|FATAL|WARN)\b/;
  function renderLog() {
    const saida = $('diag-log-out'), parte = document.createDocumentFragment();
    entries.forEach((entrada, i) => {
      if (i > 0) parte.append('\n');
      const nivel = NIVEL_DO_LOG.exec(entrada)?.[1];
      if (!nivel) { parte.append(entrada); return; }
      const span = document.createElement('span'); span.className = nivel === 'WARN' ? 'log-aviso' : 'log-erro'; span.textContent = entrada; parte.append(span);
    });
    saida.replaceChildren(parte); saida.scrollTop = saida.scrollHeight;
  }
  function logProblem(r) {
    const note = $('diag-log-note');
    if (r.naoInstalado) { note.hidden = false; note.textContent = `${r.message} (a tela não instala: rode no terminal ${r.command}).`; status('O dataset de log não está instalado neste servidor.', 'error'); return true; }
    note.hidden = true; return false;
  }
  async function readLog() {
    stopFollow(); $('diag-log-run').disabled = true; status('Lendo o log…', 'busy');
    try {
      const desde = Number($('diag-log-desde').value);
      const r = await post('/api/diag/log', logParams(desde ? { desdeMin: desde } : {}));
      if (logProblem(r)) return;
      entries = r.entradas; position = r.posicao; renderLog();
      status(`${r.entradas.length} entrada(s) de ${r.arquivo || 'server.log'}.`, 'success');
    } catch (error) { status(error.message, 'error'); }
    finally { syncControls(); }
  }
  async function poll() {
    try {
      const r = await post('/api/diag/log', logParams({ linhas: 5000, aPartirDe: position }));
      if (logProblem(r)) { stopFollow(); return; }
      if (r.rotacionado) entries.push('--- o server.log foi trocado (rotação) ---');
      if (r.entradas.length) { entries = entries.concat(r.entradas).slice(-MAX_ENTRIES); renderLog(); }
      position = r.posicao;
    } catch (error) { status(error.message, 'error'); stopFollow(); }
  }
  function stopFollow() {
    if (timer) { clearInterval(timer); timer = null; }
    $('diag-log-follow').setAttribute('aria-pressed', 'false'); $('diag-log-follow').textContent = 'Acompanhar';
  }
  async function toggleFollow() {
    if (timer) { stopFollow(); status('Parou de acompanhar.', 'info'); return; }
    if (position === null) { await readLog(); if (position === null) return; }
    $('diag-log-follow').setAttribute('aria-pressed', 'true'); $('diag-log-follow').textContent = 'Parar';
    status('Acompanhando o log (a cada 2 s).', 'info');
    timer = setInterval(() => void poll(), 2000);
  }
  $('diag-log-run').addEventListener('click', () => void readLog());
  $('diag-log-follow').addEventListener('click', () => void toggleFollow());
  for (const id of ['diag-log-grep', 'diag-log-nivel', 'diag-log-desde', 'diag-log-linhas']) $(id).addEventListener('change', () => { stopFollow(); position = null; });


  /* ------------------------------ Ações que escrevem na solicitação (simular, ver o que muda, confirmar) ------------------------------ */
  let diagnosticoAtual = null, acaoAtual = null, planoFeito = false;
  const resultadoAcao = (texto, tom = 'info') => { const e = $('sup-acao-resultado'); e.hidden = !texto; e.textContent = texto; e.dataset.tone = tom; };
  function fecharAcao() { $('sup-acao-confirmar').textContent = 'Confirmar'; acaoAtual = null; planoFeito = false; $('sup-acao').hidden = true; $('sup-acao-senha').value = ''; $('sup-acao-plano').hidden = true; $('sup-acao-confirmar').disabled = true; resultadoAcao(''); }
  /** O que cada botão pode fazer com o que o diagnóstico viu (o servidor ainda confere tudo de novo na hora). */
  function renderBotoesDeAcao(dg) {
    diagnosticoAtual = dg; fecharAcao();
    const aberta = dg.situacao === 'aberta';
    const comPessoa = dg.posicoes.some((p) => p.tipo === 'pessoa' || p.tipo === 'pool');
    const emAutomatica = dg.posicoes.some((p) => p.tipo === 'automatica');
    const regra = (botao, ok, porque) => { botao.disabled = !ok; botao.title = ok ? '' : porque; };
    const motivoMover = !aberta ? 'A solicitação não está aberta.' : emAutomatica && !comPessoa ? 'Está numa etapa automática: o job do servidor ainda vai rodar.' : !comPessoa ? 'Não há tarefa aberta para mover.' : '';
    regra($('sup-mover'), !motivoMover, motivoMover);
    regra($('sup-repetir'), !motivoMover && dg.falhas.length > 0, motivoMover || 'Não há falha de etapa automática registrada para repetir.');
    regra($('sup-cancelar'), aberta, 'A solicitação não está aberta.');
    if (dg.falhas.length) $('sup-repetir').textContent = `Repetir "${dg.falhas[0].nomeEstado}"…`; else $('sup-repetir').textContent = 'Repetir a etapa de erro…';
  }
  /** O detalhe é de uma solicitação de UM servidor: ao trocar de cliente ele sai, para nenhuma ação apontar a solicitação errada. */
  function limparDetalhe() {
    diagnosticoAtual = null; fecharAcao(); selecionada = null;
    $('diag-sol-out').textContent = ''; $('sup-frase').hidden = true; $('sup-acoes').hidden = true; $('sup-vazio').hidden = false; $('diag-sol-numero').value = '';
    for (const id of ['diag-sol-codigo', 'diag-sol-tempo', 'diag-sol-campos', 'diag-sol-rat']) $(id).hidden = true;
  }
  async function abrirAcao(tipo) {
    const dg = diagnosticoAtual; if (!dg) return;
    fecharAcao(); acaoAtual = { tipo, de: dg.posicoes.find((p) => p.tipo === 'pessoa' || p.tipo === 'pool')?.estado };
    $('sup-acao').hidden = false;
    $('sup-acao-titulo').textContent = tipo === 'mover' ? `Mover a solicitação ${dg.id} para outra etapa` : tipo === 'repetir' ? `Repetir "${dg.falhas[0].nomeEstado}" na solicitação ${dg.id}` : `Cancelar a solicitação ${dg.id}`;
    $('sup-acao-para-rotulo').hidden = tipo !== 'mover';
    $('sup-acao-fixo').hidden = tipo !== 'repetir';
    if (tipo === 'repetir') { acaoAtual.para = dg.falhas[0].estado; $('sup-acao-fixo').textContent = `Volta para a etapa "${dg.falhas[0].nomeEstado}" (estado ${dg.falhas[0].estado}), que falhou por último.`; }
    $('sup-acao-texto-nome').textContent = tipo === 'cancelar' ? 'Motivo (obrigatório; fica no histórico)' : 'Comentário (opcional)';
    $('sup-acao-texto').value = '';
    if (tipo === 'mover') {
      const select = $('sup-acao-para'); clear(select); select.append(new Option('Carregando as etapas…', ''));
      try {
        const r = await post('/api/diag/etapas', { server: contextServer(), revision: catalog.revision, processo: dg.processId, versao: dg.versao });
        clear(select); select.append(new Option('Escolha a etapa de destino…', ''));
        for (const e of r.etapas) select.append(new Option(`${e.nome || '(sem nome)'} · estado ${e.estado}`, String(e.estado)));
      } catch (error) { resultadoAcao(error.message, 'error'); }
    }
    $('sup-acao').scrollIntoView({ block: 'nearest' });
  }
  const corpoDaAcao = (simular) => ({
    server: contextServer(), revision: catalog.revision, numero: diagnosticoAtual.id, acao: acaoAtual.tipo === 'cancelar' ? 'cancelar' : 'mover', simular,
    ...(acaoAtual.tipo === 'cancelar' ? {} : { para: acaoAtual.tipo === 'repetir' ? acaoAtual.para : Number($('sup-acao-para').value) || undefined, ...(acaoAtual.de ? { de: acaoAtual.de } : {}) }),
    ...($('sup-acao-texto').value.trim() ? { comentario: $('sup-acao-texto').value.trim() } : {}),
  });
  /** Qualquer mudança no formulário invalida a simulação: é preciso simular de novo antes de confirmar. */
  function invalidarPlano() { planoFeito = false; $('sup-acao-confirmar').disabled = true; $('sup-acao-plano').hidden = true; $('sup-acao-senha-rotulo').hidden = true; }
  async function simularAcao() {
    if (!acaoAtual) return;
    $('sup-acao-simular').disabled = true; resultadoAcao('Simulando…', 'info');
    try {
      const r = await post('/api/diag/acao', corpoDaAcao(true));
      const nomePara = acaoAtual.tipo === 'cancelar' ? '' : acaoAtual.tipo === 'repetir' ? `"${diagnosticoAtual.falhas[0].nomeEstado}" (estado ${acaoAtual.para})` : `"${$('sup-acao-para').selectedOptions[0]?.textContent || ''}"`;
      const linhas = acaoAtual.tipo === 'cancelar'
        ? [`Cancelar a solicitação ${r.numero} (${r.processId} v${r.versao}).`, 'Cancelar não tem volta.', `Motivo: ${$('sup-acao-texto').value.trim()}`]
        : [`Solicitação ${r.numero}`, `De:   "${r.de.nome}" (estado ${r.de.estado}, com ${r.de.responsavel || '—'})`, `Para: ${nomePara}`, ...(r.assumida ? ['Antes de mover, assume a tarefa do grupo.'] : []), ...($('sup-acao-texto').value.trim() ? [`Comentário: ${$('sup-acao-texto').value.trim()}`] : [])];
      linhas.push(`Servidor: ${contextServer()}${r.producao ? ' · PRODUÇÃO' : ''}`, 'Nada foi alterado ainda.');
      $('sup-acao-plano').textContent = linhas.join('\n'); $('sup-acao-plano').hidden = false;
      $('sup-acao-senha-rotulo').hidden = !r.producao;
      planoFeito = true; $('sup-acao-confirmar').disabled = false; resultadoAcao('');
      // O botão diz onde vai escrever: em hml e em produção a ação é a mesma, o destino não.
      $('sup-acao-confirmar').textContent = `Confirmar em ${contextServer()}${contextIsProd() ? ' (PRODUÇÃO)' : ''}`;
    } catch (error) { invalidarPlano(); resultadoAcao(error.message, 'error'); }
    finally { $('sup-acao-simular').disabled = false; }
  }
  async function confirmarAcao() {
    if (!acaoAtual || !planoFeito) return;
    const senha = $('sup-acao-senha').value; $('sup-acao-senha').value = '';
    $('sup-acao-confirmar').disabled = true; $('sup-acao-simular').disabled = true; resultadoAcao('Executando…', 'info');
    let feita;
    try {
      feita = await post('/api/diag/acao', { ...corpoDaAcao(false), ...(senha ? { senha } : {}) });
    } catch (error) {
      // Nada garante que não escreveu (a resposta pode ter se perdido): confira o diagnóstico antes de tentar de novo.
      planoFeito = true; $('sup-acao-confirmar').disabled = false; $('sup-acao-simular').disabled = false; resultadoAcao(error.message, 'error'); return;
    }
    $('sup-acao-simular').disabled = false;
    await runSolicitacao();
    if (fila) void runFila(true);
    // Mover relê a solicitação depois: a tela diz se a conferência fechou, em vez de só "executada".
    const c = feita?.conferencia;
    if (c?.estado === 'ainda-aberta') status(c.texto, 'error');
    else if (c?.estado === 'nao-lida') status(`${c.texto} O diagnóstico foi atualizado.`, 'info');
    else status(c ? `Ação executada. ${c.texto}` : 'Ação executada; o diagnóstico foi atualizado.', 'success');
  }
  $('sup-pedir-agente').addEventListener('click', () => {
    if (!diagnosticoAtual) return;
    const diagnostico = $('diag-sol-out').textContent.trim();
    document.dispatchEvent(new CustomEvent('fluigctl:para-agente', { detail: { tipo: 'investigar', servidor: contextServer(), solicitacao: diagnosticoAtual.id, ...(diagnostico ? { anexo: { rotulo: `Diagnóstico da solicitação ${diagnosticoAtual.id}`, texto: diagnostico } } : {}) } }));
  });
  $('sup-mover').addEventListener('click', () => void abrirAcao('mover'));
  $('sup-repetir').addEventListener('click', () => void abrirAcao('repetir'));
  $('sup-cancelar').addEventListener('click', () => void abrirAcao('cancelar'));
  $('sup-acao-simular').addEventListener('click', () => void simularAcao());
  $('sup-acao-confirmar').addEventListener('click', () => void confirmarAcao());
  $('sup-acao-fechar').addEventListener('click', fecharAcao);
  for (const id of ['sup-acao-para', 'sup-acao-texto']) $(id).addEventListener('input', invalidarPlano);

  /* ------------------------------ Rodar dataset ------------------------------ */
  let ultimoDataset = null, listaCarregadaPara = '';
  const linhaDe = (caixa, tipo) => {
    const linha = el('div', 'ds-linha'), remove = el('button', 'button-small', 'Remover');
    remove.type = 'button'; remove.addEventListener('click', () => linha.remove());
    const nome = el('input'); nome.type = 'text'; nome.maxLength = 120; nome.placeholder = tipo === 'param' ? 'nome (ex.: documentid)' : 'coluna'; nome.autocomplete = 'off'; nome.spellcheck = false; nome.dataset.campo = 'nome';
    const valor = el('input'); valor.type = 'text'; valor.maxLength = 500; valor.placeholder = 'valor'; valor.autocomplete = 'off'; valor.spellcheck = false; valor.dataset.campo = 'valor';
    linha.append(nome);
    if (tipo === 'filtro') {
      const op = el('select'); op.dataset.campo = 'op'; for (const [v, t] of [['=', 'igual a'], ['!=', 'diferente de'], ['~', 'contém (use %)']]) op.append(new Option(t, v));
      linha.append(op);
    } else linha.append(el('span', 'directory-note', '='));
    linha.append(valor, remove); caixa.append(linha); nome.focus();
  };
  const lerLinhas = (caixa) => [...caixa.querySelectorAll('.ds-linha')].map((l) => ({ nome: l.querySelector('[data-campo=nome]').value.trim(), valor: l.querySelector('[data-campo=valor]').value, op: l.querySelector('[data-campo=op]')?.value })).filter((x) => x.nome);
  $('ds-param-novo').addEventListener('click', () => linhaDe($('ds-params'), 'param'));
  $('ds-filtro-novo').addEventListener('click', () => linhaDe($('ds-filtros'), 'filtro'));
  async function carregarListaDeDatasets() {
    if (!catalog || !contextServer() || listaCarregadaPara === contextServer()) return;
    listaCarregadaPara = contextServer();
    try {
      const r = await post('/api/diag/datasets', { server: contextServer(), revision: catalog.revision });
      const lista = $('ds-lista'); clear(lista);
      for (const nome of r.datasets) lista.append(new Option(nome, nome));
    } catch { listaCarregadaPara = ''; /* a lista só ajuda a completar o nome: sem ela, digite */ }
  }
  const divide = (texto) => texto.split(',').map((x) => x.trim()).filter(Boolean);
  function limparSaidaDoDataset() { ultimoDataset = null; clear($('ds-tabela')); for (const id of ['ds-nota', 'ds-resumo', 'ds-saidas']) $(id).hidden = true; }
  async function rodarDataset() {
    const nome = $('ds-nome').value.trim();
    if (!nome) { status('Informe o nome do dataset.', 'error'); return; }
    $('ds-rodar').disabled = true; status('Rodando o dataset…', 'busy'); limparSaidaDoDataset();
    const corpo = {
      server: contextServer(), revision: catalog.revision, nome, limite: Number($('ds-limite').value) || 200,
      parametros: lerLinhas($('ds-params')).map((p) => ({ nome: p.nome, valor: p.valor })),
      filtros: lerLinhas($('ds-filtros')).map((f) => ({ campo: f.nome, op: f.op, valor: f.valor })),
      ...(divide($('ds-campos').value).length ? { campos: divide($('ds-campos').value) } : {}),
      ...(divide($('ds-ordem').value).length ? { ordem: divide($('ds-ordem').value) } : {}),
    };
    try {
      const r = await post('/api/diag/dataset', corpo);
      ultimoDataset = r;
      const tabela = $('ds-tabela'), cab = el('thead'), tr = el('tr');
      for (const c of r.colunas) tr.append(el('th', '', c));
      cab.append(tr); tabela.append(cab);
      const corpoTabela = el('tbody');
      for (const linha of r.linhas) { const l = el('tr'); for (const v of linha) l.append(el('td', '', v)); corpoTabela.append(l); }
      tabela.append(corpoTabela);
      $('ds-resumo').hidden = false; $('ds-resumo').textContent = `${r.total} linha(s)${r.truncado ? `, mostrando ${r.linhas.length}` : ''} de ${r.nome}${r.producao ? ' · PRODUÇÃO' : ''}.`;
      if (r.avisos.length) { $('ds-nota').hidden = false; $('ds-nota').textContent = r.avisos.map((a) => `Aviso: ${a}`).join(' '); }
      $('ds-saidas').hidden = !r.linhas.length;
      status(ateAs(), 'success');
    } catch (error) {
      status(error.message, 'error');
    } finally { syncControls(); }
  }
  $('ds-rodar').addEventListener('click', () => void rodarDataset());
  $('ds-nome').addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); void rodarDataset(); } });
  $('ds-xlsx').addEventListener('click', () => {
    if (!ultimoDataset) return;
    const linhas = ultimoDataset.linhas.map((l) => Object.fromEntries(ultimoDataset.colunas.map((c, i) => [c, l[i]])));
    download(`dataset-${ultimoDataset.nome}-${stamp()}.xlsx`, paraXlsx({ colunas: ultimoDataset.colunas, linhas }).bytes, XLSX);
  });
  $('ds-json').addEventListener('click', () => {
    if (!ultimoDataset) return;
    void copiar(JSON.stringify(ultimoDataset.linhas.map((l) => Object.fromEntries(ultimoDataset.colunas.map((c, i) => [c, l[i]]))), null, 2), 'Linhas copiadas como JSON.');
  });

  /* ------------------------------ Publicar mudanças (git → servidor) ------------------------------ */
  let mudancas = null, planoDeMudancas = null;
  /** Pasta de destino de cada formulário novo: id do item -> { id, nome } no servidor. Vale para a conexão atual; some ao trocar de cliente. */
  let pastasEscolhidas = {};
  /** Nome do dataset e tipo de cada formulário novo (vazio = o padrão do push form). */
  let opcoesDoNovo = {};
  const novosDoCorpo = () => (Object.keys(opcoesDoNovo).length ? { novos: opcoesDoNovo } : {});
  const pastasDoCorpo = () => (Object.keys(pastasEscolhidas).length ? { pastas: Object.fromEntries(Object.entries(pastasEscolhidas).map(([item, p]) => [item, p.id])) } : {});
  const resultadoMud = (texto, tom = 'info') => { const e = $('mud-resultado'); e.hidden = !texto; e.textContent = texto; e.dataset.tone = tom; };
  const escolhidosDeMudancas = () => [...document.querySelectorAll('#mud-lista input[type=checkbox]:checked')].map((c) => c.value);
  function limparMudancas() { mudancas = null; planoDeMudancas = null; pastasEscolhidas = {}; opcoesDoNovo = {}; clear($('mud-lista')); clear($('mud-resultados')); $('mud-resultados').hidden = true; $('mud-acoes').hidden = true; $('mud-nota').hidden = true; $('mud-senha-rotulo').hidden = true; $('mud-senha').value = ''; $('mud-publicar').disabled = true; resultadoMud(''); }
  function invalidarPlanoDeMudancas() {
    planoDeMudancas = null; $('mud-publicar').disabled = true; $('mud-senha-rotulo').hidden = true; resultadoMud('');
    clear($('mud-resultados')); $('mud-resultados').hidden = true;
    $('mud-simular').disabled = escolhidosDeMudancas().length === 0;
  }
  $('mud-filtro-limpar').addEventListener('click', () => { filtroDeMudancas = null; mostrarFiltroDeMudancas(); void verMudancas(); });
  function autoVerMudancas() { if (currentKind === 'mudancas' && !$('mudancas-panel').hidden && catalog && contextServer() && !mudancas) void verMudancas(); }
  let leituraDeMudancas = 0;
  // O filtro de um processo (vem da aba Arquivos): ids "tipo:caminho" relativos ao projeto; os do git são relativos à raiz do repositório.
  let filtroDeMudancas = null;
  const semBarra = (t) => t.replace(/\/+$/, '');
  function casaComOFiltro(id, lista) {
    const i = id.indexOf(':'), tipo = id.slice(0, i), alvo = semBarra(id.slice(i + 1));
    return lista.some((f) => { const j = f.indexOf(':'); if (f.slice(0, j) !== tipo) return false; const fa = semBarra(f.slice(j + 1)); return alvo === fa || alvo.endsWith(`/${fa}`) || fa.endsWith(`/${alvo}`); });
  }
  function mostrarFiltroDeMudancas() {
    $('mud-filtro').hidden = !filtroDeMudancas;
    if (filtroDeMudancas) $('mud-filtro-texto').textContent = `Só o processo ${filtroDeMudancas.rotulo}: o que é dele vem marcado; o que ele apenas usa aparece sem marca.`;
  }
  async function verMudancas() {
    // Duas leituras ao mesmo tempo (abrir a tela e trocar de conexão) listavam cada item duas vezes: só a última vale.
    const minha = ++leituraDeMudancas;
    $('mud-atualizar').disabled = true; status('Lendo as mudanças do git…', 'busy'); limparMudancas();
    try {
      const r = await post('/api/diag/mudancas', { server: contextServer(), ...($('mud-desde').value.trim() ? { desde: $('mud-desde').value.trim() } : {}) });
      if (minha !== leituraDeMudancas) return;
      mudancas = r;
      const lista = $('mud-lista');
      if (!r.itens.length) { $('mud-nota').hidden = false; $('mud-nota').textContent = r.desde ? `Nada mudou desde ${r.desde}.` : 'Nada sem commit neste projeto.'; status(ateAs(), 'success'); return; }
      const itensDaTela = filtroDeMudancas ? r.itens.filter((i) => casaComOFiltro(i.id, [...filtroDeMudancas.proprios, ...filtroDeMudancas.usados])) : r.itens;
      mostrarFiltroDeMudancas(itensDaTela.length);
      if (filtroDeMudancas && !itensDaTela.length) { $('mud-nota').hidden = false; $('mud-nota').textContent = `Nada mudou no git que seja do processo ${filtroDeMudancas.rotulo}. Use "Mostrar tudo" para ver as outras mudanças.`; status(ateAs(), 'success'); return; }
      for (const item of itensDaTela) {
        const li = el('li', 'mud-item'); li.dataset.suportado = String(item.suportado);
        // Com o filtro de um processo, o que ele só usa (um dataset compartilhado, por exemplo) aparece, mas fica desmarcado.
        const caixa = el('input'); caixa.type = 'checkbox'; caixa.value = item.id; caixa.disabled = !item.suportado; caixa.checked = item.suportado && (!filtroDeMudancas || casaComOFiltro(item.id, filtroDeMudancas.proprios));
        caixa.addEventListener('change', invalidarPlanoDeMudancas);
        const rotulo = el('label'); rotulo.append(el('strong', '', item.rotulo), el('span', 'mud-tipo', item.tipo));
        li.append(caixa, rotulo);
        if (item.detalhe) li.append(el('div', 'mud-detalhe', item.detalhe));
        if (!item.suportado && item.comando) li.append(el('div', 'mud-comando', `Pelo terminal: ${item.comando}`));
        lista.append(li);
      }
      const publicaveis = r.itens.filter((i) => i.suportado).length;
      $('mud-acoes').hidden = publicaveis === 0; $('mud-simular').disabled = escolhidosDeMudancas().length === 0;
      $('mud-nota').hidden = false; $('mud-nota').textContent = `${r.itens.length} mudança(s)${r.desde ? ` desde ${r.desde}` : ' sem commit'}. Para: ${contextServer()}${contextIsProd() ? ' · PRODUÇÃO' : ''}.${publicaveis === 0 ? ' Nenhuma pode ser publicada por esta tela: use o comando mostrado em cada uma, no terminal.' : ''}`;
      status(ateAs(), 'success');
    } catch (error) { status(error.message, 'error'); }
    finally { syncControls(); }
  }
  function seletorDePasta(li, itemId) {
    const caixa = el('div', 'mud-pasta'), caminho = el('div', 'mud-pasta-caminho'), lista = el('ul', 'mud-pasta-lista'), usar = el('button', 'button-small button-primary', 'Entre numa pasta para usá-la');
    usar.type = 'button'; usar.disabled = true;
    caixa.append(el('p', 'directory-note', 'Escolha a pasta do servidor onde o formulário será criado: navegue pelas pastas e use a que for a certa. Depois de criado, a pasta não se corrige por atualização.'), caminho, lista, usar);
    // Além da pasta: o nome do dataset do formulário (vazio = ds<nome>) e o tipo. Pasta, dataset e tipo não se corrigem depois por atualização.
    const dataset = el('input'), tipo = el('select');
    dataset.type = 'text'; dataset.maxLength = 100; dataset.autocomplete = 'off'; dataset.spellcheck = false; dataset.placeholder = 'vazio = ds<nome do formulário>'; dataset.setAttribute('aria-label', 'Nome do dataset do formulário'); dataset.className = 'mud-novo-dataset';
    tipo.setAttribute('aria-label', 'Tipo do formulário'); tipo.className = 'mud-novo-tipo';
    tipo.append(new Option('Lista: com tabela no banco (recomendado)', 'list'), new Option('Formulário: SEM tabela no banco (consulta por documentid não funciona)', 'form'));
    dataset.value = opcoesDoNovo[itemId]?.dataset || ''; tipo.value = opcoesDoNovo[itemId]?.persistencia || 'list';
    const rotulo = (texto, campo) => { const l = el('label', '', texto); l.append(campo); return l; };
    const opcoes = el('div', 'mud-novo-opcoes');
    opcoes.append(rotulo('Nome do dataset ', dataset), rotulo('Tipo ', tipo));
    caixa.insertBefore(opcoes, usar);
    li.append(caixa);
    let atual = null;
    const botao = (texto, aoClicar) => { const b = el('button', 'button-small', texto); b.type = 'button'; b.addEventListener('click', aoClicar); return b; };
    async function ir(pai) {
      lista.replaceChildren(el('li', 'mud-pasta-vazia', 'Lendo as pastas…')); usar.disabled = true;
      try {
        const r = await post('/api/diag/pastas', { server: contextServer(), revision: catalog.revision, ...(pai ? { pai } : {}) });
        atual = r.atual;
        caminho.replaceChildren(botao('Raiz', () => void ir(0)));
        for (const p of r.caminho) caminho.append(' › ', botao(p.nome, () => void ir(p.id)));
        lista.replaceChildren();
        if (!r.pastas.length) lista.append(el('li', 'mud-pasta-vazia', 'Sem subpastas.'));
        for (const p of r.pastas) { const item = el('li'); item.append(botao(p.nome, () => void ir(p.id))); lista.append(item); }
        usar.disabled = !atual; usar.textContent = atual ? `Usar a pasta "${atual.nome}"` : 'Entre numa pasta para usá-la';
      } catch (error) { lista.replaceChildren(el('li', 'mud-pasta-vazia', error.message)); }
    }
    usar.addEventListener('click', () => {
      if (!atual) return;
      pastasEscolhidas[itemId] = { id: atual.id, nome: atual.nome };
      const novo = {};
      if (dataset.value.trim()) novo.dataset = dataset.value.trim();
      if (tipo.value !== 'list') novo.persistencia = tipo.value;
      if (Object.keys(novo).length) opcoesDoNovo[itemId] = novo; else delete opcoesDoNovo[itemId];
      void simularMudancas();
    });
    void ir(0);
  }
  function mostrarResultadosDeMudancas(r) {
    const ul = $('mud-resultados'); clear(ul); ul.hidden = false;
    for (const x of r.resultados) {
      const li = el('li', 'mud-res'); li.dataset.estado = x.estado;
      li.append(el('strong', '', `${{ ok: r.simulado ? 'Seria feito' : 'Feito', erro: 'Falhou', 'nao-executado': 'Não executado', pasta: 'Escolha a pasta' }[x.estado]} · ${x.rotulo}`), el('span', 'mud-res-texto', x.resumo));
      ul.append(li);
      // Formulário novo: a pasta de destino é sempre escolhida, navegando nas pastas do servidor.
      if (x.estado === 'pasta') seletorDePasta(li, x.id);
      else if (x.estado === 'ok' && pastasEscolhidas[x.id] && r.simulado) {
        const trocar = el('button', 'button-small', 'Trocar a pasta ou as opções'); trocar.type = 'button';
        trocar.addEventListener('click', () => { trocar.remove(); seletorDePasta(li, x.id); });
        li.append(trocar);
      }
    }
  }
  async function simularMudancas() {
    const itens = escolhidosDeMudancas(); if (!itens.length) return;
    $('mud-simular').disabled = true; resultadoMud('Simulando…', 'info');
    try {
      const r = await post('/api/diag/publicar', { server: contextServer(), revision: catalog.revision, simular: true, itens, ...pastasDoCorpo(), ...novosDoCorpo(), ...($('mud-desde').value.trim() ? { desde: $('mud-desde').value.trim() } : {}) });
      mostrarResultadosDeMudancas(r); resultadoMud('Nada foi publicado. Confira o que seria feito e, se estiver certo, publique.', 'info');
      const tudoOk = r.resultados.every((x) => x.estado === 'ok');
      planoDeMudancas = tudoOk ? itens : null;
      $('mud-publicar').disabled = !tudoOk; $('mud-senha-rotulo').hidden = !(tudoOk && r.producao);
      const soFaltaPasta = !tudoOk && r.resultados.every((x) => x.estado === 'ok' || x.estado === 'pasta');
      if (soFaltaPasta) resultadoMud('Falta escolher a pasta de destino do formulário novo. Escolha acima e a simulação roda de novo.', 'info');
      else if (!tudoOk) resultadoMud('A simulação achou problema: corrija o que falhou antes de publicar.', 'error');
    } catch (error) { invalidarPlanoDeMudancas(); resultadoMud(error.message, 'error'); }
    finally { $('mud-simular').disabled = escolhidosDeMudancas().length === 0; }
  }
  async function publicarMudancas() {
    if (!planoDeMudancas) return;
    const senha = $('mud-senha').value; $('mud-senha').value = '';
    $('mud-publicar').disabled = true; $('mud-simular').disabled = true; resultadoMud('Publicando…', 'info');
    try {
      const r = await post('/api/diag/publicar', { server: contextServer(), revision: catalog.revision, simular: false, itens: planoDeMudancas, ...pastasDoCorpo(), ...novosDoCorpo(), ...($('mud-desde').value.trim() ? { desde: $('mud-desde').value.trim() } : {}), ...(senha ? { senha } : {}) });
      mostrarResultadosDeMudancas(r);
      const falhou = r.resultados.some((x) => x.estado === 'erro');
      planoDeMudancas = null;
      resultadoMud(falhou ? 'A publicação parou num erro: o que veio depois não foi executado. Confira o servidor.' : 'Publicado. Confira o resultado de cada item.', falhou ? 'error' : 'success');
      status(falhou ? 'A publicação teve erro.' : 'Publicação concluída.', falhou ? 'error' : 'success');
    } catch (error) {
      // O servidor recusou antes de escrever (senha, estado) ou a resposta se perdeu: simular de novo e conferir o servidor.
      planoDeMudancas = null; $('mud-senha-rotulo').hidden = true; resultadoMud(error.message, 'error');
    } finally { $('mud-simular').disabled = escolhidosDeMudancas().length === 0; }
  }
  $('mud-atualizar').addEventListener('click', () => void verMudancas());
  $('mud-desde').addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); void verMudancas(); } });
  $('mud-simular').addEventListener('click', () => void simularMudancas());
  $('mud-publicar').addEventListener('click', () => void publicarMudancas());

  /* ------------------------------ Fila do suporte e diagnóstico de uma solicitação ------------------------------ */
  const idade = (ms) => (ms >= 86_400_000 ? `${Math.floor(ms / 86_400_000)} d` : ms >= 3_600_000 ? `${Math.floor(ms / 3_600_000)} h` : `${Math.max(1, Math.round(ms / 60_000))} min`);
  let fila = null, achadas = null;
  function download(name, content, type) {
    const url = URL.createObjectURL(new Blob([content], { type }));
    const a = document.createElement('a');
    a.href = url; a.download = name; a.hidden = true;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }
  const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-');
  const hora = (ms) => { const d = new Date(ms), z = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}:${z(d.getMinutes())}`; };
  /** O que está na tela (já filtrado e ordenado), uma linha por solicitação; as mesmas colunas do --xlsx do terminal. */
  function xlsxDaFila() {
    const colunas = ['Solicitação', 'Processo', 'Versão', 'Versão em uso', 'Marcas', 'Parada há (h)', 'Atividade', 'Responsáveis', 'Tentativa', 'Causa do erro'];
    const linhas = visibleFila().map((i) => ({ 'Solicitação': i.id, 'Processo': i.processId, 'Versão': i.versao, 'Versão em uso': i.versaoEmUso ?? '', 'Marcas': i.marcas.join(', '), 'Parada há (h)': Math.round(i.idadeMs / 360000) / 10, 'Atividade': i.estados.join(', '), 'Responsáveis': i.responsaveis.join(', '), 'Tentativa': i.tentativaDaFalha ?? '', 'Causa do erro': i.causa || '' }));
    download(`fila-suporte-${stamp()}.xlsx`, paraXlsx({ colunas, linhas }).bytes, XLSX);
  }
  function xlsxDaBusca() {
    const colunas = ['Solicitação', 'Processo', 'Versão', 'Situação', 'Solicitante', 'Aberta em', 'Terminou em'];
    const linhas = achadas.map((a) => ({ 'Solicitação': a.id, 'Processo': a.processId, 'Versão': a.versao, 'Situação': a.situacao, 'Solicitante': a.solicitante, 'Aberta em': hora(a.abertaEmMs), 'Terminou em': a.fimMs ? hora(a.fimMs) : '' }));
    download(`solicitacoes-${stamp()}.xlsx`, paraXlsx({ colunas, linhas }).bytes, XLSX);
  }
  $('diag-fila-xlsx').addEventListener('click', () => { if (fila) xlsxDaFila(); });
  $('diag-busca-xlsx').addEventListener('click', () => { if (achadas) xlsxDaBusca(); });
  const RESTO = '(sem causa registrada)';
  /** Cada grupo é [chave, nome]: o erro com outro número (id, data) é o mesmo grupo, e o nome é o do primeiro membro. */
  const GRUPOS = {
    causa: (i) => (i.causa ? [[i.causaChave || i.causa, i.causa]] : [[RESTO, RESTO]]),
    processo: (i) => [[i.processId, i.processId]],
    marca: (i) => (i.marcas.length ? i.marcas : ['(sem marca)']).map((m) => [m, (MARCAS[m] || {}).nome || m]),
    atividade: (i) => (i.estados.length ? i.estados : ['(sem atividade)']).map((e) => [e, e]),
  };
  const ORDENS = {
    idade: (x, y) => y.idadeMs - x.idadeMs || x.id - y.id,
    recentes: (x, y) => x.idadeMs - y.idadeMs || x.id - y.id,
    numero: (x, y) => x.id - y.id,
    processo: (x, y) => x.processId.localeCompare(y.processId) || y.idadeMs - x.idadeMs,
  };
  /** As marcas, em linguagem de situação. O nome técnico fica na dica. A cor segue a gravidade: só o erro de integração é vermelho. */
  const MARCAS = {
    FALHOU: { nome: 'Erro na integração', tom: 'erro', dica: 'FALHOU: a service task deu erro e a solicitação já está na tarefa de tratamento.' },
    PARADA: { nome: 'Etapa automática sem andar', tom: 'aviso', dica: 'PARADA: a service task espera o job do servidor há mais que o prazo (padrão 10 min).' },
    'SEM-DONO': { nome: 'Aguardando alguém do grupo assumir', tom: 'aviso', dica: 'SEM-DONO: tarefa de pool que ninguém assumiu além do prazo (padrão 3 dias).' },
    'COM-PESSOA': { nome: 'Aguardando uma pessoa decidir', tom: 'neutro', dica: 'COM-PESSOA: tarefa com uma pessoa além do prazo (padrão 3 dias).' },
  };
  const ORDEM_DAS_MARCAS = ['FALHOU', 'PARADA', 'SEM-DONO', 'COM-PESSOA'];
  const chipDaMarca = (marca) => { const m = MARCAS[marca] || { nome: marca, tom: 'neutro', dica: '' }, c = el('span', 'marca', m.nome); c.dataset.tom = m.tom; c.title = m.dica; return c; };
  let selecionada = null;
  /** A linha da fila, em duas linhas: quem é e há quanto tempo; onde está e com quem. Clicar abre o diagnóstico ao lado. */
  function filaRow(i, semCausa = false) {
    const li = el('li', 'sup-row'), topo = el('div', 'sup-row-topo'), baixo = el('div', 'sup-row-baixo');
    li.tabIndex = 0; li.setAttribute('role', 'button'); li.dataset.id = String(i.id);
    topo.append(el('span', 'sup-row-id', `#${i.id}`), el('span', 'sup-row-proc', `${i.processId} v${i.versao}${i.desatualizada ? ` (em uso: v${i.versaoEmUso})` : ''}`), el('span', 'sup-row-idade', `há ${idade(i.idadeMs)}`));
    if (diffFila && diffFila.novas.has(i.id)) topo.append(el('span', 'marca', 'Nova')), topo.lastChild.dataset.tom = 'novo';
    baixo.append(el('span', 'sup-row-onde', `${i.estados.join(', ') || '—'} · ${i.responsaveis.join(', ') || '—'}${i.tentativaDaFalha ? ` · tentativa ${i.tentativaDaFalha}` : ''}`));
    for (const m of i.marcas) baixo.append(chipDaMarca(m));
    li.append(topo, baixo);
    if (i.causa && !semCausa) li.append(el('div', 'diag-cause', i.causa));
    if (selecionada === i.id) li.setAttribute('aria-current', 'true');
    const abrir = () => abrirSolicitacao(i.id);
    li.addEventListener('click', abrir);
    li.addEventListener('keydown', (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); abrir(); } });
    return li;
  }
  /** Abre o diagnóstico de uma solicitação no painel da direita e marca a linha escolhida. */
  /** Mesmo ponto de quebra do CSS: abaixo dele a fila e o detalhe ficam um embaixo do outro. */
  const telaEstreita = matchMedia('(max-width: 980px)');
  function abrirSolicitacao(id) {
    selecionada = id;
    $('diag-sol-numero').value = String(id);
    for (const row of document.querySelectorAll('#suporte-panel .sup-row')) { if (row.dataset.id === String(id)) row.setAttribute('aria-current', 'true'); else row.removeAttribute('aria-current'); }
    void runSolicitacao();
    // Em tela estreita (celular) o detalhe vem depois da fila inteira: leva a tela até ele.
    if (telaEstreita.matches) $('sup-detalhe').scrollIntoView({ block: 'start' });
  }
  $('sup-voltar').addEventListener('click', () => $('sup-fila-topo').scrollIntoView({ block: 'start' }));
  /** Os filtros dos chips (por marca e por processo) valem em cima do texto, do agrupamento e da ordem. */
  let filtroMarca = '', filtroProcesso = '';
  function renderChips() {
    const caixa = $('sup-chips'); clear(caixa);
    if (!fila) { caixa.hidden = true; return; }
    caixa.hidden = false;
    const chip = (rotulo, n, ativo, tom, onClick, dica) => { const b = el('button', 'sup-chip', `${rotulo} ${n}`); b.type = 'button'; b.setAttribute('aria-pressed', String(ativo)); if (tom) b.dataset.tom = tom; if (dica) b.title = dica; b.addEventListener('click', onClick); return b; };
    const pedem = fila.itens.filter((i) => i.marcas.length).length;
    caixa.append(chip('Todas', pedem, !filtroMarca && !filtroProcesso, '', () => { filtroMarca = ''; filtroProcesso = ''; renderChips(); renderFila(); }, 'Sem filtro'));
    for (const m of ORDEM_DAS_MARCAS) {
      const n = fila.porMarca[m] || 0; if (!n) continue;
      caixa.append(chip(MARCAS[m].nome, n, filtroMarca === m, MARCAS[m].tom, () => { filtroMarca = filtroMarca === m ? '' : m; renderChips(); renderFila(); }, MARCAS[m].dica));
    }
    const porProcesso = new Map();
    for (const i of fila.itens) porProcesso.set(i.processId, (porProcesso.get(i.processId) || 0) + 1);
    for (const [proc, n] of [...porProcesso].sort((x, y) => y[1] - x[1]).slice(0, 8)) caixa.append(chip(proc, n, filtroProcesso === proc, 'processo', () => { filtroProcesso = filtroProcesso === proc ? '' : proc; renderChips(); renderFila(); }));
  }
  /** O que o filtro e a ordem deixam ver. */
  function visibleFila() {
    const termo = $('diag-fila-texto').value.trim().toLowerCase();
    return fila.itens.filter((i) => (!filtroMarca || i.marcas.includes(filtroMarca)) && (!filtroProcesso || i.processId === filtroProcesso)).filter((i) => !termo || [`#${i.id}`, String(i.id), i.processId, ...i.estados, ...i.responsaveis, ...i.marcas, ...i.marcas.map((m) => (MARCAS[m] || {}).nome || ''), i.causa || ''].some((t) => t.toLowerCase().includes(termo))).sort(ORDENS[$('diag-fila-ordem').value]);
  }
  /** Filtra, agrupa e ordena no navegador, sem ler o servidor de novo. */
  function renderFila() {
    if (!fila) return;
    const list = $('diag-fila-list'); clear(list);
    const termo = $('diag-fila-texto').value.trim().toLowerCase();
    const itens = visibleFila();
    const agrupar = GRUPOS[$('diag-fila-agrupar').value];
    const resumo = $('diag-fila-summary'); resumo.hidden = false;
    resumo.textContent = `${fila.abertas} aberta(s) · ${ORDEM_DAS_MARCAS.filter((m) => fila.porMarca[m]).map((m) => `${fila.porMarca[m]} ${MARCAS[m].nome.toLowerCase()}`).join(' · ') || 'nenhuma pede ajuda'} · ${fila.desatualizadas} em versão anterior${fila.truncado ? ` · lidas ${fila.itens.length} de ${fila.totalItens}` : ''}${termo ? ` · ${itens.length} no filtro` : ''}${diffFila ? ` · desde ${diffFila.desde}: ${diffFila.novas.size} nova(s), ${diffFila.sairam} a menos` : ''}`;
    if (!agrupar) { for (const i of itens) list.append(filaRow(i)); return; }
    const grupos = new Map();
    for (const i of itens) for (const [chave, nome] of agrupar(i)) { const g = grupos.get(chave) || { nome, membros: [] }; g.membros.push(i); grupos.set(chave, g); }
    // O que pede ajuda vem antes: por causa, o "sem causa registrada" é o último; por marca, a ordem das marcas (erro primeiro).
    const modo = $('diag-fila-agrupar').value;
    const prioridade = (g) => (modo === 'causa' ? (g.nome === RESTO ? 1 : 0) : modo === 'marca' ? (ORDEM_DAS_MARCAS.indexOf(g.chave) < 0 ? 99 : ORDEM_DAS_MARCAS.indexOf(g.chave)) : 0);
    for (const { nome, membros } of [...grupos.entries()].map(([chave, g]) => ({ ...g, chave })).sort((x, y) => prioridade(x) - prioridade(y) || y.membros.length - x.membros.length || x.nome.localeCompare(y.nome))) {
      const d = el('details', 'diag-group'), sum = el('summary', '', `${membros.length} · ${nome}`), inner = el('ul', 'diag-list');
      d.open = abertosFila.has(nome) || grupos.size <= 3; d.addEventListener('toggle', () => { if (d.open) abertosFila.add(nome); else abertosFila.delete(nome); });
      for (const i of membros) inner.append(filaRow(i, $('diag-fila-agrupar').value === 'causa'));
      d.append(sum, inner); const li = el('li'); li.append(d); list.append(li);
    }
  }
  for (const id of ['diag-fila-texto', 'diag-fila-agrupar', 'diag-fila-ordem']) for (const ev of ['input', 'change']) $(id).addEventListener(ev, renderFila);
  // Na caixa de busca, um número e Enter abre aquela solicitação (esteja ou não na fila); texto filtra a fila.
  $('diag-fila-texto').addEventListener('keydown', (event) => { if (event.key === 'Enter' && /^#?\d+$/.test($('diag-fila-texto').value.trim())) { event.preventDefault(); abrirSolicitacao(Number($('diag-fila-texto').value.trim().replace('#', ''))); } });

  const SITUACAO = { aberta: 'aberta', cancelada: 'cancelada', finalizada: 'finalizada' };
  const segs = (n) => (n >= 120 ? `${Math.round(n / 60)} min` : `${Number.isInteger(n) ? n : n.toFixed(1)} s`);
  function clearIntegracoes() { clear($('diag-int-lentas')); clear($('diag-int-erros')); for (const id of ['diag-int-summary', 'diag-int-cobertura', 'diag-int-note', 'diag-int-lentas-titulo', 'diag-int-erros-titulo']) $(id).hidden = true; }
  async function runIntegracoes() {
    $('diag-int-run').disabled = true; status('Lendo o log (três consultas)…', 'busy'); clearIntegracoes();
    try {
      const r = await post('/api/diag/resumo-log', { server: contextServer(), revision: catalog.revision, desdeMin: Number($('diag-int-desde').value) });
      const note = $('diag-int-note');
      if (r.naoInstalado) { note.hidden = false; note.textContent = `${r.message} (a tela não instala: rode no terminal ${r.command}).`; status('O dataset de log não está instalado neste servidor.', 'error'); return; }
      const resumo = $('diag-int-summary'); resumo.hidden = false;
      const mb = (b) => `${(b / 1048576).toFixed(b < 10485760 ? 1 : 0)} MB`;
      resumo.textContent = `${r.entradasLentas} chamada(s) lenta(s)${r.primeira ? ` entre ${r.primeira} e ${r.ultima}` : ''} · ${r.entradasComErro} erro(s)/aviso(s) de dataset`;
      const cobertura = $('diag-int-cobertura'); cobertura.hidden = r.arquivoBytes === undefined;
      if (r.arquivoBytes !== undefined) { cobertura.textContent = r.completo ? `O server.log tem ${mb(r.arquivoBytes)} e foi lido inteiro.` : `Atenção: o server.log tem ${mb(r.arquivoBytes)} e só os últimos 4 MB foram lidos. Um período maior que isso pode estar incompleto.`; cobertura.dataset.tone = r.completo ? 'info' : 'warning'; }
      $('diag-int-lentas-titulo').hidden = false; $('diag-int-erros-titulo').hidden = false;
      const lentas = $('diag-int-lentas');
      if (!r.lentas.length) lentas.append(el('li', 'directory-note', 'Nenhuma chamada lenta no período lido.'));
      for (const x of r.lentas) {
        const li = el('li', 'diag-item'), sev = el('span', 'diag-sev', `${x.chamadas}×`), body = el('div');
        // Lenta não é falha: só o erro de dataset é vermelho; a chamada de 10 s ou mais é âmbar, as outras ficam neutras.
        sev.dataset.nivel = x.maiorSeg >= 10 ? 'aviso' : 'info';
        body.append(el('div', 'diag-where', x.operacao), el('div', '', `soma ${segs(x.totalSeg)} · maior ${segs(x.maiorSeg)} · média ${segs(x.mediaSeg)}`));
        li.append(sev, body); lentas.append(li);
      }
      const erros = $('diag-int-erros');
      if (!r.erros.length) erros.append(el('li', 'directory-note', 'Nenhum erro ou aviso citando dataset no período lido.'));
      for (const e of r.erros) {
        const li = el('li', 'diag-item'), sev = el('span', 'diag-sev', `${e.ocorrencias}×`), body = el('div');
        sev.dataset.nivel = 'erro';
        body.append(el('div', 'diag-where', `${e.dataset}  ${e.nivel}  último ${e.ultimaVez}`), el('div', 'diag-cause', e.exemplo));
        li.append(sev, body); erros.append(li);
      }
      status(ateAs(), 'success');
    } catch (error) { status(error.message, 'error'); }
    finally { syncControls(); }
  }
  $('diag-int-run').addEventListener('click', () => void runIntegracoes());

  let saude = null;
  function xlsxDaSaude() {
    const colunas = ['Processo', 'Abertas', 'Pedem o suporte', 'PARADA', 'FALHOU', 'SEM-DONO', 'COM-PESSOA', 'Mais antiga (h)', 'Versão em uso', 'Em versão anterior', 'Versões abertas'];
    const linhas = saude.processos.map((p) => ({ 'Processo': p.processId, 'Abertas': p.abertas, 'Pedem o suporte': p.problemas, 'PARADA': p.porMarca.PARADA, 'FALHOU': p.porMarca.FALHOU, 'SEM-DONO': p.porMarca['SEM-DONO'], 'COM-PESSOA': p.porMarca['COM-PESSOA'], 'Mais antiga (h)': p.maisAntigaMs ? Math.round(p.maisAntigaMs / 360000) / 10 : '', 'Versão em uso': p.versaoEmUso ?? '', 'Em versão anterior': p.desatualizadas, 'Versões abertas': p.versoes.map((v) => `v${v.versao}×${v.abertas}`).join(' ') }));
    download(`saude-fila-${stamp()}.xlsx`, paraXlsx({ colunas, linhas }).bytes, XLSX);
  }
  async function runSaude() {
    $('diag-saude-run').disabled = true; status('Lendo as solicitações abertas…', 'busy');
    const note = $('diag-saude-note'); note.hidden = true; saude = null; $('diag-saude-xlsx').hidden = true; $('diag-saude-summary').hidden = true; clear($('diag-saude-list'));
    try {
      const r = await post('/api/diag/saude', { server: contextServer(), revision: catalog.revision, ...($('diag-saude-parada').value ? { paradaHa: $('diag-saude-parada').value } : {}) });
      saude = r; $('diag-saude-xlsx').hidden = !r.processos.length;
      const resumo = $('diag-saude-summary'); resumo.hidden = false;
      resumo.textContent = `${r.abertas} aberta(s) em ${r.processos.length} processo(s) · ${r.problemas} pedem o suporte (${Object.entries(r.porMarca).map(([m, n]) => `${n} ${m}`).join(' · ')}) · ${r.desatualizadas} em versão anterior · retrato de agora, sem tendência`;
      const list = $('diag-saude-list');
      for (const p of r.processos) {
        const li = el('li', 'diag-item'), sev = el('span', 'diag-sev', `${p.problemas}/${p.abertas}`), body = el('div'), button = el('button', 'button-small', 'Ver fila');
        sev.title = `${p.problemas} pedem o suporte de ${p.abertas} abertas`;
        sev.dataset.nivel = p.problemas ? 'erro' : 'info'; button.type = 'button';
        const versoes = p.versoes.slice(0, 8).map((v) => `v${v.versao}${v.versao === p.versaoEmUso ? '*' : ''}×${v.abertas}`).join(' ') + (p.versoes.length > 8 ? ` … +${p.versoes.length - 8}` : '');
        body.append(el('div', 'diag-where', p.processId), el('div', '', `${p.abertas} aberta(s) · ${p.problemas} pedem o suporte${p.problemas ? ` (${Object.entries(p.porMarca).filter(([, n]) => n).map(([m, n]) => `${n} ${m}`).join(' · ')}; a mais antiga há ${idade(p.maisAntigaMs)})` : ''} · ${p.desatualizadas} em versão anterior`), el('div', 'diag-cause', `versões abertas (em uso: *): ${versoes}`));
        button.addEventListener('click', () => { $('diag-fila-processo').value = p.processId; $('sup-opcoes').open = true; showKind('fila'); void runFila(); });
        li.append(sev, body, button); list.append(li);
      }
      status(ateAs(), 'success');
    } catch (error) { status(error.message, 'error'); }
    finally { syncControls(); }
  }
  $('diag-saude-run').addEventListener('click', () => void runSaude());
  $('diag-saude-xlsx').addEventListener('click', () => { if (saude) xlsxDaSaude(); });

  async function runBusca() {
    $('diag-busca-run').disabled = true; status('Buscando…', 'busy');
    const note = $('diag-busca-note'); note.hidden = true; achadas = null; $('diag-busca-xlsx').hidden = true; $('diag-busca-summary').hidden = true; clear($('diag-busca-list'));
    try {
      const body = { server: contextServer(), revision: catalog.revision, status: $('diag-busca-status').value };
      for (const [campo, id] of [['processo', 'diag-busca-processo'], ['solicitante', 'diag-busca-solicitante'], ['desde', 'diag-busca-desde'], ['ate', 'diag-busca-ate']]) if ($(id).value.trim()) body[campo] = $(id).value.trim();
      if ($('diag-busca-versao').value) body.versao = Number($('diag-busca-versao').value);
      const campos = [...document.querySelectorAll('#diag-busca-campos .diag-campo-linha')].map((l) => ({ nome: l.querySelector('.bc-campo').value.trim(), valor: l.querySelector('.bc-valor').value.trim(), contem: l.querySelector('.bc-contem').checked })).filter((c) => c.nome || c.valor);
      if (campos.length) body.campos = campos;
      const r = await post('/api/diag/busca', body);
      const resumo = $('diag-busca-summary'); resumo.hidden = false;
      resumo.textContent = r.total ? `${r.total} solicitação(ões) encontrada(s)${r.truncado ? `; mostrando as ${r.achadas.length} mais novas (refine o filtro ou use fluigctl request find --limite)` : ''}` : 'Nenhuma solicitação encontrada.';
      achadas = r.achadas; $('diag-busca-xlsx').hidden = !r.achadas.length;
      const list = $('diag-busca-list'), dia = (ms) => new Date(ms).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
      for (const a of r.achadas) {
        const li = el('li', 'sup-row'), topo = el('div', 'sup-row-topo'), baixo = el('div', 'sup-row-baixo');
        li.tabIndex = 0; li.setAttribute('role', 'button'); li.dataset.id = String(a.id);
        topo.append(el('span', 'sup-row-id', `#${a.id}`), el('span', 'sup-row-proc', `${a.processId} v${a.versao}`), el('span', 'sup-row-idade', a.fimMs ? `terminou em ${dia(a.fimMs)}` : `há ${idade(Date.now() - a.abertaEmMs)}`));
        const sit = el('span', 'marca', { aberta: 'Aberta', cancelada: 'Cancelada', finalizada: 'Finalizada' }[a.situacao] || a.situacao); sit.dataset.tom = a.situacao === 'aberta' ? 'novo' : 'neutro';
        baixo.append(el('span', 'sup-row-onde', `${a.solicitante || '—'} · aberta em ${dia(a.abertaEmMs)}`), sit);
        li.append(topo, baixo);
        const abrir = () => abrirSolicitacao(a.id);
        li.addEventListener('click', abrir);
        li.addEventListener('keydown', (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); abrir(); } });
        list.append(li);
      }
      status(ateAs(), 'success');
    } catch (error) { status(error.message, 'error'); }
    finally { syncControls(); }
  }
  // Campos do formulário: a primeira linha é fixa; "+ campo" acrescenta linhas, até 5 (o mesmo limite do terminal).
  const MAX_CAMPOS = 5;
  const linhasDeCampo = () => document.querySelectorAll('#diag-busca-campos .diag-campo-linha');
  function acrescentarCampo() {
    if (linhasDeCampo().length >= MAX_CAMPOS) return;
    const linha = el('div', 'diag-campo-linha');
    const campo = el('input'), valor = el('input'), contem = el('input'), rotuloContem = el('label', 'check'), remover = el('button', 'button-small', '− remover');
    for (const [input, classe, max, dica] of [[campo, 'bc-campo', 100, 'Campo do formulário'], [valor, 'bc-valor', 200, 'Valor do campo']]) { input.type = 'text'; input.className = classe; input.maxLength = max; input.autocomplete = 'off'; input.spellcheck = false; input.setAttribute('aria-label', dica); input.placeholder = dica; }
    contem.type = 'checkbox'; contem.className = 'bc-contem'; rotuloContem.append(contem, ' contém');
    remover.type = 'button'; remover.addEventListener('click', () => { linha.remove(); $('diag-busca-mais').disabled = false; });
    for (const input of [campo, valor]) input.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); void runBusca(); } });
    linha.append(campo, valor, rotuloContem, remover);
    $('diag-busca-campos').append(linha);
    $('diag-busca-mais').disabled = linhasDeCampo().length >= MAX_CAMPOS;
    campo.focus();
  }
  $('diag-busca-mais').addEventListener('click', acrescentarCampo);
  $('diag-busca-run').addEventListener('click', () => void runBusca());
  for (const id of ['diag-busca-campo', 'diag-busca-valor', 'diag-busca-processo', 'diag-busca-status', 'diag-busca-solicitante', 'diag-busca-versao', 'diag-busca-desde', 'diag-busca-ate']) $(id).addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); void runBusca(); } });

  /** Ao abrir o Suporte com uma conexão escolhida e nada lido dela, lista a fila sozinho: é a primeira coisa que se faz. */
  function autoListar() { if (currentKind === 'fila' && !$('suporte-panel').hidden && catalog && contextServer() && !fila && !lendoFila) void runFila(); }
  /** A fila anterior, para dizer o que é novo e o que saiu entre uma leitura e a seguinte (a mesma conexão e os mesmos filtros). */
  const abertosFila = new Set();
  let chaveAnterior = '';
  let anterior = null, diffFila = null, filaChave = '', timerFila = null, lendoFila = false;
  const chaveDaFila = (body) => JSON.stringify([body.server, body.processo || '', body.paradaHa || '', !!body.todas]);
  function pararAtualizacao() { if (timerFila) { clearInterval(timerFila); timerFila = null; } $('diag-fila-auto').checked = false; }
  async function runFila(auto = false) {
    if (lendoFila) return;
    lendoFila = true;
    $('diag-fila-run').disabled = true; if (!auto) status('Lendo as solicitações abertas…', 'busy');
    const note = $('diag-fila-note'); note.hidden = true;
    if (!auto) { fila = null; $('diag-fila-xlsx').hidden = true; $('diag-fila-summary').hidden = true; clear($('diag-fila-list')); }
    try {
      const body = { server: contextServer(), revision: catalog.revision, ...($('diag-fila-parada').value ? { paradaHa: $('diag-fila-parada').value } : {}), todas: $('diag-fila-todas').checked };
      if ($('diag-fila-processo').value.trim()) body.processo = $('diag-fila-processo').value.trim();
      const chave = chaveDaFila(body);
      if (chave !== filaChave) { anterior = null; diffFila = null; filaChave = chave; }
      const r = await post('/api/diag/fila', body);
      const ids = new Set(r.itens.map((i) => i.id));
      if (anterior) diffFila = { novas: new Set([...ids].filter((id) => !anterior.ids.has(id))), sairam: [...anterior.ids].filter((id) => !ids.has(id)).length, desde: anterior.hora };
      anterior = { ids, hora: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) };
      const resumo = $('diag-fila-summary'); resumo.hidden = false;
      resumo.textContent = `${r.abertas} aberta(s) · ${Object.entries(r.porMarca).map(([m, n]) => `${n} ${m}`).join(' · ')} · ${r.desatualizadas} em versão anterior${r.truncado ? ` · mostrando ${r.itens.length} de ${r.totalItens}` : ''}`;
      fila = r; if (!anterior || filaChave !== chaveAnterior) { filtroMarca = ''; filtroProcesso = ''; } chaveAnterior = filaChave; renderChips(); $('diag-fila-xlsx').hidden = !r.itens.length; renderFila();
      status(r.itens.length ? ateAs() : 'Nenhuma solicitação pede atenção.', 'success');
    } catch (error) { if (auto) pararAtualizacao(); status(error.message, 'error'); }
    finally { lendoFila = false; syncControls(); }
  }
  $('diag-fila-auto').addEventListener('change', () => {
    if (!$('diag-fila-auto').checked) { pararAtualizacao(); return; }
    if (!fila) { $('diag-fila-auto').checked = false; status('Liste a fila primeiro; depois ligue a atualização automática.', 'info'); return; }
    timerFila = setInterval(() => { if (currentKind === 'fila' && !document.hidden) void runFila(true); }, 60_000);
    status('Atualizando a fila a cada 60 s enquanto esta ferramenta estiver aberta.', 'info');
  });
  let feitoDe = null;
  const feitoDaTela = () => $('diag-sol-feito').value.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 20);
  $('diag-sol-rat-run').addEventListener('click', () => void runSolicitacao());
  $('diag-sol-rat-copy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText($('diag-sol-rat-out').textContent); status('Descrição copiada.', 'success'); }
    catch { status('Não consegui copiar: selecione o texto e copie.', 'error'); }
  });
  const quando = (ms) => (ms === undefined ? '' : new Date(ms).toLocaleString('pt-BR'));
  /** Código das falhas, linha do tempo e campos do formulário, abaixo do texto. Tudo vai ao DOM por textContent. */
  function renderDetalhes(r) {
    const codigo = $('diag-sol-codigo-list'); clear(codigo);
    for (const c of r.codigo) {
      const li = el('li', 'diag-item'), body = el('div');
      body.append(el('strong', '', c.estado));
      if (!c.arquivo) body.append(el('div', 'diag-cause', 'O script desta service task não está no projeto aberto (faça o pull ou abra o workspace do cliente).'));
      else {
        body.append(el('div', 'diag-where', c.linha ? `${c.arquivo}:${c.linha}` : c.arquivo));
        if (c.trecho) body.append(el('div', 'diag-cause', `linha provável do erro: ${c.trecho}`));
        body.append(el('div', 'diag-cause', c.datasets.length ? `datasets que chama: ${c.datasets.map((d) => `${d.nome}${d.arquivo ? '' : ' (não está no projeto)'}`).join(', ')}` : 'não chama datasets'));
      }
      li.append(body); codigo.append(li);
    }
    $('diag-sol-codigo').hidden = r.codigo.length === 0;
    const tempo = $('diag-sol-tempo-list'); clear(tempo);
    for (const m of r.linhaDoTempo) {
      const li = el('li', 'diag-item'), body = el('div');
      body.append(el('div', 'diag-where', `${m.sequencia}  ${quando(m.quandoMs)}${m.ativo ? '  (atual)' : ''}`), el('div', '', `${m.estado} · ${m.tarefas.map((t) => t.responsavel).join(', ') || '—'}`));
      for (const t of m.tarefas) if (t.observacao) body.append(el('div', 'diag-cause', `${t.responsavel}: ${t.observacao}`));
      li.append(body); tempo.append(li);
    }
    $('diag-sol-tempo').hidden = r.linhaDoTempo.length === 0;
    const campos = $('diag-sol-campos-list'); clear(campos);
    for (const c of r.campos) { const li = el('li', 'diag-item'), body = el('div'); body.append(el('div', 'diag-where', c.nome), el('div', '', c.valor)); li.append(body); campos.append(li); }
    $('diag-sol-campos').hidden = r.campos.length === 0;
  }
  async function runSolicitacao() {
    const numero = Number($('diag-sol-numero').value), note = $('diag-sol-note'); note.hidden = true;
    if (!Number.isInteger(numero) || numero < 1) { status('Informe o número da solicitação.', 'error'); return; }
    if (numero !== feitoDe) { $('diag-sol-feito').value = ''; feitoDe = numero; } // o que foi feito numa solicitação não vai para o RAT de outra
    $('diag-sol-run').disabled = true; status('Diagnosticando…', 'busy'); $('diag-sol-out').textContent = ''; $('sup-frase').hidden = true; $('sup-acoes').hidden = true; fecharAcao(); for (const id of ['diag-sol-codigo', 'diag-sol-tempo', 'diag-sol-campos', 'diag-sol-rat']) $(id).hidden = true;
    try {
      const r = await post('/api/diag/solicitacao', { server: contextServer(), revision: catalog.revision, numero, log: $('diag-sol-log').checked, feito: feitoDaTela() });
      $('diag-sol-out').textContent = r.texto; $('diag-sol-rat-out').textContent = r.rat; $('diag-sol-rat').hidden = false; renderDetalhes(r); $('sup-vazio').hidden = true;
      renderBotoesDeAcao(r.diagnostico); $('sup-frase').hidden = false; $('sup-frase').textContent = `#${numero} · ${r.diagnostico.processId} v${r.diagnostico.versao} · ${r.diagnostico.resumo}`; $('sup-acoes').hidden = false;
      status(`Solicitação ${numero}: ${r.diagnostico.situacao}.`, 'success');
    } catch (error) { status(error.message, 'error'); }
    finally { syncControls(); }
  }
  const copiar = async (texto, ok) => { try { await navigator.clipboard.writeText(texto); status(ok, 'success'); } catch { status('Não consegui copiar: selecione o texto e copie.', 'error'); } };
  $('sup-copiar-diagnostico').addEventListener('click', () => void copiar($('diag-sol-out').textContent, 'Diagnóstico copiado.'));
  $('sup-copiar-rat').addEventListener('click', () => void copiar($('diag-sol-rat-out').textContent, 'Descrição do RAT copiada.'));
  $('diag-fila-run').addEventListener('click', () => void runFila());
  $('diag-fila-processo').addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); void runFila(); } });
  $('diag-sol-run').addEventListener('click', () => void runSolicitacao());
  $('diag-sol-numero').addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); void runSolicitacao(); } });

  /** A conferência de código do arquivo aberto em Arquivos: um resumo e, abrindo, cada achado com a linha. */
  let lintDoArquivo = 0;
  async function conferirArquivo(path) {
    const pedido = ++lintDoArquivo, box = $('file-lint');
    box.hidden = true; clear($('file-lint-lista'));
    if (!path || !/\.(js|html?|process)$/i.test(path)) return;
    try {
      const r = await post('/api/diag/lint-arquivo', { arquivo: path });
      if (pedido !== lintDoArquivo || !r.conferido || !r.achados.length) return;
      $('file-lint-resumo').textContent = `Conferência de código: ${r.erros} erro(s), ${r.avisos} aviso(s) neste arquivo`;
      box.dataset.tone = r.erros ? 'error' : 'warning';
      for (const a of r.achados) $('file-lint-lista').append(el('li', '', `linha ${a.linha} · ${a.severidade} · ${a.regra} · ${a.mensagem}`));
      if (r.truncado) $('file-lint-lista').append(el('li', '', 'Há mais achados: veja em Qualidade.'));
      box.hidden = false;
    } catch { /* a conferência é um extra: sem ela o arquivo abre do mesmo jeito */ }
  }

  return {
    conferirArquivo,
    /** Vindo de um processo na aba Arquivos: Publicar mudanças passa a mostrar só o que é dele (e relê o git ao abrir). */
    filtrarMudancas(filtro) { filtroDeMudancas = filtro; limparMudancas(); mostrarFiltroDeMudancas(); },
    /** Abre uma das áreas (qualidade, suporte ou servidor) na ferramenta em que você parou. */
    show(area) { showKind(ultimaDaArea[area] || FERRAMENTAS[area][0]); },
    hide() { stopFollow(); pararAtualizacao(); },
    /** A Conexão Fluig do Contexto mudou: o que foi lido do servidor anterior sai da tela. */
    contextChanged() {
      limparMudancas(); limparDetalhe(); limparSaidaDoDataset(); clear($('ds-lista')); listaCarregadaPara = '';
      stopFollow(); pararAtualizacao(); anterior = null; diffFila = null; filaChave = ''; abertosFila.clear(); position = null; entries = []; renderLog();
      clearIntegracoes(); clear($('diag-saude-list')); saude = null; $('diag-saude-xlsx').hidden = true; $('diag-saude-summary').hidden = true; $('diag-saude-note').hidden = true; clear($('diag-fila-list')); fila = null; $('diag-fila-xlsx').hidden = true; achadas = null; $('diag-busca-xlsx').hidden = true; $('diag-fila-summary').hidden = true; $('diag-fila-note').hidden = true; $('diag-sol-out').textContent = ''; for (const id of ['diag-sol-codigo', 'diag-sol-tempo', 'diag-sol-campos', 'diag-sol-rat']) $(id).hidden = true; $('diag-sol-note').hidden = true; $('diag-log-note').hidden = true;
      clear($('diag-busca-list')); $('diag-busca-summary').hidden = true; $('diag-busca-note').hidden = true;
      void loadServers().then(() => { autoListar(); autoVerMudancas(); });
    },
  };
}
