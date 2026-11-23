/**
 * Abas por processo no topo da aba Arquivos. "Todos" é o explorador de sempre (as pastas do disco); cada processo mostra, no mesmo
 * explorador, o que é dele: o diagrama, o formulário que o diagrama aponta, os scripts e os datasets e mecanismos que o código chama, cada
 * arquivo com o seu estado no git. Dali dá para conferir o código só do processo e levar o que mudou para Publicar mudanças. É só um jeito
 * de olhar: nada é movido, e a escolha fica salva neste navegador. O texto vai ao DOM por textContent.
 */
export function initProcessos({ $, api, conexao, abrir, selectedPath, trocou, publicar }) {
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

  /** Com uma conexão no Contexto, o formulário que o diagrama aponta por número também é achado (só leitura). */
  async function carregar() {
    const servidor = conexao();
    let r;
    try {
      r = servidor ? await api('/api/processos/listar', { method: 'POST', body: { server: servidor, revision: await revisao() } }) : await api('/api/processos');
    } catch { revisaoDoCatalogo = null; try { r = await api('/api/processos'); } catch { r = { processos: [] }; } }
    processos = r.processos; aviso = r.formulariosNaoLidos || '';
    if (ativa === null) ativa = guardado();
    if (ativa !== null && !processos.some((p) => p.chave === ativa)) ativa = null;
    abas();
  }

  function botaoDeArquivo(a, rotulo, dica) {
    const item = el('li'), b = el('button', 'file-button');
    b.type = 'button';
    b.title = dica || a.path;
    b.dataset.file = a.path;
    b.dataset.diagram = String(a.tipo === 'diagrama');
    b.setAttribute('aria-current', String(selectedPath() === a.path));
    b.append(el('span', 'file-icon', a.tipo === 'diagrama' ? '◇' : '·'), el('span', 'file-label', rotulo));
    if (a.estado) { const e = el('span', 'file-estado', ESTADO[a.estado][0]); e.dataset.estado = a.estado; b.append(e); }
    b.addEventListener('click', () => abrir(a.path));
    item.appendChild(b);
    return item;
  }

  function acoes(p) {
    const caixa = el('li', 'proc-acoes');
    const publicarBotao = el('button', 'button-small', p.mudados ? `Publicar mudanças (${p.mudados})` : 'Publicar mudanças');
    publicarBotao.type = 'button';
    publicarBotao.title = 'Abre Publicar mudanças só com o que é deste processo; o que ele só usa aparece desmarcado';
    publicarBotao.addEventListener('click', () => publicar({ rotulo: p.chave, proprios: p.itens.proprios, usados: p.itens.usados }));
    const conferirBotao = el('button', 'button-small', 'Conferir código');
    conferirBotao.type = 'button';
    conferirBotao.title = 'A conferência de código só nos scripts e no formulário deste processo';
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
    conferirBotao.addEventListener('click', async () => {
      conferirBotao.disabled = true; conferirBotao.textContent = 'Conferindo…';
      try { const r = await api('/api/processos/conferir', { method: 'POST', body: { chave: p.chave } }); conferido.set(p.chave, r); mostrar(r); }
      catch (erro) { saida.hidden = false; saida.textContent = erro.message; }
      finally { conferirBotao.disabled = false; conferirBotao.textContent = 'Conferir código'; }
    });
    const linha = el('p', 'pend-botoes'); linha.append(publicarBotao, conferirBotao);
    caixa.append(linha, saida);
    return caixa;
  }

  /** Preenche a lista do explorador com o que é do processo ativo. */
  function listar(lista) {
    const p = processos.find((x) => x.chave === ativa);
    lista.replaceChildren();
    if (!p) return;
    const titulo = el('li', 'proc-resumo');
    titulo.append(el('strong', '', p.id), el('span', 'file-path', p.nome ? ` ${p.nome}` : ''));
    lista.append(titulo, acoes(p));
    const secao = (texto) => lista.appendChild(el('li', 'proc-grupo', texto));
    const diagrama = p.arquivos.filter((a) => a.tipo === 'diagrama'), formulario = p.arquivos.filter((a) => a.tipo === 'formulario'), scripts = p.arquivos.filter((a) => a.tipo === 'script');
    if (diagrama.length) { secao('Diagrama'); for (const a of diagrama) lista.appendChild(botaoDeArquivo(a, a.nome)); }
    else lista.appendChild(el('li', 'proc-aviso', 'Há scripts deste processo, mas não o diagrama em workflow/diagrams/.'));
    if (p.formulario.situacao !== 'nenhum' || p.temDiagrama) {
      secao(p.formulario.nome ? `Formulário · ${p.formulario.nome}` : 'Formulário');
      if (p.formulario.aviso) lista.appendChild(el('li', 'proc-aviso', p.formulario.aviso));
      else if (p.formulario.situacao === 'nenhum' && p.temDiagrama) lista.appendChild(el('li', 'proc-aviso', 'O diagrama não está vinculado a um formulário.'));
      for (const a of formulario) lista.appendChild(botaoDeArquivo(a, a.nome));
      if (aviso && p.formulario.situacao === 'sem-conexao') lista.appendChild(el('li', 'proc-aviso', aviso));
    }
    if (scripts.length) { secao('Scripts'); for (const a of scripts) lista.appendChild(botaoDeArquivo(a, `${a.nome}.js`, a.path)); }
    if (p.usados.length) {
      secao('Usados por este processo');
      for (const u of p.usados) lista.appendChild(botaoDeArquivo({ path: u.path, tipo: 'script', ...(u.estado ? { estado: u.estado } : {}) }, `${u.nome} · ${u.tipo} · ${u.usos}×`, u.path));
    }
  }

  return { carregar, listar, ativo: () => ativa !== null && processos.some((p) => p.chave === ativa), /** A conexão mudou: o formulário que o diagrama aponta por número depende dela. Só relê se há uma aba de processo aberta; senão a próxima leitura já usa a conexão nova. */
    contextChanged() { revisaoDoCatalogo = null; conferido = new Map(); if (ativa !== null) trocou(); } };
}
