const AMERICAN_ODDS = /(?<![\d.])([+\-])\s*([1-9]\d{2,5})(?![\d.])/g;
const EVEN_ODDS = /\b(?:EVEN MONEY|EVENS?)\b/gi;
const ODDS_WRAPPERS = { "(": ")", "[": "]", "{": "}" };
const STAKE_LABEL = "(?:total\\s+wager|wager\\s+amount|bet\\s+amount|total\\s+stake|stake|wager|risk)";
const AMOUNT = "(\\d[\\d,]*(?:\\.\\d{1,2})?)";
const STAKE_PATTERNS = [
  new RegExp(`^${STAKE_LABEL}\\s*(?:[:=-]\\s*)?(?:USD\\s*)?\\$?\\s*${AMOUNT}(?![\\d.])`, "i"),
  new RegExp(`^\\$?\\s*${AMOUNT}\\s+${STAKE_LABEL}\\b`, "i"),
];
const STAKE_HEADER = new RegExp(`^${STAKE_LABEL}$`, "i");
const STAKE_VALUE = new RegExp(`^\\$?\\s*${AMOUNT}$`);
const WEB_IMAGE_TYPES = /^image\/(?:png|jpe?g|webp|bmp)$/i;
const WEB_IMAGE_NAME = /\.(png|jpe?g|webp|bmp)$/i;
const OCR_DIRECTORY = new URL("./vendor/ocr/", import.meta.url);

function cleanLabel(text) {
  return text.replace(/^[\s|:;·•@]+|[\s|:;·•@]+$/g, "").replace(/\s{2,}/g, " ");
}

function isMetadata(line) {
  return /^(?:(?:bet\s*slip|bet\s+details|ticket\s+details|my bets|selections?|straight bet|single bet|confirmed|pending|settled|cash out|bonus bet|open bet)\s*$|(?:to win|to return|(?:total|potential|estimated)\s+(?:payout|return|profit|winnings)|payout|return|placed|bet id|ticket id|odds boost|profit boost|\d+\s+(?:legs?|selections?))\b)/i.test(line) ||
    /^(?:(?:\d{1,2}\/){1,2}\d{1,4}|[A-Z]{2,4}\s+(?:@|vs\.?)\s+[A-Z]{2,4}|(?:FanDuel|DraftKings|BetMGM|Caesars|ESPN BET|Bet365|Fanatics)\s*(?:Sportsbook)?)$/i.test(line);
}

function isCombinedOddsLabel(line) {
  return /^(?:(?:combined|total|overall|parlay|ticket)\s+(?:odds|price)|(?:same\s*game\s+)?parlay(?:\s*[+])?|\d+\s*[- ]\s*(?:leg|pick)\s+(?:same\s*game\s+)?parlay|(?:parlay|same\s*game\s+parlay)\s+odds|sgp\+?)$/i.test(line);
}

function isMarketDetail(line) {
  return /^(?:over\b|under\b|to (?:score|record|make|hit)\b|(?:alternate\s+)?(?:moneyline|spread|total|points|rebounds|assists|shots|goals)\b|[+\-]\d)/i.test(line);
}

function findOdds(line) {
  const matches = [...line.matchAll(AMERICAN_ODDS)];
  if (matches.length === 0) {
    matches.push(...line.matchAll(EVEN_ODDS));
  }
  for (const match of matches.reverse()) {
    let index = match.index;
    let end = index + match[0].length;
    const opening = line.slice(0, index).match(/[([{]\s*$/);
    const closing = line.slice(end).match(/^\s*([)\]}])/);
    if (opening && closing && ODDS_WRAPPERS[opening[0].trim()] === closing[1]) {
      index -= opening[0].length;
      end += closing[0].length;
    }
    const labelBefore = cleanLabel(line.slice(0, index));
    const labelAfter = cleanLabel(line.slice(end));
    if (labelBefore && labelAfter) continue;
    const value = match[1] ? Number(match[1] + match[2]) : 100;
    if (Math.abs(value) >= 100) {
      return { index, end, value };
    }
  }
  return null;
}

export function parseSlipText(input) {
  const text = String(input ?? "").trim();
  const selections = [];
  let stake = null;
  let ticketOdds = null;
  let context = [];
  let expectCombinedOdds = false;
  let expectStake = false;

  for (const rawLine of text.replace(/[\u2212\u2010-\u2015]/g, "-").split(/\r?\n/)) {
    const line = cleanLabel(rawLine.replace(/\u00a0/g, " "));
    if (!line) continue;

    const stakeMatch = line.match(STAKE_PATTERNS[0]) ??
      line.match(STAKE_PATTERNS[1]) ??
      (expectStake ? line.match(STAKE_VALUE) : null);
    expectStake = false;
    if (stakeMatch) {
      const amount = Number(stakeMatch[1].replaceAll(",", ""));
      if (Number.isFinite(amount) && amount > 0) stake = amount;
      continue;
    }
    if (STAKE_HEADER.test(line)) {
      expectStake = true;
      continue;
    }

    const price = findOdds(line);
    const label = price
      ? cleanLabel(`${line.slice(0, price.index)} ${line.slice(price.end)}`)
      : line;
    if (isCombinedOddsLabel(label) || (expectCombinedOdds && price && !label)) {
      if (price) ticketOdds = price.value;
      expectCombinedOdds = !price;
      context = [];
      continue;
    }
    expectCombinedOdds = false;
    if (isMetadata(line) || isMetadata(label)) continue;
    if (price) {
      const pricedLabel = /^odds$/i.test(label) ? "" : label;
      const parts = pricedLabel ? [pricedLabel] : [...context];
      if (pricedLabel && isMarketDetail(pricedLabel) && context.length) {
        parts.unshift(context.at(-1));
      }
      const normalizedLabel = parts.join(" · ").slice(0, 160);
      if (normalizedLabel && !selections.some((pick) => pick.label === normalizedLabel && pick.odds === price.value)) {
        selections.push({ label: normalizedLabel, odds: price.value });
      }
      context = [];
      continue;
    }

    const nextLabel = label.slice(0, 120);
    context = context.length && isMarketDetail(nextLabel)
      ? [context.at(-1), nextLabel]
      : [nextLabel];
  }

  return { stake, selections, ticketOdds, text };
}

async function prepareImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const source = new Image();
    source.src = url;
    await source.decode();
    const scale = Math.min(1, 3200 / Math.max(source.naturalWidth, source.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(source.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(source.naturalHeight * scale));
    const context = canvas.getContext("2d");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(source, 0, 0, canvas.width, canvas.height);
    const image = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    if (image) return image;
  } catch {
    // The app lets users paste text if decoding the screenshot fails.
  } finally {
    URL.revokeObjectURL(url);
  }
  throw new Error("This screenshot could not be opened. Try exporting it as PNG or JPEG.");
}

export async function readSlipImage(file, { onProgress = () => {} } = {}) {
  if (!(file instanceof Blob) || file.size === 0) {
    throw new Error("Choose a screenshot to read.");
  }
  if (!WEB_IMAGE_TYPES.test(file.type) && !(["", "application/octet-stream"].includes(file.type) && WEB_IMAGE_NAME.test(file.name))) {
    throw new Error("Use a PNG, JPEG, WebP, or BMP screenshot.");
  }
  if (file.size > 15 * 1024 * 1024) {
    throw new Error("Choose a screenshot under 15 MB.");
  }

  let worker;
  let timeout;
  let active = true;
  let rejectWorker;
  const workerFailed = new Promise((_, reject) => {
    rejectWorker = reject;
    timeout = setTimeout(() => reject(new Error("Reading timed out. Try a cropped screenshot or paste the slip text.")), 40000);
  });
  let progress = 0;
  let stage;
  const report = (fraction, status) => {
    if (!active) return;
    const next = Math.max(progress, fraction);
    if (next === progress && status === stage) return;
    progress = next;
    stage = status;
    onProgress(progress, status);
  };

  async function recognize() {
    report(0.05, "Preparing screenshot");
    const image = await prepareImage(file);
    report(0.12, "Loading screenshot reader");
    const { default: tesseract } = await import(new URL("tesseract.mjs", OCR_DIRECTORY).href);
    if (!active) return null;
    worker = await tesseract.createWorker("eng", tesseract.OEM.LSTM_ONLY, {
      workerPath: new URL("worker.min.js", OCR_DIRECTORY).href,
      corePath: new URL("tesseract-core-lstm.wasm.js", OCR_DIRECTORY).href,
      langPath: OCR_DIRECTORY.href,
      cacheMethod: "none",
      workerBlobURL: false,
      errorHandler: () => rejectWorker(new Error("The screenshot reader could not finish. Try a cropped screenshot or paste the slip text.")),
      logger: ({ status, progress: value }) => {
        if (status === "recognizing text") {
          report(0.45 + (value * 0.52), "Reading odds and selections");
        } else if (status === "initializing api" || status === "initialized api") {
          report(0.4, "Starting screenshot reader");
        } else if (status.includes("language")) {
          report(0.32, "Loading English text model");
        }
      },
    });
    if (!active) {
      await worker.terminate();
      return null;
    }
    await worker.setParameters({ tessedit_pageseg_mode: tesseract.PSM.AUTO });
    const { data } = await worker.recognize(image);
    const result = parseSlipText(data.text);
    report(1, "Screenshot read");
    return result;
  }

  try {
    return await Promise.race([recognize(), workerFailed]);
  } finally {
    active = false;
    clearTimeout(timeout);
    if (worker) await worker.terminate();
  }
}
