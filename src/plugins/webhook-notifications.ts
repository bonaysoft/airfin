import type {
  AirfinPlugin,
  PlaybackPluginEvent,
  PluginContext,
  PluginRunResult,
  SyncCompletedEvent,
} from './types';

export interface WebhookNotificationsConfig extends Record<string, unknown> {
  webhookUrl: string;
  webhookSecret: string;
  telegramBotToken: string;
  telegramChatId: string;
  notifyOnSync: boolean;
  notifyOnPlaybackStart: boolean;
  notifyOnPlaybackStop: boolean;
}

const DEFAULT_CONFIG: WebhookNotificationsConfig = {
  webhookUrl: '',
  webhookSecret: '',
  telegramBotToken: '',
  telegramChatId: '',
  notifyOnSync: true,
  notifyOnPlaybackStart: false,
  notifyOnPlaybackStop: false,
};

function normalizeConfig(raw: unknown): WebhookNotificationsConfig {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    webhookUrl: typeof obj['webhookUrl'] === 'string' ? obj['webhookUrl'].trim() : '',
    webhookSecret: typeof obj['webhookSecret'] === 'string' ? obj['webhookSecret'].trim() : '',
    telegramBotToken:
      typeof obj['telegramBotToken'] === 'string' ? obj['telegramBotToken'].trim() : '',
    telegramChatId: typeof obj['telegramChatId'] === 'string' ? obj['telegramChatId'].trim() : '',
    notifyOnSync:
      typeof obj['notifyOnSync'] === 'boolean' ? obj['notifyOnSync'] : DEFAULT_CONFIG.notifyOnSync,
    notifyOnPlaybackStart:
      typeof obj['notifyOnPlaybackStart'] === 'boolean'
        ? obj['notifyOnPlaybackStart']
        : DEFAULT_CONFIG.notifyOnPlaybackStart,
    notifyOnPlaybackStop:
      typeof obj['notifyOnPlaybackStop'] === 'boolean'
        ? obj['notifyOnPlaybackStop']
        : DEFAULT_CONFIG.notifyOnPlaybackStop,
  };
}

async function deliverNotification(
  ctx: PluginContext<WebhookNotificationsConfig>,
  payload: { event: string; title: string; message: string; data?: Record<string, unknown> },
): Promise<{ sent: number; failed: number }> {
  const { config, fetchFn } = ctx;
  let sent = 0;
  let failed = 0;

  if (config.webhookUrl) {
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (config.webhookSecret) {
        headers['X-Airfin-Secret'] = config.webhookSecret;
      }
      const res = await fetchFn(config.webhookUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          source: 'airfin',
          timestamp: new Date().toISOString(),
          ...payload,
        }),
      });
      if (res.ok) sent++;
      else failed++;
    } catch {
      failed++;
    }
  }

  if (config.telegramBotToken && config.telegramChatId) {
    try {
      const text = `*${payload.title}*\n${payload.message}`;
      const res = await fetchFn(
        `https://api.telegram.org/bot${encodeURIComponent(config.telegramBotToken)}/sendMessage`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: config.telegramChatId,
            text,
            parse_mode: 'Markdown',
          }),
        },
      );
      if (res.ok) sent++;
      else failed++;
    } catch {
      failed++;
    }
  }

  return { sent, failed };
}

export const webhookNotificationsPlugin: AirfinPlugin<WebhookNotificationsConfig> = {
  id: 'webhook-notifications',
  name: 'Outbound Webhooks & Telegram',
  version: '1.0.0',
  category: 'Notifications',
  description:
    'Sends outbound Webhook or Telegram Bot notifications on library sync additions and playback events.',
  defaultInstalled: false,
  defaultEnabled: true,
  defaultConfig: DEFAULT_CONFIG,
  configFields: [
    {
      key: 'webhookUrl',
      label: 'Webhook URL',
      type: 'text',
      placeholder: 'https://example.com/webhook',
    },
    {
      key: 'webhookSecret',
      label: 'Webhook Secret (X-Airfin-Secret header)',
      type: 'password',
    },
    {
      key: 'telegramBotToken',
      label: 'Telegram Bot Token',
      type: 'password',
      placeholder: '123456:ABC-DEF...',
    },
    {
      key: 'telegramChatId',
      label: 'Telegram Chat ID',
      type: 'text',
      placeholder: '-1001234567890',
    },
    {
      key: 'notifyOnSync',
      label: 'Notify when new items are synced',
      type: 'boolean',
    },
    {
      key: 'notifyOnPlaybackStart',
      label: 'Notify on playback start',
      type: 'boolean',
    },
    {
      key: 'notifyOnPlaybackStop',
      label: 'Notify on playback stop',
      type: 'boolean',
    },
  ],
  runButtonLabel: 'Send Test Notification',
  normalizeConfig,
  async run(ctx): Promise<PluginRunResult> {
    if (!ctx.config.webhookUrl && !(ctx.config.telegramBotToken && ctx.config.telegramChatId)) {
      return {
        pluginId: webhookNotificationsPlugin.id,
        ran: false,
        summary: 'Please configure a Webhook URL or Telegram Bot Token + Chat ID first.',
      };
    }
    const { sent, failed } = await deliverNotification(ctx, {
      event: 'test',
      title: 'Airfin Test Notification',
      message: 'Outbound notifications plugin is configured and working.',
    });
    return {
      pluginId: webhookNotificationsPlugin.id,
      ran: true,
      summary: `Test notification finished: ${sent} sent, ${failed} failed`,
      stats: { sent, failed },
    };
  },
  hooks: {
    async onSyncCompleted(ctx, summary?: SyncCompletedEvent) {
      if (!ctx.config.notifyOnSync || !summary || summary.added <= 0) return;
      await deliverNotification(ctx, {
        event: 'library.sync',
        title: 'Airfin 媒体库更新',
        message: `本次同步新增 ${summary.added} 个条目，更新 ${summary.updated} 个，移除 ${summary.deleted} 个。`,
        data: { ...summary },
      });
    },
    async onPlaybackStarted(ctx, event: PlaybackPluginEvent) {
      if (!ctx.config.notifyOnPlaybackStart) return;
      await deliverNotification(ctx, {
        event: 'playback.start',
        title: '开始播放',
        message: `${event.user.username} 正在${event.deviceName ? ` (${event.deviceName})` : ''} 观看《${event.item.title}》`,
        data: { userId: event.user.id, itemId: event.item.id, client: event.client },
      });
    },
    async onPlaybackStopped(ctx, event: PlaybackPluginEvent) {
      if (!ctx.config.notifyOnPlaybackStop) return;
      const pct =
        event.runtimeTicks > 0
          ? Math.min(100, Math.round((event.positionTicks / event.runtimeTicks) * 100))
          : 0;
      await deliverNotification(ctx, {
        event: 'playback.stop',
        title: '停止播放',
        message: `${event.user.username} 停止观看《${event.item.title}》（进度 ${pct}%）`,
        data: { userId: event.user.id, itemId: event.item.id, progressPercent: pct },
      });
    },
  },
};
