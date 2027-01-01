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
    assert.equal(r.status, expected ? 'double' : 'home-only', destination);
    if (!expected) assert.equal(r.homeStatus, 'at-risk');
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
  assert.equal(result.status, 'home-only'); assert.equal(result.homeStatus, 'at-risk'); assert.match(result.notes.join(' '), /different store/i);
});

test('Only live storefront markup counts as a theme copy or embed', () => {
  const ext = '<script src="https://cdn.shopify.com/extensions/id/sunny-embed-23/assets/app.js"></script>';
  const tag = '<script src="https://sunny.example/widget.js"></script>';
  const config = {script: matcher(['sunny.example/widget.js']), embed: matcher(['sunny-embed'])};
  const insert = markup => classify(ok(page({legacy:false,links:markup})),config);
  for (const markup of [`<!-- ${ext} -->`, `<!-- ${tag} -->`, `<textarea>${tag}</textarea>`,
    `<template><template>${ext}</template>${tag}</template>`, `<noscript>${tag}</noscript>`,
    `<script type="application/json">{"example":"${ext.replaceAll('"','\\"')}"}</script>`,
    `<script>let html = '<script src="https://sunny.example/widget.js">';</script>`]) {
    assert.equal(insert(markup).status, 'absent', markup);
    assert.equal(insert(markup+ext).status, 'migrated', markup);
    assert.equal(insert(markup+tag).status, 'theme-code', markup);
  }
  const data = '<script type="application/json">{"asset":"https://cdn.shopify.com/extensions/id/sunny-embed-23/assets/widget.js"}</script>';
  const uncertain = insert(data);
  assert.equal(uncertain.status,'absent'); assert.match(uncertain.notes.join(' '),/in a browser/);
  assert.doesNotMatch(insert(data + ext).notes.join(' '),/in a browser/);
  const block = '<!-- BEGIN app block: shopify://apps/sunny-embed/blocks/main/abc -->';
  assert.equal(insert(block+'<!-- END app block -->').status,'migrated');
  assert.equal(insert(`<template>${block}${tag}<!-- END app block --></template>`).status,'absent');
  assert.equal(insert('<!-- BEGIN app block: shopify://apps/other/blocks/sunny-embed/xyz --><!-- END app block -->').status,'absent');
  assert.equal(insert(`<div data-class="shopify-app-block">${tag}</div>`).status,'theme-code');
  assert.equal(insert(`<div class="shopify-app-block-placeholder">${tag}</div>`).status,'theme-code');
  assert.equal(insert(`<div class='shopify-block shopify-app-block'>${tag}</div>`).status,'migrated');
});

test('Loader parsing allows line breaks and stays in its own script', () => {
  const url = 'https://sunny.example/widget.js?shop=test.myshopify.com';
  const split = `<script>function asyncLoad ( ) {\n const urls = [\n "${url}"\n ]; }</script>`;
  assert.deepEqual(loaderUrls(split),[url]);
  assert.deepEqual(loaderUrls(loader([null, url, 2, url])),[url]);
  assert.deepEqual(loaderUrls('<!-- '+loader([url])+' -->'),[]);
  assert.deepEqual(loaderUrls(`<script>function asyncLoad() {}</script><script>var urls = ["${url}"];</script>`),[]);
  assert.deepEqual(loaderUrls('<script>function asyncLoad() {var urls = [broken];}</script>'+split),[url]);
  assert.deepEqual(loaderUrls(`<script>function asyncLoad(){var urls=["${url}&group=[];x"];}</script>`),[url+'&group=[];x']);
});

test('Product selection skips inert links and accepts a trailing slash', () => {
  const base='https://acme.example.com/';
  const decoy='<a href="/products/old">';
  const html=`<!-- ${decoy} --><script>const fake = '${decoy}'</script><template>${decoy}</template><a data-href="/products/old"><a href='/products/live/?variant=3'>`;
  assert.equal(productLink(html, base),'/products/live/');
  assert.equal(productLink('<a href="/products/not%2Fa-handle"><a href="/products/good">',base),'/products/good');
});

test('An app block with another script address is noted, and counted once its ID is given', () => {
  const id = 'AK2cvU1YxM2RudVVoa__17368511000352060744';
  const html = `<script>Shopify.shop = "acme-test.myshopify.com";</script><script>function asyncLoad() { var urls = ["https://api.sunny.example/loader.js"]; }</script><div id="shopify-block-${id}" class="shopify-block shopify-app-block"><script src="/a/sunny/loader.js"></script></div>`;
  const go = embed => classify(ok(html), {script: matcher(['api.sunny.example/loader.js']), embed: matcher([embed])});
  assert.equal(go('sunny-embed').status, 'at-risk'); assert.match(go('sunny-embed').notes.join(' '), new RegExp('--embed ' + id));
  assert.equal(go(id).status, 'double');
});

test('Use the real script attributes, including minified HTML, and ignore examples inside attributes', () => {
  const url = '//cdn.sundial.example/widget.js';
  const config = {script: matcher(['cdn.sundial.example/widget.js']), embed: matcher(['sundial-app'])};
  const check = html => classify({http:200, finalUrl:'https://acme.example.com/', html:'<script>Shopify.shop="acme.myshopify.com";</script>'+html}, config);
  const active = `<script defer src=${url}></script>`;
  const loader = `<script>function asyncLoad() { const urls = ["${url}"]; }</script>`;
  for (const tag of [active, `<SCRIPT SRC = ${url} async></SCRIPT>`,
    `<script data-rule="a > b" type="module" src="${url}"></script>`,
    `<script data-note='try src="//example.org/demo.js"' src="${url}"></script>`,
    `<script data-note='type="application/json"' src="${url}"></script>`,
    `<script-placeholder></script-placeholder>${active}`]) {
    assert.equal(check(tag).status, 'theme-code', tag);
    assert.equal(check(`<div class=shopify-app-block>${tag}</div>`).status, 'migrated', tag);
    assert.equal(check(`${loader}<div data-a="x > 2" class='shopify-app-block'>${tag}</div>`).status, 'double', tag);
  }
  for (const tag of [`<script data-src="${url}"></script>`, `<script data-demo='use src="${url}"'></script>`,
    `<span title='sample <script src="${url}"></script>'></span>`, `<script-placeholder src="${url}"></script-placeholder>`,
    `<script src=//other.example/demo.js src="${url}"></script>`, `<script type="text/plain" src="${url}"></script>`,
    `<script type="text/lazyload" src="${url}"></script>`]) {
    assert.equal(check(tag).status, 'absent', tag);
    assert.equal(check(`${loader}<div class='shopify-app-block'>${tag}</div>`).status, 'at-risk', tag);
    assert.equal(check(tag+active).status, 'theme-code', tag);
  }
  assert.equal(check(`<div aria-label='use class="shopify-app-block"'>${active}</div>`).status, 'theme-code');
  const nested = check(`<div class=shopify-app-block><div class=shopify-app-block>${active}</div>${active}</div>`);
  assert.equal(nested.status, 'migrated');
  assert.deepEqual(nested.themeCode, []);
  assert.equal(check(`<div class=shopify-app-block><section id='shopify-section-footer'>${active}</section>`).status, 'theme-code');
});

// Fictional storefronts. Browser-visible links, inline loaders and Shopify block
// comments must not be confused with markup pasted into an attribute or example.
test('Read only real product links, including unquoted and entity-encoded hrefs', () => {
  const origin = 'https://store.example/';
  const valid = '<a href="/products/shirt">Shirt</a>';
  for (const decoy of [
    `<div title='copy href="/products/example"'></div>`,
    `<a href="/pages/about" href="/products/duplicate">About</a>`,
    '<span href="/products/not-a-link"></span>',
    '<a data-href="/products/data" title=\'sample href="/products/demo"\'>',
    '<a href="javascript:/products/no">no</a>',
    '<a href="/products/stale.json">metadata</a>',
    '<template><a href=/products/hidden></a></template>',
    '<a href="https://another.example/products/other">Other</a>',
  ]) assert.equal(productLink(decoy + valid, origin), '/products/shirt',decoy);
  assert.equal(productLink('<A data-info="x > y" HREF=/fr-ca/collections/sale/products/mug?color=red>',origin),'/fr-ca/products/mug');
  assert.equal(productLink('<area href="&#47;products&#x2f;hat#red">',origin),'/products/hat');
  assert.equal(productLink('<a href=//store.example/products/item>',origin),'/products/item');
  assert.equal(productLink('<a href=" /products/gift-card "><a href=/products/socks>',origin),'/products/socks');
  assert.equal(productLink('<a href="/products/%7Bitem%7D">'+valid,origin),'/products/shirt');
});

test('A script tag loader is evidence only inside an executable inline script', () => {
  const src='https://vendor.example/widget.js';
  const body=`function asyncLoad(){var urls=["${src}"];}`;
  const yes=`<script>${body}</script>`;
  for (const decoy of [
    `<pre>${body}</pre>`, `<div data-code='${body}'></div>`,
    `<style>/* ${body} */</style>`, `<script src="/other.js">${body}</script>`,
    `<script src="">${body}</script>`, `<script type="text/plain">${body}</script>`,
    `<template>${yes}</template>`, `<!-- ${yes} -->`,
  ]) {
    assert.deepEqual(loaderUrls(decoy),[],decoy);
    assert.deepEqual(loaderUrls(decoy+yes),[src],decoy);
  }
  assert.deepEqual(loaderUrls(`<script type="module">${body}</script>`),[src]);
  assert.deepEqual(loaderUrls('<script>function asyncLoad(){</script><script>var urls=["'+src+'"];</script>'),[]);
});

test('App block markers are comments, never quoted examples in other tags', () => {
  const block='<!-- BEGIN app block: shopify://apps/zen-cart/blocks/feature/123 -->';
  const end='<!-- END app block -->';
  const tag='<script src="https://vendor.example/widget.js"></script>';
  const cfg={script:matcher(['vendor.example/widget.js']),embed:matcher(['zen-cart'])};
  const status=html=>classify({http:200,html:`<script>Shopify.shop="store.myshopify.com";</script>${html}`},cfg).status;
  assert.equal(status(`<div title='${block}'></div>${tag}<div title='${end}'></div>`),'theme-code');
  assert.equal(status(`<div title='${block}${end}'></div>`),'absent');
  assert.equal(status(`${block}<span data-doc='${end}'></span>${tag}${end}`),'migrated');
  assert.equal(status(`${block}${end}`),'migrated');
});

test('Text inside iframe and legacy raw-text elements is not live storefront markup', () => {
  const src='https://vendor.example/widget.js';
  const cfg={script:matcher(['vendor.example/widget.js']),embed:matcher(['zen-cart'])};
  const tag=`<script src="${src}"></script>`;
  for(const name of ['iframe','xmp','noembed','noframes','textarea','title','noscript']){
    const sample=`<${name}>${tag}<a href="/products/paste"></a></${name}>`;
    const html=`<script>Shopify.shop="store.myshopify.com";</script>${sample}`;
    assert.equal(classify({http:200,html},cfg).status,'absent',name);
    assert.equal(classify({http:200,html:html+tag},cfg).status,'theme-code',name);
    assert.equal(productLink(html+'<a href=/products/real>','https://store.example/'),'/products/real',name);
  }
});

test('Product metadata and eGift cards do not displace a regular product link', () => {
  const base='https://store.example/';
  const regular='<a href="/products/coffee-mug">Mug</a>';
  assert.equal(productLink('<link rel="canonical" href="/products/page">'+regular,base),'/products/coffee-mug');
  for(const slug of ['egift-cards','e-gift-card','custom_egift_card','giftcard']){
    const gift=`<a href="/products/${slug}">Gift</a>`;
    assert.equal(productLink(gift+regular,base),'/products/coffee-mug',slug);
    assert.equal(productLink(gift,base),'/products/'+slug);
  }
  assert.equal(productLink('<a href=/products/gift-cardigan>'+regular,base),'/products/gift-cardigan');
});

test('A skipped classic fallback cannot hide a script-tag dependency', () => {
  const url = 'https://cdn.widget.example/app.js';
  const ext = 'https://cdn.shopify.com/extensions/abc/widget-kit-12/assets/app.js';
  const rules = {script:matcher(['cdn.widget.example/app.js']), embed:matcher(['widget-kit'])};
  const scan = body => classify(ok(head + body), rules);
  const tag = (attrs, src) => '<script ' + attrs + ' src="' + src + '"></script>';
  const inline = attrs => loader([url]).replace('<script>', '<script ' + attrs + '>');
  for (const attrs of ['nomodule', 'NOMODULE="false"', 'type=text/javascript nomodule', 'language=VBScript',
    'language="JavaScript "', 'type=" "', 'type=" module "', 'type="&#160;text/javascript"']) {
    assert.deepEqual(loaderUrls(inline(attrs)), [], attrs);
    assert.equal(scan(tag(attrs, url)).status, 'absent', attrs);
    const r = scan(loader([url]) + tag(attrs, url) + tag(attrs, ext));
    assert.equal(r.status, 'at-risk', attrs);
    assert.deepEqual(r.embed, [], attrs);
    assert.deepEqual(r.themeCode, [], attrs);
    assert.match(r.notes.join(' '), /inactive script/, attrs);
  }
  for (const attrs of ['type=MoDuLe nomodule', 'language=JavaScript1.5', 'type="" language=VBScript',
    'type=" text/javascript "', 'type="&#9;application/javascript&#9;"']) {
    assert.deepEqual(loaderUrls(inline(attrs)), [url], attrs);
    assert.equal(scan(tag(attrs, url)).status, 'theme-code', attrs);
    assert.equal(scan(tag(attrs, ext)).status, 'migrated', attrs);
  }
  assert.equal(scan(tag('type=module', ext) + tag('nomodule', url)).status, 'migrated');
});

test('The free checker never classifies the first chunk of an oversized page', async () => {
  const root = 'https://acme.example.com/';
  for (const product of [false, true]) {
    let calls = 0;
    const result = await checkStore({url: root}, {...cfg, page: 'product'}, {retryDelay: 0, fetchImpl: async url => {
      calls++;
      if (product && url === root) return respond(page({links:'<a href="/products/tee">Tee</a>'}), 200, root);
      const chunk = Buffer.alloc(6_000_001, 32); chunk.write(page());
      return respond(new ReadableStream({start(c) { c.enqueue(chunk); c.enqueue(Buffer.from(page({embed:true}))); c.close(); }}), 200, url);
    }});
    assert.equal(calls, product ? 2 : 1); assert.equal(result.status, product ? 'home-only' : 'error');
    assert.match([result.reason, ...(result.notes || [])].join(' '), /6,000,000-byte/);
    if (product) assert.equal(result.homeStatus,'at-risk');
  }
});

test('A product served under another theme is excluded from the verdict and discovery', async () => {
  const home = 'https://acme.example.com/';
  for (const id of ['2', '"1"', 'null']) {
    const accepted = [], body = page({legacy: false, embed: true}).replace('"id":1', '"id":' + id);
    const fetchImpl = async url => respond(url === home ? page({links: '<a href="/products/tee">Tee</a>'}) : body, 200, url);
    const r = await checkStore({url: home}, {...cfg, page: 'product'}, {fetchImpl, onCheckedPage: p => accepted.push(p.finalUrl)});
    assert.equal(r.status, id === '2' ? 'home-only' : 'double');
    if (id === '2') {
      assert.deepEqual(accepted, [home]); assert.deepEqual(r.embed, []); assert.equal(r.homeStatus, 'at-risk');
      assert.match(r.notes.join(' '), /different theme IDs/);
    } else assert.equal(accepted.length, 2);
  }
});

test('A dead product link on the home page gets one more try', async () => {
  const root = 'https://acme.example.com/';
  const home = page({links: '<a href="/products/old">old</a><a href="/products/tee">tee</a><a href="/products/mug">mug</a>'});
  const run = async old => {
    const seen = [];
    const fetchImpl = async u => { seen.push(u.replace(root, '/')); const [html, status, to] = u === root ? [home, 200] : u.endsWith('/old') ? old : [page({embed: true}), 200]; return respond(html, status, to || u); };
    return {r: await checkStore({url: root}, {...cfg, page: 'product'}, {fetchImpl, retryDelay: 0}), seen};
  };
  for (const old of [[page(), 404], [page(), 200, root]]) {
    const {r, seen} = await run(old);
    assert.deepEqual(seen, ['/', '/products/old', '/products/tee']); assert.equal(r.status, 'double'); assert.equal(r.checkedPage, '/products/tee');
  }
  const refused = await run([page(), 403]);
  assert.deepEqual(refused.seen, ['/', '/products/old']); assert.equal(refused.r.status, 'home-only');
});

test('A collection from a different theme cannot supply the product URL', async () => {
  const home = 'https://acme.example.com/', seen = [];
  const other = page({links: '<a href="/products/tee">Tee</a>'}).replace('"id":1', '"id":2');
  const fetchImpl = async url => { seen.push(url); return respond(url === home ? page() : other, 200, url); };
  const r = await checkStore({url: home}, {...cfg, page: 'product'}, {fetchImpl});
  assert.deepEqual(seen, [home, home + 'collections/all']); assert.equal(r.status, 'home-only');
  assert.match(r.notes.join(' '), /different theme IDs/);
});

test('A sample ID before the real header cannot change the store or theme', () => {
  const example = head.replace('acme.', 'demo.').replace('"id":1', '"id":8');
  for (const sample of [`<!--${example}-->`, `<template>${example}</template>`,
    example.replace('<script>', '<script type="application/json">'), example.replace('<script>', '<script src="/other.js">')]) {
    const r = classify(ok(sample + page()),cfg);
    assert.equal(r.shop, 'acme.myshopify.com');
    assert.equal(r.theme.id, 1);
    assert.equal(classify(ok(sample),cfg).status,'not-shopify');
  }
});

test('Competing inline shop IDs leave the verdict open', () => {
  assert.equal(classify(ok(head + page()),cfg).status,'at-risk');
  assert.equal(classify(ok(head.replace('acme.', 'other.') + page()),cfg).status,'error');
});

test('A common example cannot make another merchant’s product part of this scan', async () => {
  const url='https://acme.example.com/';
  const home=`<!--${head}-->`+page({links:'<a href="/products/tee">Tee</a>'}).replaceAll('acme.myshopify.com','cedar.myshopify.com');
  const product=`<template>${head}</template>`+page({legacy:false,embed:true}).replaceAll('acme.myshopify.com','pine.myshopify.com');
  const r=await checkStore({url},{...cfg,page:'product'},{fetchImpl:async u=>respond(u===url?home:product,200,u),retries:0});
  assert.equal(r.status,'home-only');
  assert.equal(r.shop,'cedar.myshopify.com');
  assert.equal(r.checkedPage,undefined);
});
