import test from 'node:test'; import assert from 'node:assert/strict';
import {execFile} from 'node:child_process'; import {promisify} from 'node:util'; import {fileURLToPath} from 'node:url';
import {classify, checkStore, matcher, normalize, productLink, extensionHandle, upstream, scriptIdeas, loaderUrls, VERSION} from '../check.mjs';
const run = promisify(execFile);
const CLI = fileURLToPath(new URL('../check.mjs', import.meta.url));

// Synthetic storefront pages with the same structure as live Shopify themes.
const loader = urls => `<script>(function() {\n  function asyncLoad() {\n    var urls = ${JSON.stringify(urls).replaceAll('/', '\\/')};\n  };\n})();</script>`;
const head = '<script>Shopify.shop = "acme.myshopify.com";\nShopify.theme = {"name":"Dawn","id":1,"role":"main"};\n</script>';
const page = ({legacy = true, embed = false, theme = false, links = ''} = {}) => `<html><head>${head}${loader(legacy ? ['https://cdn.acme-app.example.com/app.js?shop=acme.myshopify.com'] : [])}${embed ? '<script src="https://cdn.shopify.com/extensions/0199/acme-embed-12/assets/app.js"></script>' : ''}</head><body>${links}${theme ? '<script src="https://cdn.acme-app.example.com/app.js"></script>' : ''}</body></html>`;
const cfg = {script: matcher(['cdn.acme-app.example.com/app.js']), embed: matcher(['acme-embed'])};
const ok = html => ({http: 200, finalUrl: 'https://acme.example.com/', html});
const respond = (body, status, url) => Object.defineProperty(new Response(body, {status, headers: {'content-type': 'text/html'}}), 'url', {value: url});

test('A word in another app\'s file name is not your embed', () => {
  const html = page().replace('</head>', '<script src="https://cdn.shopify.com/extensions/x/page-builder-9/assets/page-builder-integration-acme-embed.js"></script></head>');
  const r = classify(ok(html), cfg); assert.equal(r.status, 'at-risk'); assert.match(r.notes.join(' '), /another extension \(page-builder\)/);
});
test('Classifies script tag, app embed and theme code', () => {
  assert.equal(classify(ok(page()), cfg).status, 'at-risk');
  assert.equal(classify(ok(page({embed: true})), cfg).status, 'double');
  assert.equal(classify(ok(page({theme: true})), cfg).status, 'theme-code');
  assert.equal(classify(ok(page({legacy: false, embed: true})), cfg).status, 'migrated');
  assert.equal(classify(ok(page({legacy: false})), cfg).status, 'absent');
});
test('Matches a script tag that Shopify caches, whatever the code in its address', () => {
  const cached = code => `//cdn.shopify.com/proxy/${code}/cdn.acme-app.example.com/app.js?shop=acme.myshopify.com&sp-cache-control=cHVibGljLCBtYXgtYWdlPTkwMA`;
  for (const code of ['2d340853ab78148a07ba6bacfd7f3800b662bae6364d21cccae656a6a1af5524', '1957117a0cebd9803de334e8db78f9ccfc40d7d5eb5fbb68a96f38ca6472c389']) {
    const html = `<html><head>${head}${loader([cached(code)])}</head></html>`;
    for (const p of ['cdn.acme-app.example.com/app.js', 'https://cdn.acme-app.example.com/app.js']) assert.equal(classify(ok(html), {...cfg, script: matcher([p])}).status, 'at-risk', p);
    assert.deepEqual(scriptIdeas(loaderUrls(html)), ['cdn.acme-app.example.com/app.js']);
  }
  assert.equal(upstream('https://cdn.acme-app.example.com/app.js'), 'https://cdn.acme-app.example.com/app.js');
});
test('Names pages it cannot read', () => {
  assert.equal(classify({http: 200, finalUrl: 'https://acme.example.com/password', html: ''}, cfg).status, 'locked');
  assert.equal(classify({http: 404, finalUrl: 'https://gone.myshopify.com/', html: '{"errors":"Not Found"}'}, cfg).status, 'unavailable');
  assert.equal(classify({http: 403, finalUrl: 'https://acme.example.com/', html: ''}, cfg).status, 'blocked');
  assert.match(classify(ok('<img src="https://cdn.shopify.com/s/files/1/a.jpg">'), cfg).reason, /headless/);
});
test('Reads a product page when asked', async () => {
  const pages = {'https://acme.example.com/': page({links: '<a href="/products/tee">t</a>'}), 'https://acme.example.com/products/tee': page({theme: true})};
  const r = await checkStore({url: 'https://acme.example.com/'}, {...cfg, page: 'product'}, {fetchImpl: async u => respond(pages[u] ?? '', pages[u] ? 200 : 404, u), retryDelay: 0});
  assert.equal(r.status, 'theme-code'); assert.equal(r.checkedPage, '/products/tee');
});
test('Helpers: addresses, patterns, product links, extension handles', () => {
  assert.equal(normalize('Acme.example.com/x').url, 'https://acme.example.com/');
  assert.equal(normalize('localhost').ok, false);
  assert.throws(() => matcher(['cdn.shopify.com']));
  assert.equal(productLink('<a href="/collections/a/products/b">b</a>', 'https://acme.example.com/'), '/products/b');
  assert.equal(extensionHandle('https://cdn.shopify.com/extensions/x/acme-embed-12/assets/app.js'), 'acme-embed');
  assert.equal(extensionHandle(`https://cdn.shopify.com/extensions/x/acme-embed-12-${'7fbfa44b'.repeat(8)}/assets/app.js`), 'acme-embed');
  assert.equal(extensionHandle('https://cdn.shopify.com/extensions/x/v3.5.0/assets/app.js'), null);
});
test('Command line: version, help, bad options', async () => {
  assert.equal((await run(process.execPath, [CLI, '--version'])).stdout.trim(), VERSION);
  assert.match((await run(process.execPath, [CLI, '--help'])).stdout, /--page product/);
  await assert.rejects(run(process.execPath, [CLI, 'a.example.com', '--scirpt', 'x']), e => /Unknown option --scirpt/.test(e.stderr) && e.code === 1);
  await assert.rejects(run(process.execPath, [CLI, 'localhost']), e => /Not a public hostname/.test(e.stderr));
});

test('Product checks ignore template placeholders and prefer merchandise to gift cards', () => {
  const base = 'https://acme.example.com/';
  const gifts = '<a href="/products/digital-gift-card">Voucher</a>';
  const template = '<a href="/products/{{product.handle}}"></a><a href="/products/${handle}"></a><a href="/products/%7B%7Bitem%7D%7D"></a>';
  const item = '<a href="/fr-ca/collections/sale/products/blue-tee?variant=3">Shirt</a>';
  assert.equal(productLink(template, base), null);
  assert.equal(productLink(gifts + template + item, base), '/fr-ca/products/blue-tee');
  assert.equal(productLink(gifts + '<a href="https://elsewhere.example/products/tee">', base), '/products/digital-gift-card');
  assert.equal(productLink('<a href="/products/gift-cardigan">' + item, base), '/products/gift-cardigan');
  assert.equal(productLink('<a href="/products/%E5%B8%BD%E5%AD%90">', base), '/products/%E5%B8%BD%E5%AD%90');
});

test('A product-only embed is found even when the gift card is listed first', async () => {
  const root = 'https://acme.example.com/';
  const home = page({links: '<a href="/products/gift-card">Gift card</a><a href="/products/socks">Socks</a>'});
  const requests = [];
  const fetchImpl = async url => {
    requests.push(url);
    return respond(url === root ? home : page({embed: url === root + 'products/socks'}), 200, url);
  };
  const result = await checkStore({url: root}, {...cfg, page: 'product'}, {fetchImpl, retryDelay: 0});
  assert.deepEqual(requests, [root, root + 'products/socks']);
  assert.equal(result.checkedPage, '/products/socks');
  assert.equal(result.status, 'double');
});

test('Product evidence must belong to the home store, even after a redirect', async () => {
  const root = 'https://acme.example.com/', product = '/products/tee';
  const home = page({links: `<a href="${product}">tee</a>`});
  const own = page({embed: true});
  const other = own.replace(/Shopify\.shop = "[^"]+"/, 'Shopify.shop = "unrelated.myshopify.com"');
  const unknown = own.replace(/Shopify\.shop = "[^"]+";/, '');
  for (const [html, destination, expected] of [
    [other, root+'products/tee', false], [other, 'https://other.example.com/products/tee', false],
    [unknown, 'https://other.example.com/products/tee', false], [own, root, false],
    [own, 'https://de.example.com/de/products/tee', true], [unknown, root+'products/tee?variant=70', true],
  ]) {
    const accepted = [];
    const fetchImpl = async url => url === root ? respond(home, 200, root) : respond(html, 200, destination);
    const r = await checkStore({url: root}, {...cfg, page: 'product'}, {fetchImpl, onCheckedPage: p => accepted.push(p.finalUrl)});
    assert.equal(r.status, expected ? 'double' : 'at-risk', destination);
    assert.deepEqual(accepted, expected ? [root,destination] : [root]);
    assert.equal(r.checkedPage, expected ? new URL(destination).pathname : undefined);
    if (!expected) assert.match(r.notes.join(' '), /only the home page/i);
  }
});

test('A collection on a different shop cannot supply a product link', async () => {
  const root = 'https://acme.example.com/', requests = [];
  const foreign = page({links:'<a href="/products/wrong">wrong</a>'}).replace(/Shopify\.shop = "[^"]+"/, 'Shopify.shop = "elsewhere.myshopify.com"');
  const fetchImpl = async u => { requests.push(u); return respond(u === root ? page() : foreign, 200, u); };
  const result = await checkStore({url: root}, {...cfg, page:'product'}, {fetchImpl});
  assert.deepEqual(requests, [root,root+'collections/all']);
  assert.equal(result.status, 'at-risk'); assert.match(result.notes.join(' '), /different store/i);
});
