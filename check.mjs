#!/usr/bin/env node
// SwitchProof check: free single-store version. MIT License, see LICENSE.
// Fleet check: one GET per storefront page. No browser, no page scripts run,
// no cart, checkout or admin requests. Reads the HTML Shopify serves to shoppers.
const norm = x => String(x ?? '').replace(/\s+/g, ' ').trim();

export const VERSION = '0.3.0';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 SwitchProof/0.3';
const RESERVED = /\.(local|internal|localhost|lan|home|arpa|test|invalid|example|onion)$/i;
const HOST = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const MAX_HTML = 6_000_000;

export const STATUS = {
  'at-risk':   {label: 'At risk',       tone: 'missing',   rank: 0, help: 'Loads only through a script tag. Shopify stops loading script tags on March 1, 2027, so this store loses the feature unless the merchant turns on your app embed.'},
  double:      {label: 'Double load',   tone: 'uncertain', rank: 1, help: 'Loads through the script tag and the app embed. Shopify warns this can render UI twice or double-count events. Delete the script tag once the embed is confirmed.'},
  'theme-code':{label: 'Theme code',    tone: 'uncertain', rank: 2, help: 'A copy of your script is hard-coded in the theme. It keeps loading after the cutoff, but it sits outside your app and stays after an uninstall.'},
  migrated:    {label: 'Migrated',      tone: 'seen',      rank: 3, help: 'Your app embed is active on the published theme and no script tag was found.'},
  absent:      {label: 'Not detected',  tone: 'muted',     rank: 4, help: 'Neither path appeared on this page. The app may be uninstalled, or it may only load on other templates. Try --path with a product page.'},
  locked:      {label: 'Password page', tone: 'muted',     rank: 5, help: 'The storefront is password protected, so its theme output is not public.'},
  blocked:     {label: 'Blocked',       tone: 'muted',     rank: 6, help: 'The store refused an automated request. Retry later, or use the Context.dev fallback.'},
  'not-shopify':{label: 'Not Shopify',  tone: 'muted',     rank: 7, help: 'No Shopify storefront markers on this address.'},
  error:       {label: 'Error',         tone: 'muted',     rank: 8, help: 'The request failed or returned an HTTP error.'},
  invalid:     {label: 'Invalid row',   tone: 'muted',     rank: 9, help: 'The input row is not a usable public store address.'},
};

// ---------- input ----------
export function parseCSV(text) {
  const rows = []; let row = [], cell = '', quoted = false;
  text = String(text).replace(/^\uFEFF/, '');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(v => v.trim() !== ''));
}

const ADDRESS_COLUMNS = ['store', 'url', 'domain', 'shop', 'website', 'myshopify_domain', 'primary_domain', 'host'];
// Accepts a CSV with a header row, a plain list (one address per line) or a JSON array.
export function readList(text, name = '') {
  const trimmed = String(text).trim();
  if (name.endsWith('.json') || trimmed.startsWith('[')) {
    const data = JSON.parse(trimmed);
    if (!Array.isArray(data)) throw Error('A JSON list must be an array of addresses or objects.');
    return data.map((v, i) => typeof v === 'string'
      ? {line: i + 1, input: v, meta: {}}
      : {line: i + 1, input: String(ADDRESS_COLUMNS.map(k => v?.[k]).find(Boolean) ?? ''), meta: Object.fromEntries(Object.entries(v ?? {}).filter(([, x]) => typeof x !== 'object'))});
  }
  const table = parseCSV(trimmed);
  if (!table.length) return [];
  const head = table[0].map(h => h.trim().toLowerCase().replace(/[\s-]+/g, '_'));
  const col = ADDRESS_COLUMNS.map(k => head.indexOf(k)).find(i => i >= 0);
  if (col === undefined) return table.map((r, i) => ({line: i + 1, input: r[0], meta: {}}));
  return table.slice(1).map((r, i) => ({line: i + 2, input: r[col] ?? '', meta: Object.fromEntries(head.map((h, j) => [h, r[j] ?? '']).filter(([h]) => h && h !== head[col]))}));
}

export function normalize(raw, path = '/') {
  let s = norm(raw);
  if (!s) return {ok: false, reason: 'Empty address'};
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = 'https://' + s;
  let u; try { u = new URL(s); } catch { return {ok: false, reason: 'Not a web address'}; }
  if (!['https:', 'http:'].includes(u.protocol)) return {ok: false, reason: 'Only web addresses are supported'};
  if (u.username || u.password) return {ok: false, reason: 'Remove credentials from the address'};
  if (u.port) return {ok: false, reason: 'Remove the port from the address'};
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  if (!HOST.test(host) || RESERVED.test(host)) return {ok: false, reason: 'Not a public hostname'};
  return {ok: true, host, url: `https://${host}${path}`};
}

export function checkPath(p = '/') {
  if (!/^\/[A-Za-z0-9/_.-]*$/.test(p) || /\/(cart|checkout|checkouts|account|admin|apps|password)(\/|$)/.test(p) || p.includes('..')) throw Error('--path must be a storefront path such as / or /products/handle, without a query.');
  return p;
}

// ---------- patterns ----------
export function matcher(patterns = []) {
  const tests = patterns.filter(Boolean).map(p => {
    const re = /^\/(.+)\/([a-z]*)$/i.exec(p);
    if (re) return s => new RegExp(re[1], re[2].includes('i') ? re[2] : re[2] + 'i').test(s);
    if (p.trim().length < 4) throw Error(`Pattern "${p}" is too short. Use a distinctive part of your script URL or extension handle.`);
    if (/^(https?:)?\/*(cdn\.shopify\.com|shopify|cloudfront\.net|herokuapp\.com)\/?$/i.test(p.trim())) throw Error(`Pattern "${p}" matches other apps. Use your own path or file name.`);
    const low = p.trim().toLowerCase();
    return s => s.toLowerCase().includes(low);
  });
  const fn = s => tests.some(t => t(s));
  fn.empty = !tests.length;
  return fn;
}

// ---------- HTML evidence ----------
const abs = u => u.replace(/\\\//g, '/').replace(/&amp;/g, '&').replace(/^\/\//, 'https://');
const unique = list => [...new Set(list)];
export const stripQuery = u => u.split(/[?#]/)[0];

export function loaderUrls(html) {
  const out = [];
  for (const m of html.matchAll(/function asyncLoad\(\)\s*\{[\s\S]{0,600}?var\s+urls\s*=\s*(\[[^\r\n]*?\])\s*;/g)) {
    try { const v = JSON.parse(m[1]); if (Array.isArray(v)) out.push(...v.filter(x => typeof x === 'string').map(abs)); } catch {}
  }
  return unique(out);
}
export function appBlocks(html) {
  return unique([...html.matchAll(/BEGIN app block:\s*(shopify:\/\/apps\/[^\s<>()]+)/g)].map(m => m[1]));
}
export function extensionAssets(html) {
  return unique((html.match(/(?:https?:)?(?:\/|\\\/){2}cdn\.shopify\.com(?:\/|\\\/)extensions(?:\/|\\\/)[^"'\s<>)\\]+(?:\\\/[^"'\s<>)\\]+)*/g) || []).map(abs).map(stripQuery));
}
export const scriptSourceList = html => [...html.matchAll(/<script\b[^>]*?\ssrc\s*=\s*["']([^"']+)["']/gi)].map(m => abs(m[1]));
export const scriptSources = html => unique(scriptSourceList(html));
export function shopInfo(html) {
  const shop = html.match(/Shopify\.shop\s*=\s*"([a-z0-9][a-z0-9-]*\.myshopify\.com)"/i)?.[1]?.toLowerCase() || null;
  let theme = null;
  const t = html.match(/Shopify\.theme\s*=\s*(\{[^\n]*?\});/);
  if (t) { try { const o = JSON.parse(t[1]); theme = {name: String(o.name ?? ''), id: o.id ?? null, role: o.role ?? null, schema: o.schema_name ?? null}; } catch {} }
  const shopify = Boolean(shop || theme || /cdn\.shopify\.com\/s\/files|Shopify\.routes|shopify-features|\/cdn\/shop\//.test(html));
  return {shop, theme, shopify};
}
const CHALLENGE = /cf-chl-|challenge-platform|Just a moment\.\.\.|Your connection needs to be verified|captcha-delivery|px-captcha/i;

export function classify(page, cfg) {
  const base = {http: page.http ?? null, finalUrl: page.finalUrl ?? null, via: page.via ?? 'direct', ms: page.ms ?? null, rendered: Boolean(page.rendered)};
  if (page.error) return {...base, status: page.blocked ? 'blocked' : 'error', reason: page.error};
  if ([401, 403, 429, 503].includes(page.http) || (page.http === 200 && CHALLENGE.test(page.html.slice(0, 20000)) && !/Shopify\.shop/.test(page.html))) return {...base, status: 'blocked', reason: `The store answered HTTP ${page.http} to an automated request.`};
  if (page.http >= 400) return {...base, status: 'error', reason: `HTTP ${page.http}`};
  let path = '/'; try { path = new URL(page.finalUrl).pathname; } catch {}
  const info = shopInfo(page.html);
  if (/^\/password\/?$/.test(path)) return {...base, status: 'locked', shop: info.shop, reason: 'Redirected to the storefront password page.'};
  if (!info.shopify) return {...base, status: 'not-shopify', reason: 'No Shopify storefront markers in the page.'};
  const loader = loaderUrls(page.html);
  const legacy = loader.filter(u => cfg.script(u));
  const embedEvidence = [...appBlocks(page.html), ...extensionAssets(page.html)].filter(u => cfg.embed(u));
  const markers = (cfg.markers || []).filter(m => page.html.includes(m)).map(m => 'marker: ' + m);
  const embed = [...embedEvidence, ...markers];
  // Shopify's loader adds script tags at runtime, so in served HTML every matching <script src> is theme code.
  // Rendered HTML (the Context.dev fallback) also contains the copy the loader injected, so discount one per loader entry.
  const loaderSet = new Set(loader.map(stripQuery)), seen = new Map();
  for (const u of scriptSourceList(page.html)) if (cfg.script(u) && !/cdn\.shopify\.com\/extensions\//.test(u)) seen.set(stripQuery(u), (seen.get(stripQuery(u)) || 0) + 1);
  const theme = [...seen].filter(([u, n]) => n - (page.rendered && loaderSet.has(u) ? 1 : 0) > 0).map(([u]) => u);
  const notes = [];
  let status;
  if (legacy.length && embed.length) status = 'double';
  else if (legacy.length && theme.length) { status = 'theme-code'; notes.push('The script tag and the theme copy both load today, so the script runs twice until the cutoff.'); }
  else if (legacy.length) status = 'at-risk';
  else if (embed.length) { status = 'migrated'; if (theme.length) notes.push('A hard-coded copy is also in the theme.'); }
  else if (theme.length) status = 'theme-code';
  else status = 'absent';
  if (legacy.length > 1) notes.push(`${legacy.length} matching script tags.`);
  if (loader.length && !legacy.length && cfg.script.empty) notes.push('No --script pattern was given.');
  return {...base, status, shop: info.shop, theme: info.theme, legacy: legacy.map(stripQuery), embed, themeCode: theme.map(stripQuery), loaderCount: loader.length, notes, reason: STATUS[status].help};
}

export function activationLink(shop, cfg) {
  if (!shop || !cfg.clientId || !cfg.handle) return null;
  const template = cfg.template ? `&template=${encodeURIComponent(cfg.template)}` : '';
  return `https://${shop}/admin/themes/current/editor?context=apps${template}&activateAppId=${encodeURIComponent(cfg.clientId)}/${encodeURIComponent(cfg.handle)}`;
}
export function checkAppIds(cfg) {
  if (cfg.clientId && !/^[A-Za-z0-9_-]{8,64}$/.test(cfg.clientId)) throw Error('--client-id should be your app\'s client_id (api_key) from shopify.app.toml.');
  if (cfg.handle && !/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(cfg.handle)) throw Error('--handle is the app embed block file name without .liquid, for example app-embed.');
  if (cfg.template && !['product', 'collection', 'article', 'blog', 'index'].includes(cfg.template)) throw Error('--template must be product, collection, article, blog or index.');
}

// ---------- fetching ----------
async function readCapped(res) {
  if (!res.body) return '';
  const reader = res.body.getReader(); const chunks = []; let size = 0;
  for (;;) {
    const {done, value} = await reader.read();
    if (done) break;
    size += value.length; chunks.push(value);
    if (size > MAX_HTML) { await reader.cancel(); break; }
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function fetchDirect(url, {timeout = 20000, fetchImpl = fetch} = {}) {
  const t0 = performance.now();
  try {
    const res = await fetchImpl(url, {redirect: 'follow', headers: {'user-agent': UA, accept: 'text/html,application/xhtml+xml', 'accept-language': 'en-US,en;q=0.8'}, signal: AbortSignal.timeout(timeout)});
    const type = res.headers.get('content-type') || '';
    const html = /html/i.test(type) || !type ? await readCapped(res) : (await res.body?.cancel(), '');
    return {http: res.status, finalUrl: res.url || url, html, ms: Math.round(performance.now() - t0), via: 'direct'};
  } catch (e) {
    const timedOut = e.name === 'TimeoutError' || e.name === 'AbortError';
    return {error: timedOut ? `No response within ${Math.round(timeout / 1000)}s` : `Network error: ${e.cause?.code || e.message}`.slice(0, 160), ms: Math.round(performance.now() - t0), via: 'direct'};
  }
}

// Optional fallback for stores that refuse direct requests. Uses the buyer's own
// Context.dev key (https://context.dev) and sends only the public storefront URL.
export async function fetchContext(url, key, {timeout = 45000, fetchImpl = fetch} = {}) {
  const t0 = performance.now();
  try {
    const res = await fetchImpl('https://api.context.dev/v1/web/scrape', {method: 'POST', headers: {'content-type': 'application/json', authorization: `Bearer ${key}`}, body: JSON.stringify({url, formats: {html: true}}), signal: AbortSignal.timeout(timeout)});
    if (!res.ok) return {error: `Context.dev answered HTTP ${res.status}`, via: 'context.dev', ms: Math.round(performance.now() - t0)};
    const data = await res.json();
    const html = typeof data.html === 'string' ? data.html : data.html?.data ?? data.data?.html ?? '';
    if (!html) return {error: 'Context.dev returned no HTML', via: 'context.dev', ms: Math.round(performance.now() - t0)};
    return {http: 200, finalUrl: data.url || data.metadata?.url || url, html, rendered: true, via: 'context.dev', receipt: data.request_id ?? res.headers.get('x-request-id') ?? null, ms: Math.round(performance.now() - t0)};
  } catch (e) {
    return {error: `Context.dev request failed: ${e.message}`.slice(0, 160), via: 'context.dev', ms: Math.round(performance.now() - t0)};
  }
}

export async function checkStore(target, cfg, io = {}) {
  let page = await fetchDirect(target.url, io);
  if (page.http === 429 || page.http === 503 || page.error) {
    await new Promise(r => setTimeout(r, io.retryDelay ?? 4000));
    page = await fetchDirect(target.url, io);
  }
  let result = classify(page, cfg);
  if (result.status === 'blocked' && cfg.contextKey) {
    const viaContext = await fetchContext(target.url, cfg.contextKey, io);
    if (!viaContext.error) result = {...classify(viaContext, cfg), receipt: viaContext.receipt, directHttp: page.http ?? null};
    else result.notes = [...(result.notes || []), viaContext.error];
  }
  return result;
}


// ---------- single-store command ----------
const argv = process.argv.slice(2);
const opt = name => { const out = []; argv.forEach((a, i) => { if (a === name && argv[i + 1]) out.push(...argv[i + 1].split(',')); else if (a.startsWith(name + '=')) out.push(...a.slice(name.length + 1).split(',')); }); return out.map(s => s.trim()).filter(Boolean); };
const store = argv.find((a, i) => !a.startsWith('--') && !['--script', '--embed', '--path'].includes(argv[i - 1]));
if (!store) {
  console.log(`SwitchProof check (free, one store)

  node check.mjs https://a-store-with-your-app.com
      lists the script tags, theme app extension assets and app block markers on the page

  node check.mjs https://a-store-with-your-app.com --script cdn.yourapp.com/app.js --embed yourapp-embed
      says whether that store is at risk on March 1, 2027

  Options: --path /products/handle to check a product page instead of the home page.
  Checking a whole install list with CSV, activation links and merchant notices: https://payhip.com/b/z1LVw`);
  process.exit(0);
}
try {
  const target = normalize(store, checkPath(opt('--path')[0] || '/'));
  if (!target.ok) throw Error(target.reason);
  const page = await fetchDirect(target.url);
  if (page.error) throw Error(page.error);
  const info = shopInfo(page.html || '');
  console.log(`${target.url}  HTTP ${page.http}${page.finalUrl && page.finalUrl !== target.url ? '  (ended at ' + page.finalUrl + ')' : ''}`);
  if (info.shopify) console.log(`Store ID: ${info.shop || 'not shown'}   Live theme: ${info.theme ? info.theme.name + ' (' + info.theme.id + ')' : 'not shown'}`);
  const script = opt('--script'), embed = opt('--embed');
  if (!script.length && !embed.length) {
    const show = (t, l) => { console.log(`\n${t} (${l.length})`); for (const u of l) console.log('  ' + stripQuery(u)); if (!l.length) console.log('  none'); };
    show('Script tags in the legacy loader', loaderUrls(page.html));
    show('App embed and app block markers', appBlocks(page.html));
    show('Theme app extension assets', extensionAssets(page.html));
    console.log('\nRun again with --script <part of your script URL> --embed <your extension handle> for a verdict.');
  } else {
    const r = classify(page, {script: matcher(script), embed: matcher(embed), markers: []});
    console.log(`\n${STATUS[r.status].label}: ${['locked','blocked','not-shopify','error'].includes(r.status) ? r.reason : STATUS[r.status].help}`);
    for (const [t, l] of [['Script tag', r.legacy], ['App embed', r.embed], ['Theme code', r.themeCode]]) if (l?.length) console.log(`  ${t}: ${l.join(', ')}`);
    for (const n of r.notes || []) console.log('  ' + n);
    console.log('\nChecking every store that installed your app, with activation links and merchant notices: https://payhip.com/b/z1LVw');
  }
} catch (e) { console.error('SwitchProof:', e.message); process.exitCode = 1; }
