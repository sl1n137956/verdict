import { readFile, writeFile } from 'node:fs/promises';
import { attachEspnScoreboard } from '../dist/espn-board.js';
import { normalizeOddsBoard } from '../dist/live-odds.js';
import { loadNbaModelResults, loadNflModelResults, loadModelScoreboardResults, sameScheduledMatchup, sameScheduledTeams } from '../dist/matchup-context.js';
import { createModelLearning as createVerdict } from '../dist/model/store.js';
import { americanToDecimal, impliedProbability, isPlayableOdds } from '../dist/engine.js';

const [mode, output, ...inputs] = process.argv.slice(2);
if (!['backtest', 'forward', 'settle'].includes(mode) || !output) {
  throw new Error('Usage: node scripts/compare-models.mjs backtest|forward|settle ledger.json [odds snapshots]');
}
const sports = { nba: { results: loadNbaModelResults, advantage: 65, rate: 22 }, nfl: { results: loadNflModelResults, advantage: 48, rate: 24 } };
const originalFetch = globalThis.fetch;
globalThis.fetch = (url, opts) => typeof url === 'string' && /^\/models\/[a-z_0-9]+\.json$/.test(url)
  ? readFile(new URL('../dist/' + url.slice(1), import.meta.url)).then(bytes => new Response(bytes))
  : originalFetch(url, opts);
const day = new Intl.DateTimeFormat('en-CA', {timeZone:'America/New_York', year:'numeric',month:'2-digit',day:'2-digit'});
const probability = (home, away, advantage) => 1 / (1 + 10 ** ((away - home - advantage) / 400));

function earlierElo(history, slate, now, config) {
  const ratings = new Map();
  const get = id => ratings.get(id) ?? {rating:1500, played:0};
  const past = [...new Map(history.filter(game => day.format(new Date(game.startsAt)) < day.format(new Date(now)))
    .map(game => [game.id, game])).values()].sort((a,b)=>a.startsAt.localeCompare(b.startsAt));
  for (const games of Map.groupBy(past, game => day.format(new Date(game.startsAt))).values()) {
    const updates = new Map();
    for (const game of games) {
      const chance = probability(get(game.home.id).rating,get(game.away.id).rating,config.advantage);
      const change = config.rate * (Number(game.winner === 'home') - chance);
      for (const [id, delta] of [[game.home.id,change],[game.away.id,-change]]) {
        const update = updates.get(id) ?? {rating:0,played:0};
        update.rating += delta; update.played++; updates.set(id,update);
      }
    }
    for (const [id, update] of updates) ratings.set(id, {rating:get(id).rating+update.rating,played:get(id).played+update.played});
  }
  const teams = [...new Map(past.flatMap(game=>[game.home,game.away]).map(team=>[team.id,team])).values()];
  return slate.flatMap(game => {
    const rating = side => get(teams.find(team => sameScheduledTeams(game[side],team,game.sport))?.id);
    const home = rating('home'), away = rating('away');
    if (home.played < 3 || away.played < 3) return [];
    const chance = probability(home.rating, away.rating, config.advantage);
    return game.markets.flatMap(({options}) => options.flatMap(option => {
      const odds = option.odds.draftkings;
      const margin = (option.id==='home' ? chance : 1-chance)*americanToDecimal(odds)-1;
      return [{gameId:game.id,side:option.id,odds,margin, probability: (option.id==='home' ? chance : 1-chance), decision:isPlayableOdds(odds) && margin > 0 ? 'Bet' : 'Pass'}];
    }));
  }).sort((a,b)=>b.margin-a.margin);
}

function pinnacleChance(market, side, books) {
  const pinnacle = books.find(book => book.id === 'pinnacle' || /^pinnacle$/i.test(book.name));
  if (!pinnacle || market.options.length !== 2) return null;
  const values = market.options.map(option => impliedProbability(option.odds?.[pinnacle.id]));
  const index = market.options.findIndex(option=>option.id===side);
  return index >= 0 && values.every(Number.isFinite) ? values[index] / (values[0] + values[1]) : null;
}

async function compare(payload, loadHistory, now) {
  const board = normalizeOddsBoard(payload);
  const games = board.games.filter(game => !game.inPlay && Date.parse(game.startsAt) > now
    && day.format(new Date(game.startsAt)) === day.format(new Date(now)))
    .map(game=>({...game,markets:game.markets.filter(market=>market.type==='moneyline'&& market.options.length===2 &&
      market.options.every(option=>Number.isFinite(americanToDecimal(option.odds.draftkings))))}))
    .filter(game=>game.markets.length);
  if (!games.length) return {sport:board.sport, quoted:0, picks:[]};
  const cache = new Map();
  const model = createVerdict({sport:board.sport,fetchResults:async()=>[],clock:()=>now,
    storage:{getItem:k=>cache.get(k),setItem:(k,v)=>cache.set(k,v)}});
  const current = (await model.recordSlate({games,books:board.books})).evaluations;
  const old = earlierElo(await loadHistory(),games,now,sports[board.sport]);
  const picks = [];
  for (const game of games) {
    const offered = new Map(game.markets.flatMap(market => market.options.map(option => [option.id, option.odds.draftkings])));
    for (const [side, odds] of offered) {
      const earlier = old.find(row => row.gameId === game.id && row.side === side);
      const verdict = current.find(row => row.gameId === game.id && row.side === side);
      const verdictDecision = verdict?.verdict === 'good' && isPlayableOdds(odds)
        ? 'Bet' : verdict?.verdict === 'watch' ? 'Watch' : verdict?.verdict === 'avoid' ? 'Avoid' : 'Pass';
      for (const [modelName, decision, reason, probability, modelVersion] of [
        ['Earlier Elo', earlier?.decision ?? 'Unavailable', earlier ? '' : 'Insufficient team history', earlier?.probability, 'elo-original'],
        ['Current Verdict', verdictDecision, verdict?.reason ?? 'No qualifying recommendation for this side', verdict?.probability, process.env.GITHUB_SHA || 'verdict-v226'],
      ]) {
        picks.push({model:modelName,modelVersion,decision,reason,probability,side,odds,sport:game.sport,home:game.home.name,away:game.away.name,
          startsAt:game.startsAt,gameId:game.id,recordedAt:board.fetchedAt,
          pinnacle: pinnacleChance(game.markets[0],side,board.books), stars: modelName === 'Current Verdict' ? verdict?.stars : undefined});
      }
    }
  }
  return {sport:board.sport,quoted:games.length,picks};
}

async function finish(rows) {
  for (const sport of new Set(rows.filter(row=>!row.result).map(row=>row.sport))) {
    const finals=await loadModelScoreboardResults(sport).catch(error => {
      console.warn(sport + ' results unavailable: ' + error.message);
      return [];
    });
    for (const row of rows.filter(row=>row.sport===sport&&!row.result)) {
      const matches=finals.filter(game=>sameScheduledMatchup(game,row));
      const game=matches.length===1 ? matches[0] : null;
      if (!game) continue;
      if (game.winner) row.result=sameScheduledTeams(game[game.winner],row[row.side],sport)?'Won':'Lost';
      else if (Number.isFinite(game.scores?.home)&&game.scores.home===game.scores.away) row.result='Push';
      if (row.result) row.settledAt = new Date().toISOString();
    }
  }
}
let ledger = JSON.parse(await readFile(output,'utf8').catch(error=>error.code==='ENOENT' ? '{"runs":[]}' : Promise.reject(error)));
if (mode !== 'settle') {
  const payloads = mode==='backtest' || inputs.length
    ? await Promise.all(inputs.map(async path=>JSON.parse(await readFile(path,'utf8'))))
    : await Promise.all(Object.keys(sports).map(async sport=>{
      const response=await fetch('https://oddslink.app/v1/public/board/'+sport,{signal:AbortSignal.timeout(15_000)});
      if(!response.ok) throw new Error(sport+' odds HTTP '+response.status);
      const payload = await response.json();
      return attachEspnScoreboard(payload, sport);
    }));
  for (const payload of payloads.filter(Boolean)) {
    const config=sports[payload.sport_key];
    if(!config) continue;
    const now=Date.parse(payload.generated_at);
    if (!Number.isFinite(now) || mode==='forward' && (now>Date.now() || !inputs.length && Date.now()-now>10*60_000)) throw new Error('Snapshot timestamp is missing or stale.');
    const key=[mode,payload.sport_key,day.format(new Date(now))].join('|');
    const previous = ledger.runs.filter(run => run.key === key);
    if (mode === 'backtest' && previous.length) continue;
    const comparison=await compare(payload,async () => {
      try { return await config.results(now); }
      catch { return config.results(now); }
    },now);
    const identity = pick => [pick.model, pick.sport, pick.startsAt, pick.home, pick.away, pick.side].join('|');
    const latest = new Map(comparison.picks.map(pick => [identity(pick), pick]));
    if (mode === 'forward') {
      for (const pick of previous.flatMap(run => run.picks)) {
        const quote = latest.get(identity(pick));
        const minutes = (Date.parse(pick.startsAt) - now) / 60_000;
        if (!quote || minutes <= 0 || minutes > 90 || now <= Date.parse(pick.recordedAt) || now <= (Date.parse(pick.closingAt) || 0)) continue;
        pick.closingOdds = quote.odds;
        pick.closingAt = payload.generated_at;
      }
    }
    const captured = new Set(previous.flatMap(run => run.picks.map(identity)));
    comparison.picks = comparison.picks.filter(pick => !captured.has(identity(pick)));
    if (!previous.length || comparison.picks.length) {
      ledger.runs.push({key,mode,time:payload.generated_at,...comparison});
    }
    await writeFile(output,JSON.stringify(ledger,null,2)+'\n');
  }
}
await finish(ledger.runs.flatMap(run=>run.picks));
await writeFile(output,JSON.stringify(ledger,null,2)+'\n');
for(const kind of ['backtest','forward']) for(const model of ['Earlier Elo','Current Verdict']){
  const runs=ledger.runs.filter(run=>run.mode===kind);
  const picks=runs.flatMap(run=>run.picks.filter(pick=>pick.model===model));
  const bets=picks.filter(pick=>pick.decision==='Bet' || pick.decision===undefined);
  const settled=bets.filter(pick=>pick.result);
  const pnl=settled.reduce((sum,pick)=>sum+(pick.result==='Won'?americanToDecimal(pick.odds)-1:pick.result==='Lost'?-1:0),0);
  console.log(JSON.stringify({kind,model,quoted:new Set(picks.map(pick=>[pick.sport,pick.startsAt,pick.home,pick.away].join("|"))).size,decisions:picks.length,bets:bets.length,wins:settled.filter(pick=>pick.result==='Won').length,losses:settled.filter(pick=>pick.result==='Lost').length,settled:settled.length,units:settled.length?pnl:null,roi:settled.length?pnl/settled.length:null}));
}
