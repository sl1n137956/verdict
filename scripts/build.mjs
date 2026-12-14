import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';

const projectRoot = fileURLToPath(new URL('..', import.meta.url));

function stripModule(code) {
  return code
    .replace(/^\s*import\s.+;$/gm, '')
    .replace(/^\s*export\s*\{[^}]*\}\s*;?\s*$/gm, '')
    .replace(/^export (?=(?:async )?function |const |class )/gm, '');
}

function inlineGraph(entryFile, returnName) {
  const seen = new Set();
  const chunks = [];
  const visit = (file) => {
    const abs = resolve(file);
    if (seen.has(abs)) return;
    seen.add(abs);
    const code = readFileSync(abs, 'utf8');
    for (const spec of code.matchAll(/from\s+['"](\.[^'"]+)['"]/g)) {
      const rel = spec[1].endsWith('.js') ? spec[1] : `${spec[1]}.js`;
      visit(resolve(dirname(abs), rel));
    }
    chunks.push(stripModule(code));
  };
  visit(entryFile);
  return `const ${returnName} = (() => {\n${chunks.join('\n')}\nreturn ${returnName};\n})();\n`;
}
const clientRoot = join(projectRoot, 'dist');
const MIME_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.gz': 'application/gzip',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.js': 'text/javascript; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.txt': 'text/plain; charset=utf-8',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
};

async function collectFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const results = await Promise.all(entries.map((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return collectFiles(path);
    if (!entry.isFile()) throw new Error(`Cannot bundle non-file asset ${path}.`);
    return path;
  }));
  return results.flat();
}

async function build(outputRoot, pages = false) {
  if (outputRoot === resolve(projectRoot) || outputRoot === clientRoot || outputRoot.startsWith(clientRoot + sep)) {
    throw new Error('Choose a staging directory outside the project root and client directory.');
  }

  const manifestPath = '.openai/hosting.json';
  const manifest = JSON.parse(await readFile(join(projectRoot, manifestPath), 'utf8'));
  delete manifest.static;
  const assets = {};
  const files = (await collectFiles(clientRoot)).sort();
  for (const path of pages ? [] : files) {
    const type = MIME_TYPES[extname(path)];
    if (!type) throw new Error(`No content type defined for ${path}.`);
    const route = '/' + relative(clientRoot, path).split(sep).join('/');
    const bytes = await readFile(path);
    const textLike = type.startsWith('text/') || type.includes('json');
    assets[route] = textLike ? { type, text: bytes.toString('utf8') } : { type, base64: bytes.toString('base64') };
  }
  if (!files.includes(join(clientRoot, 'index.html'))) throw new Error('Missing client index.html.');

  const workerPath = join(outputRoot, pages ? '_worker.js' : 'dist/server/index.js');
  const manifestOutput = join(outputRoot, manifestPath);
  const [source, predictionSource, kalshiSource, matchupSource, espnSource] = await Promise.all([
    readFile(join(projectRoot, 'worker/index.js'), 'utf8'),
    readFile(join(projectRoot, 'worker/polymarket.js'), 'utf8'),
    readFile(join(projectRoot, 'worker/kalshi.js'), 'utf8'),
    readFile(join(clientRoot, 'matchup-context.js'), 'utf8'),
    readFile(join(clientRoot, 'espn-board.js'), 'utf8'),
  ]);
  // The hosted artifact has a single Worker entry point. Keep provider internals scoped.
  const scopedSource = (entry, code) =>
    `const ${entry} = (() => {\n${code.replace(/^export (?=(?:async )?function |const )/gm, '')}\nreturn ${entry};\n})();\n`;
  const bundle = `const EMBEDDED_ASSETS = ${JSON.stringify(assets)};\n`
    + scopedSource('fetchPolymarket', predictionSource)
    + scopedSource('fetchKalshi', kalshiSource)
    + scopedSource('handleMatchupContext', matchupSource)
    + scopedSource('attachEspnScoreboard', espnSource)
    + inlineGraph(join(clientRoot, 'player-props.js'), 'playerProps')
    + source;
  if (pages) {
    await cp(clientRoot, outputRoot, { recursive: true });
    await Promise.all([
      writeFile(workerPath, bundle),
      writeFile(join(outputRoot, '_routes.json'), JSON.stringify({ version: 1, include: ['/api/*'], exclude: [] })),
    ]);
    console.log(`Built Pages deployment with ${files.length} static assets and a ${gzipSync(bundle).length.toLocaleString()} byte gzip API worker.`);
    return workerPath;
  }
  await Promise.all([mkdir(dirname(workerPath), { recursive: true }), mkdir(dirname(manifestOutput), { recursive: true })]);
  await Promise.all([
    writeFile(workerPath, bundle),
    writeFile(manifestOutput, JSON.stringify(manifest, null, 2) + '\n'),
  ]);
  console.log(`Built ${workerPath} with ${files.length} assets (${gzipSync(bundle).length.toLocaleString()} bytes gzip).`);
  return workerPath;
}

async function serve(workerPath, port) {
  const { default: worker } = await import(pathToFileURL(workerPath));
  const origin = `http://127.0.0.1:${port}`;
  const runtime = {
    VERDICT_LEDGER_GITHUB_TOKEN: process.env.VERDICT_LEDGER_GITHUB_TOKEN,
  };
  const server = createServer(async (incoming, outgoing) => {
    try {
      const path = incoming.url?.startsWith('/') ? incoming.url : '/';
      const method = incoming.method ?? 'GET';
      const requestPath = path.split('?')[0];
      if (method === 'GET' && requestPath === '/api/model-ledger' && !runtime.VERDICT_LEDGER_GITHUB_TOKEN) {
        const body = await readFile(join(projectRoot, 'data/model-comparison.json'));
        outgoing.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'private, no-store',
          'x-content-type-options': 'nosniff',
        });
        outgoing.end(body);
        return;
      }
      if (method === 'GET' && requestPath === '/api/nba-model' && !runtime.VERDICT_LEDGER_GITHUB_TOKEN) {
        const summaryPath = process.env.NBA_MODEL_PATH || join(projectRoot, 'data/nba-model.json');
        try {
          const body = await readFile(summaryPath);
          outgoing.writeHead(200, {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'private, no-store',
            'x-content-type-options': 'nosniff',
          });
          outgoing.end(body);
        } catch {
          outgoing.writeHead(503, {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'private, no-store',
            'x-content-type-options': 'nosniff',
          });
          outgoing.end(JSON.stringify({ error: 'NBA predictions are not available. Run python scripts/nba_model.py predict.' }));
        }
        return;
      }
      const headers = new Headers();
      if (typeof incoming.headers['content-type'] === 'string') headers.set('content-type', incoming.headers['content-type']);
      if (typeof incoming.headers['content-length'] === 'string') headers.set('content-length', incoming.headers['content-length']);
      const abort = new AbortController();
      outgoing.on('close', () => abort.abort());
      const request = new Request(origin + path, {
        method,
        headers,
        signal: abort.signal,
        ...(!['GET', 'HEAD'].includes(method) ? { body: Readable.toWeb(incoming), duplex: 'half' } : {}),
      });
      const response = await worker.fetch(request, runtime);
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      if (response.body) await pipeline(Readable.fromWeb(response.body), outgoing);
      else outgoing.end();
    } catch (error) {
      if (outgoing.headersSent || outgoing.destroyed) outgoing.destroy(error);
      else {
        outgoing.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
        outgoing.end('Could not serve this request.');
      }
    }
  });
  server.listen(port, '127.0.0.1', () => console.log(`Verdict is running at ${origin}.`));
}

const [outputDirectory, command, argument] = process.argv.slice(2);
if (!outputDirectory || (command && !['--serve', '--pages'].includes(command))) {
  throw new Error('Usage: node scripts/build.mjs <staging-directory> [--serve [port] | --pages]');
}
const port = argument === undefined ? 8787 : Number(argument);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Enter a port from 1 through 65535.');
const workerPath = await build(resolve(outputDirectory), command === '--pages');
if (command === '--serve') await serve(workerPath, port);
