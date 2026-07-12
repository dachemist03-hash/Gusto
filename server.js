import http from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

loadDotEnv();

const PORT = Number(process.env.PORT || 8787);
const OPENAI_MODEL = process.env.OPENAI_MODEL || "gpt-5.6-terra";
const OPENAI_API_KEY = process.env.OPENAI_API_KEY || "";
const USE_OPENAI = String(process.env.USE_OPENAI || "false").toLowerCase() === "true";
const cache = new Map();
const CACHE_MS = 30 * 60 * 1000;

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === "GET" && req.url === "/") {
      return sendJson(res, 200, {
        ok: true,
        service: "investo-ai-analyst",
        message: "Investo AI Analyst is live. Use /api/health or POST /api/analyze/symbol."
      });
    }

    if (req.method === "GET" && req.url === "/api/health") {
      return sendJson(res, 200, {
        ok: true,
        model: OPENAI_MODEL,
        aiEnabled: Boolean(OPENAI_API_KEY && USE_OPENAI),
        localAnalysisEnabled: true,
        service: "investo-ai-analyst"
      });
    }

    if (req.method === "POST" && req.url === "/api/analyze/symbol") {
      const body = await readJson(req);
      const digest = await analyzeSymbol(body);
      return sendJson(res, 200, digest);
    }

    sendJson(res, 404, { error: "Not found" });
  } catch (error) {
    sendJson(res, 500, {
      error: "Analyst backend failed",
      message: error instanceof Error ? error.message : String(error)
    });
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Investo AI Analyst listening on http://localhost:${PORT}`);
  console.log(OPENAI_API_KEY && USE_OPENAI
    ? `OpenAI model: ${OPENAI_MODEL}`
    : "Local analysis mode active; OpenAI API calls are disabled.");
});

async function analyzeSymbol(input) {
  const normalized = normalizeInput(input);
  const cacheKey = JSON.stringify({
    symbol: normalized.symbol,
    price: normalized.marketSnapshot.price,
    changePct: normalized.marketSnapshot.changePct,
    headlines: normalized.marketSnapshot.headlines.slice(0, 4)
  });
  const cached = cache.get(cacheKey);
  if (!normalized.forceRefresh && cached && Date.now() - cached.createdAt < CACHE_MS) return cached.digest;

  let digest;
  if (OPENAI_API_KEY && USE_OPENAI) {
    try {
      digest = await callOpenAi(normalized);
    } catch (error) {
      console.warn("OpenAI digest failed; using local fallback:", error instanceof Error ? error.message : String(error));
      digest = fallbackDigest(normalized, "OpenAI was unavailable or quota-limited, so these levels use the local price-planning model.");
    }
  } else {
    digest = fallbackDigest(normalized, "Local analysis mode is active, so these levels use the local price-planning model without OpenAI API calls.");
  }

  cache.set(cacheKey, { createdAt: Date.now(), digest });
  return digest;
}

async function callOpenAi(input) {
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${OPENAI_API_KEY}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      model: OPENAI_MODEL,
      store: false,
      reasoning: { effort: "low" },
      instructions: analystInstructions(),
      input: JSON.stringify(input),
      text: {
        format: {
          type: "json_schema",
          name: "investment_research_digest",
          strict: true,
          schema: digestSchema()
        }
      }
    })
  });

  const raw = await response.text();
  if (!response.ok) {
    throw new Error(`OpenAI HTTP ${response.status}: ${raw.slice(0, 500)}`);
  }
  const json = JSON.parse(raw);
  const outputText = extractOutputText(json);
  if (!outputText) throw new Error("OpenAI response did not include output text.");
  return sanitizeDigest(JSON.parse(outputText), input.symbol);
}

function analystInstructions() {
  return [
    "You are an investment research analyst inside a personal decision-support app.",
    "You do not place trades, provide personalized financial advice, guarantee outcomes, or tell the user to buy/sell.",
    "Digest only the supplied data. If data is missing or weak, lower confidence and say what must be verified.",
    "Return practical research framing: thesis, bull case, bear case, catalysts, decision checklist, invalidation, price planning levels, and what would change your mind.",
    "Price planning levels are research zones, not instructions. Base them only on supplied price, day range, 52-week range, recent price history, and stated catalysts.",
    "Keep language concise and suitable for a mobile UI.",
    "Always set notFinancialAdvice to true."
  ].join(" ");
}

function digestSchema() {
  const stringArray = {
    type: "array",
    minItems: 2,
    maxItems: 5,
    items: { type: "string" }
  };
  return {
    type: "object",
    additionalProperties: false,
    required: [
      "symbol", "stance", "confidence", "summary", "bullCase", "bearCase",
      "catalysts", "decisionChecklist", "invalidation", "pricePlan", "whatWouldChangeMyMind",
      "dataQuality", "notFinancialAdvice"
    ],
    properties: {
      symbol: { type: "string" },
      stance: {
        type: "string",
        enum: ["research_entry_zone", "hold_review", "watch_only", "risk_review", "insufficient_data"]
      },
      confidence: { type: "number", minimum: 0, maximum: 1 },
      summary: { type: "string" },
      bullCase: stringArray,
      bearCase: stringArray,
      catalysts: stringArray,
      decisionChecklist: stringArray,
      invalidation: stringArray,
      pricePlan: {
        type: "object",
        additionalProperties: false,
        required: [
          "currentPrice", "entryLow", "entryHigh", "stopLoss",
          "firstProfitTarget", "secondProfitTarget", "riskReward", "basis"
        ],
        properties: {
          currentPrice: { type: "number" },
          entryLow: { type: "number" },
          entryHigh: { type: "number" },
          stopLoss: { type: "number" },
          firstProfitTarget: { type: "number" },
          secondProfitTarget: { type: "number" },
          riskReward: { type: "number" },
          basis: { type: "string" }
        }
      },
      whatWouldChangeMyMind: stringArray,
      dataQuality: { type: "string", enum: ["strong", "moderate", "thin"] },
      notFinancialAdvice: { type: "boolean" }
    }
  };
}

function fallbackDigest(input, reason = "Local fallback mode is active.") {
  const snap = input.marketSnapshot;
  const change = Number(snap.changePct || 0);
  const volumeRatio = Number(snap.volumeRatio || 0);
  const pe = Number(snap.pe || 0);
  const highPosition = Number(snap.week52Position || 0);
  const headlines = snap.headlines || [];
  const constructive = change > 1.25 || volumeRatio >= 1.2;
  const risk = change < -1 || highPosition > 90 || pe > 40;
  const pricePlan = buildPricePlan(snap);

  return sanitizeDigest({
    symbol: input.symbol,
    stance: constructive && !risk ? "research_entry_zone" : risk ? "risk_review" : "watch_only",
    confidence: headlines.length ? 0.58 : 0.42,
    summary: `${input.symbol} has ${constructive ? "constructive" : "mixed"} price evidence with ${headlines.length ? "some" : "limited"} headline context. ${reason}`,
    bullCase: [
      change > 0 ? "Price action is positive today." : "A weaker tape may create a better entry if the long-term thesis is intact.",
      volumeRatio >= 1.2 ? "Volume is above average, which can confirm interest." : "Volume confirmation still needs review."
    ],
    bearCase: [
      highPosition > 90 ? "Price is extended near the top of its 52-week range." : "Range position does not prove the setup by itself.",
      pe > 40 ? "Valuation appears elevated and needs earnings support." : "Valuation context remains incomplete."
    ],
    catalysts: headlines.slice(0, 3).length ? headlines.slice(0, 3) : ["No fresh catalyst was supplied.", "Check earnings date and sector trend."],
    decisionChecklist: [
      "Define max allocation before acting.",
      "Verify catalyst, valuation, and upcoming earnings.",
      "Set entry zone and invalidation before placing any trade."
    ],
    invalidation: [
      "Thesis weakens if price breaks support on rising volume.",
      "Thesis weakens if the catalyst proves temporary or unsupported by fundamentals."
    ],
    pricePlan,
    whatWouldChangeMyMind: [
      "Fresh earnings or guidance contradicts the setup.",
      "Sector breadth deteriorates while the stock loses momentum."
    ],
    dataQuality: headlines.length ? "moderate" : "thin",
    notFinancialAdvice: true
  }, input.symbol);
}

function normalizeInput(input) {
  if (!input || typeof input !== "object") throw new Error("Request body must be an object.");
  const symbol = String(input.symbol || "").trim().toUpperCase();
  if (!/^[A-Z0-9.-]{1,12}$/.test(symbol)) throw new Error("Invalid symbol.");
  const marketSnapshot = input.marketSnapshot || {};
  return {
    symbol,
    forceRefresh: Boolean(input.forceRefresh),
    userContext: input.userContext || {},
    marketSnapshot: {
      price: numberOrNull(marketSnapshot.price),
      changePct: numberOrNull(marketSnapshot.changePct),
      volumeRatio: numberOrNull(marketSnapshot.volumeRatio),
      pe: numberOrNull(marketSnapshot.pe),
      eps: numberOrNull(marketSnapshot.eps),
      dayLow: numberOrNull(marketSnapshot.dayLow),
      dayHigh: numberOrNull(marketSnapshot.dayHigh),
      week52Low: numberOrNull(marketSnapshot.week52Low),
      week52High: numberOrNull(marketSnapshot.week52High),
      week52Position: numberOrNull(marketSnapshot.week52Position),
      sector: String(marketSnapshot.sector || ""),
      industry: String(marketSnapshot.industry || ""),
      description: String(marketSnapshot.description || "").slice(0, 1200),
      recentPrices: Array.isArray(marketSnapshot.recentPrices)
        ? marketSnapshot.recentPrices.map(numberOrNull).filter((value) => value !== null).slice(-90)
        : [],
      headlines: Array.isArray(marketSnapshot.headlines)
        ? marketSnapshot.headlines.map((item) => String(item).slice(0, 240)).slice(0, 8)
        : []
    }
  };
}

function sanitizeDigest(value, symbol) {
  const digest = value && typeof value === "object" ? value : {};
  return {
    symbol: String(digest.symbol || symbol).toUpperCase(),
    stance: allowedStance(digest.stance),
    confidence: clamp(Number(digest.confidence), 0, 1, 0.35),
    summary: cleanString(digest.summary, "Digest unavailable."),
    bullCase: cleanArray(digest.bullCase),
    bearCase: cleanArray(digest.bearCase),
    catalysts: cleanArray(digest.catalysts),
    decisionChecklist: cleanArray(digest.decisionChecklist),
    invalidation: cleanArray(digest.invalidation),
    pricePlan: cleanPricePlan(digest.pricePlan, value.pricePlan, symbol),
    whatWouldChangeMyMind: cleanArray(digest.whatWouldChangeMyMind),
    dataQuality: ["strong", "moderate", "thin"].includes(digest.dataQuality) ? digest.dataQuality : "thin",
    notFinancialAdvice: true
  };
}

function buildPricePlan(snapshot) {
  const price = positiveNumber(snapshot.price) || lastPrice(snapshot.recentPrices) || 0;
  const recent = Array.isArray(snapshot.recentPrices) ? snapshot.recentPrices.filter((value) => Number.isFinite(value) && value > 0) : [];
  const recentLow = recent.length ? Math.min(...recent.slice(-45)) : null;
  const recentHigh = recent.length ? Math.max(...recent.slice(-45)) : null;
  const weekLow = positiveNumber(snapshot.week52Low);
  const weekHigh = positiveNumber(snapshot.week52High);
  const dayLow = positiveNumber(snapshot.dayLow);
  const dayHigh = positiveNumber(snapshot.dayHigh);
  const support = maxPositive([
    recentLow,
    dayLow,
    weekLow && price ? price - (price - weekLow) * 0.18 : null,
    price ? price * 0.94 : null
  ]) || price * 0.94;
  const resistance = minAbove([
    recentHigh,
    dayHigh,
    weekHigh,
    price ? price * 1.08 : null
  ], price) || price * 1.08;
  const pullbackEntry = price > support ? support + (price - support) * 0.35 : price * 0.985;
  const breakoutEntry = price < resistance ? price + (resistance - price) * 0.25 : price * 1.015;
  const entryLow = Math.min(pullbackEntry, price * 0.99);
  const entryHigh = Math.max(price * 1.01, Math.min(breakoutEntry, resistance * 0.995));
  const stopLoss = Math.min(support * 0.985, entryLow * 0.965);
  const firstProfitTarget = Math.max(resistance, entryHigh * 1.04);
  const secondProfitTarget = weekHigh && weekHigh > firstProfitTarget
    ? weekHigh
    : firstProfitTarget + Math.max(firstProfitTarget - stopLoss, price * 0.04) * 0.65;
  const risk = Math.max(0.01, ((entryLow + entryHigh) / 2) - stopLoss);
  const reward = firstProfitTarget - ((entryLow + entryHigh) / 2);
  return {
    currentPrice: roundPrice(price),
    entryLow: roundPrice(entryLow),
    entryHigh: roundPrice(entryHigh),
    stopLoss: roundPrice(stopLoss),
    firstProfitTarget: roundPrice(firstProfitTarget),
    secondProfitTarget: roundPrice(secondProfitTarget),
    riskReward: roundRatio(reward / risk),
    basis: "Research zones from recent support/resistance, day range, 52-week range, and supplied price history. Recalculate after major news or earnings."
  };
}

function cleanPricePlan(plan, fallbackPlan, symbol) {
  const source = plan && typeof plan === "object" ? plan : fallbackPlan;
  if (!source || typeof source !== "object") {
    return buildPricePlan({ price: 0, recentPrices: [] });
  }
  const currentPrice = positiveNumber(source.currentPrice) || 0;
  const entryLow = positiveNumber(source.entryLow) || currentPrice;
  const entryHigh = positiveNumber(source.entryHigh) || entryLow;
  const stopLoss = positiveNumber(source.stopLoss) || entryLow * 0.96;
  const firstProfitTarget = positiveNumber(source.firstProfitTarget) || entryHigh * 1.04;
  const secondProfitTarget = positiveNumber(source.secondProfitTarget) || firstProfitTarget * 1.05;
  const riskReward = Number.isFinite(Number(source.riskReward)) ? Number(source.riskReward) : 0;
  return {
    currentPrice: roundPrice(currentPrice),
    entryLow: roundPrice(Math.min(entryLow, entryHigh)),
    entryHigh: roundPrice(Math.max(entryLow, entryHigh)),
    stopLoss: roundPrice(stopLoss),
    firstProfitTarget: roundPrice(firstProfitTarget),
    secondProfitTarget: roundPrice(secondProfitTarget),
    riskReward: roundRatio(riskReward),
    basis: cleanString(source.basis, `${symbol} planning levels are research-only and should be recalculated before acting.`)
  };
}

function positiveNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

function lastPrice(values) {
  if (!Array.isArray(values)) return null;
  for (let i = values.length - 1; i >= 0; i--) {
    const value = positiveNumber(values[i]);
    if (value) return value;
  }
  return null;
}

function maxPositive(values) {
  const valid = values.map(positiveNumber).filter(Boolean);
  return valid.length ? Math.max(...valid) : null;
}

function minAbove(values, floor) {
  const valid = values.map(positiveNumber).filter((value) => value && value > floor);
  return valid.length ? Math.min(...valid) : null;
}

function roundPrice(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return 0;
  return Math.round(number * 100) / 100;
}

function roundRatio(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.round(number * 100) / 100;
}

function extractOutputText(json) {
  if (typeof json.output_text === "string") return json.output_text;
  const parts = [];
  for (const item of json.output || []) {
    for (const content of item.content || []) {
      if (content.type === "output_text" && content.text) parts.push(content.text);
    }
  }
  return parts.join("");
}

function loadDotEnv() {
  const envPath = join(process.cwd(), ".env");
  if (!existsSync(envPath)) return;
  const raw = readFileSync(envPath, "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const index = trimmed.indexOf("=");
    if (index <= 0) continue;
    const key = trimmed.slice(0, index).trim();
    const value = trimmed.slice(index + 1).trim().replace(/^["']|["']$/g, "");
    if (!process.env[key]) process.env[key] = value;
  }
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 128_000) {
        reject(new Error("Request body too large."));
        req.destroy();
      }
    });
    req.on("end", () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch (error) {
        reject(new Error("Invalid JSON body."));
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, status, body) {
  const raw = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Cache-Control": "no-store"
  });
  res.end(raw);
}

function numberOrNull(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function allowedStance(value) {
  const allowed = ["research_entry_zone", "hold_review", "watch_only", "risk_review", "insufficient_data"];
  return allowed.includes(value) ? value : "insufficient_data";
}

function cleanArray(value) {
  const array = Array.isArray(value) ? value : [];
  const cleaned = array.map((item) => cleanString(item, "")).filter(Boolean).slice(0, 5);
  while (cleaned.length < 2) cleaned.push("Verify with better data before acting.");
  return cleaned;
}

function cleanString(value, fallback) {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  return text || fallback;
}

function clamp(value, min, max, fallback) {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, value));
}
