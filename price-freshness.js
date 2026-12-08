const DAY_MS = 24 * 60 * 60 * 1000;
const META_PRICE_MAX_AGE_MS = 45 * DAY_MS;

// Only the server-recorded timestamp establishes freshness. A free-text label
// such as "updated today" cannot remain true indefinitely.
function priceFreshness(prices, now = Date.now()) {
  const at = typeof prices?.lastUpdatedAt === 'string' ? Date.parse(prices.lastUpdatedAt) : NaN;
  if (!Number.isFinite(at) || at > now) return { state: 'unknown', at: null };
  return { state: now - at >= DAY_MS ? 'stale' : 'recent', at };
}

function parseFuelPriceCents(value) {
  const trimmed = String(value ?? '').trim();
  if (!/^\d+(?:\.\d+)?$/.test(trimmed)) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num <= 0 || num >= 1000) return null;
  return `${num.toFixed(1)}¢/L`;
}

function formatMetaDate(timestampMs, lang = 'en') {
  return new Date(timestampMs).toLocaleDateString(lang === 'fr' ? 'fr-CA' : 'en-CA', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone: 'America/Toronto',
  });
}

function clampMetaText(value, maxLen) {
  const clean = String(value || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  const sliced = clean.slice(0, maxLen - 1);
  const lastSpace = sliced.lastIndexOf(' ');
  return `${(lastSpace > maxLen * 0.6 ? sliced.slice(0, lastSpace) : sliced).replace(/[\s,;:\-—–]+$/, '')}…`;
}

function buildGasSeoMeta({
  page,
  prices,
  lang = 'en',
  fallbackTitle,
  fallbackDescription,
  now = Date.now(),
}) {
  const { state, at } = priceFreshness(prices || {}, now);
  const regular = parseFuelPriceCents(prices?.regular);
  if (!regular || at === null || now - at > META_PRICE_MAX_AGE_MS) {
    return {
      title: clampMetaText(fallbackTitle, 60),
      description: clampMetaText(fallbackDescription, 155),
      hasPrice: false,
      isFresh: false,
    };
  }

  const diesel = parseFuelPriceCents(prices?.diesel);
  const dateStr = formatMetaDate(at, lang);
  const isFresh = state === 'recent';

  let title;
  let description;

  if (lang === 'fr') {
    if (page === 'station') {
      title = `Prix essence Deseronto (${regular}) — Tyendinaga | L&M`;
      description = diesel
        ? `Prix à Deseronto (${dateStr}) : Ordinaire ${regular}, Diesel ${diesel} au SAGO (39–43, rue Dundas, rte 49, 5 min de la 401). Service complet, 6h–22h.`
        : `Prix à Deseronto (${dateStr}) : Ordinaire ${regular} au SAGO Gas Bar (39–43, rue Dundas, rte 49, 5 min de la 401). Pompes service complet, 6h–22h.`;
    } else {
      title = `Prix essence Tyendinaga & Deseronto (${regular}) | L&M`;
      description = diesel
        ? `Prix affichés (${dateStr}) : Ordinaire ${regular}, Diesel ${diesel} à Tyendinaga et Deseronto (route 49, 5 min de la 401). Service complet, 6h–22h.`
        : `Prix affichés (${dateStr}) : Ordinaire ${regular} à Tyendinaga et Deseronto (route 49, 5 min de la 401). Pompes SAGO service complet, 6h–22h.`;
    }
  } else if (page === 'station') {
    title = isFresh
      ? `Deseronto Gas Prices Today (${regular}) — Tyendinaga | L&M`
      : `Deseronto Gas Prices (${regular}) — Tyendinaga | L&M`;
    description = diesel
      ? `Deseronto gas prices (${dateStr}): Regular ${regular}, Diesel ${diesel} at SAGO (39–43 Dundas St, Hwy 49, 5 min off Hwy 401). Full-service, 6am–10pm.`
      : `Deseronto gas prices (${dateStr}): Regular ${regular} at SAGO Gas Bar (39–43 Dundas St, Hwy 49, 5 min off Hwy 401). Full-service pumps, open 6am–10pm.`;
  } else {
    title = isFresh
      ? `Tyendinaga & Deseronto Gas Prices Today (${regular}) | L&M`
      : `Tyendinaga & Deseronto Gas Prices (${regular}) | L&M`;
    description = diesel
      ? `Posted gas prices (${dateStr}): Regular ${regular}, Diesel ${diesel} in Tyendinaga & Deseronto (Hwy 49, 5 min off Hwy 401). Full-service, 6am–10pm.`
      : `Posted gas prices (${dateStr}): Regular ${regular} in Tyendinaga & Deseronto (Hwy 49, 5 min off Hwy 401). Full-service SAGO pumps, open 6am–10pm.`;
  }

  return {
    title: clampMetaText(title, 60),
    description: clampMetaText(description, 155),
    hasPrice: true,
    isFresh,
  };
}

module.exports = {
  DAY_MS,
  META_PRICE_MAX_AGE_MS,
  priceFreshness,
  parseFuelPriceCents,
  formatMetaDate,
  buildGasSeoMeta,
};
