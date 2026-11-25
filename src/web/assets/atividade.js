/**
 * Aba "Atividade": o diário de execução do fluigctl, ao vivo. Mostra o que foi feito neste computador por agentes, por você no terminal e por
 * esta tela, para a pessoa ver e analisar o que está acontecendo e intervir. Só lê o diário (nada é executado aqui) e vai ao DOM por
 * textContent. Enquanto a aba está aberta pergunta ao servidor local a cada 3 s só pelo que veio depois; fechada, a cada 10 s, só para
 * avisar no menu quantas coisas o agente fez desde a última vez que você olhou.
 */
export function initAtividade({ $, api, ehProducao, projeto }) {
  const MAX = 500;
  const ABERTA_MS = 3000, FECHADA_MS = 10_000;
  let entradas = [], posicao, geracao, timer = null, aberta = false, pausada = false, lendo = false, novasDoAgente = 0;

  const el = (tag, classe, texto) => { const e = document.createElement(tag); if (classe) e.className = classe; if (texto !== undefined) e.textContent = texto; return e; };
  const ATOR = { agente: 'Agente', humano: 'Você (terminal)', tela: 'Esta tela' };
  const EFEITO = { servidor: 'escreve no servidor', arquivos: 'escreve no projeto', config: 'muda a configuração', sessao: 'abre uma sessão' };

  const hora = (iso) => {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    const hoje = new Date().toDateString() === d.toDateString();
    return hoje ? d.toLocaleTimeString('pt-BR') : d.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'medium' });
  };
  const emProducao = (e) => !!e.servidor && (/\(produção\)/.test(e.servidor) || e.servidor.split('→').some((s) => ehProducao(s)));
  const escreve = (e) => e.efeito !== 'leitura' && e.efeito !== 'sessao' && !e.simulacao;

  function visiveis() {
    const quem = $('atv-quem').value, soEscritas = $('atv-escritas').checked, soErros = $('atv-erros').checked, soProjeto = !!$('atv-projeto')?.checked;
    const atual = projeto?.();
    return entradas.filter((e) => (!quem || e.ator === quem) && (!soEscritas || escreve(e)) && (!soErros || e.estado === 'erro') && (!soProjeto || !atual || e.projeto === atual));
  }

  function linha(e) {
    const li = el('li', 'atv-linha');
    li.dataset.ator = e.ator; li.dataset.efeito = e.efeito; li.dataset.estado = e.estado;
    const topo = el('div', 'atv-topo');
    topo.append(el('span', 'atv-hora', hora(e.em)), el('span', 'atv-ator', ATOR[e.ator] || e.ator), el('strong', 'atv-comando', e.comando));
    if (e.args) topo.append(el('code', 'atv-args', e.args));
    li.append(topo);
    const marcas = el('div', 'atv-marcas');
    if (e.simulacao) marcas.append(el('span', 'badge', 'simulação: nada foi alterado'));
    else if (EFEITO[e.efeito]) marcas.append(el('span', 'badge atv-efeito', EFEITO[e.efeito]));
    if (e.servidor) marcas.append(el('span', 'badge', e.servidor));
    if (emProducao(e)) { const p = el('span', 'badge', 'PRODUÇÃO'); p.dataset.tone = 'warning'; marcas.append(p); }
    if (e.estado === 'iniciado') marcas.append(el('span', 'badge', 'iniciado'));
    else if (e.estado === 'ok') marcas.append(el('span', 'atv-ok', `ok${e.ms !== undefined ? ` · ${e.ms} ms` : ''}`));
    li.append(marcas);
    // Só o que falhou chama atenção.
    if (e.estado === 'erro') li.append(el('div', 'atv-erro', `Erro${e.codigo ? ` (código ${e.codigo})` : ''}${e.mensagem ? `: ${e.mensagem}` : ''}`));
    else if (e.mensagem) li.append(el('div', 'atv-msg', e.mensagem));
    return li;
  }

  function render() {
    const lista = $('atv-lista'), mostradas = visiveis();
    lista.replaceChildren(...mostradas.slice().reverse().map(linha));
    $('atv-vazio').hidden = mostradas.length > 0;
    const escritas = entradas.filter(escreve).length, erros = entradas.filter((e) => e.estado === 'erro').length;
    $('atv-resumo').textContent = entradas.length
      ? `${mostradas.length} de ${entradas.length} registro(s) · ${escritas} escrita(s) · ${erros} erro(s)${pausada ? ' · atualização pausada' : ''}`
      : 'Nada registrado ainda.';
  }

  function avisarNoMenu() {
    const e = $('atv-novas');
    e.textContent = novasDoAgente > 0 ? `${novasDoAgente} do agente desde a última vez` : '';
  }

  async function ler() {
    if (lendo) return;
    lendo = true;
    try {
      const primeira = posicao === undefined;
      const r = await api('/api/atividade', { method: 'POST', body: primeira ? { limite: 300 } : { desde: posicao, geracao } });
      const recomecou = primeira || r.reiniciado;
      const novas = recomecou ? [] : r.entradas;
      entradas = recomecou ? r.entradas : entradas.concat(r.entradas).slice(-MAX);
      posicao = r.posicao; geracao = r.geracao;
      if (!aberta) { novasDoAgente += novas.filter((e) => e.ator === 'agente' && e.estado !== 'iniciado').length; avisarNoMenu(); }
      if (aberta) render();
    } catch { /* o diário é só leitura e a tela segue sem ele */ }
    finally { lendo = false; }
  }

  function agendar() {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      if (document.visibilityState === 'visible' && !(aberta && pausada)) await ler();
      agendar();
    }, aberta ? ABERTA_MS : FECHADA_MS);
  }

  for (const id of ['atv-quem', 'atv-escritas', 'atv-erros', 'atv-projeto']) $(id)?.addEventListener('change', render);
  $('atv-pausa').addEventListener('click', () => {
    pausada = !pausada; $('atv-pausa').textContent = pausada ? 'Retomar' : 'Pausar'; $('atv-pausa').setAttribute('aria-pressed', String(pausada));
    if (!pausada) void ler(); else render();
  });

  void ler(); agendar();

  return {
    recarregar() { if (!(aberta && pausada)) void ler(); },
    contextChanged() { if (aberta) render(); },
    show() { aberta = true; novasDoAgente = 0; avisarNoMenu(); render(); void ler(); agendar(); },
    hide() { aberta = false; agendar(); },
  };
}
