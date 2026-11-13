/**
 * Workspace shell: presentation-only theme, responsive panels and a read-only
 * context summary. The module owns no domain state, performs no network access
 * and never writes to storage; callers pass an explicit summary callback.
 */
export function initWorkbench({ summary, openConnections } = {}) {
  const $ = (id) => document.getElementById(id);
  const root = document.documentElement;
  const shell = $('workbench-shell');
  const contextPanel = $('context-summary');
  const contextToggle = $('context-toggle');
  const sidebarToggle = $('sidebar-toggle');
  const sidebar = $('project-sidebar');
  const projectPanel = $('project-panel');
  const workTask = $('work-task');
  const fileTask = $('task-file');
  const reviewTask = $('dataset-review');
  const importTask = $('dataset-import');
  const themeToggle = $('theme-toggle');
  const wide = matchMedia('(min-width: 1280px)');
  let theme = 'light';
  // A seleção de workspace e conexões mora no Contexto: abre sozinho de 1001 px para cima.
  let contextOpen = matchMedia('(min-width: 1001px)').matches;
  let sidebarOpen = wide.matches;
  let task = 'file';

  function applyTheme() {
    root.dataset.theme = theme;
    themeToggle.setAttribute('aria-pressed', String(theme === 'dark'));
    // The accessible name is stable; aria-pressed carries the state. The title
    // names the action so mouse users are not left with an ambiguous toggle.
    themeToggle.title = theme === 'dark'
      ? 'Voltar ao tema claro nesta aba (somente memória)'
      : 'Ativar tema escuro nesta aba (somente memória)';
  }

  function applyContext(open) {
    contextOpen = open;
    contextPanel.hidden = !open;
    shell.classList.toggle('has-context', open);
    contextToggle.setAttribute('aria-expanded', String(open));
  }

  function applySidebar(open) {
    sidebarOpen = open;
    sidebar.hidden = !open;
    projectPanel.dataset.sidebar = open ? 'open' : 'closed';
    sidebarToggle.setAttribute('aria-expanded', String(open));
    sidebarToggle.setAttribute('aria-label', open ? 'Ocultar explorador de arquivos' : 'Mostrar explorador de arquivos');
    sidebarToggle.textContent = open ? 'Ocultar explorador' : 'Explorador';
  }

  /**
   * Explicit central-task seam. The caller decides which domain task is valid;
   * this module only exposes one panel at a time and never inspects CSS or DOM
   * state to infer lifecycle. Hiding a panel does not dispose an editor,
   * discard a draft or cancel an operation.
   */
  function setTask(next) {
    if (!['file', 'comparison', 'export', 'import'].includes(next)) next = 'file';
    task = next;
    if (workTask) workTask.dataset.task = task;
    if (fileTask) fileTask.hidden = task !== 'file';
    if (importTask) importTask.hidden = task !== 'import';
    if (reviewTask) {
      reviewTask.hidden = task !== 'comparison' && task !== 'export';
      reviewTask.dataset.task = task;
    }
  }

  function text(id, value) {
    const element = $(id);
    if (element) element.textContent = value || '';
  }

  function badge(id, label, warning) {
    const element = $(id);
    if (!element) return;
    element.hidden = !label;
    if (!label) return;
    element.textContent = label;
    element.dataset.tone = warning ? 'warning' : 'info';
  }

  function renderSummary() {
    let data = {};
    try { data = summary?.() || {}; } catch { /* A summary failure must not break navigation. */ }
    const project = data.project || {}, fluig = data.fluig || {}, rm = data.rm || {};
    text('summary-project-name', project.name || 'Projeto local');
    const path = $('summary-project-path');
    if (path) {
      path.textContent = project.path || '';
      path.title = project.path || '';
    }
    text('summary-fluig-name', fluig.name || 'Sem conexão · trabalho local');
    text('summary-fluig-address', fluig.url || '');
    badge('summary-fluig-badge', fluig.name ? (fluig.prod ? 'PRODUÇÃO' : 'Não marcado como produção') : '', !!fluig.prod);
    const rmSection = $('summary-rm');
    if (rmSection) {
      const active = !!rm.active;
      rmSection.hidden = !active;
      if (active) {
        text('summary-rm-name', rm.name || 'Sem RM selecionado');
        const address = $('summary-rm-address');
        if (address) {
          address.textContent = rm.url || '';
          address.title = rm.url || '';
        }
        badge('summary-rm-badge', rm.name ? (rm.prod ? 'PRODUÇÃO · só leitura na web' : 'Não marcado como produção') : '', !!rm.prod);
      }
    }
  }

  themeToggle?.addEventListener('click', () => {
    theme = theme === 'dark' ? 'light' : 'dark';
    applyTheme();
  });
  contextToggle?.addEventListener('click', () => applyContext(!contextOpen));
  sidebarToggle?.addEventListener('click', () => applySidebar(!sidebarOpen));
  $('summary-open-connections')?.addEventListener('click', () => openConnections?.());

  applyTheme();
  applyContext(contextOpen);
  applySidebar(sidebarOpen);
  setTask('file');
  renderSummary();

  return {
    update: renderSummary,
    setTask,
    task: () => task,
    /** Area changes only refresh the read-only summary; no layout state is reset. */
    setArea(area) {
      renderSummary();
      // Já dentro de Conexões, o atalho para Conexões não serve para nada.
      const abrir = $('summary-open-connections');
      if (abrir) abrir.hidden = area === 'servers';
    },
  };
}
