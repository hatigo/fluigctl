import { readFileSync } from 'node:fs';
import { extname } from 'node:path';

import { diretorioDoCache, lerManifesto, resolverAssetDoCache } from '../form/style-guide.js';

/**
 * Fallback leve e 100% offline para o Fluig Style Guide, jQuery e FLUIGC quando
 * o cache real (`fluigctl form bootstrap`) ainda não existe na máquina.
 *
 * Quando o cache real existir, ele sempre tem prioridade — garantindo fidelidade
 * visual exata ao servidor Fluig sem precisar de fallback sintético.
 */

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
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

export const FALLBACK_STYLE_GUIDE_CSS = `/* fluigctl sim — fallback offline do Fluig Style Guide (Bootstrap 3 compatível) */
*, *::before, *::after { box-sizing: border-box; }
body { margin: 0; padding: 16px; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif; font-size: 14px; line-height: 1.5; color: #262a30; background: #f5f7fa; }
.fluig-style-guide { max-width: 1180px; margin: 0 auto; }
.fluig-style-guide h1, .fluig-style-guide h2, .fluig-style-guide h3, .fluig-style-guide h4 { margin: 0 0 10px; font-weight: 600; color: #1b222c; }
.fluig-style-guide .panel { background: #fff; border: 1px solid #d9e0e7; border-radius: 6px; margin-bottom: 16px; box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04); }
.fluig-style-guide .panel-heading { padding: 10px 16px; border-bottom: 1px solid #e6ebf0; background: #f8fafc; border-radius: 6px 6px 0 0; }
.fluig-style-guide .panel-primary > .panel-heading { background: #1e6fd9; color: #fff; border-color: #1e6fd9; }
.fluig-style-guide .panel-primary > .panel-heading .panel-title { color: #fff; }
.fluig-style-guide .panel-title { margin: 0; font-size: 15px; font-weight: 600; }
.fluig-style-guide .panel-body { padding: 16px; }
.fluig-style-guide .row { display: flex; flex-wrap: wrap; margin-left: -8px; margin-right: -8px; }
.fluig-style-guide [class*="col-"] { padding-left: 8px; padding-right: 8px; width: 100%; }
@media (min-width: 768px) {
  .fluig-style-guide .col-sm-1, .fluig-style-guide .col-md-1, .fluig-style-guide .col-lg-1 { width: 8.3333%; }
  .fluig-style-guide .col-sm-2, .fluig-style-guide .col-md-2, .fluig-style-guide .col-lg-2 { width: 16.6667%; }
  .fluig-style-guide .col-sm-3, .fluig-style-guide .col-md-3, .fluig-style-guide .col-lg-3 { width: 25%; }
  .fluig-style-guide .col-sm-4, .fluig-style-guide .col-md-4, .fluig-style-guide .col-lg-4 { width: 33.3333%; }
  .fluig-style-guide .col-sm-5, .fluig-style-guide .col-md-5, .fluig-style-guide .col-lg-5 { width: 41.6667%; }
  .fluig-style-guide .col-sm-6, .fluig-style-guide .col-md-6, .fluig-style-guide .col-lg-6 { width: 50%; }
  .fluig-style-guide .col-sm-7, .fluig-style-guide .col-md-7, .fluig-style-guide .col-lg-7 { width: 58.3333%; }
  .fluig-style-guide .col-sm-8, .fluig-style-guide .col-md-8, .fluig-style-guide .col-lg-8 { width: 66.6667%; }
  .fluig-style-guide .col-sm-9, .fluig-style-guide .col-md-9, .fluig-style-guide .col-lg-9 { width: 75%; }
  .fluig-style-guide .col-sm-10, .fluig-style-guide .col-md-10, .fluig-style-guide .col-lg-10 { width: 83.3333%; }
  .fluig-style-guide .col-sm-11, .fluig-style-guide .col-md-11, .fluig-style-guide .col-lg-11 { width: 91.6667%; }
  .fluig-style-guide .col-sm-12, .fluig-style-guide .col-md-12, .fluig-style-guide .col-lg-12 { width: 100%; }
}
.fluig-style-guide .form-group { margin-bottom: 12px; }
.fluig-style-guide label { display: inline-block; margin-bottom: 4px; font-weight: 600; font-size: 13px; color: #344054; }
.fluig-style-guide .form-control { display: block; width: 100%; min-height: 36px; padding: 6px 10px; font-size: 14px; color: #1d2939; background: #fff; border: 1px solid #cbd5e1; border-radius: 5px; transition: border-color .15s, box-shadow .15s; }
.fluig-style-guide .form-control:focus { outline: none; border-color: #1e6fd9; box-shadow: 0 0 0 3px rgba(30, 111, 217, 0.14); }
.fluig-style-guide .form-control[readonly], .fluig-style-guide .form-control:disabled { background: #f1f5f9; color: #475467; cursor: not-allowed; }
.fluig-style-guide textarea.form-control { min-height: 76px; resize: vertical; }
.fluig-style-guide .btn { display: inline-flex; align-items: center; gap: 6px; padding: 6px 12px; font-size: 13px; font-weight: 500; border: 1px solid #cbd5e1; border-radius: 5px; background: #fff; color: #1f2937; cursor: pointer; }
.fluig-style-guide .btn:hover { background: #f8fafc; }
.fluig-style-guide .btn-primary { background: #1e6fd9; border-color: #1e6fd9; color: #fff; }
.fluig-style-guide .btn-primary:hover { background: #185ab3; }
.fluig-style-guide .btn-success { background: #16a34a; border-color: #16a34a; color: #fff; }
.fluig-style-guide .btn-danger { background: #dc2626; border-color: #dc2626; color: #fff; }
.fluig-style-guide .btn-warning { background: #d97706; border-color: #d97706; color: #fff; }
.fluig-style-guide .btn-info { background: #0284c7; border-color: #0284c7; color: #fff; }
.fluig-style-guide .btn-sm, .fluig-style-guide .btn-xs { padding: 4px 8px; font-size: 12px; }
.fluig-style-guide .table { width: 100%; border-collapse: collapse; margin-bottom: 12px; background: #fff; }
.fluig-style-guide .table th, .fluig-style-guide .table td { padding: 8px 10px; border: 1px solid #d9e0e7; vertical-align: middle; }
.fluig-style-guide .table th { background: #f8fafc; font-weight: 600; font-size: 12px; color: #475467; }
.fluig-style-guide .table-striped tbody tr:nth-child(odd) { background: #fafbfc; }
.fluig-style-guide .alert { padding: 10px 14px; border-radius: 6px; border: 1px solid transparent; margin-bottom: 12px; }
.fluig-style-guide .alert-info { background: #eff6ff; border-color: #bfdbfe; color: #1e40af; }
.fluig-style-guide .alert-success { background: #f0fdf4; border-color: #bbf7d0; color: #166534; }
.fluig-style-guide .alert-warning { background: #fffbeb; border-color: #fde68a; color: #92400e; }
.fluig-style-guide .alert-danger { background: #fef2f2; border-color: #fecaca; color: #991b1b; }
.fluig-style-guide .label, .fluig-style-guide .badge { display: inline-block; padding: 2px 7px; font-size: 11px; font-weight: 600; border-radius: 999px; background: #e2e8f0; color: #334155; }
.fluig-style-guide .label-primary { background: #1e6fd9; color: #fff; }
.fluig-style-guide .label-success { background: #16a34a; color: #fff; }
.fluig-style-guide .label-warning { background: #d97706; color: #fff; }
.fluig-style-guide .label-danger { background: #dc2626; color: #fff; }
.fluig-style-guide .radio, .fluig-style-guide .checkbox { display: flex; align-items: center; gap: 8px; margin: 4px 0; }
.fluig-style-guide .radio-inline, .fluig-style-guide .checkbox-inline { display: inline-flex; align-items: center; gap: 6px; margin-right: 14px; font-weight: 400; }
.fluig-style-guide .input-group { display: flex; align-items: stretch; }
.fluig-style-guide .input-group .form-control { border-radius: 5px 0 0 5px; }
.fluig-style-guide .input-group-addon, .fluig-style-guide .input-group-btn .btn { display: inline-flex; align-items: center; padding: 6px 10px; background: #f1f5f9; border: 1px solid #cbd5e1; border-left: 0; border-radius: 0 5px 5px 0; }
.fluig-style-guide .text-right { text-align: right; }
.fluig-style-guide .text-center { text-align: center; }
.fluig-style-guide .text-muted { color: #64748b; }
.fluig-style-guide .text-danger { color: #dc2626; }
.fluig-style-guide .required::after, .fluig-style-guide .obrigatorio::after { content: " *"; color: #dc2626; }
.fluig-style-guide .hide, .fluig-style-guide .hidden { display: none !important; }
.fluig-style-guide .fs-display-none { display: none !important; }
.fluig-style-guide .fs-txt-right { text-align: right; }
.fluig-style-guide .fs-txt-center { text-align: center; }
.fluig-style-guide .fs-float-right { float: right; }
.fluig-style-guide .fs-sm-margin-top { margin-top: 8px; }
.fluig-style-guide .fs-md-margin-top { margin-top: 16px; }
.fluig-style-guide .fs-sm-margin-bottom { margin-bottom: 8px; }
.fluig-style-guide .fs-md-margin-bottom { margin-bottom: 16px; }
.fluig-style-guide .fs-cursor-pointer { cursor: pointer; }
.fluig-style-guide .fluig-view-span { display: inline-block; min-height: 28px; padding: 5px 2px; color: #111827; font-weight: 500; }
.fluig-sim-toast-wrap { position: fixed; top: 12px; right: 12px; z-index: 99999; display: flex; flex-direction: column; gap: 8px; max-width: 360px; }
.fluig-sim-toast { padding: 10px 14px; border-radius: 6px; box-shadow: 0 4px 14px rgba(0,0,0,0.16); color: #fff; font-size: 13px; background: #1e293b; }
.fluig-sim-toast.toast-success { background: #15803d; }
.fluig-sim-toast.toast-warning { background: #b45309; }
.fluig-sim-toast.toast-danger { background: #b91c1c; }
.fluig-sim-toast.toast-info { background: #1d4ed8; }
.fluig-sim-loading { position: fixed; inset: 0; background: rgba(15,23,42,0.28); z-index: 99998; display: flex; align-items: center; justify-content: center; }
.fluig-sim-loading > div { background: #fff; padding: 14px 20px; border-radius: 8px; font-weight: 600; color: #1e293b; box-shadow: 0 8px 24px rgba(0,0,0,0.18); }
`;

/** Shim leve jQuery-compatível para formulários Fluig rodando 100% offline sem o jquery.js do cache. */
export const FALLBACK_JQUERY_JS = `(function (win, doc) {
  if (win.jQuery) return;
  function toArray(sel, ctx) {
    if (!sel) return [];
    if (sel === win || sel === doc || sel.nodeType) return [sel];
    if (sel._isFluigJq) return sel.get();
    if (Array.isArray(sel)) return sel;
    if (typeof sel === 'string') {
      var trimmed = sel.trim();
      if (trimmed.charAt(0) === '<') {
        var tmp = doc.createElement('div');
        tmp.innerHTML = trimmed;
        return Array.prototype.slice.call(tmp.childNodes);
      }
      try {
        return Array.prototype.slice.call((ctx || doc).querySelectorAll(trimmed));
      } catch (e) {
        return [];
      }
    }
    return [];
  }
  function JQ(sel, ctx) {
    if (typeof sel === 'function') {
      if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', sel);
      else setTimeout(sel, 0);
      return this;
    }
    var list = toArray(sel, ctx);
    for (var i = 0; i < list.length; i++) this[i] = list[i];
    this.length = list.length;
    this._isFluigJq = true;
  }
  JQ.prototype = {
    get: function (i) {
      var arr = [];
      for (var k = 0; k < this.length; k++) arr.push(this[k]);
      return i === undefined ? arr : arr[i < 0 ? arr.length + i : i];
    },
    each: function (fn) {
      for (var i = 0; i < this.length; i++) if (fn.call(this[i], i, this[i]) === false) break;
      return this;
    },
    find: function (sel) {
      var out = [];
      this.each(function (_, el) {
        if (el && el.querySelectorAll) {
          var found = el.querySelectorAll(sel);
          for (var i = 0; i < found.length; i++) if (out.indexOf(found[i]) === -1) out.push(found[i]);
        }
      });
      return new JQ(out);
    },
    closest: function (sel) {
      var out = [];
      this.each(function (_, el) {
        var c = el && el.closest ? el.closest(sel) : null;
        if (c && out.indexOf(c) === -1) out.push(c);
      });
      return new JQ(out);
    },
    parent: function () {
      var out = [];
      this.each(function (_, el) { if (el && el.parentNode && out.indexOf(el.parentNode) === -1) out.push(el.parentNode); });
      return new JQ(out);
    },
    children: function (sel) {
      var out = [];
      this.each(function (_, el) {
        if (!el || !el.children) return;
        for (var i = 0; i < el.children.length; i++) {
          var ch = el.children[i];
          if (!sel || (ch.matches && ch.matches(sel))) out.push(ch);
        }
      });
      return new JQ(out);
    },
    eq: function (i) { return new JQ(this[i < 0 ? this.length + i : i]); },
    first: function () { return this.eq(0); },
    last: function () { return this.eq(this.length - 1); },
    is: function (sel) {
      if (!this[0]) return false;
      if (sel === ':visible') return this[0].offsetParent !== null && getComputedStyle(this[0]).display !== 'none';
      if (sel === ':checked') return !!this[0].checked;
      if (sel === ':disabled') return !!this[0].disabled;
      try { return !!(this[0].matches && this[0].matches(sel)); } catch (e) { return false; }
    },
    val: function (v) {
      if (arguments.length === 0) {
        var el = this[0];
        if (!el) return undefined;
        if (el.type === 'checkbox' || el.type === 'radio') return el.value;
        return el.value;
      }
      return this.each(function (_, el) {
        if ('value' in el) el.value = v == null ? '' : String(v);
      });
    },
    text: function (v) {
      if (arguments.length === 0) return this[0] ? this[0].textContent : '';
      return this.each(function (_, el) { el.textContent = v == null ? '' : String(v); });
    },
    html: function (v) {
      if (arguments.length === 0) return this[0] ? this[0].innerHTML : '';
      return this.each(function (_, el) { el.innerHTML = v == null ? '' : String(v); });
    },
    attr: function (k, v) {
      if (typeof k === 'object') {
        for (var key in k) this.attr(key, k[key]);
        return this;
      }
      if (arguments.length === 1) return this[0] && this[0].getAttribute ? this[0].getAttribute(k) : undefined;
      return this.each(function (_, el) {
        if (v === null || v === false) el.removeAttribute(k);
        else el.setAttribute(k, v === true ? k : String(v));
      });
    },
    removeAttr: function (k) { return this.each(function (_, el) { el.removeAttribute && el.removeAttribute(k); }); },
    prop: function (k, v) {
      if (arguments.length === 1) return this[0] ? this[0][k] : undefined;
      return this.each(function (_, el) { el[k] = v; });
    },
    data: function (k, v) {
      var attr = 'data-' + String(k).replace(/([A-Z])/g, '-$1').toLowerCase();
      if (arguments.length === 1) return this.attr(attr);
      return this.attr(attr, v);
    },
    css: function (k, v) {
      if (typeof k === 'object') {
        for (var p in k) this.css(p, k[p]);
        return this;
      }
      if (arguments.length === 1) return this[0] ? getComputedStyle(this[0])[k] : undefined;
      return this.each(function (_, el) { if (el.style) el.style[k] = v; });
    },
    addClass: function (cls) {
      var parts = String(cls || '').split(/\s+/).filter(Boolean);
      return this.each(function (_, el) { if (el.classList) parts.forEach(function (c) { el.classList.add(c); }); });
    },
    removeClass: function (cls) {
      var parts = String(cls || '').split(/\s+/).filter(Boolean);
      return this.each(function (_, el) { if (el.classList) parts.forEach(function (c) { el.classList.remove(c); }); });
    },
    toggleClass: function (cls, force) {
      var parts = String(cls || '').split(/\s+/).filter(Boolean);
      return this.each(function (_, el) { if (el.classList) parts.forEach(function (c) { el.classList.toggle(c, force); }); });
    },
    hasClass: function (cls) { return !!(this[0] && this[0].classList && this[0].classList.contains(cls)); },
    show: function () { return this.each(function (_, el) { if (el.style) el.style.display = ''; if (el.classList) el.classList.remove('hide', 'hidden', 'fs-display-none'); }); },
    hide: function () { return this.each(function (_, el) { if (el.style) el.style.display = 'none'; }); },
    toggle: function (cond) { return cond === undefined ? this.each(function (_, el) { el.style.display = el.style.display === 'none' ? '' : 'none'; }) : (cond ? this.show() : this.hide()); },
    append: function (child) {
      var nodes = toArray(child);
      return this.each(function (idx, el) {
        nodes.forEach(function (n) { el.appendChild(idx === 0 ? n : n.cloneNode(true)); });
      });
    },
    prepend: function (child) {
      var nodes = toArray(child);
      return this.each(function (idx, el) {
        nodes.forEach(function (n) { el.insertBefore(idx === 0 ? n : n.cloneNode(true), el.firstChild); });
      });
    },
    empty: function () { return this.each(function (_, el) { el.innerHTML = ''; }); },
    remove: function () { return this.each(function (_, el) { if (el.parentNode) el.parentNode.removeChild(el); }); },
    on: function (events, selOrFn, maybeFn) {
      var evs = String(events).split(/\s+/).filter(Boolean);
      var delegated = typeof selOrFn === 'string' ? selOrFn : null;
      var fn = delegated ? maybeFn : selOrFn;
      if (typeof fn !== 'function') return this;
      return this.each(function (_, el) {
        el._jqHandlers = el._jqHandlers || [];
        evs.forEach(function (evName) {
          var base = evName.split('.')[0];
          var wrapped = function (e) {
            if (!delegated) return fn.call(el, e);
            var target = e.target && e.target.closest ? e.target.closest(delegated) : null;
            if (target && el.contains(target)) return fn.call(target, e);
          };
          el._jqHandlers.push({ ev: evName, base: base, fn: fn, wrapped: wrapped });
          el.addEventListener(base, wrapped);
        });
      });
    },
    off: function (events) {
      var evs = events ? String(events).split(/\s+/).filter(Boolean) : null;
      return this.each(function (_, el) {
        if (!el._jqHandlers) return;
        el._jqHandlers = el._jqHandlers.filter(function (h) {
          if (!evs || evs.some(function (e) { return h.ev === e || h.base === e || (e.charAt(0) === '.' && h.ev.indexOf(e) !== -1); })) {
            el.removeEventListener(h.base, h.wrapped);
            return false;
          }
          return true;
        });
      });
    },
    trigger: function (evName) {
      var base = String(evName).split('.')[0];
      return this.each(function (_, el) {
        try { el.dispatchEvent(new Event(base, { bubbles: true, cancelable: true })); } catch (e) {}
      });
    },
    change: function (fn) { return fn ? this.on('change', fn) : this.trigger('change'); },
    click: function (fn) { return fn ? this.on('click', fn) : this.trigger('click'); },
    blur: function (fn) { return fn ? this.on('blur', fn) : this.trigger('blur'); },
    focus: function (fn) { return fn ? this.on('focus', fn) : this.each(function (_, el) { el.focus && el.focus(); }); },
    keyup: function (fn) { return fn ? this.on('keyup', fn) : this.trigger('keyup'); },
    select2: function () { return this; },
  };
  function $(sel, ctx) { return new JQ(sel, ctx); }
  $.fn = JQ.prototype;
  $.extend = function () {
    var target = arguments[0] || {};
    for (var i = 1; i < arguments.length; i++) {
      var src = arguments[i];
      if (!src) continue;
      for (var k in src) if (Object.prototype.hasOwnProperty.call(src, k)) target[k] = src[k];
    }
    return target;
  };
  $.each = function (obj, fn) {
    if (Array.isArray(obj) || (obj && typeof obj.length === 'number')) {
      for (var i = 0; i < obj.length; i++) if (fn.call(obj[i], i, obj[i]) === false) break;
    } else if (obj && typeof obj === 'object') {
      for (var k in obj) if (Object.prototype.hasOwnProperty.call(obj, k)) if (fn.call(obj[k], k, obj[k]) === false) break;
    }
  };
  $.trim = function (s) { return s == null ? '' : String(s).trim(); };
  win.$ = win.jQuery = $;
})(window, document);
`;

/** Shim offline do FLUIGC (toast, loading, calendar, modal, message, switcher, utilities). */
export const FALLBACK_FLUIGC_JS = `(function (win, doc) {
  if (win.FLUIGC) return;
  function getToastWrap() {
    var el = doc.querySelector('.fluig-sim-toast-wrap');
    if (!el) {
      el = doc.createElement('div');
      el.className = 'fluig-sim-toast-wrap';
      doc.body.appendChild(el);
    }
    return el;
  }
  win.FLUIGC = {
    toast: function (opts) {
      opts = opts || {};
      var wrap = getToastWrap();
      var div = doc.createElement('div');
      div.className = 'fluig-sim-toast toast-' + (opts.type || 'info');
      var title = opts.title ? '<strong>' + String(opts.title) + '</strong> ' : '';
      div.innerHTML = title + String(opts.message || '');
      wrap.appendChild(div);
      setTimeout(function () { if (div.parentNode) div.parentNode.removeChild(div); }, opts.timeout || 4000);
      return div;
    },
    loading: function (_target, opts) {
      opts = opts || {};
      var overlay = null;
      return {
        show: function () {
          if (overlay) return;
          overlay = doc.createElement('div');
          overlay.className = 'fluig-sim-loading';
          overlay.innerHTML = '<div>' + String(opts.textMessage || 'Carregando…') + '</div>';
          doc.body.appendChild(overlay);
        },
        hide: function () {
          if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
          overlay = null;
        },
        setMessage: function (msg) {
          if (overlay && overlay.firstChild) overlay.firstChild.textContent = String(msg || '');
        },
      };
    },
    calendar: function (selector) {
      var el = typeof selector === 'string' ? doc.querySelector(selector) : selector;
      if (el && el.tagName === 'INPUT' && el.type === 'text') {
        el.placeholder = el.placeholder || 'dd/mm/aaaa';
      }
      return {
        getDate: function () { return el ? el.value : ''; },
        setDate: function (v) { if (el) el.value = v == null ? '' : String(v); },
      };
    },
    modal: function (opts, cb) {
      opts = opts || {};
      var wrap = doc.createElement('div');
      wrap.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.45);z-index:99997;display:flex;align-items:center;justify-content:center;padding:16px';
      var card = doc.createElement('div');
      card.style.cssText = 'background:#fff;border-radius:8px;max-width:560px;width:100%;max-height:85vh;overflow:auto;box-shadow:0 12px 32px rgba(0,0,0,.25)';
      card.innerHTML = '<div style="padding:12px 16px;border-bottom:1px solid #e2e8f0;display:flex;justify-content:space-between;align-items:center"><strong>' +
        String(opts.title || 'Fluig') + '</strong><button type="button" data-sim-close style="border:0;background:none;font-size:18px;cursor:pointer">×</button></div>' +
        '<div style="padding:16px">' + String(opts.content || '') + '</div>';
      wrap.appendChild(card);
      doc.body.appendChild(wrap);
      var api = {
        remove: function () { if (wrap.parentNode) wrap.parentNode.removeChild(wrap); },
        isOpen: function () { return !!wrap.parentNode; },
      };
      card.querySelector('[data-sim-close]').addEventListener('click', api.remove);
      if (typeof cb === 'function') cb(null, api);
      return api;
    },
    message: {
      alert: function (opts, cb) {
        opts = opts || {};
        win.FLUIGC.toast({ title: opts.title || 'Aviso: ', message: opts.message || '', type: 'info' });
        if (typeof cb === 'function') cb();
      },
      confirm: function (opts, cb) {
        var ok = win.confirm((opts && opts.message) || 'Confirmar?');
        if (typeof cb === 'function') cb(ok);
      },
      error: function (opts, cb) {
        opts = opts || {};
        win.FLUIGC.toast({ title: opts.title || 'Erro: ', message: opts.message || '', type: 'danger' });
        if (typeof cb === 'function') cb();
      },
    },
    switcher: {
      init: function () {},
      setTrue: function (sel) { var el = doc.querySelector(sel); if (el) el.checked = true; },
      setFalse: function (sel) { var el = doc.querySelector(sel); if (el) el.checked = false; },
      getState: function (sel) { var el = doc.querySelector(sel); return !!(el && el.checked); },
    },
    popover: function () {},
    utilities: { parseDate: function (s) { return new Date(s); } },
  };
})(window, document);
`;

export interface StyleGuideAssetResult {
  body: Buffer | string;
  contentType: string;
  fromCache: boolean;
}

/**
 * Resolve um asset `/style-guide/*`, `/portal/resources/*` ou `/webdesk/vcXMLRPC.js`.
 * Prioriza o cache real baixado pelo `fluigctl form bootstrap`; se não houver cache,
 * devolve o fallback embutido para funcionar 100% offline.
 */
export function resolverAssetStyleGuideOuFallback(
  pathname: string,
  cacheDir?: string,
): StyleGuideAssetResult | undefined {
  const dir = cacheDir ?? diretorioDoCache();
  const temCache = lerManifesto(dir) !== undefined;

  if (pathname === '/webdesk/vcXMLRPC.js') {
    // O frame-host já injeta DatasetFactory e ConstraintType conectados ao motor local.
    return {
      body: '/* vcXMLRPC.js provido pelo fluigctl sim */\n',
      contentType: 'application/javascript; charset=utf-8',
      fromCache: false,
    };
  }

  if (temCache) {
    // Mapeia `-flat.min.css` para o caminho gravado no cache se o caminho exato não existir
    const candidatos = [pathname];
    if (pathname === '/style-guide/css/fluig-style-guide-flat.min.css') {
      candidatos.push('/style-guide/css/fluig-style-guide.min.css');
    } else if (pathname === '/style-guide/css/fluig-style-guide.min.css') {
      candidatos.push('/style-guide/css/fluig-style-guide-flat.min.css');
    }
    for (const c of candidatos) {
      const file = resolverAssetDoCache(c, dir);
      if (file) {
        const type = CONTENT_TYPES[extname(file).toLowerCase()];
        if (type) return { body: readFileSync(file), contentType: type, fromCache: true };
      }
    }
  }

  // Fallback embutido 100% offline
  if (/^\/style-guide\/css\/fluig-style-guide.*\.css$/i.test(pathname)) {
    return { body: FALLBACK_STYLE_GUIDE_CSS, contentType: 'text/css; charset=utf-8', fromCache: false };
  }
  if (/^\/portal\/resources\/js\/jquery\/jquery.*\.js$/i.test(pathname)) {
    return { body: FALLBACK_JQUERY_JS, contentType: 'application/javascript; charset=utf-8', fromCache: false };
  }
  if (/^\/style-guide\/js\/fluig-style-guide\.min\.js$/i.test(pathname)) {
    return { body: FALLBACK_FLUIGC_JS, contentType: 'application/javascript; charset=utf-8', fromCache: false };
  }
  if (/^\/style-guide\/js\/fluig-style-guide-select\.min\.js$/i.test(pathname)) {
    return { body: '/* select fallback */\n', contentType: 'application/javascript; charset=utf-8', fromCache: false };
  }

  return undefined;
}
