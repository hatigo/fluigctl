/**
 * Common Operations surface: presentation of the last receipt retained in
 * memory by each domain plus an on-demand, read-only durable history. It owns
 * no domain state, never polls, and delegates "Ver resultado" to the caller. The
 * caller remains responsible for receipt lifecycle and for restoring the work
 * that was visible before navigation.
 */
const DOMAIN_LABELS = {
  import: 'Importação de dataset',
  export: 'Exportação de dataset',
  rm: 'RM · sentença SQL',
  artifact: 'Publicação',
};

// Truthful vocabulary shared by the three domains. "prepared" is a preparation
// without a confirmed dispatch, never an in-flight write.
const STATES = {
  preparing: { label: 'Preparação', detail: 'Revisão preparada; o envio ainda não foi despachado.', pending: false },
  prepared: { label: 'Preparação sem confirmação', detail: 'Pendente: preparação retida sem confirmação de despacho. Consulte o resultado no domínio.', pending: true },
  executing: { label: 'Em andamento', detail: 'Pendente: operação despachada; aguardando confirmação do domínio.', pending: true },
  verified: { label: 'Conferido', detail: 'Resultado conferido pelo domínio.', pending: false },
  accepted: { label: 'Aceito pelo servidor', detail: 'WAR aceito; a instalação acontece em segundo plano no Fluig. Confira a aplicação no servidor.', pending: false },
  failed: { label: 'Não enviado', detail: 'Falhou antes do efeito conhecido. Confira o domínio antes de preparar outra vez.', pending: false },
  uncertain: { label: 'Resultado incerto', detail: 'Pendente e incerto: o efeito pode ter ocorrido. Não reenvie; confira o destino original.', pending: true, uncertain: true },
  unknown: { label: 'Sem confirmação', detail: 'Pendente: resultado não consultado ou indisponível nesta sessão. Use o recibo do domínio.', pending: true },
};

function stateInfo(state) {
  return STATES[state] || { label: 'Estado indisponível', detail: 'O domínio não informou um estado reconhecido para este recibo.', pending: true };
}

function targetText(target) {
  if (!target) return 'Alvo original indisponível nesta sessão.';
  const parts = [];
  if (target.from) parts.push(target.from);
  if (target.to) parts.push(`→ ${target.to}`);
  return parts.length ? parts.join(' ') : 'Alvo original indisponível nesta sessão.';
}

export function initOperations({ snapshot, openReceipt, history } = {}) {
  const $ = (id) => document.getElementById(id);
  const panel = $('operations-panel');
  const opener = $('operations-open');
  const list = $('operations-list');
  const empty = $('operations-empty');
  const count = $('operations-count');
  const indicator = $('operations-indicator');
  const summary = $('operations-summary');
  const heading = $('operations-heading');
  const closeButton = $('operations-close');
  const historyList = $('operations-history-list');
  const historyEmpty = $('operations-history-empty');
  const historyStatus = $('operations-history-status');
  const historyLoad = $('operations-history-load');
  let open = false, historyRequest = 0, historyLoaded = false;

  function rowsSnapshot() {
    let rows = [];
    try { rows = snapshot?.() || []; } catch { /* A snapshot failure must not break navigation. */ }
    // One retained receipt per domain; ignore malformed entries instead of
    // inventing a state or a target.
    return rows.filter((row) => row && DOMAIN_LABELS[row.domain]);
  }

  function historyState(state, domain) {
    if (state === 'verified' && /WCM/.test(domain || '')) return ['Aceito pelo servidor', 'info'];
    return state === 'verified' ? ['Conferido', 'info'] : state === 'accepted' ? ['Aceito pelo servidor', 'info'] : state === 'failed' ? ['Não enviado', 'info'] : state === 'uncertain' ? ['Resultado incerto', 'warning'] : [state || 'Estado indisponível', 'info'];
  }
  function renderHistory(entries) {
    historyList.replaceChildren();
    for (const entry of entries) {
      if (!entry || typeof entry.domain !== 'string') continue;
      const item = document.createElement('li');
      item.className = 'operations-history-item';
      const title = document.createElement('h4');
      title.textContent = `${entry.domain}${entry.id ? ` · ${entry.id}` : ''}`;
      const state = document.createElement('p');
      const [label, tone] = historyState(entry.state, entry.domain);
      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.dataset.tone = tone;
      badge.textContent = label;
      state.append(badge, document.createTextNode(entry.action || 'publicar'));
      const message = document.createElement('p');
      message.textContent = entry.message || 'Sem mensagem registrada.';
      const target = document.createElement('p');
      target.textContent = [entry.project, entry.path, entry.target].filter(Boolean).join(' · ') || 'Alvo não registrado.';
      const at = document.createElement('p');
      const date = new Date(entry.at);
      at.textContent = Number.isNaN(date.getTime()) ? String(entry.at || '') : date.toLocaleString();
      item.append(title, state, message, target, at);
      historyList.append(item);
    }
    historyEmpty.hidden = historyList.children.length > 0;
  }
  async function loadHistory() {
    if (!history) return;
    const request = ++historyRequest;
    historyStatus.textContent = 'Carregando histórico local…';
    historyStatus.dataset.tone = 'busy';
    try {
      const entries = await history();
      if (request !== historyRequest || !open) return;
      renderHistory(Array.isArray(entries) ? entries : []);
      historyLoaded = true;
      if (historyLoad) historyLoad.hidden = true;
      historyStatus.textContent = '';
    } catch (error) {
      if (request !== historyRequest || !open) return;
      historyStatus.textContent = error?.message || 'Não foi possível ler o histórico local.';
      historyStatus.dataset.tone = 'error';
    }
  }
  function render() {
    const rows = rowsSnapshot();
    const active = panel.contains(document.activeElement) ? document.activeElement.id : '';
    list.replaceChildren();
    let pending = 0, uncertain = 0;
    for (const row of rows) {
      const info = stateInfo(row.state);
      if (info.pending) pending++;
      if (info.uncertain) uncertain++;
      const item = document.createElement('li');
      item.className = 'operations-item';
      const body = document.createElement('div');
      body.className = 'operations-item-body';
      const eyebrow = document.createElement('span');
      eyebrow.className = 'eyebrow';
      eyebrow.textContent = DOMAIN_LABELS[row.domain];
      const title = document.createElement('h3');
      title.textContent = row.artifact ? `${DOMAIN_LABELS[row.domain]} · ${row.artifact}` : DOMAIN_LABELS[row.domain];
      const target = document.createElement('p');
      target.className = 'operations-target';
      target.textContent = targetText(row.target);
      const state = document.createElement('p');
      state.className = 'operations-state';
      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.dataset.tone = info.uncertain || info.pending ? 'warning' : row.state === 'verified' ? 'info' : 'info';
      badge.textContent = info.label;
      const detail = document.createElement('span');
      detail.textContent = info.detail;
      state.append(badge, detail);
      const identity = document.createElement('p');
      identity.className = 'operations-identity';
      identity.textContent = row.operation ? `Operação ${row.operation}` : 'Identidade da operação indisponível nesta sessão.';
      body.append(eyebrow, title, target, state, identity);
      const action = document.createElement('button');
      action.type = 'button';
      action.className = 'button-small operations-action';
      // Existing test-facing IDs are kept on the real row actions. They live
      // inside this panel and are only reachable after it is explicitly opened.
      action.id = `${row.domain}-receipt-open`;
      action.textContent = 'Ver resultado';
      action.addEventListener('click', () => {
        const accepted = openReceipt?.(row.domain);
        if (accepted === false) return;
        setOpen(false, { restoreFocus: false });
      });
      item.append(body, action);
      list.appendChild(item);
    }
    const total = rows.length;
    count.textContent = String(total);
    indicator.textContent = total === 0 ? 'Nenhum resultado retido' : uncertain > 0 ? `${uncertain} incerto(s)` : pending > 0 ? `${pending} pendente(s)` : 'Sem pendências';
    summary.textContent = total === 0
      ? 'Nenhum recibo retido nesta sessão.'
      : `${total} recibo(s) retido(s) nesta sessão · ${pending} pendente(s)${uncertain > 0 ? ` · ${uncertain} incerto(s)` : ''}`;
    empty.hidden = total > 0;
    opener.setAttribute('aria-label', total === 0
      ? 'Operações: nenhum resultado retido'
      : `Operações: ${total} resultado(s) retido(s), ${pending} pendente(s)${uncertain > 0 ? `, ${uncertain} incerto(s)` : ''}`);
    if (active) $(active)?.focus({ preventScroll: true });
  }

  function setOpen(next, options = {}) {
    if (next === open) {
      if (next) render();
      return;
    }
    open = next;
    panel.hidden = !open;
    opener.setAttribute('aria-expanded', String(open));
    if (open) {
      render();
      heading.focus({ preventScroll: true });
    } else { ++historyRequest; }
    if (!open && options.restoreFocus !== false && panel.contains(document.activeElement)) {
      opener.focus({ preventScroll: true });
    }
  }

  opener?.addEventListener('click', () => setOpen(!open));
  historyLoad?.addEventListener('click', () => { if (!historyLoaded) void loadHistory(); });
  closeButton?.addEventListener('click', () => setOpen(false));
  panel?.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !open) return;
    // A nested modal owns its own Escape handling; never close the drawer behind it.
    if ($('confirmation-dialog')?.open) return;
    event.preventDefault();
    setOpen(false);
  });

  render();
  return {
    update: render,
    open: () => setOpen(true),
    close: (options = {}) => setOpen(false, options),
    isOpen: () => open,
  };
}
