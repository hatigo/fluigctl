/**
 * Aba "Pendentes": o que um agente propôs (fluigctl propose) e espera a aprovação da pessoa. Nada é enviado antes de aprovar: "Simular
 * agora" mostra o que mudaria neste momento, e "Aprovar e executar" usa os mesmos caminhos de Publicar mudanças e das ações do suporte
 * (em produção, a senha digitada). O que se executa é o que está guardado na proposta, não o que esta tela mandar. Texto vai ao DOM por
 * textContent.
 */
export function initPendentes({ $, api, conexao }) {
  const ABERTA_MS = 4000, FECHADA_MS = 10_000;
  let propostas = [], timer = null, aberta = false, lendo = false, catalogo = null;
  const simulado = new Map(); // id -> { ok, texto, producao } da última simulação desta tela

  const el = (tag, classe, texto) => { const e = document.createElement(tag); if (classe) e.className = classe; if (texto !== undefined) e.textContent = texto; return e; };
  const ESTADO = { pendente: 'Aguardando você', executada: 'Executada', falhou: 'Falhou', recusada: 'Recusada' };
  const ehProducao = (nome) => !!catalogo?.servers.find((s) => s.name === nome)?.prod;
  const quando = (iso) => {
    const ms = Date.now() - new Date(iso).getTime();
    if (!Number.isFinite(ms) || ms < 0) return iso;
    return ms < 60_000 ? 'agora há pouco' : ms < 3_600_000 ? `há ${Math.round(ms / 60_000)} min` : ms < 86_400_000 ? `há ${Math.round(ms / 3_600_000)} h` : new Date(iso).toLocaleDateString('pt-BR');
  };

  async function revisao() { if (!catalogo) catalogo = await api('/api/servers'); return catalogo.revision; }

  /** O que a simulação diz, em texto: um item por linha (publicar) ou o plano da solicitação. */
  function textoDaSimulacao(p, r) {
    // O resumo de um item que dá certo já diz "seria ..."; o que não dá certo ganha o motivo na frente.
    if (p.tipo === 'publicar') return r.resultados.map((x) => `${{ ok: '', erro: 'Falhou · ', 'nao-executado': 'Não executado · ', pasta: 'Falta a pasta · ' }[x.estado] ?? `${x.estado} · `}${x.rotulo}: ${x.resumo}`).join('\n');
    if (r.acao === 'cancelar') return `Cancelar a solicitação ${r.numero} (${r.processId} v${r.versao}).\nCancelar é definitivo: o motivo fica no histórico.`;
    return `Solicitação ${r.numero}\nDe: "${r.de.nome}" (estado ${r.de.estado}, com ${r.de.responsavel || 'ninguém'})\nPara: etapa ${r.para}${r.assumida ? '\nAntes de mover, assume a tarefa do grupo.' : ''}`;
  }

  function card(p) {
    const li = el('li', 'pend-card'); li.dataset.estado = p.estado; li.dataset.id = p.id;
    const topo = el('div', 'pend-topo');
    topo.append(el('strong', 'pend-titulo', p.titulo));
    const estado = el('span', 'badge', ESTADO[p.estado] || p.estado); estado.dataset.tone = p.estado === 'pendente' ? 'warning' : 'info';
    topo.append(estado);
    li.append(topo);
    const meta = el('div', 'atv-marcas');
    meta.append(el('span', '', `${p.ator === 'agente' ? 'Agente' : p.ator === 'humano' ? 'Você, no terminal' : 'Tela'} · ${quando(p.criadaEm)}`), el('span', 'badge', p.servidor));
    if (ehProducao(p.servidor)) { const prod = el('span', 'badge', 'PRODUÇÃO'); prod.dataset.tone = 'warning'; meta.append(prod); }
    li.append(meta);
    if (p.estado !== 'pendente') {
      if (p.resultado) li.append(el(p.estado === 'falhou' ? 'div' : 'p', p.estado === 'falhou' ? 'atv-erro' : 'directory-note', `${p.estado === 'recusada' ? 'Motivo' : 'Resultado'}: ${p.resultado}`));
      return li;
    }
    const aqui = conexao() === p.servidor;
    if (!aqui) li.append(el('p', 'directory-note pend-aviso', `Escolha a conexão ${p.servidor} no Contexto para simular ou aprovar.`));
    const saida = el('pre', 'diag-log pend-saida'); saida.hidden = true; saida.tabIndex = 0; saida.setAttribute('aria-label', 'O que mudaria agora');
    const senhaRotulo = el('label', 'pend-senha', 'Senha de produção, para aprovar'); senhaRotulo.hidden = true;
    const senha = el('input'); senha.id = `pend-senha-${p.id}`; senha.type = 'password'; senha.autocomplete = 'off'; senha.spellcheck = false; senha.maxLength = 4096; senhaRotulo.append(senha);
    const msg = el('p', 'feedback'); msg.hidden = true; msg.setAttribute('role', 'status');
    const mostra = (texto, tom = 'info') => { msg.hidden = !texto; msg.textContent = texto; msg.dataset.tone = tom; };
    const botoes = el('p', 'pend-botoes');
    const simular = el('button', 'button-small', 'Simular agora'), aprovar = el('button', 'button-small button-primary', 'Aprovar e executar'), recusar = el('button', 'button-small sup-perigo', 'Recusar');
    for (const b of [simular, aprovar, recusar]) b.type = 'button';
    simular.disabled = !aqui; aprovar.disabled = true;
    const anterior = simulado.get(p.id);
    if (anterior) { saida.hidden = false; saida.textContent = anterior.texto; aprovar.disabled = !aqui || !anterior.ok; senhaRotulo.hidden = !(anterior.ok && anterior.producao); }
    simular.addEventListener('click', async () => {
      simular.disabled = true; aprovar.disabled = true; mostra('Simulando…');
      try {
        const r = await api('/api/propostas/executar', { method: 'POST', body: { id: p.id, server: p.servidor, revision: await revisao(), simular: true }, timeout: 130000 });
        const ok = p.tipo !== 'publicar' || r.resultados.every((x) => x.estado === 'ok');
        const texto = textoDaSimulacao(p, r);
        simulado.set(p.id, { ok, texto, producao: !!r.producao });
        saida.hidden = false; saida.textContent = texto;
        aprovar.disabled = !ok; senhaRotulo.hidden = !(ok && r.producao);
        mostra(ok ? 'Nada foi enviado. Confira o que seria feito e, se estiver certo, aprove.' : 'A simulação achou um problema: não dá para aprovar assim. Peça uma nova proposta ou recuse.', ok ? 'info' : 'error');
      } catch (erro) { simulado.delete(p.id); mostra(erro.message, 'error'); }
      finally { simular.disabled = conexao() !== p.servidor; }
    });
    aprovar.addEventListener('click', async () => {
      const digitada = senha.value; senha.value = '';
      aprovar.disabled = true; simular.disabled = true; recusar.disabled = true; mostra('Executando…');
      try {
        const r = await api('/api/propostas/executar', { method: 'POST', body: { id: p.id, server: p.servidor, revision: await revisao(), simular: false, ...(digitada ? { senha: digitada } : {}) }, timeout: 130000 });
        simulado.delete(p.id);
        mostra(r.proposta.estado === 'executada' ? 'Executada.' : `Falhou: ${r.proposta.resultado}`, r.proposta.estado === 'executada' ? 'success' : 'error');
        await ler();
      } catch (erro) { mostra(erro.message, 'error'); recusar.disabled = false; simular.disabled = conexao() !== p.servidor; aprovar.disabled = false; }
    });
    recusar.addEventListener('click', async () => {
      recusar.disabled = true;
      try { await api('/api/propostas/recusar', { method: 'POST', body: { id: p.id, motivo: 'Recusada pela pessoa.' } }); simulado.delete(p.id); await ler(); }
      catch (erro) { mostra(erro.message, 'error'); recusar.disabled = false; }
    });
    botoes.append(simular, aprovar, recusar);
    li.append(saida, senhaRotulo, botoes, msg);
    return li;
  }

  const emUso = () => !!document.activeElement?.closest?.('#pend-lista input');

  function render() {
    const pendentes = propostas.filter((p) => p.estado === 'pendente').length;
    $('pend-resumo').textContent = propostas.length ? `${pendentes} aguardando você · ${propostas.length - pendentes} decidida(s)` : 'Nenhuma proposta ainda.';
    $('pend-vazio').hidden = propostas.length > 0;
    // Redesenhar enquanto a pessoa digita a senha apagaria o que ela digitou.
    if (!emUso()) $('pend-lista').replaceChildren(...propostas.map(card));
    const menu = $('pend-novas');
    menu.textContent = pendentes ? `${pendentes} aguardando você` : '';
  }

  async function ler() {
    if (lendo) return;
    lendo = true;
    try { catalogo = await api('/api/servers'); propostas = (await api('/api/propostas/listar', { method: 'POST', body: {} })).propostas; render(); }
    catch { /* a lista é só leitura: a tela segue sem ela */ }
    finally { lendo = false; }
  }

  function agendar() {
    clearTimeout(timer);
    timer = setTimeout(async () => { if (document.visibilityState === 'visible') await ler(); agendar(); }, aberta ? ABERTA_MS : FECHADA_MS);
  }

  void ler(); agendar();
  return {
    show() { aberta = true; void ler(); agendar(); },
    hide() { aberta = false; agendar(); },
    /** A conexão do Contexto mudou: os botões de cada proposta dependem dela. */
    contextChanged() { if (aberta) render(); },
  };
}
