/**
 * Workspace switcher: one dialog for recent workspaces and directory browsing.
 * It lists directories through the authenticated local API, never reads files,
 * and never switches the active project by itself. The existing form submit and
 * confirmation remain the only path that changes the context.
 */
export function initFolderBrowser({ api, currentPath, recent } = {}) {
  const $ = (id) => document.getElementById(id);
  const dialog = $('workspace-dialog');
  const title = $('workspace-title');
  const form = $('context-folder-form');
  const pathInput = $('context-folder');
  const list = $('folder-list');
  const empty = $('folder-empty');
  const folderFilter = $('folder-filter');
  const search = $('workspace-search');
  const status = $('folder-status');
  const breadcrumb = $('workspace-breadcrumb');
  const recentList = $('workspace-recent-list');
  const recentEmpty = $('workspace-recent-empty');
  const homeButton = $('folder-home');
  const currentButton = $('folder-current');
  const upButton = $('folder-up');
  let listing = null, request = 0, busy = false, previousFocus = null, inputRevision = 0;

  function setStatus(message, tone = 'info') {
    status.textContent = message || '';
    status.dataset.tone = tone;
  }

  function folderButton(entry) {
    const item = document.createElement('li');
    const action = document.createElement('button');
    action.type = 'button';
    action.className = 'folder-entry';
    action.title = entry.path;
    const icon = document.createElement('span');
    icon.className = 'folder-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = '▸';
    const name = document.createElement('span');
    name.textContent = entry.name;
    action.append(icon, name);
    action.addEventListener('click', () => void load(entry.path));
    item.append(action);
    return item;
  }

  function renderBreadcrumb() {
    breadcrumb.replaceChildren();
    if (!listing) return;
    if (!listing.path.startsWith('/')) {
      const label = document.createElement('span');
      label.setAttribute('aria-current', 'page');
      label.textContent = listing.path;
      breadcrumb.append(label);
      return;
    }
    const parts = listing.path.split('/').filter(Boolean);
    const add = (label, target, current) => {
      if (current) {
        const element = document.createElement('span');
        element.setAttribute('aria-current', 'page');
        element.textContent = label;
        breadcrumb.append(element);
        return;
      }
      const element = document.createElement('button');
      element.type = 'button';
      element.textContent = label;
      element.title = target;
      element.addEventListener('click', () => void load(target));
      breadcrumb.append(element);
    };
    add('Raiz', '/', parts.length === 0);
    let current = '';
    for (const [index, part] of parts.entries()) {
      current += `/${part}`;
      if (index > 0) {
        const separator = document.createElement('span');
        separator.className = 'separator';
        separator.setAttribute('aria-hidden', 'true');
        separator.textContent = '›';
        breadcrumb.append(separator);
      }
      add(part, current, index === parts.length - 1);
    }
  }

  function renderRecents() {
    const query = search.value.trim().toLocaleLowerCase('pt-BR');
    const projects = (recent?.() || []).filter((item) => !query || `${item.name} ${item.path}`.toLocaleLowerCase('pt-BR').includes(query));
    recentList.replaceChildren();
    for (const project of projects) {
      const item = document.createElement('li');
      const action = document.createElement('button');
      action.type = 'button';
      action.className = 'workspace-recent';
      if (project.path === currentPath?.()) action.setAttribute('aria-current', 'true');
      const name = document.createElement('span');
      name.className = 'workspace-recent-name';
      name.textContent = project.name;
      const path = document.createElement('span');
      path.className = 'workspace-recent-path';
      path.textContent = project.path;
      action.append(name, path);
      if (project.path === currentPath?.()) {
        const badge = document.createElement('span');
        badge.className = 'badge';
        badge.textContent = 'Atual';
        action.append(badge);
      }
      action.addEventListener('click', () => { pathInput.value = project.path; void load(project.path); });
      item.append(action);
      recentList.append(item);
    }
    recentEmpty.hidden = projects.length > 0;
    recentEmpty.textContent = query
      ? 'Nenhum workspace recente corresponde à busca.'
      : 'Nenhum workspace recente nesta sessão. Navegue pelas pastas ao lado.';
  }

  function renderFolders() {
    const query = folderFilter.value.trim().toLocaleLowerCase('pt-BR');
    const entries = (listing?.entries || []).filter((entry) => !query || entry.name.toLocaleLowerCase('pt-BR').includes(query));
    list.replaceChildren(...entries.map(folderButton));
    empty.hidden = entries.length > 0;
    empty.textContent = !listing
      ? 'Nenhuma pasta carregada.'
      : query
        ? 'Nenhuma subpasta corresponde ao filtro.'
        : 'Esta pasta não tem subpastas visíveis.';
  }

  function render() {
    renderBreadcrumb();
    renderRecents();
    renderFolders();
    homeButton.disabled = busy || !listing;
    currentButton.disabled = busy || !currentPath?.() || listing?.path === currentPath();
    upButton.disabled = busy || !listing?.parent;
  }

  async function load(path) {
    const id = ++request, inputAtStart = inputRevision;
    busy = true;
    setStatus('Carregando pastas…', 'busy');
    render();
    try {
      const result = await api('/api/folders?path=' + encodeURIComponent(path || ''), { timeout: 10000 });
      if (id !== request || !dialog.open) return;
      listing = result;
      // Do not overwrite a path the user is typing while the listing loads.
      if (inputRevision === inputAtStart) pathInput.value = result.path;
      folderFilter.value = '';
      busy = false;
      setStatus(result.truncated ? 'A lista de subpastas foi limitada. Refine o filtro ou digite o caminho.' : '');
      render();
    } catch (error) {
      if (id !== request || !dialog.open) return;
      busy = false;
      setStatus(error.message || 'Não foi possível listar as pastas.', 'error');
      render();
    }
  }

  function open() {
    if (dialog.open) return;
    previousFocus = document.activeElement;
    listing = null;
    folderFilter.value = '';
    search.value = '';
    setStatus('');
    form.hidden = false;
    render();
    try {
      dialog.showModal();
      title.focus({ preventScroll: true });
    } catch {
      form.hidden = true;
      return;
    }
    const start = pathInput.value.trim() || currentPath?.() || '';
    void load(start);
  }

  function close() {
    if (dialog.open) dialog.close();
  }

  $('context-open')?.addEventListener('click', open);
  $('context-folder-cancel')?.addEventListener('click', close);
  homeButton?.addEventListener('click', () => { if (listing) void load(listing.home); });
  currentButton?.addEventListener('click', () => { if (currentPath?.()) void load(currentPath()); });
  upButton?.addEventListener('click', () => { if (listing?.parent) void load(listing.parent); });
  search?.addEventListener('input', renderRecents);
  pathInput?.addEventListener('input', () => { inputRevision++; });
  folderFilter?.addEventListener('input', renderFolders);
  dialog?.addEventListener('close', () => {
    ++request;
    busy = false;
    form.hidden = true;
    if (previousFocus?.isConnected && !previousFocus.disabled) previousFocus.focus({ preventScroll: true });
  });

  return { open, close };
}
