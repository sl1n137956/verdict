import { formatOdds } from './engine.js';
import { getMarketRequest, predictionAnswer, predictionSourcesInQuestion } from './prediction-research.js';

const easternDate = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', year: '2-digit', month: 'short', day: '2-digit',
});
const teamKey = name => String(name || '').toLowerCase().replace(/[^a-z0-9 ]/g, '').trim();
function venueTeamMatches(left, right) {
  const a = teamKey(left);
  const b = teamKey(right);
  return a === b || (Math.min(a.length, b.length) >= 3
    && (a.startsWith(b + ' ') || b.startsWith(a + ' ') || a.endsWith(' ' + b) || b.endsWith(' ' + a)));
}

function alignKalshi(row, games) {
  const matches = games.filter(game => {
    if (game.sport !== row.sport || !Number.isFinite(Date.parse(game.startsAt))) return false;
    const parts = Object.fromEntries(easternDate.formatToParts(new Date(game.startsAt)).map(part => [part.type, part.value]));
    return row.dateCode === (parts.year + parts.month + parts.day).toUpperCase()
      && row.teams.every(team => [game.away, game.home].filter(side => venueTeamMatches(team, side.name)).length === 1)
      && [game.away, game.home].every(side => row.teams.some(team => venueTeamMatches(team, side.name)));
  });
  if (matches.length !== 1) return row;
  const [game] = matches;
  const teams = [game.away.name, game.home.name];
  return { ...row, teams, startsAt: game.startsAt, inPlay: game.inPlay, label: teams.join(' vs '),
    outcomes: row.outcomes.map(outcome => ({
      ...outcome, label: teams.find(team => venueTeamMatches(outcome.label, team)) || outcome.label,
    })) };
}

export async function answerVenueQuotes(question, { interpretation, games, fetcher = fetch }) {
  const named = predictionSourcesInQuestion(question);
  const compare = /\bdraft\s*kings\b/i.test(question);
  const venues = named.length ? named : ['Kalshi', 'Polymarket'];
  const { teams, sports } = interpretation;
  const sport = sports.length === 1 ? sports[0] : 'all';
  const snapshots = await Promise.all(venues.filter(venue => venue !== 'Polymarket US').map(async venue => {
    const params = new URLSearchParams({ sport, provider: venue.toLowerCase() });
    if (venue === 'Polymarket') for (const team of teams.slice(0, 2)) params.append('team', team.name);
    try {
      const response = await fetcher(`/api/predictions?${params}`, { signal: AbortSignal.timeout(11_000) });
      const snapshot = response.ok ? await response.json() : null;
      return (snapshot?.markets || []).map(row => venue === 'Kalshi' ? alignKalshi(row, games) : row);
    } catch {
      return [];
    }
  }));
  const exchangeQuestion = compare ? question.replace(/\bdraft\s*kings\b/gi, '') : question;
  const exchange = predictionAnswer(exchangeQuestion, {
    interpretation: { ...interpretation, question: exchangeQuestion }, markets: snapshots.flat(), only: true,
  });
  const wanted = getMarketRequest(question);
  const points = [...(exchange?.points || [])];
  if (compare) {
    const draftKings = games.filter(game => teams.length && teams.every(team =>
      (!team.sport || team.sport === game.sport) && [game.away.name, game.home.name].some(name => venueTeamMatches(name, team.name))))
      .slice(0, 3).flatMap(game => (game.markets || []).filter(market => market.type === wanted.type).flatMap(market => {
        const prices = market.options.flatMap(option => {
          if (wanted.type === 'spread' && wanted.line !== null && (wanted.sign
            ? option.line !== wanted.line : Math.abs(option.line) !== wanted.line)) return [];
          if (wanted.type === 'total' && ((wanted.line !== null && Number(market.line) !== wanted.line)
            || (wanted.side && wanted.side !== option.id))) return [];
          const price = option.odds?.draftkings ?? option.odds?.dk;
          return Number.isFinite(price) ? [`${option.label} ${formatOdds(price)}`] : [];
        });
        return prices.length ? [`DraftKings · ${game.away.name} vs ${game.home.name} · ${prices.join(', ')}`] : [];
      }));
    points.push(...draftKings.slice(0, 6));
    if (!draftKings.length) points.push('DraftKings · No matching posted price found.');
  }
  if (!exchange) points.push('No matching exchange quote was available.');
  else for (const venue of venues) {
    if (!exchange.points.some(point => point.startsWith(`${venue} ·`))) points.push(`${venue} · No matching posted price found.`);
  }
  return { ...exchange, title: compare ? 'Price comparison' : 'Prediction market prices',
    summary: compare ? 'DraftKings uses American odds. Exchange quotes are buy prices in cents per $1 contract before fees.' : exchange?.summary,
    points, related: [], venueQuote: true };
}
