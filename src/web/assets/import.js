import { lineDiff } from '/diff.js';

/** Contextual local import, never a remote publication or dataset execution. */
export function initDatasetImport({ $, api, askConfirmation, workspace, session, ready, changed, imported, showTask, leaveTask, onReceiptClose }) {
  let busy = false, unresolved = false, locked = false, generation = 0, catalog = null, plan = null, operation = null, rows = [], page = 0, lastReceipt = null, returnTo = 'file', statusUnknown = false;
  const key = 'fluigctl-import-operation';
  const message = (text, tone = 'info') => { $('import-status').textContent = text; $('import-status').dataset.tone = tone; };
  const scope = () => ({ generation, context: workspace()?.revision });
  const current = (value) => value.generation === generation && value.context === workspace()?.revision;
  function remember(value) {
    try { if (value) sessionStorage.setItem(key, JSON.stringify({ session, operation: value })); else sessionStorage.removeItem(key); } catch { /* No durable journal or replay. */ }
  }
  function update() {
    const blocked = busy || unresolved || !ready();
    $('import-open').disabled = blocked;
    $('import-close').textContent = returnTo === 'comparison' ? 'Voltar à comparação' : 'Voltar ao arquivo';
    $('import-list').disabled = blocked || locked || !workspace()?.server;
    $('import-execute').disabled = blocked || locked || !plan;
    $('import-close').disabled = busy || unresolved;
    $('import-recover').disabled = busy;
    $('dataset-import').setAttribute('aria-busy', String(busy));
    for (const button of $('import-results').querySelectorAll('button')) button.disabled = blocked || locked || button.dataset.safe !== 'true';
  }
  function activity(value) { busy = value; update(); changed(); }
  function discard() {
    const old = plan; plan = null;
    if (old?.operation) void api('/api/imports/dataset/discard', { method: 'POST', body: { operation: old.operation } }).catch(() => {});
    $('import-review').hidden = true; $('import-execute').hidden = true;
    $('import-local').textContent = ''; $('import-remote').textContent = ''; $('import-lines').replaceChildren(); rows = [];
  }
  function invalidate() {
    ++generation; catalog = null; discard(); $('import-results').replaceChildren(); $('import-count').textContent = '';
    busy = false; update();
  }
  function destination() {
    const w = workspace(), server = w?.servers.find(s => s.name === w.server);
    // Initial guidance follows the header: with a connection chosen, the next step is to query it.
    if (!catalog && !busy && !$('import-status').dataset.tone?.match(/busy|error/)) message(server ? `Consulte os datasets de ${server.name}.` : 'Escolha o servidor Fluig no cabeçalho e consulte os datasets.');
    $('import-destination').textContent = w ? `${w.project.path} ← ${server ? `${server.name} · ${server.url} · ${server.username}` : 'Selecione o servidor Fluig no cabeçalho'}` : '';
  }
  function renderResults() {
    const filter = $('import-filter').value.toLowerCase(), all = (catalog?.items || []).filter(item => item.id.toLowerCase().includes(filter));
    $('import-results').replaceChildren();
    $('import-count').textContent = all.length > 100 ? `${all.length} resultado(s) · mostrando os 100 primeiros; refine a busca` : `${all.length} resultado(s)`;
    for (const item of all.slice(0, 100)) {
      const li = document.createElement('li'), button = document.createElement('button');
      button.type = 'button'; button.textContent = item.id + (item.importable ? '' : ' · identificador incompatível');
      button.dataset.safe = String(item.importable); button.dataset.id = item.id;
      button.addEventListener('click', () => void prepare(item.id)); li.appendChild(button); $('import-results').appendChild(li);
    }
    update();
  }
  async function list() {
    if (busy || unresolved || locked || !ready() || !workspace()?.server) return;
    invalidate(); const captured = scope(); activity(true); message('Consultando datasets CUSTOM…', 'busy');
    try {
      const result = await api('/api/imports/dataset/list', { method: 'POST', body: {}, timeout: 25000 });
      if (!current(captured)) return;
      catalog = result; renderResults(); message('Escolha um dataset para preparar a importação. Nada foi gravado.');
    } catch (error) { if (current(captured)) message(error.message, 'error'); }
    finally { if (current(captured)) activity(false); }
  }
  function renderPage() {
    $('import-lines').replaceChildren();
    for (const row of rows.slice(page * 200, (page + 1) * 200)) {
      const line = document.createElement('div'); line.className = `diff-line diff-${row.kind}`;
      for (const [name, text] of [['diff-number', row.oldLine ?? ''], ['diff-number', row.newLine ?? ''], ['diff-sign', { equal: ' ', delete: '−', insert: '+' }[row.kind]], ['diff-text', row.text]]) {
        const span = document.createElement('span'); span.className = name; span.textContent = String(text); line.appendChild(span);
      }
      $('import-lines').appendChild(line);
    }
    $('import-page').textContent = `${page + 1} / ${Math.max(1, Math.ceil(rows.length / 200))}`;
    $('import-previous').disabled = page === 0; $('import-next').disabled = (page + 1) * 200 >= rows.length;
  }
  async function prepare(id) {
    if (busy || unresolved || locked || !ready() || !catalog) return;
    discard(); const captured = scope(), snapshot = catalog; activity(true); message(`Preparando ${id}…`, 'busy');
    try {
      const result = await api('/api/imports/dataset/prepare', { method: 'POST', body: { catalog: snapshot.catalog, id }, timeout: 25000 });
      if (!current(captured) || catalog !== snapshot) {
        if (result.operation) void api('/api/imports/dataset/discard', { method: 'POST', body: { operation: result.operation } }).catch(() => {});
        return;
      }
      plan = { ...result, scope: captured };
      renderReview();
    } catch (error) { if (current(captured)) message(error.message, 'error'); }
    finally { if (current(captured)) activity(false); }
  }
  /** Presentation of the reviewed plan. It never reads the network or writes. */
  function renderReview() {
    if (!plan) return false;
    // A review represents one still-valid preparation. Context/generation
    // changes and TTL expiration are authoritative even while a receipt detour
    // was on screen, so an expired review is discarded instead of resurrected.
    if (!current(plan.scope) || Date.now() >= plan.expiresAt) {
      const expired = Date.now() >= plan.expiresAt;
      discard();
      message(expired ? 'A preparação expirou. Selecione o dataset novamente.' : 'O contexto mudou. Selecione o dataset novamente.', 'error');
      update();
      return false;
    }
    const result = plan;
    $('import-receipt').hidden = true;
    $('import-review').hidden = false;
    $('import-target').textContent = `${result.project} / ${result.path} ← ${result.server.name} · ${result.server.url} · ${result.server.username}`;
    $('import-action').textContent = result.action === 'equal' ? 'Código idêntico · nada a importar' : result.action === 'create' ? 'Criar arquivo local' : 'Sobrescrever arquivo local · backup privado antes da escrita';
    $('import-expiry').textContent = `Preparação válida até ${new Date(result.expiresAt).toLocaleString()}. A confirmação aplica somente o conteúdo revisado.`;
    $('import-local').textContent = result.local ?? 'Arquivo local ainda não existe.'; $('import-remote').textContent = result.remote;
    const diff = lineDiff(result.local ?? '', result.remote); rows = diff.rows; page = 0;
    $('import-diff-summary').textContent = diff.limited ? 'Diff indisponível acima do limite de 20.000 linhas. Confira os textos completos.' : `−${diff.removed} / +${diff.added} linhas · Local → Remoto`;
    renderPage();
    $('import-execute').textContent = result.action === 'overwrite' ? 'Sobrescrever arquivo…' : 'Importar arquivo…';
    $('import-execute').hidden = result.action === 'equal';
    message('Revise o destino e o conteúdo. Só a confirmação grava no projeto; nada é publicado ou executado no Fluig.');
    return true;
  }
  function currentReceipt() {
    if (!lastReceipt) return null;
    // A newer operation identity must never inherit the previous target/state.
    if (operation && lastReceipt.operation !== operation) return null;
    return lastReceipt;
  }
  function hasRetainedReceipt() { return !!lastReceipt || (!!operation && (unresolved || locked)); }
  /** Read-only receipt presentation; lifecycle state belongs to receipt()/recover(). */
  function renderReceipt(result) {
    const terminal = ['verified', 'failed', 'uncertain'].includes(result.state);
    $('import-review').hidden = true;
    $('import-execute').hidden = true;
    $('dataset-import').hidden = false; $('import-receipt').hidden = false;
    $('import-receipt').dataset.state = result.state;
    $('import-receipt-target').textContent = result.server
      ? `${result.project} / ${result.path} ← ${result.server.name} · ${result.server.url}`
      : 'Alvo original indisponível nesta sessão.';
    $('import-receipt-message').textContent = result.message;
    $('import-backup').textContent = result.backup ? `Backup local anterior: ${result.backup}` : '';
    $('import-backup').hidden = !result.backup;
    $('import-recover').hidden = terminal;
    message(result.message, result.state === 'verified' ? 'success' : terminal ? 'error' : 'busy');
    update();
  }
  function renderUnknownReceipt(requested, text) {
    // Only metadata from this exact operation may be reused. The currently
    // selected Fluig connection is never borrowed as the original target.
    const known = lastReceipt?.operation === requested ? lastReceipt : null;
    $('import-review').hidden = true;
    $('import-execute').hidden = true;
    $('dataset-import').hidden = false; $('import-receipt').hidden = false;
    $('import-receipt').dataset.state = 'unknown';
    $('import-receipt-target').textContent = known?.server
      ? `${known.project} / ${known.path} ← ${known.server.name} · ${known.server.url}`
      : 'Alvo original indisponível: os dados desta importação não foram recuperados nesta sessão.';
    $('import-receipt-message').textContent = text;
    $('import-backup').textContent = known?.backup ? `Backup local anterior: ${known.backup}` : '';
    $('import-backup').hidden = !known?.backup;
    $('import-recover').hidden = false;
    message(text, 'error');
    update();
  }
  function receipt(result) {
    statusUnknown = false;
    lastReceipt = result;
    unresolved = !['verified', 'failed', 'uncertain'].includes(result.state); locked ||= result.state === 'uncertain';
    discard();
    renderReceipt(result);
    remember(unresolved || locked ? operation : null);
  }
  async function recover() {
    if (!operation || busy) return;
    showTask?.('import', { returnTo }); $('dataset-import').hidden = false;
    activity(true);
    let result;
    try { result = await api(`/api/imports/dataset/status?operation=${encodeURIComponent(operation)}`); receipt(result); }
    catch (error) {
      unresolved = true; statusUnknown = true; remember(operation);
      renderUnknownReceipt(operation, `${error.message} Confira o arquivo local; não repita a importação.`);
    }
    finally { activity(false); }
    if (result?.state === 'verified') await imported(result.path);
  }
  async function execute() {
    const reviewed = plan;
    if (!reviewed || busy || unresolved || locked || !ready() || !current(reviewed.scope)) return;
    const allow = await askConfirmation({ title: reviewed.action === 'overwrite' ? 'Sobrescrever arquivo local?' : 'Importar dataset para o projeto?', message: reviewed.action === 'overwrite' ? 'O arquivo local será substituído pelo conteúdo remoto revisado. Uma cópia privada da versão local será guardada. Nada será publicado ou executado no Fluig.' : 'O conteúdo remoto revisado será criado no destino local abaixo. Nada será publicado ou executado no Fluig.', details: [['Projeto', reviewed.project], ['Arquivo', reviewed.path], ['Dataset', reviewed.id], ['Servidor de origem', reviewed.server.name], ['URL', reviewed.server.url], ['Usuário', reviewed.server.username]], accept: reviewed.action === 'overwrite' ? 'Sobrescrever arquivo' : 'Importar arquivo', danger: reviewed.action === 'overwrite' });
    if (!allow || plan !== reviewed || busy || unresolved || locked || !ready() || !current(reviewed.scope)) return;
    if (Date.now() >= reviewed.expiresAt) { discard(); message('Preparação expirada. Selecione o dataset novamente.', 'error'); return; }
    operation = reviewed.operation; plan = null; unresolved = true; remember(operation);
    receipt({ ...reviewed, state: 'executing', message: 'Aplicando o conteúdo revisado no projeto local…' }); activity(true);
    let result;
    try {
      result = await api('/api/imports/dataset/execute', { method: 'POST', body: { operation } }); receipt(result);
    } catch { /* Recovery never retries execution. */ }
    finally { activity(false); }
    if (unresolved) await recover();
    else if (result?.state === 'verified') await imported(result.path);
  }
  async function open(id, options = {}) {
    if (busy || unresolved || locked || !ready()) return false;
    returnTo = options.returnTo === 'comparison' ? 'comparison' : 'file';
    showTask?.('import', { returnTo }); $('dataset-import').hidden = false;
    destination(); update();
    if (!workspace()?.server) { message('Selecione uma Conexão Fluig no cabeçalho. O workbench local continua disponível.', 'error'); return false; }
    const context = workspace()?.revision, server = workspace()?.server;
    await list();
    if (workspace()?.revision !== context || workspace()?.server !== server || !catalog) return false;
    if (!(catalog.items || []).some((item) => item.id === id && item.importable)) {
      message(`O dataset ${id} não está disponível como CUSTOM nesta conexão. Nenhuma preparação foi criada.`, 'error');
      return false;
    }
    await prepare(id);
    return !!plan;
  }
  /** Presentation-only navigation to the retained receipt; never discards a plan. */
  function presentReceipt() {
    if (!hasRetainedReceipt()) return false;
    const retained = currentReceipt();
    if (statusUnknown) renderUnknownReceipt(operation, 'Resultado ainda não consultado. Use Consultar resultado; não repita a importação.');
    else if (retained) renderReceipt(retained);
    else renderUnknownReceipt(operation, 'Resultado ainda não consultado. Use Consultar resultado; não repita a importação.');
    showTask?.('import');
    $('dataset-import').hidden = false;
    return true;
  }
  function showReceipt() {
    if (!hasRetainedReceipt()) return null;
    const previousPlan = plan;
    if (!presentReceipt()) return null;
    return () => {
      if (plan && plan === previousPlan) return renderReview();
      if (!plan && !previousPlan) { destination(); update(); return true; }
      return false;
    };
  }
  $('import-open').addEventListener('click', () => {
    if (busy || unresolved || !ready()) return;
    returnTo = 'file';
    showTask?.('import', { returnTo }); $('dataset-import').hidden = false; destination(); update(); $('import-list').focus();
  });
  $('import-close').addEventListener('click', () => {
    if (busy || unresolved) return;
    // When the receipt was opened from Operações, restore the exact prior task
    // and area instead of discarding the plan or navigating to the file.
    if (onReceiptClose?.()) return;
    invalidate();
    $('dataset-import').hidden = true;
    leaveTask?.();
  });
  $('import-list').addEventListener('click', () => void list());
  $('import-filter').addEventListener('input', renderResults);
  $('import-execute').addEventListener('click', () => void execute()); $('import-recover').addEventListener('click', () => void recover());
  $('import-previous').addEventListener('click', () => { if (page) { page--; renderPage(); } });
  $('import-next').addEventListener('click', () => { if ((page + 1) * 200 < rows.length) { page++; renderPage(); } });
  return {
    update,
    open,
    showReceipt,
    /** Re-present an already retained receipt without replacing its restore handle. */
    revealReceipt: presentReceipt,
    hasReceipt: hasRetainedReceipt,
    operationsSnapshot() {
      if (!hasRetainedReceipt()) return null;
      const retained = currentReceipt();
      return {
        domain: 'import',
        state: statusUnknown ? 'unknown' : retained?.state || 'unknown',
        operation: operation || retained?.operation || null,
        artifact: retained?.id || null,
        target: retained?.server ? {
          from: `Fluig / ${retained.server.name} · ${retained.server.url}`,
          to: `${retained.project} / ${retained.path}`,
        } : null,
      };
    },
    blocks: () => busy || unresolved,
    contextChanged() { invalidate(); destination(); changed(); },
    fileChanged() { if (!busy && !unresolved) invalidate(); },
    async restore() {
      try { const value = JSON.parse(sessionStorage.getItem(key) || 'null'); if (value?.session === session && /^[a-f0-9]{32}$/.test(value.operation)) operation = value.operation; else if (value) sessionStorage.removeItem(key); } catch { /* No replay. */ }
      if (operation) { unresolved = true; await recover(); }
    },
  };
}
