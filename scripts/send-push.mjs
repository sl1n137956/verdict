// Push new picks to the owner's device. VERDICT_PUSH is the code from Model Learning → Pick alerts.
// Usage: VERDICT_PUSH=... node scripts/send-push.mjs alerts.json   (needs: npm install --no-save web-push)
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

export function readCode(code) {
  const { sub, pub, priv } = JSON.parse(Buffer.from(String(code).trim(), 'base64').toString('utf8'));
  if (!sub?.endpoint || !sub?.keys?.p256dh || !sub?.keys?.auth || !pub || !priv) throw new Error('VERDICT_PUSH is not a Verdict alert code.');
  return { sub, pub, priv };
}

export async function pushAll(alerts, code, webpush) {
  const { sub, pub, priv } = readCode(code);
  webpush.setVapidDetails('https://verdict-web.pages.dev', pub, priv);
  for (const alert of alerts) {
    await webpush.sendNotification(sub, JSON.stringify({ title: alert.title, body: alert.body.replace(/\n\n/g, '\n'), url: './#models' }), { TTL: 6 * 3600 });
  }
  return alerts.length;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const alerts = JSON.parse(await readFile(process.argv[2], 'utf8'));
  const { default: webpush } = await import('web-push');
  console.log(`Pushed ${await pushAll(alerts, process.env.VERDICT_PUSH, webpush)} pick alert(s).`);
}
