import type { Context, Hono } from 'hono';
import type { JellyfinEnv } from '../context';
import { getPluginMenuIcon } from '../plugins/artwork';

// Plugin configuration pages that jellyfin-web loads into its dashboard.
export function registerPluginPageRoutes(app: Hono<JellyfinEnv>): void {
  const handleConfigurationPages = async (c: Context<JellyfinEnv>) => {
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

  const handleConfigurationPage = (c: Context<JellyfinEnv>) => {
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
  app.get('/web/configurationpages', handleConfigurationPages);
  app.get('/web/configurationpage', handleConfigurationPage);
}
