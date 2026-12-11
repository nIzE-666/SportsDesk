// Known constructor accent colors (visual only, not derived from data).
// Used purely to tint UI elements; the underlying team identity comes from the API.

const COLORS: Record<string, string> = {
  mercedes: '#27f4d2',
  red_bull: '#1e41ff',
  ferrari: '#e8002d',
  mclaren: '#ff8000',
  aston_martin: '#229971',
  alpine: '#ff87bc',
  williams: '#0e7fd6',
  rb: '#6692ff',
  sauber: '#52e252',
  audi: '#bb0a30',
  haas: '#b6babd',
  kick_sauber: '#52e252',
  cadillac: '#d4af37',
};

const FALLBACK_COLOR = 'var(--color-text-tertiary)';

export function hasKnownTeamColor(id?: string | null): boolean {
  if (!id) return false;
  return Boolean(COLORS[id.toLowerCase()]);
}

export function teamColor(id?: string | null): string {
  if (!id) return FALLBACK_COLOR;
  const key = id.toLowerCase();
  return COLORS[key] ?? FALLBACK_COLOR;
}

export function teamAccentColor(id?: string | null, fallback = 'var(--color-accent)'): string {
  if (!id) return fallback;
  const key = id.toLowerCase();
  return COLORS[key] ?? fallback;
}

// Normalize an OpenF1 team_colour (hex without #) into a CSS color.
export function openF1Color(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  const v = raw.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{6}$/.test(v)) return '#' + v.toLowerCase();
  if (/^[0-9a-fA-F]{3}$/.test(v)) return '#' + v.toLowerCase();
  return undefined;
}

const TEAM_NAME_ALIASES: Array<[RegExp, string]> = [
  [/red\s*bull/i, 'red_bull'],
  [/racing\s*bulls|\bvisa\s*cash\s*app\b|\brb\b|alphatauri/i, 'rb'],
  [/ferrari/i, 'ferrari'],
  [/mclaren/i, 'mclaren'],
  [/mercedes/i, 'mercedes'],
  [/aston\s*martin/i, 'aston_martin'],
  [/alpine/i, 'alpine'],
  [/williams/i, 'williams'],
  [/sauber|stake/i, 'sauber'],
  [/audi/i, 'audi'],
  [/haas/i, 'haas'],
  [/cadillac/i, 'cadillac'],
];

export function resolveOpenF1TeamColor(
  driver?: { team_colour?: string | null; team_name?: string | null },
  fallback = 'var(--color-accent)',
): string {
  const fromHex = openF1Color(driver?.team_colour);
  if (fromHex) return fromHex;
  const teamName = driver?.team_name?.trim();
  if (teamName) {
    for (const [pattern, key] of TEAM_NAME_ALIASES) {
      if (pattern.test(teamName)) return COLORS[key] ?? fallback;
    }
  }
  return fallback;
}
