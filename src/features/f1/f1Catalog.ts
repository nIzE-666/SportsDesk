export interface F1CatalogTeam {
  id: string;
  name: string;
}

export interface F1CatalogDriver {
  id: string;
  nameRu: string;
  nameEn: string;
  teamId: string;
}

export const F1_TEAM_NAMES: Record<string, string> = {
  red_bull: 'Red Bull',
  mercedes: 'Mercedes',
  ferrari: 'Ferrari',
  mclaren: 'McLaren',
  aston_martin: 'Aston Martin',
  alpine: 'Alpine',
  williams: 'Williams',
  rb: 'Racing Bulls',
  racing_bulls: 'Racing Bulls',
  alphatauri: 'AlphaTauri',
  sauber: 'Sauber',
  kick_sauber: 'Kick Sauber',
  alfa: 'Alfa Romeo',
  audi: 'Audi',
  haas: 'Haas',
  cadillac: 'Cadillac',
};

export const F1_DRIVER_NAMES: Record<string, string> = {
  max_verstappen: 'Макс Ферстаппен',
  verstappen: 'Макс Ферстаппен',
  lawson: 'Лиам Лоусон',
  liam_lawson: 'Лиам Лоусон',
  tsunoda: 'Юки Цунода',
  yuki_tsunoda: 'Юки Цунода',
  hadjar: 'Исак Хаджар',
  isack_hadjar: 'Исак Хаджар',
  lindblad: 'Арвид Линдблад',
  arvid_lindblad: 'Арвид Линдблад',
  hamilton: 'Льюис Хэмилтон',
  lewis_hamilton: 'Льюис Хэмилтон',
  leclerc: 'Шарль Леклер',
  charles_leclerc: 'Шарль Леклер',
  norris: 'Ландо Норрис',
  lando_norris: 'Ландо Норрис',
  piastri: 'Оскар Пиастри',
  oscar_piastri: 'Оскар Пиастри',
  russell: 'Джордж Расселл',
  george_russell: 'Джордж Расселл',
  antonelli: 'Андреа Кими Антонелли',
  kimi_antonelli: 'Андреа Кими Антонелли',
  andrea_kimi_antonelli: 'Андреа Кими Антонелли',
  alonso: 'Фернандо Алонсо',
  fernando_alonso: 'Фернандо Алонсо',
  stroll: 'Лэнс Стролл',
  lance_stroll: 'Лэнс Стролл',
  sainz: 'Карлос Сайнс',
  carlos_sainz: 'Карлос Сайнс',
  albon: 'Александр Албон',
  alex_albon: 'Александр Албон',
  alexander_albon: 'Александр Албон',
  colapinto: 'Франко Колапинто',
  franco_colapinto: 'Франко Колапинто',
  gasly: 'Пьер Гасли',
  pierre_gasly: 'Пьер Гасли',
  doohan: 'Джек Дуэн',
  jack_doohan: 'Джек Дуэн',
  ocon: 'Эстебан Окон',
  esteban_ocon: 'Эстебан Окон',
  bearman: 'Оливер Берман',
  oliver_bearman: 'Оливер Берман',
  hulkenberg: 'Нико Хюлькенберг',
  nico_hulkenberg: 'Нико Хюлькенберг',
  bortoleto: 'Габриэл Бортолето',
  gabriel_bortoleto: 'Габриэл Бортолето',
  perez: 'Серхио Перес',
  sergio_perez: 'Серхио Перес',
  bottas: 'Валттери Боттас',
  valtteri_bottas: 'Валттери Боттас',
  zhou: 'Чжоу Гуаньюй',
  guanyu_zhou: 'Чжоу Гуаньюй',
  ricciardo: 'Даниэль Риккардо',
  daniel_ricciardo: 'Даниэль Риккардо',
  magnussen: 'Кевин Магнуссен',
  kevin_magnussen: 'Кевин Магнуссен',
  sargeant: 'Логан Сарджент',
  logan_sargeant: 'Логан Сарджент',
  de_vries: 'Ник де Врис',
  nyck_de_vries: 'Ник де Врис',
  mick_schumacher: 'Мик Шумахер',
  schumacher: 'Мик Шумахер',
  drugovich: 'Фелипе Другович',
  pourchaire: 'Тео Пуршер',
  vettel: 'Себастьян Феттель',
  raikkonen: 'Кими Райкконен',
};

export const F1_CATALOG_TEAMS: readonly F1CatalogTeam[] = [
  { id: 'mclaren', name: 'McLaren' },
  { id: 'ferrari', name: 'Ferrari' },
  { id: 'red_bull', name: 'Red Bull' },
  { id: 'mercedes', name: 'Mercedes' },
  { id: 'aston_martin', name: 'Aston Martin' },
  { id: 'williams', name: 'Williams' },
  { id: 'alpine', name: 'Alpine' },
  { id: 'rb', name: 'Racing Bulls' },
  { id: 'haas', name: 'Haas' },
  { id: 'sauber', name: 'Sauber' },
  { id: 'audi', name: 'Audi' },
  { id: 'cadillac', name: 'Cadillac' },
];

export const F1_CATALOG_DRIVERS: readonly F1CatalogDriver[] = [
  { id: 'max_verstappen', nameRu: 'Макс Ферстаппен', nameEn: 'Max Verstappen', teamId: 'red_bull' },
  { id: 'lawson', nameRu: 'Лиам Лоусон', nameEn: 'Liam Lawson', teamId: 'rb' },
  { id: 'tsunoda', nameRu: 'Юки Цунода', nameEn: 'Yuki Tsunoda', teamId: 'red_bull' },
  { id: 'hadjar', nameRu: 'Исак Хаджар', nameEn: 'Isack Hadjar', teamId: 'rb' },
  { id: 'norris', nameRu: 'Ландо Норрис', nameEn: 'Lando Norris', teamId: 'mclaren' },
  { id: 'piastri', nameRu: 'Оскар Пиастри', nameEn: 'Oscar Piastri', teamId: 'mclaren' },
  { id: 'leclerc', nameRu: 'Шарль Леклер', nameEn: 'Charles Leclerc', teamId: 'ferrari' },
  { id: 'hamilton', nameRu: 'Льюис Хэмилтон', nameEn: 'Lewis Hamilton', teamId: 'ferrari' },
  { id: 'russell', nameRu: 'Джордж Расселл', nameEn: 'George Russell', teamId: 'mercedes' },
  {
    id: 'antonelli',
    nameRu: 'Андреа Кими Антонелли',
    nameEn: 'Andrea Kimi Antonelli',
    teamId: 'mercedes',
  },
  { id: 'alonso', nameRu: 'Фернандо Алонсо', nameEn: 'Fernando Alonso', teamId: 'aston_martin' },
  { id: 'stroll', nameRu: 'Лэнс Стролл', nameEn: 'Lance Stroll', teamId: 'aston_martin' },
  { id: 'sainz', nameRu: 'Карлос Сайнс', nameEn: 'Carlos Sainz', teamId: 'williams' },
  { id: 'albon', nameRu: 'Александр Албон', nameEn: 'Alexander Albon', teamId: 'williams' },
  { id: 'gasly', nameRu: 'Пьер Гасли', nameEn: 'Pierre Gasly', teamId: 'alpine' },
  { id: 'colapinto', nameRu: 'Франко Колапинто', nameEn: 'Franco Colapinto', teamId: 'alpine' },
  { id: 'doohan', nameRu: 'Джек Дуэн', nameEn: 'Jack Doohan', teamId: 'alpine' },
  { id: 'ocon', nameRu: 'Эстебан Окон', nameEn: 'Esteban Ocon', teamId: 'haas' },
  { id: 'bearman', nameRu: 'Оливер Берман', nameEn: 'Oliver Bearman', teamId: 'haas' },
  { id: 'hulkenberg', nameRu: 'Нико Хюлькенберг', nameEn: 'Nico Hulkenberg', teamId: 'sauber' },
  { id: 'bortoleto', nameRu: 'Габриэл Бортолето', nameEn: 'Gabriel Bortoleto', teamId: 'sauber' },
  { id: 'perez', nameRu: 'Серхио Перес', nameEn: 'Sergio Perez', teamId: 'cadillac' },
  { id: 'bottas', nameRu: 'Валттери Боттас', nameEn: 'Valtteri Bottas', teamId: 'cadillac' },
];

export function humanizeF1Id(id: string, fallback: string): string {
  const words = id
    .trim()
    .split(/[_-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1));
  return words.length ? words.join(' ') : fallback;
}

export function f1TeamName(id: string): string {
  return F1_TEAM_NAMES[id.trim().toLowerCase()] ?? humanizeF1Id(id, 'Команда');
}

export function f1DriverName(id: string): string {
  return F1_DRIVER_NAMES[id.trim().toLowerCase()] ?? humanizeF1Id(id, 'Пилот');
}
