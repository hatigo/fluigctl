import { lineDiff } from '/diff.js';
import { celula, paraCsv, paraJson } from '/tabela.js';
import { paraXlsx } from '/xlsx.js';

/** Área do RM: cadastro de servidores RM e consultas SQL (sentenças). Tudo vai ao DOM por textContent. */
export function initRm({ $, api, askConfirmation, workspace, session, onActivity, contextReady, onReceiptClose }) {
  /** Without `-- campo:` lines the campos follow the SELECT: the RM deduces them on create and on update. */
  const camposNote = (local) => (local && !/^-- campo:/m.test(local) ? 'O arquivo não declara campos: ao enviar, o RM os deduz do SELECT.' : '');
  const tone = (id, message, kind = 'info') => { $(id).textContent = message; $(id).dataset.tone = kind; };
  const clear = (el) => el.replaceChildren();
  const li = (child) => { const item = document.createElement('li'); item.appendChild(child); return item; };
  const note = (list, message) => { const p = document.createElement('p'); p.className = 'directory-note'; p.textContent = message; list.appendChild(p); };

  /* ------------------------------ Servidores RM ------------------------------ */
  let rmCatalog = null, rmMode = 'create', rmEditing = null, rmBaseline = '', rmDirty = false, rmBusy = false, rmOperation = '';
  const rmValues = () => ({ name: $('rms-name').value, url: $('rms-url').value, username: $('rms-username').value, passwordEnv: $('rms-password-env').value, prod: $('rms-prod').checked });

  function updateRmDraft() {
    rmDirty = !$('rms-form').hidden && (JSON.stringify(rmValues()) !== rmBaseline || $('rms-password').value.length > 0);
    $('rms-draft').hidden = !rmDirty;
    const name = $('rms-name').value;
    $('rms-password-env').placeholder = name ? `RM_${name.toUpperCase().replace(/-/g, '_')}_PASSWORD` : 'Padrão do nome do servidor';
    refreshRmState();
  }
  function refreshRmState() {
    $('servers-kind-rm').textContent = rmBusy ? 'Servidores RM · em andamento' : rmDirty ? 'Servidores RM · rascunho' : 'Servidores RM';
    $('rm-tab-state').textContent = featureBusy ? ' · em andamento' : unresolved ? ' · sem confirmação' : locked ? ' · resultado incerto' : plan ? ' · envio preparado' : '';
  }
  function rmActivity(operation = '') {
    rmOperation = operation; rmBusy = !!operation;
    $('rms-fields').disabled = rmBusy || featureBusy || unresolved;
    $('rms-new').disabled = rmBusy || !rmCatalog;
    $('rms-refresh').disabled = rmBusy;
    $('rms-recovery').disabled = rmBusy;
    $('rms-save').textContent = operation === 'saving' ? 'Validando e salvando…' : 'Validar e salvar';
    $('rms-test').textContent = operation === 'testing' ? 'Testando…' : 'Testar conexão';
    $('rms-save').dataset.loading = String(operation === 'saving');
    $('rms-test').dataset.loading = String(operation === 'testing');
    $('rms-form').setAttribute('aria-busy', String(rmBusy));
    for (const button of $('rms-list').querySelectorAll('button')) button.disabled = rmBusy || featureBusy || unresolved;
    activity(featureBusy);
  }
  const discardRm = async () => !rmDirty || askConfirmation({ title: 'Descartar o rascunho do RM?', message: 'Os campos não salvos deste cadastro serão perdidos. O cadastro já gravado não será alterado.', accept: 'Descartar rascunho', danger: true });
  function hideRmForm() {
    $('rms-form').reset(); $('rms-form').hidden = true; $('rms-empty').hidden = false;
    rmEditing = null; rmDirty = false; $('rms-draft').hidden = true;
    for (const button of $('rms-list').querySelectorAll('button')) button.setAttribute('aria-pressed', 'false');
    refreshRmState();
  }
  async function editRm(server) {
    if (rmBusy || unresolved || featureBusy || !(await discardRm()) || rmBusy || unresolved || featureBusy) return;
    $('rms-form').reset();
    rmMode = server ? 'edit' : 'create'; rmEditing = server?.name ?? null;
    $('rms-name').value = server?.name ?? ''; $('rms-url').value = server?.url ?? ''; $('rms-username').value = server?.username ?? '';
    $('rms-password-env').value = server?.passwordEnv ?? '';
    $('rms-name').readOnly = !!server;
    $('rms-prod').checked = !!server?.prod; $('rms-prod').disabled = !!server?.prod;
    $('rms-heading').textContent = server ? `Editar ${server.name}` : 'Novo servidor RM';
    $('rms-form').hidden = false; $('rms-empty').hidden = true; $('rms-recovery').hidden = true;
    rmBaseline = JSON.stringify(rmValues());
    updateRmDraft();
    for (const button of $('rms-list').querySelectorAll('button')) button.setAttribute('aria-pressed', String(button.dataset.server === rmEditing));
    tone('rms-status', server ? 'Edite os campos e valide antes de salvar. Senha vazia conserva a credencial atual.' : 'Preencha a URL e o usuário. O RM só será consultado após sua confirmação.');
    (server ? $('rms-heading') : $('rms-name')).focus();
  }
  function renderRms() {
    clear($('rms-list'));
    $('rms-count').textContent = String(rmCatalog.servers.length);
    for (const server of rmCatalog.servers) {
      const button = document.createElement('button');
      button.type = 'button'; button.className = 'server-card'; button.disabled = rmBusy || featureBusy || unresolved; button.dataset.server = server.name;
      button.setAttribute('aria-pressed', String(server.name === rmEditing));
      const heading = document.createElement('span'), name = document.createElement('strong'), address = document.createElement('span'), user = document.createElement('span');
      heading.className = 'server-card-heading'; name.textContent = server.name; heading.appendChild(name);
      if (server.prod) { const badge = document.createElement('span'); badge.className = 'badge'; badge.dataset.tone = 'warning'; badge.textContent = 'PRODUÇÃO'; heading.appendChild(badge); }
      address.className = 'server-address'; address.textContent = server.url;
      user.className = 'server-user'; user.textContent = `Usuário: ${server.username}`;
      button.append(heading, address, user);
      button.addEventListener('click', () => editRm(server));
      $('rms-list').appendChild(li(button));
    }
    if (!rmCatalog.servers.length) note($('rms-list'), 'Nenhum RM ainda. Use Novo servidor RM para começar.');
  }
  async function loadRms() {
    if (rmBusy || featureBusy || unresolved || !(await discardRm()) || rmBusy || featureBusy || unresolved) return;
    rmActivity('loading'); $('rms-recovery').hidden = true; tone('rms-status', 'Carregando cadastro…', 'busy');
    try {
      rmCatalog = await api('/api/rm/servers');
      hideRmForm(); renderRms();
      $('rms-empty-title').textContent = rmCatalog.servers.length ? 'Selecione um RM' : 'Seu primeiro RM';
      $('rms-empty-description').textContent = rmCatalog.servers.length ? 'Revise endereços e credenciais sem sair do seu projeto. Trocar de área preserva seus rascunhos.' : 'Use Novo servidor RM para cadastrar uma conexão. Nenhum acesso é feito ao abrir esta lista.';
      tone('rms-status', 'Cadastro carregado. Selecione um RM ou crie um novo.');
    } catch (error) { tone('rms-status', error.message, 'error'); $('rms-recovery').hidden = false; }
    finally { rmActivity(); }
  }
  async function submitRm(save) {
    if (rmBusy || featureBusy || unresolved || !rmCatalog || !$('rms-form').reportValidity()) return;
    const values = rmValues();
    if (!/^[a-z0-9][a-z0-9-]*$/.test(values.name)) { tone('rms-status', 'Nome inválido: use só minúsculas, números e hífen (ex.: exemplo-hml).', 'error'); $('rms-name').focus(); return; }
    const body = {
      revision: rmCatalog.revision, mode: rmMode, name: values.name, url: values.url, username: values.username, prod: values.prod,
      ...(values.passwordEnv ? { passwordEnv: values.passwordEnv } : {}),
      ...($('rms-password').value ? { password: $('rms-password').value } : {}),
    };
    const allow = await askConfirmation({ title: save ? 'Validar e salvar RM?' : 'Testar conexão com o RM?', message: save
      ? 'O catálogo de consultas do RM será lido para validar o acesso antes de salvar o cadastro global. Nenhuma consulta será criada ou alterada.'
      : 'O catálogo de consultas do RM será lido. O cadastro não será salvo e nenhuma consulta será criada ou alterada.',
      details: [['RM', values.name], ['URL', values.url], ['Usuário', values.username], ['Ambiente', values.prod ? 'PRODUÇÃO' : 'Não marcado como produção']], accept: save ? 'Validar e salvar' : 'Testar conexão' });
    if (!allow || rmBusy || featureBusy || unresolved || rmCatalog?.revision !== body.revision || rmMode !== body.mode || JSON.stringify(values) !== JSON.stringify(rmValues()) || (body.password || '') !== $('rms-password').value) { delete body.password; return; }
    const hadPassword = !!body.password;
    $('rms-password').value = ''; updateRmDraft(); $('rms-recovery').hidden = true;
    if (save) invalidateSelection('Cadastro RM em alteração. Reabra a consulta antes de preparar.');
    rmActivity(save ? 'saving' : 'testing');
    tone('rms-status', save ? 'Validando o acesso antes de salvar. Aguarde…' : 'Lendo o catálogo do RM. Aguarde…', 'busy');
    try {
      const result = await api(`/api/rm/servers/${save ? 'save' : 'test'}`, { method: 'POST', body, timeout: 25000 });
      if (save) {
        hideRmForm(); rmCatalog = null; clear($('rms-list')); $('rms-count').textContent = '—';
        $('rms-empty-title').textContent = 'Cadastro salvo'; $('rms-empty-description').textContent = 'Acesso validado e cadastro atualizado. Nenhuma consulta foi criada ou alterada.';
        try { rmCatalog = await api('/api/rm/servers'); renderRms(); tone('rms-status', `Cadastro de ${values.name} salvo. Já aparece em Consultas RM.`, 'success'); }
        catch { tone('rms-status', 'Cadastro salvo, mas não foi possível atualizar a lista. Recarregue o cadastro; não repita a gravação.', 'success'); $('rms-recovery').hidden = false; }
      } else tone('rms-status', `Acesso confirmado · ${result.consultas} consulta(s) 00.* no catálogo. Nada foi salvo.${hadPassword ? ' Redigite a senha se quiser salvar.' : ' Salvar fará uma nova validação.'}`, 'success');
    } catch (error) {
      const recovery = error.network && save ? ' O resultado da gravação pode ser incerto. Confira o cadastro antes de repetir.' : error.status === 409 ? ' Rascunho preservado. Recarregue o cadastro para revisar a versão atual.' : ' Os campos não secretos foram preservados.';
      tone('rms-status', error.message + recovery, 'error');
      $('rms-recovery').hidden = !(error.network || error.status === 409);
    } finally { delete body.password; rmActivity(); if (save) void loadFeatureServers(); }
  }
  $('rms-refresh').addEventListener('click', () => void loadRms());
  $('rms-recovery').addEventListener('click', () => void loadRms());
  $('rms-new').addEventListener('click', () => { if (rmCatalog) void editRm(null); });
  $('rms-cancel').addEventListener('click', async () => { if (rmBusy || featureBusy || unresolved || !(await discardRm()) || rmBusy || featureBusy || unresolved) return; hideRmForm(); tone('rms-status', 'Edição fechada. Nenhuma alteração foi gravada.'); $('rms-new').focus(); });
  $('rms-form').addEventListener('input', updateRmDraft);
  $('rms-form').addEventListener('change', updateRmDraft);
  $('rms-form').addEventListener('submit', (event) => { event.preventDefault(); void submitRm(true); });
  $('rms-test').addEventListener('click', () => void submitRm(false));

  const kinds = ['fluig', 'rm'];
  function showKind(kind) {
    for (const name of kinds) {
      const active = name === kind;
      $(`servers-kind-${name}`).setAttribute('aria-selected', String(active));
      $(`servers-kind-${name}`).tabIndex = active ? 0 : -1;
      $(`servers-${name}-section`).hidden = !active;
    }
    if (kind === 'rm' && !rmCatalog && !rmBusy) void loadRms();
  }
  for (const kind of kinds) {
    $(`servers-kind-${kind}`).addEventListener('click', () => showKind(kind));
    $(`servers-kind-${kind}`).addEventListener('keydown', (event) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const next = event.key === 'Home' ? kinds[0] : event.key === 'End' ? kinds.at(-1) : kinds[(kinds.indexOf(kind) + 1) % kinds.length];
      showKind(next); $(`servers-kind-${next}`).focus();
    });
  }

  /* ------------------------------ Consultas RM ------------------------------ */
  let featureServers = null, featureBusy = false, view = null, plan = null, operation = null, unresolved = false, locked = false, generation = 0;
  let selectedRm = '', serversRequest = 0, localsRequest = 0, recovering = false;
  let lastReceipt = null, taskView = 'empty', statusUnknown = false;
  // Resultado da última execução da sentença aberta; sai junto com a seleção.
  let runResult = null;
  const RUN_ON_SCREEN = 200;
  const storageKey = 'fluigctl-rm-operation';

  /**
   * Explicit RM task seam: list -> detail -> review -> receipt. Only the RM
   * module decides which central panel is valid; hiding a panel never discards
   * the retained receipt, the selected sentence or the local SQL text.
   */
  function setRmTask(next) {
    taskView = ['empty', 'detail', 'review', 'receipt'].includes(next) ? next : 'empty';
    $('rmf-empty').hidden = taskView !== 'empty';
    $('rmf-detail').hidden = taskView !== 'detail';
    $('rmf-plan').hidden = taskView !== 'review';
    $('rmf-receipt').hidden = taskView !== 'receipt';
    $('rmf-detail').closest('.viewer').dataset.rmfTask = taskView;
  }
  function remember(value) {
    try { if (value) sessionStorage.setItem(storageKey, JSON.stringify({ session, operation: value })); else sessionStorage.removeItem(storageKey); } catch { /* No replay when storage is unavailable. */ }
  }
  function scope() { return { generation, context: workspace()?.revision, server: featureServer(), revision: featureServers?.revision }; }
  function current(value) { return value.generation === generation && value.context === workspace()?.revision && value.server === featureServer() && value.revision === featureServers?.revision; }
  function invalidateSelection(message, clearCatalog = true) {
    ++generation;
    invalidatePlan(); view = null; featureBusy = false; clearRun();
    if (clearCatalog) { clear($('rmf-results')); $('rmf-count').textContent = '0'; }
    $('rmf-diff').hidden = true;
    $('rmf-remote').textContent = ''; $('rmf-local').textContent = ''; clear($('rmf-diff-lines'));
    $('rmf-code').textContent = ''; $('rmf-title').textContent = ''; $('rmf-prepare').hidden = true;
    // A retained pending/uncertain receipt stays visible; it is a result, not a
    // selection. An operation restored from sessionStorage is enough to retain
    // the receipt even when its status lookup has not returned metadata yet.
    setRmTask((lastReceipt || operation) && (unresolved || locked) ? 'receipt' : 'empty');
    if (message) tone('rmf-status', message);
    activity(false);
  }

  const featureServer = () => $('rmf-server').value;
  function activity(busy, notify = true) {
    featureBusy = busy;
    const blocked = busy || unresolved || rmBusy || !contextReady();
    $('rmf-list').disabled = blocked || !featureServer();
    $('rmf-server').disabled = blocked || !featureServers?.servers.length;
    $('rmf-prepare').disabled = blocked || locked || !featureServer();
    $('rmf-execute').disabled = blocked || locked;
    $('rmf-run-execute').disabled = blocked;
    $('rmf-plan-close').disabled = busy || unresolved;
    $('rmf-receipt-back').disabled = busy || unresolved;
    $('rmf-recover').disabled = recovering;
    $('rmf-source').setAttribute('aria-busy', String(busy));
    $('rms-fields').disabled = rmBusy || busy || unresolved;
    $('rms-new').disabled = rmBusy || busy || unresolved || !rmCatalog;
    for (const id of ['rms-refresh', 'rms-recovery', 'rms-cancel']) $(id).disabled = rmBusy || busy || unresolved;
    for (const button of $('rms-list').querySelectorAll('button')) button.disabled = rmBusy || busy || unresolved;
    refreshRmState(); if (notify) onActivity();
  }
  function renderEnvironment() {
    const server = featureServers?.servers.find((item) => item.name === featureServer());
    $('rmf-prod').textContent = !server ? 'Sem RM selecionado' : server.prod ? 'PRODUÇÃO · só leitura na web' : 'Não marcado como produção';
    $('rmf-prod').dataset.tone = server?.prod ? 'warning' : 'info';
  }
  async function loadFeatureServers() {
    if (featureBusy || unresolved || rmBusy) return;
    const request = ++serversRequest, captured = scope();
    try {
      const previous = featureServers ? featureServer() : null;
      const result = await api('/api/rm/servers');
      if (request !== serversRequest || !current(captured) || featureBusy || unresolved || rmBusy) return;
      if (featureServers && result.revision !== featureServers.revision) invalidateSelection('Cadastro RM alterado. Selecione o destino e reabra a consulta.');
      featureServers = result;
      clear($('rmf-server'));
      if (!featureServers.servers.length) {
        const option = document.createElement('option'); option.value = ''; option.textContent = 'Nenhum RM cadastrado'; $('rmf-server').appendChild(option);
        tone('rmf-status', 'Cadastre um RM em Servidores · Servidores RM para consultar as sentenças.', 'info');
      } else {
        $('rmf-server').appendChild(new Option('Selecione um RM', ''));
        for (const server of featureServers.servers) { const option = document.createElement('option'); option.value = server.name; option.textContent = server.prod ? `${server.name} · PRODUÇÃO` : server.name; $('rmf-server').appendChild(option); }
        // Sem escolha prévia, nenhum RM vem selecionado: o primeiro do cadastro pode ser de outro cliente.
        $('rmf-server').value = previous !== null && featureServers.servers.some((item) => item.name === previous) ? previous : '';
        tone('rmf-status', 'Escolha o RM e consulte o catálogo, ou abra um arquivo local para comparar e publicar.');
      }
      selectedRm = featureServer(); renderEnvironment(); activity(false);
    } catch (error) { if (request === serversRequest && current(captured) && !featureBusy) tone('rmf-status', error.message, 'error'); }
  }

  function renderResults(rows, total, truncated) {
    clear($('rmf-results')); $('rmf-count').textContent = String(total);
    for (const row of rows) {
      const button = document.createElement('button');
      button.type = 'button'; button.className = 'server-card'; button.dataset.code = row.codigo; button.dataset.col = String(row.coligada); button.dataset.app = row.aplicacao;
      const heading = document.createElement('span'), code = document.createElement('strong'), title = document.createElement('span');
      heading.className = 'server-card-heading'; code.textContent = row.codigo; heading.appendChild(code);
      title.className = 'server-address'; title.textContent = `${row.titulo.trim()} · coligada ${row.coligada} · ${row.aplicacao}`;
      button.append(heading, title);
      button.addEventListener('click', () => void openSentence(row.codigo, row.coligada, row.aplicacao));
      $('rmf-results').appendChild(li(button));
    }
    if (!rows.length) note($('rmf-results'), 'Nenhuma consulta com esse filtro.');
    if (truncated) note($('rmf-results'), `Mostrando as primeiras ${rows.length} de ${total}. Refine o prefixo.`);
  }
  async function listRm(event) {
    event?.preventDefault();
    if (featureBusy || unresolved || rmBusy || !contextReady() || !featureServer() || !featureServers) return;
    const captured = scope();
    const body = { server: captured.server, revision: captured.revision };
    if ($('rmf-prefix').value) body.prefix = $('rmf-prefix').value;
    if ($('rmf-coligada').value) body.coligada = $('rmf-coligada').value;
    if ($('rmf-aplicacao').value) body.aplicacao = $('rmf-aplicacao').value;
    activity(true); tone('rmf-status', 'Lendo o catálogo de consultas do RM…', 'busy');
    try {
      const result = await api('/api/rm/sentences/list', { method: 'POST', body, timeout: 70000 });
      if (!current(captured)) return;
      renderResults(result.rows, result.total, result.truncated);
      tone('rmf-status', `${result.total} consulta(s) em ${result.server.name}. Somente leitura.`, 'success');
    } catch (error) { if (current(captured)) tone('rmf-status', error.message, 'error'); }
    finally { if (current(captured)) { activity(false); } }
  }

  async function loadLocals() {
    const request = ++localsRequest, context = workspace()?.revision;
    clear($('rmf-locals'));
    try {
      const tree = await api('/api/tree?path=sentencas');
      if (request !== localsRequest || context !== workspace()?.revision) return;
      const files = tree.entries.filter((entry) => entry.kind === 'file' && /^[A-Za-z0-9._-]{1,16}\.sql$/.test(entry.name));
      $('rmf-local-count').textContent = String(files.length);
      for (const file of files) {
        const code = file.name.slice(0, -4);
        const button = document.createElement('button');
        button.type = 'button'; button.className = 'server-card'; button.dataset.code = code;
        const heading = document.createElement('span'), name = document.createElement('strong');
        heading.className = 'server-card-heading'; name.textContent = code; heading.appendChild(name);
        const path = document.createElement('span'); path.className = 'server-address'; path.textContent = file.path;
        button.append(heading, path);
        button.addEventListener('click', () => void openSentence(code, null, null));
        $('rmf-locals').appendChild(li(button));
      }
      if (!files.length) note($('rmf-locals'), 'Nenhum arquivo .sql em sentencas/.');
      if (tree.truncated) note($('rmf-locals'), 'Lista truncada pelo limite de leitura.');
    } catch (error) {
      if (request !== localsRequest || context !== workspace()?.revision) return;
      $('rmf-local-count').textContent = '0';
      note($('rmf-locals'), error.status === 404 ? 'Este projeto não tem a pasta sentencas/.' : error.message);
    }
  }

  function setBadge(textValue, kind) { $('rmf-state').textContent = textValue; $('rmf-state').dataset.tone = kind; }
  function renderDiff(remote, local) {
    const result = lineDiff(remote ?? '', local ?? '');
    $('rmf-diff').hidden = false; clear($('rmf-diff-lines'));
    if (result.limited) { $('rmf-diff-lines').hidden = true; $('rmf-diff-summary').textContent = 'Diff limitada a 20.000 linhas; textos completos abaixo'; return; }
    $('rmf-diff-lines').hidden = false;
    $('rmf-diff-summary').textContent = result.added || result.removed ? `−${result.removed} / +${result.added} linhas` : 'Sem diferenças';
    const fragment = document.createDocumentFragment();
    if (result.rows.length > 2000) $('rmf-diff-summary').textContent += ' · primeiras 2.000 linhas; textos completos abaixo';
    for (const row of result.rows.slice(0, 2000)) {
      const line = document.createElement('div'); line.className = `diff-line diff-${row.kind}`;
      for (const [className, value] of [['diff-number', row.oldLine ?? ''], ['diff-number', row.newLine ?? ''], ['diff-sign', { equal: ' ', delete: '−', insert: '+' }[row.kind]], ['diff-text', row.text]]) {
        const part = document.createElement('span'); part.className = className; part.textContent = String(value); line.appendChild(part);
      }
      fragment.appendChild(line);
    }
    $('rmf-diff-lines').appendChild(fragment);
  }
  function invalidatePlan() {
    const old = plan; plan = null;
    if (old?.operation) void api('/api/rm/sentences/discard', { method: 'POST', body: { operation: old.operation } }).catch(() => {});
    $('rmf-plan').hidden = true; $('rmf-execute').hidden = true; $('rmf-command').hidden = true;
    if (taskView === 'review') setRmTask('detail');
    refreshRmState();
  }
  function runStatus(text, tone = 'info') {
    $('rmf-run-status').hidden = !text; $('rmf-run-status').textContent = text || ''; $('rmf-run-status').dataset.tone = tone;
  }
  function clearRun() {
    runResult = null;
    $('rmf-run').hidden = true; $('rmf-run-result').hidden = true; $('rmf-run-command').hidden = true;
    clear($('rmf-run-params')); clear($('rmf-run-table')); runStatus('');
  }
  const quoteShell = (value) => `'${String(value).replace(/'/g, "'\\''")}'`;
  /** The "Executar" block: parameter fields from the sentence in the RM; production only shows the terminal command. */
  function renderRun() {
    clearRun();
    const server = featureServers?.servers.find((item) => item.name === featureServer());
    if (!server || view.remote === null) return;
    $('rmf-run').hidden = false;
    const params = view.params || [];
    if (server.prod) {
      $('rmf-run-form').hidden = true;
      $('rmf-run-command').textContent = `fluigctl sentence run ${quoteShell(view.codigo)} --rm ${quoteShell(server.name)} --coligada ${view.coligada} --application ${quoteShell(view.aplicacao)}${params.map((p) => ` --param ${p.nome}=VALOR`).join('')}`;
      $('rmf-run-command').hidden = false;
      runStatus('RM de produção: a tela não executa. Rode o comando acima no terminal, que pede a senha.', 'info');
      return;
    }
    $('rmf-run-form').hidden = false;
    for (const p of params) {
      const label = document.createElement('label'), name = document.createElement('span'), type = document.createElement('small'), input = document.createElement('input');
      name.textContent = p.nome; type.textContent = String(p.tipo || '').replace('System.', '');
      input.dataset.param = p.nome; input.maxLength = 10000; input.spellcheck = false; input.setAttribute('aria-label', `Valor de ${p.nome}`);
      label.append(name, type, input); $('rmf-run-params').appendChild(label);
    }
  }
  function renderRunResult() {
    const r = runResult, table = $('rmf-run-table');
    clear(table);
    const head = document.createElement('thead'), headRow = document.createElement('tr');
    for (const column of r.columns) { const th = document.createElement('th'); th.scope = 'col'; th.textContent = column; headRow.appendChild(th); }
    head.appendChild(headRow);
    const body = document.createElement('tbody');
    for (const row of r.rows.slice(0, RUN_ON_SCREEN)) {
      const tr = document.createElement('tr');
      for (const column of r.columns) { const td = document.createElement('td'); const text = celula(row[column]); td.textContent = text; td.title = text; tr.appendChild(td); }
      body.appendChild(tr);
    }
    table.append(head, body);
    const shown = Math.min(r.rows.length, RUN_ON_SCREEN);
    $('rmf-run-summary').textContent = `${r.total} linha(s) em ${r.executionTime} ms` + (shown < r.rows.length ? ` · ${shown} na tela` : '') + (r.truncated ? ` · o RM devolveu ${r.total}; guardo as primeiras ${r.rows.length}` : '');
    $('rmf-run-result').hidden = false;
    runStatus(r.total === 0 ? 'A consulta não retornou registros.' : '', 'info');
    $('rmf-run-csv').disabled = $('rmf-run-xlsx').disabled = $('rmf-run-json').disabled = r.columns.length === 0;
  }
  /** A download without a server round trip: the rows are already here and nothing else leaves the page. */
  function download(name, content, type) {
    const url = URL.createObjectURL(new Blob([content], { type }));
    const a = document.createElement('a');
    a.href = url; a.download = name; a.hidden = true;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }
  function downloadName(extension) {
    return `${runResult.codigo}-${new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-')}.${extension}`;
  }
  async function runSentence(event) {
    event.preventDefault();
    if (featureBusy || unresolved || rmBusy || !contextReady() || !view || !featureServer() || view.remote === null) return;
    const captured = scope(), codigo = view.codigo;
    const params = [...$('rmf-run-params').querySelectorAll('input[data-param]')].map((input) => ({ nome: input.dataset.param, valor: input.value }));
    activity(true); runResult = null; $('rmf-run-result').hidden = true; runStatus('Executando no RM…', 'busy');
    try {
      const result = await api('/api/rm/sentences/run', { method: 'POST', body: { server: captured.server, revision: captured.revision, codigo, coligada: view.coligada, aplicacao: view.aplicacao, params }, timeout: 70000 });
      if (!current(captured) || !view || view.codigo !== codigo) return;
      if (result.blocked) { runStatus(result.message, 'error'); $('rmf-run-command').textContent = result.command; $('rmf-run-command').hidden = false; return; }
      runResult = result; renderRunResult();
    } catch (error) { if (current(captured)) runStatus(error.message, 'error'); }
    finally { if (current(captured)) activity(false); }
  }
  function renderDetail() {
    invalidatePlan();
    setRmTask('detail');
    $('rmf-code').textContent = view.codigo; $('rmf-title').textContent = view.titulo || '';
    $('rmf-remote').textContent = featureServer() ? view.remote ?? 'Esta sentença não existe neste RM.' : 'Selecione um RM e reabra a consulta para comparar.';
    $('rmf-local').textContent = view.local ?? 'Não há arquivo local para esta sentença.';
    const hasLocal = view.local !== null;
    if (view.remote !== null && hasLocal) renderDiff(view.remote, view.local); else $('rmf-diff').hidden = true;
    const server = featureServers?.servers.find((item) => item.name === featureServer());
    $('rmf-note').hidden = !view.localError; $('rmf-note').textContent = view.localError ? `Arquivo local com problema: ${view.localError}` : '';
    if (!featureServer()) setBadge('Arquivo local · sem RM selecionado', 'info');
    else if (view.remote === null && hasLocal) setBadge('Só no projeto · não existe no RM', 'warning');
    else if (view.remote !== null && !hasLocal) setBadge('Só no RM · sem arquivo local', 'info');
    else if (view.equal === true) setBadge('Igual ao RM', 'info');
    else if (view.equal === false) setBadge(`Diferente · ${view.differences.join(', ')}`, 'warning');
    else setBadge('Arquivo local inválido', 'warning');
    $('rmf-prepare').hidden = !(featureServer() && hasLocal && !view.localError && view.equal !== true);
    $('rmf-prepare').textContent = view.remote === null ? 'Preparar criação…' : 'Preparar atualização…';
    $('rmf-prepare').title = server?.prod ? 'RM de produção: a web mostra o comando do terminal.' : '';
    renderRun();
  }
  async function openSentence(codigo, coligada, aplicacao) {
    if (featureBusy || unresolved || rmBusy || !contextReady()) return;
    invalidateSelection(undefined, false);
    const captured = scope();
    activity(true); tone('rmf-status', `Abrindo ${codigo}…`, 'busy');
    try {
      const local = await api('/api/rm/sentences/local', { method: 'POST', body: { codigo } });
      if (!current(captured)) return;
      const col = coligada ?? local.coligada ?? 0, app = aplicacao ?? local.aplicacao ?? 'T';
      let remote = null;
      if (captured.server) {
        try { remote = await api('/api/rm/sentences/read', { method: 'POST', body: { server: captured.server, revision: captured.revision, codigo, coligada: col, aplicacao: app }, timeout: 70000 }); }
        catch (error) { if (error.status !== 404) throw error; }
      }
      if (!current(captured)) return;
      view = remote
        ? { codigo, coligada: col, aplicacao: app, params: remote.params ?? [], titulo: remote.titulo, remote: remote.remote, local: remote.local, localError: remote.localError, equal: remote.equal, differences: remote.differences ?? [] }
        : { codigo, coligada: col, aplicacao: app, params: [], titulo: local.titulo, remote: null, local: local.local, localError: local.error && local.local !== null ? local.error : null, equal: null, differences: [] };
      renderDetail();
      tone('rmf-status', captured.server ? 'Consulta aberta. Comparação somente leitura.' : 'Arquivo local aberto. Selecione um RM e reabra a consulta para comparar.', 'success');
    } catch (error) { if (current(captured)) tone('rmf-status', error.message, 'error'); }
    finally { if (current(captured)) activity(false); }
  }

  async function prepare() {
    if (featureBusy || unresolved || locked || rmBusy || !contextReady() || !view || !featureServer()) return;
    const captured = scope(), codigo = view.codigo;
    activity(true); tone('rmf-status', 'Preparando: lendo o RM e validando o arquivo local…', 'busy'); invalidatePlan();
    try {
      const result = await api('/api/rm/sentences/prepare', { method: 'POST', body: { server: captured.server, revision: captured.revision, codigo }, timeout: 70000 });
      if (!current(captured)) {
        if (result.operation) void api('/api/rm/sentences/discard', { method: 'POST', body: { operation: result.operation } }).catch(() => {});
        return;
      }
      setRmTask('review');
      $('rmf-plan-target').textContent = result.server ? `${result.server.name} · ${result.server.url} · ${result.server.username}` : '';
      if (result.blocked) {
        $('rmf-plan-action').textContent = 'Produção'; $('rmf-plan-action').dataset.tone = 'warning';
        $('rmf-plan-text').textContent = result.message;
        $('rmf-command').textContent = `${result.dryRunCommand}\n${result.command}`; $('rmf-command').hidden = false; $('rmf-execute').hidden = true;
        tone('rmf-status', 'Produção: a web não publica. Use o terminal.', 'info');
        return;
      }
      plan = { ...result, scope: captured, codigo };
      $('rmf-command').hidden = true;
      if (result.action === 'igual') {
        $('rmf-plan-action').textContent = 'Igual'; $('rmf-plan-action').dataset.tone = 'info';
        $('rmf-plan-text').textContent = 'O RM já tem uma consulta equivalente conforme a comparação do CLI. Nada a enviar.'; $('rmf-execute').hidden = true; plan = null;
        tone('rmf-status', 'Nada a enviar.', 'success'); return;
      }
      $('rmf-plan-action').textContent = result.action === 'create' ? 'Criar nova' : `Atualizar · ${result.differences.join(', ')}`; $('rmf-plan-action').dataset.tone = 'warning';
      $('rmf-plan-text').textContent = result.action === 'create'
        ? 'A consulta ainda não existe no RM e será criada com o conteúdo do arquivo local. Só consulta: nada será executado.' + (camposNote(result.local) ? ` ${camposNote(result.local)}` : '')
        : 'A consulta atual do RM será substituída pelo arquivo local revisado abaixo. Uma cópia privada da versão atual é guardada antes do envio. Nada será executado.' + (camposNote(result.local) ? ` ${camposNote(result.local)}` : '');
      $('rmf-remote').textContent = result.remote ?? 'Esta sentença não existe neste RM.';
      $('rmf-local').textContent = result.local;
      renderDiff(result.remote, result.local);
      $('rmf-execute').hidden = false; refreshRmState();
      tone('rmf-status', 'Revise as diferenças e o destino. Só Enviar ao RM grava.', 'info');
    } catch (error) { if (current(captured)) tone('rmf-status', error.message, 'error'); }
    finally { if (current(captured)) activity(false); }
  }

  function receiptTarget(result) {
    if (result?.server) {
      $('rmf-receipt-target').textContent = `${result.project} · ${result.path} → ${result.server.name} · ${result.server.url} · ${result.server.username}`;
      return;
    }
    $('rmf-receipt-target').textContent = 'Alvo indisponível: os dados do envio não foram recuperados nesta sessão.';
  }
  function hasRetainedReceipt() { return !!lastReceipt || (!!operation && (unresolved || locked)); }
  function currentReceipt() {
    if (!lastReceipt) return null;
    // A newer operation identity must never inherit the previous target/state.
    if (operation && lastReceipt.operation !== operation) return null;
    return lastReceipt;
  }
  /** Presentation of a known receipt; lifecycle state stays in receipt()/recover(). */
  function renderReceipt(result) {
    const terminal = ['verified', 'failed', 'uncertain'].includes(result.state);
    setRmTask('receipt');
    $('rmf-receipt').dataset.state = result.state;
    receiptTarget(result);
    // failed means the backend did not dispatch the write; it may still have
    // revalidated the plan or prepared a backup. Do not imply a narrower stage.
    const receiptKind = result.state === 'verified' ? 'Conferido' : result.state === 'failed' ? 'Não enviado' : result.state === 'uncertain' ? 'Resultado incerto' : result.state === 'executing' ? 'Em andamento' : 'Pendente';
    $('rmf-receipt-kind').textContent = receiptKind;
    $('rmf-receipt-kind').dataset.tone = ['uncertain', 'executing', 'prepared', 'unknown'].includes(result.state) ? 'warning' : 'info';
    const kind = result.state === 'verified' ? 'success' : terminal ? 'error' : 'busy';
    tone('rmf-receipt-message', result.message, kind);
    $('rmf-receipt-backup').hidden = !result.backup;
    $('rmf-receipt-backup').textContent = result.backup ? `Cópia da versão anterior: ${result.backup}` : '';
    $('rmf-recover').hidden = terminal;
    refreshRmState();
  }
  function renderUnknownReceipt(requested, text) {
    // Only metadata from this exact operation may be reused; never infer the
    // old destination from the RM currently selected in the UI.
    const known = lastReceipt?.operation === requested ? lastReceipt : null;
    setRmTask('receipt');
    $('rmf-receipt').dataset.state = 'unknown';
    $('rmf-receipt-kind').textContent = 'Sem confirmação';
    $('rmf-receipt-kind').dataset.tone = 'warning';
    receiptTarget(known);
    $('rmf-receipt-backup').hidden = !known?.backup;
    $('rmf-receipt-backup').textContent = known?.backup ? `Cópia da versão anterior: ${known.backup}` : '';
    tone('rmf-receipt-message', text, 'error');
    $('rmf-recover').hidden = false;
    refreshRmState();
  }
  /** Presentation-only receipt; never reads status, discards a plan or re-enables execution. */
  function presentReceipt() {
    if (!hasRetainedReceipt()) return false;
    const retained = currentReceipt();
    if (statusUnknown) renderUnknownReceipt(operation, 'Resultado ainda não consultado. Use Consultar resultado; não reenvie.');
    else if (retained) renderReceipt(retained);
    else renderUnknownReceipt(operation, 'Resultado ainda não consultado. Use Consultar resultado; não reenvie.');
    setRmTask('receipt');
    return true;
  }
  function receipt(result) {
    statusUnknown = false;
    const terminal = ['verified', 'failed', 'uncertain'].includes(result.state);
    unresolved = !terminal; locked ||= result.state === 'uncertain';
    lastReceipt = result;
    invalidatePlan();
    renderReceipt(result);
    remember(unresolved || locked ? operation : null);
    tone('rmf-status', result.message, result.state === 'verified' ? 'success' : terminal ? 'error' : 'busy');
  }
  async function recover() {
    if (!operation || recovering) return;
    const requested = operation;
    recovering = true; activity(true);
    try {
      const result = await api(`/api/rm/sentences/status?operation=${encodeURIComponent(requested)}`);
      if (operation === requested) receipt(result);
    } catch (error) {
      unresolved = true; statusUnknown = true; remember(requested);
      renderUnknownReceipt(requested, `${error.message} Não reenvie. Consulte o resultado ou confira o RM antes de reiniciar a sessão.`);
    } finally { recovering = false; activity(false); }
  }
  async function restore() {
    try {
      const value = JSON.parse(sessionStorage.getItem(storageKey) || 'null');
      if (value?.session === session && /^[a-f0-9]{32}$/.test(value.operation)) operation = value.operation;
      else if (value) sessionStorage.removeItem(storageKey);
    } catch { /* No automatic replay. */ }
    if (operation) { unresolved = true; await recover(); }
  }
  async function execute() {
    const reviewed = plan;
    if (!reviewed || featureBusy || unresolved || locked || rmBusy || !contextReady() || !current(reviewed.scope)) return;
    if (Date.now() >= reviewed.expiresAt) { invalidatePlan(); tone('rmf-status', 'A preparação expirou. Prepare novamente.', 'error'); return; }
    const allow = await askConfirmation({
      title: reviewed.action === 'create' ? 'Criar consulta no RM?' : 'Atualizar consulta no RM?',
      message: reviewed.action === 'create' ? 'A sentença será criada no RM com o conteúdo do arquivo local. A consulta não será executada.' : 'A sentença atual do RM será substituída pelo arquivo local revisado. Uma cópia privada da versão anterior será guardada. A consulta não será executada.',
      details: [['Projeto', reviewed.project], ['Arquivo', reviewed.path], ['Sentença', reviewed.codigo], ['RM', reviewed.server.name], ['Destino', reviewed.server.url], ['Usuário', reviewed.server.username]],
      accept: reviewed.action === 'create' ? 'Criar no RM' : 'Atualizar no RM', danger: true });
    if (!allow || plan !== reviewed || featureBusy || unresolved || locked || rmBusy || !contextReady() || !current(reviewed.scope)) return;
    if (Date.now() >= reviewed.expiresAt) { invalidatePlan(); tone('rmf-status', 'A preparação expirou. Prepare novamente.', 'error'); return; }
    plan = null; operation = reviewed.operation; unresolved = true; remember(operation);
    receipt({ ...reviewed, state: 'executing', message: 'Revalidando e enviando ao RM. Não feche a página…' });
    activity(true);
    try { receipt(await api('/api/rm/sentences/execute', { method: 'POST', body: { operation: reviewed.operation }, timeout: 70000 })); }
    catch { await recover(); }
    finally { activity(false); }
    // Recovery reads only the in-memory receipt, never a write retry or remote reread.
  }

  $('rmf-source').addEventListener('submit', (event) => void listRm(event));
  $('rmf-server').addEventListener('change', () => {
    if (unresolved) { $('rmf-server').value = selectedRm; return; }
    selectedRm = featureServer();
    invalidateSelection('RM alterado. Selecione uma consulta para obter uma nova comparação.'); renderEnvironment();
  });
  $('rmf-local-refresh').addEventListener('click', () => void loadLocals());
  $('rmf-run-form').addEventListener('submit', (event) => void runSentence(event));
  $('rmf-run-csv').addEventListener('click', () => { if (runResult) download(downloadName('csv'), paraCsv({ colunas: runResult.columns, linhas: runResult.rows }, { separador: ';', bom: true }), 'text/csv;charset=utf-8'); });
  $('rmf-run-xlsx').addEventListener('click', () => { if (runResult) download(downloadName('xlsx'), paraXlsx({ colunas: runResult.columns, linhas: runResult.rows }).bytes, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'); });
  $('rmf-run-json').addEventListener('click', () => { if (runResult) download(downloadName('json'), paraJson({ colunas: runResult.columns, linhas: runResult.rows }), 'application/json;charset=utf-8'); });
  $('rmf-prepare').addEventListener('click', () => void prepare());
  $('rmf-execute').addEventListener('click', () => void execute());
  $('rmf-recover').addEventListener('click', () => void recover());
  $('rmf-back').addEventListener('click', () => { if (featureBusy || unresolved) return; setRmTask('empty'); $('rmf-empty').focus?.(); });
  $('rmf-receipt-back').addEventListener('click', () => {
    if (featureBusy || unresolved) return;
    // Operações restores the exact prior RM task (detail/review) and area.
    if (onReceiptClose?.()) return;
    setRmTask('empty'); $('rmf-empty').focus?.();
  });
  $('rmf-plan-close').addEventListener('click', () => { if (featureBusy || unresolved) return; invalidatePlan(); setRmTask(view ? 'detail' : 'empty'); $('rmf-prepare').focus(); });

  return {
    showFeatures() { void loadFeatureServers(); void loadLocals(); },
    /** A Conexão RM mora no Contexto: a lista carrega com o workspace, não só ao abrir Integrações. */
    carregarServidores() { void loadFeatureServers(); },
    restore,
    summary() {
      const server = featureServers?.servers.find((item) => item.name === featureServer()) || null;
      return { active: true, name: server?.name || '', url: server?.url || '', prod: !!server?.prod };
    },
    hasReceipt: () => hasRetainedReceipt(),
    operationsSnapshot() {
      if (!hasRetainedReceipt()) return null;
      const retained = currentReceipt();
      return {
        domain: 'rm',
        state: statusUnknown ? 'unknown' : retained?.state || 'unknown',
        operation: operation || retained?.operation || null,
        artifact: retained?.codigo || null,
        target: retained?.server ? {
          from: `${retained.project} / ${retained.path}`,
          to: `RM / ${retained.server.name} · ${retained.server.url}`,
        } : null,
      };
    },
    /** Presentation-only navigation; never calls status or discards a plan. */
    showReceipt() {
      if (!hasRetainedReceipt()) return null;
      // Capture the exact presentation that this receipt is hiding. Restoration
      // must prove that the same generation, scope, plan and detail still exist;
      // an old review DOM is never enough to look authorized again.
      const previousView = taskView, previousScope = scope();
      const previousPlan = plan, previousDetail = view;
      if (!presentReceipt()) return null;
      return () => {
        const fallback = () => {
          // Keep an unresolved receipt visible, but never resurrect a stale
          // review/detail. Terminal receipts are retained through Operações.
          setRmTask(taskView === 'receipt' && hasRetainedReceipt() && (unresolved || locked) ? 'receipt' : 'empty');
          return false;
        };
        if (previousView === 'review') {
          if (!previousPlan || !previousPlan.scope || plan !== previousPlan || !current(previousScope) || !current(previousPlan.scope) || Date.now() >= previousPlan.expiresAt) {
            // Expiration/context changed while the receipt was open: remove the
            // hidden preparation instead of leaving a usable authorization.
            if (previousPlan && plan === previousPlan) invalidatePlan();
            return fallback();
          }
          setRmTask('review');
          return true;
        }
        if (previousView === 'detail') {
          if (!previousDetail || view !== previousDetail || !current(previousScope)) return fallback();
          setRmTask('detail');
          return true;
        }
        if (previousView === 'receipt') {
          setRmTask(hasRetainedReceipt() ? 'receipt' : 'empty');
          return true;
        }
        setRmTask('empty');
        return true;
      };
    },
    /** Re-present an already retained receipt without replacing its restore handle. */
    revealReceipt: presentReceipt,
    contextChanged(previous, next) {
      if (!previous || previous.revision === next.revision) return;
      ++serversRequest; ++localsRequest;
      invalidateSelection('Contexto alterado. Reabra a consulta antes de preparar um envio.');
      clear($('rmf-locals')); $('rmf-local-count').textContent = '0';
      if (previous.project.id !== next.project.id) { selectedRm = ''; $('rmf-server').value = ''; renderEnvironment(); }
      if (!$('rm-panel').hidden) void loadLocals();
    },
    contextActivity() { activity(featureBusy, false); },
    blocksContext: () => featureBusy || unresolved || rmBusy,
    hasPending: () => rmBusy || rmDirty || featureBusy || unresolved,
  };
}
