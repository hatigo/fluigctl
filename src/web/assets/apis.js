/**
 * Aba "APIs": chamar à mão os endpoints do Fluig, como num cliente de requisições. A conexão é a do Contexto; a sessão e a senha ficam no
 * servidor local (esta tela nunca as vê). À esquerda, o mapa de endpoints que o fluigctl conhece; à direita, a requisição (método, caminho,
 * parâmetros, cabeçalhos, corpo) e a resposta. Ler é livre e escrever fora de produção também; em produção só o terminal escreve. Tudo vai ao DOM
 * por textContent. O histórico de chamadas (sem corpo e sem cabeçalhos) fica só neste navegador.
 */
export function initApis({ $: $global, api, conexao, prefixo = 'apis', rota = '/api/apis', servidores = () => api('/api/servers'), comandoCli = true, opcaoCli = 'server', rotuloConexao = 'Conexão Fluig' }) {
  const P = prefixo;
  const $ = (id) => $global(id.replace(/^apis-/, `${P}-`));
  const sel = (seletor) => seletor.replace(/#apis-/g, `#${P}-`);
  const HISTORICO = `fluigctl.${P}.historico`;
  const MAX_HISTORICO = 25, MAX_EXIBIDO = 400_000;
  let entradas = null, catalogoDeServidores = null, ocupado = false, ultima = null, abaDaResposta = 'corpo';

  const el = (tag, classe, texto) => { const e = document.createElement(tag); if (classe) e.className = classe; if (texto !== undefined) e.textContent = texto; return e; };
  const aviso = (texto) => { const b = el('span', 'badge', texto); b.dataset.tone = 'warning'; return b; };
  const status = (texto, tom = 'info') => { $('apis-status').textContent = texto; $('apis-status').dataset.tone = tom; };
  const servidor = () => conexao() || '';
  const infoDoServidor = () => catalogoDeServidores?.servers.find((s) => s.name === servidor());
  const SO_LEITURA = new Set(['GET', 'HEAD', 'OPTIONS']);

  const regexDoCaminho = (caminho) => new RegExp(`^${caminho.split(/\{[^}]+\}/).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^/]+')}/?$`);
  /** O mesmo critério do servidor (que é quem decide de verdade): casa com o mapa, senão vale o método. */
  function efeitoPrevisto(metodo, caminho) {
    const sem = caminho.split(/[?#]/, 1)[0];
    const e = (entradas || []).find((x) => x.metodo === metodo && regexDoCaminho(x.caminho).test(sem));
    return e ? e.efeito : SO_LEITURA.has(metodo) ? 'leitura' : 'escrita';
  }

  // --- linhas de chave/valor (parâmetros e cabeçalhos)
  function linhaKV(lista, chave = '', valor = '', ligada = true) {
    const li = el('li', 'apis-kv');
    const marca = el('input'); marca.type = 'checkbox'; marca.checked = ligada; marca.setAttribute('aria-label', 'Enviar esta linha');
    const k = el('input'); k.type = 'text'; k.value = chave; k.placeholder = 'nome'; k.setAttribute('aria-label', 'Nome'); k.spellcheck = false; k.autocomplete = 'off';
    const v = el('input'); v.type = 'text'; v.value = valor; v.placeholder = 'valor'; v.setAttribute('aria-label', 'Valor'); v.spellcheck = false; v.autocomplete = 'off';
    const x = el('button', 'button-small', '×'); x.type = 'button'; x.setAttribute('aria-label', 'Remover a linha');
    x.addEventListener('click', () => { li.remove(); if (!lista.children.length) lista.append(linhaKV(lista)); });
    li.append(marca, k, v, x);
    return li;
  }
  function preencher(lista, pares) {
    lista.replaceChildren(...pares.map(([k, v]) => linhaKV(lista, k, v)), linhaKV(lista));
  }
  const ler = (lista) => [...lista.children].map((li) => { const [m, k, v] = li.querySelectorAll('input'); return { ligada: m.checked, k: k.value.trim(), v: v.value }; }).filter((p) => p.ligada && p.k !== '').map((p) => [p.k, p.v]);

  // --- mapa de endpoints
  function desenharMapa() {
    const filtro = $('apis-filtro').value.trim().toLowerCase(), lista = $('apis-mapa');
    lista.replaceChildren();
    const grupos = new Map();
    for (const e of entradas || []) {
      if (filtro && !`${e.nome} ${e.caminho} ${e.grupo} ${e.metodo}`.toLowerCase().includes(filtro)) continue;
      if (!grupos.has(e.grupo)) grupos.set(e.grupo, []);
      grupos.get(e.grupo).push(e);
    }
    for (const [grupo, itens] of grupos) {
      const h = el('li', 'apis-grupo', grupo); h.setAttribute('role', 'presentation');
      lista.append(h);
      for (const e of itens) {
        const li = el('li'), b = el('button', 'apis-item'); b.type = 'button'; b.dataset.id = e.id;
        const m = el('span', 'apis-metodo', e.metodo); m.dataset.metodo = e.metodo;
        const corpo = el('span', 'apis-item-texto'); corpo.append(el('strong', '', e.nome), el('code', '', e.caminho));
        b.append(m, corpo);
        if (e.efeito === 'escrita') { const w = el('span', 'badge', 'escreve'); w.dataset.tone = 'warning'; b.append(w); }
        b.addEventListener('click', () => escolher(e));
        li.append(b); lista.append(li);
      }
    }
    $('apis-vazio').hidden = grupos.size > 0;
  }

  function abaDoEditor(nome) {
    for (const o of document.querySelectorAll(sel('#apis-editor-abas button[data-aba]'))) { const on = o.dataset.aba === nome; o.setAttribute('aria-selected', String(on)); $(`apis-aba-${o.dataset.aba}`).hidden = !on; }
  }

  function escolher(e) {
    $('apis-metodo').value = e.metodo;
    $('apis-caminho').value = e.caminho;
    preencher($('apis-query'), (e.query || []).map((q) => [q.nome, q.exemplo ?? '']));
    preencher($('apis-cabecalhos'), []);
    $('apis-corpo').value = e.corpo || '';
    abaDoEditor(e.corpo ? 'corpo' : 'query');
    const nota = $('apis-entrada');
    nota.hidden = false;
    nota.replaceChildren(el('strong', '', e.nome), document.createTextNode(` — ${e.descricao} `), el('em', '', e.fonte === 'fluigctl' ? 'Usado pelo fluigctl.' : e.fonte === 'testado' ? 'Conferido por leitura contra um servidor real.' : 'Da documentação: confira a resposta na sua versão.'));
    if (e.aviso) nota.append(document.createTextNode(` ${e.aviso}`));
    for (const b of $('apis-mapa').querySelectorAll('.apis-item')) b.setAttribute('aria-current', String(b.dataset.id === e.id));
    atualizarEfeito();
    $('apis-caminho').focus();
  }

  function atualizarEfeito() {
    const metodo = $('apis-metodo').value, caminho = $('apis-caminho').value.trim();
    const escreve = efeitoPrevisto(metodo, caminho) === 'escrita', s = infoDoServidor();
    const marca = $('apis-efeito');
    marca.textContent = escreve ? (s?.prod ? 'Escreve · produção: só pelo terminal' : 'Escreve no servidor') : 'Só lê';
    marca.dataset.tone = escreve ? 'warning' : 'good';
    $('apis-servidor').textContent = s ? `${s.name} · ${s.url}${s.prod ? ' · PRODUÇÃO' : ''}` : `Escolha uma ${rotuloConexao} no Contexto`;
    $('apis-servidor').dataset.tone = s?.prod ? 'warning' : 'info';
    $('apis-enviar').disabled = ocupado || !s;
  }

  // --- a chamada
  function montarCorpoDaChamada() {
    const caminho = $('apis-caminho').value.trim();
    const falta = caminho.match(/\{[^}]+\}/);
    if (falta) throw new Error(`Preencha ${falta[0]} no caminho antes de enviar.`);
    const cabecalhos = {};
    for (const [k, v] of ler($('apis-cabecalhos'))) cabecalhos[k] = v;
    const texto = $('apis-corpo').value;
    return { metodo: $('apis-metodo').value, caminho, query: ler($('apis-query')), cabecalhos, ...(texto.trim() !== '' ? { corpo: texto } : {}) };
  }

  async function enviar() {
    if (ocupado) return;
    const s = infoDoServidor();
    if (!s) { status(`Escolha uma ${rotuloConexao} no Contexto.`, 'error'); return; }
    let chamada;
    try { chamada = montarCorpoDaChamada(); } catch (erro) { status(erro.message, 'error'); return; }
    ocupado = true; atualizarEfeito(); status('Enviando…', 'busy');
    try {
      const r = await api(`${rota}/chamar`, { method: 'POST', body: { server: s.name, revision: catalogoDeServidores.revision, ...chamada }, timeout: 70000 });
      if (r.blocked) {
        status(r.message, 'error');
        mostrarBloqueio(r);
        return;
      }
      ultima = { ...r, servidor: s.name, enviada: chamada };
      mostrarResposta();
      const ok = r.resposta.status < 400;
      status(`HTTP ${r.resposta.status}${r.resposta.statusTexto ? ` ${r.resposta.statusTexto}` : ''} · ${r.resposta.ms} ms`, ok ? 'success' : 'error');
      guardarNoHistorico(s.name, chamada, r.resposta.status);
    } catch (erro) {
      status(erro.message, 'error');
    } finally { ocupado = false; atualizarEfeito(); }
  }

  function mostrarBloqueio(r) {
    $('apis-resposta').hidden = false;
    $('apis-resposta-topo').replaceChildren(el('span', 'badge', 'Não enviada'));
    const pre = el('pre', 'apis-pre', r.command);
    $('apis-resposta-corpo').replaceChildren(el('p', 'directory-note', 'Em produção a escrita é do terminal, que pede a senha digitada. O comando equivalente:'), pre);
    $('apis-abas').hidden = true;
  }

  const tamanho = (b) => (b < 1024 ? `${b} B` : b < 1024 * 1024 ? `${(b / 1024).toFixed(1)} KB` : `${(b / 1024 / 1024).toFixed(1)} MB`);
  function textoDoCorpo(r) {
    if (r.binario) return `[conteúdo binário (${r.tipo}), ${tamanho(r.bytes)}: não é mostrado]`;
    let t = r.corpo;
    if (/json/i.test(r.tipo) || /^\s*[{[]/.test(t)) { try { t = JSON.stringify(JSON.parse(t), null, 2); } catch { /* texto */ } }
    return t;
  }

  function mostrarResposta() {
    const { resposta: r, requisicao: q } = ultima;
    $('apis-resposta').hidden = false; $('apis-abas').hidden = false;
    const classe = r.status < 300 ? 'good' : r.status < 400 ? 'info' : 'danger';
    const s = el('span', 'badge', `${r.status}${r.statusTexto ? ` ${r.statusTexto}` : ''}`); s.dataset.tone = classe;
    $('apis-resposta-topo').replaceChildren(s, el('span', 'badge', `${r.ms} ms`), el('span', 'badge', tamanho(r.bytes)), ...(r.tipo ? [el('span', 'badge', r.tipo.split(';')[0])] : []), ...(r.cortado ? [aviso('cortada em 2 MB')] : []));
    const corpo = $('apis-resposta-corpo');
    if (abaDaResposta === 'corpo') {
      let t = textoDoCorpo(r);
      const longa = t.length > MAX_EXIBIDO;
      if (longa) t = t.slice(0, MAX_EXIBIDO);
      corpo.replaceChildren(...(longa ? [el('p', 'directory-note', `Mostrando os primeiros ${MAX_EXIBIDO.toLocaleString('pt-BR')} caracteres. Copie ou baixe para ver tudo.`)] : []), el('pre', 'apis-pre', t === '' ? '(resposta vazia)' : t));
    } else if (abaDaResposta === 'cabecalhos') {
      const dl = el('dl', 'apis-dl');
      for (const [k, v] of Object.entries(r.cabecalhos)) dl.append(el('dt', '', k), el('dd', '', v));
      corpo.replaceChildren(dl);
    } else {
      const dl = el('dl', 'apis-dl');
      dl.append(el('dt', '', 'Chamada'), el('dd', '', `${q.metodo} ${q.url}`), el('dt', '', 'Efeito'), el('dd', '', q.efeito === 'escrita' ? 'escreve no servidor' : 'só lê'));
      for (const [k, v] of Object.entries(q.cabecalhos)) dl.append(el('dt', '', k), el('dd', '', v));
      dl.append(el('dt', '', 'Cookie'), el('dd', '', '(a sessão da conexão, que esta tela não vê)'));
      corpo.replaceChildren(dl);
    }
    for (const b of document.querySelectorAll(sel('#apis-abas button[data-aba]'))) b.setAttribute('aria-selected', String(b.dataset.aba === abaDaResposta));
  }

  // --- histórico (só neste navegador; sem corpo e sem cabeçalhos)
  const lerHistorico = () => { try { const v = JSON.parse(localStorage.getItem(HISTORICO) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };
  function guardarNoHistorico(srv, c, st) {
    const item = { servidor: srv, metodo: c.metodo, caminho: c.caminho, query: c.query, status: st, em: new Date().toISOString() };
    try { localStorage.setItem(HISTORICO, JSON.stringify([item, ...lerHistorico().filter((h) => !(h.servidor === srv && h.metodo === c.metodo && h.caminho === c.caminho && JSON.stringify(h.query) === JSON.stringify(c.query)))].slice(0, MAX_HISTORICO))); } catch { /* sem armazenamento */ }
    desenharHistorico();
  }
  function desenharHistorico() {
    const itens = lerHistorico(), lista = $('apis-historico');
    lista.replaceChildren(...itens.map((h) => {
      const li = el('li'), b = el('button', 'apis-item'); b.type = 'button';
      const m = el('span', 'apis-metodo', h.metodo); m.dataset.metodo = h.metodo;
      const t = el('span', 'apis-item-texto'); t.append(el('strong', '', `${h.caminho}${h.query?.length ? `?${h.query.map(([k, v]) => `${k}=${v}`).join('&')}` : ''}`), el('code', '', `${h.servidor} · HTTP ${h.status}`));
      b.append(m, t);
      b.addEventListener('click', () => { $('apis-metodo').value = h.metodo; $('apis-caminho').value = h.caminho; preencher($('apis-query'), h.query || []); preencher($('apis-cabecalhos'), []); $('apis-corpo').value = ''; $('apis-entrada').hidden = true; atualizarEfeito(); });
      li.append(b); return li;
    }));
    $('apis-historico-vazio').hidden = itens.length > 0;
    $('apis-historico-limpar').hidden = itens.length === 0;
  }

  function comandoEquivalente() {
    let c; try { c = montarCorpoDaChamada(); } catch (erro) { status(erro.message, 'error'); return null; }
    const aspas = (t) => `'${t.replace(/'/g, `'\\''`)}'`;
    const qs = c.query.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
    const partes = ['fluigctl api call', c.metodo, aspas(c.caminho + (qs ? (c.caminho.includes('?') ? '&' : '?') + qs : '')), `--${opcaoCli} ${servidor() || '<conexão>'}`];
    for (const [k, v] of Object.entries(c.cabecalhos)) partes.push(`--header ${aspas(`${k}: ${v}`)}`);
    if (c.corpo !== undefined) partes.push(`--body ${aspas(c.corpo)}`);
    return partes.join(' ');
  }

  async function carregar() {
    try {
      if (!entradas) entradas = (await api(`${rota}/catalogo`)).entradas;
      catalogoDeServidores = await servidores();
      desenharMapa(); atualizarEfeito();
    } catch (erro) { status(erro.message, 'error'); }
  }

  function baixar(nome, conteudo, tipo) {
    const url = URL.createObjectURL(new Blob([conteudo], { type: tipo }));
    const a = document.createElement('a'); a.href = url; a.download = nome; a.hidden = true;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  $('apis-filtro').addEventListener('input', desenharMapa);
  $('apis-metodo').addEventListener('change', atualizarEfeito);
  $('apis-caminho').addEventListener('input', atualizarEfeito);
  $('apis-caminho').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); void enviar(); } });
  $('apis-corpo').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void enviar(); } });
  $('apis-enviar').addEventListener('click', () => void enviar());
  $('apis-add-query').addEventListener('click', () => $('apis-query').append(linhaKV($('apis-query'))));
  $('apis-add-cabecalho').addEventListener('click', () => $('apis-cabecalhos').append(linhaKV($('apis-cabecalhos'))));
  $('apis-formatar').addEventListener('click', () => {
    try { $('apis-corpo').value = JSON.stringify(JSON.parse($('apis-corpo').value), null, 2); status('Corpo formatado.', 'info'); }
    catch { status('O corpo não é um JSON válido.', 'error'); }
  });
  $('apis-copiar-comando').addEventListener('click', async () => {
    const c = comandoEquivalente();
    if (c === null) return;
    try { await navigator.clipboard.writeText(c); status('Comando copiado. Cole no terminal para repetir esta chamada.', 'success'); } catch { status(c, 'info'); }
  });
  $('apis-copiar-resposta').addEventListener('click', async () => {
    if (!ultima) return;
    try { await navigator.clipboard.writeText(textoDoCorpo(ultima.resposta)); status('Resposta copiada.', 'success'); } catch { status('Não consegui copiar; use Baixar.', 'error'); }
  });
  $('apis-baixar-resposta').addEventListener('click', () => {
    if (!ultima || ultima.resposta.binario) return;
    const json = /json/i.test(ultima.resposta.tipo);
    baixar(`resposta-${new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-')}.${json ? 'json' : /xml/i.test(ultima.resposta.tipo) ? 'xml' : 'txt'}`, textoDoCorpo(ultima.resposta), 'text/plain;charset=utf-8');
  });
  $('apis-historico-limpar').addEventListener('click', () => { try { localStorage.removeItem(HISTORICO); } catch { /* nada a limpar */ } desenharHistorico(); });
  for (const b of document.querySelectorAll(sel('#apis-abas button[data-aba]'))) b.addEventListener('click', () => { abaDaResposta = b.dataset.aba; if (ultima) mostrarResposta(); });
  for (const b of document.querySelectorAll(sel('#apis-editor-abas button[data-aba]'))) b.addEventListener('click', () => abaDoEditor(b.dataset.aba));
  if (!comandoCli) $('apis-copiar-comando').hidden = true;
  preencher($('apis-query'), []); preencher($('apis-cabecalhos'), []); desenharHistorico();

  return {
    show() { void carregar(); },
    contextChanged() { atualizarEfeito(); },
  };
}
