import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import type { Socket } from 'node:net';
import { dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';

import { baseSemSufixo, indicesDeFilho, proximoIndice } from '../form/frame-api.js';
import type { FluigSimulator, SimRequest } from './engine.js';
import type { EfeitosDisplayFields, SimAttachment, SimDatasetConstraint } from './rhino-shims.js';
import { resolverAssetStyleGuideOuFallback } from './style-guide-fallback.js';

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.eot': 'application/vnd.ms-fontobject',
};

function literal(valor: unknown): string {
  return JSON.stringify(valor)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function within(root: string, file: string): boolean {
  const r = relative(root, file);
  return r !== '..' && !r.startsWith('../') && !isAbsolute(r);
}

function resolverAssetDoForm(formRoot: string, input: string): string | undefined {
  if (!input || input.includes('\0') || isAbsolute(input) || /%2e|%2f|%5c/i.test(input)) return undefined;
  let name: string;
  try { name = decodeURIComponent(input); } catch { return undefined; }
  if (name.includes('\0') || name.split('/').some((p) => !p || p === '.' || p === '..')) return undefined;
  let rootReal: string;
  let fileReal: string;
  try {
    rootReal = realpathSync(formRoot);
    fileReal = realpathSync(resolve(rootReal, name));
  } catch {
    return undefined;
  }
  if (!within(rootReal, fileReal)) return undefined;
  try {
    return statSync(fileReal).isFile() ? fileReal : undefined;
  } catch {
    return undefined;
  }
}

async function lerCorpoJson(req: IncomingMessage, limite = 256 * 1024): Promise<unknown> {
  const partes: Buffer[] = [];
  let total = 0;
  for await (const p of req) {
    const buf = Buffer.isBuffer(p) ? p : Buffer.from(p as Uint8Array);
    total += buf.length;
    if (total > limite) throw new Error('Corpo excedeu limite permitido.');
    partes.push(buf);
  }
  return JSON.parse(Buffer.concat(partes).toString('utf8'));
}

function scriptRuntimeDoForm(opcoes: {
  token: string;
  req: SimRequest;
  user: string;
  mode: 'ADD' | 'MOD' | 'VIEW';
  efeitos: EfeitosDisplayFields;
  errosEventos: string[];
  attachments: SimAttachment[];
  embedderOrigin?: string;
}): string {
  const payload = literal({
    token: opcoes.token,
    requestId: opcoes.req.id,
    cardDocumentId: opcoes.req.cardDocumentId,
    processId: opcoes.req.processId,
    atividade: opcoes.req.currentState,
    modo: opcoes.mode,
    usuario: opcoes.user,
    cardData: opcoes.efeitos.cardData,
    hiddenFields: opcoes.efeitos.hiddenFields,
    shownFields: opcoes.efeitos.shownFields,
    hiddenIds: opcoes.efeitos.hiddenIds,
    shownIds: opcoes.efeitos.shownIds,
    disabledFields: opcoes.efeitos.disabledFields,
    enabledFields: opcoes.efeitos.enabledFields,
    attachments: opcoes.attachments,
    errosEventos: opcoes.errosEventos,
    embedderOrigin: opcoes.embedderOrigin ?? '*',
  });

  return `(function () {
  var SIM = ${payload};
  window.__fluigSim = SIM;
  window.__fluigPreviewWCMAPI = window.WCMAPI = {
    user: SIM.usuario,
    userCode: SIM.usuario,
    userLogin: SIM.usuario,
    tenantCode: '1',
    organizationId: '1',
    serverURL: location.origin,
    getServerURL: function () { return location.origin; },
    getTenantCode: function () { return '1'; },
    getUser: function () { return SIM.usuario; },
    getUserCode: function () { return SIM.usuario; },
    getUserLogin: function () { return SIM.usuario; },
    isMobileAppMode: function () { return false; }
  };
  window.WKNumState = String(SIM.atividade);
  window.WKUser = String(SIM.usuario);
  window.WKMode = String(SIM.modo);
  window.WKNumProces = String(SIM.requestId);
  window.WKCompany = '1';
  window.WKCardId = String(SIM.cardDocumentId);
  window.WKDef = String(SIM.processId);

  window.getAtividade = function () { return String(SIM.atividade); };
  window.getMode = function () { return String(SIM.modo); };
  window.getUser = function () { return String(SIM.usuario); };

  var NOMES_CTX = ['WKNumState', 'WKUser', 'WKMode', 'WKNumProces', 'WKCompany', 'WKCardId', 'WKDef'];
  function getValue(nome) {
    if (NOMES_CTX.indexOf(nome) !== -1) return window[nome] || '';
    var radios = document.querySelectorAll('input[type="radio"][name="' + nome + '"]');
    if (radios.length > 0) {
      for (var r = 0; r < radios.length; r++) if (radios[r].checked) return String(radios[r].value);
      return '';
    }
    var el = document.querySelector('[name="' + nome + '"]');
    if (!el) return '';
    if (el.type === 'checkbox') return el.checked ? (el.value || 'on') : '';
    return String(el.value == null ? '' : el.value);
  }
  function setValue(nome, valor) {
    if (NOMES_CTX.indexOf(nome) !== -1) return;
    var val = valor == null ? '' : String(valor);
    var radios = document.querySelectorAll('input[type="radio"][name="' + nome + '"]');
    if (radios.length > 0) {
      for (var r = 0; r < radios.length; r++) radios[r].checked = (radios[r].value === val);
      return;
    }
    var el = document.querySelector('[name="' + nome + '"]');
    if (!el) {
      el = document.createElement('input');
      el.type = 'hidden';
      el.name = nome;
      var formEl = document.querySelector('form[name="form"]') || document.querySelector('form') || document.body;
      if (formEl) formEl.appendChild(el);
    }
    if (el.type === 'checkbox') {
      el.checked = (val === 'on' || val === 'true' || val === el.value) && val !== '' && val !== 'false';
    } else {
      el.value = val;
    }
  }
  window.getValue = getValue;
  window.setValue = setValue;

  var baseSemSufixo = ${baseSemSufixo.toString()};
  var proximoIndice = ${proximoIndice.toString()};
  var indicesDeFilho = ${indicesDeFilho.toString()};

  function temNomeSemSufixo(linha) {
    var campos = linha.querySelectorAll('[name]');
    for (var i = 0; i < campos.length; i++) {
      var nome = campos[i].getAttribute('name') || '';
      if (nome && baseSemSufixo(nome) === nome) return true;
    }
    return false;
  }
  function nomesDaTabela(tabela) {
    var campos = tabela.querySelectorAll('[name]');
    var nomes = [];
    for (var i = 0; i < campos.length; i++) nomes.push(campos[i].getAttribute('name') || '');
    return nomes;
  }
  function adicionarLinhaPaiFilho(tablename, indiceForcado) {
    var tabela = document.querySelector('table[tablename="' + tablename + '"]');
    if (!tabela) return null;
    var tbody = tabela.querySelector('tbody') || tabela;
    var linhas = tbody.querySelectorAll('tr');
    var modelo = null;
    for (var i = linhas.length - 1; i >= 0; i--) {
      if (temNomeSemSufixo(linhas[i])) { modelo = linhas[i]; break; }
    }
    if (!modelo) return null;
    modelo.style.display = 'none';
    modelo.setAttribute('data-fluig-template-row', 'true');
    var n = indiceForcado || proximoIndice(nomesDaTabela(tabela));
    var clone = modelo.cloneNode(true);
    clone.removeAttribute('data-fluig-template-row');
    var campos = clone.querySelectorAll('[name]');
    for (var j = 0; j < campos.length; j++) {
      var el = campos[j];
      var base = baseSemSufixo(el.getAttribute('name') || '');
      el.setAttribute('name', base + '___' + n);
      var id = el.getAttribute('id');
      if (id) el.setAttribute('id', baseSemSufixo(id) + '___' + n);
      if (el.type === 'checkbox' || el.type === 'radio') el.checked = false;
      else el.value = '';
    }
    var labels = clone.querySelectorAll('label[for]');
    for (var k = 0; k < labels.length; k++) {
      var lf = labels[k].getAttribute('for');
      if (lf) labels[k].setAttribute('for', baseSemSufixo(lf) + '___' + n);
    }
    clone.style.display = '';
    tbody.appendChild(clone);
    return n;
  }
  window.wdkAddChild = function (tablename) { return adicionarLinhaPaiFilho(tablename); };
  window.fnWdkRemoveChild = function (el) {
    var linha = el && el.closest ? el.closest('tr') : null;
    if (linha && linha.remove) linha.remove();
  };
  window.form = {
    getValue: getValue,
    setValue: setValue,
    getFormMode: function () { return SIM.modo; },
    getChildrenIndexes: function (tablename) {
      var tabela = document.querySelector('table[tablename="' + tablename + '"]');
      return tabela ? indicesDeFilho(nomesDaTabela(tabela)) : [];
    }
  };

  // Ponte de Datasets (suporta assíncrono com callbacks E síncrono como vcXMLRPC.js)
  window.ConstraintType = { MUST: 1, SHOULD: 2, MUST_NOT: 3 };
  window.DatasetFactory = {
    createConstraint: function (fieldName, initialValue, finalValue, constraintType, likeSearch) {
      return {
        fieldName: String(fieldName || ''),
        initialValue: initialValue == null ? '' : String(initialValue),
        finalValue: finalValue == null ? '' : String(finalValue),
        constraintType: Number(constraintType || 1),
        likeSearch: !!likeSearch
      };
    },
    getDataset: function (nome, fields, constraints, sortFields, callbacks) {
      var body = JSON.stringify({
        nome: String(nome || ''),
        fields: Array.isArray(fields) ? fields : null,
        constraints: Array.isArray(constraints) ? constraints : null,
        sortFields: Array.isArray(sortFields) ? sortFields : null,
        user: SIM.usuario
      });
      var url = '/dataset/' + SIM.token;
      if (callbacks && (typeof callbacks.success === 'function' || typeof callbacks.error === 'function')) {
        fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: body })
          .then(function (r) { return r.json(); })
          .then(function (res) {
            if (res && res.error && !res.values) {
              if (callbacks.error) callbacks.error(new Error(res.error));
            } else if (callbacks.success) {
              callbacks.success({ columns: (res && res.columns) || [], values: (res && res.values) || [] });
            }
          })
          .catch(function (err) {
            if (callbacks.error) callbacks.error(err);
          });
        return;
      }
      // Chamada síncrona legada
      try {
        var xhr = new XMLHttpRequest();
        xhr.open('POST', url, false);
        xhr.setRequestHeader('content-type', 'application/json');
        xhr.send(body);
        var parsed = JSON.parse(xhr.responseText || '{}');
        return { columns: parsed.columns || [], values: parsed.values || [] };
      } catch (e) {
        return { columns: [], values: [] };
      }
    }
  };

  // Ponte de anexos compatível com attachments.js
  var simAttachments = (SIM.attachments || []).slice();
  window.ECM = window.ECM || {};
  window.ECM.attachmentTable = {
    getData: function () {
      return simAttachments.map(function (a) {
        return {
          documentId: a.documentId,
          description: a.description,
          physicalFileName: a.fileName,
          fileName: a.fileName,
          size: a.size
        };
      });
    }
  };
  window.JSInterface = window.JSInterface || {
    showCamera: function (param) {
      var fileInput = document.getElementById('ecm-navigation-inputFile-clone');
      if (fileInput) {
        fileInput.setAttribute('data-fluig-desc', param || '');
        fileInput.click();
      }
    }
  };

  function hidratarCardEEventos() {
    // 1. Garante input de upload simulado para attachments.js
    if (!document.getElementById('ecm-navigation-inputFile-clone')) {
      var up = document.createElement('input');
      up.type = 'file';
      up.id = 'ecm-navigation-inputFile-clone';
      up.style.display = 'none';
      up.addEventListener('change', function () {
        var f = up.files && up.files[0];
        if (!f) return;
        var desc = up.getAttribute('data-fluig-desc') || f.name;
        fetch('/attachment/' + SIM.token + '/' + SIM.requestId, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ fileName: f.name, description: desc, size: f.size, user: SIM.usuario })
        })
          .then(function (r) { return r.json(); })
          .then(function (att) {
            if (att && att.documentId) {
              simAttachments.push(att);
              try {
                parent.postMessage({ type: 'fluig-sim:attachment-added', requestId: SIM.requestId, attachment: att }, SIM.embedderOrigin);
              } catch (e) {}
            }
          });
        up.value = '';
      });
      document.body.appendChild(up);
    }

    // 2. Esconde linhas modelo das tabelas pai-filho e recria linhas salvas no cardData
    var tabelas = document.querySelectorAll('table[tablename]');
    for (var ti = 0; ti < tabelas.length; ti++) {
      var tab = tabelas[ti];
      var tabName = tab.getAttribute('tablename');
      var tbody = tab.querySelector('tbody') || tab;
      var trs = tbody.querySelectorAll('tr');
      var modelo = null;
      for (var ri = trs.length - 1; ri >= 0; ri--) {
        if (temNomeSemSufixo(trs[ri])) { modelo = trs[ri]; break; }
      }
      if (!modelo) continue;
      modelo.style.display = 'none';
      modelo.setAttribute('data-fluig-template-row', 'true');
      var bases = [];
      var mCampos = modelo.querySelectorAll('[name]');
      for (var ci = 0; ci < mCampos.length; ci++) {
        var bn = baseSemSufixo(mCampos[ci].getAttribute('name') || '');
        if (bn) bases.push(bn);
      }
      var indices = [];
      for (var k in SIM.cardData) {
        var m = /^(.+)___(\\d+)$/.exec(k);
        if (m && bases.indexOf(m[1]) !== -1) {
          var num = Number(m[2]);
          if (indices.indexOf(num) === -1) indices.push(num);
        }
      }
      indices.sort(function (a, b) { return a - b; });
      for (var ii = 0; ii < indices.length; ii++) {
        adicionarLinhaPaiFilho(tabName, indices[ii]);
      }
    }

    // 3. Preenche todos os valores de cardData
    for (var campo in SIM.cardData) {
      if (!Object.prototype.hasOwnProperty.call(SIM.cardData, campo)) continue;
      var val = SIM.cardData[campo];
      var radios = document.querySelectorAll('input[type="radio"][name="' + campo + '"]');
      if (radios.length > 0) {
        for (var r = 0; r < radios.length; r++) radios[r].checked = (radios[r].value === val);
        continue;
      }
      var el = document.querySelector('[name="' + campo + '"]');
      if (!el) {
        // Campo de controle sem input no DOM: cria hidden para ficar legível via getValue()
        if (!/___\\d+$/.test(campo)) {
          var hid = document.createElement('input');
          hid.type = 'hidden';
          hid.name = campo;
          hid.value = val;
          var formEl = document.querySelector('form[name="form"]') || document.querySelector('form') || document.body;
          if (formEl) formEl.appendChild(hid);
        }
        continue;
      }
      if (el.type === 'checkbox') {
        el.checked = (val === 'on' || val === 'true' || val === el.value) && val !== '' && val !== 'false';
      } else if (el.tagName === 'SELECT') {
        el.value = val;
        if (el.value !== val && val !== '') {
          // Guarda o valor pendente caso o select seja populado por dataset depois
          el.setAttribute('data-sim-saved-value', val);
        }
      } else {
        el.value = val;
      }
    }

    // 4. Aplica visibilidade e habilitação vindas de displayFields / enableFields
    (SIM.hiddenFields || []).forEach(function (name) {
      var els = document.querySelectorAll('[name="' + name + '"]');
      for (var i = 0; i < els.length; i++) els[i].style.display = 'none';
    });
    (SIM.shownFields || []).forEach(function (name) {
      var els = document.querySelectorAll('[name="' + name + '"]');
      for (var i = 0; i < els.length; i++) els[i].style.display = '';
    });
    (SIM.hiddenIds || []).forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.style.display = 'none';
    });
    (SIM.shownIds || []).forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.style.display = '';
    });
    (SIM.disabledFields || []).forEach(function (name) {
      var els = document.querySelectorAll('[name="' + name + '"]');
      for (var i = 0; i < els.length; i++) {
        els[i].disabled = true;
        els[i].setAttribute('data-sim-disabled', 'true');
      }
    });
    (SIM.enabledFields || []).forEach(function (name) {
      var els = document.querySelectorAll('[name="' + name + '"]');
      for (var i = 0; i < els.length; i++) els[i].disabled = false;
    });

    // 5. Em modo VIEW, trava inputs/selects/textareas como somente leitura visual
    if (SIM.modo === 'VIEW') {
      var controles = document.querySelectorAll('input:not([type="hidden"]), select, textarea');
      for (var vi = 0; vi < controles.length; vi++) {
        var c = controles[vi];
        if (c.id === 'ecm-navigation-inputFile-clone') continue;
        c.disabled = true;
        c.readOnly = true;
      }
    }

    // 6. Exibe banner se displayFields / enableFields lançou erro
    if (SIM.errosEventos && SIM.errosEventos.length > 0) {
      var banner = document.createElement('div');
      banner.style.cssText = 'margin:0 0 12px;padding:10px 14px;border-radius:6px;background:#fef2f2;border:1px solid #fecaca;color:#991b1b;font-size:13px;';
      banner.innerHTML = '<strong>Erro nos eventos de servidor do formulário:</strong><ul style="margin:6px 0 0 18px;padding:0">' +
        SIM.errosEventos.map(function (e) { return '<li>' + String(e).replace(/</g, '&lt;') + '</li>'; }).join('') + '</ul>';
      document.body.insertBefore(banner, document.body.firstChild);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', hidratarCardEEventos, { once: true });
  } else {
    hidratarCardEEventos();
  }

  // Coleta todos os campos preenchidos no DOM quando o Simulador pede (Enviar / Salvar)
  function coletarCampos() {
    var out = {};
    var formEl = document.querySelector('form[name="form"]') || document.querySelector('form') || document.body;
    if (!formEl) return out;
    var els = formEl.querySelectorAll('input[name], select[name], textarea[name]');
    var radiosVistos = {};
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (el.closest && el.closest('[data-fluig-template-row="true"]')) continue;
      var name = el.getAttribute('name');
      if (!name) continue;
      if (el.type === 'radio') {
        if (!(name in radiosVistos)) {
          radiosVistos[name] = true;
          out[name] = '';
        }
        if (el.checked) out[name] = el.value;
      } else if (el.type === 'checkbox') {
        out[name] = el.checked ? (el.value || 'on') : '';
      } else {
        out[name] = el.value == null ? '' : String(el.value);
      }
    }
    return out;
  }

  window.addEventListener('message', function (ev) {
    var data = ev.data;
    if (!data || typeof data !== 'object' || data.type !== 'fluig-sim:collect') return;
    var nonce = data.nonce;
    var nextState = data.nextState;
    var skipBeforeSend = !!data.skipBeforeSend;
    try {
      if (!skipBeforeSend && typeof window.beforeSendValidate === 'function') {
        var res = window.beforeSendValidate(SIM.atividade, nextState);
        if (res === false) {
          ev.source.postMessage({
            type: 'fluig-sim:collected',
            nonce: nonce,
            ok: false,
            validationError: 'beforeSendValidate() retornou false.'
          }, ev.origin === 'null' ? '*' : ev.origin);
          return;
        }
      }
      var fields = coletarCampos();
      ev.source.postMessage({
        type: 'fluig-sim:collected',
        nonce: nonce,
        ok: true,
        fields: fields
      }, ev.origin === 'null' ? '*' : ev.origin);
    } catch (erro) {
      ev.source.postMessage({
        type: 'fluig-sim:collected',
        nonce: nonce,
        ok: false,
        validationError: (erro && erro.message) ? erro.message : String(erro)
      }, ev.origin === 'null' ? '*' : ev.origin);
    }
  });
})();`;
}

function montarHtmlDoFrame(opcoes: {
  htmlOriginal: string;
  token: string;
  req: SimRequest;
  user: string;
  mode: 'ADD' | 'MOD' | 'VIEW';
  efeitos: EfeitosDisplayFields;
  errosEventos: string[];
  embedderOrigin?: string;
}): string {
  const baseTag = `<base href="/asset/${opcoes.token}/${opcoes.req.id}/">`;
  const runtimeTag = `<script>${scriptRuntimeDoForm({
    token: opcoes.token,
    req: opcoes.req,
    user: opcoes.user,
    mode: opcoes.mode,
    efeitos: opcoes.efeitos,
    errosEventos: opcoes.errosEventos,
    attachments: opcoes.req.attachments,
    ...(opcoes.embedderOrigin ? { embedderOrigin: opcoes.embedderOrigin } : {}),
  })}</script>`;

  let html = opcoes.htmlOriginal;
  if (/<head([^>]*)>/i.test(html)) {
    html = html.replace(/<head([^>]*)>/i, `<head$1>${baseTag}${runtimeTag}`);
  } else {
    html = `<!doctype html><html><head>${baseTag}${runtimeTag}</head><body>${html}</body></html>`;
  }

  // Injeta customHTML produzido por displayFields no final do body (como no Fluig real)
  if (opcoes.efeitos.customHtml.trim()) {
    const bloco = `\n<!-- fluig-sim: displayFields customHTML -->\n${opcoes.efeitos.customHtml}\n`;
    if (/<\/body>/i.test(html)) {
      html = html.replace(/<\/body>/i, `${bloco}</body>`);
    } else {
      html += bloco;
    }
  }
  return html;
}

export interface SimFrameHost {
  origin: string;
  port: number;
  token: string;
  frameUrl(requestId: number, opcoes?: { user?: string; mode?: 'ADD' | 'MOD' | 'VIEW'; rev?: number }): string;
  close(): Promise<void>;
}

/** Inicia o servidor HTTP isolado de frames de formulário do simulador em `127.0.0.1`. */
export async function startSimFrameHost(
  simulator: FluigSimulator,
  opcoes: { cacheDir?: string; embedderOrigin?: string } = {},
): Promise<SimFrameHost> {
  const token = randomBytes(24).toString('hex');
  const sockets = new Set<Socket>();

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const path = url.pathname;

      // 1. Style Guide (cache real do `form bootstrap` ou fallback 100% offline)
      if (path.startsWith('/style-guide/') || path.startsWith('/portal/resources/') || path === '/webdesk/vcXMLRPC.js') {
        const asset = resolverAssetStyleGuideOuFallback(path, opcoes.cacheDir);
        if (!asset) {
          res.writeHead(404);
          res.end('not found');
          return;
        }
        res.writeHead(200, { 'content-type': asset.contentType, 'cache-control': 'no-store' });
        res.end(asset.body);
        return;
      }

      // 2. Endpoint de dataset chamado pelo formulário (`DatasetFactory.getDataset`)
      if (path === `/dataset/${token}` && req.method === 'POST') {
        try {
          const body = (await lerCorpoJson(req)) as Record<string, unknown>;
          const nome = typeof body['nome'] === 'string' ? body['nome'] : '';
          const fields = Array.isArray(body['fields']) ? (body['fields'] as unknown[]).map(String) : undefined;
          const constraints = Array.isArray(body['constraints'])
            ? (body['constraints'] as SimDatasetConstraint[])
            : undefined;
          const sortFields = Array.isArray(body['sortFields']) ? (body['sortFields'] as unknown[]).map(String) : undefined;
          const user = typeof body['user'] === 'string' ? body['user'] : undefined;
          const result = await simulator.runDataset(nome, {
            ...(fields ? { fields } : {}),
            ...(constraints ? { constraints } : {}),
            ...(sortFields ? { sortFields } : {}),
            ...(user ? { user } : {}),
          });
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
          res.end(JSON.stringify({
            columns: result.columns,
            values: result.values,
            fonte: result.fonte,
            ...(result.erro ? { error: result.erro } : {}),
          }));
        } catch (erro) {
          res.writeHead(400, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
          res.end(JSON.stringify({ error: erro instanceof Error ? erro.message : String(erro) }));
        }
        return;
      }

      // 3. Upload simulado de anexo disparado pelo formulário (`attachments.js`)
      const mAtt = new RegExp(`^/attachment/${token}/(\\d+)$`).exec(path);
      if (mAtt && req.method === 'POST') {
        try {
          const reqId = Number(mAtt[1]);
          const body = (await lerCorpoJson(req)) as Record<string, unknown>;
          const att = simulator.addAttachment(reqId, {
            fileName: String(body['fileName'] ?? 'anexo.bin'),
            ...(typeof body['description'] === 'string' ? { description: body['description'] } : {}),
            ...(typeof body['size'] === 'number' ? { size: body['size'] } : {}),
            ...(typeof body['user'] === 'string' ? { user: body['user'] } : {}),
          });
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
          res.end(JSON.stringify(att));
        } catch (erro) {
          res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ error: erro instanceof Error ? erro.message : String(erro) }));
        }
        return;
      }

      // 4. Frame HTML renderizado com displayFields / enableFields
      const mFrame = new RegExp(`^/frame/${token}/(\\d+)$`).exec(path);
      if (mFrame && req.method === 'GET') {
        const reqId = Number(mFrame[1]);
        const simReq = simulator.getRequest(reqId);
        if (!simReq) {
          res.writeHead(404, { 'content-type': 'text/html; charset=utf-8' });
          res.end('<p style="font-family:sans-serif;padding:16px">Solicitação simulada não encontrada.</p>');
          return;
        }
        if (!simReq.formHtmlPath) {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
          res.end('<!doctype html><html><body style="font-family:sans-serif;padding:24px;color:#475569"><h3>Nenhum formulário vinculado</h3><p>Escolha um formulário na barra superior do Simulador para visualizá-lo e preenchê-lo aqui.</p></body></html>');
          return;
        }
        const absHtml = join(simulator.projectRoot, simReq.formHtmlPath);
        let htmlOriginal: string;
        try {
          htmlOriginal = readFileSync(absHtml, 'utf8');
        } catch {
          res.writeHead(404, { 'content-type': 'text/html; charset=utf-8' });
          res.end(`<p style="font-family:sans-serif;padding:16px">Arquivo HTML não encontrado: ${simReq.formHtmlPath}</p>`);
          return;
        }
        const userParam = url.searchParams.get('user') || simReq.assumedBy || simReq.requester;
        const modeRaw = url.searchParams.get('mode');
        const mode: 'ADD' | 'MOD' | 'VIEW' =
          modeRaw === 'ADD' || modeRaw === 'MOD' || modeRaw === 'VIEW'
            ? modeRaw
            : simReq.status !== 'open'
              ? 'VIEW'
              : simReq.currentStateKind === 'start'
                ? 'ADD'
                : 'MOD';

        const { efeitos, erros } = simulator.renderFormEvents(reqId, { user: userParam, mode });
        const html = montarHtmlDoFrame({
          htmlOriginal,
          token,
          req: simReq,
          user: userParam,
          mode,
          efeitos,
          errosEventos: erros,
          ...(opcoes.embedderOrigin ? { embedderOrigin: opcoes.embedderOrigin } : {}),
        });
        const ancestors = opcoes.embedderOrigin
          ? `'self' ${opcoes.embedderOrigin} http://127.0.0.1:* http://localhost:*`
          : "'self' http://127.0.0.1:* http://localhost:*";
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          'content-security-policy': `default-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob:; connect-src 'self'; img-src 'self' data: blob: https:; frame-ancestors ${ancestors};`,
        });
        res.end(html);
        return;
      }

      // 5. Assets locais da pasta do formulário (main.js, consultas.js, style.css, libs/*)
      const mAsset = new RegExp(`^/asset/${token}/(\\d+)/(.+)$`).exec(path);
      if (mAsset && req.method === 'GET') {
        const reqId = Number(mAsset[1]);
        const simReq = simulator.getRequest(reqId);
        if (!simReq?.formHtmlPath) {
          res.writeHead(404);
          res.end('not found');
          return;
        }
        const formRoot = dirname(join(simulator.projectRoot, simReq.formHtmlPath));
        const file = resolverAssetDoForm(formRoot, mAsset[2]!);
        if (!file) {
          res.writeHead(404);
          res.end('not found');
          return;
        }
        const type = CONTENT_TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream';
        res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
        res.end(readFileSync(file));
        return;
      }

      res.writeHead(404);
      res.end('not found');
    } catch {
      res.writeHead(500);
      res.end('internal error');
    }
  });

  server.on('connection', (s) => {
    sockets.add(s);
    s.once('close', () => sockets.delete(s));
  });

  await new Promise<void>((ok, bad) => {
    server.once('error', bad);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', bad);
      ok();
    });
  });

  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Não foi possível iniciar o servidor de frames do simulador.');
  const origin = `http://127.0.0.1:${addr.port}`;

  let closing: Promise<void> | undefined;
  return {
    origin,
    port: addr.port,
    token,
    frameUrl(requestId, opts = {}) {
      const qs = new URLSearchParams();
      if (opts.user) qs.set('user', opts.user);
      if (opts.mode) qs.set('mode', opts.mode);
      if (opts.rev !== undefined) qs.set('r', String(opts.rev));
      const query = qs.toString();
      return `${origin}/frame/${token}/${requestId}${query ? `?${query}` : ''}`;
    },
    close() {
      closing ??= (async () => {
        for (const s of sockets) s.destroy();
        await new Promise<void>((ok, bad) => server.close((e) => (e ? bad(e) : ok())));
      })();
      return closing;
    },
  };
}
