/**
 * Acompanha o disco: a cada 3 s (só com a aba visível) pergunta ao servidor local o que mudou no projeto desde que a tela abriu. Quando algo
 * muda, relê a árvore sem piscar; o arquivo aberto é relido sozinho se não há texto seu por salvar (se há, só avisa, e o conflito de
 * revisão continua protegendo o seu rascunho); abas de outros arquivos sem rascunho são descartadas para que a próxima abertura leia o disco.
 * Lista, no explorador, o que mudou. Não escreve nada: só lê e atualiza a tela. A mudança que veio da própria gravação desta tela não
 * conta como mudança externa (a revisão do arquivo no disco é comparada com a da aba).
 */
export function initAlteracoes({ $, api, sourceArea, selectedPath, atualizarArvore, reler, abrir, aviso }) {
  const INTERVALO_MS = 3000;
  let timer = null, assinatura = null, vistas = new Map(), lendo = false, ativo = false;

  const el = (tag, classe, texto) => { const e = document.createElement(tag); if (classe) e.className = classe; if (texto !== undefined) e.textContent = texto; return e; };
  const ROTULO = { novo: 'novo', alterado: 'alterado', removido: 'removido' };

  function lista(r) {
    const alvo = $('alt-lista');
    $('alt-painel').hidden = r.mudancas.length === 0 && !r.truncado;
    $('alt-total').textContent = String(r.mudancas.length);
    alvo.replaceChildren();
    for (const m of r.mudancas) {
      const li = el('li', 'alt-item');
      const rotulo = el('span', 'badge', ROTULO[m.estado]);
      rotulo.dataset.tone = m.estado === 'removido' ? 'warning' : 'info';
      if (m.estado === 'removido') li.append(rotulo, el('span', 'alt-caminho', ` ${m.path}`));
      else {
        const b = el('button', 'button-small', m.path);
        b.type = 'button';
        b.title = `Abrir ${m.path}`;
        b.addEventListener('click', () => abrir(m.path));
        li.append(rotulo, document.createTextNode(' '), b);
      }
      alvo.appendChild(li);
    }
    if (r.truncado) alvo.appendChild(el('li', 'alt-item', 'Projeto grande demais para acompanhar por inteiro: a lista pode estar incompleta.'));
  }

  async function arquivoMudou(path, sig) {
    const info = sourceArea()?.info(path);
    if (!info) return;
    // Uma gravação desta tela muda o arquivo, mas a revisão da aba acompanha: só é externa quando as revisões diferem.
    let disco;
    try { disco = await api(`/api/file?path=${encodeURIComponent(path)}`); } catch { return; }
    vistas.set(path, sig);
    if (disco.kind !== 'text' || disco.revision === info.revision) return;
    if (info.editing || info.dirty) { aviso(`${path} mudou no disco enquanto você edita. Ao salvar, o conflito será mostrado; nada foi sobrescrito.`, true); return; }
    if (path === selectedPath()) { await reler(path); aviso(`${path} foi alterado no disco; a tela releu o arquivo.`); }
    else sourceArea().remove(path);
  }

  async function consultar() {
    if (lendo || !ativo || document.hidden) return;
    lendo = true;
    try {
      const r = await api('/api/alteracoes');
      lista(r);
      const sigs = new Map(r.mudancas.filter((m) => m.estado !== 'removido').map((m) => [m.path, m.sig]));
      const mudou = assinatura !== null && r.assinatura !== assinatura;
      assinatura = r.assinatura;
      if (!mudou) { for (const p of sourceArea()?.openPaths() ?? []) if (!vistas.has(p)) vistas.set(p, sigs.get(p) ?? 'base'); return; }
      atualizarArvore();
      for (const p of sourceArea()?.openPaths() ?? []) {
        const atual = sigs.get(p) ?? 'base';
        if ((vistas.get(p) ?? 'base') !== atual) await arquivoMudou(p, atual); else vistas.set(p, atual);
      }
    } catch { /* sem resposta: tenta de novo no próximo ciclo */ } finally { lendo = false; }
  }

  const iniciar = () => { if (!timer) { void consultar(); timer = setInterval(() => void consultar(), INTERVALO_MS); } };
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void consultar(); });

  return {
    start() { ativo = true; iniciar(); },
    stop() { ativo = false; if (timer) { clearInterval(timer); timer = null; } },
    /** Contexto trocado: a base é de outro projeto. */
    reset() { assinatura = null; vistas = new Map(); $('alt-painel').hidden = true; },
  };
}
