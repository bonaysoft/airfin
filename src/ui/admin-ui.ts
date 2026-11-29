export function renderAirfinUi(initialMode: 'setup' | 'admin'): string {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Airfin — ${initialMode === 'setup' ? '初始化向导' : '管理控制台'}</title>
  <style>
    :root {
      --bg: #0d1117;
      --surface: #161b22;
      --surface-2: #1f2630;
      --border: #2d3540;
      --text: #e6edf3;
      --muted: #8b949e;
      --primary: #00a4dc;
      --primary-hover: #1cb7ec;
      --success: #2ea043;
      --danger: #f85149;
      --warning: #d29922;
      --radius: 10px;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif;
      background: radial-gradient(circle at top, #132238 0%, var(--bg) 48%);
      color: var(--text);
      min-height: 100vh;
      line-height: 1.5;
    }
    a { color: var(--primary); text-decoration: none; }
    a:hover { text-decoration: underline; }
    .container { max-width: 880px; margin: 0 auto; padding: 28px 20px 64px; }
    .topbar {
      display: flex; align-items: center; justify-content: space-between;
      margin-bottom: 24px; gap: 12px; flex-wrap: wrap;
    }
    .brand { display: flex; align-items: center; gap: 10px; font-size: 20px; font-weight: 700; }
    .brand-dot {
      width: 30px; height: 30px; border-radius: 8px;
      background: linear-gradient(135deg, #00a4dc, #7c3aed);
      display: grid; place-items: center; font-size: 16px; color: #fff;
    }
    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 22px;
      margin-bottom: 16px;
    }
    h1, h2, h3 { margin: 0 0 12px; font-weight: 600; }
    h2 { font-size: 18px; }
    h3 { font-size: 15px; color: var(--text); }
    p.muted, .muted { color: var(--muted); font-size: 13px; margin-top: 0; }
    .stepper {
      display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-bottom: 22px;
    }
    .step-pill {
      background: var(--surface); border: 1px solid var(--border);
      border-radius: 8px; padding: 10px 12px; font-size: 13px; color: var(--muted);
      display: flex; align-items: center; gap: 8px; cursor: pointer;
    }
    .step-pill.active { border-color: var(--primary); color: var(--text); background: #122436; }
    .step-pill.done { border-color: #238636; color: #7ee787; }
    .step-num {
      width: 22px; height: 22px; border-radius: 99px; font-size: 12px; font-weight: 600;
      display: grid; place-items: center; background: var(--surface-2); flex-shrink: 0;
    }
    .step-pill.active .step-num { background: var(--primary); color: #000; }
    .step-pill.done .step-num { background: #238636; color: #fff; }
    .field { margin-bottom: 14px; }
    .field label { display: block; font-size: 13px; color: var(--muted); margin-bottom: 6px; }
    input, select, textarea {
      width: 100%; background: var(--bg); color: var(--text);
      border: 1px solid var(--border); border-radius: 8px;
      padding: 10px 12px; font-size: 14px; font-family: inherit;
    }
    input:focus, select:focus, textarea:focus { outline: none; border-color: var(--primary); }
    textarea { min-height: 110px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
    .row { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
    @media (max-width: 640px) {
      .row { grid-template-columns: 1fr; }
      .stepper { grid-template-columns: repeat(2, 1fr); }
    }
    .btn {
      display: inline-flex; align-items: center; justify-content: center; gap: 6px;
      padding: 9px 16px; border-radius: 8px; font-size: 14px; font-weight: 500;
      border: 1px solid var(--border); background: var(--surface-2); color: var(--text);
      cursor: pointer; transition: 0.15s;
    }
    .btn:hover { border-color: #4b5563; }
    .btn:disabled { opacity: 0.55; cursor: not-allowed; }
    .btn-primary { background: var(--primary); border-color: var(--primary); color: #04121a; font-weight: 600; }
    .btn-primary:hover { background: var(--primary-hover); }
    .btn-danger { background: transparent; border-color: #6e2b2b; color: #ff7b72; }
    .btn-danger:hover { background: #3b1818; }
    .btn-sm { padding: 6px 10px; font-size: 12px; }
    .actions { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; margin-top: 16px; }
    .tabs { display: flex; gap: 6px; border-bottom: 1px solid var(--border); margin-bottom: 18px; flex-wrap: wrap; }
    .tab {
      padding: 9px 14px; font-size: 14px; color: var(--muted); cursor: pointer;
      border-bottom: 2px solid transparent; background: none; border-top: 0; border-left: 0; border-right: 0;
    }
    .tab.active { color: var(--primary); border-bottom-color: var(--primary); font-weight: 600; }
    .alert {
      padding: 10px 14px; border-radius: 8px; font-size: 13px; margin-bottom: 14px;
      border: 1px solid var(--border); background: var(--surface-2);
    }
    .alert.ok { border-color: #238636; background: #0f2918; color: #7ee787; }
    .alert.err { border-color: #8e2c2c; background: #2d1215; color: #ffa198; }
    .list-item {
      display: flex; align-items: center; justify-content: space-between; gap: 12px;
      padding: 12px 14px; border: 1px solid var(--border); border-radius: 8px;
      background: var(--bg); margin-bottom: 8px; flex-wrap: wrap;
    }
    .badge {
      display: inline-block; padding: 2px 8px; border-radius: 99px; font-size: 11px;
      background: var(--surface-2); color: var(--muted); border: 1px solid var(--border);
    }
    .badge.ok { color: #7ee787; border-color: #238636; }
    .badge.blue { color: #79c0ff; border-color: #1f6feb; }
    details.guide {
      background: var(--bg); border: 1px solid var(--border); border-radius: 8px;
      padding: 10px 14px; margin-bottom: 14px; font-size: 13px; color: var(--muted);
    }
    details.guide summary { cursor: pointer; color: var(--text); font-weight: 500; }
    details.guide ol { margin: 8px 0 4px 18px; padding: 0; }
    details.guide li { margin-bottom: 4px; }
    .folder-box {
      border: 1px solid var(--border); border-radius: 8px; background: var(--bg);
      padding: 12px; margin-top: 8px;
    }
    .folder-list { max-height: 220px; overflow-y: auto; margin-top: 8px; }
    .folder-row {
      display: flex; align-items: center; justify-content: space-between;
      padding: 7px 10px; border-radius: 6px; cursor: pointer; font-size: 13px;
    }
    .folder-row:hover { background: var(--surface-2); }
    .breadcrumb { display: flex; gap: 6px; flex-wrap: wrap; font-size: 12px; color: var(--muted); align-items: center; }
    .breadcrumb span { cursor: pointer; color: var(--primary); }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
    .checkbox-group { display: flex; gap: 10px; flex-wrap: wrap; }
    .checkbox-pill {
      display: inline-flex; align-items: center; gap: 6px; padding: 6px 10px;
      border: 1px solid var(--border); border-radius: 6px; font-size: 13px; cursor: pointer;
    }
    .checkbox-pill input { width: auto; margin: 0; }
  </style>
</head>
<body>
  <div class="container" id="app"></div>

  <script>
    const INITIAL_MODE = ${JSON.stringify(initialMode)};
    const TOKEN_KEY = 'airfin_admin_token';
    const USER_KEY = 'airfin_admin_user';

    const state = {
      mode: INITIAL_MODE,
      token: localStorage.getItem(TOKEN_KEY) || '',
      username: localStorage.getItem(USER_KEY) || '',
      status: null,
      step: 1,
      adminTab: 'overview',
      storageTab: 'sa',
      flash: null,
      settings: null,
      storages: [],
      libraries: [],
      users: [],
      syncStatus: null,
      folderPicker: {
        open: false,
        storageId: '',
        path: [{ id: '__roots__', name: '根目录' }],
        folders: [],
        loading: false,
      },
      selectedRootFolderId: '',
      selectedRootFolderName: '',
    };

    const params = new URLSearchParams(location.search);
    if (params.get('step')) state.step = Number(params.get('step')) || 1;
    if (params.get('tab')) state.adminTab = params.get('tab');
    if (params.get('oauth') === 'ok') {
      state.flash = { type: 'ok', text: 'Google Drive OAuth 授权成功，已保存凭证！' };
    } else if (params.get('oauth_error')) {
      state.flash = { type: 'err', text: params.get('oauth_error') };
    }

    function setFlash(type, text) {
      state.flash = { type, text };
      render();
    }

    async function api(path, opts = {}) {
      const headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});
      if (state.token) headers['Authorization'] = 'Bearer ' + state.token;
      const res = await fetch(path, Object.assign({}, opts, { headers }));
      const text = await res.text();
      let data = null;
      try { data = text ? JSON.parse(text) : null; } catch {}
      if (!res.ok) {
        if (res.status === 401 && state.token && path.startsWith('/api/admin/')) {
          localStorage.removeItem(TOKEN_KEY);
          state.token = '';
        }
        throw new Error((data && data.error) || ('HTTP ' + res.status));
      }
      return data;
    }

    function esc(s) {
      return String(s ?? '').replace(/[&<>"']/g, (c) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
      }[c]));
    }

    async function loadInitialData() {
      try {
        state.status = await api('/api/setup/status');
        if (state.mode === 'setup' && state.status.initialized && state.token && !params.get('step')) {
          if (state.status.libraryCount > 0) state.step = 4;
          else if (state.status.storageCount > 0) state.step = 4;
          else if (state.status.hasTmdb) state.step = 3;
          else state.step = 2;
        }
        if (state.token) {
          await refreshAdminData();
        }
      } catch (e) {
        state.flash = { type: 'err', text: e.message };
      }
      render();
    }

    async function refreshAdminData() {
      if (!state.token) return;
      try {
        const [settings, storages, libs, users, sync] = await Promise.all([
          api('/api/admin/settings'),
          api('/api/admin/storages'),
          api('/api/admin/libraries'),
          api('/api/admin/users'),
          api('/api/admin/sync/status'),
        ]);
        state.settings = settings;
        state.storages = storages.storages || [];
        state.libraries = libs.libraries || [];
        state.users = users.users || [];
        state.syncStatus = sync;
      } catch (e) {
        if (!state.token) render();
      }
    }

    async function handleAdminLogin(e) {
      e.preventDefault();
      const username = document.getElementById('login-user').value.trim();
      const password = document.getElementById('login-pass').value;
      try {
        const res = await fetch('/Users/AuthenticateByName', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ Username: username, Pw: password }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || '登录失败');
        if (!data.User?.Policy?.IsAdministrator) {
          throw new Error('该账号不是管理员，请使用管理员账号登录');
        }
        state.token = data.AccessToken;
        state.username = data.User.Name;
        localStorage.setItem(TOKEN_KEY, state.token);
        localStorage.setItem(USER_KEY, state.username);
        state.flash = null;
        await refreshAdminData();
        if (state.mode === 'setup' && state.step === 1) state.step = 2;
        render();
      } catch (err) {
        setFlash('err', err.message);
      }
    }

    function logout() {
      localStorage.removeItem(TOKEN_KEY);
      localStorage.removeItem(USER_KEY);
      state.token = '';
      state.username = '';
      render();
    }

    async function handleSetupInit(e) {
      e.preventDefault();
      const serverName = document.getElementById('setup-server').value.trim() || 'Airfin';
      const username = document.getElementById('setup-user').value.trim();
      const password = document.getElementById('setup-pass').value;
      try {
        const res = await api('/api/setup/init', {
          method: 'POST',
          body: JSON.stringify({ serverName, username, password }),
        });
        state.token = res.token;
        state.username = res.user.username;
        localStorage.setItem(TOKEN_KEY, state.token);
        localStorage.setItem(USER_KEY, state.username);
        state.status = await api('/api/setup/status');
        await refreshAdminData();
        state.step = 2;
        setFlash('ok', '管理员账号创建成功，继续配置 TMDB 元数据刮削。');
      } catch (err) {
        setFlash('err', err.message);
      }
    }

    async function handleTestTmdb(inputId) {
      const apiKey = document.getElementById(inputId).value.trim();
      try {
        const res = await api('/api/admin/settings/test-tmdb', {
          method: 'POST',
          body: JSON.stringify({ apiKey: apiKey || undefined }),
        });
        setFlash(res.ok ? 'ok' : 'err', res.ok ? res.message : res.error);
      } catch (err) {
        setFlash('err', err.message);
      }
    }

    async function handleSaveTmdb(e, nextStep) {
      e.preventDefault();
      const tmdbApiKey = document.getElementById('tmdb-key').value.trim();
      const tmdbLanguage = document.getElementById('tmdb-lang').value;
      try {
        const payload = { tmdbLanguage };
        if (tmdbApiKey) payload.tmdbApiKey = tmdbApiKey;
        await api('/api/admin/settings', { method: 'PUT', body: JSON.stringify(payload) });
        await refreshAdminData();
        if (nextStep) state.step = nextStep;
        setFlash('ok', 'TMDB 设置已保存');
      } catch (err) {
        setFlash('err', err.message);
      }
    }

    async function handleSaveSa(e) {
      e.preventDefault();
      const id = document.getElementById('sa-id').value.trim() || 'gdrive-main';
      const name = document.getElementById('sa-name').value.trim() || 'Google Drive';
      const serviceAccountJson = document.getElementById('sa-json').value.trim();
      try {
        await api('/api/admin/storages', {
          method: 'POST',
          body: JSON.stringify({ id, name, type: 'gdrive', serviceAccountJson }),
        });
        const test = await api('/api/admin/storages/' + encodeURIComponent(id) + '/test', { method: 'POST' });
        await refreshAdminData();
        if (test.ok) {
          setFlash('ok', '网盘已保存并连接成功（' + (test.account || id) + '）');
        } else {
          setFlash('err', '网盘已保存，但连接测试失败：' + test.error);
        }
      } catch (err) {
        setFlash('err', err.message);
      }
    }

    async function handleStartOAuth(e) {
      e.preventDefault();
      const storageId = document.getElementById('oa-id').value.trim() || 'gdrive-main';
      const name = document.getElementById('oa-name').value.trim() || 'Google Drive';
      const clientId = document.getElementById('oa-cid').value.trim();
      const clientSecret = document.getElementById('oa-csec').value.trim();
      const returnTo = state.mode === 'setup' ? '/setup?step=3' : '/admin?tab=storages';
      try {
        const res = await api('/api/admin/oauth/gdrive/start', {
          method: 'POST',
          body: JSON.stringify({ storageId, name, clientId, clientSecret, returnTo }),
        });
        location.href = res.authUrl;
      } catch (err) {
        setFlash('err', err.message);
      }
    }

    async function handleTestStorage(id) {
      try {
        const res = await api('/api/admin/storages/' + encodeURIComponent(id) + '/test', { method: 'POST' });
        setFlash(res.ok ? 'ok' : 'err', res.ok ? ('连接正常：' + (res.account || id)) : ('连接失败：' + res.error));
      } catch (err) {
        setFlash('err', err.message);
      }
    }

    async function handleDeleteStorage(id) {
      if (!confirm('确认删除网盘配置 "' + id + '"？')) return;
      try {
        await api('/api/admin/storages/' + encodeURIComponent(id), { method: 'DELETE' });
        await refreshAdminData();
        setFlash('ok', '已删除网盘配置 ' + id);
      } catch (err) {
        setFlash('err', err.message);
      }
    }

    async function openFolderPicker(storageId) {
      if (!storageId) return setFlash('err', '请先选择网盘');
      state.folderPicker = {
        open: true,
        storageId,
        path: [{ id: '__roots__', name: '根目录' }],
        folders: [],
        loading: true,
      };
      render();
      await loadFolders('__roots__');
    }

    async function loadFolders(parentId) {
      state.folderPicker.loading = true;
      render();
      try {
        const res = await api(
          '/api/admin/storages/' + encodeURIComponent(state.folderPicker.storageId) +
          '/folders?parentId=' + encodeURIComponent(parentId)
        );
        state.folderPicker.folders = res.folders || [];
      } catch (err) {
        setFlash('err', '读取目录失败：' + err.message);
      }
      state.folderPicker.loading = false;
      render();
    }

    async function enterFolder(id, name) {
      state.folderPicker.path.push({ id, name });
      await loadFolders(id);
    }

    async function jumpBreadcrumb(idx) {
      state.folderPicker.path = state.folderPicker.path.slice(0, idx + 1);
      const cur = state.folderPicker.path[state.folderPicker.path.length - 1];
      await loadFolders(cur.id);
    }

    function pickFolder(id, name) {
      if (id === '__roots__' || id === '__shared_with_me__') {
        return setFlash('err', '请进入具体文件夹后再选择');
      }
      state.selectedRootFolderId = id;
      state.selectedRootFolderName = name;
      state.folderPicker.open = false;
      render();
      const input = document.getElementById('lib-root');
      if (input) input.value = id;
    }

    async function handleCreateLibrary(e) {
      e.preventDefault();
      const name = document.getElementById('lib-name').value.trim();
      const collectionType = document.getElementById('lib-type').value;
      const storageId = document.getElementById('lib-storage').value;
      const rootFolderId = document.getElementById('lib-root').value.trim() || 'root';
      try {
        await api('/api/admin/libraries', {
          method: 'POST',
          body: JSON.stringify({ name, collectionType, storageId, rootFolderId }),
        });
        state.selectedRootFolderId = '';
        state.selectedRootFolderName = '';
        await refreshAdminData();
        setFlash('ok', '已添加媒体库：' + name);
      } catch (err) {
        setFlash('err', err.message);
      }
    }

    async function handleDeleteLibrary(id, name) {
      if (!confirm('确认删除媒体库 "' + name + '"？')) return;
      try {
        await api('/api/admin/libraries/' + encodeURIComponent(id), { method: 'DELETE' });
        await refreshAdminData();
        setFlash('ok', '已删除媒体库 ' + name);
      } catch (err) {
        setFlash('err', err.message);
      }
    }

    async function handleTriggerSync(fullResync = false) {
      try {
        setFlash('ok', fullResync ? '正在全量扫描同步，请稍候...' : '正在增量同步，请稍候...');
        const res = await api('/api/admin/sync', {
          method: 'POST',
          body: JSON.stringify({ fullResync }),
        });
        await refreshAdminData();
        const summary = (res.results || [])
          .map((r) => r.storageId + ': 新增 ' + r.added + ', 更新 ' + r.updated + ', 删除 ' + r.deleted + (r.errors?.length ? ' (错误: ' + r.errors.join('; ') + ')' : ''))
          .join(' | ');
        setFlash('ok', '同步完成！' + (summary || '无变更'));
      } catch (err) {
        setFlash('err', '同步失败：' + err.message);
      }
    }

    async function handleFinishSetup() {
      try {
        await api('/api/setup/complete', { method: 'POST' });
        if (state.libraries.length > 0) {
          await handleTriggerSync(false);
        } else {
          setFlash('ok', '初始化已完成！你现在可以前往 Jellyfin Web 登录使用。');
        }
      } catch (err) {
        setFlash('err', err.message);
      }
    }

    async function handleCreateUser(e) {
      e.preventDefault();
      const username = document.getElementById('new-user-name').value.trim();
      const password = document.getElementById('new-user-pass').value;
      const isAdmin = document.getElementById('new-user-admin').checked;
      const checks = Array.from(document.querySelectorAll('input[name="new-user-libs"]:checked')).map((el) => el.value);
      const allowedLibraryIds = isAdmin || checks.length === 0 || checks.length === state.libraries.length ? null : checks;
      try {
        await api('/api/admin/users', {
          method: 'POST',
          body: JSON.stringify({ username, password, isAdmin, allowedLibraryIds }),
        });
        await refreshAdminData();
        setFlash('ok', '已创建用户：' + username);
      } catch (err) {
        setFlash('err', err.message);
      }
    }

    async function handleDeleteUser(id, username) {
      if (!confirm('确认删除用户 "' + username + '"？')) return;
      try {
        await api('/api/admin/users/' + encodeURIComponent(id), { method: 'DELETE' });
        await refreshAdminData();
        setFlash('ok', '已删除用户 ' + username);
      } catch (err) {
        setFlash('err', err.message);
      }
    }

    async function handleSaveAllSettings(e) {
      e.preventDefault();
      const payload = {
        serverName: document.getElementById('set-server-name').value.trim(),
        tmdbLanguage: document.getElementById('set-tmdb-lang').value,
      };
      const tk = document.getElementById('set-tmdb-key').value.trim();
      const ws = document.getElementById('set-wh-secret').value.trim();
      const hs = document.getElementById('set-holy-secret').value.trim();
      if (tk) payload.tmdbApiKey = tk;
      if (ws) payload.webhookSecret = ws;
      if (hs) payload.holyarrsWebhookSecret = hs;
      try {
        await api('/api/admin/settings', { method: 'PUT', body: JSON.stringify(payload) });
        await refreshAdminData();
        setFlash('ok', '系统设置已保存');
      } catch (err) {
        setFlash('err', err.message);
      }
    }

    function readJsonFile(inputEl) {
      const file = inputEl.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        const area = document.getElementById('sa-json');
        if (area) area.value = String(reader.result || '');
      };
      reader.readAsText(file);
    }

    function copyText(text) {
      navigator.clipboard?.writeText(text);
      setFlash('ok', '已复制到剪贴板');
    }

    function renderStorageForms() {
      const callbackUrl = location.origin + '/api/oauth/gdrive/callback';
      return \`
        <div class="tabs">
          <button class="tab \${state.storageTab === 'sa' ? 'active' : ''}" onclick="state.storageTab='sa';render()">Service Account JSON（推荐）</button>
          <button class="tab \${state.storageTab === 'oauth' ? 'active' : ''}" onclick="state.storageTab='oauth';render()">Google OAuth2 一键授权</button>
        </div>
        \${state.storageTab === 'sa' ? \`
          <details class="guide">
            <summary>如何获取 Google Service Account JSON？（3 步指引）</summary>
            <ol>
              <li>打开 <a href="https://console.cloud.google.com/apis/library/drive.googleapis.com" target="_blank">Google Cloud Console</a>，启用 <b>Google Drive API</b>。</li>
              <li>进入 <b>IAM &amp; Admin → Service Accounts</b> 创建服务账号，在 <b>Keys</b> 中新增并下载 JSON 密钥文件。</li>
              <li>在 Google Drive 网页里，把你的影视文件夹「共享（查看者）」给 JSON 里的 <code>client_email</code>。</li>
            </ol>
          </details>
          <form onsubmit="handleSaveSa(event)">
            <div class="row">
              <div class="field">
                <label>存储 ID</label>
                <input id="sa-id" value="gdrive-main" required />
              </div>
              <div class="field">
                <label>显示名称</label>
                <input id="sa-name" value="Google Drive" required />
              </div>
            </div>
            <div class="field">
              <label>上传或粘贴 Service Account JSON 文件内容</label>
              <input type="file" accept=".json,application/json" onchange="readJsonFile(this)" style="margin-bottom:8px;padding:7px;" />
              <textarea id="sa-json" placeholder='{"type":"service_account","client_email":"...","private_key":"-----BEGIN PRIVATE KEY-----\\n..."}' required></textarea>
            </div>
            <button class="btn btn-primary" type="submit">保存并测试连接</button>
          </form>
        \` : \`
          <details class="guide">
            <summary>如何配置 Google OAuth2？（可访问本人全部网盘与共享盘）</summary>
            <ol>
              <li>在 Google Cloud Console → <b>APIs &amp; Services → Credentials</b> 创建 <b>OAuth client ID (Web application)</b>。</li>
              <li>将下方回调 URL 添加到 <b>Authorized redirect URIs</b>：<br/>
                <code class="mono">\${esc(callbackUrl)}</code>
                <button type="button" class="btn btn-sm" style="margin-left:6px" onclick="copyText('\${esc(callbackUrl)}')">复制</button>
              </li>
              <li>填入 Client ID 与 Client Secret，点击授权登录 Google 账号即可自动保存 <code>refresh_token</code>。</li>
            </ol>
          </details>
          <form onsubmit="handleStartOAuth(event)">
            <div class="row">
              <div class="field">
                <label>存储 ID</label>
                <input id="oa-id" value="gdrive-main" required />
              </div>
              <div class="field">
                <label>显示名称</label>
                <input id="oa-name" value="我的 Google Drive" required />
              </div>
            </div>
            <div class="row">
              <div class="field">
                <label>Client ID</label>
                <input id="oa-cid" placeholder="xxxx.apps.googleusercontent.com" required />
              </div>
              <div class="field">
                <label>Client Secret</label>
                <input id="oa-csec" type="password" required />
              </div>
            </div>
            <button class="btn btn-primary" type="submit">前往 Google 授权连接</button>
          </form>
        \`}
      \`;
    }

    function renderLibraryForm() {
      const storageOpts = state.storages.map((s) =>
        \`<option value="\${esc(s.id)}">\${esc(s.name)} (\${esc(s.id)})</option>\`
      ).join('');
      const fp = state.folderPicker;
      const curNode = fp.path[fp.path.length - 1];
      return \`
        <form onsubmit="handleCreateLibrary(event)">
          <div class="row">
            <div class="field">
              <label>媒体库名称</label>
              <input id="lib-name" placeholder="例如：电影 / 剧集" required />
            </div>
            <div class="field">
              <label>媒体类型</label>
              <select id="lib-type">
                <option value="movies">电影 (Movies)</option>
                <option value="tvshows">剧集 (TV Shows)</option>
              </select>
            </div>
          </div>
          <div class="row">
            <div class="field">
              <label>绑定网盘</label>
              <select id="lib-storage" required>\${storageOpts || '<option value="">请先接入网盘</option>'}</select>
            </div>
            <div class="field">
              <label>网盘目录 ID（可点击浏览选择）</label>
              <div style="display:flex;gap:8px">
                <input id="lib-root" value="\${esc(state.selectedRootFolderId)}" placeholder="点击右侧浏览或直接填 Folder ID" required />
                <button type="button" class="btn" onclick="openFolderPicker(document.getElementById('lib-storage').value)">浏览目录</button>
              </div>
              \${state.selectedRootFolderName ? \`<div class="muted" style="margin-top:4px">已选择：\${esc(state.selectedRootFolderName)}</div>\` : ''}
            </div>
          </div>
          \${fp.open ? \`
            <div class="folder-box">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
                <div class="breadcrumb">
                  \${fp.path.map((p, i) => \`<span onclick="jumpBreadcrumb(\${i})">\${esc(p.name)}</span>\${i < fp.path.length - 1 ? ' / ' : ''}\`).join('')}
                </div>
                <div style="display:flex;gap:6px">
                  \${curNode.id !== '__roots__' && curNode.id !== '__shared_with_me__' ? \`<button type="button" class="btn btn-sm btn-primary" onclick="pickFolder('\${esc(curNode.id)}', '\${esc(curNode.name)}')">选择当前目录</button>\` : ''}
                  <button type="button" class="btn btn-sm" onclick="state.folderPicker.open=false;render()">关闭</button>
                </div>
              </div>
              <div class="folder-list">
                \${fp.loading ? '<p class="muted">正在读取云盘目录...</p>' : (fp.folders.length === 0 ? '<p class="muted">此目录下没有子文件夹</p>' : fp.folders.map((f) => \`
                  <div class="folder-row">
                    <div onclick="enterFolder('\${esc(f.id)}', '\${esc(f.name)}')" style="flex:1">📁 \${esc(f.name)}</div>
                    \${f.id !== '__shared_with_me__' ? \`<button type="button" class="btn btn-sm" onclick="pickFolder('\${esc(f.id)}', '\${esc(f.name)}')">选择</button>\` : ''}
                  </div>
                \`).join(''))}
              </div>
            </div>
          \` : ''}
          <div class="actions">
            <button class="btn btn-primary" type="submit" \${state.storages.length === 0 ? 'disabled' : ''}>添加媒体库</button>
          </div>
        </form>
      \`;
    }

    function renderLoginCard(subtitle) {
      return \`
        <div class="card" style="max-width:440px;margin:40px auto">
          <h2>管理员登录</h2>
          <p class="muted">\${esc(subtitle)}</p>
          <form onsubmit="handleAdminLogin(event)">
            <div class="field"><label>管理员用户名</label><input id="login-user" required /></div>
            <div class="field"><label>密码</label><input id="login-pass" type="password" required /></div>
            <button class="btn btn-primary" type="submit" style="width:100%">登录控制台</button>
          </form>
          <div style="margin-top:14px;text-align:center;font-size:13px"><a href="/web/">返回 Jellyfin Web</a></div>
        </div>
      \`;
    }

    function renderSetup() {
      const st = state.status || {};
      if (st.initialized && !state.token) {
        return renderLoginCard('服务器已完成管理员初始化，请使用管理员账号登录继续配置。');
      }
      const steps = [
        { n: 1, label: '创建管理员' },
        { n: 2, label: 'TMDB 刮削' },
        { n: 3, label: '接入网盘' },
        { n: 4, label: '媒体库与同步' },
      ];
      let body = '';
      if (state.step === 1) {
        body = \`
          <div class="card">
            <h2>第 1 步：创建首个管理员账号</h2>
            <p class="muted">此账号将用于登录 Jellyfin 客户端（Infuse / VidHub / Web）以及 Airfin 管理控制台。</p>
            <form onsubmit="handleSetupInit(event)">
              <div class="field"><label>服务器名称</label><input id="setup-server" value="\${esc(st.serverName || 'Airfin')}" required /></div>
              <div class="row">
                <div class="field"><label>管理员用户名</label><input id="setup-user" value="admin" required /></div>
                <div class="field"><label>密码（至少 4 位）</label><input id="setup-pass" type="password" minlength="4" required /></div>
              </div>
              <div class="actions"><button class="btn btn-primary" type="submit">创建管理员并继续 →</button></div>
            </form>
          </div>
        \`;
      } else if (state.step === 2) {
        body = \`
          <div class="card">
            <h2>第 2 步：配置 TMDB 元数据刮削</h2>
            <p class="muted">用于自动匹配海报、背景图、中文简介和演职员（图片仅存路径，302 直连 TMDB CDN）。<a href="https://www.themoviedb.org/settings/api" target="_blank">获取 TMDB Key ↗</a></p>
            <form onsubmit="handleSaveTmdb(event, 3)">
              <div class="field">
                <label>TMDB API Key（支持 v3 Key 或 v4 Read Access Token）\${state.settings?.hasTmdbApiKey ? ' · <span class="badge ok">已配置 ' + esc(state.settings.tmdbApiKeyMasked) + '</span>' : ''}</label>
                <input id="tmdb-key" placeholder="留空表示保持当前配置，或粘贴新的 TMDB Key" />
              </div>
              <div class="field">
                <label>首选元数据语言</label>
                <select id="tmdb-lang">
                  <option value="zh-CN" \${(state.settings?.tmdbLanguage || 'zh-CN') === 'zh-CN' ? 'selected' : ''}>简体中文 (zh-CN)</option>
                  <option value="zh-TW" \${state.settings?.tmdbLanguage === 'zh-TW' ? 'selected' : ''}>繁體中文 (zh-TW)</option>
                  <option value="en-US" \${state.settings?.tmdbLanguage === 'en-US' ? 'selected' : ''}>English (en-US)</option>
                </select>
              </div>
              <div class="actions">
                <button type="button" class="btn" onclick="handleTestTmdb('tmdb-key')">测试连接</button>
                <button type="submit" class="btn btn-primary">保存并继续 →</button>
                <button type="button" class="btn" onclick="state.step=3;render()">先跳过</button>
              </div>
            </form>
          </div>
        \`;
      } else if (state.step === 3) {
        body = \`
          <div class="card">
            <h2>第 3 步：接入云端网盘（Google Drive）</h2>
            <p class="muted">Airfin 播放时通过 302 直连网盘，不消耗 Worker 流量。</p>
            \${state.storages.length > 0 ? \`
              <div style="margin-bottom:14px">
                <h3>已接入网盘</h3>
                \${state.storages.map((s) => \`
                  <div class="list-item">
                    <div><b>\${esc(s.name)}</b> <span class="badge blue">\${esc(s.id)}</span> <span class="badge">\${esc(s.authMode)}</span> \${s.accountHint ? '<span class="muted">' + esc(s.accountHint) + '</span>' : ''}</div>
                    <div style="display:flex;gap:6px">
                      <button class="btn btn-sm" onclick="handleTestStorage('\${esc(s.id)}')">测试</button>
                      \${s.source === 'db' ? \`<button class="btn btn-sm btn-danger" onclick="handleDeleteStorage('\${esc(s.id)}')">删除</button>\` : ''}
                    </div>
                  </div>
                \`).join('')}
              </div>
            \` : ''}
            \${renderStorageForms()}
            <div class="actions" style="border-top:1px solid var(--border);padding-top:14px">
              <button class="btn" onclick="state.step=2;render()">← 上一步</button>
              <button class="btn btn-primary" onclick="state.step=4;render()">下一步：添加媒体库 →</button>
            </div>
          </div>
        \`;
      } else {
        body = \`
          <div class="card">
            <h2>第 4 步：添加媒体库并首次同步</h2>
            <p class="muted">从云盘目录树直接选择你的电影和剧集文件夹，完成后即可进入 Jellyfin 看片。</p>
            \${renderLibraryForm()}
          </div>
          <div class="card">
            <h3>已添加的媒体库（\${state.libraries.length}）</h3>
            \${state.libraries.length === 0 ? '<p class="muted">暂未添加媒体库，请在上方添加（也可先完成设置稍后在 /admin 添加）。</p>' : state.libraries.map((l) => \`
              <div class="list-item">
                <div><b>\${esc(l.name)}</b> <span class="badge blue">\${esc(l.collectionType)}</span> <span class="muted mono">\${esc(l.storageId)} / \${esc(l.rootFolderId)}</span></div>
                <button class="btn btn-sm btn-danger" onclick="handleDeleteLibrary('\${esc(l.id)}', '\${esc(l.name)}')">删除</button>
              </div>
            \`).join('')}
            <div class="actions" style="border-top:1px solid var(--border);padding-top:14px">
              <button class="btn" onclick="state.step=3;render()">← 上一步</button>
              <button class="btn btn-primary" onclick="handleFinishSetup()">完成设置并开始同步</button>
              <a class="btn" href="/web/">直接进入 Jellyfin Web ↗</a>
              <a class="btn" href="/admin">打开管理控制台</a>
            </div>
          </div>
        \`;
      }

      return \`
        <div class="stepper">
          \${steps.map((s) => \`
            <div class="step-pill \${state.step === s.n ? 'active' : (state.step > s.n ? 'done' : '')}" onclick="if (state.token || \${s.n} === 1) { state.step=\${s.n}; render(); }">
              <span class="step-num">\${state.step > s.n ? '✓' : s.n}</span>
              <span>\${s.label}</span>
            </div>
          \`).join('')}
        </div>
        \${body}
      \`;
    }

    function renderAdmin() {
      if (!state.token) {
        if (state.status && !state.status.initialized) {
          location.href = '/setup';
          return '';
        }
        return renderLoginCard('使用你的 Airfin 管理员账号登录管理控制台。');
      }

      const tabs = [
        ['overview', '概览与同步'],
        ['storages', '网盘存储'],
        ['libraries', '媒体库'],
        ['users', '用户与权限'],
        ['settings', '系统设置与 Webhook'],
      ];

      let content = '';
      if (state.adminTab === 'overview') {
        const states = state.syncStatus?.states || [];
        content = \`
          <div class="card">
            <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px">
              <div>
                <h2>同步状态</h2>
                <p class="muted" style="margin-bottom:0">Cron 每 15 分钟自动增量同步，也可随时手动触发。</p>
              </div>
              <div style="display:flex;gap:8px">
                <button class="btn btn-primary" onclick="handleTriggerSync(false)">立即增量同步</button>
                <button class="btn" onclick="handleTriggerSync(true)">全量重新扫描</button>
              </div>
            </div>
            <div style="margin-top:14px">
              \${states.length === 0 ? '<p class="muted">尚无同步记录。请先在「网盘存储」和「媒体库」完成配置后点击同步。</p>' : states.map((s) => \`
                <div class="list-item">
                  <div>
                    <b>\${esc(s.storageId)}</b>
                    <span class="badge \${s.status === 'idle' ? 'ok' : ''}">\${esc(s.status)}</span>
                    <div class="muted">最近同步：\${esc(s.lastSyncedAt || '从未')} · 新增 \${s.itemsAdded} / 更新 \${s.itemsUpdated} / 删除 \${s.itemsDeleted}</div>
                    \${s.lastError ? \`<div style="color:#ffa198;font-size:12px">\${esc(s.lastError)}</div>\` : ''}
                  </div>
                  <span class="mono muted">cursor: \${esc(s.cursor || '-')}</span>
                </div>
              \`).join('')}
            </div>
          </div>
          <div class="card">
            <h3>客户端接入地址</h3>
            <p class="muted">在 Infuse、VidHub、SenPlayer、Swiftfin 或 Jellyfin Desktop 中添加 Jellyfin 服务器：</p>
            <div class="list-item">
              <code class="mono">\${esc(location.origin)}</code>
              <button class="btn btn-sm" onclick="copyText('\${esc(location.origin)}')">复制地址</button>
            </div>
          </div>
        \`;
      } else if (state.adminTab === 'storages') {
        content = \`
          <div class="card">
            <h2>已接入网盘（\${state.storages.length}）</h2>
            \${state.storages.length === 0 ? '<p class="muted">暂未配置网盘。</p>' : state.storages.map((s) => \`
              <div class="list-item">
                <div><b>\${esc(s.name)}</b> <span class="badge blue">\${esc(s.id)}</span> <span class="badge">\${esc(s.authMode)}</span> \${s.accountHint ? '<span class="muted">' + esc(s.accountHint) + '</span>' : ''}</div>
                <div style="display:flex;gap:6px">
                  <button class="btn btn-sm" onclick="handleTestStorage('\${esc(s.id)}')">测试连接</button>
                  \${s.source === 'db' ? \`<button class="btn btn-sm btn-danger" onclick="handleDeleteStorage('\${esc(s.id)}')">删除</button>\` : '<span class="badge">环境变量</span>'}
                </div>
              </div>
            \`).join('')}
          </div>
          <div class="card">
            <h2>新增 / 更新网盘</h2>
            \${renderStorageForms()}
          </div>
        \`;
      } else if (state.adminTab === 'libraries') {
        content = \`
          <div class="card">
            <h2>媒体库（\${state.libraries.length}）</h2>
            \${state.libraries.length === 0 ? '<p class="muted">暂未添加媒体库。</p>' : state.libraries.map((l) => \`
              <div class="list-item">
                <div><b>\${esc(l.name)}</b> <span class="badge blue">\${esc(l.collectionType)}</span> <span class="muted mono">\${esc(l.storageId)} / \${esc(l.rootFolderId)}</span></div>
                <button class="btn btn-sm btn-danger" onclick="handleDeleteLibrary('\${esc(l.id)}', '\${esc(l.name)}')">删除</button>
              </div>
            \`).join('')}
          </div>
          <div class="card">
            <h2>添加新媒体库</h2>
            \${renderLibraryForm()}
          </div>
        \`;
      } else if (state.adminTab === 'users') {
        content = \`
          <div class="card">
            <h2>用户列表（\${state.users.length}）</h2>
            \${state.users.map((u) => \`
              <div class="list-item">
                <div>
                  <b>\${esc(u.username)}</b>
                  \${u.isAdmin ? '<span class="badge blue">管理员</span>' : '<span class="badge">普通用户</span>'}
                  <span class="muted">库权限：\${u.allowedLibraryIds ? u.allowedLibraryIds.length + ' 个指定库' : '全部媒体库'}</span>
                </div>
                <button class="btn btn-sm btn-danger" onclick="handleDeleteUser('\${esc(u.id)}', '\${esc(u.username)}')">删除</button>
              </div>
            \`).join('')}
          </div>
          <div class="card">
            <h2>添加家人 / 共享账号</h2>
            <form onsubmit="handleCreateUser(event)">
              <div class="row">
                <div class="field"><label>用户名</label><input id="new-user-name" required /></div>
                <div class="field"><label>密码</label><input id="new-user-pass" type="password" minlength="4" required /></div>
              </div>
              <div class="field">
                <label class="checkbox-pill"><input type="checkbox" id="new-user-admin" /> 授予管理员权限</label>
              </div>
              \${state.libraries.length > 0 ? \`
                <div class="field">
                  <label>可访问的媒体库（不勾选则默认允许全部）</label>
                  <div class="checkbox-group">
                    \${state.libraries.map((l) => \`<label class="checkbox-pill"><input type="checkbox" name="new-user-libs" value="\${esc(l.id)}" /> \${esc(l.name)}</label>\`).join('')}
                  </div>
                </div>
              \` : ''}
              <button class="btn btn-primary" type="submit">创建用户</button>
            </form>
          </div>
        \`;
      } else {
        const s = state.settings || {};
        content = \`
          <div class="card">
            <h2>系统与刮削设置</h2>
            <form onsubmit="handleSaveAllSettings(event)">
              <div class="row">
                <div class="field"><label>服务器名称</label><input id="set-server-name" value="\${esc(s.serverName || 'Airfin')}" required /></div>
                <div class="field">
                  <label>TMDB 首选语言</label>
                  <select id="set-tmdb-lang">
                    <option value="zh-CN" \${s.tmdbLanguage === 'zh-CN' ? 'selected' : ''}>简体中文 (zh-CN)</option>
                    <option value="zh-TW" \${s.tmdbLanguage === 'zh-TW' ? 'selected' : ''}>繁體中文 (zh-TW)</option>
                    <option value="en-US" \${s.tmdbLanguage === 'en-US' ? 'selected' : ''}>English (en-US)</option>
                  </select>
                </div>
              </div>
              <div class="field">
                <label>TMDB API Key \${s.hasTmdbApiKey ? '<span class="badge ok">已配置 ' + esc(s.tmdbApiKeyMasked) + '</span>' : '<span class="badge">未配置</span>'}</label>
                <div style="display:flex;gap:8px">
                  <input id="set-tmdb-key" placeholder="留空保持不变，或输入新 Key" />
                  <button type="button" class="btn" onclick="handleTestTmdb('set-tmdb-key')">测试</button>
                </div>
              </div>
              <div class="row">
                <div class="field">
                  <label>通用 / Arr Webhook Secret \${s.hasWebhookSecret ? '<span class="badge ok">已配置</span>' : ''}</label>
                  <input id="set-wh-secret" placeholder="留空保持不变" />
                </div>
                <div class="field">
                  <label>HolyArrs HMAC Secret \${s.hasHolyarrsSecret ? '<span class="badge ok">已配置</span>' : ''}</label>
                  <input id="set-holy-secret" placeholder="留空保持不变" />
                </div>
              </div>
              <button class="btn btn-primary" type="submit">保存设置</button>
            </form>
          </div>
          <div class="card">
            <h3>Webhook 回调端点</h3>
            \${[
              ['Generic 标准事件', location.origin + '/api/webhooks/generic'],
              ['HolyArrs 适配器', location.origin + '/api/webhooks/holyarrs'],
              ['Sonarr / Radarr', location.origin + '/api/webhooks/arr'],
              ['原生 Jellyfin 刷新', location.origin + '/Library/Refresh'],
            ].map(([label, url]) => \`
              <div class="list-item">
                <div><b>\${label}</b><div class="mono muted">\${esc(url)}</div></div>
                <button class="btn btn-sm" onclick="copyText('\${esc(url)}')">复制</button>
              </div>
            \`).join('')}
          </div>
        \`;
      }

      return \`
        <div class="tabs">
          \${tabs.map(([id, label]) => \`<button class="tab \${state.adminTab === id ? 'active' : ''}" onclick="state.adminTab='\${id}';render()">\${label}</button>\`).join('')}
        </div>
        \${content}
      \`;
    }

    function render() {
      const root = document.getElementById('app');
      const flashHtml = state.flash
        ? \`<div class="alert \${state.flash.type}">\${esc(state.flash.text)}</div>\`
        : '';
      root.innerHTML = \`
        <div class="topbar">
          <div class="brand">
            <div class="brand-dot">A</div>
            <span>Airfin</span>
            <span class="badge">\${state.mode === 'setup' ? '初始化向导' : '管理控制台'}</span>
          </div>
          <div style="display:flex;gap:8px;align-items:center">
            <a class="btn btn-sm" href="/web/">Jellyfin Web ↗</a>
            \${state.mode === 'setup' ? '<a class="btn btn-sm" href="/admin">控制台</a>' : '<a class="btn btn-sm" href="/setup">向导</a>'}
            \${state.token ? \`<button class="btn btn-sm" onclick="logout()">退出 (\${esc(state.username || 'Admin')})</button>\` : ''}
          </div>
        </div>
        \${flashHtml}
        \${state.mode === 'setup' ? renderSetup() : renderAdmin()}
      \`;
    }

    render();
    loadInitialData();
  </script>
</body>
</html>`;
}
