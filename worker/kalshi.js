const SERIES = {
  nba: 'KXNBAGAME', nfl: 'KXNFLGAME', mlb: 'KXMLBGAME', nhl: 'KXNHLGAME',
  ncaab: 'KXNCAAMBGAME', ncaaf: 'KXNCAAFGAME', wnba: 'KXWNBAGAME',
};

export async function fetchKalshi(sport, { signal } = {}) {
  const series = sport === 'all' ? Object.entries(SERIES) : Object.entries(SERIES).filter(([key]) => key === sport);
  const fetchedAt = new Date().toISOString();
  const snapshots = await Promise.allSettled(series.map(async ([key, ticker]) => {
    const url = new URL('https://api.elections.kalshi.com/trade-api/v2/events');
    url.search = new URLSearchParams({ series_ticker: ticker, status: 'open', with_nested_markets: 'true', limit: '100' });
    const response = await fetch(url, { signal });
    if (!response.ok) throw new Error(`Kalshi HTTP ${response.status}`);
    const { events } = await response.json();
    return events.flatMap(event => {
      const teams = String(event.title || '').split(/\s+(?:vs\.?|at)\s+/i);
      if (teams.length !== 2) return [];
      const outcomes = (event.markets || []).flatMap(market => {
        const ask = Number(market.yes_ask_dollars);
        const label = market.yes_sub_title;
        return market.status === 'active' && typeof label === 'string' && label && ask > 0 && ask < 1 ? [{ label, ask }] : [];
      });
      const dateCode = event.event_ticker?.split('-')[1]?.match(/^\d{2}[A-Z]{3}\d{2}/)?.[0];
      return outcomes.length && dateCode ? [{
        id: event.event_ticker, source: 'Kalshi', sport: key, type: 'moneyline',
        label: event.title, teams, outcomes, dateCode, fetchedAt,
      }] : [];
    });
  }));
  return {
    markets: snapshots.flatMap(result => result.status === 'fulfilled' ? result.value : []),
    fetchedAt, partial: snapshots.some(result => result.status === 'rejected'),
  };
}
