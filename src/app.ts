import { Hono, type Context } from 'hono';
import { cors } from 'hono/cors';
import { loadRuntimeSettings, loadStorageRegistry } from './config/runtime';
import { createDb, users } from './db';
import { TmdbClient } from './media/tmdb';
import { createDefaultPluginRegistry, type PluginRegistry } from './plugins';
import { getPluginMenuIcon } from './plugins/artwork';
import { createAdminRoutes } from './routes/admin';
import { createJellyfinRoutes } from './routes/jellyfin';
import { createWebhookRoutes } from './routes/webhooks';
import type { StorageRegistry } from './storage/registry';
import { SyncEngine } from './sync/engine';
import type { AppContext } from './types/context';
import { renderAirfinUi } from './ui/admin-ui';

export interface CreateAppOptions {
  storageRegistry?: StorageRegistry;
  tmdbClient?: TmdbClient;
  pluginRegistry?: PluginRegistry;
  fetchFn?: typeof fetch;
}

export function createApp(options?: CreateAppOptions): Hono<AppContext> {
  const app = new Hono<AppContext>();

  app.use(
    '*',
    cors({
      origin: '*',
      allowMethods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    }),
  );

  // Inject per-request services (merging D1 runtime settings/storages with env)
  app.use('*', async (c, next) => {
    const db = createDb(c.env.DB);
    const runtimeSettings = await loadRuntimeSettings(db, c.env);
    const storageRegistry =
      options?.storageRegistry ?? (await loadStorageRegistry(db, c.env, options?.fetchFn));
    const tmdb =
      options?.tmdbClient ??
      new TmdbClient({
        apiKey: runtimeSettings.tmdbApiKey,
        language: runtimeSettings.tmdbLanguage,
        kv: c.env.KV,
        fetchFn: options?.fetchFn,
      });
    const plugins =
      options?.pluginRegistry ??
      createDefaultPluginRegistry({ kv: c.env.KV, fetchFn: options?.fetchFn });
    const syncEngine = new SyncEngine(db, storageRegistry, tmdb, plugins);

    c.set('db', db);
    c.set('runtimeSettings', runtimeSettings);
    c.set('storageRegistry', storageRegistry);
    c.set('tmdb', tmdb);
    c.set('plugins', plugins);
    c.set('syncEngine', syncEngine);
    c.set('fetchFn', options?.fetchFn);

    await next();
  });

  // Health check
  app.get('/health', (c) =>
    c.json({
      status: 'ok',
      service: 'airfin',
      serverName: c.get('runtimeSettings').serverName,
    }),
  );

  // Airfin Guided Setup Wizard & Admin Console UI
  app.get('/setup', (c) => c.html(renderAirfinUi('setup')));
  app.get('/admin', (c) => c.html(renderAirfinUi('admin')));

  // Jellyfin Web static assets (auto-redirect to /setup if no users exist yet)
  const redirectTo = (location: string) =>
    new Response(null, {
      status: 302,
      headers: { Location: location },
    });

  const isUninitialized = async (db: ReturnType<typeof createDb>): Promise<boolean> => {
    const existing = await db.select({ id: users.id }).from(users).limit(1);
    return existing.length === 0;
  };

  app.get('/', async (c) => {
    if (await isUninitialized(c.get('db'))) {
      return redirectTo('/setup');
    }
    return c.env.ASSETS ? redirectTo('/web/') : c.json({ service: 'airfin', status: 'ok' });
  });
  app.on('HEAD', '/', (c) =>
    c.env.ASSETS ? redirectTo('/web/') : new Response(null, { status: 200 }),
  );
  app.get('/web', async (c) => {
    if (await isUninitialized(c.get('db'))) {
      return redirectTo('/setup');
    }
    return redirectTo('/web/');
  });
  app.on(['GET', 'HEAD'], ['/web/', '/web/index.html'], async (c) => {
    if (c.req.method === 'GET' && (await isUninitialized(c.get('db')))) {
      return redirectTo('/setup');
    }
    if (!c.env.ASSETS) {
      return c.json({ error: 'Jellyfin Web assets not bundled. Run `pnpm web:sync`.' }, 404);
    }
    return c.env.ASSETS.fetch(c.req.raw);
  });
  const handleConfigurationPages = async (c: Context<AppContext>) => {
    const states = await c.get('plugins').listStates(c.get('db'));
    return c.json(
      states
        .filter((p) => p.installed)
        .map((p) => ({
          Name: p.id,
          EnableInMainMenu: false,
          DisplayName: p.name,
          MenuIcon: getPluginMenuIcon(p.id),
          ConfigurationPageType: 'PluginConfiguration',
          PluginId: p.id,
        })),
    );
  };
  app.get('/web/ConfigurationPages', handleConfigurationPages);
  app.get('/web/configurationpages', handleConfigurationPages);

  const handleConfigurationPage = (c: Context<AppContext>) => {
    const name = c.req.query('name') || c.req.query('Name') || '';
    const plugin = c.get('plugins').get(name);
    if (!plugin) return c.html('<div>Plugin configuration page not found.</div>', 404);
    const safeId = plugin.id.replace(/[^a-zA-Z0-9_-]/g, '');
    const fields = plugin.configFields ?? [];
    const fieldsHtml = fields
      .map((f) => {
        const inputId = `airfin-f-${safeId}-${f.key.replace(/[^a-zA-Z0-9_-]/g, '')}`;
        const desc = f.description
          ? `<div class="fieldDescription">${f.description}</div>`
          : '';
        if (f.type === 'boolean') {
          return `<div class="checkboxContainer checkboxContainer-withDescription">
            <label>
              <input is="emby-checkbox" type="checkbox" id="${inputId}" data-field-key="${f.key}" data-field-type="boolean" />
              <span>${f.label}</span>
            </label>
            ${desc}
          </div>`;
        }
        const attrs = [
          `type="${f.type}"`,
          f.placeholder ? `placeholder="${f.placeholder}"` : '',
          f.min !== undefined ? `min="${f.min}"` : '',
          f.max !== undefined ? `max="${f.max}"` : '',
          f.step !== undefined ? `step="${f.step}"` : '',
        ]
          .filter(Boolean)
          .join(' ');
        return `<div class="inputContainer">
          <label class="inputLabel" for="${inputId}">${f.label}</label>
          <input is="emby-input" id="${inputId}" data-field-key="${f.key}" data-field-type="${f.type}" ${attrs} />
          ${desc}
        </div>`;
      })
      .join('\n');

    const runBtnHtml =
      typeof plugin.run === 'function'
        ? `<button is="emby-button" type="button" id="airfinRunBtn-${safeId}" class="raised"><span>${plugin.runButtonLabel || 'Run Now'}</span></button>`
        : '';

    const html = `<!DOCTYPE html>
<html>
<head><title>${plugin.name}</title></head>
<body>
  <div id="airfin-plugin-${safeId}" data-role="page" class="page type-interior pluginConfigurationPage">
    <div data-role="content">
      <div class="content-primary">
        <h2>${plugin.name}</h2>
        <p>${plugin.description}</p>
        <form id="airfinPluginForm-${safeId}">
          ${fieldsHtml || '<p>No configurable options.</p>'}
          <div style="margin-top:16px;display:flex;gap:12px;flex-wrap:wrap">
            <button is="emby-button" type="submit" class="raised button-submit"><span>Save</span></button>
            ${runBtnHtml}
          </div>
          <div id="airfinRunMsg-${safeId}" style="margin-top:12px;opacity:0.85"></div>
        </form>
      </div>
    </div>
    <script type="text/javascript">
      (function () {
        var pluginId = ${JSON.stringify(plugin.id)};
        var page = document.getElementById('airfin-plugin-${safeId}');
        var form = document.getElementById('airfinPluginForm-${safeId}');
        var runBtn = document.getElementById('airfinRunBtn-${safeId}');
        var runMsg = document.getElementById('airfinRunMsg-${safeId}');
        if (!page || !form) return;
        function getInputs() {
          return Array.prototype.slice.call(form.querySelectorAll('[data-field-key]'));
        }
        page.addEventListener('pageshow', function () {
          if (!window.ApiClient) return;
          window.ApiClient.getPluginConfiguration(pluginId).then(function (cfg) {
            if (!cfg) return;
            getInputs().forEach(function (el) {
              var k = el.getAttribute('data-field-key');
              var t = el.getAttribute('data-field-type');
              if (cfg[k] === undefined) return;
              if (t === 'boolean') el.checked = Boolean(cfg[k]);
              else el.value = cfg[k];
            });
          });
        });
        form.addEventListener('submit', function (e) {
          e.preventDefault();
          if (!window.ApiClient) return;
          var payload = {};
          getInputs().forEach(function (el) {
            var k = el.getAttribute('data-field-key');
            var t = el.getAttribute('data-field-type');
            if (t === 'boolean') payload[k] = Boolean(el.checked);
            else if (t === 'number') payload[k] = Number(el.value);
            else payload[k] = el.value;
          });
          window.ApiClient.updatePluginConfiguration(pluginId, payload).then(function () {
            if (window.Dashboard && window.Dashboard.processPluginConfigurationUpdateResult) {
              window.Dashboard.processPluginConfigurationUpdateResult();
            }
          });
        });
        if (runBtn) {
          runBtn.addEventListener('click', function () {
            if (!window.ApiClient) return;
            runBtn.disabled = true;
            if (runMsg) runMsg.textContent = 'Running...';
            window.ApiClient.ajax({
              type: 'POST',
              url: window.ApiClient.getUrl('Plugins/' + encodeURIComponent(pluginId) + '/Run'),
              data: JSON.stringify({ backfill: true }),
              contentType: 'application/json',
              dataType: 'json',
            }).then(function (res) {
              if (runMsg) runMsg.textContent = (res && res.result && res.result.summary) || 'Done.';
            }).catch(function (err) {
              if (runMsg) runMsg.textContent = 'Failed: ' + (err && err.message ? err.message : 'error');
            }).finally(function () {
              runBtn.disabled = false;
            });
          });
        }
      })();
    </script>
  </div>
</body>
</html>`;
    return c.html(html, 200);
  };
  app.get('/web/ConfigurationPage', handleConfigurationPage);
  app.get('/web/configurationpage', handleConfigurationPage);
  app.on(['GET', 'HEAD'], '/web/*', async (c) => {
    if (!c.env.ASSETS) {
      return c.json({ error: 'Jellyfin Web assets not bundled. Run `pnpm web:sync`.' }, 404);
    }
    return c.env.ASSETS.fetch(c.req.raw);
  });
  app.on(['GET', 'HEAD'], '/favicon.ico', async (c) => {
    if (c.env.ASSETS) {
      const url = new URL(c.req.url);
      url.pathname = '/web/favicon.ico';
      const res = await c.env.ASSETS.fetch(new Request(url.toString(), c.req.raw));
      if (res.ok) return res;
    }
    return new Response(null, { status: 204 });
  });

  app.route('/', createAdminRoutes());
  app.route('/', createWebhookRoutes());
  app.route('/', createJellyfinRoutes());

  app.onError((err, c) => {
    console.error('[Airfin Error]', err);
    return c.json({ error: err.message || 'Internal Server Error' }, 500);
  });

  app.notFound((c) => c.json({ error: 'Not Found' }, 404));

  // Case-insensitive routing for Jellyfin API paths (preserve case for /api/ and /web/ assets)
  const originalFetch = app.fetch.bind(app);
  app.fetch = (request, env, executionCtx) => {
    const url = new URL(request.url);
    const lowerPath = url.pathname.toLowerCase();
    if (!lowerPath.startsWith('/api/') && !lowerPath.startsWith('/web/')) {
      if (lowerPath !== url.pathname) {
        url.pathname = lowerPath;
        request = new Request(url.toString(), request);
      }
    }
    return originalFetch(request, env, executionCtx);
  };

  return app;
}
