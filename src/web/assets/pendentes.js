/**
 * Aba "Pendentes": o que um agente propôs (fluigctl propose) ou perguntou (fluigctl ask) e espera a pessoa. Uma pergunta se responde com um
 * clique numa opção ou com texto, ou se dispensa. Uma proposta só se acompanha aqui (o que muda, lint e diff, o resultado): aprovar ou
 * recusar é só no diálogo do cliente MCP, que abre quando o agente chama fluig_approve. Nada desta tela autoriza escrever em
 * produção. Texto vai ao DOM por textContent.
 */
export function initPendentes({ $, api, conexao, projeto }) {
  const ABERTA_MS = 4000, FECHADA_MS = 10_000, VISIVEIS = 5;
  const tituloBase = document.title;
  let propostas = [], perguntas = [], tarefas = [], inboxVivo = false, timer = null, aberta = false, lendo = false, catalogo = null, todasDecididas = false, confirmandoLimpeza = false;
  const revisoes = new Map(); // id -> resultado de /api/propostas/revisao

  const el = (tag, classe, texto) => { const e = document.createElement(tag); if (classe) e.className = classe; if (texto !== undefined) e.textContent = texto; return e; };
  const ESTADO = { pendente: 'Aguardando você', executada: 'Executada', falhou: 'Falhou', recusada: 'Recusada', ajuste: 'Ajuste pedido', respondida: 'Respondida', dispensada: 'Dispensada' };
  const QUEM = { agente: 'Agente', humano: 'Você, no terminal', tela: 'Tela' };
  const ehProducao = (nome) => !!catalogo?.servers.find((s) => s.name === nome)?.prod;
  const mesmoProjeto = (p) => {
    const atual = projeto?.();
    return !atual || !p || p === atual;
  };
  const quando = (iso) => {
    const ms = Date.now() - new Date(iso).getTime();
    if (!Number.isFinite(ms) || ms < 0) return iso;
    return ms < 60_000 ? 'agora há pouco' : ms < 3_600_000 ? `há ${Math.round(ms / 60_000)} min` : ms < 86_400_000 ? `há ${Math.round(ms / 3_600_000)} h` : new Date(iso).toLocaleDateString('pt-BR');
  };

  const TIPO_DO_ITEM = { dataset: 'dataset', form: 'formulário', process: 'processo', diagram: 'diagrama', widget: 'widget', mechanism: 'mecanismo', sentenca: 'sentença', evento: 'evento' };
  const nomeDoItem = (id) => { const i = id.indexOf(':'); const caminho = id.slice(i + 1).replace(/\/$/, ''); return { tipo: TIPO_DO_ITEM[id.slice(0, i)] || id.slice(0, i), nome: caminho.split('/').pop() || caminho, caminho }; };
  /** Um título que cabe numa linha: o texto longo do agente (26 arquivos de uma vez) fica no tooltip e na lista recolhida. */
  function tituloCurto(p) {
    if (p.tipo !== 'publicar') return p.titulo;
    const itens = p.pedido?.itens || [];
    if (itens.length === 1) { const x = nomeDoItem(itens[0]); return `Publicar ${x.tipo} ${x.nome}`; }
    if (itens.length > 1) {
      const por = {}; for (const id of itens) { const t = nomeDoItem(id).tipo; por[t] = (por[t] || 0) + 1; }
      return `Publicar ${itens.length} itens (${Object.entries(por).map(([t, n]) => `${n} ${t}`).join(', ')})`;
    }
    return p.titulo;
  }
  /** A mensagem que o pedido de ajuste deixou na caixa de entrada do agente (a proposta guarda o id; as antigas, só o texto). */
  const tarefaDoAjuste = (p) => tarefas.find((x) => x.id === p.tarefaDoAjuste) || tarefas.find((x) => x.texto.includes(`proposta ${p.id}`));
  /** Onde o pedido de ajuste está: a pessoa vê se o agente já recebeu, ou se é ela quem precisa levar o texto até ele. */
  const entregaDoAjuste = (p) => {
    const t = tarefaDoAjuste(p);
    if (!t) return { texto: '', pendente: false };
    return {
      nova: { texto: 'Ainda não chegou ao agente. Ele só vê quando espera a decisão ou abre a caixa de entrada: copie o pedido e cole no terminal dele.', pendente: true },
      lida: { texto: 'O agente recebeu e está ajustando.', pendente: false },
      concluida: { texto: `O agente respondeu${t.resultado ? `: ${t.resultado}` : '.'}`, pendente: false },
      cancelada: { texto: 'Mensagem cancelada.', pendente: false },
    }[t.estado] || { texto: '', pendente: false };
  };
  /** O texto pronto para colar no terminal do agente: não depende de ele estar esperando nem de hook nenhum. */
  const textoParaOAgente = (p) => `Na proposta ${p.id} (${p.titulo}) a pessoa pediu um ajuste, sem recusar: "${p.resultado || ''}". Rode "fluigctl proposals show ${p.id}", ajuste o que for preciso e proponha de novo com "fluigctl propose ..."; depois deixe "fluigctl proposals wait <novo id> --timeout 3600" rodando em segundo plano.`;
  async function copiar(texto, botao) {
    const original = botao.textContent;
    try { await navigator.clipboard.writeText(texto); botao.textContent = 'Copiado'; }
    catch {
      const area = el('textarea'); area.value = texto; area.setAttribute('readonly', ''); area.style.position = 'fixed'; area.style.opacity = '0';
      document.body.append(area); area.select();
      let ok = false; try { ok = document.execCommand('copy'); } catch { ok = false; }
      area.remove(); botao.textContent = ok ? 'Copiado' : 'Não deu para copiar';
    }
    setTimeout(() => { botao.textContent = original; }, 2000);
  }
  const botaoCopiar = (texto) => { const b = el('button', 'button-small', 'Copiar para o agente'); b.type = 'button'; b.addEventListener('click', () => void copiar(texto(), b)); return b; };

  function card(p) {
    const li = el('li', 'pend-card'); li.dataset.estado = p.estado; li.dataset.id = p.id;
    const topo = el('div', 'pend-topo');
    const titulo = el('strong', 'pend-titulo', tituloCurto(p)); titulo.title = p.titulo;
    topo.append(titulo);
    const estado = el('span', 'badge', p.desatualizada ? 'Desatualizada' : ESTADO[p.estado] || p.estado); estado.dataset.tone = p.desatualizada ? 'danger' : p.estado === 'pendente' ? 'warning' : p.estado === 'executada' ? 'good' : p.estado === 'falhou' ? 'danger' : 'info';
    topo.append(estado);
    li.append(topo);
    const meta = el('div', 'atv-marcas');
    meta.append(el('span', '', `${QUEM[p.ator] || p.ator} · ${quando(p.criadaEm)}`), el('span', 'badge', p.servidor));
    if (ehProducao(p.servidor)) { const prod = el('span', 'badge', 'PRODUÇÃO'); prod.dataset.tone = 'warning'; meta.append(prod); }
    li.append(meta);
    if (p.motivo) li.append(el('p', 'pend-motivo', `Motivo: ${p.motivo}`));
    if (p.estado === 'pendente') {
      li.append(el('p', 'directory-note pend-onde-decide', `Você decide no diálogo do Claude Code, que abre quando o agente chama fluig_approve com o id ${p.id}: lá você aprova ou recusa (para pedir ajuste, recuse e diga ao agente no chat). Esta tela só mostra a proposta.`));
      if (p.desatualizada) li.append(el('p', 'atv-erro pend-aviso', 'Desatualizada: algum arquivo mudou depois que o agente propôs. Aprovar seria recusado; recuse e peça ao agente, no chat, para propor de novo com o que está agora.'));
    }
    if (p.tipo === 'publicar' && (p.pedido?.itens || []).length > 1) {
      const d = el('details', 'pend-itens'); d.append(el('summary', '', `Ver os ${p.pedido.itens.length} itens`));
      const ul = el('ul'); for (const id of p.pedido.itens) { const x = nomeDoItem(id); const i = el('li'); i.append(el('span', 'pend-item-tipo', x.tipo), document.createTextNode(` ${x.caminho}`)); ul.append(i); }
      d.append(ul); li.append(d);
    }
    if (p.tipo === 'publicar' && p.estado === 'pendente' && (!p.projeto || projeto() === p.projeto)) {
      const rev = el('details', 'pend-revisao');
      rev.append(el('summary', '', 'Revisar lint e diff'));
      const corpo = el('div', 'pend-revisao-corpo');
      const pintarRevisao = (dados) => {
        corpo.replaceChildren();
        const resumoLint = el('strong', '', dados.lint.erros || dados.lint.avisos ? `Lint: ${dados.lint.erros} erro(s), ${dados.lint.avisos} aviso(s)` : 'Lint: nenhum problema encontrado');
        corpo.append(resumoLint);
        if (dados.lint.achados.length) {
          const ul = el('ul', 'pend-lint-lista');
          for (const a of dados.lint.achados) ul.append(el('li', '', `${a.arquivo}:${a.linha} · ${a.severidade} · ${a.regra} · ${a.mensagem}`));
          if (dados.lint.truncado) ul.append(el('li', '', 'Há mais achados: veja em Qualidade.'));
          corpo.append(ul);
        }
        if (dados.diff) {
          const pre = el('pre', 'diag-log pend-diff', dados.diff + (dados.diffTruncado ? '\n… (diff cortado)' : ''));
          pre.tabIndex = 0;
          corpo.append(pre);
        } else {
          corpo.append(el('p', 'directory-note', 'Sem diff pendente no git para estes arquivos (já commitados ou fora do working tree).'));
        }
      };
      if (revisoes.has(p.id)) pintarRevisao(revisoes.get(p.id));
      rev.addEventListener('toggle', async () => {
        if (!rev.open || revisoes.has(p.id)) return;
        corpo.textContent = 'Carregando lint e diff…';
        try {
          const dados = await api('/api/propostas/revisao', { method: 'POST', body: { id: p.id } });
          revisoes.set(p.id, dados);
          pintarRevisao(dados);
        } catch (erro) { corpo.textContent = erro.message; }
      });
      rev.append(corpo);
      li.append(rev);
    }
    if (p.estado !== 'pendente') {
      if (p.resultado) li.append(el(p.estado === 'falhou' ? 'div' : 'p', p.estado === 'falhou' ? 'atv-erro' : 'pend-resultado', `${p.estado === 'recusada' ? 'Motivo' : p.estado === 'ajuste' ? 'Ajuste pedido' : 'Resultado'}: ${p.resultado}`));
      if (p.estado === 'ajuste') {
        const entrega = entregaDoAjuste(p);
        if (entrega.texto) li.append(el('p', 'pend-entrega', entrega.texto));
        if (entrega.pendente) { const linha = el('p', 'pend-botoes'); linha.append(botaoCopiar(() => textoParaOAgente(p))); li.append(linha); }
      }
    }
    return li;
  }

  /** Uma pergunta do agente: um clique numa opção, ou texto, ou dispensar. */
  function cardDePergunta(q) {
    const li = el('li', 'pend-card'); li.dataset.estado = q.estado; li.dataset.id = q.id; li.dataset.tipo = 'pergunta';
    const topo = el('div', 'pend-topo');
    topo.append(el('strong', 'pend-titulo', q.texto));
    const estado = el('span', 'badge', q.estado === 'pendente' ? 'Pergunta do agente' : ESTADO[q.estado]); estado.dataset.tone = q.estado === 'pendente' ? 'warning' : 'info';
    topo.append(estado);
    li.append(topo);
    const meta = el('div', 'atv-marcas');
    meta.append(el('span', '', `${QUEM[q.ator] || q.ator} · ${quando(q.criadaEm)}`));
    if (q.servidor) meta.append(el('span', 'badge', q.servidor));
    li.append(meta);
    if (q.estado === 'pendente') {
      const vivo = !!q.agenteEsperando;
      const presenca = el('p', 'pend-presenca', vivo ? 'O agente está aguardando sua resposta agora.' : 'O agente não está em espera ativa no momento (ele lê a resposta quando consultar).');
      presenca.dataset.vivo = String(vivo);
      li.append(presenca);
    }
    if (q.estado !== 'pendente') {
      li.append(el('p', 'directory-note', q.estado === 'respondida' ? `Sua resposta: ${q.resposta}` : 'Você dispensou esta pergunta.'));
      return li;
    }
    const msg = el('p', 'feedback'); msg.hidden = true; msg.setAttribute('role', 'status');
    const erro = (texto) => { msg.hidden = false; msg.textContent = texto; msg.dataset.tone = 'error'; };
    const responder = async (resposta) => {
      if (!resposta.trim()) { erro('Escreva a resposta ou clique numa opção.'); return; }
      for (const b of li.querySelectorAll('button')) b.disabled = true;
      try { await api('/api/perguntas/responder', { method: 'POST', body: { id: q.id, resposta } }); await ler(true); }
      catch (e) { erro(e.message); for (const b of li.querySelectorAll('button')) b.disabled = false; }
    };
    if (q.opcoes.length) {
      const opcoes = el('p', 'pend-botoes pend-opcoes');
      for (const o of q.opcoes) { const b = el('button', 'button-small button-primary', o); b.type = 'button'; b.addEventListener('click', () => void responder(o)); opcoes.append(b); }
      li.append(opcoes);
    }
    const rotulo = el('label', 'pend-comentario', q.opcoes.length ? 'Ou outra resposta' : 'Sua resposta');
    const campo = el('input'); campo.id = `pend-resposta-${q.id}`; campo.type = 'text'; campo.maxLength = 500; campo.autocomplete = 'off'; rotulo.append(campo);
    campo.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); void responder(campo.value); } });
    const botoes = el('p', 'pend-botoes');
    const enviar = el('button', 'button-small', 'Responder'), dispensar = el('button', 'button-small sup-perigo', 'Dispensar');
    enviar.type = dispensar.type = 'button';
    enviar.addEventListener('click', () => void responder(campo.value));
    dispensar.addEventListener('click', async () => {
      for (const b of li.querySelectorAll('button')) b.disabled = true;
      try { await api('/api/perguntas/dispensar', { method: 'POST', body: { id: q.id } }); await ler(true); }
      catch (e) { erro(e.message); for (const b of li.querySelectorAll('button')) b.disabled = false; }
    });
    botoes.append(enviar, dispensar);
    li.append(rotulo, botoes, msg);
    return li;
  }

  /** As mensagens que a pessoa deixou para o agente: ela vê se o agente já leu e o que respondeu. */
  const ESTADO_DA_TAREFA = { nova: 'O agente ainda não leu', lida: 'O agente leu', concluida: 'Concluída', cancelada: 'Cancelada' };
  function cardDeTarefa(t) {
    const li = el('li', 'pend-card'); li.dataset.estado = t.estado; li.dataset.id = t.id; li.dataset.tipo = 'tarefa';
    const topo = el('div', 'pend-topo');
    topo.append(el('strong', 'pend-titulo', t.texto));
    const estado = el('span', 'badge', ESTADO_DA_TAREFA[t.estado] || t.estado); estado.dataset.tone = t.estado === 'concluida' ? 'info' : t.estado === 'cancelada' ? 'info' : 'warning';
    topo.append(estado);
    li.append(topo);
    const meta = el('div', 'atv-marcas');
    meta.append(el('span', '', `${{ investigar: 'Investigar', revisar: 'Revisar', nota: 'Nota' }[t.tipo] || t.tipo} · ${quando(t.criadaEm)}`));
    if (t.contexto.solicitacao !== undefined) meta.append(el('span', 'badge', `solicitação ${t.contexto.solicitacao}`));
    if (t.contexto.arquivo) meta.append(el('span', 'badge', t.contexto.arquivo));
    if (t.contexto.servidor) meta.append(el('span', 'badge', t.contexto.servidor));
    if (t.anexo) meta.append(el('span', 'badge', 'com anexo'));
    li.append(meta);
    if (t.resultado) li.append(el('p', 'directory-note', `Resposta do agente: ${t.resultado}`));
    if (t.estado === 'nova') {
      li.append(el('p', 'pend-entrega', 'O agente ainda não leu. Copie e cole no terminal dele, ou ele vê ao abrir a caixa de entrada.'));
      const copia = botaoCopiar(() => `A pessoa deixou uma mensagem para você na caixa do fluigctl (${t.id}): "${t.texto}". Rode "fluigctl inbox show ${t.id}" para ver os detalhes e, ao terminar, "fluigctl inbox done ${t.id} --resultado ...".`);
      li.append(copia);
      const cancelar = el('button', 'button-small', 'Cancelar'); cancelar.type = 'button';
      cancelar.addEventListener('click', async () => { cancelar.disabled = true; try { await api('/api/tarefas/cancelar', { method: 'POST', body: { id: t.id } }); await ler(true); } catch { cancelar.disabled = false; await ler(true); } });
      li.append(cancelar);
    }
    return li;
  }

  const emUso = () => !!document.activeElement?.closest?.('#pend-lista input');

  /** Propostas e perguntas juntas: o que espera você primeiro, e dentro de cada grupo o mais novo. */
  const filtrarProjeto = () => !!$('pend-so-projeto')?.checked;
  const itens = () => {
    const soEste = filtrarProjeto();
    return [
      ...propostas.filter((x) => !soEste || mesmoProjeto(x.projeto)).map((x) => ({ tipo: 'proposta', x })),
      ...perguntas.filter((x) => !soEste || mesmoProjeto(x.projeto)).map((x) => ({ tipo: 'pergunta', x })),
    ].sort((a, b) => Number(b.x.estado === 'pendente') - Number(a.x.estado === 'pendente') || b.x.criadaEm.localeCompare(a.x.criadaEm));
  };

  function render(forcar = false) {
    const todos = itens(), pendentes = todos.filter((i) => i.x.estado === 'pendente').length;
    const totalPendentesGlobal = propostas.filter((x) => x.estado === 'pendente').length + perguntas.filter((x) => x.estado === 'pendente').length;
    $('pend-resumo').textContent = todos.length ? `${pendentes} aguardando você · ${todos.length - pendentes} decidida(s)` : 'Nada por aqui ainda.';
    $('pend-vazio').hidden = todos.length > 0;
    // Redesenhar enquanto a pessoa digita uma resposta apagaria o que ela digitou.
    if (forcar || !emUso()) {
      const nos = []; let grupo = null, decididas = 0;
      const totalDecididas = todos.length - pendentes;
      for (const i of todos) {
        const g = i.x.estado === 'pendente' ? 'Aguardando você' : 'Já decididas';
        if (g !== grupo) { grupo = g; const h = el('li', 'pend-grupo', g); h.setAttribute('role', 'presentation'); nos.push(h); }
        // O histórico mostra só as mais recentes: o resto fica atrás de um botão, e "Limpar" tira da lista.
        if (g === 'Já decididas' && !todasDecididas && ++decididas > VISIVEIS) continue;
        nos.push(i.tipo === 'proposta' ? card(i.x) : cardDePergunta(i.x));
      }
      if (totalDecididas > VISIVEIS) {
        const mais = el('li', 'pend-mais'), b = el('button', 'button-small', todasDecididas ? 'Mostrar só as mais recentes' : `Mostrar as outras ${totalDecididas - VISIVEIS} decididas`);
        b.type = 'button'; b.addEventListener('click', () => { todasDecididas = !todasDecididas; render(true); });
        mais.append(b); nos.push(mais);
      }
      const limpar = $('pend-limpar'); limpar.hidden = totalDecididas === 0; if (!confirmandoLimpeza) limpar.textContent = 'Limpar decididas';
      $('pend-lista').replaceChildren(...nos);
    }
    const menu = $('pend-novas');
    menu.textContent = totalPendentesGlobal ? `${totalPendentesGlobal} aguardando você` : '';
    document.title = totalPendentesGlobal > 0 ? `(${totalPendentesGlobal}) ${tituloBase}` : tituloBase;
    const soEste = filtrarProjeto();
    const tarefasVisiveis = tarefas.filter((t) => !soEste || mesmoProjeto(t.contexto?.projeto));
    $('pend-tarefas-titulo').hidden = tarefasVisiveis.length === 0;
    const inboxEl = $('pend-inbox-presenca');
    if (inboxEl) {
      inboxEl.hidden = !inboxVivo && tarefasVisiveis.length === 0;
      inboxEl.dataset.vivo = String(inboxVivo);
      inboxEl.textContent = inboxVivo ? 'Há um agente escutando a caixa de entrada (fluigctl inbox wait): mensagens novas chegam na hora.' : '';
      if (!inboxVivo) inboxEl.hidden = true;
    }
    $('pend-tarefas').replaceChildren(...tarefasVisiveis.map(cardDeTarefa));
  }

  /** `forcar`: depois de uma ação da pessoa o cartão muda de estado, mesmo com o foco ainda num campo dele. */
  async function ler(forcar = false) {
    if (lendo) return;
    lendo = true;
    try {
      catalogo = await api('/api/servers');
      const [pr, pe, ta] = await Promise.all([api('/api/propostas/listar', { method: 'POST', body: {} }), api('/api/perguntas/listar', { method: 'POST', body: {} }), api('/api/tarefas/listar', { method: 'POST', body: {} })]);
      propostas = pr.propostas; perguntas = pe.perguntas; tarefas = ta.tarefas; inboxVivo = !!ta.agenteEsperando; render(forcar);
    } catch { /* a lista é só leitura: a tela segue sem ela */ }
    finally { lendo = false; }
  }

  function agendar() {
    clearTimeout(timer);
    timer = setTimeout(async () => { if (document.visibilityState === 'visible') await ler(); agendar(); }, aberta ? ABERTA_MS : FECHADA_MS);
  }

  $('pend-so-projeto')?.addEventListener('change', () => render(true));
  // Limpar tira as decididas da lista (ficam guardadas fora da tela); pede um segundo clique para confirmar.
  $('pend-limpar').addEventListener('click', async () => {
    const b = $('pend-limpar');
    if (!confirmandoLimpeza) {
      confirmandoLimpeza = true; b.textContent = 'Confirmar: tirar as decididas da lista';
      setTimeout(() => { if (confirmandoLimpeza) { confirmandoLimpeza = false; b.textContent = 'Limpar decididas'; } }, 5000);
      return;
    }
    confirmandoLimpeza = false; b.disabled = true;
    try { await Promise.all([api('/api/propostas/limpar', { method: 'POST', body: {} }), api('/api/perguntas/limpar', { method: 'POST', body: {} })]); } catch { /* a lista segue como estava */ }
    b.disabled = false; await ler(true);
  });
  $('pend-nova-mensagem').addEventListener('click', () => document.dispatchEvent(new CustomEvent('fluigctl:para-agente', { detail: { tipo: 'nota', ...(conexao() ? { servidor: conexao() } : {}) } })));
  void ler(); agendar();
  return {
    /** Uma mensagem acabou de ser enviada ou um evento SSE chegou: atualiza já. */
    recarregar() { void ler(true); },
    show() { aberta = true; void ler(); agendar(); },
    hide() { aberta = false; agendar(); },
    /** A conexão ou o projeto do Contexto mudou: a revisão e o filtro dependem deles. */
    contextChanged() { revisoes.clear(); if (aberta) render(true); },
  };
}
