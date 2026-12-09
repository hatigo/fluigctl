/**
 * Interface visual do Simulador local do Fluig.
 * Reutilizada tanto na aba "Simulador" do `fluigctl ui` quanto no servidor standalone `fluigctl sim`.
 */
export function initSimulador({ container, api, getConnection }) {
  if (!container) return { show() {}, hide() {}, refresh() {} };

  let state = null;
  let activeRequestId = null;
  let activeProcess = null;
  let activeFrameUrl = '';
  let activeSubtab = 'form';
  let actingUser = 'solicitante';
  let formModeOverride = '';
  let validationHtml = '';
  let statusMessage = '';
  let statusTone = 'info';
  let busy = false;
  let collectSeq = 1;
  let lastDatasetResult = null;
  let selectedEmailId = null;

  const esc = (s) =>
    String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'className') node.className = String(v);
      else if (k === 'text') node.textContent = String(v);
      else if (k === 'dataset') Object.assign(node.dataset, v);
      else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
      else if (v === true) node.setAttribute(k, '');
      else node.setAttribute(k, String(v));
    }
    for (const c of Array.isArray(children) ? children : [children]) {
      if (c === undefined || c === null || c === false) continue;
      node.append(typeof c === 'string' ? document.createTextNode(c) : c);
    }
    return node;
  }

  function setStatus(msg, tone = 'info') {
    statusMessage = msg || '';
    statusTone = tone;
    const bar = container.querySelector('#sim-status');
    if (bar) {
      bar.hidden = !statusMessage;
      bar.textContent = statusMessage;
      bar.dataset.tone = statusTone;
    }
  }

  function currentRequest() {
    if (!state || activeRequestId == null) return null;
    return state.requests.find((r) => r.id === activeRequestId) || null;
  }

  async function loadState({ keepSelection = true } = {}) {
    busy = true;
    try {
      const next = await api('/api/sim/state', { method: 'POST', body: JSON.stringify({}) });
      state = next;
      const users = state.project.users || [];
      if (users.length && !users.some((u) => u.login === actingUser)) {
        actingUser = users[0].login;
      }
      if (!keepSelection || !state.requests.some((r) => r.id === activeRequestId)) {
        activeRequestId = state.requests[0]?.id ?? null;
      }
      if (activeRequestId != null) {
        const det = await api('/api/sim/request/get', {
          method: 'POST',
          body: JSON.stringify({ id: activeRequestId, user: actingUser, ...(formModeOverride ? { mode: formModeOverride } : {}) }),
        });
        activeFrameUrl = det.frameUrl || '';
        activeProcess = det.process || null;
        replaceRequest(det.request);
      } else {
        activeFrameUrl = '';
        activeProcess = null;
      }
      render();
    } catch (err) {
      setStatus(err.message || 'Falha ao carregar o simulador.', 'error');
      render();
    } finally {
      busy = false;
    }
  }

  function replaceRequest(req) {
    if (!state || !req) return;
    const idx = state.requests.findIndex((r) => r.id === req.id);
    if (idx === -1) state.requests.unshift(req);
    else state.requests[idx] = req;
  }

  async function selectRequest(id) {
    activeRequestId = id;
    validationHtml = '';
    setStatus('');
    try {
      const det = await api('/api/sim/request/get', {
        method: 'POST',
        body: JSON.stringify({ id, user: actingUser, ...(formModeOverride ? { mode: formModeOverride } : {}) }),
      });
      replaceRequest(det.request);
      activeFrameUrl = det.frameUrl || '';
      activeProcess = det.process || null;
      render();
    } catch (err) {
      setStatus(err.message || 'Erro ao abrir solicitação.', 'error');
    }
  }

  async function startNewRequest() {
    const procSel = container.querySelector('#sim-process-select');
    const formSel = container.querySelector('#sim-form-select');
    const processKey = procSel ? procSel.value : '';
    const formFolder = formSel ? formSel.value : '';
    validationHtml = '';
    setStatus('Criando solicitação simulada…', 'info');
    try {
      const res = await api('/api/sim/request/start', {
        method: 'POST',
        body: JSON.stringify({
          ...(processKey && processKey !== '__form__' ? { processKey } : {}),
          ...(formFolder ? { formFolder } : {}),
          user: actingUser,
        }),
      });
      if (!state) await loadState({ keepSelection: false });
      replaceRequest(res.request);
      activeRequestId = res.request.id;
      activeFrameUrl = res.frameUrl || '';
      activeProcess = res.process || null;
      activeSubtab = 'form';
      setStatus(`Solicitação #${res.request.id} iniciada em "${res.request.currentStateName}".`, 'success');
      render();
    } catch (err) {
      setStatus(err.message || 'Não foi possível iniciar a solicitação.', 'error');
    }
  }

  /** Pede ao iframe do formulário para rodar `beforeSendValidate` e coletar todos os campos. */
  function collectFormFromIframe({ nextState, skipBeforeSend = false } = {}) {
    const iframe = container.querySelector('#sim-form-iframe');
    if (!iframe || !iframe.contentWindow || !activeFrameUrl) {
      return Promise.resolve({ ok: true, fields: {} });
    }
    const nonce = `c-${Date.now()}-${collectSeq++}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        window.removeEventListener('message', onMsg);
        resolve({ ok: true, fields: {} });
      }, 2500);
      function onMsg(ev) {
        if (ev.source !== iframe.contentWindow) return;
        const d = ev.data;
        if (!d || d.type !== 'fluig-sim:collected' || d.nonce !== nonce) return;
        clearTimeout(timer);
        window.removeEventListener('message', onMsg);
        resolve(d);
      }
      window.addEventListener('message', onMsg);
      try {
        iframe.contentWindow.postMessage({ type: 'fluig-sim:collect', nonce, nextState, skipBeforeSend }, '*');
      } catch {
        clearTimeout(timer);
        window.removeEventListener('message', onMsg);
        resolve({ ok: true, fields: {} });
      }
    });
  }

  async function saveDraft() {
    const req = currentRequest();
    if (!req) return;
    const collected = await collectFormFromIframe({ skipBeforeSend: true });
    try {
      const res = await api('/api/sim/request/fields', {
        method: 'POST',
        body: JSON.stringify({ id: req.id, fields: collected.fields || {}, user: actingUser }),
      });
      replaceRequest(res.request);
      activeFrameUrl = res.frameUrl || activeFrameUrl;
      setStatus('Rascunho salvo nos dados do card.', 'success');
      render();
    } catch (err) {
      setStatus(err.message || 'Falha ao salvar rascunho.', 'error');
    }
  }

  async function submitMove() {
    const req = currentRequest();
    if (!req) return;
    validationHtml = '';
    const targetSel = container.querySelector('#sim-target-select');
    const targetSequence = targetSel && targetSel.value !== '' ? Number(targetSel.value) : undefined;
    const commentInput = container.querySelector('#sim-move-comment');
    const comment = commentInput ? commentInput.value.trim() : '';
    const skipCheck = container.querySelector('#sim-skip-validate');
    const skipValidate = !!(skipCheck && skipCheck.checked);

    const collected = await collectFormFromIframe({ nextState: targetSequence, skipBeforeSend: skipValidate });
    if (!collected.ok) {
      validationHtml = collected.validationError || 'Validação no cliente (beforeSendValidate) recusou o envio.';
      setStatus('Movimentação bloqueada por beforeSendValidate.', 'error');
      render();
      return;
    }

    setStatus('Movimentando solicitação…', 'info');
    try {
      const res = await api('/api/sim/request/move', {
        method: 'POST',
        body: JSON.stringify({
          id: req.id,
          fields: collected.fields || {},
          replaceTableFields: true,
          ...(targetSequence !== undefined ? { targetSequence } : {}),
          user: actingUser,
          comment,
          skipValidate,
        }),
      });
      replaceRequest(res.request);
      if (res.process) activeProcess = res.process;
      if (res.emails) state.emails = res.emails;
      if (res.logs) state.logs = res.logs;

      if (!res.ok) {
        if (res.validationError) {
          validationHtml = res.validationError;
          setStatus('Erro ao validar formulário (validateForm). Corrija os campos e tente novamente.', 'error');
        } else {
          setStatus(res.error || 'Não foi possível movimentar.', 'error');
          if (res.frameUrl) activeFrameUrl = res.frameUrl;
        }
        render();
        return;
      }

      if (res.request.assumedBy) actingUser = res.request.assumedBy;
      activeFrameUrl = res.frameUrl || activeFrameUrl;
      setStatus(`Solicitação #${res.request.id} agora está em "${res.request.currentStateName}" (${res.request.currentState}).`, 'success');
      render();
    } catch (err) {
      setStatus(err.message || 'Erro ao movimentar solicitação.', 'error');
    }
  }

  async function triggerPausedEvent() {
    const req = currentRequest();
    if (!req) return;
    setStatus('Disparando evento intermediário…', 'info');
    try {
      const res = await api('/api/sim/request/trigger', {
        method: 'POST',
        body: JSON.stringify({ id: req.id, user: actingUser }),
      });
      replaceRequest(res.request);
      if (res.process) activeProcess = res.process;
      if (res.emails) state.emails = res.emails;
      if (res.logs) state.logs = res.logs;
      activeFrameUrl = res.frameUrl || activeFrameUrl;
      setStatus(res.ok ? `Evento disparado → "${res.request.currentStateName}" (${res.request.currentState}).` : (res.error || 'Falha ao disparar evento.'), res.ok ? 'success' : 'error');
      render();
    } catch (err) {
      setStatus(err.message || 'Erro ao disparar evento.', 'error');
    }
  }

  async function jumpTo(sequence) {
    const req = currentRequest();
    if (!req) return;
    validationHtml = '';
    try {
      const res = await api('/api/sim/request/jump', {
        method: 'POST',
        body: JSON.stringify({ id: req.id, targetSequence: sequence, user: actingUser }),
      });
      replaceRequest(res.request);
      if (res.process) activeProcess = res.process;
      if (res.request.assumedBy) actingUser = res.request.assumedBy;
      activeFrameUrl = res.frameUrl || activeFrameUrl;
      setStatus(`Pulo direto para "${res.request.currentStateName}" (${res.request.currentState}).`, 'info');
      render();
    } catch (err) {
      setStatus(err.message || 'Erro ao pular de atividade.', 'error');
    }
  }

  async function assumeCurrentTask() {
    const req = currentRequest();
    if (!req) return;
    try {
      const res = await api('/api/sim/request/assume', {
        method: 'POST',
        body: JSON.stringify({ id: req.id, user: actingUser }),
      });
      replaceRequest(res.request);
      activeFrameUrl = res.frameUrl || activeFrameUrl;
      setStatus(`Tarefa assumida por ${actingUser}.`, 'success');
      render();
    } catch (err) {
      setStatus(err.message || 'Erro ao assumir tarefa.', 'error');
    }
  }

  async function cancelCurrentRequest() {
    const req = currentRequest();
    if (!req) return;
    try {
      const res = await api('/api/sim/request/cancel', {
        method: 'POST',
        body: JSON.stringify({ id: req.id, user: actingUser, comment: 'Cancelada pelo desenvolvedor no simulador.' }),
      });
      replaceRequest(res.request);
      activeFrameUrl = res.frameUrl || activeFrameUrl;
      setStatus(`Solicitação #${req.id} cancelada.`, 'info');
      render();
    } catch (err) {
      setStatus(err.message || 'Erro ao cancelar solicitação.', 'error');
    }
  }

  async function toggleRemoteDatasets(enabled) {
    const conn = getConnection?.();
    try {
      const res = await api('/api/sim/remote', {
        method: 'POST',
        body: JSON.stringify({
          enabled,
          ...(enabled && conn?.server ? { server: conn.server, revision: conn.revision } : {}),
        }),
      });
      if (state) state.remote = res;
      setStatus(res.enabled ? `Fallback remoto de datasets ativado (${res.server || 'servidor'}).` : 'Modo 100% offline ativo para datasets.', 'info');
      render();
    } catch (err) {
      setStatus(err.message || 'Não foi possível alterar o fallback remoto.', 'error');
      render();
    }
  }

  // Ouve uploads feitos de dentro do iframe (`attachments.js`)
  window.addEventListener('message', (ev) => {
    const d = ev.data;
    if (!d || d.type !== 'fluig-sim:attachment-added') return;
    if (d.requestId === activeRequestId) void selectRequest(activeRequestId);
  });

  // ---------------------------------------------------------------------------
  // Renderização das sub-abas

  function renderDiagramView(req) {
    if (!activeProcess || !activeProcess.svg) {
      return el('div', { className: 'empty-state', text: 'Esta solicitação não está vinculada a um diagrama .process.' });
    }
    const wrap = el('div', { className: 'sim-diagram-wrap' });
    const legend = el('div', { className: 'sim-diagram-legend' }, [
      el('span', { className: 'sim-pill sim-pill-current', text: `● Atual: ${req.currentStateName} (${req.currentState})` }),
      el('span', { className: 'sim-pill sim-pill-visited', text: `✓ Percorridas (${req.visitedStates.length})` }),
      req.errorStates.length ? el('span', { className: 'sim-pill sim-pill-error', text: `! Com erro (${req.errorStates.length})` }) : null,
      el('span', { className: 'sim-hint', text: 'Clique em qualquer atividade no diagrama para pular direto para ela.' }),
    ]);
    const canvas = el('div', { className: 'sim-diagram-canvas' });
    canvas.innerHTML = activeProcess.svg;

    // Aplica destaque visual nos grupos `<g sequence="N">` do SVG oficial do Fluig
    const svgEl = canvas.querySelector('svg');
    if (svgEl) {
      svgEl.style.maxWidth = '100%';
      svgEl.style.height = 'auto';
      const visited = new Set(req.visitedStates);
      const errored = new Set(req.errorStates);
      for (const g of svgEl.querySelectorAll('g[sequence]')) {
        const seq = Number(g.getAttribute('sequence'));
        if (!Number.isFinite(seq)) continue;
        g.style.cursor = 'pointer';
        g.addEventListener('click', () => void jumpTo(seq));
        if (seq === req.currentState) {
          g.classList.add('sim-node-current');
        } else if (errored.has(seq)) {
          g.classList.add('sim-node-error');
        } else if (visited.has(seq)) {
          g.classList.add('sim-node-visited');
        }
      }
    }
    wrap.append(legend, canvas);
    return wrap;
  }

  function renderCardDataView(req) {
    const entries = Object.entries(req.cardData || {}).sort((a, b) => a[0].localeCompare(b[0], 'pt-BR'));
    const addKey = el('input', { type: 'text', placeholder: 'Nome do campo (ex: idmov)', className: 'sim-input' });
    const addVal = el('input', { type: 'text', placeholder: 'Valor', className: 'sim-input' });
    const addForm = el('form', {
      className: 'sim-inline-form',
      onsubmit: async (e) => {
        e.preventDefault();
        const k = addKey.value.trim();
        if (!k) return;
        const res = await api('/api/sim/request/fields', {
          method: 'POST',
          body: JSON.stringify({ id: req.id, fields: { [k]: addVal.value }, user: actingUser }),
        });
        replaceRequest(res.request);
        activeFrameUrl = res.frameUrl || activeFrameUrl;
        setStatus(`Campo "${k}" atualizado no card.`, 'success');
        render();
      },
    }, [
      addKey,
      addVal,
      el('button', { type: 'submit', className: 'button-small button-primary', text: '+ Definir campo' }),
    ]);

    const tbody = el('tbody');
    if (!entries.length) {
      tbody.append(el('tr', {}, [el('td', { colspan: '3', className: 'sim-muted', text: 'Nenhum campo gravado no card ainda.' })]));
    } else {
      for (const [k, v] of entries) {
        const valInput = el('input', { type: 'text', value: v, className: 'sim-input sim-input-compact' });
        const saveBtn = el('button', {
          type: 'button',
          className: 'button-small',
          text: 'Gravar',
          onclick: async () => {
            const res = await api('/api/sim/request/fields', {
              method: 'POST',
              body: JSON.stringify({ id: req.id, fields: { [k]: valInput.value }, user: actingUser }),
            });
            replaceRequest(res.request);
            activeFrameUrl = res.frameUrl || activeFrameUrl;
            setStatus(`Campo "${k}" gravado.`, 'success');
            render();
          },
        });
        const delBtn = el('button', {
          type: 'button',
          className: 'button-small',
          text: 'Remover',
          onclick: async () => {
            const res = await api('/api/sim/request/fields', {
              method: 'POST',
              body: JSON.stringify({ id: req.id, fields: {}, removeKeys: [k], user: actingUser }),
            });
            replaceRequest(res.request);
            activeFrameUrl = res.frameUrl || activeFrameUrl;
            render();
          },
        });
        tbody.append(el('tr', {}, [
          el('td', { className: 'sim-mono', text: k }),
          el('td', {}, [valInput]),
          el('td', { className: 'sim-row-actions' }, [saveBtn, delBtn]),
        ]));
      }
    }

    return el('div', { className: 'sim-pane-pad' }, [
      el('p', { className: 'section-description', text: 'Inspecione ou edite campos diretamente no card (incluindo campos de controle ocultos e linhas pai-filho ___N). Ao alterar, o formulário é recarregado.' }),
      addForm,
      el('div', { className: 'sim-table-wrap' }, [
        el('table', { className: 'sim-table' }, [
          el('thead', {}, [el('tr', {}, [el('th', { text: 'Campo' }), el('th', { text: 'Valor' }), el('th', { text: 'Ações' })])]),
          tbody,
        ]),
      ]),
    ]);
  }

  function renderAttachmentsView(req) {
    const fileInput = el('input', { type: 'file' });
    const descInput = el('input', { type: 'text', placeholder: 'Descrição opcional (ex: NF_001.pdf)', className: 'sim-input' });
    const addForm = el('form', {
      className: 'sim-inline-form',
      onsubmit: async (e) => {
        e.preventDefault();
        const f = fileInput.files && fileInput.files[0];
        const fileName = f ? f.name : descInput.value.trim();
        if (!fileName) return;
        const res = await api('/api/sim/request/attachment/add', {
          method: 'POST',
          body: JSON.stringify({
            id: req.id,
            fileName,
            description: descInput.value.trim() || fileName,
            size: f ? f.size : 0,
            user: actingUser,
          }),
        });
        replaceRequest(res.request);
        setStatus(`Anexo "${fileName}" adicionado (docId ${res.attachment.documentId}).`, 'success');
        void selectRequest(req.id);
      },
    }, [
      fileInput,
      descInput,
      el('button', { type: 'submit', className: 'button-small button-primary', text: '+ Adicionar anexo' }),
    ]);

    const list = el('ul', { className: 'sim-list' });
    if (!req.attachments.length) {
      list.append(el('li', { className: 'sim-muted', text: 'Nenhum anexo nesta solicitação.' }));
    } else {
      for (const a of req.attachments) {
        list.append(el('li', { className: 'sim-list-row' }, [
          el('div', {}, [
            el('strong', { text: `${a.description} ` }),
            el('span', { className: 'sim-muted', text: `(docId #${a.documentId} · ${a.fileName} · por ${a.uploadedBy})` }),
          ]),
          el('button', {
            type: 'button',
            className: 'button-small',
            text: 'Remover',
            onclick: async () => {
              const res = await api('/api/sim/request/attachment/remove', {
                method: 'POST',
                body: JSON.stringify({ id: req.id, documentId: a.documentId }),
              });
              replaceRequest(res.request);
              void selectRequest(req.id);
            },
          }),
        ]));
      }
    }

    return el('div', { className: 'sim-pane-pad' }, [
      el('p', { className: 'section-description', text: 'Anexos simulados ficam visíveis para hAPI.listAttachments() e parent.ECM.attachmentTable.getData().' }),
      addForm,
      list,
    ]);
  }

  function renderHistoryLogsView(req) {
    const histList = el('ol', { className: 'sim-timeline' });
    for (const h of [...req.history].reverse()) {
      histList.append(el('li', { className: `sim-timeline-item sim-h-${h.tipo}` }, [
        el('div', { className: 'sim-timeline-head' }, [
          el('span', { className: 'sim-badge', text: h.tipo }),
          el('strong', { text: h.usuario }),
          el('span', { className: 'sim-muted', text: new Date(h.em).toLocaleTimeString('pt-BR') }),
        ]),
        el('div', { className: 'sim-timeline-body', text: h.detalhe }),
        h.responsavel?.length ? el('div', { className: 'sim-muted', text: `Responsável: ${h.responsavel.join(', ')}` }) : null,
      ]));
    }

    const vistos = new Set();
    const logs = [...(req.logs || []), ...(state?.logs || [])]
      .filter((l) => {
        const key = `${l.em}|${l.origem}|${l.mensagem}`;
        if (vistos.has(key)) return false;
        vistos.add(key);
        return true;
      })
      .slice(-200)
      .reverse();
    const logPre = el('div', { className: 'sim-log-console' }, logs.length
      ? logs.map((l) => el('div', { className: `sim-log-line sim-log-${l.nivel}` }, [
        el('span', { className: 'sim-log-time', text: new Date(l.em).toLocaleTimeString('pt-BR') }),
        el('span', { className: 'sim-log-src', text: l.origem }),
        el('span', { className: 'sim-log-msg', text: l.mensagem }),
      ]))
      : [el('div', { className: 'sim-muted', text: 'Nenhum log emitido ainda.' })]);

    return el('div', { className: 'sim-pane-pad sim-split-2' }, [
      el('section', {}, [el('h4', { text: `Histórico da solicitação #${req.id}` }), histList]),
      el('section', {}, [el('h4', { text: 'Console de logs (log.info / warn / error)' }), logPre]),
    ]);
  }

  function renderDatasetsMocksView() {
    const dsNameInput = el('input', { type: 'text', id: 'sim-ds-name', className: 'sim-input', placeholder: 'Nome do dataset (ex: colleague ou dsMeuDataset)', value: lastDatasetResult?.nome || '' });
    const dsConstraintsInput = el('textarea', {
      id: 'sim-ds-constraints',
      className: 'sim-textarea',
      rows: '3',
      placeholder: 'Constraints opcionais, uma por linha:\nlogin=solicitante\nPAR_CODCOLIGADA=1',
    });

    const runBtn = el('button', {
      type: 'button',
      className: 'button-small button-primary',
      text: 'Executar dataset',
      onclick: async () => {
        const nome = dsNameInput.value.trim();
        if (!nome) return;
        const constraints = dsConstraintsInput.value
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean)
          .map((line) => {
            const idx = line.indexOf('=');
            if (idx === -1) return null;
            return {
              fieldName: line.slice(0, idx).trim(),
              initialValue: line.slice(idx + 1).trim(),
              finalValue: line.slice(idx + 1).trim(),
              constraintType: 1,
              likeSearch: false,
            };
          })
          .filter(Boolean);
        try {
          lastDatasetResult = await api('/api/sim/dataset/run', {
            method: 'POST',
            body: JSON.stringify({ nome, constraints, user: actingUser }),
          });
          render();
        } catch (err) {
          setStatus(err.message || 'Erro ao executar dataset.', 'error');
        }
      },
    });

    const mockNameInput = el('input', { type: 'text', id: 'sim-mock-name', className: 'sim-input', placeholder: 'Nome do dataset para mockar (ex: dsSTGConsultaRM)' });
    const mockJsonInput = el('textarea', {
      id: 'sim-mock-json',
      className: 'sim-textarea sim-mono',
      rows: '6',
      placeholder: '[\n  { "CODIGO": "01", "DESCRICAO": "Exemplo local" }\n]',
    });
    const mockSaveDisk = el('input', { type: 'checkbox', id: 'sim-mock-disk' });

    const saveMockBtn = el('button', {
      type: 'button',
      className: 'button-small button-primary',
      text: 'Salvar mock',
      onclick: async () => {
        const nome = mockNameInput.value.trim();
        if (!nome) return setStatus('Informe o nome do dataset do mock.', 'error');
        let parsed;
        try { parsed = JSON.parse(mockJsonInput.value); } catch (e) { return setStatus(`JSON inválido: ${e.message}`, 'error'); }
        try {
          const res = await api('/api/sim/mock/set', {
            method: 'POST',
            body: JSON.stringify({ nome, data: parsed, saveToProject: mockSaveDisk.checked }),
          });
          state.mocks = res.mocks;
          setStatus(`Mock "${nome}" salvo (${res.result.values.length} linha(s)).`, 'success');
          render();
        } catch (err) {
          setStatus(err.message || 'Erro ao salvar mock.', 'error');
        }
      },
    });

    const catalogItems = [
      ...['colleague', 'colleagueGroup', 'group', 'workflowProcess', 'processTask'].map((n) => ({ nome: n, badge: 'interno' })),
      ...(state?.project.datasets || []).map((d) => ({ nome: d.nome, badge: d.hasMock ? 'mock' : 'local-js' })),
      ...(state?.mocks || []).filter((m) => !(state?.project.datasets || []).some((d) => d.nome === m.nome)).map((m) => ({ nome: m.nome, badge: 'mock' })),
    ];

    const catalogList = el('ul', { className: 'sim-list' }, catalogItems.map((item) =>
      el('li', { className: 'sim-list-row' }, [
        el('button', {
          type: 'button',
          className: 'sim-link-btn',
          text: item.nome,
          onclick: () => {
            dsNameInput.value = item.nome;
            mockNameInput.value = item.nome;
            const existing = (state?.mocks || []).find((m) => m.nome === item.nome);
            if (existing) mockJsonInput.value = JSON.stringify(existing.values, null, 2);
          },
        }),
        el('span', { className: 'sim-badge', text: item.badge }),
      ]),
    ));

    const mockList = el('ul', { className: 'sim-list' }, (state?.mocks || []).length
      ? state.mocks.map((m) => el('li', { className: 'sim-list-row' }, [
        el('span', { text: `${m.nome} (${m.rowCount} linha(s))` }),
        el('div', { className: 'sim-row-actions' }, [
          el('button', {
            type: 'button',
            className: 'button-small',
            text: 'Editar',
            onclick: () => {
              mockNameInput.value = m.nome;
              mockJsonInput.value = JSON.stringify(m.values, null, 2);
            },
          }),
          el('button', {
            type: 'button',
            className: 'button-small',
            text: 'Remover',
            onclick: async () => {
              const res = await api('/api/sim/mock/remove', { method: 'POST', body: JSON.stringify({ nome: m.nome }) });
              state.mocks = res.mocks;
              setStatus(`Mock "${m.nome}" removido.`, 'info');
              render();
            },
          }),
        ]),
      ]))
      : [el('li', { className: 'sim-muted', text: 'Nenhum mock ativo. Crie um ao lado ou salve JSON em .fluigctl/sim/datasets/<nome>.json.' })]);

    let resultBox = null;
    if (lastDatasetResult) {
      const r = lastDatasetResult;
      const cols = r.columns || [];
      resultBox = el('div', { className: 'sim-ds-result' }, [
        el('div', { className: 'sim-ds-meta' }, [
          el('strong', { text: r.nome }),
          el('span', { className: 'sim-badge', text: r.fonte }),
          el('span', { className: 'sim-muted', text: `${(r.values || []).length} linha(s) · ${r.ms} ms` }),
        ]),
        r.erro ? el('p', { className: 'feedback', dataset: { tone: 'error' }, text: r.erro }) : null,
        cols.length
          ? el('div', { className: 'sim-table-wrap' }, [
            el('table', { className: 'sim-table' }, [
              el('thead', {}, [el('tr', {}, cols.map((c) => el('th', { text: c })))]),
              el('tbody', {}, (r.values || []).slice(0, 50).map((row) =>
                el('tr', {}, cols.map((c) => el('td', { text: row[c] == null ? '' : String(row[c]) }))),
              )),
            ]),
          ])
          : null,
      ]);
    }

    return el('div', { className: 'sim-pane-pad sim-ds-grid' }, [
      el('section', {}, [
        el('h4', { text: 'Datasets disponíveis' }),
        catalogList,
        el('h4', { text: 'Mocks ativos', className: 'sim-mt' }),
        mockList,
      ]),
      el('section', {}, [
        el('h4', { text: 'Executar dataset no sandbox' }),
        el('div', { className: 'sim-stack' }, [dsNameInput, dsConstraintsInput, runBtn]),
        resultBox,
        el('h4', { text: 'Cadastrar / editar mock JSON', className: 'sim-mt' }),
        el('div', { className: 'sim-stack' }, [
          mockNameInput,
          mockJsonInput,
          el('label', { className: 'sim-check' }, [mockSaveDisk, ' Salvar em .fluigctl/sim/datasets/ (persiste no projeto)']),
          saveMockBtn,
        ]),
      ]),
    ]);
  }

  function renderEmailsView() {
    const emails = state?.emails || [];
    if (!emails.length) {
      return el('div', { className: 'empty-state', text: 'Nenhum e-mail enviado ainda via notifier.notify(...).' });
    }
    const selected = emails.find((e) => e.id === selectedEmailId) || emails[emails.length - 1];
    selectedEmailId = selected.id;
    const iframe = el('iframe', {
      className: 'sim-email-frame',
      sandbox: '',
      title: 'Prévia do e-mail simulado',
      srcdoc: selected.corpoHtml,
    });
    return el('div', { className: 'sim-pane-pad sim-split-2' }, [
      el('ul', { className: 'sim-list' }, [...emails].reverse().map((m) =>
        el('li', {}, [
          el('button', {
            type: 'button',
            className: `sim-email-item${m.id === selected.id ? ' active' : ''}`,
            onclick: () => { selectedEmailId = m.id; render(); },
          }, [
            el('strong', { text: m.assunto }),
            el('span', { className: 'sim-muted', text: `Para: ${m.destinatarios.join(', ')} · ${m.templateId}` }),
          ]),
        ]),
      )),
      el('div', { className: 'sim-email-preview' }, [
        el('div', { className: 'sim-email-head' }, [
          el('strong', { text: selected.assunto }),
          el('span', { className: 'sim-muted', text: `De: ${selected.remetente} → Para: ${selected.destinatarios.join(', ')} · Template: ${selected.templateId}` }),
        ]),
        iframe,
      ]),
    ]);
  }

  // ---------------------------------------------------------------------------
  // Renderização principal

  function render() {
    container.replaceChildren();
    if (!state) {
      container.append(el('div', { className: 'empty-state', text: 'Carregando simulador local do Fluig…' }));
      return;
    }

    const req = currentRequest();
    const { processes, forms, users } = state.project;

    // 1. Barra superior do Simulador
    const procSelect = el('select', { id: 'sim-process-select', className: 'sim-select', 'aria-label': 'Processo para simular' }, [
      ...processes.map((p) => el('option', { value: p.key, text: `${p.name || p.processId} (${p.key}.process)` })),
      el('option', { value: '__form__', text: '— Formulário avulso (sem diagrama) —' }),
    ]);
    if (req && req.processKey) procSelect.value = req.processKey;

    const formSelect = el('select', { id: 'sim-form-select', className: 'sim-select', 'aria-label': 'Formulário vinculado' }, [
      el('option', { value: '', text: '(Automático do processo)' }),
      ...forms.map((f) => el('option', { value: f.folder, text: `${f.name} (${f.folder})` })),
    ]);
    if (req?.formFolder) formSelect.value = req.formFolder;
    formSelect.addEventListener('change', async () => {
      if (req && formSelect.value) {
        const res = await api('/api/sim/request/form', {
          method: 'POST',
          body: JSON.stringify({ id: req.id, formFolder: formSelect.value }),
        });
        replaceRequest(res.request);
        activeFrameUrl = res.frameUrl || activeFrameUrl;
        setStatus(`Formulário da solicitação #${req.id} alterado para ${formSelect.value}.`, 'info');
        render();
      }
    });

    const userSelect = el('select', {
      id: 'sim-user-select',
      className: 'sim-select',
      'aria-label': 'Atuando como usuário',
      onchange: async (e) => {
        actingUser = e.target.value;
        if (req) await selectRequest(req.id);
        else render();
      },
    }, users.map((u) => el('option', { value: u.login, text: `${u.login} (${u.name})` })));
    userSelect.value = actingUser;

    const addUserBtn = el('button', {
      type: 'button',
      className: 'button-small',
      text: '+ Usuário',
      title: 'Adicionar usuário simulado para colleague / mecanismos',
      onclick: async () => {
        const login = window.prompt('Login do usuário simulado (ex: maria.silva):');
        if (!login || !login.trim()) return;
        const grupos = window.prompt('Grupos separados por vírgula (ex: aprovadores, suporte_processos):', '') || '';
        const res = await api('/api/sim/user/add', {
          method: 'POST',
          body: JSON.stringify({
            login: login.trim(),
            groups: grupos.split(',').map((g) => g.trim()).filter(Boolean),
          }),
        });
        state.project.users = res.users;
        actingUser = res.user.login;
        setStatus(`Usuário "${res.user.login}" adicionado ao colleague simulado.`, 'success');
        render();
      },
    });

    const conn = getConnection?.();
    const canRemote = !!(state.remote?.available || conn?.server);
    const remoteCheck = el('input', {
      type: 'checkbox',
      id: 'sim-remote-toggle',
      checked: !!state.remote?.enabled,
      disabled: !canRemote,
      onchange: (e) => void toggleRemoteDatasets(e.target.checked),
    });

    const sgBadge = el('span', {
      className: 'sim-badge',
      title: state.styleGuide?.cached
        ? `Style Guide real em cache (${state.styleGuide.origem})`
        : 'Usando tema/FLUIGC embutido offline. Rode "fluigctl form bootstrap --server <alias>" se quiser o Style Guide idêntico ao servidor.',
      text: state.styleGuide?.cached ? 'Style Guide: cache real' : 'Style Guide: fallback offline',
    });

    const topbar = el('header', { className: 'sim-topbar' }, [
      el('div', { className: 'sim-topbar-row' }, [
        el('div', { className: 'sim-field' }, [el('label', { for: 'sim-process-select', text: 'Processo' }), procSelect]),
        el('div', { className: 'sim-field' }, [el('label', { for: 'sim-form-select', text: 'Formulário' }), formSelect]),
        el('div', { className: 'sim-field' }, [
          el('label', { for: 'sim-user-select', text: 'Atuando como' }),
          el('div', { className: 'sim-inline-group' }, [userSelect, addUserBtn]),
        ]),
        el('div', { className: 'sim-topbar-actions' }, [
          el('button', { id: 'sim-start-btn', type: 'button', className: 'button-primary', text: '+ Nova solicitação', onclick: () => void startNewRequest() }),
          el('button', { type: 'button', className: 'button-small', text: 'Atualizar', onclick: () => void loadState({ keepSelection: true }) }),
          el('button', {
            type: 'button',
            className: 'button-small',
            text: 'Limpar sessão',
            onclick: async () => {
              state = await api('/api/sim/reset', { method: 'POST', body: JSON.stringify({}) });
              activeRequestId = null;
              activeFrameUrl = '';
              activeProcess = null;
              validationHtml = '';
              setStatus('Sessão do simulador reiniciada.', 'info');
              render();
            },
          }),
        ]),
      ]),
      el('div', { className: 'sim-topbar-meta' }, [
        sgBadge,
        el('label', { className: 'sim-check', title: canRemote ? 'Usa a Conexão Fluig selecionada (somente leitura) para datasets que não existam localmente nem nos mocks' : 'Selecione uma Conexão Fluig no Contexto para habilitar fallback remoto' }, [
          remoteCheck,
          ` Fallback remoto de datasets${state.remote?.server ? ` (${state.remote.server})` : conn?.server ? ` (${conn.server})` : ''}`,
        ]),
        el('span', { className: 'sim-muted', text: `${processes.length} processo(s) · ${forms.length} formulário(s) · ${state.project.datasets.length} dataset(s) locais` }),
      ]),
    ]);

    const statusEl = el('p', {
      id: 'sim-status',
      className: 'feedback',
      role: 'status',
      'aria-live': 'polite',
      dataset: { tone: statusTone },
      hidden: !statusMessage,
      text: statusMessage,
    });

    // 2. Sidebar esquerda: Central de Tarefas (Solicitações + Pulo de etapas)
    const reqList = el('ul', { className: 'sim-req-list' }, state.requests.length
      ? state.requests.map((r) => el('li', {}, [
        el('button', {
          type: 'button',
          className: `sim-req-card${r.id === activeRequestId ? ' active' : ''}`,
          onclick: () => void selectRequest(r.id),
        }, [
          el('div', { className: 'sim-req-card-head' }, [
            el('strong', { text: `#${r.id} · ${r.processName}` }),
            el('span', { className: `sim-status-pill sim-st-${r.status}`, text: r.status === 'open' ? 'Aberta' : r.status === 'completed' ? 'Finalizada' : r.status === 'cancelled' ? 'Cancelada' : 'Erro' }),
          ]),
          el('div', { className: 'sim-req-card-sub', text: `${r.currentStateName} (${r.currentState})` }),
          el('div', { className: 'sim-muted', text: r.assignees.length ? `Resp.: ${r.assignees.join(', ')}` : 'Sem responsável' }),
        ]),
      ]))
      : [el('li', { className: 'sim-muted sim-pad-sm', text: 'Nenhuma solicitação criada. Clique em "+ Nova solicitação".' })]);

    let jumpBox = null;
    if (req && activeProcess?.states?.length) {
      const jumpStates = activeProcess.states.filter((s) => ['start', 'human', 'timer', 'conditional', 'signal', 'end'].includes(s.kind));
      jumpBox = el('section', { className: 'sim-jump-box' }, [
        el('h4', { text: 'Atividades (ir direto)' }),
        el('ul', { className: 'sim-jump-list' }, jumpStates.map((st) =>
          el('li', {}, [
            el('button', {
              type: 'button',
              className: `sim-jump-btn${st.sequence === req.currentState ? ' current' : req.visitedStates.includes(st.sequence) ? ' visited' : ''}`,
              onclick: () => void jumpTo(st.sequence),
            }, [
              el('span', { className: 'sim-mono', text: String(st.sequence) }),
              el('span', { text: st.name }),
            ]),
          ]),
        )),
      ]);
    }

    const sidebar = el('aside', { className: 'sim-sidebar' }, [
      el('h3', { text: 'Central de Tarefas' }),
      reqList,
      jumpBox,
    ]);

    // 3. Área principal
    const main = el('section', { className: 'sim-main' });

    const subtabs = [
      { id: 'form', label: 'Formulário' },
      { id: 'diagram', label: 'Fluxo' },
      { id: 'card', label: `Card (${req ? Object.keys(req.cardData || {}).length : 0})` },
      { id: 'attachments', label: `Anexos (${req ? req.attachments.length : 0})` },
      { id: 'history', label: `Histórico & Logs (${req ? req.history.length : 0})` },
      { id: 'datasets', label: `Datasets & Mocks (${state.mocks.length})` },
      { id: 'emails', label: `E-mails (${state.emails.length})` },
    ];

    const subtabBar = el('div', { className: 'sim-subtabs', role: 'tablist' }, subtabs.map((t) =>
      el('button', {
        type: 'button',
        role: 'tab',
        'aria-selected': String(activeSubtab === t.id),
        className: `sim-subtab${activeSubtab === t.id ? ' active' : ''}`,
        text: t.label,
        onclick: () => { activeSubtab = t.id; render(); },
      }),
    ));

    if (!req && !['datasets', 'emails'].includes(activeSubtab)) {
      main.append(
        subtabBar,
        el('div', { className: 'empty-state sim-empty-hero' }, [
          el('h3', { text: 'Simulador local do Fluig' }),
          el('p', { text: 'Escolha um processo ou formulário acima e clique em "+ Nova solicitação" para executar displayFields, enableFields, validateForm, gateways, service tasks, mecanismos e datasets localmente — sem precisar subir um fluig localdev.' }),
        ]),
      );
    } else {
      if (req) {
        const modeSelect = el('select', {
          className: 'sim-select sim-select-compact',
          'aria-label': 'Modo do formulário',
          onchange: async (e) => {
            formModeOverride = e.target.value;
            await selectRequest(req.id);
          },
        }, [
          el('option', { value: '', text: 'Modo: Auto' }),
          el('option', { value: 'ADD', text: 'Modo: ADD' }),
          el('option', { value: 'MOD', text: 'Modo: MOD' }),
          el('option', { value: 'VIEW', text: 'Modo: VIEW' }),
        ]);
        modeSelect.value = formModeOverride;

        const needsAssume = req.status === 'open' && req.assumedBy !== actingUser;
        main.append(el('div', { className: 'sim-req-header' }, [
          el('div', {}, [
            el('div', { className: 'sim-req-title' }, [
              el('strong', { text: `Solicitação #${req.id} · ${req.processName}` }),
              el('span', { className: `sim-status-pill sim-st-${req.status}`, text: `${req.currentStateName} (${req.currentState})` }),
            ]),
            el('div', { className: 'sim-muted', text: `Atribuída a: ${req.assignees.join(', ') || '—'}${req.assumedBy ? ` · Assumida por: ${req.assumedBy}` : ''} · Solicitante: ${req.requester}` }),
          ]),
          el('div', { className: 'sim-req-header-actions' }, [
            needsAssume ? el('button', { type: 'button', className: 'button-small', text: `Assumir como ${actingUser}`, onclick: () => void assumeCurrentTask() }) : null,
            modeSelect,
            el('button', { type: 'button', className: 'button-small', text: 'Recarregar form', title: 'Re-executa displayFields/enableFields e recarrega arquivos do disco', onclick: () => void selectRequest(req.id) }),
          ]),
        ]));
      }

      main.append(subtabBar);

      if (activeSubtab === 'datasets') {
        main.append(renderDatasetsMocksView());
      } else if (activeSubtab === 'emails') {
        main.append(renderEmailsView());
      } else if (req && activeSubtab === 'diagram') {
        main.append(renderDiagramView(req));
      } else if (req && activeSubtab === 'card') {
        main.append(renderCardDataView(req));
      } else if (req && activeSubtab === 'attachments') {
        main.append(renderAttachmentsView(req));
      } else if (req && activeSubtab === 'history') {
        main.append(renderHistoryLogsView(req));
      } else if (req) {
        // Sub-aba Formulário
        if (validationHtml) {
          const valBox = el('div', { className: 'sim-validation-error', role: 'alert' }, [
            el('div', { className: 'sim-validation-head' }, [
              el('strong', { text: 'Erro ao salvar dados do formulário' }),
              el('button', { type: 'button', className: 'button-small', text: 'Fechar', onclick: () => { validationHtml = ''; render(); } }),
            ]),
            el('pre', { className: 'sim-validation-body', text: validationHtml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() }),
          ]);
          main.append(valBox);
        }

        const actionBar = el('div', { className: 'sim-action-bar' });
        if (req.status === 'open') {
          const commentInput = el('input', {
            id: 'sim-move-comment',
            type: 'text',
            className: 'sim-input',
            placeholder: 'Comentário da movimentação (opcional)…',
          });
          let targetSelect = null;
          if (req.pendingChoices && req.pendingChoices.length > 1) {
            targetSelect = el('select', { id: 'sim-target-select', className: 'sim-select', 'aria-label': 'Atividade de destino' }, [
              el('option', { value: '', text: 'Escolha o destino…' }),
              ...req.pendingChoices.map((c) => el('option', { value: String(c.sequence), text: `${c.flowName ? `${c.flowName} → ` : ''}${c.name} (${c.sequence})` })),
            ]);
          }
          const skipInput = el('input', { type: 'checkbox', id: 'sim-skip-validate' });
          actionBar.append(
            ...[
            commentInput,
            targetSelect,
            el('label', { className: 'sim-check', title: 'Pula validateForm e beforeSendValidate para testar fluxos rapidamente' }, [skipInput, ' Pular validação']),
            el('button', { type: 'button', className: 'button-small', text: 'Salvar rascunho', onclick: () => void saveDraft() }),
            req.waitingTrigger
              ? el('button', { type: 'button', className: 'button-primary', text: 'Disparar evento / avançar', onclick: () => void triggerPausedEvent() })
              : el('button', { id: 'sim-move-btn', type: 'button', className: 'button-primary', text: req.processKey === '__form__' ? 'Validar e salvar' : 'Enviar / Movimentar', onclick: () => void submitMove() }),
            el('button', { type: 'button', className: 'button-small', text: 'Cancelar', onclick: () => void cancelCurrentRequest() }),
            ].filter(Boolean),
          );
        } else {
          actionBar.append(el('span', { className: 'sim-muted', text: `Solicitação encerrada (${req.status}). Use "Atividades (ir direto)" na lateral para reabrir em qualquer etapa.` }));
        }

        const iframe = el('iframe', {
          id: 'sim-form-iframe',
          className: 'sim-form-iframe',
          title: 'Formulário simulado do Fluig',
          src: activeFrameUrl || 'about:blank',
        });

        main.append(actionBar, iframe);
      }
    }

    const body = el('div', { className: 'sim-layout' }, [sidebar, main]);
    container.append(topbar, statusEl, body);
  }

  return {
    show() {
      void loadState({ keepSelection: true });
    },
    hide() {},
    refresh() {
      void loadState({ keepSelection: true });
    },
  };
}
