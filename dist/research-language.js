const TEAM_LISTS = {
  nba: [
    'Atlanta|Hawks|ATL', 'Boston|Celtics|BOS', 'Brooklyn|Nets|BKN', 'Charlotte|Hornets|CHA',
    'Chicago|Bulls|CHI', 'Cleveland|Cavaliers|CLE|Cavs', 'Dallas|Mavericks|DAL|Mavs',
    'Denver|Nuggets|DEN', 'Detroit|Pistons|DET', 'Golden State|Warriors|GSW|Dubs',
    'Houston|Rockets|HOU', 'Indiana|Pacers|IND', 'Los Angeles|Clippers|LAC|LA Clippers,L.A. Clippers',
    'Los Angeles|Lakers|LAL|LA Lakers,L.A. Lakers', 'Memphis|Grizzlies|MEM|Grizz',
    'Miami|Heat|MIA', 'Milwaukee|Bucks|MIL', 'Minnesota|Timberwolves|MIN|T Wolves,T-Wolves,Wolves,Twolves',
    'New Orleans|Pelicans|NOP|Pels', 'New York|Knicks|NYK', 'Oklahoma City|Thunder|OKC|OKC Thunder',
    'Orlando|Magic|ORL', 'Philadelphia|76ers|PHI|Sixers,Seventy Sixers', 'Phoenix|Suns|PHX',
    'Portland|Trail Blazers|POR|Blazers,Trailblazers,Portland Trailblazers', 'Sacramento|Kings|SAC', 'San Antonio|Spurs|SAS',
    'Toronto|Raptors|TOR', 'Utah|Jazz|UTA', 'Washington|Wizards|WAS|Wiz',
  ],
  nfl: [
    'Arizona|Cardinals|ARI|Cards', 'Atlanta|Falcons|ATL', 'Baltimore|Ravens|BAL',
    'Buffalo|Bills|BUF', 'Carolina|Panthers|CAR', 'Chicago|Bears|CHI',
    'Cincinnati|Bengals|CIN', 'Cleveland|Browns|CLE', 'Dallas|Cowboys|DAL',
    'Denver|Broncos|DEN', 'Detroit|Lions|DET', 'Green Bay|Packers|GB|GNB,Pack',
    'Houston|Texans|HOU', 'Indianapolis|Colts|IND', 'Jacksonville|Jaguars|JAX|Jags',
    'Kansas City|Chiefs|KC|KAN', 'Las Vegas|Raiders|LV|LVR', 'Los Angeles|Chargers|LAC|LA Chargers',
    'Los Angeles|Rams|LAR|LA Rams', 'Miami|Dolphins|MIA|Fins', 'Minnesota|Vikings|MIN|Vikes',
    'New England|Patriots|NE|NEP,Pats', 'New Orleans|Saints|NO|NOR', 'New York|Giants|NYG|NY Giants',
    'New York|Jets|NYJ|NY Jets', 'Philadelphia|Eagles|PHI|Birds', 'Pittsburgh|Steelers|PIT',
    'San Francisco|49ers|SF|SFO,Niners', 'Seattle|Seahawks|SEA|Hawks',
    'Tampa Bay|Buccaneers|TB|TBB,Bucs', 'Tennessee|Titans|TEN', 'Washington|Commanders|WAS',
  ],
  nhl: [
    'Anaheim|Ducks|ANA', 'Boston|Bruins|BOS', 'Buffalo|Sabres|BUF', 'Calgary|Flames|CGY',
    'Carolina|Hurricanes|CAR|Canes', 'Chicago|Blackhawks|CHI|Hawks', 'Colorado|Avalanche|COL|Avs',
    'Columbus|Blue Jackets|CBJ', 'Dallas|Stars|DAL', 'Detroit|Red Wings|DET', 'Edmonton|Oilers|EDM',
    'Florida|Panthers|FLA', 'Los Angeles|Kings|LAK|LA Kings', 'Minnesota|Wild|MIN',
    'Montreal|Canadiens|MTL|Habs,Montréal Canadiens', 'Nashville|Predators|NSH|Preds',
    'New Jersey|Devils|NJD', 'New York|Islanders|NYI|NY Islanders,Isles',
    'New York|Rangers|NYR|NY Rangers', 'Ottawa|Senators|OTT|Sens', 'Philadelphia|Flyers|PHI',
    'Pittsburgh|Penguins|PIT|Pens', 'San Jose|Sharks|SJS', 'Seattle|Kraken|SEA',
    'St. Louis|Blues|STL|St Louis Blues,Saint Louis Blues', 'Tampa Bay|Lightning|TBL|Bolts',
    'Toronto|Maple Leafs|TOR|Leafs', 'Utah|Mammoth|UTA|Utah Hockey Club', 'Vancouver|Canucks|VAN',
    'Vegas|Golden Knights|VGK|Las Vegas Golden Knights,VGK', 'Washington|Capitals|WSH|Caps',
    'Winnipeg|Jets|WPG',
  ],
  mlb: [
    'Arizona|Diamondbacks|ARI|D-backs,Dbacks', 'Atlanta|Braves|ATL', 'Baltimore|Orioles|BAL|Os',
    'Boston|Red Sox|BOS', 'Chicago|Cubs|CHC', 'Chicago|White Sox|CWS', 'Cincinnati|Reds|CIN',
    'Cleveland|Guardians|CLE', 'Colorado|Rockies|COL', 'Detroit|Tigers|DET',
    'Houston|Astros|HOU', 'Kansas City|Royals|KC|KCR', 'Los Angeles|Angels|LAA|LA Angels',
    'Los Angeles|Dodgers|LAD|LA Dodgers', 'Miami|Marlins|MIA', 'Milwaukee|Brewers|MIL',
    'Minnesota|Twins|MIN', 'New York|Mets|NYM|NY Mets', 'New York|Yankees|NYY|NY Yankees,Yanks',
    '|Athletics|ATH|Oakland Athletics,Sacramento Athletics,OAK', 'Philadelphia|Phillies|PHI',
    'Pittsburgh|Pirates|PIT|Bucs', 'San Diego|Padres|SD|SDP', 'San Francisco|Giants|SF|SFG',
    'Seattle|Mariners|SEA', 'St. Louis|Cardinals|STL|St Louis Cardinals,Saint Louis Cardinals,Cards',
    'Tampa Bay|Rays|TB|TBR', 'Texas|Rangers|TEX', 'Toronto|Blue Jays|TOR', 'Washington|Nationals|WSH|Nats',
  ],
  ncaaf: [
    'Texas|Longhorns|TEX', 'North Texas|Mean Green|UNT', 'Georgia|Bulldogs|UGA',
    'UTSA|Roadrunners|UTSA|Texas San Antonio,UT San Antonio',
  ],
  soccer: [
    '|Arsenal|ARS|Arsenal FC', '|Aston Villa|AVL|Villa', '|Bournemouth|BOU|AFC Bournemouth',
    '|Brighton and Hove Albion|BHA|Brighton,Brighton & Hove Albion', '|Chelsea|CHE|Chelsea FC',
    '|Crystal Palace|CRY|Palace', '|Everton|EVE|Everton FC', '|Fulham|FUL|Fulham FC',
    '|Liverpool|LIV|Liverpool FC', 'Manchester|City|MCI|Man City,Manchester City FC',
    'Manchester|United|MUN|Man United,Man Utd,Manchester Utd,Manchester United FC',
    'Newcastle|United|NEW|Newcastle', '|Nottingham Forest|NFO|Nottm Forest',
    '|Tottenham Hotspur|TOT|Tottenham,Spurs', 'West Ham|United|WHU|West Ham',
    '|Wolverhampton Wanderers|WOL|Wolverhampton,Wolves', '|Real Madrid|RMA|Real Madrid CF',
    '|Atletico Madrid|ATM|Atlético Madrid,Atletico de Madrid', '|Barcelona|BAR|FC Barcelona,Barca,Barça',
    '|Bayern Munich|BAY|FC Bayern Munich,Bayern München', '|Borussia Dortmund|BVB|Dortmund',
    '|Paris Saint-Germain|PSG|Paris Saint Germain,Paris SG', '|Inter Milan|INT|Internazionale,Inter',
    '|AC Milan|MIL|Milan', '|Juventus|JUV|Juventus FC,Juve',
    '|LA Galaxy|LAG|Los Angeles Galaxy', '|Los Angeles FC|LAFC|LAFC',
    '|Inter Miami|MIA|Inter Miami CF', '|Seattle Sounders|SEA|Seattle Sounders FC,Sounders',
  ],
};

const SPORT_NAMES = {
  nba: ['nba'], nfl: ['nfl'], nhl: ['nhl', 'ice hockey', 'hockey'], mlb: ['mlb', 'baseball'],
  ncaaf: ['ncaaf', 'cfb', 'college football'], ncaab: ['ncaab', 'cbb', 'college basketball', 'college hoops'],
  wnba: ['wnba'], soccer: ['soccer', 'premier league', 'epl', 'mls', 'la liga', 'bundesliga', 'serie a', 'ligue 1', 'champions league'],
  mma: ['mma', 'ufc'], tennis: ['tennis', 'atp', 'wta'],
};

const MARKETS = {
  moneyline: [
    'moneyline', 'money line', 'ml', 'money odds', 'to win outright',
    'straight up', 'win outright', 'odds of winning', 'chance of winning', 'chances of winning',
    'win odds', 'winning odds', 'match winner', 'game winner', 'take the game', 'pull out the win',
  ],
  'point spread': ['point spread', 'point spreads', 'points spread', 'spread', 'spreads', 'handicap', 'against the spread'],
  total: ['total', 'game total', 'over under', 'o u'],
  'player props': ['player props', 'player prop', 'player proposition', 'player propositions'],
  parlay: ['parlay', 'multi bet', 'multibet', 'accumulator', 'acca'],
};

const BOOKS = {
  DraftKings: ['DraftKings', 'Draft Kings', 'DK'],
  FanDuel: ['FanDuel', 'Fan Duel', 'FD'],
  BetMGM: ['BetMGM', 'Bet MGM', 'MGM'],
  Caesars: ['Caesars', 'Caesar', 'Caesars Sportsbook'],
  bet365: ['bet365', 'bet 365'],
  Fanatics: ['Fanatics', 'Fanatics Sportsbook'],
  BetRivers: ['BetRivers', 'Bet Rivers'],
  Pinnacle: ['Pinnacle'],
  'Hard Rock Bet': ['Hard Rock Bet', 'Hard Rock Sportsbook'],
  Circa: ['Circa', 'Circa Sports'],
  theScore: ['theScore', 'the Score Bet', 'theScore Bet'],
  Bovada: ['Bovada'],
  BetOnline: ['BetOnline', 'Bet Online'],
  BetUS: ['BetUS', 'Bet US'],
};

const COMMON_ENTITY_WORDS = new Set([
  'athletics', 'avalanche', 'bears', 'birds', 'blues', 'bolts', 'bills', 'browns', 'bucks', 'bulls', 'caps', 'cards',
  'chiefs', 'city', 'devils', 'ducks', 'flames', 'fins', 'giants', 'hawks', 'heat', 'hurricanes', 'jags', 'jazz', 'jets',
  'kings', 'leafs', 'lightning', 'lions', 'magic', 'mammoth', 'nets', 'oilers', 'pack', 'panthers', 'pens',
  'pirates', 'predators', 'rams', 'rangers', 'rays', 'reds', 'rockets', 'royals', 'saints', 'senators',
  'sharks', 'stars', 'suns', 'thunder', 'tigers', 'titans', 'twins', 'united', 'warriors', 'wild', 'wizards', 'wolves',
]);

const DO_NOT_FUZZ = new Set([
  'against', 'anyone', 'anything', 'available', 'betting', 'better', 'chances', 'compare', 'confidence', 'confident',
  'current', 'either', 'enough', 'example', 'explain', 'favorite', 'favorites', 'finally', 'give', 'however', 'market',
  'match', 'matchup', 'moneyline', 'numbers', 'opponent', 'option', 'outcome', 'parlay', 'payout', 'percent',
  'please', 'prices', 'probability', 'projection', 'provide', 'recommend', 'returns', 'show', 'sports', 'spread',
  'starting', 'straight', 'together', 'tomorrow', 'tonight', 'today', 'totals', 'underdog', 'versus', 'what', 'whether',
  'winning', 'winner', 'yesterday',
]);

const FILLER_WORDS = new Set([
  'a', 'an', 'and', 'at', 'about', 'can', 'could', 'do', 'does', 'for', 'from', 'give', 'i', 'in', 'is',
  'like', 'me', 'my', 'on', 'or', 'show', 'the', 'to', 'we', 'what', 'when', 'who', 'with', 'would', 'you',
]);

function key(value) {
  return String(value ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function tokens(value) {
  return [...value.matchAll(/[\p{L}\p{N}]+/gu)].map((match) => ({
    key: key(match[0]), start: match.index, end: match.index + match[0].length,
  }));
}

function hasPhrase(query, phrase) {
  return phrase && ` ${query} `.includes(` ${phrase} `);
}

function sportKeys(query) {
  return Object.entries(SPORT_NAMES).flatMap(([sport, aliases]) =>
    aliases.some((alias) => hasPhrase(query, alias)) ? [sport] : []);
}

function editDistance(first, second) {
  const table = Array.from({ length: first.length + 1 }, (_, row) => [row]);
  table[0] = Array.from({ length: second.length + 1 }, (_, column) => column);
  for (let row = 1; row <= first.length; row += 1) {
    for (let column = 1; column <= second.length; column += 1) {
      const substitution = first[row - 1] === second[column - 1] ? 0 : 1;
      let cost = Math.min(table[row - 1][column] + 1, table[row][column - 1] + 1, table[row - 1][column - 1] + substitution);
      if (row > 1 && column > 1 && first[row - 1] === second[column - 2] && first[row - 2] === second[column - 1]) {
        cost = Math.min(cost, table[row - 2][column - 2] + 1);
      }
      table[row][column] = cost;
    }
  }
  return table[first.length][second.length];
}

function fuzzyCost(span, target, context) {
  const first = span.replace(/ /g, '');
  const second = target.replace(/ /g, '');
  if (first === second) return 0;
  if (first.length < 5 || second.length < 6 || DO_NOT_FUZZ.has(span) || /\d/.test(first + second)) return Infinity;
  const sourceWords = span.split(' ');
  const targetWords = target.split(' ');
  if (sourceWords.length > 1 && (sourceWords.length !== targetWords.length
    || (sourceWords[0] !== targetWords[0] && (FILLER_WORDS.has(sourceWords[0]) || editDistance(sourceWords[0], targetWords[0]) > 1)))) return Infinity;
  const limit = Math.min(first.length, second.length) >= 7 ? 2 : 1;
  if (Math.abs(first.length - second.length) > limit) return Infinity;
  if (!context && first.slice(0, 2) !== second.slice(0, 2)) return Infinity;
  const cost = editDistance(first, second);
  return cost <= limit ? cost : Infinity;
}

function spans(source, words, index, limit) {
  const result = [];
  for (let size = 1; size <= limit && index + size <= words.length; size += 1) {
    const last = words[index + size - 1];
    const start = words[index].start;
    const text = source.slice(start, last.end);
    if (/[?!;,:()$%+]/.test(text)) break;
    result.push({ key: words.slice(index, index + size).map((word) => word.key).join(' '), start, end: last.end, size, text });
  }
  return result;
}

function rewrite(source, replacements) {
  let result = '';
  let last = 0;
  for (const { start, end, name } of replacements) {
    result += source.slice(last, start) + name;
    last = end;
  }
  return result + source.slice(last);
}

function readAliases(dictionary, kind) {
  return Object.entries(dictionary).flatMap(([name, aliases]) => aliases.map((alias) => ({
    name, alias: key(alias), kind, fuzzy: kind === 'book'
      || ['moneyline', 'money line', 'parlay', 'player prop', 'player props', 'spread', 'handicap'].includes(alias),
  })));
}

function findTermMatches(source, books) {
  const words = tokens(source);
  const marketAliases = readAliases(MARKETS, 'market');
  const bookAliases = readAliases(BOOKS, 'book');
  for (const book of books) {
    const standard = bookAliases.find(({ alias }) => alias === key(book.name));
    if (standard) bookAliases.filter(({ name }) => name === standard.name).forEach((entry) => { entry.name = book.name; });
    else if (book.name) bookAliases.push({ name: book.name, alias: key(book.name), kind: 'book', fuzzy: false });
  }
  const aliases = [...marketAliases, ...bookAliases];
  const replacements = [];
  const terms = [];
  for (let index = 0; index < words.length; index += 1) {
    const canNameBook = ['at', 'on', 'from', 'with'].includes(words[index - 1]?.key);
    const candidates = spans(source, words, index, 4).flatMap((span) => aliases.flatMap((entry) => {
      const exact = span.key === entry.alias;
      if (entry.kind === 'market' && entry.alias === 'ml' && /^\d+$/.test(words[index - 1]?.key ?? '')) return [];
      if (entry.kind === 'book' && entry.alias.length <= 3 && !canNameBook && span.text !== span.text.toUpperCase()) return [];
      if (entry.kind === 'book' && ['circa', 'the score', 'fanatics'].includes(entry.alias) && !canNameBook && !/[A-Z]/.test(span.text)) return [];
      if (!exact && !entry.fuzzy) return [];
      const cost = exact ? 0 : fuzzyCost(span.key, entry.alias, canNameBook);
      return Number.isFinite(cost) ? [{ ...span, ...entry, cost }] : [];
    })).sort((first, second) => first.cost - second.cost || second.size - first.size);
    const best = candidates[0];
    if (!best) continue;
    if (candidates.some((candidate) => candidate.cost === best.cost && candidate.size === best.size && candidate.name !== best.name)) continue;
    terms.push(best.kind);
    if (key(best.name) !== best.key || best.kind === 'book') replacements.push(best);
    index += best.size - 1;
  }
  return { question: rewrite(source, replacements), terms };
}

function teamAliases(games) {
  const directory = Object.entries(TEAM_LISTS).flatMap(([sport, rows]) => rows.map((row) => {
    const [city, nickname, code, extra = ''] = row.split('|');
    return { name: [city, nickname].filter(Boolean).join(' '), sport, city, nickname, code, extra: extra.split(','), live: [] };
  }));
  for (const game of games) {
    if (!game?.sport) continue;
    for (const team of [game.away, game.home]) {
      if (!team?.name) continue;
      const liveName = key(team.name);
      const entry = directory.find(({ sport, name, extra }) =>
        sport === game.sport && [name, ...extra].some((alias) => key(alias) === liveName));
      if (entry) {
        entry.live.push(team);
      } else {
        const nickname = team.shortName && key(team.shortName) !== liveName ? team.shortName : '';
        directory.push({ name: team.name, sport: game.sport, nickname, extra: [], live: [team] });
      }
    }
  }
  return directory.flatMap((entry) => {
    const team = { name: entry.live[0]?.name ?? entry.name, sport: entry.sport };
    const aliases = [
      { alias: entry.name, kind: 'full' }, ...entry.live.map(({ name }) => ({ alias: name, kind: 'full' })),
      { alias: entry.city, kind: 'city' }, { alias: entry.nickname, kind: 'nickname' },
      { alias: entry.code, kind: 'code' },
      ...entry.extra.map((alias) => ({ alias, kind: 'nickname' })),
      ...entry.live.flatMap(({ shortName, code }) => [
        { alias: shortName, kind: 'nickname' }, { alias: code, kind: 'code' },
      ]),
    ];
    return aliases.flatMap(({ alias, kind }) => key(alias) ? [{ alias: key(alias), kind, team }] : []);
  });
}

function nearbySportsTerm(words, index, size) {
  const context = [
    ...words.slice(Math.max(0, index - 2), index),
    ...words.slice(index + size, index + size + 3),
  ].map((word) => word.key).join(' ');
  return /\b(?:moneyline|odds|spread|total|props|vs|versus|at|against|playing|wins?|covers?|over|under)\b/.test(context);
}

function findTeams(source, games, explicitSports, intent) {
  const words = tokens(source);
  const aliases = teamAliases(games).filter(({ team }) => !explicitSports.length || explicitSports.includes(team.sport));
  const replacements = [];
  const teams = new Map();
  const ambiguity = new Set();
  for (let index = 0; index < words.length; index += 1) {
    const candidates = spans(source, words, index, 6).flatMap((span) => {
      const contextual = nearbySportsTerm(words, index, span.size);
      return aliases.flatMap((entry) => {
        const exact = span.key === entry.alias;
        const common = COMMON_ENTITY_WORDS.has(entry.alias);
        if (entry.kind === 'code') {
          if (!exact || span.text !== span.text.toUpperCase() || (!contextual && !explicitSports.length)) return [];
        }
        if (entry.kind === 'city' && (!exact || (!intent && !contextual && !explicitSports.length))) return [];
        if (common && !(contextual && intent) && !explicitSports.length) return [];
        if (!exact && (common || (!intent && !contextual && !explicitSports.length))) return [];
        const cost = exact ? 0 : fuzzyCost(span.key, entry.alias, contextual || explicitSports.length > 0);
        if (!Number.isFinite(cost)) return [];
        const rank = entry.kind === 'full' ? 2 : entry.kind === 'nickname' ? 1 : 0;
        return [{ ...span, ...entry, cost, rank }];
      });
    }).sort((first, second) => first.cost - second.cost || second.size - first.size || second.rank - first.rank);
    const best = candidates[0];
    if (!best) continue;
    const bestCandidates = candidates.filter((candidate) =>
      candidate.cost === best.cost && candidate.size === best.size && candidate.rank === best.rank);
    const distinct = new Map(bestCandidates.map(({ team }) => [`${team.sport}|${key(team.name)}`, team]));
    if (distinct.size > 1) {
      for (const { name, sport } of distinct.values()) ambiguity.add(`${name} (${sport.toUpperCase()})`);
    } else {
      const [id, team] = distinct.entries().next().value;
      teams.set(id, team);
      if (key(team.name) !== best.key) replacements.push({ ...best, name: team.name });
    }
    index += best.size - 1;
  }
  return { question: rewrite(source, replacements), teams: [...teams.values()], ambiguity: ambiguity.size ? [...ambiguity] : null };
}

export function interpretResearch(question, { games = [], books = [] } = {}) {
  const raw = String(question ?? '');
  const original = raw.replace(/\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten)[\s-]+man\b(?:[\s-]+parlay\b)?/gi, '$1-leg parlay');
  const parlayShorthand = original !== raw;
  const termMatches = findTermMatches(original, books);
  const query = key(termMatches.question);
  const explicitSports = sportKeys(query);
  const intent = termMatches.terms.length > 0 || /\b(?:odds|price|prices|sportsbook|bet|bets|picks|fixture|matchup|playing|game|games|win|winner|vs|versus|against)\b/.test(query);
  let entities = findTeams(termMatches.question, games, explicitSports, intent);
  const matchup = /\b(?:vs|versus|against)\b/.test(query);
  if (!explicitSports.length && matchup) {
    const candidateSports = new Set([
      ...entities.teams.map(({ sport }) => sport),
      ...(entities.ambiguity ?? []).map(label => label.match(/\(([A-Z0-9]+)\)$/)?.[1].toLowerCase()).filter(Boolean),
    ]);
    const compatible = [...candidateSports].map(sport => findTeams(termMatches.question, games, [sport], intent))
      .filter(result => !result.ambiguity && result.teams.length === 2);
    const onBoard = compatible.filter(result => games.some(game => result.teams.every(team =>
      team.sport === game.sport && [game.away, game.home].some(side => key(side?.name) === key(team.name)))));
    if (onBoard.length === 1) [entities] = onBoard;
    else if (compatible.length === 1) [entities] = compatible;
  }
  const sports = [...new Set([...explicitSports, ...entities.teams.map(({ sport }) => sport)])];
  const teamOnly = !entities.ambiguity && entities.teams.length === 1
    && key(entities.question) === key(entities.teams[0].name)
    && !/[+-]\s*\d/.test(raw);
  return { ...entities, sports, teamOnly, parlayShorthand };
}

export function contextualResearchQuestion(question, previousAnswer) {
  const game = previousAnswer?.matchup;
  const team = previousAnswer?.clarifyTeam || previousAnswer?.matchupTeam
    || (game ? `${game.away.name} vs ${game.home.name}` : '');
  const match = String(question).trim().match(/^(?:show me |check (?:the )?)?(money ?line|ml|spread|(?:game )?total|over\/under|matchup(?: breakdown)?|breakdown)[.!?]*$/i);
  if (!team || !match) return question;
  const market = match[1].toLowerCase();
  return /^(matchup|breakdown)/.test(market) ? `Break down ${team}'s matchup` : `${team} ${market === 'over/under' ? 'game total' : market}`;
}
