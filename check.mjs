#!/usr/bin/env node
// SwitchProof check: the free single-store edition. MIT License, see LICENSE.
// One GET per storefront page. No browser, no page scripts, no cart, checkout or admin requests.
// Generated from the SwitchProof engine. The full edition checks a whole install list:
// https://payhip.com/b/z1LVw
const norm = x => String(x ?? '').replace(/\s+/g, ' ').trim();

export const VERSION = '0.4.4';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 SwitchProof/0.4';
const RESERVED = /\.(local|internal|localhost|lan|home|arpa|test|invalid|example|onion)$/i;
const HOST = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const MAX_HTML = 6_000_000;
const sleep = ms => ms > 0 ? new Promise(r => setTimeout(r, ms)) : Promise.resolve();

// group: which report filter a status belongs to. "other" = could not be read, "skipped" = row not counted.
export const STATUS = {
  'at-risk':    {label: 'At risk',       tone: 'missing',   rank: 0,  group: 'at-risk',    help: 'Loads only through a script tag. Shopify stops loading script tags on March 1, 2027, so this store loses the feature unless the merchant turns on your app embed.'},
  double:       {label: 'Double load',   tone: 'uncertain', rank: 1,  group: 'double',     help: 'Loads through the script tag and the app embed. Shopify warns this can render UI twice or double-count events. Delete the script tag once the embed is confirmed.'},
  'theme-code': {label: 'Theme code',    tone: 'uncertain', rank: 2,  group: 'theme-code', help: 'A copy of your script is hard-coded in the theme. It keeps loading after the cutoff, but it sits outside your app and stays after an uninstall.'},
  migrated:     {label: 'Migrated',      tone: 'seen',      rank: 3,  group: 'migrated',   help: 'Your app embed is active on the published theme and no script tag was found.'},
  absent:       {label: 'Not detected',  tone: 'muted',     rank: 4,  group: 'absent',     help: 'Neither path appeared on the checked page. The app may be uninstalled, or it may only load on other templates. Try --page product.'},
  'home-only':  {label: 'Home only',     tone: 'uncertain', rank: 5,  group: 'other',      help: 'The product page could not be checked. The home page alone cannot confirm a product-page installation.'},
  unavailable:  {label: 'Unavailable',   tone: 'muted',     rank: 5,  group: 'other',      help: 'Shopify answers "This store is currently unavailable" at this address. The store is closed or paused, or the address no longer points to a store.'},
  locked:       {label: 'Password page', tone: 'muted',     rank: 6,  group: 'other',      help: 'The storefront is password protected, so its theme output is not public.'},
  blocked:      {label: 'Blocked',       tone: 'muted',     rank: 7,  group: 'other',      help: 'The store refused an automated request. Retry later, or use the Context.dev fallback.'},
  'not-shopify':{label: 'No theme',      tone: 'muted',     rank: 8,  group: 'other',      help: 'No Shopify Online Store theme on this page. The site is not on Shopify, or it is a headless storefront, where script tags and app embeds never run.'},
  error:        {label: 'Error',         tone: 'muted',     rank: 9,  group: 'other',      help: 'The request failed or returned an HTTP error.'},
  duplicate:    {label: 'Same store',    tone: 'muted',     rank: 10, group: 'skipped',    help: 'The same Shopify store as an earlier row, reached through another address. It is counted once.'},
  invalid:      {label: 'Invalid row',   tone: 'muted',     rank: 11, group: 'skipped',    help: 'The input row is not a usable public store address.'},
};
export const CHECKED = ['at-risk', 'double', 'theme-code', 'migrated', 'absent'];

// ---------- input ----------
export function parseCSV(text) {
  const rows = []; let row = [], cell = '', quoted = false;
  text = String(text).replace(/^\uFEFF/, '');
  const delim = sniffDelimiter(text);
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell.trim() === '') { quoted = true; cell = ''; }
    else if (c === delim) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.map(r => r.map(v => v.trim())).filter(r => r.some(v => v !== ''));
}
// Spreadsheet exports in some locales use semicolons or tabs. Decide from the first line only.
function sniffDelimiter(text) {
  const first = text.split(/\r?\n/, 1)[0] || '';
  const n = ch => first.split(ch).length - 1;
  if (n('\t') > n(',') && n('\t') >= n(';')) return '\t';
  if (n(';') > n(',')) return ';';
  return ',';
}

const ADDRESS_COLUMNS = ['store', 'url', 'domain', 'shop', 'website', 'myshopify_domain', 'primary_domain', 'host', 'store_url', 'shop_domain', 'shop_url', 'storefront'];
export const looksLikeAddress = v => /^(https?:\/\/)?[a-z0-9-]+(\.[a-z0-9-]+)+\.?(:\d+)?(\/\S*)?$/i.test(String(v ?? '').trim());
const headerName = h => h.trim().toLowerCase().replace(/[\s-]+/g, '_');

// Accepts a CSV (comma, semicolon or tab) with or without a header row, a plain list
// (one address per line) or a JSON array of addresses or objects.
export function readList(text, name = '') {
  const trimmed = String(text).replace(/^\uFEFF/, '').trim();
  if (name.toLowerCase().endsWith('.json') || trimmed.startsWith('[')) {
    let data; try { data = JSON.parse(trimmed); } catch (e) { throw Error(`The JSON list could not be parsed: ${e.message}`); }
    if (!Array.isArray(data)) throw Error('A JSON list must be an array of addresses or objects.');
    const list = data.map((v, i) => typeof v === 'string'
      ? {line: i + 1, input: v, meta: {}}
      : {line: i + 1, input: String(ADDRESS_COLUMNS.map(k => v?.[k]).find(Boolean) ?? ''), meta: Object.fromEntries(Object.entries(v ?? {}).filter(([k, x]) => typeof x !== 'object' && !ADDRESS_COLUMNS.includes(k)))});
    return Object.assign(list, {column: null});
  }
  const table = parseCSV(trimmed);
  if (!table.length) return Object.assign([], {column: null});
  const head = table[0].map(headerName);
  let col = ADDRESS_COLUMNS.map(k => head.indexOf(k)).find(i => i >= 0);
  let hasHeader = col !== undefined;
  if (!hasHeader) {
    const firstAddress = table[0].findIndex(looksLikeAddress);
    if (firstAddress >= 0) col = firstAddress; // no header row
    else {
      // A header with unfamiliar names: use the column that holds the most addresses.
      const scores = head.map((_, j) => table.slice(1).filter(r => looksLikeAddress(r[j])).length);
      const best = scores.indexOf(Math.max(...scores));
      if (table.length > 1 && scores[best] > 0) { col = best; hasHeader = true; }
      else if (table.length === 1 || table[0].length === 1) col = 0; // a single column of unusable rows, reported as invalid
      else throw Error('No column of store addresses was found. Name the column "store", "url" or "domain".');
    }
  }
  const rows = hasHeader ? table.slice(1) : table;
  const offset = hasHeader ? 2 : 1;
  const list = rows.map((r, i) => ({line: i + offset, input: r[col] ?? '', meta: hasHeader ? Object.fromEntries(head.map((h, j) => [h || `column_${j + 1}`, r[j] ?? '']).filter((_, j) => j !== col)) : {}}));
  return Object.assign(list, {column: hasHeader ? table[0][col] : null});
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
  if (/^(admin|accounts|partners|apps|help|www)\.shopify\.com$/.test(host) || host === 'shopify.com') return {ok: false, reason: 'Use the storefront address, not a shopify.com page'};
  if (!HOST.test(host) || RESERVED.test(host)) return {ok: false, reason: 'Not a public hostname'};
  return {ok: true, host, url: `https://${host}${path}`};
}

export function checkPath(p = '/') {
  if (typeof p !== 'string' || !/^\/[A-Za-z0-9/_.~%-]*$/.test(p) || /\/(cart|checkout|checkouts|account|admin|apps|password|search)(\/|$)/.test(p) || p.includes('..') || p.length > 300) throw Error('--path must be a storefront path such as / or /collections/all, without a query.');
  return p;
}

// ---------- patterns ----------
// A pattern that names a file: it has a file extension or an assets/ path in it.
const FILE = /\.(?:m?js|css|json|svg|png|webp)\b|\bassets\b/i;
// Shopify wraps app blocks in <div id="shopify-block-<ID>">. An app embed keeps one ID across stores and releases
// (AK2cvU1YxM2RudVVoa__17368511000352060744). A block placed in a section ends with the app and block name plus six
// random characters (AWDBiVXNMdXMvL1NpU__instafeed_app_block_VKA9Ar), so only "__instafeed_app_block" repeats.
// Returns that repeating part, or null when the ID has none.
export function blockKey(id) {
  const m = /^(?:shopify-block-)?([a-z0-9]{12,28})__(?:(\d{10,22})|([a-z0-9]+(?:_[a-z0-9]+)*)_[a-z0-9]{6})(?:-\d+)?$/i.exec(String(id ?? '').trim());
  if (!m) return null;
  return m[2] ? `${m[1]}__${m[2]}` : /[a-z]{3}/i.test(m[3]) ? `__${m[3]}` : null;
}
// The word in a script address that names the vendor: goaffpro in api.goaffpro.com, sellup in sellup.herokuapp.com.
const HOSTING = /\.(?:herokuapp\.com|cloudfront\.net|b-cdn\.net|azureedge\.net|web\.app|firebaseapp\.com|vercel\.app|netlify\.app|pages\.dev|workers\.dev|r2\.dev|fly\.dev|onrender\.com|github\.io|myshopify\.com|digitaloceanspaces\.com)$/i;
const ANY_VENDOR = /(?:^|\.)(?:shopify\.com|shopifycdn\.(?:com|net)|jsdelivr\.net|unpkg\.com|amazonaws\.com|googleapis\.com|cloudflare\.com|googletagmanager\.com)$/i;
const COMMON = /^(?:apps?|cdn\d*|api|web|www\d*|static|assets?|files?|media|public|scripts?|widgets?|loader|main|embed|block|store|stores|storefront|shop|shopify|theme|product|products|cart|app-embed|app-block|theme-app-extension|theme-extension)$/;
export function vendorWord(address) {
  const host = String(address).toLowerCase().replace(/^(?:https?:)?\/\//, '').split(/[/?#:]/)[0];
  if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(host) || /\.(?:m?js|css|json)$/.test(host) || ANY_VENDOR.test(host)) return null;
  const labels = host.replace(HOSTING, '.x').split('.').slice(0, -1);
  if (labels.length > 1 && /^(?:com?|net|org|gen|ac)$/.test(labels.at(-1)) && /\.[a-z]{2}$/.test(host)) labels.pop();
  const word = labels.at(-1);
  return word.length > 3 && !COMMON.test(word) ? word : null;
}
export function matcher(patterns = []) {
  const tests = patterns.filter(Boolean).map(p => {
    const re = /^\/(.+)\/([a-z]*)$/i.exec(p);
    if (re) {
      let rx; try { rx = new RegExp(re[1], [...new Set(re[2].replace(/[gy]/g, '') + 'i')].join('')); } catch (e) { throw Error(`Pattern ${p} is not a valid regular expression: ${e.message}`); }
      if (rx.test('https://cdn.shopify.com/s/files/1/0000/0001/t/1/assets/theme.js') || rx.test('https://cdn.shopify.com/shopifycloud/x.js')) throw Error(`Pattern ${p} also matches Shopify's own files. Make it more specific.`);
      const t = s => rx.test(s);
      t.fullBlock = true;
      t.file = FILE.test(re[1].replaceAll('\\', '')) ? t : null;
      return t;
    }
    const key = blockKey(p) || /^__[a-z0-9]+(?:_[a-z0-9]+)*$/i.exec(p.trim())?.[0];
    if (key) return Object.assign(() => false, {key: key.toLowerCase()});
    const low = p.trim().toLowerCase();
    if (low.length < 4) throw Error(`Pattern "${p}" is too short. Use a distinctive part of your script URL or extension handle.`);
    if (/^(https?:)?\/*(www\.)?(cdn\.shopify\.com(\/proxy)?|shopify(\.com)?|myshopify\.com|cloudfront\.net|herokuapp\.com|amazonaws\.com|s3\.amazonaws\.com|jsdelivr\.net|cdn\.jsdelivr\.net|unpkg\.com|googleapis\.com|firebaseapp\.com|vercel\.app|netlify\.app|azureedge\.net|\.js|https?:\/\/|extensions|assets)\/?$/i.test(low)) throw Error(`Pattern "${p}" matches other apps. Use your own host, path or file name.`);
    if (/-[0-9a-f]{40,64}$/.test(low)) throw Error(`Pattern "${p}" names one release of the extension, so it stops matching after the next one. Use the part before the version number: ${low.replace(/-[0-9a-f]{40,64}$/, '').replace(/-\d+(?:\.\d+)*$/, '')}`);
    const t = s => s.toLowerCase().includes(low);
    t.fullBlock = low.includes('shopify://apps/') || low.includes('/blocks/');
    // A bare file name has to be the whole start of the file name, so powr.js is not found in pagefly-integration-powr.js.
    t.file = FILE.test(low) ? (low.includes('/') ? t : s => s.toLowerCase().includes('/' + low)) : null;
    return t;
  });
  const fn = s => tests.some(t => t(s));
  fn.file = s => tests.some(t => t.file && t.file(s));
  // A different app may happen to use this same block filename.
  fn.block = uri => tests.some(t => t(t.fullBlock ? uri : uri.split('/blocks/')[0] + '/'));
  // App block IDs are compared with the ID itself, never with an address.
  fn.key = id => { const k = blockKey(id)?.toLowerCase(); return Boolean(k) && tests.some(t => t.key === k); };
  fn.hasKey = tests.some(t => t.key);
  fn.words = unique(patterns.filter(Boolean).map(p => p.trim().toLowerCase()).filter(p => !/^\/.+\/[a-z]*$/.test(p) && !blockKey(p)).map(p => vendorWord(p)
    || (/^(?:shopify:\/\/apps\/)?([a-z0-9]+(?:-[a-z0-9]+)*)(?:\/.*)?$/.exec(p)?.[1] ?? '')).filter(w => w.length > 3 && !COMMON.test(w)));
  fn.empty = !tests.length;
  return fn;
}

// ---------- HTML evidence ----------
const abs = u => u.replace(/\\\//g, '/').replace(/&amp;/g, '&').replace(/^\/\//, 'https://');
const unique = list => [...new Set(list)];
export const stripQuery = u => u.split(/[?#]/)[0];
// A script tag created with cache: true loads from cdn.shopify.com/proxy/<code>/<vendor host>/<path>.
// The code is different on every store, so matching and suggestions use the vendor address behind it.
const PROXY = /^(?:https?:)?\/\/cdn\.shopify\.com\/proxy\/[0-9a-f]{32,128}\/(?=[a-z0-9-]+(?:\.[a-z0-9-]+)+\/)/i;
export const viaProxy = u => typeof u === 'string' && PROXY.test(u);
export const upstream = u => viaProxy(u) ? u.replace(PROXY, 'https://') : u;
export const loaderLine = u => viaProxy(u) ? `${stripQuery(upstream(u))}  (cached by Shopify at cdn.shopify.com/proxy/...)` : stripQuery(u);
export const scriptIdeas = loader => unique(loader.map(u => { try { const x = new URL(upstream(u)); return x.host + x.pathname; } catch { return null; } }).filter(Boolean));

// Read one start tag. A '>' or an example src inside a quoted value isn't markup.
// Consume the whole tag once, and use the first occurrence of each attribute as the browser does.
function readTag(html, start) {
  let i = start + 1;
  const close = html[i] === '/'; if (close) i++;
  if (!/[a-z]/i.test(html[i] ?? '')) return null;
  const first = i;
  while (i < html.length && !/[\t\n\f\r />]/.test(html[i])) i++;
  const name = html.slice(first, i).toLowerCase();
  const attrs = Object.create(null);
  const space = () => { while (i < html.length && /[\t\n\f\r ]/.test(html[i])) i++; };
  while (i < html.length) {
    space();
    if (html[i] === '>') return {name, close, attrs, start, end:i+1};
    if (html[i] === '/') { i++; continue; }
    const k = i++;
    while (i < html.length && !/[\t\n\f\r />=]/.test(html[i])) i++;
    const key = html.slice(k,i).toLowerCase();
    space();
    let val = '';
    if (html[i] === '=') {
      i++; space();
      const q = html[i];
      if (q === '"' || q === "'") {
        const end = html.indexOf(q,i+1); if (end < 0) break;
        val = html.slice(i+1,end); i = end+1;
      } else {
        const v = i;
        while (i < html.length && !/[\t\n\f\r >]/.test(html[i])) i++;
        val = html.slice(v,i);
      }
    }
    if (!(key in attrs)) attrs[key] = val;
  }
  return null;
}
function decodeAttr(v) {
  return v.replace(/&(?:#(?:([0-9]+)|x([0-9a-f]+))|amp|quot|apos|lt|gt|sol|colon);/gi, (s,d,h) => {
    if (!d && !h) return ({'&amp;':'&','&quot;':'"','&apos;':"'",'&lt;':'<','&gt;':'>','&sol;':'/','&colon;':':'})[s] ?? s;
    const n = Number.parseInt(d ?? h,d ? 10 : 16);
    return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : '\ufffd';
  });
}
function executable(attrs) {
  // Modern browsers skip classic nomodule fallbacks. Module names are exact
  // (case aside); only MIME types accept surrounding ASCII whitespace.
  const type = decodeAttr(attrs.type ?? '').toLowerCase();
  if (type === 'module') return true;
  if ('nomodule' in attrs) return false;
  // An explicit empty type selects classic JS even if language is present.
  if (!type && ('type' in attrs || !attrs.language)) return true;
  const mime = type ? type.replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, '')
    : 'text/' + decodeAttr(attrs.language).toLowerCase();
  return /^(?:(?:application|text)\/(?:x-)?(?:java|ecma)script|text\/(?:javascript1\.[0-5]|jscript|livescript))$/.test(mime);
}

// Preserve source offsets for extension comments, and collect live HTML elements
// separately. Strings in data attributes or JavaScript aren't script elements.
function markup(html) {
  if (typeof html !== 'string') return html;
  const token = /<!--|<\/?[a-z]/gi;
  const source = [], scripts = [], divs = [], links = [], inline = [], comments = [];
  let pos = 0, depth = 0, m, features = false;
  const copy = (end, inert = false) => {
    if (pos === end) return;
    source.push(inert ? ' '.repeat(end - pos) : html.slice(pos, end)); pos = end;
  };
  while ((m = token.exec(html))) {
    if (m[0] === '<!--') {
      copy(m.index, depth > 0);
      const end = html.indexOf('-->', token.lastIndex);
      token.lastIndex = end < 0 ? html.length : end + 3;
      const marker = /^<!--\s*(BEGIN|END) app block\b/.exec(html.slice(m.index,token.lastIndex));
      if (marker && !depth && end >= 0) {
        const app = /^<!--\s*BEGIN app block:\s*(shopify:\/\/apps\/[^\s<>()]+)/.exec(html.slice(m.index,end))?.[1];
        comments.push({index:m.index, kind:marker[1], app});
      }
      copy(token.lastIndex, depth > 0 || !marker);
      continue;
    }
    const tag = readTag(html, m.index);
    if (!tag) break;
    const {name, close, attrs, start, end} = tag;
    token.lastIndex = end;
    if (name === 'template') {
      copy(start, depth > 0);
      depth = close ? Math.max(0, depth - 1) : depth + 1;
      copy(end, true);
    } else if (!close && ['script','style','textarea','title','noscript','iframe','xmp','noembed','noframes'].includes(name)) {
      copy(start, depth > 0);
      const stop = new RegExp('</'+name+'\\s*>','ig'); stop.lastIndex = end;
      const closing = stop.exec(html);
      if (!depth && name === 'script' && decodeAttr(attrs.id || '') === 'shopify-features') features = true;
      const inert = depth > 0 || !['script','style'].includes(name) || (name === 'script' && !executable(attrs));
      if (!inert && name === 'script' && attrs.src?.trim()) scripts.push({index:start, src:decodeAttr(attrs.src.trim())});
      // Browsers ignore fallback text in external scripts, even with an empty src.
      if (!inert && name === 'script' && !('src' in attrs) && closing) inline.push(html.slice(end, closing.index));
      copy(end, inert);
      copy(closing?.index ?? html.length, inert);
      token.lastIndex = closing ? stop.lastIndex : html.length;
      copy(token.lastIndex, inert);
    } else if (!depth) {
      if (!close && (name === 'a' || name === 'area') && attrs.href) links.push(attrs.href);
      const id = !close && attrs.id ? decodeAttr(attrs.id) : '';
      if (/^shopify-(?:block|section)-/.test(id)) divs.push({start, boundary:true});
      if (name === 'div') {
        const block = !close && Boolean(attrs.class && decodeAttr(attrs.class).split(/\s+/).includes('shopify-app-block'));
        divs.push({start, close, block, id: block ? id.replace(/^shopify-block-/, '') || null : null});
      }
    }
  }
  copy(html.length, depth > 0);
  return {source:source.join(''), scripts, divs, links, inline, comments, features};
}

// The HTML loader writes a JSON array, sometimes across several lines. Brackets
// inside a URL are data. Never read into the next script or execute the source.
export function loaderUrls(html) {
  const out = [];
  const start = /function\s+asyncLoad\s*\(\s*\)\s*\{[\s\S]{0,600}?\b(?:var|let|const)\s+urls\s*=\s*\[/gi;
  for (const source of markup(html).inline) {
    for (const m of source.matchAll(start)) {
      const from = m.index + m[0].length - 1;
      let quoted = false, depth = 1;
      for (let i = from + 1; i < source.length; i++) {
        const ch = source[i];
        if (quoted && ch === '\\') { i++; continue; }
        if (ch === '"') quoted = !quoted;
        if (quoted) continue;
        if (ch === '[') depth++;
        if (ch === ']' && --depth === 0) {
          try {
            const urls = JSON.parse(source.slice(from, i + 1));
            for (const url of urls) if (typeof url === 'string' && url) out.push(abs(url));
          } catch {}
          break;
        }
      }
    }
  }
  return unique(out);
}
export function appBlocks(html) {
  return unique(markup(html).comments.map(c => c.app).filter(Boolean));
}
export function extensionAssets(html) {
  return unique((markup(html).source.match(/(?:https?:)?(?:\/|\\\/){2}cdn\.shopify\.com(?:\/|\\\/)extensions(?:\/|\\\/)[^"'\s<>)\\]+(?:\\\/[^"'\s<>)\\]+)*/g) || []).map(abs).map(stripQuery));
}
// Extension assets load from .../extensions/<release id>/<handle>-<version>[-<64 hex characters>]/assets/...
// The ID, the version and the hex part all change with every release, so only the handle can be a pattern.
export const extensionName = u => u.match(/\/extensions\/[^/]+\/([^/]+)/)?.[1].replace(/-[0-9a-f]{40,64}$/, '') || null;
// null when the vendor names releases differently (v3.5.0, main-035f1f1): that name has no handle in it.
export function extensionHandle(u) {
  const handle = extensionName(u)?.match(/^(.+)-\d+(?:\.\d+)*$/)?.[1];
  return handle && /[a-z]{2}/i.test(handle) && !/^20\d\d-\d\d/.test(handle) ? handle : null;
}
// An extension asset is the vendor's when the pattern matches the extension itself (its ID or handle), or names the file.
// A word inside a file name is not enough: page builders ship files called after the apps they support
// (pagefly-integration-powr.js), and counting those reported an embed that was not there.
export function ownExtension(url, match) {
  const cut = url.indexOf('/assets/');
  return match(cut < 0 ? url : url.slice(0, cut + 8)) || Boolean(match.file?.(url));
}
// One element per installation, even when two elements have the same URL.
export function scriptPlacements(input) {
  const live = markup(input), ranges = appBlockRanges(live);
  return live.scripts.map(({src,index}) => ({url:abs(src), inBlock:ranges.some(([a,b]) => index >= a && index < b)}));
}
export const scriptSourceList = html => scriptPlacements(html).map(s => s.url);
export const scriptSources = html => unique(scriptSourceList(html));
// The parts of a page written by theme app extensions. Shopify puts each app block in a
// <div class="shopify-block shopify-app-block"> or between BEGIN/END app block comments.
// Returns [start, end) offsets.
export function appBlockRanges(input) {
  const live = markup(input);
  const ranges = [];
  let open = null;
  for (const {index, kind} of live.comments) {
    if (kind === 'BEGIN') open = index;
    else if (open !== null) { ranges.push([open, index]); open = null; }
  }
  return [...ranges, ...appBlockDivs(live).map(d => [d.start, d.end])];
}
// The <div class="shopify-app-block"> wrappers alone, with the ID Shopify gave each one.
export function appBlockDivs(input) {
  const {source, divs} = markup(input), blocks = [];
  // Stop an unclosed wrapper at the next Shopify section or block ID.
  let open = null, depth = 0;
  for (const d of divs) {
    if (d.boundary) {
      if (open) blocks.push({...open, end:d.start});
      open = null;
    } else if (d.block && !open) {
      open = {id:d.id, start:d.start}; depth = 1;
    } else if (open && (depth += d.close ? -1 : 1) === 0) {
      blocks.push({...open, end:d.start}); open = null;
    }
  }
  if (open) blocks.push({...open, end:source.length});
  return blocks;
}
// What each app block wrapper loads (<script src>) and mentions (addresses in its markup and inline scripts), and its app when Shopify wrote one.
const ADDRESS = /(?:https?:)?(?:\\?\/){2}[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\\?\/[^\s"'`<>\\)]*)*/gi;
export function blockList(input) {
  const live = markup(input);
  const scripts = live.scripts.map(({index,src}) => [index, abs(src)]);
  return appBlockDivs(live).map(({id, start, end}) => {
    const apps = appBlocks({comments:live.comments.filter(c => c.index >= start && c.index < end)});
    const vendors = list => unique(list.map(stripQuery)).filter(u => !/^(?:https?:)?\/\/(?:[\w-]+\.)*(?:w3\.org|schema\.org|myshopify\.com)(?:\/|$)|\/cdn\/shop\/|cdn\.shopify\.com\/(?:s|shopifycloud)\//i.test(u));
    const loads = vendors(scripts.filter(([i]) => i >= start && i < end).map(([, u]) => u));
    const mentions = vendors((live.source.slice(start, end).match(ADDRESS) || []).map(abs)).filter(u => !loads.includes(u));
    return {id, key: blockKey(id), apps, loads, mentions};
  });
}
// App blocks that carry the vendor's word but match none of the --embed values. A lead, never a verdict:
// another app may name the vendor too, for example in a list of cookies.
const says = (word, text) => new RegExp('(?:^|[^a-z0-9])' + word.replace(/[^a-z0-9]/g, '[^a-z0-9]') + '(?:[^a-z0-9]|$)', 'i').test(text);
// The end of a script tag's path, when it is distinctive: assistance/init.js, but not js/app.js. A block that loads the
// same file through the store's own address (/apps/lac/assistance/init.js) shows neither the vendor's host nor its name.
export function filePath(address) {
  const parts = stripQuery(String(address)).replace(/^(?:https?:)?\/\/[^/]+/, '').split('/').filter(Boolean).slice(-2);
  const plain = s => COMMON.test(s) || /^(?:js|dist|build|lib|src|init|index|script|bundle|v?\d+(?:\.\d+)*|latest|prod|production|frontend|client|get)$/.test(s);
  return parts.length === 2 && /\.m?js$/i.test(parts[1]) && !parts.map(s => s.toLowerCase().replace(/(?:\.min)?\.m?js$/, '')).every(plain) ? '/' + parts.join('/') : null;
}
export function blockLeads(input, scriptWords, embedWords = [], files = []) {
  const live = markup(input), names = unique([...scriptWords, ...embedWords]), leads = [];
  const named = text => names.some(w => says(w, text));
  for (const uri of appBlocks(live)) {
    const app = uri.match(/^shopify:\/\/apps\/([^/]+)\//)?.[1];
    if (app && named(app)) leads.push({embed: `shopify://apps/${app}/`, sign: `belongs to shopify://apps/${app}/`});
  }
  for (const b of blockList(live)) {
    if (b.apps.length) continue; // Shopify names the app, so the marker above has already decided.
    // Extension files are left out: their handle is what counts, and page builders name files after other apps.
    const own = u => !/\/extensions\//.test(u) && scriptWords.some(w => says(w, u));
    const load = b.loads.find(u => own(u) || (!/\/extensions\//.test(u) && files.some(f => u.endsWith(f)))), mention = b.mentions.find(own);
    if (load || mention) leads.push({embed: b.key, sign: load ? `loads ${load}` : `mentions ${mention}`});
    else if (b.key?.startsWith('__') && named(b.key)) leads.push({embed: b.key, sign: `is named ${b.key.slice(2)}`});
  }
  return leads.filter((l, i) => leads.findIndex(x => (x.embed || x.sign) === (l.embed || l.sign)) === i);
}
// Read Shopify's header assignments as data. A theme can include sample shops
// in HTML templates, script fallback text, comments and JS strings. Never run it.
function quotedEnd(text, at) {
  for (let i = at + 1; i < text.length; i++) {
    if (text[i] === '\\') i++;
    else if (text[i] === text[at]) return i + 1;
  }
  return text.length;
}
function objectEnd(text, at) {
  let depth = 0;
  for (let i = at; i < text.length; i++) {
    if (text[i] === '"') i = quotedEnd(text, i) - 1;
    else if (text[i] === '{') depth++;
    else if (text[i] === '}' && --depth === 0) return i + 1;
  }
  return text.length;
}
export function shopInfo(input) {
  const live = markup(input);
  let shop = null, theme = null, routes = false, conflict = false;
  const token = /\/\/|\/\*|["'`]|(?<![\w$.])(?:(?:window|globalThis)\s*\.\s*)?Shopify\s*\.\s*(shop|theme|routes)\s*=(?!=|>)\s*/g;
  const domain = /(["'])([a-z0-9][a-z0-9-]{0,62}\.myshopify\.com)\1(?=[ \t]*(?:[,;\r\n}]|$))/iy;
  for (const js of live.inline) {
    if (!js.includes('Shopify')) continue;
    token.lastIndex = 0;
    let m;
    while ((m = token.exec(js))) {
      const i = token.lastIndex;
      if (m[0] === '//') {
        const end = js.indexOf('\n', i);
        token.lastIndex = end < 0 ? js.length : end + 1;
      } else if (m[0] === '/*') {
        const end = js.indexOf('*/', i);
        token.lastIndex = end < 0 ? js.length : end + 2;
      } else if (!m[1]) token.lastIndex = quotedEnd(js, m.index);
      else if (m[1] === 'routes') routes = true;
      else if (m[1] === 'shop') {
        domain.lastIndex = i;
        const name = domain.exec(js)?.[2]?.toLowerCase();
        if (name) {
          if (shop && shop !== name) conflict = true;
          shop = name;
          token.lastIndex = domain.lastIndex;
        }
      } else if (js[i] === '{') {
        token.lastIndex = objectEnd(js, i);
        try {
          const o = JSON.parse(js.slice(i, token.lastIndex));
          if (theme?.id != null && o.id != null && String(theme.id) !== String(o.id)) conflict = true;
          if (theme?.id == null || o.id != null) theme = {name: String(o.name ?? ''), id: o.id ?? null, role: o.role ?? null, schema: o.schema_name ?? null};
        } catch {}
      }
    }
  }
  if (conflict) return {shop:null, theme:null, shopify:true, conflict:true};
  // A real features data block identifies a theme, but its JSON is not JavaScript.
  const shopify = Boolean(shop || theme || routes || live.features || /\/cdn\/shop\/t\/\d+\/assets\/|\/cdn\/shop\/files\//.test(live.source));
  return {shop, theme, shopify};
}
// Prefer a regular product template. Gift cards often have their own template without the app.
// Keep the first gift card as a fallback for stores with no other product links.
export const productLink = (html, base) => productLinks(html, base)[0] ?? null;
export function productLinks(html, base, max = 1) {
  const found = [];
  let origin, gift = null; try { origin = new URL(base); } catch { return found; }
  for (const raw of markup(html).links) {
    try {
      const href = decodeAttr(raw).trim();
      if (!/^(?:https?:\/\/|\/)/i.test(href) || /[\\\t\n\r]/.test(href)) continue;
      const u = new URL(href, origin);
      if (u.host !== origin.host || u.username || u.password) continue;
      if (!/^(?:\/[a-z]{2}(?:-[a-z]{2,4})?)?(?:\/collections\/[^/]+)?\/products\/[^/.]+\/?$/i.test(u.pathname)) continue;
      const path = u.pathname.replace(/\/collections\/[^/]+(?=\/products\/)/, '');
      const handle = decodeURIComponent(path.split('/').filter(Boolean).at(-1));
      // A template literal or Liquid placeholder is not a product link.
      if (/[{}<>\/\\?#\s]/.test(handle)) continue;
      if (/(?:^|[-_])(?:e[-_]?)?gift[-_]?cards?(?:$|[-_])/i.test(handle)) { gift ??= path; continue; }
      if (!found.includes(path)) found.push(path);
      if (found.length >= max) return found;
    } catch {}
  }
  return found.length || !gift ? found : [gift];
}
const CHALLENGE = /cf-chl-|challenge-platform|Just a moment\.\.\.|Your connection needs to be verified|captcha-delivery|px-captcha|Access to this page has been denied/i;
const UNAVAILABLE = /<title>\s*Store unavailable\s*<\/title>|class="shop-404"|This store is currently unavailable|Sorry, this shop is currently unavailable|This shop is unavailable/i;
const hostOf = u => { try { return new URL(u).hostname; } catch { return ''; } };
const pathOf = u => { try { return new URL(u).pathname; } catch { return '/'; } };

// Collects the evidence on one storefront page.
export function evidence(page, cfg, live = markup(page.html)) {
  const info = shopInfo(live);
  const loader = loaderUrls(live);
  const isLegacy = u => cfg.script(u) || cfg.script(upstream(u));
  const legacy = loader.filter(isLegacy);
  const assets = extensionAssets(live);
  const embed = [...appBlocks(live).filter(u => cfg.embed.block ? cfg.embed.block(u) : cfg.embed(u)), ...assets.filter(u => ownExtension(u, cfg.embed))];
  const lookalikes = unique(assets.filter(u => cfg.embed(u) && !ownExtension(u, cfg.embed)).map(u => extensionHandle(u) || extensionName(u)));
  // A copy of the script inside an app block comes from the vendor's own extension, not from the theme.
  const blockScripts = [], outside = [];
  for (const {url: u, inBlock} of scriptPlacements(live)) {
    if (isLegacy(u) && !/cdn\.shopify\.com\/extensions\//.test(u)) (inBlock ? blockScripts : outside).push(stripQuery(u));
  }
  embed.push(...unique(blockScripts).map(u => `${u} (loaded by an app block)`));
  if (cfg.embed.hasKey) embed.push(...unique(appBlockDivs(live).filter(d => cfg.embed.key(d.id)).map(d => `shopify-block-${d.id} (app block ID)`)));
  const leads = embed.length ? [] : blockLeads(live, unique([...(cfg.script.words || []), ...legacy.map(u => vendorWord(upstream(u))).filter(Boolean)]), cfg.embed.words, unique(legacy.map(u => filePath(upstream(u))).filter(Boolean)));
  // Inert references can be useful leads for a manual check. A template may be
  // inserted later by JavaScript, but its presence is not proof of a live embed.
  const inertAsset = !embed.length && !cfg.embed.empty && live.source !== page.html &&
    extensionAssets({source:page.html}).some(u => ownExtension(u, cfg.embed));
  const markers = (cfg.markers || []).filter(m => live.source.includes(m)).map(m => 'marker: ' + m);
  // Shopify's loader adds script tags at runtime, so in served HTML every other matching <script src> is theme code.
  // Rendered HTML (the Context.dev fallback) also contains the copy the loader injected, so discount one per loader entry.
  const loaderSet = new Set(loader.map(stripQuery)), seen = new Map();
  for (const u of outside) seen.set(u, (seen.get(u) || 0) + 1);
  const theme = [...seen].filter(([u, n]) => n - (page.rendered && loaderSet.has(u) ? 1 : 0) > 0).map(([u]) => u);
  return {info, loaderCount: loader.length, legacy: legacy.map(stripQuery), embed: [...embed, ...markers], themeCode: theme, lookalikes, inertAsset, leads};
}

// A page that cannot be read as a storefront gets its final status here; a readable page returns null.
export function unreadable(page, live) {
  const base = {http: page.http ?? null, finalUrl: page.finalUrl ?? null, via: page.via ?? 'direct', ms: page.ms ?? null, rendered: Boolean(page.rendered)};
  if (page.error) return {...base, status: page.blocked ? 'blocked' : 'error', reason: page.error};
  const html = page.html || '';
  const info = shopInfo(live ?? html), shopMarker = Boolean(info.shop);
  if ([402, 404, 410, 423].includes(page.http) && (UNAVAILABLE.test(html) || /^\s*\{\s*"errors"\s*:\s*"Not Found"\s*\}\s*$/.test(html) || (/\.myshopify\.com$/.test(hostOf(page.finalUrl)) && !shopMarker)))
    return {...base, status: 'unavailable', reason: STATUS.unavailable.help};
  if (page.http === 200 && !shopMarker && UNAVAILABLE.test(html.slice(0, 20000))) return {...base, status: 'unavailable', reason: STATUS.unavailable.help};
  if ([401, 403, 429, 503].includes(page.http) || (page.http === 200 && !shopMarker && CHALLENGE.test(html.slice(0, 20000)))) return {...base, status: 'blocked', reason: `The store answered HTTP ${page.http} to an automated request.`};
  if (page.http === 404 && shopMarker) return {...base, status: 'error', reason: `Page not found (HTTP 404) at ${pathOf(page.finalUrl)}. Check --path.`};
  if (page.http >= 400) return {...base, status: 'error', reason: `HTTP ${page.http}`};
  if (/^(\/[a-z]{2}(-[a-z]{2,4})?)?\/password\/?$/.test(pathOf(page.finalUrl))) return {...base, status: 'locked', shop: info.shop, reason: 'Redirected to the storefront password page.'};
  if (info.conflict) return {...base, status: 'error', reason: 'This page contains different store or theme IDs. Check the published theme and run a fresh scan.'};
  if (!info.shopify) return {...base, status: 'not-shopify', reason: /cdn\.shopify\.com/.test(html) ? 'Uses Shopify files but no Online Store theme, so this looks like a headless storefront. Script tags and app embeds do not run there.' : 'No Shopify Online Store theme on this page.'};
  return null;
}

export function decide(ev, cfg) {
  const {legacy, embed, themeCode: theme} = ev;
  const notes = [];
  let status;
  if (legacy.length && embed.length) status = 'double';
  else if (legacy.length && theme.length) { status = 'theme-code'; notes.push('The script tag and the theme copy both load today, so the script runs twice until the cutoff.'); }
  else if (legacy.length) status = 'at-risk';
  else if (embed.length) { status = 'migrated'; if (theme.length) notes.push('A hard-coded copy is also in the theme.'); }
  else if (theme.length) status = 'theme-code';
  else status = 'absent';
  if (legacy.length > 1) notes.push(`${legacy.length} matching script tags.`);
  if (!embed.length && ev.lookalikes?.length) notes.push(`Not counted as your embed: files with your --embed pattern in their name, loaded by another extension (${ev.lookalikes.join(', ')}). If that extension is yours, use its handle as --embed.`);
  if (!embed.length) for (const {sign, embed: value} of (ev.leads || []).slice(0, 3)) notes.push(`An app block on this page ${sign} and may be yours. ${value ? `If it is, add --embed ${value} and run again.` : 'If it is, the store already has your app block. Check it in the theme editor.'}`);
  if (!embed.length && ev.inertAsset) notes.push('An extension file matched only in a comment, template, data block or inactive script. Check whether it loads in a browser before changing the script tag.');
  if (ev.loaderCount && !legacy.length && cfg.script.empty) notes.push('No --script pattern was given.');
  return {status, notes};
}

const shape = (page, ev, status, notes) => ({http: page.http ?? null, finalUrl: page.finalUrl ?? null, via: page.via ?? 'direct', ms: page.ms ?? null, rendered: Boolean(page.rendered), status, shop: ev.info.shop, theme: ev.info.theme, legacy: ev.legacy, embed: ev.embed, themeCode: ev.themeCode, leads: ev.embed.length ? [] : ev.leads.slice(0, 3), loaderCount: ev.loaderCount, notes, reason: STATUS[status].help});

export function classify(page, cfg) {
  const live = markup(page.html || '');
  const bad = unreadable(page, live);
  if (bad) return bad;
  const ev = evidence(page, cfg, live);
  const {status, notes} = decide(ev, cfg);
  return shape(page, ev, status, notes);
}

// A publish or a cached page can expose two themes during one scan.
// Missing IDs give no evidence of a switch. Names can be reused or edited.
function differentStores(infos) {
  return infos.some(info => info.conflict) || new Set(infos.map(info => info.shop).filter(Boolean)).size > 1;
}
function differentThemes(infos) {
  const ids = infos.map(info => String(info.theme?.id ?? '').trim()).filter(Boolean);
  return new Set(ids).size > 1;
}
const themeNote = 'The pages showed different theme IDs. Only the home page counts. Run a fresh scan once the same theme loads on both pages.';

// Combines the home page and a product page: script tags load everywhere, while an embed or a
// theme copy may only render on product templates.
export function classifyPages(pages, cfg) {
  const evs = pages.map(p => evidence(p, cfg));
  const infos = evs.map(e => e.info), mismatch = differentStores(infos);
  if (mismatch || differentThemes(infos)) {
    const home = classify(pages[0], cfg);
    const note = mismatch ? 'The pages did not identify the same store. Only the home page counts.' : themeNote;
    return coverage({...home, notes: [...(home.notes || []), note]}, 'product');
  }
  const merged = {info: {shop: evs.map(e => e.info.shop).find(Boolean) || null, theme: evs.map(e => e.info.theme).find(Boolean) || null}, loaderCount: Math.max(...evs.map(e => e.loaderCount)), legacy: unique(evs.flatMap(e => e.legacy)), embed: unique(evs.flatMap(e => e.embed)), themeCode: unique(evs.flatMap(e => e.themeCode)), lookalikes: unique(evs.flatMap(e => e.lookalikes)), inertAsset: evs.some(e => e.inertAsset), leads: evs.flatMap(e => e.leads).filter((l, i, all) => all.findIndex(x => x.embed === l.embed && (l.embed || x.sign === l.sign)) === i)};
  const {status, notes} = decide(merged, cfg);
  return {...shape(pages.at(-1), merged, status, notes), ms: pages.reduce((s, p) => s + (p.ms || 0), 0), rendered: pages.some(p => p.rendered)};
}

export function activationLink(shop, cfg) {
  if (!shop || !cfg.clientId || !cfg.handle) return null;
  const template = cfg.template ? `&template=${encodeURIComponent(cfg.template)}` : '';
  return `https://${shop}/admin/themes/current/editor?context=apps${template}&activateAppId=${encodeURIComponent(cfg.clientId)}/${encodeURIComponent(cfg.handle)}`;
}
export function checkAppIds(cfg) {
  if (cfg.handle && /\.liquid$/i.test(cfg.handle)) throw Error('--handle is the block file name without .liquid, for example app-embed.');
  if (cfg.clientId && !/^[A-Za-z0-9_-]{8,64}$/.test(cfg.clientId)) throw Error('--client-id should be your app\'s client_id (api_key) from shopify.app.toml.');
  if (cfg.handle && !/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(cfg.handle)) throw Error('--handle is the app embed block file name without .liquid, for example app-embed.');
  if (cfg.template && !['product', 'collection', 'article', 'blog', 'index', 'page', 'cart', 'search'].includes(cfg.template)) throw Error('--template must be one of product, collection, article, blog, index, page, cart or search.');
}

// The app blocks on a page that can only be told apart by ID, one line each, for discover.
export function blockLines(pages) {
  const lines = pages.flatMap(html => blockList(html)).filter(b => b.key && !b.apps.length).map(b => {
    const label = u => extensionName(u) ? `extension ${extensionHandle(u) || extensionName(u)}` : u;
    const files = unique([...b.loads, ...b.mentions].map(label)), first = files[0];
    return `${b.key}  ${first ? `${b.loads.length ? 'loads' : 'mentions'} ${first}${files.length > 1 ? ` and ${files.length - 1} more` : ''}` : 'names no file or address'}`;
  });
  return lines.filter((l, i) => lines.findIndex(x => x.split('  ')[0] === l.split('  ')[0]) === i);
}
// Block IDs worth suggesting: the block names the same vendor as a script tag on the page or a pattern the user gave.
export const blockIdeas = (pages, loader, script, embed) => unique(pages.flatMap(html => blockLeads(html, unique([...loader.map(u => vendorWord(upstream(u))).filter(Boolean), ...(script?.words || [])]), embed?.words, unique(loader.map(u => filePath(upstream(u))).filter(Boolean)))).map(l => l.embed).filter(v => v && !v.startsWith('shopify://')));
export function checkScript(script) {
  if (script.hasKey) throw Error('--script takes part of your script tag URL. Put an app block ID in --embed.');
}

// ---------- fetching ----------
async function readCapped(res) {
  if (!res.body) return '';
  const reader = res.body.getReader(); const chunks = []; let size = 0;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) return Buffer.concat(chunks, size).toString('utf8');
      // Measure the decoded bytes. Content-Length can be absent or compressed.
      // A prefix can hide an app embed, even if the store and loader are visible.
      if (value.byteLength > MAX_HTML - size) {
        try { await reader.cancel(); } catch { /* The size limit still applies. */ }
        return null;
      }
      size += value.byteLength;
      if (value.byteLength) chunks.push(value);
    }
  } finally { reader.releaseLock(); }
}
export function retryAfter(v) {
  if (!v) return null;
  if (/^\s*\d+\s*$/.test(v)) return Number(v);
  const t = Date.parse(v); return Number.isNaN(t) ? null : Math.max(0, Math.round((t - Date.now()) / 1000));
}
const NET = {ENOTFOUND: 'The domain does not resolve. The store may have moved to another address.', EAI_AGAIN: 'DNS lookup failed. Check your connection.', ECONNREFUSED: 'The server refused the connection.', ECONNRESET: 'The connection was reset.', UND_ERR_CONNECT_TIMEOUT: 'Could not connect in time.', CERT_HAS_EXPIRED: 'The store\'s TLS certificate has expired.', ERR_TLS_CERT_ALTNAME_INVALID: 'The TLS certificate does not match this address.', UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'The TLS certificate could not be verified.', DEPTH_ZERO_SELF_SIGNED_CERT: 'The store uses a self-signed TLS certificate.'};
const FINAL_CODES = ['ENOTFOUND', 'CERT_HAS_EXPIRED', 'ERR_TLS_CERT_ALTNAME_INVALID', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE'];

export async function fetchDirect(url, {timeout = 20000, fetchImpl = fetch} = {}) {
  const t0 = performance.now();
  try {
    const res = await fetchImpl(url, {redirect: 'follow', headers: {'user-agent': UA, accept: 'text/html,application/xhtml+xml', 'accept-language': 'en-US,en;q=0.8'}, signal: AbortSignal.timeout(timeout)});
    const type = res.headers.get('content-type') || '';
    const html = /html|json/i.test(type) || !type ? await readCapped(res) : (await res.body?.cancel(), '');
    const page = {http: res.status, finalUrl: res.url || url, ms: Math.round(performance.now() - t0), via: 'direct', retryAfter: retryAfter(res.headers.get('retry-after'))};
    if (html === null) return {...page, code: 'PAGE_TOO_LARGE', error: 'The page exceeds the ' + MAX_HTML.toLocaleString('en-US') + '-byte limit. No partial HTML was checked.'};
    return {...page, html};
  } catch (e) {
    const timedOut = e.name === 'TimeoutError' || e.name === 'AbortError';
    const code = e.cause?.code || e.code;
    const msg = timedOut ? `No response within ${Math.round(timeout / 1000)}s` : NET[code] ? `${NET[code]} (${code})` : `Network error: ${code || e.cause?.message || e.message}`;
    return {error: msg.slice(0, 200), code: timedOut ? 'TIMEOUT' : code || null, ms: Math.round(performance.now() - t0), via: 'direct'};
  }
}

// Optional fallback for stores that refuse direct requests. Uses the buyer's own
// Context.dev key (https://context.dev) and sends only the public storefront URL.
export async function fetchContext(url, key, {contextTimeout = 60000, fetchImpl = fetch} = {}) {
  const t0 = performance.now();
  const ms = () => Math.round(performance.now() - t0);
  try {
    const res = await fetchImpl('https://api.context.dev/v1/web/scrape', {method: 'POST', headers: {'content-type': 'application/json', authorization: `Bearer ${key}`}, body: JSON.stringify({url, formats: {html: true}}), signal: AbortSignal.timeout(contextTimeout)});
    const receipt = res.headers.get('x-request-id') ?? null;
    if (res.status === 401 || res.status === 403) return {error: `Context.dev rejected the API key (HTTP ${res.status}).`, fatal: true, via: 'context.dev', receipt, ms: ms()};
    if (res.status === 402) return {error: 'Context.dev reports no remaining credits (HTTP 402).', fatal: true, via: 'context.dev', receipt, ms: ms()};
    if (!res.ok) return {error: `Context.dev answered HTTP ${res.status}`, via: 'context.dev', receipt, ms: ms()};
    const data = await res.json();
    const html = typeof data.html === 'string' ? data.html : data.html?.data ?? data.data?.html ?? '';
    if (!html) return {error: 'Context.dev returned no HTML', via: 'context.dev', receipt: data.request_id ?? receipt, ms: ms()};
    return {http: 200, finalUrl: data.metadata?.url || data.url || url, html, rendered: true, via: 'context.dev', receipt: data.request_id ?? receipt, ms: ms()};
  } catch (e) {
    return {error: `Context.dev request failed: ${e.name === 'TimeoutError' ? `no response within ${Math.round(contextTimeout / 1000)}s` : e.message}`.slice(0, 200), via: 'context.dev', ms: ms()};
  }
}

// Shared pause for the whole run. One 429 slows every worker, not only the one that saw it.
export function createGate() {
  return {until: 0, hold(ms) { this.until = Math.max(this.until, Date.now() + ms); }, wait() { return sleep(this.until - Date.now()); }};
}

export async function fetchWithRetry(url, io = {}) {
  const tries = io.retries ?? 2; let page;
  for (let attempt = 0; ; attempt++) {
    if (io.gate) await io.gate.wait();
    page = await fetchDirect(url, io);
    const retryable = page.http === 429 || page.http === 503 || (Boolean(page.error) && !FINAL_CODES.includes(page.code));
    const base = io.retryDelay ?? 4000;
    const wait = Math.min(60000, page.retryAfter != null ? page.retryAfter * 1000 : base * 2 ** attempt);
    if (page.http === 429 && io.gate) io.gate.hold(wait);
    if (page.code === 'PAGE_TOO_LARGE' || !retryable || attempt >= tries) return {...page, attempts: attempt + 1};
    await sleep(wait);
  }
}

// Storefronts can redirect a product to another merchant or back to the home page.
// A verified shop ID also lets a regional storefront use its own hostname.
function sameShop(home, other, finalUrl, base) {
  if (home.shop && other.shop) return home.shop === other.shop;
  return hostOf(finalUrl || base) === hostOf(base);
}

export async function readProduct(home, base, fetchOne) {
  const skip = reason => ({note: `${reason}, so only the home page was checked.`});
  const store = shopInfo(home.html), seen = [store];
  const conflict = (page, label) => {
    const info = shopInfo(page.html);
    seen.push(info);
    if (!sameShop(store, info, page.finalUrl, base) || differentStores(seen)) return skip(label + ' opened a different store');
    return differentThemes(seen) ? {note: themeNote} : null;
  };
  let links = productLinks(home.html, base, 2);
  if (!links.length) {
    const all = await fetchOne(new URL('/collections/all', base).href);
    const bad = unreadable(all);
    if (bad) return skip(`No product link on the home page and /collections/all could not be read (${bad.reason})`);
    const mismatch = conflict(all, 'The collection');
    if (mismatch) return mismatch;
    links = productLinks(all.html, all.finalUrl || base, 2);
  }
  if (!links.length) return skip('No product link was found on the home page or /collections/all');
  // A home page can keep linking to a deleted product, or to one that now redirects to
  // a collection. Try one more product then. Any other failure, such as a rate limit, ends here.
  let dead;
  for (const link of links) {
    const product = await fetchOne(new URL(link, base).href);
    const bad = unreadable(product);
    if (bad) {
      dead = skip(`The product page ${link} could not be read (${bad.reason})`);
      if (bad.status === 'error' && [404, 410].includes(product.http)) continue;
      return dead;
    }
    const mismatch = conflict(product, 'The product link ' + link);
    if (mismatch) return mismatch;
    const path = product.finalUrl ? pathOf(product.finalUrl) : link;
    if (/\/products\/[^/]+\/?$/i.test(path)) return {product, path};
    dead = skip(`The link ${link} did not open a product page`);
  }
  return dead;
}

// Earlier reports and checkpoints kept the home verdict after a product failed.
// Keep that evidence available without counting the store as fully scanned.
export function coverage(row, page) {
  if (page !== 'product' || row.checkedPage || !CHECKED.includes(row.status)) return row;
  return {...row, homeStatus: row.status, status: 'home-only', activation: null,
    reason: `Home page: ${STATUS[row.status].label}. The product page was not checked. Verify it before deciding whether this store needs an app embed.`};
}

export async function checkStore(target, cfg, io = {}) {
  const page = await fetchWithRetry(target.url, io);
  let result = classify(page, cfg);
  if (CHECKED.includes(result.status)) {
    io.onCheckedPage?.(page);
    if (cfg.page === 'product') {
      const {product, path, note} = await readProduct(page, page.finalUrl || target.url, u => fetchWithRetry(u, io));
      if (product) {
        io.onCheckedPage?.(product);
        result = {...classifyPages([page, product], cfg), checkedPage: path};
      } else result.notes.push(note);
    }
  }
  if (result.status === 'blocked' && cfg.contextKey && cfg.contextDisabled) result.notes = [...(result.notes || []), 'Context.dev fallback skipped: it was turned off earlier in this run.'];
  else if (result.status === 'blocked' && cfg.contextKey) {
    const viaContext = await fetchContext(target.url, cfg.contextKey, io);
    if (viaContext.fatal) { cfg.contextDisabled = viaContext.error; result.notes = [...(result.notes || []), viaContext.error + ' The fallback is off for the rest of this run.']; }
    else if (!viaContext.error) result = {...classify(viaContext, cfg), receipt: viaContext.receipt, directHttp: page.http ?? null};
    else result.notes = [...(result.notes || []), viaContext.error];
  }
  if (page.attempts > 1) result.notes = [...(result.notes || []), `Answered after ${page.attempts} attempts.`];
  return coverage(result, cfg.page);
}

// Runs a bounded pool. `onResult` is awaited per store so callers can checkpoint.
export async function runFleet(targets, cfg, {concurrency = 4, onResult, io = {}, pause = 250, signal} = {}) {
  const queue = [...targets]; const out = [];
  const shared = {...io, gate: io.gate || createGate()};
  async function worker() {
    while (queue.length && !signal?.aborted) {
      const t = queue.shift();
      const r = {...t, ...await checkStore(t, cfg, shared), checkedAt: new Date().toISOString()};
      r.activation = r.status === 'at-risk' ? activationLink(r.shop, cfg) : null;
      out.push(r); if (onResult) await onResult(r);
      if (pause) await sleep(pause);
    }
  }
  const n = Number.isInteger(concurrency) ? Math.max(1, Math.min(concurrency, 8)) : 4;
  await Promise.all(Array.from({length: n}, worker));
  return out;
}

// Two addresses can reach the same Shopify store (a custom domain and its myshopify.com address).
// The first row with a usable result keeps the store; the others become "Same store".
export function markDuplicates(rows) {
  const byShop = new Map();
  for (const r of [...rows].sort((a, b) => (a.line ?? 0) - (b.line ?? 0))) {
    if (!r.shop || r.status === 'invalid' || r.status === 'duplicate') continue;
    if (!byShop.has(r.shop)) byShop.set(r.shop, []);
    byShop.get(r.shop).push(r);
  }
  for (const [shop, group] of byShop) {
    if (group.length < 2) continue;
    const keep = group.find(r => CHECKED.includes(r.status)) || group.find(r => r.status === 'home-only') || group[0];
    for (const r of group) if (r !== keep) Object.assign(r, {status: 'duplicate', duplicateOf: keep.line, activation: null, reason: `Same store as line ${keep.line} (${keep.host}, ${shop}). Counted once.`});
  }
  return rows;
}

// Compare only results from the same storefront and the same observations.
function comparisonGap(p, r) {
  if (!CHECKED.includes(p.status) || !CHECKED.includes(r.status)) return 'One or both scans were incomplete.';
  if (p.shop && r.shop && p.shop !== r.shop) return 'The Shopify store ID changed.';
  if ((p.checkedPage || null) !== (r.checkedPage || null)) return 'The two scans checked different product pages.';
  if (p.finalUrl && r.finalUrl && (hostOf(p.finalUrl) !== hostOf(r.finalUrl) || pathOf(p.finalUrl) !== pathOf(r.finalUrl))) return 'The storefront redirected to a different page.';
  if (Boolean(p.rendered) !== Boolean(r.rendered) || (p.via || 'direct') !== (r.via || 'direct')) return 'The scans used different ways to read the page.';
  return null;
}

export function compare(rows, previous = [], verifyPrevious = null) {
  const skipped = r => r.status === 'invalid' || r.status === 'duplicate';
  const prior = new Map(previous.filter(p => p.host && !skipped(p)).map(p => [p.host, p]));
  for (const r of rows) {
    delete r.previousStatus;
    if (skipped(r)) { r.change = null; continue; }
    const p = r.host ? prior.get(r.host) : null;
    if (!p) { r.change = previous.length && r.host ? 'new' : null; continue; }
    const gap = verifyPrevious && !verifyPrevious(p)
      ? 'The earlier scan has missing or inconsistent evidence.'
      : comparisonGap(p, r);
    if (gap) {
      r.change = 'not compared';
      const hold = r.status === 'at-risk';
      if (hold) r.activation = null;
      const note = 'Not compared: ' + gap + (hold ? ' Check the store before contacting the merchant. No notice was created.' : '');
      r.notes = unique([...(r.notes || []), note]);
      continue;
    }
    r.previousStatus = p.status;
    const themeChanged = p.theme?.id && r.theme?.id && String(p.theme.id) !== String(r.theme.id);
    if (p.status === r.status) r.change = themeChanged ? 'theme changed' : 'same';
    else if (['at-risk', 'double'].includes(p.status) && r.status === 'migrated') r.change = 'fixed';
    else if (p.status === 'migrated' && ['at-risk', 'double', 'absent'].includes(r.status)) r.change = themeChanged ? 'regressed after theme change' : 'regressed';
    else r.change = 'changed';
  }
  return rows;
}

export function counts(rows) {
  const c = Object.fromEntries(Object.keys(STATUS).map(k => [k, 0]));
  for (const r of rows) c[r.status] = (c[r.status] || 0) + 1;
  return c;
}

// ---------- single-store command ----------
const FULL = 'https://payhip.com/b/z1LVw';
const HELP = `SwitchProof check ${VERSION} (free, one store)

  node check.mjs <store address>
      Lists the script tags, app embed assets and app blocks on the page,
      and suggests --script and --embed values.

  node check.mjs <store address> --script <part of your script URL> --embed <extension handle>
      Says whether that store is at risk on March 1, 2027.

Options
  --page product     Also read one product page, for apps that only load there.
  --path <path>      Read a fixed storefront path instead of the home page.
  --json             Print the result as JSON.
  --version          Print the version.

Exit codes: 0 checked, 1 usage or network error, 2 the store could not be read.
Checking a whole install list, with activation links, merchant notices and a report: ${FULL}`;

function parseArgs(argv) {
  const o = {script: [], embed: [], _: []};
  const known = ['script', 'embed', 'path', 'page', 'json', 'help', 'version'];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h') { o.help = true; continue; }
    if (a === '-v') { o.version = true; continue; }
    if (!a.startsWith('--')) { o._.push(a); continue; }
    const [k, inline] = a.slice(2).split(/=(.*)/s);
    if (!known.includes(k)) throw Error(`Unknown option --${k}. Run node check.mjs --help for the list.`);
    if (['json', 'help', 'version'].includes(k)) { o[k] = true; continue; }
    const v = inline ?? argv[++i];
    if (v === undefined || (inline === undefined && v.startsWith('--'))) throw Error(`--${k} needs a value.`);
    if (k === 'script' || k === 'embed') o[k].push(...v.split(',').map(s => s.trim()).filter(Boolean)); else o[k] = v;
  }
  return o;
}

async function main() {
  const [major] = process.versions.node.split('.').map(Number);
  if (major < 22) throw Error(`Node 22 or newer is needed. This is Node ${process.versions.node}.`);
  const o = parseArgs(process.argv.slice(2));
  if (o.version) return console.log(VERSION);
  if (o.help || !o._.length) return console.log(HELP);
  if (o._.length > 1) throw Error(`Give one store address. Unexpected argument "${o._[1]}".`);
  if (o.page && !['home', 'product'].includes(o.page)) throw Error('--page must be home or product.');
  if (o.page === 'product' && o.path) throw Error('Use either --page product or --path, not both.');
  const target = normalize(o._[0], checkPath(o.path || '/'));
  if (!target.ok) throw Error(`${target.reason}: ${o._[0]}`);
  const cfg = {script: matcher(o.script), embed: matcher(o.embed), markers: [], page: o.page || 'home'};
  checkScript(cfg.script);
  const discovery = cfg.script.empty && cfg.embed.empty;
  // Discovery reads the same pages as a verdict, then lists everything instead of only matches.
  const pages = [];
  const io = {retryDelay: 2000, onCheckedPage: discovery ? p => pages.push(p.html) : undefined};
  const r = await checkStore(target, cfg, io);
  if (o.json) { console.log(JSON.stringify({tool: 'SwitchProof check', version: VERSION, url: target.url, ...r, label: STATUS[r.status].label}, null, 2)); if (STATUS[r.status].group === 'other') process.exitCode = 2; return; }
  console.log(`${target.url}${r.http ? `  HTTP ${r.http}` : ''}${r.finalUrl && r.finalUrl !== target.url ? `  (ended at ${r.finalUrl})` : ''}`);
  if (r.status === 'home-only') {
    console.log('Home only: ' + STATUS[r.status].help);
    process.exitCode = 2;
    if (!discovery) { for (const note of r.notes || []) console.log('  ' + note); return; }
  } else if (STATUS[r.status].group === 'other') { console.log(`${STATUS[r.status].label}: ${r.reason}`); process.exitCode = 2; return; }
  if (r.checkedPage) console.log(`Product page: ${r.checkedPage}`);
  console.log(`Store ID: ${r.shop || 'not shown'}   Live theme: ${r.theme ? `${r.theme.name} (${r.theme.id})` : 'not shown'}`);
  if (discovery) {
    for (const note of r.notes || []) console.log('  ' + note);
    const html = pages.join('\n');
    const loader = loaderUrls(html), blocks = appBlocks(html), assets = extensionAssets(html);
    const show = (t, l) => { console.log(`\n${t} (${l.length})`); for (const u of l) console.log('  ' + u); if (!l.length) console.log('  none'); };
    show('Script tags in the legacy loader', loader.map(loaderLine));
    show('App embed and app block markers', blocks);
    show('Theme app extension assets', assets);
    show('App blocks known only by their ID', blockLines(pages));
    const ideas = scriptIdeas(loader);
    const embedIdeas = [...new Set([...assets.map(extensionHandle), ...blocks.map(b => b.match(/^shopify:\/\/apps\/[^/]+\//)?.[0]), ...blockIdeas(pages, loader)].filter(Boolean))];
    console.log('\nCandidate values (pick the ones that belong to your app):');
    for (const s of ideas) console.log(`  --script ${s}`);
    for (const e of embedIdeas) console.log(`  --embed ${e}`);
    if (!ideas.length && !embedIdeas.length) console.log('  none on this page. Try --page product if your app only loads on product pages.');
    const unnamed = [...new Set(assets.filter(u => !extensionHandle(u)).map(extensionName))].filter(Boolean);
    if (unnamed.length) console.log(`\nNo handle in the address of: ${unnamed.join(', ')}. These are release names and change with every release. If one is yours, use your shopify://apps/ value or the name of a file it loads, such as yourapp.js.`);
    console.log('\nRun again with --script and --embed for a verdict.');
    return;
  }
  console.log(`\n${STATUS[r.status].label}: ${r.reason}`);
  for (const [t, l] of [['Script tag', r.legacy], ['App embed', r.embed], ['Theme code', r.themeCode]]) if (l?.length) console.log(`  ${t}: ${l.join(', ')}`);
  for (const n of r.notes || []) console.log('  ' + n);
  console.log(`\nChecking every store that installed your app, with activation links and merchant notices: ${FULL}`);
}

import {fileURLToPath} from 'node:url';
import {realpathSync} from 'node:fs';
const isMain = (() => { try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
if (isMain) main().catch(e => { console.error('SwitchProof:', String(e?.message || e).split('\n')[0]); process.exitCode = 1; });
