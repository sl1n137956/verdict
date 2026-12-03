/** Matchup Research copy. Sports, team, and player facts only — never book shopping or vig math. */

import { SPORT, sportOf } from './model/factors.js';

const BANNED = /posted a better price|sportsbooks? quote every outcome|after margin is removed|market estimates reflect sportsbook prices|best available price|no-vig market estimate|comparable sportsbooks/i;
const SCORE_UNIT = {
  nba: 'points', wnba: 'points', ncaab: 'points', nfl: 'points', ncaaf: 'points',
  nhl: 'goals', mlb: 'runs', soccer: 'goals',
};

const text = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
const keyOf = (value) => text(value).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const pct = (value) => `${(value * 100).toFixed(1)}%`;
const one = (value) => (Math.round(value * 10) / 10).toFixed(1);
const amount = (value) => {
  const rounded = Math.round(value * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : String(rounded);
};
const roundElo = (value) => String(Math.round(value));

function keep(lines) {
  const seen = new Set();
  const kept = [];
  for (const line of lines) {
    const sentence = text(line);
    if (!sentence || BANNED.test(sentence) || seen.has(sentence)) continue;
    seen.add(sentence);
    kept.push(sentence);
  }
  return kept;
}

function sameName(left, right) {
  const a = keyOf(left);
  const b = keyOf(right);
  return Boolean(a && b && (a === b || a.includes(b) || b.includes(a)));
}

function wl(summary) {
  const match = String(summary || '').match(/(\d+)\s*[-–]\s*(\d+)/);
  if (!match) return null;
  const wins = Number(match[1]);
  const losses = Number(match[2]);
  const games = wins + losses;
  if (!games) return null;
  return { wins, losses, games, pct: wins / games, text: text(summary) };
}

function recordSummary(team, label) {
  const listed = team?.records?.find((row) => row?.label === label)?.summary;
  if (listed) return text(listed);
  if (label === 'Overall') return text(team?.record);
  return '';
}

function contextSide(context, side) {
  return context?.teams?.find((team) => (team.requestedSide ?? team.side) === side) ?? null;
}

function recentRows(team) {
  return (team?.recent ?? []).filter((row) => Number.isFinite(row?.scoreFor) && Number.isFinite(row?.scoreAgainst) && ['W', 'L', 'T'].includes(row.result));
}

function formOf(team) {
  const rows = recentRows(team);
  if (!rows.length) return null;
  const wins = rows.filter((row) => row.result === 'W').length;
  const losses = rows.filter((row) => row.result === 'L').length;
  const ties = rows.length - wins - losses;
  const scored = rows.reduce((sum, row) => sum + row.scoreFor, 0) / rows.length;
  const allowed = rows.reduce((sum, row) => sum + row.scoreAgainst, 0) / rows.length;
  let streak = 1;
  for (let index = 1; index < rows.length; index += 1) {
    if (rows[index].result !== rows[0].result) break;
    streak += 1;
  }
  return { rows, wins, losses, ties, scored, allowed, streak, streakResult: rows[0].result };
}

function recordLine(wins, losses, ties) {
  return `${wins}–${losses}${ties ? `–${ties}` : ''}`;
}

function restDays(team, startsAt) {
  const previous = Date.parse(team?.recent?.[0]?.date);
  const start = Date.parse(startsAt);
  if (!Number.isFinite(previous) || !Number.isFinite(start) || start <= previous) return null;
  return (start - previous) / 86_400_000;
}

function injuryParts(note) {
  const pieces = text(note?.title).split(' · ');
  if (pieces.length < 2) return null;
  const status = pieces.at(-1);
  const player = pieces.slice(0, -1).join(' · ');
  if (!player || !status) return null;
  return { player, status, team: note.team || '', detail: note.detail || '' };
}

function injuryRank(status) {
  const value = status.toLowerCase();
  if (/\bout\b|suspended/.test(value)) return 'out';
  if (/doubtful/.test(value)) return 'doubtful';
  if (/questionable|day-to-day|day to day|\bgtd\b/.test(value)) return 'questionable';
  return '';
}

function names(rows, limit = 3) {
  return rows.slice(0, limit).map((row) => row.detail ? `${row.player} (${row.status}, ${row.detail})` : `${row.player} (${row.status})`);
}

function sideName(game, side) {
  if (side === 'home') return game?.home?.name || 'Home';
  if (side === 'away') return game?.away?.name || 'Away';
  if (side === 'over') return 'Over';
  if (side === 'under') return 'Under';
  if (side === 'draw') return 'Draw';
  return '';
}

function placeOf(side) {
  if (side === 'home') return 'at home';
  if (side === 'away') return 'on the road';
  return '';
}

function lineLabel(value) {
  const line = Number(value);
  if (!Number.isFinite(line)) return '';
  return line > 0 ? `+${line}` : String(line);
}

function estimateKind(type) {
  if (type === 'spread') return 'cover estimate';
  if (type === 'total' || type === 'player-prop') return 'estimate';
  return 'win estimate';
}

function modelChance(entry, side) {
  const posted = entry?.modelChances?.[side];
  if (Number.isFinite(posted)) return posted;
  if (Number.isFinite(entry?.modelProbability) && (entry?.option?.id === side || entry?.side === side)) return entry.modelProbability;
  return null;
}

function homeAdjustment(game) {
  if (!game || game.neutral) return null;
  const sport = sportOf(game.league || game.sport);
  const points = SPORT[sport]?.hadv;
  if (!Number.isFinite(points) || points <= 0) return null;
  const unit = SCORE_UNIT[sport] || 'points';
  const label = game.league || sport?.toUpperCase() || 'this league';
  return { points, unit, label };
}

function scoringSample(teams) {
  const games = new Map();
  for (const team of teams) {
    for (const row of recentRows(team)) {
      if (row.id) games.set(row.id, row.scoreFor + row.scoreAgainst);
    }
  }
  return [...games.values()];
}

function propLog(entry) {
  const rows = Array.isArray(entry?.playerLog) ? entry.playerLog : [];
  return rows.filter((row) => Number.isFinite(row?.value) && row.value >= 0);
}

export function buildMatchupCase(entry, context, { now = Date.now() } = {}) {
  const game = entry?.game;
  const market = entry?.market;
  const option = entry?.option;
  const away = game?.away?.name;
  const home = game?.home?.name;
  if (!away || !home || !option?.id) return { lead: '', factors: [], risks: [], chances: null, chanceSource: '' };

  const type = market?.type || (entry.mk === 'ml' ? 'moneyline' : entry.mk) || '';
  const side = option.id;
  const factors = [];
  const risks = [];
  const backed = sideName(game, side) || option.label || '';
  const opponentSide = side === 'home' ? 'away' : side === 'away' ? 'home' : '';
  const opponent = opponentSide ? sideName(game, opponentSide) : '';
  const place = placeOf(side);
  const ownContext = contextSide(context, side);
  const oppContext = opponentSide ? contextSide(context, opponentSide) : null;
  const ownGame = opponentSide ? game[side] : null;
  const oppGame = opponentSide ? game[opponentSide] : null;
  const ownTeam = ownContext || ownGame;
  const oppTeam = oppContext || oppGame;
  const venue = text(context?.event?.venue);

  if (type === 'player-prop') {
    return propCase(entry, context, { now });
  }

  if (type === 'total') {
    const line = Number(option.line ?? market?.line);
    const label = Number.isFinite(line) ? `${backed} ${line}` : backed;
    factors.push(`${label} in ${away} at ${home}.`);
  } else if (type === 'spread') {
    const line = lineLabel(option.line ?? (side === 'home' ? -(market?.line) : market?.line));
    const who = backed || option.label;
    factors.push(`${who}${line ? ` ${line}` : ''} are ${place || 'in this matchup'} against ${opponent}.`);
  } else if (place && opponent) {
    factors.push(`${backed} are ${place} against ${opponent}${venue && side === 'home' ? ` at ${venue}` : ''}.`);
  } else {
    factors.push(`${option.label || `${away} at ${home}`} in ${away} at ${home}.`);
  }

  const chance = modelChance(entry, side);
  if (Number.isFinite(chance)) {
    const subject = type === 'total' ? (backed || option.label) : (backed || opponent || 'This side');
    factors.push(`The games model ${estimateKind(type)} for ${subject} is ${pct(chance)}.`);
    if (chance >= 0.45 && chance <= 0.55) {
      risks.push(`The games model ${estimateKind(type)} is ${pct(chance)}, close enough that one swing changes the result.`);
    }
  } else if (type === 'moneyline' && Number.isFinite(context?.prediction?.[side])) {
    factors.push(`ESPN's matchup projection gives ${backed} a ${pct(context.prediction[side])} win chance.`);
    const espn = context.prediction[side];
    if (espn >= 0.45 && espn <= 0.55) risks.push(`ESPN's win projection is ${pct(espn)}, a toss-up range.`);
  }

  const elo = entry?.elo;
  if (elo && Number.isFinite(elo.homeElo) && Number.isFinite(elo.awayElo) && opponentSide) {
    const ownElo = side === 'home' ? elo.homeElo : elo.awayElo;
    const oppElo = side === 'home' ? elo.awayElo : elo.homeElo;
    const gap = ownElo - oppElo;
    const ahead = gap === 0 ? 'The ratings are level' : `${gap > 0 ? backed : opponent} lead by ${roundElo(Math.abs(gap))} Elo`;
    const court = !elo.neutral && Number.isFinite(elo.homeCourt) && elo.homeCourt > 0
      ? ` The model adds ${roundElo(elo.homeCourt)} Elo points for home court.`
      : elo.neutral ? ' This site is neutral, so the model does not add home court.' : '';
    const adjustment = homeAdjustment(game);
    const scoring = adjustment ? ` It also uses a ${amount(adjustment.points)} ${adjustment.unit.replace(/s$/, '')} home scoring adjustment in the ${adjustment.label}.` : '';
    factors.push(`Elo rates ${game.home.name} at ${roundElo(elo.homeElo)} and ${game.away.name} at ${roundElo(elo.awayElo)}. ${ahead}.${court}${scoring}`);
  } else {
    const adjustment = homeAdjustment(game);
    if (adjustment && opponentSide) {
      factors.push(`The games model gives ${game.home.name} a ${amount(adjustment.points)} ${adjustment.unit.replace(/s$/, '')} home scoring adjustment in the ${adjustment.label}.`);
    }
  }

  const ownOverall = wl(recordSummary(ownTeam, 'Overall'));
  const oppOverall = wl(recordSummary(oppTeam, 'Overall'));
  const ownSplitLabel = side === 'home' ? 'Home' : side === 'away' ? 'Away' : '';
  const oppSplitLabel = opponentSide === 'home' ? 'Home' : opponentSide === 'away' ? 'Away' : '';
  const ownSplit = ownSplitLabel ? wl(recordSummary(ownTeam, ownSplitLabel)) : null;
  const oppSplit = oppSplitLabel ? wl(recordSummary(oppTeam, oppSplitLabel)) : null;
  if (ownOverall || ownSplit) {
    const bits = [];
    if (ownOverall) bits.push(`${ownOverall.text} overall`);
    if (ownSplit) bits.push(`${ownSplit.text} ${side === 'home' ? 'at home' : 'on the road'}`);
    factors.push(`${backed} are ${bits.join(' and ')}.`);
  }
  if (oppOverall && ownOverall && oppOverall.pct >= 0.6 && oppOverall.games >= 8 && oppOverall.pct > ownOverall.pct) {
    risks.push(`${opponent} is ${oppOverall.text} overall, a stronger record than ${backed}.`);
  } else if (oppOverall && oppOverall.pct >= 0.65 && oppOverall.games >= 8) {
    risks.push(`${opponent} is ${oppOverall.text} overall.`);
  }

  const ownForm = formOf(ownTeam);
  const oppForm = formOf(oppTeam);
  if (ownForm) {
    const streak = ownForm.streak >= 2
      ? ` ${backed} have ${ownForm.streakResult === 'W' ? 'won' : ownForm.streakResult === 'L' ? 'lost' : 'tied'} ${ownForm.streak} in a row.`
      : '';
    factors.push(`${backed} are ${recordLine(ownForm.wins, ownForm.losses, ownForm.ties)} over the last ${ownForm.rows.length}, averaging ${one(ownForm.scored)} scored and ${one(ownForm.allowed)} allowed.${streak}`);
  }
  if (ownForm && oppForm && type !== 'total') {
    const edge = (ownForm.scored - ownForm.allowed) - (oppForm.scored - oppForm.allowed);
    const unit = SCORE_UNIT[sportOf(game.league || game.sport)] || 'points';
    if (Math.abs(edge) >= 0.5) {
      factors.push(`Recent scoring and defense give ${edge > 0 ? backed : opponent} a ${one(Math.abs(edge))} ${unit.replace(/s$/, '')} net edge.`);
    }
  }
  if (oppForm && oppForm.wins > oppForm.losses && oppForm.rows.length >= 3) {
    risks.push(`${opponent} have won ${oppForm.wins} of their last ${oppForm.rows.length} and averaged ${one(oppForm.scored)} scored.`);
  }
  if (side === 'away') {
    const homeMark = oppSplit ? ` ${opponent} are ${oppSplit.text} at home.` : '';
    risks.push(`This is a road game for ${backed}.${homeMark}`);
  }

  if (type === 'total') {
    const line = Number(option.line ?? market?.line);
    const scores = scoringSample([ownTeam, oppTeam].filter(Boolean));
    if (Number.isFinite(line) && scores.length) {
      const overs = scores.filter((score) => score > line).length;
      const unders = scores.filter((score) => score < line).length;
      const average = scores.reduce((sum, score) => sum + score, 0) / scores.length;
      const sentence = `${scores.length} distinct recent games on these teams averaged ${one(average)} combined points, with ${overs} over and ${unders} under ${line}.`;
      if ((side === 'over' && overs >= unders) || (side === 'under' && unders >= overs)) factors.push(sentence);
      else risks.push(sentence);
    }
  }

  const ownRest = restDays(ownTeam, game.startsAt);
  const oppRest = restDays(oppTeam, game.startsAt);
  if (ownRest != null && oppRest != null) {
    const ownShort = ownRest < 1.6;
    const oppShort = oppRest < 1.6;
    if (ownShort && !oppShort) risks.push(`${backed} played within the last day. ${opponent} did not.`);
    else if (oppShort && !ownShort) factors.push(`${opponent} played within the last day. ${backed} has had longer rest.`);
  }

  const injuries = (context?.notes ?? []).filter((note) => note?.type === 'injury').map(injuryParts).filter(Boolean);
  const ownInjuries = injuries.filter((row) => sameName(row.team, backed));
  const oppInjuries = injuries.filter((row) => sameName(row.team, opponent));
  const ownAbsent = ownInjuries.filter((row) => injuryRank(row.status));
  const oppAbsent = oppInjuries.filter((row) => injuryRank(row.status) === 'out' || injuryRank(row.status) === 'doubtful');
  if (oppAbsent.length) {
    factors.push(`${opponent} have listed ${names(oppAbsent).join(', ')}.`);
  }
  if (ownAbsent.length) {
    risks.push(`${backed} have listed ${names(ownAbsent).join(', ')}.`);
  }

  const start = Date.parse(game.startsAt);
  const soon = Number.isFinite(start) && start - now < 3 * 60 * 60 * 1000 && start + 60 * 60 * 1000 > now;
  if (context && context.detailsAvailable === false) {
    risks.push(soon
      ? 'ESPN has not published an injury report, and this game is close to tipoff.'
      : 'ESPN has not published an injury report for this matchup.');
  } else if (context === null) {
    risks.push('ESPN matchup details are unavailable. This read stays on the games model, records, and home or road site.');
  }

  const modelChances = entry?.modelChances && Object.values(entry.modelChances).filter(Number.isFinite).length >= 2
    ? entry.modelChances : null;
  const espnChances = type === 'moneyline' && context?.prediction
    && Number.isFinite(context.prediction.home) && Number.isFinite(context.prediction.away)
    ? context.prediction : null;
  const factorsKept = keep(factors).slice(0, 8);
  const risksKept = keep(risks).slice(0, 6);
  return {
    lead: factorsKept.slice(0, 2).join(' '),
    factors: factorsKept,
    risks: risksKept,
    chances: modelChances || espnChances,
    chanceSource: modelChances ? 'Verdict model' : espnChances ? 'ESPN model' : '',
  };
}

function propCase(entry, context, { now }) {
  const game = entry.game;
  const market = entry.market || {};
  const option = entry.option;
  const player = text(market.player) || text(option.label);
  const stat = text(market.stat) || 'prop';
  const line = Number(option.line ?? market.line);
  const sideWord = option.id === 'under' ? 'under' : 'over';
  const away = game.away.name;
  const home = game.home.name;
  const factors = [];
  const risks = [];
  const lineText = Number.isFinite(line) ? `${sideWord} ${line}` : sideWord;
  factors.push(`${player} ${lineText} ${stat} in ${away} at ${home}.`);

  const lineups = (context?.notes ?? []).filter((note) => note?.type === 'lineup' && note.detail);
  const starter = lineups.find((note) => keyOf(note.detail).includes(keyOf(player)));
  let playerTeam = starter?.team || '';
  if (starter) factors.push(`${player} is on the ESPN-listed starters for ${starter.team}.`);

  const injuries = (context?.notes ?? []).filter((note) => note?.type === 'injury').map(injuryParts).filter(Boolean);
  const playerInjury = injuries.find((row) => sameName(row.player, player) || keyOf(row.player).includes(keyOf(player)));
  if (playerInjury && injuryRank(playerInjury.status)) {
    risks.push(`${player} is listed ${playerInjury.status}${playerInjury.detail ? ` (${playerInjury.detail})` : ''}.`);
    if (!playerTeam) playerTeam = playerInjury.team;
  }
  const opponentName = playerTeam && sameName(playerTeam, home) ? away : playerTeam && sameName(playerTeam, away) ? home : '';
  const opponentOut = injuries.filter((row) => opponentName && sameName(row.team, opponentName) && (injuryRank(row.status) === 'out' || injuryRank(row.status) === 'doubtful'));
  if (opponentOut.length) factors.push(`${opponentName} have listed ${names(opponentOut).join(', ')}.`);

  const logs = propLog(entry);
  if (logs.length) {
    const values = logs.map((row) => row.value);
    const average = values.reduce((sum, value) => sum + value, 0) / values.length;
    const minutes = logs.map((row) => row.minutes).filter((value) => Number.isFinite(value) && value > 0);
    const minuteText = minutes.length ? ` in ${one(minutes.reduce((sum, value) => sum + value, 0) / minutes.length)} minutes a game` : '';
    const usage = logs.map((row) => row.usage).filter((value) => Number.isFinite(value));
    const usageText = usage.length ? `, with usage averaging ${one(usage.reduce((sum, value) => sum + value, 0) / usage.length)}` : '';
    factors.push(`Over the last ${logs.length} logged games, ${player} averaged ${one(average)} ${stat}${minuteText}${usageText}.`);
    if (Number.isFinite(line)) {
      const clears = values.filter((value) => sideWord === 'over' ? value > line : value < line).length;
      const sentence = `${clears} of those ${logs.length} games finished ${sideWord} ${line}.`;
      if (clears >= logs.length / 2) factors.push(sentence);
      else risks.push(sentence);
    }
  } else {
    risks.push('A verified minute and game log is not attached to this prop, so the read stays on role, opponent, and the injury report.');
  }

  if (opponentName) {
    const defense = contextSide(context, sameName(opponentName, home) ? 'home' : 'away');
    const form = formOf(defense);
    if (form && /\bpoints?\b/i.test(stat)) {
      factors.push(`${opponentName} allowed ${one(form.allowed)} points a game over its last ${form.rows.length}.`);
    } else if (form && /\bgoals?\b/i.test(stat)) {
      factors.push(`${opponentName} allowed ${one(form.allowed)} goals a game over its last ${form.rows.length}.`);
    }
  }

  const chance = modelChance(entry, option.id);
  if (Number.isFinite(chance)) factors.push(`The props model estimate for ${player} ${lineText} is ${pct(chance)}.`);
  if (chance >= 0.45 && chance <= 0.55) risks.push(`That estimate is ${pct(chance)}, close to a coin flip for this prop.`);

  const start = Date.parse(game.startsAt);
  const soon = Number.isFinite(start) && start - now < 3 * 60 * 60 * 1000 && start + 60 * 60 * 1000 > now;
  if (context && context.detailsAvailable === false) {
    risks.push(soon
      ? 'ESPN has not published an injury or lineup report, and this game is close to tipoff.'
      : 'ESPN has not published an injury or lineup report for this prop.');
  } else if (context === null) {
    risks.push('ESPN player and lineup details are unavailable. This read stays on the posted prop and any model estimate already attached.');
  }

  const factorsKept = keep(factors).slice(0, 8);
  return {
    lead: factorsKept.slice(0, 2).join(' '),
    factors: factorsKept,
    risks: keep(risks).slice(0, 5),
    chances: null,
    chanceSource: '',
  };
}

export function describeMatchup(entry, context) {
  return buildMatchupCase(entry, context).lead;
}
