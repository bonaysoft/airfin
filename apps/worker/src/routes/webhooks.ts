import { Hono } from 'hono';
import { timingSafeEqual, verifyHmacSha256 } from '../utils/crypto';
import type { AirfinEvent } from '../sync/events';
import type { AppContext } from '../types/context';

export function createWebhookRoutes(): Hono<AppContext> {
  const app = new Hono<AppContext>();

  const verifyGenericSecret = (
    secret: string | undefined,
    authHeader: string | undefined,
    tokenHeader: string | undefined,
  ): boolean => {
    if (!secret) return true;
    const candidate = tokenHeader ?? authHeader?.replace(/^Bearer\s+/i, '').trim() ?? '';
    return candidate.length > 0 && timingSafeEqual(candidate, secret);
  };

  // 1. Generic standard event webhook
  app.post('/api/webhooks/generic', async (c) => {
    const settings = c.get('runtimeSettings');
    if (
      !verifyGenericSecret(
        settings.webhookSecret,
        c.req.header('Authorization'),
        c.req.header('X-Webhook-Secret'),
      )
    ) {
      return c.json({ error: 'Unauthorized webhook request' }, 401);
    }

    const body = (await c.req.json()) as Partial<AirfinEvent> & {
      event?: string;
    };

    const eventType = body.type ?? body.event;
    if (
      eventType !== 'media.upsert' &&
      eventType !== 'media.delete' &&
      eventType !== 'storage.sync'
    ) {
      return c.json({ error: `Unsupported event type: ${String(eventType)}` }, 400);
    }

    const engine = c.get('syncEngine');
    const result = await engine.handleEvent({
      ...body,
      type: eventType,
    } as AirfinEvent);

    return c.json({ ok: true, result });
  });

  // 2. HolyArrs webhook adapter (supports optional HMAC-SHA256 signature verification)
  app.post('/api/webhooks/holyarrs', async (c) => {
    const rawBody = await c.req.text();
    const secret = c.get('runtimeSettings').holyarrsWebhookSecret;

    if (secret) {
      const sig =
        c.req.header('X-HolyArrs-Signature') ??
        c.req.header('X-Hub-Signature-256') ??
        c.req.header('X-Signature-256');
      if (!sig || !(await verifyHmacSha256(rawBody, secret, sig))) {
        return c.json({ error: 'Invalid HolyArrs webhook signature' }, 401);
      }
    }

    let payload: {
      event?: string;
      type?: string;
      storageId?: string;
      libraryId?: string;
      path?: string;
      filePath?: string;
      remoteId?: string;
      fileId?: string;
      size?: number;
      tmdbId?: number;
      mediaType?: 'movie' | 'episode';
      runtimeTicks?: number;
      title?: string;
      posterPath?: string;
      backdropPath?: string;
    };

    try {
      payload = JSON.parse(rawBody);
    } catch {
      return c.json({ error: 'Invalid JSON payload' }, 400);
    }

    const evName = (payload.event ?? payload.type ?? '').toLowerCase();
    const storageId = payload.storageId ?? c.get('storageRegistry').listIds()[0];
    const path = payload.path ?? payload.filePath;
    const remoteId = payload.remoteId ?? payload.fileId;

    const engine = c.get('syncEngine');

    if (evName === 'test' || evName === 'ping') {
      return c.json({ ok: true, message: 'HolyArrs webhook verified' });
    }

    if (
      evName === 'delete' ||
      evName === 'file.deleted' ||
      evName === 'media.deleted' ||
      evName === 'removed'
    ) {
      if (!storageId) {
        return c.json({ error: 'No storageId provided or configured' }, 400);
      }
      const result = await engine.handleEvent({
        type: 'media.delete',
        storageId,
        libraryId: payload.libraryId,
        path,
        remoteId,
      });
      return c.json({ ok: true, translated: 'media.delete', result });
    }

    if (
      (evName === 'import' ||
        evName === 'imported' ||
        evName === 'download.completed' ||
        evName === 'media.imported' ||
        evName === 'completed' ||
        evName === 'upsert') &&
      storageId &&
      (path || remoteId)
    ) {
      const result = await engine.handleEvent({
        type: 'media.upsert',
        storageId,
        libraryId: payload.libraryId,
        path,
        remoteId,
        size: payload.size,
        hint: {
          tmdbId: payload.tmdbId,
          mediaType: payload.mediaType,
          runtimeTicks: payload.runtimeTicks,
          title: payload.title,
          posterPath: payload.posterPath,
          backdropPath: payload.backdropPath,
        },
      });
      return c.json({ ok: true, translated: 'media.upsert', result });
    }

    // Default: trigger incremental sync
    const result = await engine.handleEvent({
      type: 'storage.sync',
      storageId,
      libraryId: payload.libraryId,
    });
    return c.json({ ok: true, translated: 'storage.sync', result });
  });

  // 3. Sonarr / Radarr webhook adapter
  app.post('/api/webhooks/arr', async (c) => {
    const settings = c.get('runtimeSettings');
    if (
      !verifyGenericSecret(
        settings.webhookSecret,
        c.req.header('Authorization'),
        c.req.header('X-Api-Key'),
      )
    ) {
      return c.json({ error: 'Unauthorized Arr webhook request' }, 401);
    }

    const payload = (await c.req.json()) as {
      eventType?: string;
      storageId?: string;
      libraryId?: string;
      movie?: { tmdbId?: number; title?: string; folderPath?: string };
      movieFile?: { relativePath?: string; path?: string; size?: number };
      series?: { tmdbId?: number; title?: string; path?: string };
      episodeFile?: { relativePath?: string; path?: string; size?: number };
    };

    const eventType = payload.eventType ?? '';
    if (eventType === 'Test') {
      return c.json({ ok: true, message: 'Arr webhook verified' });
    }

    const storageId = payload.storageId ?? c.get('storageRegistry').listIds()[0];
    const engine = c.get('syncEngine');

    if (eventType === 'MovieFileDelete' || eventType === 'EpisodeFileDelete') {
      const filePath =
        payload.movieFile?.relativePath ??
        payload.movieFile?.path ??
        payload.episodeFile?.relativePath ??
        payload.episodeFile?.path;
      if (storageId && filePath) {
        const result = await engine.handleEvent({
          type: 'media.delete',
          storageId,
          libraryId: payload.libraryId,
          path: filePath,
        });
        return c.json({ ok: true, translated: 'media.delete', result });
      }
    }

    if (eventType === 'Download' || eventType === 'Upgrade' || eventType === 'Rename') {
      const filePath =
        payload.movieFile?.relativePath ??
        payload.movieFile?.path ??
        payload.episodeFile?.relativePath ??
        payload.episodeFile?.path;
      const tmdbId = payload.movie?.tmdbId ?? payload.series?.tmdbId;
      const mediaType = payload.episodeFile ? 'episode' : payload.movieFile ? 'movie' : undefined;

      if (storageId && filePath) {
        const result = await engine.handleEvent({
          type: 'media.upsert',
          storageId,
          libraryId: payload.libraryId,
          path: filePath,
          size: payload.movieFile?.size ?? payload.episodeFile?.size,
          hint: { tmdbId, mediaType },
        });
        return c.json({ ok: true, translated: 'media.upsert', result });
      }
    }

    const result = await engine.handleEvent({
      type: 'storage.sync',
      storageId,
      libraryId: payload.libraryId,
    });
    return c.json({ ok: true, translated: 'storage.sync', result });
  });

  return app;
}
