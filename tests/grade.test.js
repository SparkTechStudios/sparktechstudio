// What a visitor gets back from the grader. Nothing here leaves this machine.
import assert from 'node:assert/strict'
import dns from 'node:dns'
import { EventEmitter } from 'node:events'
import http from 'node:http'
import https from 'node:https'
import { Readable } from 'node:stream'
import { mock, test } from 'node:test'
import handler from '../api/grade.js'
import { grade } from '../src/lib/grade.js'

function ask(query, method = 'GET') {
  return new Promise(resolve => {
    let status = 200
    const res = { setHeader() {}, status(code) { status = code; return res }, json(body) { resolve({ status, body }) } }
    handler({ method, headers: { 'x-forwarded-for': `test-${Math.random()}` }, query }, res)
  })
}

test('refuses what is not a public website, in words a visitor understands', async t => {
  t.mock.method(console, 'error', () => {})
  assert.equal((await ask({ url: 'example.com' }, 'POST')).status, 405)
  assert.equal((await ask({ url: '' })).status, 400)
  assert.equal((await ask({ url: 'localhost' })).status, 400)
  assert.deepEqual(await ask({ url: '169.254.169.254' }), { status: 400, body: { ok: false, error: 'We can only grade public websites.' } })
})

test('a name that points inside is refused, and one that does not exist is reported as unreachable', async t => {
  t.mock.method(console, 'error', () => {})
  const lookup = mock.method(dns, 'lookup', (host, _options, done) => host === 'inside.example'
    ? done(null, [{ address: '10.0.0.1', family: 4 }])
    : done(Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' })))
  t.after(() => lookup.mock.restore())
  assert.equal((await ask({ url: 'inside.example' })).body.error, 'We can only grade public websites.')
  const gone = await ask({ url: 'gone.example' })
  assert.equal(gone.status, 422)
  assert.match(gone.body.error, /could not reach that site/)
})

test('a failed grade never writes the address to the logs', async t => {
  const lines = []
  t.mock.method(console, 'error', (...args) => lines.push(args.join(' ')))
  const lookup = mock.method(dns, 'lookup', (host, _options, done) => done(Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' })))
  t.after(() => lookup.mock.restore())
  await ask({ url: 'https://quiet-shop.example/orders?id=5' })
  assert.equal(lines.length, 1)
  assert.doesNotMatch(lines[0], /quiet-shop|orders|id=5/)
})

// Made-up websites, answered from this list instead of the internet. An address that isn't on it doesn't exist.
function serve(t, sites) {
  t.mock.method(console, 'error', () => {})
  const asked = []
  const request = (url, options, done) => {
    const req = new EventEmitter(), site = sites[url.href]
    asked.push(url.href)
    req.end = () => setImmediate(() => {
      if (site === undefined || site.code) return req.emit('error', Object.assign(new Error('no answer'), { code: site?.code || 'ENOTFOUND' }))
      done(Object.assign(Readable.from([Buffer.from(site.status ? 'Go away' : site)]), { statusCode: site.status || 200, headers: {} }))
    })
    return req
  }
  for (const m of [http, https]) t.mock.method(m, 'request', request)
  return asked
}
const PHONE = '<meta name="viewport" content="width=device-width, initial-scale=1">'
const page = (body, head = PHONE) => `<!doctype html><html lang="en"><head><title>Rosa's Corner Bakery in Sampletown</title>${head}</head><body>${body}</body></html>`
const story = `<p>${'We bake bread and cakes every morning. '.repeat(30)}</p>`
const data = json => `<script type="application/ld+json">${JSON.stringify(json)}</script>`
async function check(t, html, at = 'shop.example/') {
  serve(t, { [`https://${at}`]: html })
  const { body } = await ask({ url: at })
  t.mock.restoreAll()
  return { ...body, by: Object.fromEntries((body.checks || []).map(c => [c.id, c])) }
}

test('a page that only sets the starting zoom to 1 fits a phone', async t => {
  const phone = async content => (await check(t, page(story, `<meta name="viewport" content="${content}">`))).by.mobile.earned
  assert.equal(await phone('initial-scale=1'), 1)
  assert.equal(await phone('initial-scale=1.0, minimum-scale=1, maximum-scale=5, viewport-fit=cover'), 1)
  assert.equal(await phone('width=1024, initial-scale=1'), 0)
  assert.equal(await phone('initial-scale=1.5'), 0)
  assert.equal((await check(t, page(story, ''))).by.mobile.earned, 0)
})

const rosa = { '@type': 'Bakery', name: 'Rosa', url: 'https://www.shop.example' }
test('a phone number that is written out, or in the shop\'s own record, is a way to get in touch', async t => {
  for (const way of ['<p>Call us at 2125550100</p>', '<div>Phone: <b>212.555.0100</b></div>', '<p>Fresh bread.<br>Phone: (212) 555-0100<br>Open daily</p>', '<h3>Tel : 1(212)555-0100</h3>', '<p>Order by phone: 212-555-0100</p>',
    '<p>12 Main Street, Sampletown, NY 10001</p><p>Phone: (212) 555-0100</p><footer>Tel: 212.555.0100</footer>',
    // Styles that hide something else
    '<style>.landing #foot, .foot:after, .menu ~ .big {display:none} .box{backface-visibility:hidden}</style><div id="foot" class="foot box">Tel: (212) 555-0100</div>', '<style>.old p{display:none}</style><div class="old"><p>Bread</p></div><footer><p>Phone: 212-555-0100</p></footer>',
    data({ ...rosa, telephone: 'tel:+12125550100' }), data({ '@graph': [rosa, { ...rosa, '@type': 'Organization', telephone: '212-555-0100' }, { '@type': 'Organization', name: 'Oven Works', url: 'https://ovens.example/', telephone: '212-555-0199' }] })]) {
    const { by: { cta } } = await check(t, page(story + way))
    assert.equal(cta.earned, 0.6, way)
    assert.match(cta.fix, /^There is a way to reach you, but no button/)
    // Beside a button the points stay what they were
    assert.equal((await check(t, page(`${story}${way}<a href="/items">Shop all items</a>`))).by.cta.earned, 0.6, way)
  }
})

test('a number that may be somebody else\'s, hidden or no phone number changes nothing: contact is still missing', async t => {
  const menu = `${story}<a href="/menu">Menu</a>`, tel = 'Phone: 212-555-0100'
  const score = async html => grade((await check(t, html)).checks).score
  const plain = await score(page(menu))
  const hiding = (rule, html) => `<style>${rule}</style>${html}`
  for (const no of ['<p>For delivery problems, call our carrier</p><p>Phone: 1-800-555-0100</p>', '<p>For shipping help call the carrier at 1-800-555-0100</p>', `<p>UPS support</p><p>${tel}</p>`, `<p>${tel}<br>UPS support only</p>`, '<p>Call 212-555-0100 to ask UPS about your parcel</p>',
    // Hidden or crossed out, or a style rule leaves that open
    `<p hidden>${tel}</p>`, `<section hidden><section><p>Bread</p></section><p>${tel}</p></section>`, `<div style="display: none">${tel}</div>`, `<p>Phone: <s>212-555-0100</s></p>`, '<p>Phone: <span style="text-decoration:line-through">212-555-0100</span></p>',
    '<p>Phone: <span style="text-decoration:line-through">212-555-0100</span><br>Phone: 212-555-0199</p>', hiding('[aria-hidden="true"] {display:none}', `<p aria-hidden="true">${tel}</p>`), hiding('[data-old]{display:none}', `<p data-old>${tel}</p>`),
    hiding('.retired, .archived {display:none}', `<p class="retired">${tel}</p>`), hiding('.retired{visibility:hidden}', `<div class="retired"></b><p>${tel}</p></div>`), hiding('/* old */ .big{color:red;display:none}', `<p class="big">${tel}</p>`), hiding('@media all{.shop .old p{display:none}}', `<div class="shop"><div class="old"><p>${tel}</p></div></div>`),
    hiding('.old p {display:none}', `<div class="old"><p>Bread</p></div><p>UPS support</p><div>${tel}</div>`), hiding('.tab + .panel:not(.on){display:none}', `<div class="tab"></div><div class="panel">${tel}</div>`),
    // Two numbers, or one that nothing calls a phone
    `<p>${tel}</p><p>Phone: 212-555-0199</p>`, '<p>12 Main Street, Sampletown, NY 10001</p><p>212-555-0100</p>', '<p>Part number: 212-555-0100</p>', '<p>Part number:2125550100</p>', '<p>Order no. 212-555-0100</p>', '<p>Fax: 212-555-0100</p>', '<p>Our old phone number: 212-555-0100</p>',
    '<p>Order 2125550100123 from 2026-12-27</p>', '<p>GPS: +40.712776, -74.005974</p>', '<p>Call us at (212) 000-0000</p>', '<p>Call us at 555-555-0100</p>', '<a href="/services/email-protection#pricing">See plans</a>']) {
    const { checks } = await check(t, page(menu + no)), report = grade(checks)
    assert.equal(report.score, plain, no)
    assert.equal(report.fixes.find(f => f.id === 'cta').title, 'We found no clear way to contact you', no)
    assert.equal(report.fixes.find(f => f.id === 'cta').impact, 'High impact', no)
    assert.doesNotMatch(JSON.stringify(checks), /555.?01/, no)
  }
  // Another branch, a directory, a maker, an empty number, or two names at one address
  const east = { '@type': 'Bakery', name: 'East End Bakery', url: 'https://shop.example/#/stores/east', telephone: '212-555-0100' }
  for (const json of [east, [rosa, east], { ...rosa, telephone: '0' }, { '@type': 'Product', name: 'Oven', manufacturer: { ...rosa, telephone: '212-555-0100' } }, [rosa, { ...east, url: rosa.url }], { ...east, url: undefined }]) {
    assert.equal((await check(t, page(menu + data(json)))).by.cta.earned, 0, JSON.stringify(json))
  }
  assert.equal((await check(t, page(menu + data({ ...rosa, telephone: '212-555-0100' })), 'shop.example/stores/corner')).by.cta.earned, 0)
})

test('an email link that Cloudflare hides is a way to get in touch', async t => {
  const way = '<a href="/cdn-cgi/l/email-protection#0a7865796b4a7962657a246f726b677a666f">Write us</a>'
  assert.equal((await check(t, page(story + way))).by.cta.earned, 0.6)
  assert.equal((await check(t, page(`${story}${way}<a href="/order">Order now</a>`))).by.cta.earned, 1)
})

test('a page that is empty until its scripts run is not told that contact is missing', async t => {
  for (const shell of [page('<div id="root"></div><script src="/app.js"></script>'), page('<p>Loading…</p><script src="/app.js"></script>'), page('<iframe src="https://pages.example/"></iframe>'),
    page('', '<meta http-equiv="refresh" content="0; url=https://new.example/">'), '<html><head><title>Rosa</title></head><frameset><frame src="https://pages.example/"></frameset></html>']) {
    const { by } = await check(t, shell)
    assert.equal(by.cta.earned, null, shell)
    assert.match(by.cta.title, /^We could not judge/)
  }
  // A short page that is finished still hears that contact is missing, whatever scripts it carries
  for (const done of ['<p>Welcome</p>', '<p>Coming soon</p><script src="/app.js"></script>', '<img src="/bread.jpg" alt="Bread"><script src="/count.js"></script>',
    '<p>Welcome</p><noscript><iframe src="https://count.example/"></iframe></noscript>']) assert.equal((await check(t, page(done))).by.cta.earned, 0, done)
})

test('an address that does not answer is tried once with or without www, and only its homepage', async t => {
  let asked = serve(t, { 'https://shop.example/': page(story), 'https://www.other.example/': page(story) })
  assert.equal((await ask({ url: 'www.shop.example' })).body.url, 'https://shop.example/')
  assert.equal((await ask({ url: 'other.example/appointments?customer=Sample' })).body.url, 'https://www.other.example/')
  assert.deepEqual(asked.filter(u => u.includes('customer')), ['https://other.example/appointments?customer=Sample', 'http://other.example/appointments?customer=Sample'])
  t.mock.restoreAll()
  asked = serve(t, {})
  assert.match((await ask({ url: 'gone.example' })).body.error, /could not reach that site/)
  assert.deepEqual(asked, ['https://gone.example/', 'http://gone.example/', 'https://www.gone.example/'])
})

test('a host that turns the checker away is named as the reason, and there is no score', async t => {
  const asked = serve(t, { 'https://www.c.example/': page(story), 'https://www.e.example/': page(story), 'https://e.example/': { code: 'ECONNRESET' }, 'http://e.example/': { code: 'ECONNREFUSED' }, 'https://www.f.example/': page(story), 'https://f.example/': { code: 'ECONNREFUSED' }, 'http://f.example/': { code: 'ECONNRESET' }, 'https://a.example/': { status: 403 }, 'https://b.example/': { status: 429 }, 'https://c.example/': { code: 'ECONNRESET' }, 'http://c.example/': { code: 'ECONNRESET' }, 'https://d.example/': { status: 404 } })
  for (const url of ['a.example', 'b.example', 'c.example', 'e.example', 'f.example']) {
    const { body } = await ask({ url })
    assert.equal(body.checks, undefined)
    assert.match(body.error, /turned our checker away/)
  }
  assert.match((await ask({ url: 'd.example' })).body.error, /answered with an error \(404\)/)
  // No other homepage is graded in its place
  assert.deepEqual(asked.filter(u => u.includes('www.')), [])
})

const call = '<a href="tel:+12125550100">Call</a>', offer = 'Domain name for sale / lease - Please fill out the form below.'
const titled = (title, body, lang = 'en') => page(body).replace(/<title>.*<\/title>/, `<title>${title}</title>`).replace('lang="en"', `lang="${lang}"`)
const here = 'var name = (location.hostname || "this-domain.com").replace(/^www\\./i, "");\nvar o=document.createElement("div");'
test('a for-sale, parked or gambling page gets a sentence and no score', async t => {
  for (const html of ['<!DOCTYPE html><html><head><script>window.onload=function(){window.location.href="/lander"}</script></head></html>', page('<p>This domain may be for sale.</p>'),
    page('<a href="https://shop.example/?tr_uuid=123">Click here to enter</a><noscript><meta http-equiv="refresh" content="0; URL=https://shop.example/?tr_uuid=123"></noscript>'),
    page('<h1>Coming Soon</h1><p><b>Are you the owner of this domain?</b><br>Visit Porkbun to start.</p><p>Parked at Porkbun</p>'), page(`${call}<h1>Contact Us</h1><h4><p>${offer}</p></h4><label>Name</label><input>`),
    // A sale notice that a script lays over the old shop's page
    page(`${story}<script>${here}o.querySelector("#buy").href="https://marketplace.serpnames.com/domain/"+name;</script>`),
    titled('LUCKY00: Situs Slot Gacor', story), titled('LUCKY00', `${story}<p>slot online, maxwin, jackpot</p>`, 'id')]) {
    const { ok, checks, error } = await check(t, html)
    assert.equal(ok, false, html)
    assert.equal(checks, undefined)
    assert.match(error, /look like a shop’s page/)
  }
})

test('a working shop that uses some of the same words keeps its report', async t => {
  for (const html of [page('<h2><a href="/check">Is this domain for sale? How to check before you choose a name</a></h2>'), page('<h2>This domain is for sale</h2><p>See this on a page? We can help you buy it.</p>'),
    page(`<h2>Our domains</h2><p>other.example</p><h3><a href="/other">${offer}</a></h3><form><input></form>`), page(`<p>We put <b>${offer}</b> on your page.</p><input>`), page(`<h2>Our domains</h2><p>other.example</p><h3>${offer}</h3><input>`),
    page('<h2>Are you the owner of this domain?</h2><p>We can help you move it to our hosting.</p>'), page('<p>Cars parked free with dinner</p>'), page('<button onclick="location.href=\'/lander\'">Spring cakes</button>'), page('<a href="/menu?tr_uuid=123">Menu</a>'), page('<p>Bakery</p>', '<meta property="og:url" content="https://shop.example/refreshments?tr_uuid=123">'),
    page(`${story}<script>${here}var other = location.hostname === "shop.example" ? "other.example" : "third.example";o.href="https://marketplace.serpnames.com/domain/"+other;</script>`),
    page(`${story}<p>Win the jackpot at our casino night. A slot online is 5 dollars. Maxwin!</p>`), titled('Book your time slot online | Rosa', story), titled('Toko Roti Rosa', `${story}<p>Daftar harga</p>`, 'id')]) assert.equal((await check(t, html + call)).ok, true, html)
})
