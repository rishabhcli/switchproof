# SwitchProof check

[![test](https://github.com/rishabhcli/switchproof/actions/workflows/test.yml/badge.svg)](https://github.com/rishabhcli/switchproof/actions/workflows/test.yml)

Shopify stops loading script tags on storefronts on March 1, 2027. A store where your app still loads through a script tag loses your feature that day, unless the merchant has switched on your app embed.

`check.mjs` tells you where one store stands. It is a single file with no dependencies and runs on Node 22 or newer, on macOS, Windows and Linux.

```sh
curl -O https://raw.githubusercontent.com/rishabhcli/switchproof/main/check.mjs
node check.mjs a-store-with-your-app.com
```

The first run lists what the store loads: the script tags in Shopify's loader, your theme app extension assets under `cdn.shopify.com/extensions/`, any `BEGIN app block` markers and the IDs of app blocks that carry no app name. It ends with suggested values:

```
Candidate values (pick the ones that belong to your app):
  --script sellup.herokuapp.com/kartifyjs/kartify.js
  --embed upseller-product-upsell
```

A script tag created with `cache: true` loads from `cdn.shopify.com/proxy/<code>/your-host/...`, and the code is different on every store, so the suggestion is the address behind it. The same `--script` value matches cached and uncached tags.

Some embeds load nothing from `cdn.shopify.com/extensions/`, or start your script from another address than the script tag does. For those, `--embed` also takes the ID Shopify gives the app block, such as `AK2cvU1YxM2RudVVoa__17368511000352060744`. The first run lists the IDs with what each block loads. An embed's ID is normally the same on every store.

Pass yours for a verdict:

```sh
node check.mjs a-store-with-your-app.com --script cdn.yourapp.com/app.js --embed yourapp-embed
```

| Verdict | Meaning |
| --- | --- |
| At risk | Script tag only. The feature stops on March 1 unless the merchant switches on your embed. |
| Double load | Script tag and app embed. Shopify warns this can render UI twice or count events twice. |
| Theme code | A copy of your script is written into the theme. It survives the cutoff, outside your app's control. |
| Migrated | App embed only. |
| Not detected | Neither. Try `--page product` if your app only loads on product pages. |

When the store cannot be read, it says why: Unavailable (closed or paused store), Password page, Blocked (403, 429 or a bot check), No theme (not on Shopify, or a headless storefront where script tags never run) or Error (with the reason). Pages over 6,000,000 bytes after decompression are too large to check. The checker returns Home only if it can read the home page but cannot read the requested product page. It also returns Home only when the pages show different theme IDs during one scan. In either case it ignores the product page and exits with code 2. An oversized home page also exits with code 2.

Options:

- `--page product` also reads one product page, found from the home page or `/collections/all`. SwitchProof skips template placeholders and prefers a regular product to a gift card. If the product was deleted or redirects to another page of the same store, it tries one more product. If that one fails too, or the first opens another shop, only the home page counts.
- A reference in a comment, template or JSON data block does not prove an extension is running. When that is the only match, check the page in a browser before removing a script tag.
- If `--embed` finds nothing but an app block on the page names your script's host or your app, the verdict comes with a note and the value to add.
- `--path /collections/all` reads a fixed path instead of the home page.
- `--json` prints the full result as JSON.
- Exit codes: 0 checked, 1 usage or network error, 2 the store could not be read.

It makes one GET request per page, runs none of the page's scripts and never requests cart, checkout, account or admin pages. It needs no Shopify token or access scope. Rate limits are retried with Shopify's Retry-After header.

## Checking every store that installed your app

The full edition, [SwitchProof](https://payhip.com/b/z1LVw), runs the same engine across your whole install list:

- a report you can filter and search, with the evidence for each store
- Shopify's activation deep link and a ready-to-send merchant notice for every at-risk store
- CSV in and out with your own columns kept, up to 5,000 stores per run, Ctrl+C and resume, and comparison with an earlier run (fixed, regressed, lost after a theme change)
- stores listed under two addresses counted once
- an optional [Context.dev](https://context.dev) fallback for stores that block automated requests
- a visual check that loads product pages with and without your script tag and compares screenshots

![Fleet report](docs/report.png)

![Store detail with activation link and notice](docs/store-detail.png)

![Command line run](docs/terminal.png)

The screenshots use a fictional 30-row demo. Every store is on `example.com`.

## Limits

A verdict describes the pages that were fetched, on the published theme, at that moment. An embed that renders nothing on the checked page looks like no embed. Password-protected stores can't be read from outside.

## Development

`check.mjs` is generated from the SwitchProof engine, so the free and full editions classify a store the same way. Tests: `node --test "test/*.test.mjs"`. CI runs them on macOS, Windows and Linux with Node 22 and 24.

Bugs and questions: open an issue. Security reports: see [SECURITY.md](SECURITY.md).

MIT License.
