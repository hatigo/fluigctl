/**
 * Abas por processo no topo da aba Arquivos. "Todos" é o explorador de sempre (as pastas do disco); cada processo mostra, no mesmo
 * explorador, o que é dele: o diagrama, o formulário que o diagrama aponta, os scripts e os datasets e mecanismos que o código chama, cada
 * arquivo com o seu estado no git. Dali dá para conferir o código só do processo e levar o que mudou para Publicar mudanças. É só um jeito
 * de olhar: nada é movido, e a escolha fica salva neste navegador. O texto vai ao DOM por textContent.
 */
export function initProcessos({ $, api, conexao, abrir, selectedPath, trocou, publicar, redesenhar }) {
  const CHAVE = 'fluigctl.processo-ativo';
  let processos = [], ativa = null, aviso = '', conferido = new Map(), revisaoDoCatalogo = null;

  const el = (tag, classe, texto) => { const e = document.createElement(tag); if (classe) e.className = classe; if (texto !== undefined) e.textContent = texto; return e; };
  const guardado = () => { try { return localStorage.getItem(CHAVE) || null; } catch { return null; } };
  const guardar = (valor) => { try { if (valor) localStorage.setItem(CHAVE, valor); else localStorage.removeItem(CHAVE); } catch { /* sem armazenamento: vale só nesta sessão */ } };
  const ESTADO = { M: ['alterado', 'info'], A: ['novo', 'info'], '?': ['novo', 'info'], D: ['removido', 'warning'] };

  function abas() {
    const barra = $('proc-tabs');
    barra.hidden = processos.length === 0;
    barra.replaceChildren();
    if (!processos.length) return;
    const nova = (chave, texto, dica, mudados = 0) => {
      const b = el('button', 'proc-tab', texto);
      b.type = 'button';
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', String(ativa === chave));
      b.dataset.processo = chave ?? '';
      b.title = dica;
      if (mudados) { const m = el('span', 'proc-tab-mudados', String(mudados)); m.title = `${mudados} arquivo(s) alterado(s) no git`; b.append(m); }
      b.addEventListener('click', () => { if (ativa === chave) return; ativa = chave; guardar(chave); abas(); trocou(); });
      barra.appendChild(b);
    };
    nova(null, 'Todos', 'Todas as pastas e arquivos do projeto');
    for (const p of processos) nova(p.chave, p.chave, `${p.nome ? `${p.nome} · ` : ''}${p.arquivos.length} arquivo(s)${p.temDiagrama ? '' : ' · sem diagrama'}`, p.mudados);
  }

  async function revisao() { if (!revisaoDoCatalogo) revisaoDoCatalogo = (await api('/api/servers')).revision; return revisaoDoCatalogo; }

  const ajustarAtiva = () => {
    if (ativa === null) ativa = guardado();
    if (ativa !== null && !processos.some((p) => p.chave === ativa)) ativa = null;
  };
  let geracao = 0;

  /**
   * O que é local aparece na hora (a barra e a árvore não esperam a rede). Só depois, com uma conexão no Contexto e algum diagrama que aponta
   * o formulário por número, a lista de formulários do servidor é lida (só leitura) em segundo plano e o processo ativo é redesenhado.
   */
  async function carregar() {
    const minha = ++geracao;
    let r;
    try { r = await api('/api/processos'); } catch { r = { processos: [] }; }
    processos = r.processos; aviso = '';
    ajustarAtiva();
    abas();
    if (conexao() && processos.some((p) => p.formulario.situacao === 'sem-conexao')) void resolverFormularios(minha);
  }

  async function resolverFormularios(minha) {
    try {
      const r = await api('/api/processos/listar', { method: 'POST', body: { server: conexao(), revision: await revisao() }, timeout: 30000 });
      if (minha !== geracao) return;
      processos = r.processos; aviso = r.formulariosNaoLidos || '';
    } catch { revisaoDoCatalogo = null; return; }
    ajustarAtiva();
    abas();
    if (ativa !== null) redesenhar();
  }

  const ROTULO_ESTADO = { M: 'alterado', A: 'novo', '?': 'novo', D: 'removido' };

  /** Um arquivo do processo, como botão: abre no visualizador logo abaixo do painel. */
  function arquivo(a, rotulo, dica) {
    const b = el('button', 'proc-arquivo');
    b.type = 'button';
    b.title = dica || a.path;
    b.dataset.file = a.path;
    b.dataset.diagram = String(a.tipo === 'diagrama');
    b.setAttribute('aria-current', String(selectedPath() === a.path));
    b.append(el('span', 'proc-arquivo-nome', rotulo));
    if (a.estado) { const e = el('span', 'proc-estado', ROTULO_ESTADO[a.estado]); e.dataset.estado = a.estado; b.append(e); }
    b.addEventListener('click', () => abrir(a.path));
    return b;
  }

  function cartao(titulo, contagem) {
    const c = el('section', 'proc-cartao'), h = el('h3');
    h.append(el('span', '', titulo));
    if (contagem !== undefined) h.append(el('span', 'proc-contagem', String(contagem)));
    c.append(h);
    return c;
  }

  function conferencia(p) {
    const saida = el('div', 'proc-conferencia'); saida.hidden = true; saida.setAttribute('role', 'status');
    const mostrar = (r) => {
      saida.hidden = false; saida.replaceChildren();
      if (!r.conferidos) { saida.textContent = 'Nada de código para conferir neste processo.'; return; }
      saida.append(el('strong', '', `${r.erros} erro(s), ${r.avisos} aviso(s) em ${r.conferidos} arquivo(s)`));
      const ul = el('ul');
      for (const a of r.achados) ul.append(el('li', '', `${a.arquivo || ''}${a.linha ? `:${a.linha}` : ''} · ${a.severidade} · ${a.regra} · ${a.mensagem}`));
      if (r.truncado) ul.append(el('li', '', 'Há mais achados: veja em Qualidade.'));
      saida.append(ul);
    };
    if (conferido.has(p.chave)) mostrar(conferido.get(p.chave));
    return { saida, mostrar };
  }

  /**
   * O painel do processo ativo, na área principal: o que ele é (diagrama, formulário, scripts, o que usa), o que mudou e as ações. Clicar num
   * arquivo o abre no visualizador logo abaixo; o explorador de pastas fica escondido enquanto uma aba de processo está aberta.
   */
  function desenhar() {
    const painel = $('proc-painel'), p = processos.find((x) => x.chave === ativa);
    painel.hidden = !p;
    painel.replaceChildren();
    if (!p) return;
    const topo = el('div', 'proc-topo'), nome = el('div', 'proc-nome');
    nome.append(el('span', 'eyebrow', 'PROCESSO'), el('h2', '', p.id), el('p', 'file-path', p.nome || (p.temDiagrama ? '' : 'Só há scripts deste processo: falta o diagrama em workflow/diagrams/.')));
    const estado = el('span', 'badge', p.mudados ? `${p.mudados} arquivo(s) alterado(s) no git` : 'Sem alterações no git'); estado.dataset.tone = p.mudados ? 'warning' : 'info';
    const recolher = el('button', 'button-small proc-recolher', 'Recolher painel'); recolher.type = 'button'; recolher.setAttribute('aria-expanded', 'true');
    topo.append(nome, estado, recolher);

    const acoes = el('div', 'proc-acoes-barra');
    const publicarBotao = el('button', 'button-small button-primary', p.mudados ? `Publicar mudanças (${p.mudados})` : 'Publicar mudanças');
    publicarBotao.type = 'button';
    publicarBotao.title = 'Abre Publicar mudanças só com o que é deste processo; o que ele só usa aparece desmarcado';
    publicarBotao.addEventListener('click', () => publicar({ rotulo: p.chave, proprios: p.itens.proprios, usados: p.itens.usados }));
    const conferirBotao = el('button', 'button-small', 'Conferir código');
    conferirBotao.type = 'button';
    conferirBotao.title = 'A conferência de código só nos scripts e no formulário deste processo';
    const { saida, mostrar } = conferencia(p);
    conferirBotao.addEventListener('click', async () => {
      conferirBotao.disabled = true; conferirBotao.textContent = 'Conferindo…';
      try {
        const corpo = { chave: p.chave, ...(conexao() ? { server: conexao(), revision: await revisao() } : {}) };
        const r = await api('/api/processos/conferir', { method: 'POST', body: corpo });
        conferido.set(p.chave, r); mostrar(r);
      }
      catch (erro) { saida.hidden = false; saida.textContent = erro.message; }
      finally { conferirBotao.disabled = false; conferirBotao.textContent = 'Conferir código'; }
    });
    acoes.append(publicarBotao, conferirBotao);

    const corpo = el('div', 'proc-corpo');
    const grade = el('div', 'proc-grade');
    const diagrama = p.arquivos.filter((a) => a.tipo === 'diagrama'), formulario = p.arquivos.filter((a) => a.tipo === 'formulario'), scripts = p.arquivos.filter((a) => a.tipo === 'script');

    const cDiagrama = cartao('Diagrama', diagrama.length);
    if (diagrama.length) for (const a of diagrama) cDiagrama.append(arquivo(a, a.nome));
    else cDiagrama.append(el('p', 'proc-aviso', 'O diagrama não está em workflow/diagrams/.'));
    const cForm = cartao(p.formulario.nome ? `Formulário · ${p.formulario.nome}` : 'Formulário', formulario.length || undefined);
    if (p.formulario.aviso) cForm.append(el('p', 'proc-aviso', p.formulario.aviso));
    else if (p.formulario.situacao === 'nenhum') cForm.append(el('p', 'proc-aviso', p.temDiagrama ? 'O diagrama não está vinculado a um formulário.' : 'Sem diagrama, não há como saber o formulário.'));
    if (aviso && p.formulario.situacao === 'sem-conexao') cForm.append(el('p', 'proc-aviso', aviso));
    for (const a of formulario) cForm.append(arquivo(a, a.nome));
    const cUsados = cartao('Usa', p.usados.length);
    if (p.usados.length) for (const u of p.usados) cUsados.append(arquivo({ path: u.path, tipo: 'script', ...(u.estado ? { estado: u.estado } : {}) }, `${u.nome} · ${u.tipo === 'dataset' ? 'dataset' : 'mecanismo'} · ${u.usos}×`, u.path));
    else cUsados.append(el('p', 'proc-aviso', 'Nenhum dataset ou mecanismo do projeto é chamado pelo código deste processo.'));
    grade.append(cDiagrama, cForm, cUsados);

    const cScripts = cartao('Scripts do processo', scripts.length);
    cScripts.classList.add('proc-scripts');
    const lista = el('div', 'proc-lista-scripts');
    for (const a of scripts) lista.append(arquivo(a, `${a.nome}.js`, a.path));
    if (!scripts.length) lista.append(el('p', 'proc-aviso', 'Sem scripts em workflow/scripts/.'));
    cScripts.append(lista);

    corpo.append(acoes, saida, grade, cScripts);
    recolher.addEventListener('click', () => { corpo.hidden = !corpo.hidden; recolher.textContent = corpo.hidden ? 'Mostrar painel' : 'Recolher painel'; recolher.setAttribute('aria-expanded', String(!corpo.hidden)); });
    painel.append(topo, corpo);
  }

  return { carregar, desenhar, ativaGuardada: () => ativa !== null || guardado() !== null, ativo: () => ativa !== null && processos.some((p) => p.chave === ativa), /** A conexão mudou: o formulário que o diagrama aponta por número depende dela. Só relê se há uma aba de processo aberta; senão a próxima leitura já usa a conexão nova. */
    contextChanged() { revisaoDoCatalogo = null; conferido = new Map(); if (ativa !== null) trocou(); } };
}
