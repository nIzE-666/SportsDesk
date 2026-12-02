import { describe, expect, it } from 'vitest';
import contract from '../../shared/sportsContracts.json';
import { clubKey } from './clubNames';

/**
 * Club names exactly as the catalogue source and the standings source wrote them for the five
 * leagues besides the Premier League, read from the live sources on 2026-11-12.
 */
const LEAGUE_NAMES: Record<string, { catalogue: string[]; table: string[] }> = {
  LaLiga: {
    catalogue: [
      'Athletic Club',
      'Atlético Madrid',
      'Barcelona',
      'Celta Vigo',
      'Deportivo A Coruña',
      'Deportivo Alavés',
      'Elche',
      'Espanyol',
      'Getafe',
      'Levante',
      'Málaga',
      'Osasuna',
      'Racing Santander',
      'Rayo Vallecano',
      'Real Betis',
      'Real Madrid',
      'Real Sociedad',
      'Sevilla',
      'Valencia',
      'Villarreal',
    ],
    table: [
      'FC Barcelona',
      'Real Madrid',
      'Atletico Madrid',
      'Real Betis',
      'Real Sociedad',
      'Sevilla FC',
      'Athletic Club',
      'Villarreal CF',
      'RC Deportivo',
      'Racing Santander',
      'RC Celta',
      'Deportivo Alavés',
      'RCD Espanyol de Barcelona',
      'Rayo Vallecano',
      'Getafe',
      'CA Osasuna',
      'Levante',
      'Elche CF',
      'Valencia CF',
      'Malaga',
    ],
  },
  MLS: {
    catalogue: [
      'Atlanta United',
      'Austin FC',
      'CF Montréal',
      'Charlotte FC',
      'Chicago Fire FC',
      'Colorado Rapids',
      'Columbus Crew',
      'DC United',
      'FC Cincinnati',
      'FC Dallas',
      'Houston Dynamo FC',
      'Inter Miami CF',
      'LA Galaxy',
      'Los Angeles FC',
      'Minnesota United',
      'Nashville SC',
      'New England Revolution',
      'New York City FC',
      'Orlando City',
      'Philadelphia Union',
      'Portland Timbers',
      'Real Salt Lake',
      'Red Bull New York',
      'San Diego FC',
      'San Jose Earthquakes',
      'Seattle Sounders FC',
      'Sporting Kansas City',
      'St. Louis City',
      'Toronto FC',
      'Vancouver Whitecaps',
    ],
    table: [
      'Nashville SC',
      'Inter Miami CF',
      'New England Revolution',
      'Chicago Fire',
      'Charlotte FC',
      'Philadelphia Union',
      'Columbus Crew',
      'Orlando City',
      'FC Cincinnati',
      'New York Red Bulls',
      'New York City Football Club',
      'Toronto FC',
      'Atlanta United',
      'DC United',
      'Montreal Impact',
      'Vancouver Whitecaps',
      'FC Dallas',
      'St. Louis City SC',
      'San Jose Earthquakes',
      'Houston Dynamo',
      'Los Angeles FC',
      'Portland Timbers',
      'Seattle Sounders',
      'Real Salt Lake',
      'Minnesota United FC',
      'Los Angeles Galaxy',
      'Colorado Rapids',
      'San Diego FC',
      'Austin FC',
      'Sporting Kansas City',
    ],
  },
  'Serie A': {
    catalogue: [
      'Atalanta',
      'Bologna',
      'Cagliari',
      'Como',
      'Fiorentina',
      'Frosinone',
      'Genoa',
      'Inter',
      'Juventus',
      'Lazio',
      'Lecce',
      'Milan',
      'Monza',
      'Napoli',
      'Parma',
      'Roma',
      'Sassuolo',
      'Torino',
      'Udinese',
      'Venezia',
    ],
    table: [
      'Lazio',
      'Inter Milan',
      'AS Roma',
      'AC Milan',
      'Como',
      'Frosinone',
      'Juventus',
      'Bologna',
      'Cagliari',
      'Napoli',
      'Torino',
      'Atalanta',
      'Genoa',
      'Lecce',
      'Fiorentina',
      'Parma',
      'Sassuolo',
      'Monza',
      'Venezia',
      'Udinese',
    ],
  },
  Bundesliga: {
    catalogue: [
      '1. FC Köln',
      'Augsburg',
      'Bayer Leverkusen',
      'Bayern München',
      'Borussia Dortmund',
      'Borussia Mönchengladbach',
      'Eintracht Frankfurt',
      'Elversberg',
      'Freiburg',
      'Hamburger SV',
      'Hoffenheim',
      'Mainz 05',
      'Paderborn',
      'RB Leipzig',
      'Schalke 04',
      'Union Berlin',
      'VfB Stuttgart',
      'Werder Bremen',
    ],
    table: [
      'FC Bayern Munich',
      'Borussia Dortmund',
      'SC Freiburg',
      'RB Leipzig',
      'Bayer 04 Leverkusen',
      'SV Werder Bremen',
      'SV 07 Elversberg',
      'VfB Stuttgart',
      'TSG Hoffenheim',
      'Eintracht Frankfurt',
      'Hamburger SV',
      '1. FSV Mainz 05',
      'SC Paderborn 07',
      'FC Augsburg',
      'FC Köln',
      '1. FC Union Berlin',
      'Schalke 04',
      'Borussia Monchengladbach',
    ],
  },
  'Ligue 1': {
    catalogue: [
      'Angers',
      'Auxerre',
      'Brest',
      'Le Havre',
      'Le Mans',
      'Lens',
      'Lille',
      'Lorient',
      'Lyon',
      'Marseille',
      'Monaco',
      'Nice',
      'Paris FC',
      'Paris Saint-Germain',
      'Rennes',
      'Strasbourg',
      'Toulouse',
      'Troyes',
    ],
    table: [
      'Paris Saint Germain',
      'LOSC Lille',
      'Paris FC',
      'Marseille',
      'Lyon',
      'OGC Nice',
      'AS Monaco',
      'Stade Rennais FC',
      'Stade Brestois 29',
      'Lorient',
      'RC Lens',
      'Toulouse FC',
      'RC Strasbourg Alsace',
      'AJ Auxerre',
      'Le Mans',
      'Angers SCO',
      'Troyes',
      'Havre Athletic Club',
    ],
  },
};

describe('clubKey', () => {
  for (const [league, { catalogue, table }] of Object.entries(LEAGUE_NAMES)) {
    it(`gives every ${league} table row exactly one catalogue club`, () => {
      const keys = catalogue.map(clubKey);
      expect(new Set(keys).size, 'catalogue clubs stay distinct').toBe(catalogue.length);
      const matched = table.map((name) => keys.filter((key) => key === clubKey(name)).length);
      expect(matched.filter((count) => count !== 1)).toEqual([]);
      expect(new Set(table.map(clubKey)).size, 'table clubs stay distinct').toBe(table.length);
    });
  }

  it.each([
    ['Inter Milan', 'Inter'],
    ['AC Milan', 'Milan'],
    ['AS Roma', 'Roma'],
    ['FC Bayern Munich', 'Bayern München'],
    ['Bayer 04 Leverkusen', 'Bayer Leverkusen'],
    ['1. FSV Mainz 05', 'Mainz 05'],
    ['FC Köln', '1. FC Köln'],
    ['RCD Espanyol de Barcelona', 'Espanyol'],
    ['RC Celta', 'Celta Vigo'],
    ['Stade Rennais FC', 'Rennes'],
    ['Havre Athletic Club', 'Le Havre'],
    ['Montreal Impact', 'CF Montréal'],
    ['Los Angeles Galaxy', 'LA Galaxy'],
    ['New York Red Bulls', 'Red Bull New York'],
    ['New York City Football Club', 'New York City FC'],
    ['St. Louis City SC', 'St. Louis City'],
  ])('joins %s and %s', (table, catalogue) => {
    expect(clubKey(table)).toBe(clubKey(catalogue));
  });

  it('joins the spellings of the Premier League table', () => {
    expect(clubKey('Bournemouth AFC')).toBe(clubKey('Bournemouth'));
    expect(clubKey('AFC Bournemouth')).toBe(clubKey('Bournemouth'));
    expect(clubKey('Brighton Hove Albion')).toBe(clubKey('Brighton'));
    expect(clubKey('Brighton & Hove Albion')).toBe(clubKey('Brighton'));
  });

  it('keeps different clubs apart', () => {
    const clubs = [
      'Bournemouth',
      'Bournemouth Women',
      'Paris FC',
      'Paris Saint-Germain',
      'Manchester City',
      'Manchester United',
      'Real Madrid',
      'Atlético Madrid',
      'Inter',
      'Inter Miami',
      'Los Angeles FC',
      'LA Galaxy',
      'Deportivo Alavés',
      'Deportivo A Coruña',
      'New York City FC',
      'Red Bull New York',
    ];
    expect(new Set(clubs.map(clubKey)).size).toBe(clubs.length);
  });

  it('never turns a name into nothing', () => {
    expect(clubKey('FC')).toBe('fc');
    expect(clubKey('1860')).toBe('1860');
  });

  it('matches every shared clubKey contract case', () => {
    for (const c of contract.clubKeyCases) {
      expect(clubKey(c.input), JSON.stringify(c)).toBe(c.expected);
    }
  });
});
