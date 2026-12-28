const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { priceFreshness, parseFuelPriceCents, buildGasSeoMeta, DAY_MS } = require('../price-freshness');

test('old, missing and future update times cannot establish current prices', () => {
  const now = Date.parse('2026-10-19T01:00:00Z');
  assert.equal(priceFreshness({lastUpdatedAt:'2026-10-18T01:00:01Z'}, now).state, 'recent');
  assert.equal(priceFreshness({lastUpdatedAt:'2026-10-18T01:00:00Z'}, now).state, 'stale');
  for (const value of [undefined, 'invalid', '2026-10-20T01:00:00Z']) {
    assert.equal(priceFreshness({lastUpdatedAt:value, updatedLabel:'Updated today'}, now).state, 'unknown');
  }
});

test('buildGasSeoMeta injects live posted prices within SERP limits and falls back safely', () => {
  assert.equal(parseFuelPriceCents('119.9'), '119.9¢/L');
  assert.equal(parseFuelPriceCents('120'), '120.0¢/L');
  for (const bad of [null, undefined, '', '0', '0.00', '-10', '1000', '119.9<script>', 'abc']) {
    assert.equal(parseFuelPriceCents(bad), null, `expected null for ${String(bad)}`);
  }

  const now = Date.parse('2026-12-08T18:00:00Z');
  const fallbackHome = {
    page: 'home',
    lang: 'en',
    fallbackTitle: 'Tyendinaga & Deseronto Gas Prices — Regular & Diesel | L&M',
    fallbackDescription: 'View posted gas and diesel prices and their update date in Tyendinaga & Deseronto (Hwy 49, 5 min off Hwy 401). Full-service Regular, Premium & Diesel.',
    now,
  };
  const fallbackStation = {
    page: 'station',
    lang: 'en',
    fallbackTitle: 'Deseronto & Tyendinaga Gas Prices — SAGO Pumps | L&M',
    fallbackDescription: 'Posted Regular, Premium & Diesel pump prices in Deseronto & Tyendinaga: 39–43 Dundas St (Hwy 49, 5 min off Hwy 401 Exit 570). Full-service, open 6am–10pm.',
    now,
  };

  // Fresh (< 24h) includes Today + Regular in title and Regular + Diesel + date + Hwy 49/401 in description
  const freshPrices = { regular: '154.9', diesel: '199.9', lastUpdatedAt: new Date(now - 2 * 60 * 60 * 1000).toISOString() };
  const freshHome = buildGasSeoMeta({ ...fallbackHome, prices: freshPrices });
  assert.equal(freshHome.hasPrice, true);
  assert.equal(freshHome.isFresh, true);
  assert.ok(freshHome.title.length <= 60, `freshHome title ${freshHome.title.length}: ${freshHome.title}`);
  assert.ok(freshHome.description.length <= 155, `freshHome desc ${freshHome.description.length}: ${freshHome.description}`);
  assert.ok(freshHome.title.includes('Today') && freshHome.title.includes('154.9¢/L'));
  assert.ok(freshHome.description.includes('154.9¢/L') && freshHome.description.includes('199.9¢/L') && freshHome.description.includes('Hwy 49') && freshHome.description.includes('Hwy 401'));

  const freshStation = buildGasSeoMeta({ ...fallbackStation, prices: freshPrices });
  assert.ok(freshStation.title.length <= 60, `freshStation title ${freshStation.title.length}: ${freshStation.title}`);
  assert.ok(freshStation.description.length <= 155, `freshStation desc ${freshStation.description.length}: ${freshStation.description}`);
  assert.ok(freshStation.title.startsWith('Deseronto Gas Prices Today (154.9¢/L)'));
  assert.ok(freshStation.description.includes('154.9¢/L') && freshStation.description.includes('199.9¢/L') && freshStation.description.includes('39–43 Dundas St'));

  // Posted within 45d (>= 24h) still shows posted price WITHOUT claiming "Today"
  const postedPrices = { regular: '119.9', diesel: '199.9', lastUpdatedAt: '2026-11-24T15:17:09.972Z' };
  const postedStation = buildGasSeoMeta({ ...fallbackStation, prices: postedPrices });
  assert.equal(postedStation.hasPrice, true);
  assert.equal(postedStation.isFresh, false);
  assert.ok(postedStation.title.length <= 60);
  assert.ok(postedStation.description.length <= 155);
  assert.ok(postedStation.title.includes('119.9¢/L') && !postedStation.title.includes('Today'));
  assert.ok(postedStation.description.includes('Nov 24, 2026') && postedStation.description.includes('119.9¢/L') && postedStation.description.includes('199.9¢/L'));

  // Worst-case long date (Sept 28, 2026) and high prices stay within limits for EN & FR
  const septNow = Date.parse('2026-09-29T12:00:00Z');
  const worstPrices = { regular: '299.9', diesel: '299.9', lastUpdatedAt: '2026-09-28T15:00:00Z' };
  for (const lang of ['en', 'fr']) {
    for (const page of ['home', 'station']) {
      const meta = buildGasSeoMeta({
        page,
        lang,
        prices: worstPrices,
        fallbackTitle: fallbackHome.fallbackTitle,
        fallbackDescription: fallbackHome.fallbackDescription,
        now: septNow,
      });
      assert.ok(meta.title.length <= 60, `${lang}/${page} title ${meta.title.length}: ${meta.title}`);
      assert.ok(meta.description.length <= 155, `${lang}/${page} desc ${meta.description.length}: ${meta.description}`);
      assert.ok(!meta.title.endsWith('…'), `${lang}/${page} title unexpectedly truncated: ${meta.title}`);
      assert.ok(!meta.description.endsWith('…'), `${lang}/${page} desc unexpectedly truncated: ${meta.description}`);
    }
  }

  // Regular-only (missing diesel) omits diesel cleanly
  const regularOnly = buildGasSeoMeta({
    ...fallbackStation,
    prices: { regular: '129.9', diesel: '0.00', lastUpdatedAt: new Date(now - 3600000).toISOString() },
  });
  assert.equal(regularOnly.hasPrice, true);
  assert.ok(regularOnly.description.includes('129.9¢/L') && !regularOnly.description.includes('0.00') && !regularOnly.description.includes('Diesel'));

  // Expired (> 45d), unknown timestamp, missing or zero regular all fall back cleanly
  const fallbacks = [
    { regular: '119.9', diesel: '199.9', lastUpdatedAt: new Date(now - 46 * DAY_MS).toISOString() },
    { regular: '119.9', diesel: '199.9', lastUpdatedAt: null },
    { regular: '119.9', diesel: '199.9', lastUpdatedAt: new Date(now + DAY_MS).toISOString() },
    { regular: '0.00', diesel: '199.9', lastUpdatedAt: new Date(now - 1000).toISOString() },
    { regular: null, diesel: null, lastUpdatedAt: new Date(now - 1000).toISOString() },
  ];
  for (const prices of fallbacks) {
    const meta = buildGasSeoMeta({ ...fallbackStation, prices });
    assert.equal(meta.hasPrice, false);
    assert.equal(meta.title, fallbackStation.fallbackTitle);
    assert.equal(meta.description, fallbackStation.fallbackDescription);
  }
});

test('real English/French pages disclose old or unknown prices without changing source data', async () => {
  const root = path.resolve(__dirname, '..');
  const tempRoot = path.resolve(os.tmpdir());
  const dataDir = await fs.mkdtemp(path.join(tempRoot, 'lnm-price-check-'));
  await fs.writeFile(path.join(dataDir, 'admin-users.json'), JSON.stringify([{ id:'disabled-fixture', username:'disabled-fixture', isActive:false, role:'viewer', passwordHash:'not-an-authentication-credential' }]));
  const source = { regular:'123.4', premium:'145.6', dyedDiesel:'111.1', diesel:'134.5', updatedLabel:'Updated today', lastUpdatedAt:'2026-10-06T01:30:00Z' };
  const priceFile = path.join(dataDir, 'gas-prices.json');
  const writePrices = async data => fs.writeFile(priceFile, JSON.stringify(data));
  await writePrices(source);
  const env = Object.fromEntries(['PATH','SystemRoot','WINDIR','TEMP','TMP'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
  Object.assign(env, { PORT:'0', HOST:'127.0.0.1', DATA_DIR:dataDir, COOKIE_SECRET:'synthetic-local-price-check', NODE_ENV:'test' });
  const child = spawn(process.execPath, ['server.js'], { cwd:root, windowsHide:true, env, stdio:['ignore','pipe','pipe'] });
  const exited = new Promise(resolve => child.once('exit', resolve));
  let output = '';
  child.stdout.on('data', bytes=>{ output = (output + bytes).slice(-20000); });
  child.stderr.on('data', bytes=>{ output = (output + bytes).slice(-20000); });
  try {
    const port = await new Promise((resolve,reject)=>{
      const timeout = setTimeout(()=>reject(new Error('Fixture server did not start: '+output)), 15000);
      const inspect = bytes=>{ const match=String(bytes).match(/listening on (\d+)/); if(match){clearTimeout(timeout);resolve(Number(match[1]));} };
      child.stdout.on('data', inspect);
      child.once('error', error=>{clearTimeout(timeout);reject(error);});
      child.once('exit', ()=>{clearTimeout(timeout);reject(new Error('Fixture server exited before readiness'));});
    });
    assert.ok(port > 0);
    const get = async route=>{
      const response=await fetch(`http://127.0.0.1:${port}${route}`,{signal:AbortSignal.timeout(15000)});
      assert.equal(response.status,200,route);
      return response.text();
    };
    for (const route of ['/', '/?lang=fr', '/gas-station-deseronto']) {
      const html=await get(route);
      assert.ok(html.includes(route==='/?lang=fr' ? 'au moins 24 heures' : 'at least 24 hours ago'),route);
      assert.ok(html.includes('tel:+16133962224'));
      assert.doesNotMatch(html, /Today(?:'|&#39;|&#x27;)s Gas Prices|Prix de l'essence aujourd'hui|Updated today/);
      assert.ok(html.includes('123.4'), 'posted value remains visible');
    }
    assert.deepEqual(JSON.parse(await fs.readFile(priceFile,'utf8')),source,'public reads preserve the recorded prices and timestamp');
    const unknown = {...source,lastUpdatedAt:null};
    await writePrices(unknown);
    const unknownHtml=await get('/');
    assert.ok(unknownHtml.includes('Update time unconfirmed') && unknownHtml.includes('Call for current prices'));
    assert.ok(!unknownHtml.includes('Updated today'));
    await writePrices({...source,lastUpdatedAt:new Date(Date.now()+86400000).toISOString()});
    assert.ok((await get('/?lang=fr')).includes('Date de mise à jour non confirmée'));
    await writePrices({...source,lastUpdatedAt:new Date().toISOString()});
    const recent=await get('/');
    const blogHtml=await get('/blog/cheapest-gas-prices-deseronto-tyendinaga-near-401');
    assert.ok(blogHtml.includes('Check Posted Fuel Prices'));
    assert.ok(blogHtml.includes('Cheapest Gas Prices in Deseronto &amp; Tyendinaga (Hwy 401)'));
    assert.ok(recent.includes('Prices can change') && !recent.includes('at least 24 hours ago'));

    const decode = s =>
      s
        .replaceAll('&amp;', '&')
        .replaceAll('&#39;', "'")
        .replaceAll('&quot;', '"')
        .replaceAll('&lt;', '<')
        .replaceAll('&gt;', '>');
    const extractMeta = html => {
      const title = decode((html.match(/<title>([^<]+)<\/title>/) || [])[1] || '');
      const desc = decode((html.match(/<meta name="description" content="([^"]+)"/) || [])[1] || '');
      const ldMatch = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
      const jsonLd = ldMatch ? JSON.parse(ldMatch[1]) : null;
      return { title, desc, jsonLd };
    };

    const homeEn = extractMeta(recent);
    assert.ok(homeEn.title.length >= 50 && homeEn.title.length <= 60, `home title length: ${homeEn.title.length}`);
    assert.ok(homeEn.title.includes('Tyendinaga & Deseronto Gas Prices'));
    assert.ok(homeEn.title.includes('123.4¢/L'), `expected live price in home title: ${homeEn.title}`);
    assert.ok(homeEn.desc.length <= 155, `home desc length: ${homeEn.desc.length}`);
    assert.ok(homeEn.desc.includes('123.4¢/L') && homeEn.desc.includes('134.5¢/L') && homeEn.desc.includes('Hwy 49') && homeEn.desc.includes('Hwy 401'));

    const stationEn = extractMeta(await get('/gas-station-deseronto'));
    assert.ok(stationEn.title.length >= 45 && stationEn.title.length <= 60, `station title length: ${stationEn.title.length}`);
    assert.ok(stationEn.title.startsWith('Deseronto Gas Prices Today (123.4¢/L)'));
    assert.ok(!stationEn.title.startsWith('Tyendinaga & Deseronto Gas Prices'));
    assert.ok(stationEn.desc.length <= 155, `station desc length: ${stationEn.desc.length}`);
    assert.ok(stationEn.desc.includes('123.4¢/L') && stationEn.desc.includes('134.5¢/L'));
    assert.ok(stationEn.desc.includes('39–43 Dundas St') && stationEn.desc.includes('6am–10pm'));

    // Stale (14 days old, within 45d window) keeps posted price without saying "Today"
    await writePrices({ ...source, lastUpdatedAt: new Date(Date.now() - 14 * DAY_MS).toISOString() });
    const postedStation = extractMeta(await get('/gas-station-deseronto'));
    assert.ok(postedStation.title.length <= 60 && postedStation.title.includes('123.4¢/L') && !postedStation.title.includes('Today'));
    assert.ok(postedStation.desc.length <= 155 && postedStation.desc.includes('123.4¢/L') && postedStation.desc.includes('134.5¢/L'));

    // Missing price falls back to static title/description without showing 0.00
    await writePrices({ ...source, regular: '0.00', lastUpdatedAt: new Date().toISOString() });
    const fallbackHomeEn = extractMeta(await get('/'));
    assert.ok(fallbackHomeEn.title.length <= 60 && !fallbackHomeEn.title.includes('0.00'));
    assert.ok(fallbackHomeEn.desc.length <= 155 && fallbackHomeEn.desc.toLowerCase().includes('view posted gas and diesel prices and their update date'));
    await writePrices({ ...source, lastUpdatedAt: new Date().toISOString() });

    const cheapGasMeta = extractMeta(blogHtml);
    assert.ok(cheapGasMeta.title.length <= 60, `cheap-gas blog title length: ${cheapGasMeta.title.length}`);
    assert.ok(cheapGasMeta.desc.length <= 156, `cheap-gas blog desc length: ${cheapGasMeta.desc.length}`);
    assert.ok(Array.isArray(cheapGasMeta.jsonLd), 'blog post jsonLd should be an array');
    const cheapGasFaqLd = cheapGasMeta.jsonLd.find(entry => entry && entry['@type'] === 'FAQPage');
    assert.ok(cheapGasFaqLd && Array.isArray(cheapGasFaqLd.mainEntity) && cheapGasFaqLd.mainEntity.length >= 3);
    for (const q of cheapGasFaqLd.mainEntity) {
      assert.ok(decode(blogHtml).includes(q.name), `visible FAQ missing question: ${q.name}`);
    }

    const sitemapXml = await get('/sitemap.xml');
    const sitemapPaths = [...sitemapXml.matchAll(/<loc>https:\/\/www\.lnmenterprises\.ca([^<]*)<\/loc>/g)].map(m => m[1] || '/');
    assert.ok(sitemapPaths.length >= 19, `expected >= 19 sitemap URLs, got ${sitemapPaths.length}`);
    for (const route of sitemapPaths) {
      const html = await get(route);
      const meta = extractMeta(html);
      assert.ok(meta.title.length > 0 && meta.title.length <= 60, `${route} title length ${meta.title.length}: ${meta.title}`);
      assert.ok(meta.desc.length > 0 && meta.desc.length <= 156, `${route} desc length ${meta.desc.length}: ${meta.desc}`);
      assert.ok(meta.jsonLd, `${route} missing JSON-LD`);
      if (route.startsWith('/blog/')) {
        const ldList = Array.isArray(meta.jsonLd) ? meta.jsonLd : [meta.jsonLd];
        const faqNode = ldList.find(entry => entry && entry['@type'] === 'FAQPage');
        assert.ok(faqNode && faqNode.mainEntity.length >= 3, `${route} missing FAQPage JSON-LD`);
      }
    }

    const llmsTxt = await get('/llms.txt');
    assert.ok(llmsTxt.includes('/gas-station-deseronto'));
    assert.ok(llmsTxt.includes('/blog/cheapest-gas-prices-deseronto-tyendinaga-near-401'));

    const homeFr = extractMeta(await get('/?lang=fr'));
    assert.ok(homeFr.title.length <= 60, `home FR title length: ${homeFr.title.length}`);
    assert.ok(homeFr.desc.length <= 156, `home FR desc length: ${homeFr.desc.length}`);

    const stationFr = extractMeta(await get('/gas-station-deseronto?lang=fr'));
    assert.ok(stationFr.title.length <= 60, `station FR title length: ${stationFr.title.length}`);
    assert.ok(stationFr.desc.length <= 156, `station FR desc length: ${stationFr.desc.length}`);

    const blogFr = extractMeta(await get('/blog/cheapest-gas-prices-deseronto-tyendinaga-near-401?lang=fr'));
    assert.ok(blogFr.title.length <= 60, `blog FR title length: ${blogFr.title.length}`);
    assert.ok(blogFr.desc.length <= 156, `blog FR desc length: ${blogFr.desc.length}`);

    // Without GAS_PRICE_SYNC_SECRET configured, POST /api/gas-prices fails closed (503)
    const unconfigured = await fetch(`http://127.0.0.1:${port}/api/gas-prices`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer any-token-value-1234567890' },
      body: JSON.stringify({ regular: '119.9' }),
      signal: AbortSignal.timeout(15000),
    });
    assert.equal(unconfigured.status, 503);
  } finally {
    child.kill();
    await exited;
    const relative = path.relative(tempRoot,path.resolve(dataDir));
    if (relative.startsWith('..') || path.isAbsolute(relative) || !relative.startsWith('lnm-price-check-')) throw new Error('Refusing unexpected cleanup path');
    await fs.rm(dataDir,{recursive:true,force:true});
  }
});

test('POST /api/gas-prices validates bearer secret, rejects bad input, updates board and audits', async () => {
  const root = path.resolve(__dirname, '..');
  const tempRoot = path.resolve(os.tmpdir());
  const dataDir = await fs.mkdtemp(path.join(tempRoot, 'lnm-price-sync-'));
  await fs.writeFile(path.join(dataDir, 'admin-users.json'), JSON.stringify([{ id:'disabled-fixture', username:'disabled-fixture', isActive:false, role:'viewer', passwordHash:'not-an-authentication-credential' }]));
  const initial = { regular:'119.9', premium:'149.9', dyedDiesel:'189.9', diesel:'199.9', updatedLabel:'Nov 24, 2026', lastUpdatedAt:'2026-11-24T15:17:09.972Z' };
  await fs.writeFile(path.join(dataDir, 'gas-prices.json'), JSON.stringify(initial));
  const syncSecret = 'synthetic-test-gas-sync-secret-32chars';
  const env = Object.fromEntries(['PATH','SystemRoot','WINDIR','TEMP','TMP'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
  Object.assign(env, { PORT:'0', HOST:'127.0.0.1', DATA_DIR:dataDir, COOKIE_SECRET:'synthetic-local-price-sync', GAS_PRICE_SYNC_SECRET:syncSecret, NODE_ENV:'test' });
  const child = spawn(process.execPath, ['server.js'], { cwd:root, windowsHide:true, env, stdio:['ignore','pipe','pipe'] });
  const exited = new Promise(resolve => child.once('exit', resolve));
  let output = '';
  child.stdout.on('data', bytes=>{ output = (output + bytes).slice(-20000); });
  child.stderr.on('data', bytes=>{ output = (output + bytes).slice(-20000); });
  try {
    const port = await new Promise((resolve,reject)=>{
      const timeout = setTimeout(()=>reject(new Error('Fixture server did not start: '+output)), 15000);
      const inspect = bytes=>{ const match=String(bytes).match(/listening on (\d+)/); if(match){clearTimeout(timeout);resolve(Number(match[1]));} };
      child.stdout.on('data', inspect);
      child.once('error', error=>{clearTimeout(timeout);reject(error);});
      child.once('exit', ()=>{clearTimeout(timeout);reject(new Error('Fixture server exited before readiness'));});
    });
    const post = (body, token = syncSecret) => fetch(`http://127.0.0.1:${port}/api/gas-prices`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });

    // Unauthorized without token or with wrong token
    assert.equal((await post({ regular: '119.9' }, '')).status, 401);
    assert.equal((await post({ regular: '119.9' }, 'wrong-secret-token-value-123456')).status, 401);

    // Rejects invalid regular or out-of-range grades
    for (const bad of [{}, { regular: '0.00' }, { regular: '999.9' }, { regular: '119.9', diesel: '-5' }, { regular: '119.9<script>' }]) {
      assert.equal((await post(bad)).status, 400, `expected 400 for ${JSON.stringify(bad)}`);
    }

    // Valid full sync updates gas-prices.json, stamps fresh lastUpdatedAt, preserves omitted grades, writes audit log
    const res1 = await post({ regular: '119.9', premium: '149.9', diesel: '205.9', dyedDiesel: '195.9', source: 'wiztec-ohwista' });
    assert.equal(res1.status, 200);
    const data1 = await res1.json();
    assert.equal(data1.ok, true);
    assert.equal(data1.changed, true);
    assert.equal(data1.prices.regular, '119.9');
    assert.equal(data1.prices.diesel, '205.9');
    assert.equal(data1.prices.dyedDiesel, '195.9');
    assert.equal(priceFreshness(data1.prices).state, 'recent');

    // Partial sync (only regular) preserves previously synced premium/diesels and reports changed=false
    const res2 = await post({ regular: '119.9', source: 'wiztec-ohwista' });
    assert.equal(res2.status, 200);
    const data2 = await res2.json();
    assert.equal(data2.changed, false);
    assert.equal(data2.prices.diesel, '205.9');
    assert.equal(data2.prices.dyedDiesel, '195.9');

    // Public GET and HTML immediately reflect updated fresh prices
    const getApi = await fetch(`http://127.0.0.1:${port}/api/gas-prices`);
    assert.equal(getApi.status, 200);
    assert.match(getApi.headers.get('cache-control') || '', /no-store/);
    const live = await getApi.json();
    assert.equal(live.diesel, '205.9');
    assert.equal(live.dyedDiesel, '195.9');

    const stationHtml = await (await fetch(`http://127.0.0.1:${port}/gas-station-deseronto`)).text();
    assert.ok(stationHtml.includes('Deseronto Gas Prices Today (119.9¢/L)'));
    assert.ok(stationHtml.includes('205.9'));
    assert.ok(stationHtml.includes('195.9'));

    const audit = JSON.parse(await fs.readFile(path.join(dataDir, 'audit-log.json'), 'utf8'));
    assert.equal(audit.length, 2);
    assert.equal(audit[0].adminUsername, 'sync:wiztec-ohwista');
    assert.equal(audit[0].actionType, 'sync-update');
    assert.equal(audit[1].actionType, 'sync-refresh');
  } finally {
    child.kill();
    await exited;
    const relative = path.relative(tempRoot,path.resolve(dataDir));
    if (relative.startsWith('..') || path.isAbsolute(relative) || !relative.startsWith('lnm-price-sync-')) throw new Error('Refusing unexpected cleanup path');
    await fs.rm(dataDir,{recursive:true,force:true});
  }
});
