export interface ParsedM3uChannel {
  tvgId?: string;
  number?: string;
  name: string;
  groupName?: string;
  logoUrl?: string;
  streamUrl: string;
}

export interface ParsedM3uPlaylist {
  epgUrls: string[];
  channels: ParsedM3uChannel[];
}

function parseAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const regex = /([a-zA-Z0-9_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s,]+))/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(raw)) !== null) {
    const key = match[1]!.toLowerCase();
    const val = (match[2] ?? match[3] ?? match[4] ?? '').trim();
    if (val) attrs[key] = val;
  }
  return attrs;
}

export function parseM3u(content: string): ParsedM3uPlaylist {
  const lines = content.replace(/^\uFEFF/, '').split(/\r?\n/);
  const epgUrls: string[] = [];
  const channels: ParsedM3uChannel[] = [];

  let pendingMeta: {
    tvgId?: string;
    number?: string;
    name: string;
    groupName?: string;
    logoUrl?: string;
  } | null = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith('#EXTM3U')) {
      const attrs = parseAttributes(line.slice('#EXTM3U'.length));
      const epgRaw = attrs['url-tvg'] || attrs['x-tvg-url'] || attrs['tvg-url'];
      if (epgRaw) {
        for (const u of epgRaw.split(',').map((s) => s.trim()).filter(Boolean)) {
          if (!epgUrls.includes(u)) epgUrls.push(u);
        }
      }
      continue;
    }

    if (line.startsWith('#EXTINF:')) {
      // Split header attributes from display name at the last comma outside quotes
      let splitIdx = -1;
      let inQuotes = false;
      for (let i = '#EXTINF:'.length; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"') inQuotes = !inQuotes;
        else if (ch === ',' && !inQuotes) {
          splitIdx = i;
        }
      }
      const attrPart = splitIdx >= 0 ? line.slice('#EXTINF:'.length, splitIdx) : line.slice('#EXTINF:'.length);
      const displayName = splitIdx >= 0 ? line.slice(splitIdx + 1).trim() : '';
      const attrs = parseAttributes(attrPart);

      const name = displayName || attrs['tvg-name'] || attrs['tvg-id'] || 'Unnamed Channel';
      pendingMeta = {
        tvgId: attrs['tvg-id'] || attrs['channel-id'] || undefined,
        number: attrs['tvg-chno'] || attrs['chno'] || undefined,
        name,
        groupName: attrs['group-title'] || undefined,
        logoUrl: attrs['tvg-logo'] || undefined,
      };
      continue;
    }

    if (line.startsWith('#EXTGRP:') && pendingMeta && !pendingMeta.groupName) {
      pendingMeta.groupName = line.slice('#EXTGRP:'.length).trim() || undefined;
      continue;
    }

    if (line.startsWith('#')) {
      // Skip #EXTVLCOPT, #KODIPROP, etc.
      continue;
    }

    if (/^https?:\/\//i.test(line) || /^rtsp:\/\//i.test(line) || /^rtmp:\/\//i.test(line)) {
      if (pendingMeta) {
        channels.push({
          ...pendingMeta,
          streamUrl: line,
        });
        pendingMeta = null;
      } else {
        channels.push({
          name: `Channel ${channels.length + 1}`,
          streamUrl: line,
        });
      }
    }
  }

  return { epgUrls, channels };
}
