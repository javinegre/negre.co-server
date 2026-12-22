/**
 * Backoffice shell.
 *
 * Bundled to backoffice/public/client.js by `yarn build:backoffice`. Like the
 * login page's bundle, it is gitignored and has to be built — predev, prestart
 * and the pm2 scripts all run `yarn build`, which covers both.
 *
 * Routing is by hash so the whole backoffice stays one static page behind a
 * single Express mount: no server-side routes to add per section.
 */

const TABS = ['users', 'apps', 'data', 'process', 'system'] as const;
type Tab = (typeof TABS)[number];

function isTab(value: string): value is Tab {
  return (TABS as readonly string[]).includes(value);
}

function show(tab: Tab) {
  for (const el of document.querySelectorAll<HTMLElement>('[data-panel]')) {
    el.hidden = el.dataset.panel !== tab;
  }
  for (const el of document.querySelectorAll<HTMLAnchorElement>('[data-tab]')) {
    if (el.dataset.tab === tab) {
      el.setAttribute('aria-current', 'page');
    } else {
      el.removeAttribute('aria-current');
    }
  }
}

function route() {
  const hash = location.hash.replace(/^#/, '');
  show(isTab(hash) ? hash : TABS[0]);
}

window.addEventListener('hashchange', route);
route();

// better-auth exposes sign-out as POST only — a plain link GETs it and 404s.
document.getElementById('signout')?.addEventListener('click', async () => {
  try {
    await fetch('/api/auth/sign-out', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
    });
  } finally {
    location.href = '/';
  }
});

/* ---- helpers ---- */

const API = '/backoffice/api';

interface ApiError {
  error?: string;
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(API + path, {
    credentials: 'include',
    headers: init?.body ? { 'Content-Type': 'application/json' } : undefined,
    ...init,
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as ApiError;
    throw new Error(body.error || `Request failed (${res.status})`);
  }
  return (await res.json()) as T;
}

function el<T extends HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

function setError(id: string, message: string | null) {
  const node = el(id);
  if (!node) return;
  node.textContent = message ?? '';
  node.hidden = message === null;
}

function date(value: string | Date): string {
  return new Date(value).toISOString().slice(0, 10);
}

/** Compact relative time — "in 19h", "3d ago" — for invite expiry. */
function relative(value: string | Date): string {
  const delta = new Date(value).getTime() - Date.now();
  const abs = Math.abs(delta);
  const hours = Math.round(abs / 3_600_000);
  const text = hours < 1 ? 'under an hour' : hours < 48 ? `${hours}h` : `${Math.round(hours / 24)}d`;
  return delta >= 0 ? `in ${text}` : `${text} ago`;
}

function cell(text: string, className?: string): HTMLTableCellElement {
  const td = document.createElement('td');
  td.textContent = text;
  if (className) td.className = className;
  return td;
}

function message(tbody: HTMLElement, columns: number, text: string) {
  tbody.replaceChildren();
  const tr = document.createElement('tr');
  const td = cell(text, 'hint');
  td.colSpan = columns;
  tr.append(td);
  tbody.append(tr);
}

/* ---- type-to-confirm ---- */

function confirmPhrase(title: string, detail: string, phrase: string): Promise<boolean> {
  const dialog = el<HTMLDialogElement>('confirm');
  const input = el<HTMLInputElement>('confirm-input');
  const go = el<HTMLButtonElement>('confirm-go');
  if (!dialog || !input || !go) return Promise.resolve(false);

  el('confirm-title')!.textContent = title;
  el('confirm-detail')!.textContent = detail;
  el('confirm-phrase')!.textContent = phrase;
  input.value = '';
  go.disabled = true;

  const onInput = () => {
    go.disabled = input.value.trim() !== phrase;
  };
  input.addEventListener('input', onInput);

  return new Promise((resolve) => {
    dialog.addEventListener(
      'close',
      () => {
        input.removeEventListener('input', onInput);
        resolve(dialog.returnValue === 'go');
      },
      { once: true },
    );
    dialog.showModal();
  });
}

/* ---- users & invites ---- */

interface UserRow {
  id: string;
  email: string;
  createdAt: string;
  passkeys: number;
}

interface InviteRow {
  id: string;
  email: string;
  url: string;
  createdAt: string;
  expiresAt: string;
  expired: boolean;
}

let currentEmail: string | null = null;

async function loadUsers() {
  const tbody = el('users-rows');
  if (!tbody) return;

  try {
    const { users } = await call<{ users: UserRow[] }>('/users');
    setError('users-error', null);
    el('users-count')!.textContent = `${users.length} ${users.length === 1 ? 'user' : 'users'}`;

    if (users.length === 0) {
      message(tbody, 4, 'No accounts yet.');
      return;
    }

    tbody.replaceChildren();
    for (const user of users) {
      const tr = document.createElement('tr');
      tr.append(cell(user.email), cell(String(user.passkeys), 'num'), cell(date(user.createdAt), 'num'));

      const actions = document.createElement('td');
      const actionBox = document.createElement('div');
      actionBox.className = 'cell-actions';
      actions.append(actionBox);
      if (user.email === currentEmail) {
        const self = document.createElement('span');
        self.className = 'hint';
        self.textContent = 'that’s you';
        actions.append(self);
      } else {
        const del = document.createElement('button');
        del.className = 'btn sm danger';
        del.textContent = 'Delete';
        del.addEventListener('click', () => deleteUser(user));
        actionBox.append(del);
      }
      tr.append(actions);
      tbody.append(tr);
    }
  } catch (err) {
    setError('users-error', (err as Error).message);
    message(tbody, 4, 'Could not load accounts.');
  }
}

async function deleteUser(user: UserRow) {
  const ok = await confirmPhrase(
    `Delete ${user.email}?`,
    `Removes the account and its ${user.passkeys} passkey${user.passkeys === 1 ? '' : 's'}. ` +
      'Any per-user app data keyed to this account stays behind. This cannot be undone.',
    user.email,
  );
  if (!ok) return;

  try {
    await call(`/users/${encodeURIComponent(user.id)}`, { method: 'DELETE' });
    await loadUsers();
  } catch (err) {
    setError('users-error', (err as Error).message);
  }
}

async function loadInvites() {
  const tbody = el('invite-rows');
  if (!tbody) return;

  try {
    const { invites } = await call<{ invites: InviteRow[] }>('/invites');

    if (invites.length === 0) {
      message(tbody, 4, 'No pending invites.');
      return;
    }

    tbody.replaceChildren();
    for (const invite of invites) {
      const tr = document.createElement('tr');
      if (invite.expired) tr.className = 'dim';

      const email = document.createElement('td');
      email.textContent = invite.email;
      if (invite.expired) {
        const pill = document.createElement('span');
        pill.className = 'pill bad';
        pill.textContent = 'expired';
        email.append(' ', pill);
      }

      tr.append(email, cell(date(invite.createdAt), 'num'), cell(relative(invite.expiresAt), 'num'));

      const actions = document.createElement('td');
      const actionBox = document.createElement('div');
      actionBox.className = 'cell-actions';
      actions.append(actionBox);

      const copy = document.createElement('button');
      copy.className = 'btn sm';
      copy.textContent = 'Copy link';
      copy.disabled = invite.expired;
      copy.addEventListener('click', () => copyText(invite.url, copy));

      const revoke = document.createElement('button');
      revoke.className = 'btn sm danger';
      revoke.textContent = 'Revoke';
      revoke.addEventListener('click', async () => {
        try {
          await call(`/invites/${encodeURIComponent(invite.id)}`, { method: 'DELETE' });
          await loadInvites();
        } catch (err) {
          setError('invite-error', (err as Error).message);
        }
      });

      actionBox.append(copy, revoke);
      tr.append(actions);
      tbody.append(tr);
    }
  } catch (err) {
    setError('invite-error', (err as Error).message);
    message(tbody, 4, 'Could not load invites.');
  }
}

async function copyText(text: string, button: HTMLButtonElement) {
  const original = button.textContent;
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = 'Copied';
  } catch {
    // Clipboard access can be refused; the link is on screen either way.
    button.textContent = 'Copy failed';
  }
  setTimeout(() => {
    button.textContent = original;
  }, 1500);
}

el<HTMLFormElement>('invite-form')?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const input = el<HTMLInputElement>('invite-email');
  const submit = el<HTMLButtonElement>('invite-submit');
  if (!input || !submit) return;

  submit.disabled = true;
  setError('invite-error', null);

  try {
    const invite = await call<{ email: string; url: string; expiresAt: string }>('/invites', {
      method: 'POST',
      body: JSON.stringify({ email: input.value.trim() }),
    });

    el('invite-result-email')!.textContent = `Invite minted for ${invite.email}`;
    el('invite-result-expiry')!.textContent = `expires ${relative(invite.expiresAt)}`;
    el('invite-result-url')!.textContent = invite.url;
    el('invite-result')!.hidden = false;
    input.value = '';

    await loadInvites();
  } catch (err) {
    setError('invite-error', (err as Error).message);
  } finally {
    submit.disabled = false;
  }
});

document.querySelectorAll<HTMLButtonElement>('[data-copy]').forEach((button) => {
  button.addEventListener('click', () => {
    const target = document.querySelector<HTMLElement>(button.dataset.copy!);
    if (target?.textContent) copyText(target.textContent, button);
  });
});

/* ---- apps & APIs ---- */

interface AppStatus {
  key: string;
  name: string;
  mounts: string[];
  kind: 'static' | 'express' | 'placeholder';
  nginx: boolean;
  note: string | null;
  present: boolean;
  isRepo: boolean;
  branch: string | null;
  sha: string | null;
  uncommitted: number | null;
  build: { path: string; builtAt: string | null } | null;
  hasDeployScript: boolean;
  deployReady: boolean;
}

function pill(text: string, tone?: 'ok' | 'warn' | 'bad', withDot = true): HTMLSpanElement {
  const span = document.createElement('span');
  span.className = tone ? `pill ${tone}` : 'pill';
  // The dot marks a live state; static labels (nginx, gated) carry none.
  if (withDot) {
    const dot = document.createElement('i');
    dot.className = 'dot';
    span.append(dot);
  }
  span.append(text);
  return span;
}

function stacked(...nodes: (Node | string)[]): HTMLDivElement {
  const box = document.createElement('div');
  box.className = 'cell-stack';
  box.append(...nodes);
  return box;
}

function mountCell(app: AppStatus): HTMLTableCellElement {
  const td = document.createElement('td');
  const box = stacked();
  for (const mount of app.mounts) {
    const line = document.createElement('span');
    line.className = 'mount-line';
    const code = document.createElement('span');
    code.className = 'path';
    code.textContent = mount;
    line.append(code);
    if (mount.includes('/v2/config')) line.append(pill('gated', undefined, false));
    box.append(line);
  }
  if (app.nginx) box.append(pill('nginx', undefined, false));
  td.append(box);
  return td;
}

function checkoutCell(app: AppStatus): HTMLTableCellElement {
  const td = document.createElement('td');

  if (!app.present) {
    td.append(pill('not checked out'));
    return td;
  }
  if (!app.isRepo) {
    td.append(pill('not a git checkout'));
    return td;
  }

  const ref = document.createElement('span');
  ref.className = 'ref';
  const branch = document.createElement('span');
  branch.className = 'mono';
  branch.textContent = app.branch ?? 'detached';
  const sha = document.createElement('span');
  sha.className = 'path';
  sha.textContent = app.sha ?? '';
  ref.append(branch, sha);

  const state =
    app.uncommitted === null
      ? pill('unknown')
      : app.uncommitted === 0
        ? pill('clean')
        : pill(`${app.uncommitted} uncommitted`, 'warn');

  td.append(stacked(ref, state));
  return td;
}

function buildCell(app: AppStatus): HTMLTableCellElement {
  if (!app.build) return cell('\u2014', 'hint');
  if (!app.build.builtAt) return cell('not built', 'hint');
  const td = cell(new Date(app.build.builtAt).toISOString().slice(0, 16).replace('T', ' '), 'num');
  td.style.color = 'var(--muted)';
  return td;
}

async function loadApps() {
  const tbody = el('apps-rows');
  if (!tbody) return;

  try {
    const { apps } = await call<{ apps: AppStatus[] }>('/apps');
    setError('apps-error', null);

    tbody.replaceChildren();
    for (const app of apps) {
      const tr = document.createElement('tr');
      if (!app.present) tr.className = 'dim';

      const name = document.createElement('td');
      const nameBox = stacked();
      const label = document.createElement('span');
      label.textContent = app.name;
      nameBox.append(label);
      if (app.note) {
        const note = document.createElement('span');
        note.className = 'hint';
        note.textContent = app.note;
        nameBox.append(note);
      }
      name.append(nameBox);

      const kind = cell(app.kind === 'placeholder' ? '\u2014' : app.kind, 'hint');

      const deploy = app.deployReady
        ? cell('deploy.sh', 'hint')
        : app.hasDeployScript
          ? cell('not executable', 'hint')
          : cell(app.present ? 'no deploy.sh' : '\u2014', 'hint');

      tr.append(name, mountCell(app), kind, checkoutCell(app), buildCell(app), deploy);
      tbody.append(tr);
    }
  } catch (err) {
    setError('apps-error', (err as Error).message);
    message(tbody, 6, 'Could not load app status.');
  }
}

/* ---- per-user app data ---- */

interface ConfigEntry {
  userId: string;
  email: string | null;
  config: unknown;
  raw: string | null;
  updatedAt: number;
  bytes: number;
}

interface AppData {
  store: {
    path: string;
    present: boolean;
    error: string | null;
    entries: ConfigEntry[];
  };
  withoutRow: { userId: string; email: string }[];
}

function stamp(ms: number): string {
  if (!ms) return 'never';
  return new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
}

function listRow(label: string, sub: string, onSelect: () => void): HTMLButtonElement {
  const row = document.createElement('button');
  row.type = 'button';
  row.className = 'list-row';
  const top = document.createElement('span');
  top.textContent = label;
  const bottom = document.createElement('span');
  bottom.className = 'hint';
  bottom.textContent = sub;
  row.append(top, bottom);
  row.addEventListener('click', () => {
    for (const other of document.querySelectorAll('.list-row')) {
      other.removeAttribute('aria-selected');
    }
    row.setAttribute('aria-selected', 'true');
    onSelect();
  });
  return row;
}

function showDocument(entry: ConfigEntry) {
  const doc = el('data-doc');
  const meta = el('data-meta');
  if (!doc || !meta) return;

  meta.textContent = `${entry.email ?? entry.userId} · updated ${stamp(entry.updatedAt)} · ${entry.bytes} B`;
  doc.textContent = entry.raw !== null
    ? entry.raw
    : JSON.stringify(entry.config, null, 2);
}

async function loadAppData() {
  const list = el('data-list');
  if (!list) return;

  try {
    const { store, withoutRow } = await call<AppData>('/app-data');
    setError('data-error', store.error);

    const pathNote = el('data-path');
    if (pathNote) {
      pathNote.textContent = store.present
        ? store.path
        : `${store.path} — not created yet; bicing-api makes it on first save.`;
    }

    list.replaceChildren();

    for (const entry of store.entries) {
      const label = entry.email ?? 'orphaned row';
      const bits = [stamp(entry.updatedAt)];
      if (entry.raw !== null) bits.push('unparseable');
      if (!entry.email) bits.push('no matching user');
      list.append(listRow(label, bits.join(' · '), () => showDocument(entry)));
    }

    for (const user of withoutRow) {
      const row = listRow(user.email, 'never saved', () => {
        const doc = el('data-doc');
        const meta = el('data-meta');
        if (meta) meta.textContent = `${user.email} · no row`;
        if (doc) doc.textContent = 'No stored document. bicing-api serves defaults for this user.';
      });
      list.append(row);
    }

    if (!list.childElementCount) {
      const empty = document.createElement('div');
      empty.className = 'list-row hint';
      empty.textContent = 'No accounts.';
      list.append(empty);
    }
  } catch (err) {
    setError('data-error', (err as Error).message);
    list.replaceChildren();
  }
}

/* ---- process control ---- */

interface Pm2Process {
  name: string;
  status: string;
  pid: number | null;
  uptimeMs: number | null;
  restarts: number | null;
  memoryBytes: number | null;
  cpu: number | null;
  execMode: string | null;
  instances: number | null;
}

interface DeployJob {
  id: string;
  key: string;
  status: 'running' | 'succeeded' | 'failed';
  startedAt: number;
  finishedAt: number | null;
  exitCode: number | null;
  output: string;
  truncated: boolean;
  error: string | null;
}

function duration(ms: number): string {
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h ${m % 60}m` : `${Math.floor(h / 24)}d ${h % 24}h`;
}

function stat(label: string, value: Node | string): HTMLDivElement {
  const box = document.createElement('div');
  box.className = 'stat';
  const top = document.createElement('span');
  top.className = 'hint';
  top.textContent = label;
  const bottom = document.createElement('span');
  bottom.className = 'num';
  bottom.append(value);
  box.append(top, bottom);
  return box;
}

async function loadPm2() {
  const body = el('pm2-body');
  const meta = el('pm2-meta');
  if (!body) return;

  try {
    const status = await call<{ available: boolean; processes: Pm2Process[]; error: string | null }>(
      '/pm2/status',
    );
    // pm2 simply not being installed is a configuration state, not a fault, and
    // the panel says so in place — the red banner is for errors that need one
    // (jlist returning something unparseable, a command that failed).
    setError('pm2-error', status.available ? status.error : null);

    body.replaceChildren();
    if (!status.available || status.processes.length === 0) {
      const note = document.createElement('span');
      note.className = 'hint';
      note.textContent = status.available
        ? 'pm2 is available but reported no processes.'
        : 'Process control needs pm2 on the router’s PATH.';
      body.append(note);
      if (meta) meta.textContent = '';
      return;
    }

    for (const proc of status.processes) {
      const head = document.createElement('div');
      head.className = 'deploy-head';

      const left = document.createElement('div');
      left.className = 'stats';
      const name = document.createElement('div');
      name.className = 'stat';
      const nameTop = document.createElement('strong');
      nameTop.textContent = proc.name;
      const nameSub = document.createElement('span');
      nameSub.className = 'hint';
      nameSub.textContent = [proc.execMode, proc.instances ? `${proc.instances} instance` : null]
        .filter(Boolean)
        .join(' · ');
      name.append(nameTop, nameSub);
      left.append(name);

      left.append(stat('Status', pill(proc.status, proc.status === 'online' ? 'ok' : 'bad')));
      if (proc.uptimeMs !== null) left.append(stat('Uptime', duration(proc.uptimeMs)));
      if (proc.restarts !== null) left.append(stat('Restarts', String(proc.restarts)));
      if (proc.memoryBytes !== null) {
        left.append(stat('Memory', `${Math.round(proc.memoryBytes / 1048576)} MB`));
      }
      if (proc.cpu !== null) left.append(stat('CPU', `${proc.cpu}%`));

      const reload = document.createElement('button');
      reload.className = 'btn';
      reload.textContent = 'Reload';
      reload.addEventListener('click', () => doReload(reload));

      head.append(left, reload);
      body.append(head);
    }
    if (meta) meta.textContent = '';
  } catch (err) {
    setError('pm2-error', (err as Error).message);
  }
}

async function doReload(button: HTMLButtonElement) {
  const ok = await confirmPhrase(
    'Reload negre-co-server?',
    'Restarts the router that is serving this page. Every mounted app goes down for a moment, and this session reconnects when it returns.',
    'reload',
  );
  if (!ok) return;

  button.disabled = true;
  const banner = el('reload-banner');
  const detail = el('reload-detail');
  const title = el('reload-title');

  try {
    await call('/pm2/reload', { method: 'POST' });
  } catch (err) {
    setError('pm2-error', (err as Error).message);
    button.disabled = false;
    return;
  }

  if (banner) banner.hidden = false;
  const startedAt = Date.now();

  // The 202 only says the reload was accepted — this process is about to be
  // replaced, so health is the only thing that can confirm it came back.
  const poll = window.setInterval(async () => {
    const elapsed = Math.round((Date.now() - startedAt) / 1000);
    if (detail) detail.textContent = `Polling /backoffice/api/health · ${elapsed}s elapsed`;

    try {
      const res = await fetch(`${API}/health`, { credentials: 'include', cache: 'no-store' });
      if (!res.ok) return;
    } catch {
      return; // still down, keep waiting
    }

    // Only trust a health check that arrives after the process actually went
    // away; an immediate 200 is the old process answering before pm2 kills it.
    if (Date.now() - startedAt < 2000) return;

    window.clearInterval(poll);
    if (title) title.textContent = 'Back up';
    if (detail) detail.textContent = `Returned after ${elapsed}s`;
    button.disabled = false;
    window.setTimeout(() => {
      if (banner) banner.hidden = true;
      if (title) title.textContent = 'Reloading — waiting for the server to come back';
      void loadPm2();
    }, 2500);
  }, 1000);
}

async function loadLogs() {
  const body = el('log-body');
  const select = el<HTMLSelectElement>('log-lines');
  if (!body) return;

  body.textContent = 'Loading…';
  try {
    const result = await call<{ available: boolean; text: string; error: string | null }>(
      `/logs?lines=${encodeURIComponent(select?.value ?? '200')}`,
    );
    body.textContent =
      result.text.trim() ||
      result.error ||
      (result.available ? 'No output.' : 'pm2 is not on the router’s PATH.');
  } catch (err) {
    body.textContent = (err as Error).message;
  }
}

const deployJobs = new Map<string, DeployJob>();

async function loadDeploys() {
  const list = el('deploy-list');
  if (!list) return;

  try {
    const { apps } = await call<{ apps: AppStatus[] }>('/apps');
    list.replaceChildren();

    for (const app of apps.filter((a) => a.deployReady)) {
      const row = document.createElement('div');
      row.className = 'deploy-row';
      row.dataset.key = app.key;

      const head = document.createElement('div');
      head.className = 'deploy-head';
      const name = document.createElement('span');
      name.textContent = app.name;
      const button = document.createElement('button');
      button.className = 'btn sm';
      button.textContent = 'Deploy';
      button.addEventListener('click', () => startDeploy(app, row, button));
      head.append(name, button);
      row.append(head);
      list.append(row);
    }

    if (!list.childElementCount) {
      const empty = document.createElement('div');
      empty.className = 'list-row hint';
      empty.textContent = 'No app here has a deploy.sh.';
      list.append(empty);
    }
  } catch (err) {
    setError('deploy-error', (err as Error).message);
  }
}

async function startDeploy(app: AppStatus, row: HTMLElement, button: HTMLButtonElement) {
  const ok = await confirmPhrase(
    `Deploy ${app.name}?`,
    `Runs that repo's own deploy.sh on the droplet. It pulls, builds, and replaces what is currently served at ${app.mounts.join(', ')}.`,
    app.name,
  );
  if (!ok) return;

  button.disabled = true;
  setError('deploy-error', null);

  try {
    const { job } = await call<{ job: DeployJob }>(`/deploy/${encodeURIComponent(app.key)}`, {
      method: 'POST',
    });
    deployJobs.set(app.key, job);
    followJob(job, row, button);
  } catch (err) {
    setError('deploy-error', (err as Error).message);
    button.disabled = false;
  }
}

function renderJob(job: DeployJob, row: HTMLElement) {
  let out = row.querySelector<HTMLPreElement>('.deploy-out');
  if (!out) {
    out = document.createElement('pre');
    out.className = 'deploy-out';
    row.append(out);
  }
  out.textContent = job.output || '(no output yet)';
  out.scrollTop = out.scrollHeight;

  let badge = row.querySelector<HTMLElement>('.deploy-badge');
  if (!badge) {
    badge = document.createElement('span');
    badge.className = 'deploy-badge';
    row.querySelector('.deploy-head')?.insertBefore(badge, row.querySelector('.deploy-head button'));
  }
  badge.replaceChildren(
    job.status === 'running'
      ? pill(`running ${duration(Date.now() - job.startedAt)}`, 'warn')
      : job.status === 'succeeded'
        ? pill('succeeded', 'ok')
        : pill(job.error ?? `failed (exit ${job.exitCode})`, 'bad'),
  );
}

function followJob(job: DeployJob, row: HTMLElement, button: HTMLButtonElement) {
  renderJob(job, row);
  const poll = window.setInterval(async () => {
    try {
      const fresh = await call<{ job: DeployJob }>(`/deploy/${encodeURIComponent(job.id)}`);
      renderJob(fresh.job, row);
      if (fresh.job.status !== 'running') {
        window.clearInterval(poll);
        button.disabled = false;
        void loadApps();
      }
    } catch {
      // A reload mid-deploy loses the job; stop polling rather than spin.
      window.clearInterval(poll);
      button.disabled = false;
    }
  }, 1500);
}

el('log-refresh')?.addEventListener('click', () => void loadLogs());
el('log-lines')?.addEventListener('change', () => void loadLogs());

/* ---- system ---- */

interface Volume {
  paths: string[];
  totalBytes: number;
  usedBytes: number;
  availableBytes: number;
  reservedBytes: number;
}

interface SystemInfo {
  hostname: string;
  os: string;
  kernel: string;
  arch: string;
  cpu: { model: string; cores: number; speedMHz: number | null };
  loadAverage: [number, number, number];
  uptimeSeconds: number;
  node: string;
  memory: { totalBytes: number; usedBytes: number; availableBytes: number; approximate: boolean };
  swap: { totalBytes: number; usedBytes: number } | null;
  volumes: Volume[];
  errors: string[];
}

/** Binary units, labelled the way df -h and free -h print them. */
function bytes(n: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = n;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value < 10 && unit > 0 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

/**
 * A usage meter row: name, bar, and the figures in text. The bar's colour
 * carries severity, so the state is also spelled out as a pill — never colour
 * alone. Thresholds are the usual ones for a disk: 80% is worth a look, 90% is
 * where a deploy's `npm ci` starts failing.
 */
function meter(
  label: string,
  sub: string,
  used: number,
  capacity: number,
  detail: string,
  // An approximate reading (os.freemem off Linux counts cache as used) would
  // flag "critical" on any healthy Mac, so it gets a neutral bar and no verdict.
  approximate = false,
): HTMLDivElement {
  const ratio = capacity > 0 ? Math.min(used / capacity, 1) : 0;
  const pct = Math.round(ratio * 100);
  const tone = approximate ? 'muted' : ratio >= 0.9 ? 'bad' : ratio >= 0.8 ? 'warn' : 'ok';

  const row = document.createElement('div');
  row.className = 'meter-row';

  const head = document.createElement('div');
  head.className = 'meter-head';
  const name = stacked();
  const top = document.createElement('span');
  top.textContent = label;
  name.append(top);
  if (sub) {
    const below = document.createElement('span');
    below.className = 'path';
    below.textContent = sub;
    name.append(below);
  }
  const figure = document.createElement('div');
  figure.className = 'row';
  const amount = document.createElement('span');
  amount.className = 'num';
  amount.textContent = `${pct}% used`;
  figure.append(amount);
  if (tone === 'warn' || tone === 'bad') {
    figure.append(pill(tone === 'bad' ? 'critical' : 'getting full', tone));
  }
  head.append(name, figure);

  const bar = document.createElement('div');
  bar.className = `meter ${tone}`;
  bar.setAttribute('role', 'meter');
  bar.setAttribute('aria-label', label);
  bar.setAttribute('aria-valuemin', '0');
  bar.setAttribute('aria-valuemax', '100');
  bar.setAttribute('aria-valuenow', String(pct));
  const fill = document.createElement('i');
  fill.style.width = `${ratio * 100}%`;
  bar.append(fill);

  const foot = document.createElement('span');
  foot.className = 'hint num';
  foot.textContent = detail;

  row.append(head, bar, foot);
  return row;
}

function renderSpecs(info: SystemInfo) {
  const box = el('system-specs');
  if (!box) return;

  const [one, five, fifteen] = info.loadAverage;
  const cpu = `${info.cpu.cores} \u00d7 ${info.cpu.model}`;

  const specs = document.createElement('div');
  specs.className = 'stats';
  specs.append(
    stat('Host', info.hostname),
    stat('OS', info.os),
    stat('Kernel', `${info.kernel} \u00b7 ${info.arch}`),
    stat('CPU', info.cpu.speedMHz ? `${cpu} @ ${(info.cpu.speedMHz / 1000).toFixed(1)} GHz` : cpu),
    stat('Memory', bytes(info.memory.totalBytes)),
    stat('Disk', bytes(info.volumes.reduce((sum, v) => sum + v.totalBytes, 0))),
  );

  const live = document.createElement('div');
  live.className = 'stats';
  live.append(
    stat('Uptime', duration(info.uptimeSeconds * 1000)),
    // Load only means something against the core count: 1.0 on one vCPU is a
    // full machine, on four it is a quarter of one.
    stat('Load 1 / 5 / 15 min', `${one.toFixed(2)} / ${five.toFixed(2)} / ${fifteen.toFixed(2)}`),
    stat('Node', info.node),
  );

  box.replaceChildren(specs, live);
}

function renderMemory(info: SystemInfo) {
  const body = el('memory-body');
  const meta = el('memory-meta');
  if (!body) return;

  const { memory, swap } = info;
  const rows = [
    meter(
      'RAM',
      '',
      memory.usedBytes,
      memory.totalBytes,
      `${bytes(memory.usedBytes)} used \u00b7 ${bytes(memory.availableBytes)} available \u00b7 ${bytes(memory.totalBytes)} total`,
      memory.approximate,
    ),
  ];
  if (swap) {
    rows.push(
      meter(
        'Swap',
        '',
        swap.usedBytes,
        swap.totalBytes,
        `${bytes(swap.usedBytes)} used \u00b7 ${bytes(swap.totalBytes - swap.usedBytes)} free \u00b7 ${bytes(swap.totalBytes)} total`,
      ),
    );
  }
  body.replaceChildren(...rows);

  if (meta) {
    meta.textContent = memory.approximate
      ? 'approximate: no /proc/meminfo, so page cache counts as used'
      : swap
        ? 'available includes reclaimable cache'
        : 'available includes reclaimable cache \u00b7 no swap configured';
  }
}

function renderDisk(info: SystemInfo) {
  const body = el('disk-body');
  if (!body) return;

  if (info.volumes.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'meter-row hint';
    empty.textContent = 'No filesystem could be read.';
    body.replaceChildren(empty);
    return;
  }

  body.replaceChildren(
    ...info.volumes.map((v) => {
      // Percent is used / (used + available), as df computes it: root's reserve
      // is space this process can never write, so it is not "remaining".
      const usable = v.usedBytes + v.availableBytes;
      const reserved = v.reservedBytes > 0 ? ` \u00b7 ${bytes(v.reservedBytes)} reserved for root` : '';
      return meter(
        v.paths[0],
        v.paths.length > 1 ? `also ${v.paths.slice(1).join(', ')}` : '',
        v.usedBytes,
        usable,
        `${bytes(v.usedBytes)} used \u00b7 ${bytes(v.availableBytes)} available \u00b7 ${bytes(v.totalBytes)} total${reserved}`,
      );
    }),
  );
}

async function loadSystem() {
  const button = el<HTMLButtonElement>('system-refresh');
  if (button) button.disabled = true;

  try {
    const info = await call<SystemInfo>('/system');
    setError('system-error', info.errors.length ? info.errors.join('; ') : null);
    renderSpecs(info);
    renderMemory(info);
    renderDisk(info);
    const meta = el('system-meta');
    if (meta) meta.textContent = `as of ${new Date().toTimeString().slice(0, 8)}`;
  } catch (err) {
    setError('system-error', (err as Error).message);
  } finally {
    if (button) button.disabled = false;
  }
}

el('system-refresh')?.addEventListener('click', () => void loadSystem());

/**
 * One session read, used for two things: naming the account in the header, and
 * knowing which row is your own so it offers no Delete button. requireAdmin has
 * already vouched for the session server-side — this is presentation only, and
 * the API refuses a self-delete regardless of what the page renders.
 */
async function init() {
  try {
    const res = await fetch('/api/auth/get-session', { credentials: 'include' });
    if (res.ok) {
      const session = (await res.json()) as { user?: { email?: string } } | null;
      currentEmail = session?.user?.email ?? null;
    }
  } catch {
    // Leave it unset: every screen still works without knowing who is looking.
  }

  const header = el('admin-email');
  if (header && currentEmail) header.textContent = currentEmail;

  await Promise.all([
    loadUsers(),
    loadInvites(),
    loadApps(),
    loadAppData(),
    loadPm2(),
    loadLogs(),
    loadDeploys(),
    loadSystem(),
  ]);
}

init();
