/**
 * Publication review for file-based artifacts that already have a CLI service
 * (global events and attribution mechanisms). Preparation is read-only; the
 * backend freezes the plan, revalidates local/remote code and only then writes.
 * This module never executes shell commands and never retries a dispatch.
 */
export function initArtifactPublisher({ api, askConfirmation, notice, session, status, hasDirty } = {}) {
  const $ = (id) => document.getElementById(id);
  const key = 'fluigctl-artifact-operation';
  let operation = '', endpoint = '/api/artifacts';

  function show(message, tone = 'info') {
    if (status) status(message, tone);
    else notice(message, tone === 'error');
  }
  function remember(value, base = endpoint) {
    operation = value;
    endpoint = base;
    try { if (value) sessionStorage.setItem(key, JSON.stringify({ session, operation: value, endpoint: base })); else sessionStorage.removeItem(key); } catch { /* No replay when storage is unavailable. */ }
  }
  function details(result) {
    return [
      ['Artefato', result.type === 'event' ? `Evento global ${result.id}` : result.type === 'mechanism' ? `Mecanismo ${result.id}` : result.type === 'diagram' ? `Processo ${result.id}` : result.type === 'widget' ? `Widget ${result.id}` : result.type === 'layout' ? `Layout ${result.id}` : `Formulário ${result.id}`],
      ['Origem', `${result.project} / ${result.path}`],
      ['Destino', `${result.server.name} · ${result.server.url}`],
      ['Ação', result.action === 'create' ? 'Criar' : 'Atualizar'],
      ['Tamanho', result.type === 'form' ? `${result.attachments} anexo(s), ${result.events} evento(s)` : result.type === 'diagram' ? 'nova versão do processo' : result.type === 'widget' || result.type === 'layout' ? `${result.entradas} arquivo(s), ${result.bytes} bytes` : `${result.bytes} bytes`],
      ...(result.type === 'diagram' ? [['Efeito', result.action === 'create' ? 'Criar, importar e liberar o processo' : 'Importar e liberar a versão no destino']] : []),
      ...(result.type === 'widget' || result.type === 'layout' ? [['Efeito', 'Enviar WAR; instalação assíncrona no servidor']] : []),
      ...(result.aviso ? [['Aviso', result.aviso]] : []),
      ...(result.type === 'form' && result.action === 'update' ? [['Versão', result.version === '2' ? 'Nova versão' : 'Manter versão'], ['Campos novos', (result.camposNovos ?? []).join(', ') || 'nenhum']] : []),
      ...(result.type === 'form' && result.action === 'create' && result.criacao ? [['Pasta', String(result.criacao.pasta)], ['Dataset', result.criacao.dataset], ['Persistência', result.criacao.persistencia]] : []),
      ...(result.avisos?.length ? [['Avisos', result.avisos.join(' ')] ] : []),
    ];
  }
  function receipt(result) {
    const state = result.state === 'verified' ? 'Publicado e conferido.' : result.state === 'uncertain' ? 'Resultado incerto: confira o destino antes de tentar novamente.' : result.state === 'executing' ? 'Publicação em andamento.' : result.state === 'prepared' ? 'Preparação sem confirmação de envio.' : result.message;
    show(result.message || state, result.state === 'verified' ? 'success' : result.state === 'uncertain' || result.state === 'failed' ? 'error' : 'busy');
  }
  async function recover(known, base = endpoint) {
    if (!known) return;
    try {
      const result = await api(`${base}/status?operation=${encodeURIComponent(known)}`);
      receipt(result);
    } catch (error) {
      if (error.status === 409) remember('', base);
      show(`${error.message} O resultado pode ser incerto; confira o destino no servidor.`, 'error');
    }
  }
  async function open(path) {
    if (!path) return;
    if (hasDirty?.()) { show('Salve ou descarte as alterações do arquivo antes de publicar.', 'error'); return; }
    const form = /^forms\/([^/]+)\//.exec(path);
    const wcm = /^wcm\/(widget|layout)\/([^/]+)\//.exec(path);
    const diagram = /^workflow\/diagrams\/[^/]+\.process$/.test(path);
    const target = form ? `forms/${form[1]}` : wcm ? `wcm/${wcm[1]}/${wcm[2]}` : path;
    const base = wcm ? '/api/wcm' : diagram ? '/api/diagrams' : form ? '/api/forms' : '/api/artifacts';
    show('Preparando publicação…', 'busy');
    let plan;
    try {
      plan = await api(`${base}/prepare`, { method: 'POST', body: { path: target }, timeout: 30000 });
    } catch (error) {
      show(error.message, 'error');
      return;
    }
    if (plan.blocked) {
      await askConfirmation({
        title: 'Produção exige o terminal',
        message: plan.message,
        details: [['Comando de revisão', plan.dryRunCommand], ['Comando de publicação', plan.command]],
        accept: 'Entendi',
      });
      show('Produção: nenhuma publicação foi feita pela web.', 'info');
      return;
    }
    if (plan.equal) {
      await api(`${base}/discard`, { method: 'POST', body: { operation: plan.operation } }).catch(() => {});
      show('O servidor já contém exatamente este código. Nada a publicar.', 'success');
      return;
    }
    const allow = await askConfirmation({
      title: plan.type === 'event' ? 'Publicar evento global?' : plan.type === 'mechanism' ? 'Publicar mecanismo?' : plan.type === 'diagram' ? (plan.action === 'create' ? 'Criar processo?' : 'Publicar processo?') : plan.type === 'widget' ? 'Publicar widget?' : plan.type === 'layout' ? 'Publicar layout?' : plan.action === 'create' ? 'Criar formulário?' : 'Publicar formulário?',
      message: plan.type === 'event'
        ? 'A lista de eventos do servidor será regravada com este evento; os demais eventos serão preservados. Nenhum código será executado.'
        : plan.type === 'mechanism'
          ? 'O código do mecanismo será substituído no destino. Nenhum código será executado.'
          : plan.type === 'diagram'
            ? plan.action === 'create'
              ? 'O processo ainda não existe no destino. Ele será criado, importado e liberado; nenhum código será executado pela UI.'
              : 'O processo existente receberá uma nova versão importada e liberada. A versão anterior permanece no histórico do Fluig; nenhum código será executado pela UI.'
            : plan.type === 'widget' || plan.type === 'layout'
              ? 'O WAR será enviado e o servidor instalará/atualizará a aplicação em segundo plano. Nenhum código será executado pela UI.'
            : plan.action === 'create'
              ? 'O formulário ainda não existe no destino. Ele será criado com a pasta, o dataset e a persistência revisados; nada será executado.'
              : plan.version === '2'
                ? 'Há campo novo: o Fluig exige uma nova versão do formulário. A versão atual permanece no histórico; nada será executado.'
                : 'A versão ativa do formulário será atualizada; nada será executado.',
      details: details(plan),
      accept: 'Publicar',
      danger: true,
    });
    if (!allow) {
      await api(`${base}/discard`, { method: 'POST', body: { operation: plan.operation } }).catch(() => {});
      show('Publicação cancelada. Nenhum envio foi realizado.', 'info');
      return;
    }
    remember(plan.operation, base);
    show('Publicando e conferindo…', 'busy');
    try {
      const result = await api(`${base}/execute`, { method: 'POST', body: { operation: plan.operation }, timeout: 45000 });
      receipt(result);
      if (result.state === 'verified' || result.state === 'failed') remember('');
    } catch {
      // The body may have been lost after dispatch. Status is the only read;
      // never repeat the write.
      await recover(plan.operation, base);
    }
  }
  async function restore() {
    try {
      const value = JSON.parse(sessionStorage.getItem(key) || 'null');
      if (value?.session === session && /^[a-f0-9]{32}$/.test(value.operation)) { operation = value.operation; endpoint = ['/api/forms', '/api/diagrams', '/api/wcm'].includes(value.endpoint) ? value.endpoint : '/api/artifacts'; }
      else if (value) sessionStorage.removeItem(key);
    } catch { /* No replay. */ }
    if (operation) await recover(operation, endpoint);
  }
  $('artifact-publish')?.addEventListener('click', () => { const path = $('file-path')?.textContent || ''; if (path) void open(path); });
  return { open, restore, hasPending: () => !!operation };
}
