interface PluginArtworkTheme {
  from: string;
  to: string;
  accent: string;
  badge: string;
  menuIcon: string;
  iconSvg: string;
}

const THEMES: Record<string, PluginArtworkTheme> = {
  'tmdb-boxsets': {
    from: '#0d253f',
    to: '#01b4e4',
    accent: '#90cea1',
    badge: 'TMDB',
    menuIcon: 'collections_bookmark',
    iconSvg:
      '<rect x="198" y="64" width="84" height="62" rx="10" fill="none" stroke="#fff" stroke-width="5"/><rect x="210" y="52" width="60" height="12" rx="4" fill="#90cea1"/><path d="M232 82l24 13-24 13z" fill="#90cea1"/>',
  },
  'smart-collections': {
    from: '#2b1055',
    to: '#7597de',
    accent: '#ffd166',
    badge: 'SMART',
    menuIcon: 'stars',
    iconSvg:
      '<path d="M240 52l9 22 23 2-17 15 5 23-20-12-20 12 5-23-17-15 23-2z" fill="#ffd166" stroke="#fff" stroke-width="3" stroke-linejoin="round"/>',
  },
  'webhook-notifications': {
    from: '#0f2027',
    to: '#2c5364',
    accent: '#38bdf8',
    badge: 'NOTIFY',
    menuIcon: 'notifications',
    iconSvg:
      '<path d="M240 54a24 24 0 0 0-24 24v16l-8 10h64l-8-10V78a24 24 0 0 0-24-24z" fill="none" stroke="#fff" stroke-width="5" stroke-linejoin="round"/><circle cx="240" cy="116" r="6" fill="#38bdf8"/>',
  },
  'fanart-tv': {
    from: '#3a1c71',
    to: '#d76d77',
    accent: '#ffaf7b',
    badge: 'ARTWORK',
    menuIcon: 'palette',
    iconSvg:
      '<rect x="196" y="60" width="88" height="64" rx="10" fill="none" stroke="#fff" stroke-width="5"/><circle cx="220" cy="82" r="8" fill="#ffaf7b"/><path d="M204 114l22-22 16 14 14-12 20 20" fill="none" stroke="#ffaf7b" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>',
  },
  'trakt-scrobble': {
    from: '#4a0404',
    to: '#ed1c24',
    accent: '#fca5a5',
    badge: 'TRAKT',
    menuIcon: 'sync',
    iconSvg:
      '<circle cx="240" cy="92" r="32" fill="none" stroke="#fff" stroke-width="5"/><path d="M225 92l11 11 21-22" fill="none" stroke="#fca5a5" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>',
  },
  'playback-reporting': {
    from: '#064e3b',
    to: '#10b981',
    accent: '#a7f3d0',
    badge: 'STATS',
    menuIcon: 'bar_chart',
    iconSvg:
      '<rect x="204" y="92" width="16" height="32" rx="4" fill="#a7f3d0"/><rect x="232" y="72" width="16" height="52" rx="4" fill="#fff"/><rect x="260" y="58" width="16" height="66" rx="4" fill="#a7f3d0"/>',
  },
  'intro-skipper': {
    from: '#1e1b4b',
    to: '#6366f1',
    accent: '#c7d2fe',
    badge: 'SKIP',
    menuIcon: 'fast_forward',
    iconSvg:
      '<path d="M204 68l30 24-30 24zM238 68l30 24-30 24z" fill="#fff"/><rect x="272" y="68" width="7" height="48" rx="3" fill="#c7d2fe"/>',
  },
};

export function getPluginMenuIcon(pluginId: string): string {
  return THEMES[pluginId]?.menuIcon ?? 'extension';
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function renderPluginSvg(pluginId: string, name: string, category: string): string {
  const theme = THEMES[pluginId] ?? {
    from: '#1f2937',
    to: '#3b82f6',
    accent: '#93c5fd',
    badge: category.toUpperCase(),
    iconSvg:
      '<circle cx="240" cy="92" r="30" fill="none" stroke="#fff" stroke-width="5"/><circle cx="240" cy="92" r="10" fill="#93c5fd"/>',
  };

  const titleFontSize = name.length > 22 ? 21 : 26;

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 270" width="480" height="270">
  <defs>
    <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="${theme.from}"/>
      <stop offset="100%" stop-color="${theme.to}"/>
    </linearGradient>
  </defs>
  <rect width="480" height="270" fill="url(#bg)"/>
  <circle cx="420" cy="36" r="90" fill="#ffffff" fill-opacity="0.06"/>
  <circle cx="54" cy="236" r="110" fill="#000000" fill-opacity="0.12"/>
  ${theme.iconSvg}
  <text x="240" y="178" text-anchor="middle" fill="#ffffff" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif" font-size="${titleFontSize}" font-weight="700">${escapeXml(name)}</text>
  <rect x="192" y="198" width="96" height="26" rx="13" fill="#000000" fill-opacity="0.28"/>
  <text x="240" y="216" text-anchor="middle" fill="${theme.accent}" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif" font-size="12" font-weight="700" letter-spacing="1.5">${escapeXml(theme.badge)}</text>
</svg>`;
}
