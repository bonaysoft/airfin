export interface ParsedXmltvProgram {
  channelTvgId: string;
  title: string;
  overview?: string;
  startDate: string; // ISO-8601 UTC
  endDate: string; // ISO-8601 UTC
  category?: string;
  iconUrl?: string;
}

function decodeXmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, num) => String.fromCharCode(Number(num)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

/**
 * Parses XMLTV timestamp like "20261130120000 +0800" or "20261130120000" into ISO-8601 UTC string.
 */
export function parseXmltvDate(raw: string): string | null {
  const m = raw.trim().match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?(?:\s*([+-]\d{2}):?(\d{2})|Z)?$/i);
  if (!m) return null;
  const [, y, mo, d, h, mi, s = '00', tzH, tzM] = m;
  const tz = tzH && tzM ? `${tzH}:${tzM}` : 'Z';
  const iso = `${y}-${mo}-${d}T${h}:${mi}:${s}${tz}`;
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return null;
  return new Date(ts).toISOString();
}

function extractAttr(tagAttrs: string, attrName: string): string | undefined {
  const re = new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const m = re.exec(tagAttrs);
  if (!m) return undefined;
  return decodeXmlEntities((m[1] ?? m[2] ?? '').trim());
}

function extractTagText(body: string, tagName: string): string | undefined {
  const re = new RegExp(`<${tagName}\\b[^>]*>([\\s\\S]*?)<\\/${tagName}>`, 'i');
  const m = re.exec(body);
  if (!m) return undefined;
  const cleaned = decodeXmlEntities(m[1]!.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').trim());
  return cleaned || undefined;
}

export function parseXmltv(
  xml: string,
  options?: {
    allowedTvgIds?: Set<string>;
    windowStartMs?: number;
    windowEndMs?: number;
  },
): ParsedXmltvProgram[] {
  const programs: ParsedXmltvProgram[] = [];
  const allowedLower = options?.allowedTvgIds
    ? new Set(Array.from(options.allowedTvgIds).map((s) => s.toLowerCase()))
    : null;

  const progRegex = /<programme\b([^>]*)>([\s\S]*?)<\/programme>/gi;
  let match: RegExpExecArray | null;

  while ((match = progRegex.exec(xml)) !== null) {
    const attrs = match[1] ?? '';
    const body = match[2] ?? '';

    const channelTvgId = extractAttr(attrs, 'channel');
    if (!channelTvgId) continue;
    if (allowedLower && !allowedLower.has(channelTvgId.toLowerCase())) continue;

    const startRaw = extractAttr(attrs, 'start');
    const stopRaw = extractAttr(attrs, 'stop');
    if (!startRaw || !stopRaw) continue;

    const startDate = parseXmltvDate(startRaw);
    const endDate = parseXmltvDate(stopRaw);
    if (!startDate || !endDate) continue;

    const startMs = Date.parse(startDate);
    const endMs = Date.parse(endDate);
    if (endMs <= startMs) continue;

    if (options?.windowStartMs && endMs < options.windowStartMs) continue;
    if (options?.windowEndMs && startMs > options.windowEndMs) continue;

    const title = extractTagText(body, 'title');
    if (!title) continue;

    const overview = extractTagText(body, 'desc');
    const category = extractTagText(body, 'category');
    const iconMatch = /<icon\b[^>]*\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(body);
    const iconUrl = iconMatch ? decodeXmlEntities((iconMatch[1] ?? iconMatch[2] ?? '').trim()) : undefined;

    programs.push({
      channelTvgId,
      title,
      overview,
      startDate,
      endDate,
      category,
      iconUrl: iconUrl || undefined,
    });
  }

  return programs;
}

export async function readPossiblyGzippedText(res: Response, url: string): Promise<string> {
  const contentEncoding = (res.headers.get('content-encoding') || '').toLowerCase();
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const looksGzipped =
    url.toLowerCase().endsWith('.gz') ||
    contentType.includes('gzip') ||
    contentType.includes('x-gzip');

  // If the runtime didn't auto-decompress a .gz file, decompress via Web DecompressionStream
  if (looksGzipped && !contentEncoding.includes('gzip') && res.body && typeof DecompressionStream !== 'undefined') {
    const stream = res.body.pipeThrough(new DecompressionStream('gzip'));
    return new Response(stream).text();
  }

  return res.text();
}
