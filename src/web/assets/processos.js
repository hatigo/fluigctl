/**
 * Abas por processo no topo da aba Arquivos. "Todos" é o explorador de sempre (as pastas do disco); cada processo mostra, no mesmo
 * explorador, só o diagrama e os scripts dele, para abrir e conferir um processo sem passar pelos outros. É só um jeito de olhar:
 * nada é movido, e a escolha fica salva neste navegador.
 */
export function initProcessos({ $, api, abrir, selectedPath, trocou }) {
  const CHAVE = 'fluigctl.processo-ativo';
  let processos = [], ativa = null;

  const el = (tag, classe, texto) => { const e = document.createElement(tag); if (classe) e.className = classe; if (texto !== undefined) e.textContent = texto; return e; };
  const guardado = () => { try { return localStorage.getItem(CHAVE) || null; } catch { return null; } };
  const guardar = (valor) => { try { if (valor) localStorage.setItem(CHAVE, valor); else localStorage.removeItem(CHAVE); } catch { /* sem armazenamento: vale só nesta sessão */ } };

  function abas() {
    const barra = $('proc-tabs');
    barra.hidden = processos.length === 0;
    barra.replaceChildren();
    if (!processos.length) return;
    const nova = (chave, texto, dica) => {
      const b = el('button', 'proc-tab', texto);
      b.type = 'button';
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', String(ativa === chave));
      b.dataset.processo = chave ?? '';
      b.title = dica;
      b.addEventListener('click', () => { if (ativa === chave) return; ativa = chave; guardar(chave); abas(); trocou(); });
      barra.appendChild(b);
    };
    nova(null, 'Todos', 'Todas as pastas e arquivos do projeto');
    for (const p of processos) nova(p.chave, p.chave, `${p.nome ? `${p.nome} · ` : ''}${p.arquivos.length} arquivo(s)${p.temDiagrama ? '' : ' · sem diagrama'}`);
  }

  async function carregar() {
    try { processos = (await api('/api/processos')).processos; } catch { processos = []; }
    if (ativa === null) ativa = guardado();
    if (ativa !== null && !processos.some((p) => p.chave === ativa)) ativa = null;
    abas();
  }

  /** Preenche a lista do explorador com os arquivos do processo ativo. */
  function listar(lista) {
    const p = processos.find((x) => x.chave === ativa);
    lista.replaceChildren();
    if (!p) return;
    const titulo = el('li', 'proc-resumo');
    titulo.append(el('strong', '', p.id), el('span', 'file-path', p.nome ? ` ${p.nome}` : ''));
    lista.appendChild(titulo);
    let grupo = null;
    for (const a of p.arquivos) {
      if (grupo !== a.tipo) { grupo = a.tipo; lista.appendChild(el('li', 'proc-grupo', a.tipo === 'diagrama' ? 'Diagrama' : 'Scripts')); }
      const item = el('li'), b = el('button', 'file-button');
      b.type = 'button';
      b.title = a.path;
      b.dataset.file = a.path;
      b.dataset.diagram = String(a.tipo === 'diagrama');
      b.setAttribute('aria-current', String(selectedPath() === a.path));
      b.append(el('span', 'file-icon', a.tipo === 'diagrama' ? '◇' : '·'), el('span', 'file-label', a.tipo === 'diagrama' ? a.nome : `${a.nome}.js`));
      b.addEventListener('click', () => abrir(a.path));
      item.appendChild(b);
      lista.appendChild(item);
    }
    if (!p.temDiagrama) lista.appendChild(el('li', 'proc-aviso', 'Há scripts deste processo, mas não o diagrama em workflow/diagrams/.'));
  }

  return { carregar, listar, ativo: () => ativa !== null && processos.some((p) => p.chave === ativa) };
}
