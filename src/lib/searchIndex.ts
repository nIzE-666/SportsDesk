import type { FavoritePlayer } from '../features/football/types';
import { SETTINGS_CATEGORIES } from '../features/settings/categories';
import { CUP_COMPETITIONS } from '../features/ucl/cupMetadata';
import { getJson, getUserTimezone, setJson, STORAGE_KEYS } from '../features/football/storage';
import { formatHumanDateTime } from './humanDate';
import { isCompetitionVisibleWith, type ModulesState } from './modules';
import type { SettingsCategory } from './navigation';
import { LEAGUES } from './navigationMetadata';

/** «Раздел» targets of the application shell. Competition stays a parameter. */
export type SearchSectionId =
  | 'home'
  | 'today'
  | 'today.week'
  | 'today.plan'
  | 'football'
  | 'football.matches'
  | 'football.standings'
  | 'football.team'
  | 'football.players'
  | 'football.live'
  | 'f1'
  | 'f1.calendar'
  | 'f1.standings'
  | 'f1.analysis'
  | 'watch'
  | 'my'
  | 'my.favorites'
  | 'my.diary'
  | 'my.games'
  | 'my.schemes'
  | 'events'
  | 'offline'
  | 'settings';
export type SearchTarget =
  | { kind: 'team'; id: string; leagueId?: string }
  | { kind: 'match'; id: string; leagueId?: string }
  | { kind: 'player'; player: FavoritePlayer }
  | { kind: 'driver'; id: string; year: number }
  | { kind: 'channel'; id: number }
  | { kind: 'section'; id: SearchSectionId }
  | { kind: 'competition'; id: string }
  | { kind: 'settings'; category: SettingsCategory };
export interface SearchItem {
  key: string;
  title: string;
  subtitle: string;
  target: SearchTarget;
  aliases?: string;
}

interface StoredSearchItem {
  item: SearchItem;
  normTitle: string;
  normSubtitle: string;
  normKeywords: string;
  normText: string;
}

const INDEX_KEY = 'sportsdesk.search.index';
const RECENT_KEY = 'sportsdesk.search.recent';
const PERSIST_DEBOUNCE_MS = 1600;
const DIRTY_PLACEHOLDER_RAW = '[] ';
export const SEARCH_CHANGED = 'sportsdesk-search-changed';
const SEARCH_SECTION_IDS: readonly string[] = [
  'home',
  'today',
  'today.week',
  'today.plan',
  'football',
  'football.matches',
  'football.standings',
  'football.team',
  'football.players',
  'football.live',
  'f1',
  'f1.calendar',
  'f1.standings',
  'f1.analysis',
  'watch',
  'my',
  'my.favorites',
  'my.diary',
  'my.games',
  'my.schemes',
  'events',
  'offline',
  'settings',
];
/** Old «раздел» ids of 1.7.0/1.8.0, mapped to the same screens. */
const SEARCH_SECTION_ALIASES: Record<string, SearchSectionId> = {
  matches: 'football.matches',
  players: 'football.players',
  // Tournament tabs removed in U4.5: «Обзор» → matches, «Статистика» → players.
  overview: 'football.matches',
  stats: 'football.players',
  f1: 'f1',
  watch: 'watch',
  planner: 'today.plan',
  events: 'events',
};
function migrateSearchSectionId(value: unknown): SearchSectionId | undefined {
  if (typeof value !== 'string') return undefined;
  if (SEARCH_SECTION_IDS.includes(value)) return value as SearchSectionId;
  return SEARCH_SECTION_ALIASES[value];
}
function migrateSearchKey(key: string): string {
  if (!key.startsWith('section:')) return key;
  const id = migrateSearchSectionId(key.slice('section:'.length));
  return id ? `section:${id}` : key;
}
function migrateSearchItem(value: unknown): SearchItem | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const item = value as SearchItem;
  const target = item.target as SearchTarget | undefined;
  if (target?.kind !== 'section') return validSearchItem(value) ? value : undefined;
  const id = migrateSearchSectionId(target.id);
  if (!id) return undefined;
  const candidate: SearchItem = {
    ...item,
    key: `section:${id}`,
    target: { ...target, id },
  };
  return validSearchItem(candidate) ? candidate : undefined;
}
function mergeItem(previous: SearchItem | undefined, next: SearchItem): SearchItem {
  const kind = next.target.kind;
  if ((kind === 'team' || kind === 'match') && previous?.target.kind === kind) {
    const old = previous.target as Extract<SearchTarget, { kind: 'team' | 'match' }>;
    return { ...next, target: { ...next.target, leagueId: next.target.leagueId ?? old.leagueId } };
  }
  return next;
}
const limits: Record<SearchTarget['kind'], number> = {
  team: 300,
  match: 3000,
  player: 300,
  driver: 80,
  channel: 200,
  section: 40,
  competition: 40,
  settings: 20,
};
const clean = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 300;
const SETTINGS_CATEGORY_IDS: ReadonlySet<string> = new Set(
  SETTINGS_CATEGORIES.map((category) => category.id),
);
export function validSearchItem(v: unknown): v is SearchItem {
  if (!v || typeof v !== 'object') return false;
  const x = v as SearchItem,
    t = x.target;
  if (
    !clean(x.key) ||
    !clean(x.title) ||
    typeof x.subtitle !== 'string' ||
    x.subtitle.length > 500 ||
    !t
  )
    return false;
  if (t.kind === 'team' || t.kind === 'match')
    return clean(t.id) && (t.leagueId === undefined || clean(t.leagueId));
  if (t.kind === 'driver')
    return (
      clean(t.id) &&
      Number.isInteger(t.year) &&
      t.year >= 2023 &&
      t.year <= new Date().getFullYear()
    );
  if (t.kind === 'channel') return Number.isSafeInteger(t.id) && t.id > 0;
  if (t.kind === 'competition') return clean(t.id) && competitionTitles.has(t.id);
  if (t.kind === 'settings') return SETTINGS_CATEGORY_IDS.has(t.category);
  if (t.kind === 'player')
    return (
      !!t.player &&
      clean(t.player.id) &&
      clean(t.player.name) &&
      clean(t.player.teamId) &&
      typeof t.player.savedAt === 'string'
    );
  return t.kind === 'section' && SEARCH_SECTION_IDS.includes(t.id);
}
function sectionItem(
  id: SearchSectionId,
  title: string,
  subtitle: string,
  aliases?: string,
): SearchItem {
  return { key: `section:${id}`, title, subtitle, aliases, target: { kind: 'section', id } };
}

/** Sections, «Моё» tabs and F1 tabs: everything that is a fixed screen. */
export const searchSections: SearchItem[] = [
  sectionItem('home', 'Главное', 'Обзор недели', 'витрина неделя'),
  sectionItem('today', 'Сегодня', 'Расписание и события дня', 'главная матчи дня сейчас'),
  sectionItem('football', 'Футбол', 'Матчи, таблицы и клубы', 'турниры лиги'),
  sectionItem('f1', 'Формула 1', 'Гонки и зачёты', 'f1 паддок'),
  sectionItem('watch', 'Смотреть', 'Онлайн-просмотр', 'каналы трансляции'),
  sectionItem('my', 'Моё', 'Избранное, дневник и игры', 'профиль'),
  sectionItem('football.matches', 'Матчи', 'Футбол', 'календарь'),
  sectionItem('football.live', 'Сейчас идут', 'Футбол · матчи сегодня', 'прямой эфир live счёт'),
  sectionItem('football.players', 'Игроки', 'Футбол · профили и сравнение', 'футболисты'),
  sectionItem('today.plan', 'Мой план', 'Сегодня', 'планировщик мой спортивный вечер'),
  sectionItem('events', 'События', 'Голы, результаты и напоминания', 'центр событий уведомления'),
  sectionItem('my.favorites', 'Избранное', 'Моё', 'клубы команды игроки пилоты'),
  sectionItem('my.diary', 'Дневник', 'Моё', 'просмотрено отметки'),
  sectionItem('my.games', 'Игры и прогнозы', 'Моё', 'стартовые огни угадай счёт'),
  sectionItem('my.schemes', 'Схемы', 'Моё', 'тактическая доска'),
  sectionItem('f1.calendar', 'Календарь', 'Формула 1', 'расписание гонок этапы'),
  sectionItem('f1.standings', 'Зачёты', 'Формула 1', 'пилоты кубок конструкторов таблица'),
  sectionItem('f1.analysis', 'Анализ', 'Формула 1', 'сравнение пилотов темп по кругам сессия'),
];

const SETTINGS_ALIASES: Record<string, string> = {
  general: 'часовой пояс трей сочетание клавиш стартовый экран',
  favorites: 'клубы команды игроки пилоты',
  notifications: 'оповещения тихие часы',
  appearance: 'тема оформление плотность',
  modules: 'выключатели разделы',
  watch: 'каналы kino',
  data: 'резервная копия восстановление офлайн-сезоны',
  sources: 'поставщики данных',
  about: 'версия обновления',
};
const searchSettings: SearchItem[] = SETTINGS_CATEGORIES.map((category) => ({
  key: `settings:${category.id}`,
  title: category.label,
  subtitle: 'Настройки',
  aliases: SETTINGS_ALIASES[category.id],
  target: { kind: 'settings', category: category.id },
}));

const COMPETITION_ALIASES: Record<string, string> = {
  l_4WFCIZ: 'Англия АПЛ Премьер-лига Premier League',
  l_0ErfuF: 'Испания ЛаЛига La Liga',
  l_0ALvwF: 'Италия Serie A',
  l_1Isor4: 'Германия Bundesliga',
  l_3FJFUl: 'Франция Ligue 1',
  l_0eg6C9: 'США Major League Soccer',
  l_0bfbkO: 'ЛЧ Лига чемпионов Champions League УЕФА',
  l_38d9HA: 'ЛЕ Лига Европы Europa League',
  l_2WZ2tt: 'ЛК Лига конференций Conference League',
  l_1XLtP0: 'ЧМ Чемпионат мира World Cup',
};
const competitionTitles = new Map<string, string>([
  ...LEAGUES.map((league) => [league.id, league.label] as const),
  ...CUP_COMPETITIONS.map((cup) => [cup.id, cup.title] as const),
]);
const searchCompetitions: SearchItem[] = [...competitionTitles].map(([id, title]) => ({
  key: `competition:${id}`,
  title,
  subtitle: 'Футбол',
  aliases: COMPETITION_ALIASES[id],
  target: { kind: 'competition', id },
}));

export function normalizeSearch(s: string) {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('ru')
    .replace(/ё/g, 'е')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

const normCache = new WeakMap<SearchItem, StoredSearchItem>();

function buildStoredItem(item: SearchItem, reuseFrom?: StoredSearchItem): StoredSearchItem {
  if (
    reuseFrom &&
    reuseFrom.item.title === item.title &&
    reuseFrom.item.subtitle === item.subtitle &&
    (reuseFrom.item.aliases ?? '') === (item.aliases ?? '')
  ) {
    const entry: StoredSearchItem = {
      item,
      normTitle: reuseFrom.normTitle,
      normSubtitle: reuseFrom.normSubtitle,
      normKeywords: reuseFrom.normKeywords,
      normText: reuseFrom.normText,
    };
    normCache.set(item, entry);
    return entry;
  }
  const normTitle = normalizeSearch(item.title);
  const normSubtitle = normalizeSearch(item.subtitle);
  const normKeywords = item.aliases ? normalizeSearch(item.aliases) : '';
  const normText = [normTitle, normSubtitle, normKeywords].filter(Boolean).join(' ');
  const entry: StoredSearchItem = { item, normTitle, normSubtitle, normKeywords, normText };
  normCache.set(item, entry);
  return entry;
}

function getNormalized(item: SearchItem): StoredSearchItem {
  const cached = normCache.get(item);
  if (cached) return cached;
  return buildStoredItem(item);
}

/** Every built-in target merged into the stored index on read. */
export const searchCatalogue: SearchItem[] = [
  ...searchSections,
  ...searchSettings,
  ...searchCompetitions,
];
for (const item of searchCatalogue) {
  buildStoredItem(item);
}

/**
 * A result is hidden when its screen, channel or competition is switched off.
 * Stored team and match targets keep their league so this check also works for
 * results saved before the modules existed.
 */
export function isSearchItemVisible(item: SearchItem, modules: ModulesState): boolean {
  const target = item.target;
  if (target.kind === 'channel') return modules.watch;
  if (target.kind === 'competition') return isCompetitionVisibleWith(target.id, modules);
  if (target.kind === 'section') {
    if (target.id === 'home') return modules.home;
    if (target.id === 'watch') return modules.watch;
    if (target.id === 'my.diary') return modules.diary;
    if (target.id === 'my.games') return modules.games || modules.predictions;
    if (target.id === 'my.schemes') return modules.tactics;
    return true;
  }
  if ((target.kind === 'team' || target.kind === 'match') && target.leagueId)
    return isCompetitionVisibleWith(target.leagueId, modules);
  return true;
}

const storedMap = new Map<string, StoredSearchItem>();
const keysByKind: Record<SearchTarget['kind'], Set<string>> = {
  team: new Set(),
  match: new Set(),
  player: new Set(),
  driver: new Set(),
  channel: new Set(),
  section: new Set(),
  competition: new Set(),
  settings: new Set(),
};

let hydrated = false;
let lastStorageRaw: string | null = null;
let persistTimer: ReturnType<typeof setTimeout> | null = null;
let dirty = false;
let lifecycleBound = false;
let storedRevision = 0;

let cachedCatalogueRaw: string | null | undefined = undefined;
let cachedCatalogueItems: SearchItem[] = [];
let cachedPlayersRaw: string | null | undefined = undefined;
let cachedPlayersItems: SearchItem[] = [];
let cachedMergedRevision = -1;
let cachedMergedCatRaw: string | null | undefined = undefined;
let cachedMergedPlayersRaw: string | null | undefined = undefined;
let cachedMergedList: SearchItem[] = [];

function safeGetRaw(key: string): string | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSetRaw(key: string, value: string): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(key, value);
    }
  } catch {
    /* ignore quota errors */
  }
}

function clearPersistTimer(): void {
  if (persistTimer !== null) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
}

function clearInMemoryMaps(): void {
  storedMap.clear();
  for (const kind of Object.keys(keysByKind) as Array<SearchTarget['kind']>) {
    keysByKind[kind].clear();
  }
}

function insertStoredEntry(entry: StoredSearchItem): void {
  const key = entry.item.key;
  const kind = entry.item.target.kind;
  const prev = storedMap.get(key);
  if (prev) {
    keysByKind[prev.item.target.kind].delete(key);
    storedMap.delete(key);
  }
  storedMap.set(key, entry);
  const bucket = keysByKind[kind];
  bucket.add(key);
  while (bucket.size > limits[kind]) {
    const oldestKey = bucket.values().next().value;
    if (oldestKey === undefined) break;
    bucket.delete(oldestKey);
    storedMap.delete(oldestKey);
  }
}

/** Flush any pending in-memory search index updates to localStorage immediately. */
export function flushSearchIndex(): void {
  clearPersistTimer();
  if (!dirty) return;
  dirty = false;
  const serialized = JSON.stringify(Array.from(storedMap.values(), (entry) => entry.item));
  safeSetRaw(INDEX_KEY, serialized);
  lastStorageRaw = safeGetRaw(INDEX_KEY);
}

function bindLifecycleFlush(): void {
  if (lifecycleBound || typeof window === 'undefined') return;
  lifecycleBound = true;
  window.addEventListener('pagehide', flushSearchIndex);
  window.addEventListener('beforeunload', flushSearchIndex);
}

function schedulePersist(): void {
  dirty = true;
  if (lastStorageRaw === null) {
    // Lightweight 3-byte marker so external localStorage.clear() or direct overwrites are detected without JSON.stringify.
    safeSetRaw(INDEX_KEY, DIRTY_PLACEHOLDER_RAW);
    lastStorageRaw = safeGetRaw(INDEX_KEY);
  }
  bindLifecycleFlush();
  clearPersistTimer();
  persistTimer = setTimeout(flushSearchIndex, PERSIST_DEBOUNCE_MS);
  (persistTimer as unknown as { unref?: () => void }).unref?.();
}

function ensureHydrated(): void {
  const currentRaw = safeGetRaw(INDEX_KEY);
  if (hydrated && currentRaw === lastStorageRaw) return;

  // First read or external localStorage mutation (e.g. localStorage.clear() / setItem in tests).
  clearPersistTimer();
  dirty = false;
  clearInMemoryMaps();
  hydrated = true;
  lastStorageRaw = currentRaw;
  storedRevision++;

  if (!currentRaw || currentRaw === DIRTY_PLACEHOLDER_RAW) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(currentRaw);
  } catch {
    return;
  }
  if (!Array.isArray(parsed)) return;
  let count = 0;
  for (const rawItem of parsed) {
    if (count >= 4000) break;
    const migrated = migrateSearchItem(rawItem);
    if (!migrated) continue;
    count++;
    const prev = storedMap.get(migrated.key);
    const merged = mergeItem(prev?.item, migrated);
    insertStoredEntry(buildStoredItem(merged, prev));
  }
}

function sameSearchTarget(a: SearchTarget, b: SearchTarget): boolean {
  if (a.kind !== b.kind) return false;
  switch (a.kind) {
    case 'team':
    case 'match': {
      const bt = b as Extract<SearchTarget, { kind: 'team' | 'match' }>;
      return a.id === bt.id && a.leagueId === bt.leagueId;
    }
    case 'driver': {
      const bd = b as Extract<SearchTarget, { kind: 'driver' }>;
      return a.id === bd.id && a.year === bd.year;
    }
    case 'channel':
      return a.id === (b as Extract<SearchTarget, { kind: 'channel' }>).id;
    case 'section':
      return a.id === (b as Extract<SearchTarget, { kind: 'section' }>).id;
    case 'competition':
      return a.id === (b as Extract<SearchTarget, { kind: 'competition' }>).id;
    case 'settings':
      return a.category === (b as Extract<SearchTarget, { kind: 'settings' }>).category;
    case 'player': {
      const bp = (b as Extract<SearchTarget, { kind: 'player' }>).player;
      return (
        a.player.id === bp.id &&
        a.player.name === bp.name &&
        a.player.teamId === bp.teamId &&
        a.player.teamName === bp.teamName &&
        a.player.imageUrl === bp.imageUrl &&
        a.player.matchId === bp.matchId &&
        a.player.matchLabel === bp.matchLabel
      );
    }
  }
}

function sameSearchItem(a: SearchItem, b: SearchItem): boolean {
  return (
    a.key === b.key &&
    a.title === b.title &&
    a.subtitle === b.subtitle &&
    (a.aliases ?? '') === (b.aliases ?? '') &&
    sameSearchTarget(a.target, b.target)
  );
}

function readCatalogueItems(): SearchItem[] {
  const raw = safeGetRaw(STORAGE_KEYS.catalogue);
  if (raw === cachedCatalogueRaw) return cachedCatalogueItems;
  cachedCatalogueRaw = raw;
  const items: SearchItem[] = [];
  if (raw) {
    try {
      const catalogue = JSON.parse(raw);
      if (Array.isArray(catalogue)) {
        for (const t of catalogue) {
          if (clean(t?.id) && clean(t?.name)) {
            const candidate: SearchItem = {
              key: `team:${t.id}`,
              title: t.name,
              subtitle: t.leagueName ?? 'Клуб',
              target: { kind: 'team', id: t.id, leagueId: t.leagueId },
            };
            if (validSearchItem(candidate)) {
              buildStoredItem(candidate);
              items.push(candidate);
            }
          }
        }
      }
    } catch {
      /* ignore malformed storage */
    }
  }
  cachedCatalogueItems = items;
  return items;
}

function readFavoritePlayerItems(): SearchItem[] {
  const raw = safeGetRaw(STORAGE_KEYS.favoritePlayers);
  if (raw === cachedPlayersRaw) return cachedPlayersItems;
  cachedPlayersRaw = raw;
  const items: SearchItem[] = [];
  if (raw) {
    try {
      const players = JSON.parse(raw);
      if (Array.isArray(players)) {
        for (const p of players) {
          if (p?.id && p?.name && p?.teamId) {
            const candidate: SearchItem = {
              key: `player:${p.id}`,
              title: p.name,
              subtitle: p.teamName ?? 'Футболист',
              target: { kind: 'player', player: p },
            };
            if (validSearchItem(candidate)) {
              buildStoredItem(candidate);
              items.push(candidate);
            }
          }
        }
      }
    } catch {
      /* ignore malformed storage */
    }
  }
  cachedPlayersItems = items;
  return items;
}

export function readSearchIndex(): SearchItem[] {
  ensureHydrated();
  const catalogueItems = readCatalogueItems();
  const playerItems = readFavoritePlayerItems();
  if (
    cachedMergedRevision === storedRevision &&
    cachedMergedCatRaw === cachedCatalogueRaw &&
    cachedMergedPlayersRaw === cachedPlayersRaw
  ) {
    return [...cachedMergedList];
  }
  const merged = new Map<string, SearchItem>();
  for (const entry of storedMap.values()) {
    merged.set(entry.item.key, entry.item);
  }
  for (const item of catalogueItems) {
    const prev = merged.get(item.key);
    const next = mergeItem(prev, item);
    if (next !== item) buildStoredItem(next, normCache.get(item));
    merged.set(item.key, next);
  }
  for (const item of playerItems) {
    const prev = merged.get(item.key);
    const next = mergeItem(prev, item);
    if (next !== item) buildStoredItem(next, normCache.get(item));
    merged.set(item.key, next);
  }
  for (const item of searchCatalogue) {
    const prev = merged.get(item.key);
    const next = mergeItem(prev, item);
    if (next !== item) buildStoredItem(next, normCache.get(item));
    merged.set(item.key, next);
  }
  cachedMergedList = [...merged.values()];
  cachedMergedRevision = storedRevision;
  cachedMergedCatRaw = cachedCatalogueRaw;
  cachedMergedPlayersRaw = cachedPlayersRaw;
  return [...cachedMergedList];
}

export function rememberSearchItems(items: SearchItem[]) {
  if (!items.length) return;
  ensureHydrated();
  let changed = false;
  for (const item of items) {
    if (!validSearchItem(item)) continue;
    const prev = storedMap.get(item.key);
    const merged = mergeItem(prev?.item, item);
    if (prev && sameSearchItem(prev.item, merged)) continue;
    insertStoredEntry(buildStoredItem(merged, prev));
    changed = true;
  }
  if (!changed) return;
  storedRevision++;
  schedulePersist();
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(SEARCH_CHANGED));
  }
}

export function rememberSearchVisit(key: string) {
  const migrated = migrateSearchKey(key);
  setJson(RECENT_KEY, [migrated, ...readSearchRecent().filter((x) => x !== migrated)].slice(0, 10));
}

export function readSearchRecent(): string[] {
  const v = getJson<unknown>(RECENT_KEY, []);
  if (!Array.isArray(v)) return [];
  return [
    ...new Set(v.filter((x): x is string => typeof x === 'string').map(migrateSearchKey)),
  ].slice(0, 10);
}

export function findSearchItems(items: SearchItem[], query: string): SearchItem[] {
  ensureHydrated();
  const normQuery = normalizeSearch(query);
  if (!normQuery) {
    const recent = readSearchRecent();
    const recentOrder = new Map(recent.map((key, index) => [key, index]));
    return [
      ...items
        .filter((x) => recentOrder.has(x.key))
        .sort((a, b) => recentOrder.get(a.key)! - recentOrder.get(b.key)!),
      ...items.filter((x) => x.target.kind === 'section' && !recentOrder.has(x.key)),
    ].slice(0, 20);
  }
  const words = normQuery.split(' ');
  return items
    .filter((x) => {
      const { normText } = getNormalized(x);
      return words.every((w) => normText.includes(w));
    })
    .sort((a, b) => {
      const score = (item: SearchItem) => {
        const { normTitle } = getNormalized(item);
        return normTitle === normQuery ? 2 : Number(normTitle.startsWith(normQuery));
      };
      return score(b) - score(a);
    })
    .slice(0, 20);
}

/** Index only public labels and IDs already returned to the UI; never channel URLs/tokens. */
export function indexSportsPayload(source: string, path: string, payload: any) {
  const items: SearchItem[] = [];
  if (source === 'pitch') {
    const data = payload?.data ?? payload;
    const topLeagueId = path.match(/^leagues\/([^/]+)/)?.[1] ?? data?.league?.id;
    const matches = Array.isArray(data?.matches)
      ? data.matches
      : data?.home_team && data?.away_team
        ? [data]
        : [];
    for (const m of matches)
      if (clean(m.id) && clean(m.home_team?.name) && clean(m.away_team?.name)) {
        const leagueId = clean(m.league?.id) ? m.league.id : topLeagueId;
        const leagueName = clean(m.league?.name) ? m.league.name : data?.league?.name;
        items.push({
          key: `match:${m.id}`,
          title: `${m.home_team.name} — ${m.away_team.name}`,
          subtitle: [leagueName, formatHumanDateTime(m.time_utc ?? m.date, getUserTimezone())]
            .filter(Boolean)
            .join(' · '),
          target: { kind: 'match', id: m.id, leagueId },
        });
        for (const t of [m.home_team, m.away_team])
          if (clean(t.id))
            items.push({
              key: `team:${t.id}`,
              title: t.name,
              subtitle: leagueName ?? 'Клуб',
              target: { kind: 'team', id: t.id, leagueId },
            });
      }
    const matchId = path.match(/^matches\/([^/]+)\/players/)?.[1];
    if (matchId && Array.isArray(data))
      for (const p of data)
        if (clean(p.player?.id) && clean(p.player?.name) && clean(p.team_id))
          items.push({
            key: `player:${p.player.id}`,
            title: p.player.name,
            subtitle: 'Футболист · профиль и статистика',
            target: {
              kind: 'player',
              player: {
                id: p.player.id,
                name: p.player.name,
                teamId: p.team_id,
                matchId,
                savedAt: new Date().toISOString(),
              },
            },
          });
  }
  if (source === 'jolpica')
    for (const list of payload?.MRData?.StandingsTable?.StandingsLists ?? [])
      for (const row of list.DriverStandings ?? []) {
        const d = row.Driver,
          year = Number(list.season ?? payload.MRData.StandingsTable.season);
        if (clean(d?.driverId) && clean(d.givenName) && clean(d.familyName))
          items.push({
            key: `driver:${year}:${d.driverId}`,
            title: `${d.givenName} ${d.familyName}`,
            subtitle: `Формула 1 · ${year}`,
            aliases: `${d.driverId} ${d.code ?? ''} ${d.driverId === 'max_verstappen' ? 'Ферстаппен Макс' : ''}`,
            target: { kind: 'driver', id: d.driverId, year },
          });
      }
  rememberSearchItems(items);
}
