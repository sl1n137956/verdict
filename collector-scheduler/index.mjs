const workflow = 'https://api.github.com/repos/sl1n137956/verdict/actions/workflows/record-model-comparison.yml';
// At :00 and :30, unless a run started in the last 25 minutes. The GitHub cron at :17 and :47 normally covers both slots;
// this only fills in when GitHub drops or fails a cron run, which keeps Actions minutes near 48 runs a day.
const recentWindow = 25 * 60 * 1000;

export default {
  async scheduled(event, env) {
    if (!env.GITHUB_COLLECTOR_TOKEN) throw new Error('Missing collector token.');
    const headers = {
      authorization: 'Bearer ' + env.GITHUB_COLLECTOR_TOKEN,
      accept: 'application/vnd.github+json',
      'user-agent': 'Verdict-Collector-Scheduler',
      'x-github-api-version': '2022-11-28',
    };
    const since = new Date(event.scheduledTime - recentWindow).toISOString();
    const query = new URLSearchParams({branch: 'main', created: '>=' + since});
    const response = await fetch(workflow + '/runs?' + query, { headers });
    if (!response.ok) throw new Error('GitHub run lookup failed: ' + response.status);
    const { workflow_runs: runs } = await response.json();
    if (runs.some(run => run.status !== 'completed' || run.conclusion === 'success')) return;

    // run_kind is a workflow input. Redeploy this worker only after that input is on main.
    const dispatch = await fetch(workflow + '/dispatches', {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ ref: 'main', inputs: { run_kind: 'scheduled' } }),
    });
    if (!dispatch.ok) throw new Error('GitHub collector dispatch failed: ' + dispatch.status);
    console.log('Dispatched the Verdict collector.');
  },
};
