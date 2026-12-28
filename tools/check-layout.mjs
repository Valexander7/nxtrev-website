import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';

const site = resolve(process.argv[2] || '_site');
const phone = { width: 375, height: 812 };
const tablet = { width: 768, height: 576 };
const shortLandscape = { width: 1024, height: 550 };
const tallLandscape = { width: 1024, height: 700 };
const mimeTypes = {
  '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript',
  '.svg': 'image/svg+xml', '.webp': 'image/webp', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.xml': 'application/xml',
};

async function serveBuild() {
  const index = await readFile(resolve(site, 'index.html'), 'utf8').catch(() => '');
  assert(index && !index.startsWith('---'), `Build with Jekyll first, then pass its output directory (tried ${site}).`);
  const server = createServer(async (request, response) => {
    try {
      assert.equal(request.method, 'GET');
      const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
      let file = resolve(site, `.${pathname}`);
      assert(file === site || file.startsWith(site + sep));
      if ((await stat(file)).isDirectory()) file = resolve(file, 'index.html');
      const content = await readFile(file);
      response.writeHead(200, { 'content-type': mimeTypes[extname(file)] || 'application/octet-stream' });
      response.end(content);
    } catch {
      response.writeHead(404);
      response.end();
    }
  });
  await new Promise((done, fail) => server.once('error', fail).listen(0, '127.0.0.1', done));
  return server;
}

async function open(page, path) {
  const response = await page.goto(path, { waitUntil: 'domcontentloaded' });
  assert.equal(response?.status(), 200, `${path} must load from the Jekyll build`);
  await page.evaluate(() => document.fonts.ready);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert(overflow <= 1, `${path} has ${overflow}px of horizontal overflow`);
}

function near(actual, expected, label) {
  assert(Math.abs(actual - expected) <= 1, `${label}: expected ${expected}px, got ${actual}px`);
}

async function assertHit(locator, label) {
  const hit = await locator.evaluate(element => {
    const r = element.getBoundingClientRect();
    const target = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return element.contains(target) ? null : (target?.outerHTML.slice(0, 130) || 'outside the viewport');
  });
  assert.equal(hit, null, `${label} center is covered by ${hit}`);
}

async function tabFrom(page, previous, target) {
  await previous.focus();
  for (let i = 0; i < 20; i++) {
    await page.keyboard.press('Tab');
    if (await target.evaluate(el => el === document.activeElement)) {
      const focusVisible = await target.evaluate(el => {
        const style = getComputedStyle(el);
        return el.matches(':focus-visible') && style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0;
      });
      assert(focusVisible, 'Link lacks a visible keyboard focus outline');
      await assertHit(target, 'Focused link');
      return;
    }
  }
  assert.fail(`Could not Tab to ${(await target.innerText()).trim()}`);
}

async function follow(page, link, activation, expectedPath) {
  const target = await link.evaluate(a => a.href);
  assert.equal(new URL(target).origin, new URL(page.url()).origin, 'Only local links may be activated');
  if (expectedPath) assert.equal(new URL(target).pathname, expectedPath);
  await Promise.all([page.waitForURL(target), activation()]);
}

async function gridGaps(grid, columns, rowGap, columnGap) {
  const cards = await grid.locator(':scope > li').evaluateAll(items => items.map(item => {
    const { top, left, right, bottom, width, height } = item.getBoundingClientRect();
    return { top, left, right, bottom, width, height, name: item.querySelector('h3').textContent };
  }));
  assert(cards.length >= 3 && cards.every(card => card.width > 0 && card.height > 0), 'Expected visible cards');
  assert.equal(new Set(cards.map(card => Math.round(card.left))).size, columns);
  for (const [i, card] of cards.entries()) {
    if (i % columns) {
      const previous = cards[i - 1];
      near(card.top, previous.top, `${card.name} row alignment`);
      near(card.left - previous.right, columnGap, `${card.name} side gap`);
    }
    if (i >= columns) {
      const previous = cards[i - columns];
      near(card.left, previous.left, `${card.name} column alignment`);
      near(card.top - previous.bottom, rowGap, `${card.name} row gap`);
    }
  }
}

async function guideSpacing(page, path, viewport) {
  await open(page, path);
  const sidebar = page.locator('.guide-sidebar');
  const spacing = await sidebar.evaluate(side => {
    const rect = el => el.getBoundingClientRect();
    const article = document.querySelector('.guide');
    const contents = side.querySelector('nav');
    const cards = [...side.children].filter(el => el !== contents && rect(el).height > 0);
    return {
      cards: cards.length,
      contentsVisible: rect(contents).height > 0,
      sticky: getComputedStyle(side).position === 'sticky',
      articleGap: cards.length ? rect(cards[0]).top - rect(article).bottom : null,
      contentsGap: cards.length ? rect(cards[0]).top - rect(contents).bottom : null,
      cardGaps: cards.slice(1).map((card, i) => rect(card).top - rect(cards[i]).bottom),
    };
  });
  const sideBySide = viewport.width >= 1024;
  assert(spacing.cards > 0, 'Guide is missing its related card');
  assert.equal(spacing.sticky, sideBySide && viewport.height >= 700, 'Guide sidebar sticky state');
  assert.equal(spacing.contentsVisible, sideBySide, 'Guide sidebar contents visibility');
  if (sideBySide) near(spacing.contentsGap, 32, 'Contents to first related card');
  else near(spacing.articleGap, 48, 'Article to first related card');
  for (const gap of spacing.cardGaps) near(gap, 32, 'Related card gap');

  const useTap = viewport.width === tablet.width;
  if (!useTap && !(sideBySide && viewport.height === tallLandscape.height)) return;
  const related = sidebar.locator(':scope > div > a').first();
  const lastInArticle = page.locator('.guide a').last();
  const start = sideBySide ? sidebar.locator('nav a').last() : lastInArticle;
  if (await start.count()) {
    await tabFrom(page, start, related);
  } else {
    const article = page.locator('.guide');
    await article.evaluate(el => el.setAttribute('tabindex', '-1'));
    await tabFrom(page, article, related);
  }
  await follow(page, related, () => useTap ? related.tap() : page.keyboard.press('Enter'));
}

async function lineup(page, viewport) {
  await open(page, '/products/accotest.html');
  const panel = page.locator('main > section figure').first().locator('..');
  const geometry = await panel.evaluate(async element => {
    const rect = el => el.getBoundingClientRect();
    const figures = [...element.querySelectorAll('figure')];
    const images = figures.map(figure => figure.querySelector('img'));
    await Promise.all(images.map(image => image.decode()));
    const box = rect(element);
    const copy = rect(element.parentElement.previousElementSibling);
    return {
      top: Math.min(...figures.map(figure => rect(figure).top)) - box.top,
      bottom: box.bottom - Math.max(...figures.map(figure => rect(figure).bottom)),
      gaps: figures.slice(1).map((figure, i) => rect(figure).left - rect(figures[i]).right),
      labels: figures.map(figure => figure.querySelector('figcaption').textContent.trim()),
      captionsFit: figures.every(figure => {
        const caption = figure.querySelector('figcaption');
        return caption.scrollWidth <= caption.clientWidth + 1;
      }),
      imagesFit: images.every(image => image.alt && image.naturalWidth && getComputedStyle(image).objectFit === 'contain'),
      layoutFits: box.right <= innerWidth + 1 && (box.left >= copy.right || box.top >= copy.bottom),
      sideBySide: box.left >= copy.right,
    };
  });
  const padding = viewport.width >= 640 ? 40 : 24;
  near(geometry.top, padding, 'Lineup blank space above the models');
  near(geometry.bottom, padding, 'Lineup blank space below the models');
  for (const gap of geometry.gaps) near(gap, 16, 'Gap between lineup figures');
  assert.deepEqual(geometry.labels, ['STS8600', 'STS8300', 'STS8200 CROSS']);
  assert(geometry.captionsFit && geometry.imagesFit && geometry.layoutFits, 'Lineup images and labels must fit');
  assert.equal(geometry.sideBySide, viewport.width >= 1024, 'Lineup and introduction placement');
}

async function menuAndFooter(page) {
  await open(page, '/');
  const button = page.getByRole('button', { name: 'Menu', exact: true });
  const chat = page.getByRole('button', { name: 'Chat with us', exact: true });
  const menu = page.getByRole('navigation', { name: 'Mobile', exact: true });
  const quote = menu.getByRole('link', { name: 'Request a quote', exact: true });

  await button.tap();
  assert.equal(await button.getAttribute('aria-expanded'), 'true');
  assert(!await chat.isVisible(), 'Floating chat must clear the open mobile menu');
  await page.locator('#mobileMenu').evaluate(el => { el.scrollTop = el.scrollHeight; });
  await assertHit(quote, 'Mobile menu quote link at the bottom of the scroll area');
  await follow(page, quote, () => quote.tap(), '/contact.html');

  await open(page, '/');
  await button.tap();
  await tabFrom(page, menu.getByRole('link', { name: 'Contact', exact: true }), quote);
  await follow(page, quote, () => page.keyboard.press('Enter'), '/contact.html');

  assert(await chat.isVisible(), 'Chat launcher should return with the menu closed');
  await chat.tap();
  const dialog = page.getByRole('dialog', { name: 'Chat with NXTREV' });
  await dialog.waitFor({ state: 'visible' });
  assert(await dialog.evaluate(el => el.matches(':modal')), 'Open chat must keep focus off the page underneath');
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  assert(await chat.evaluate(el => el === document.activeElement), 'Closing chat must restore focus to the launcher');

  const company = page.getByRole('navigation', { name: 'Company' });
  const footerContact = company.getByRole('link', { name: 'Contact Us' });
  await tabFrom(page, company.getByRole('link', { name: 'Line Card' }), footerContact);
  await follow(page, footerContact, () => footerContact.tap(), '/contact.html');
}

async function landscapeStage(page) {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await open(page, '/');
  const platformStage = page.locator('.ate-pin');
  assert(!await platformStage.evaluate(el => el.classList.contains('is-theater')),
    'The homepage platform stage must release its pin on a short screen');
  const quote = page.locator('#ate-display-cta');
  await tabFrom(page, page.locator('#tab-sts8200'), quote);
  await follow(page, quote, () => page.keyboard.press('Enter'), '/contact.html');
}

async function lineCard(page, viewport) {
  await open(page, '/linecard.html');
  await page.locator('.skip-link').focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.activeElement.id === 'main');
  assert.equal(await page.locator('button[onclick="window.print()"]').getAttribute('type'), 'button');
  const header = page.locator('main header > div');
  const fits = await header.evaluate(box => {
    const contact = box.lastElementChild;
    return contact.getBoundingClientRect().right <= box.getBoundingClientRect().right + 1
      && contact.scrollWidth <= contact.clientWidth + 1;
  });
  assert(fits, 'Line Card header contact details must fit within the sheet');
  await page.emulateMedia({ media: 'print' });
  try {
    assert(!await page.locator('button[onclick="window.print()"]').isVisible());
    const readable = await page.locator('main header a, main footer a').evaluateAll(links =>
      links.length >= 4 && links.every(link => {
        const style = getComputedStyle(link);
        let parent = link;
        while (getComputedStyle(parent).backgroundColor === 'rgba(0, 0, 0, 0)') parent = parent.parentElement;
        return style.color === 'rgb(15, 23, 42)' && getComputedStyle(parent).backgroundColor === 'rgb(255, 255, 255)'
          && link.getBoundingClientRect().width > 0;
      }));
    assert(readable, 'Print and PDF must keep the header and footer contacts visible on white');
  } finally {
    await page.emulateMedia({ media: 'screen' });
  }
  if (viewport.width < 1024) return;
  const grids = page.locator('.linecard-capabilities');
  const layout = await grids.evaluateAll(groups => groups.flatMap(group =>
    [...group.children].map((card, i) => {
      const rect = card.getBoundingClientRect();
      const style = getComputedStyle(card);
      return {
        gap: i ? rect.top - group.children[i - 1].getBoundingClientRect().bottom : null,
        excess: rect.bottom - card.lastElementChild.getBoundingClientRect().bottom
          - parseFloat(style.paddingBottom) - parseFloat(style.borderBottomWidth),
      };
    })));
  assert(layout.length > 0, 'Line Card capability cards must be present');
  for (const { gap, excess } of layout) {
    if (gap !== null) near(gap, 32, 'Landscape tablet gap between capability cards');
    near(excess, 0, 'Landscape tablet excess space below capability card content');
  }
}

async function inquiry(page) {
  await open(page, '/contact.html?product=Turnkey-Test-Cell');
  assert.equal(await page.locator('main#main h1').count(), 1);
  assert.equal(await page.locator('#equipmentModel').inputValue(), 'Turnkey-Test-Cell');
  await page.locator('.skip-link').focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.activeElement.id === 'main');
  await page.locator('#fullName').fill('Example Buyer');
  await page.locator('#companyName').fill('Example Company');
  await page.locator('#workEmail').fill('buyer@example.invalid');
  await page.evaluate(() => {
    window.submissions = [];
    window.fetch = async (_, options) => {
      const body = JSON.parse(options.body);
      window.submissions.push([body.equipment, body.botcheck]);
      return { json: async () => ({ success: true }) };
    };
  });
  const submit = checked => page.locator('#rfqForm').evaluate((form, value) => {
    form.elements.botcheck.checked = value;
    form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
  }, checked);
  await submit(true);
  assert.deepEqual(await page.evaluate(() => window.submissions), []);
  assert.equal(await page.evaluate(() => localStorage.getItem('nxtrev_rfq_draft')), null);
  assert(await page.locator('#submitRfqBtn').isEnabled());
  await submit(false);
  await page.locator('#rfqSuccess').waitFor({ state: 'visible' });
  assert.deepEqual(await page.evaluate(() => window.submissions), [['Turnkey-Test-Cell', '']]);
}

async function platformAndChat(page) {
  await open(page, '/');
  const copy = () => page.locator('.ate-copy').innerText();
  const initial = await copy();
  for (const id of ['sts8300', 'sts8200', 'sts8600']) {
    await page.locator('#tab-' + id).click();
    assert.equal(await page.locator('#tab-' + id).getAttribute('aria-pressed'), 'true');
  }
  assert.equal(await copy(), initial);
  await page.locator('.nxc-launch').click();
  const chip = page.locator('.nxc-chip').first();
  await chip.waitFor({ state: 'visible' });
  const computed = await chip.evaluate(el => {
    const css = getComputedStyle(el);
    return [css.fontWeight, css.fontSize, Math.round(parseFloat(css.lineHeight) * 10), el.offsetHeight];
  });
  assert.deepEqual(computed.slice(0, 3), ['600', '14px', 168]);
  assert(computed[3] >= 44);
  await page.keyboard.press('Escape');
  await page.locator('.nxc-panel').waitFor({ state: 'hidden' });
}

async function guideLinks(page) {
  await open(page, '/guides/index.html');
  const pages = await page.locator('main a[href$=".html"]').evaluateAll(links => links
    .map(a => new URL(a.href).pathname).filter(path => path.startsWith('/guides/') && !path.endsWith('/index.html')));
  const sequence = [...new Set(pages)];
  assert.equal(sequence.length, 6);
  for (const [i, path] of sequence.entries()) {
    await open(page, path);
    if (path === '/guides/choosing-an-accotest-platform.html') {
      const table = page.getByRole('table', { name: /Comparison of STS8600/ });
      assert.equal(await table.getByRole('columnheader', { name: 'Feature', exact: true }).count(), 1);
    }
    const links = await page.locator('nav[aria-label="More guides"] a').evaluateAll(nodes => nodes.map(a => new URL(a.href).pathname));
    assert.deepEqual(links, [sequence[i - 1] || '/guides/index.html', sequence[i + 1] || '/guides/index.html']);
    const section = page.locator('section[aria-labelledby="next-step"]');
    assert(await section.locator('a.btn-primary').first().isVisible());
    const counts = await page.evaluate(() => {
      const words = document.querySelector('article .guide').innerText.trim().split(/\s+/u).filter(w => /[\p{L}\p{N}]/u.test(w));
      const declared = [...document.querySelectorAll('script[type="application/ld+json"]')]
        .flatMap(node => { const obj = JSON.parse(node.textContent); return obj['@graph'] || [obj]; })
        .find(entry => entry.wordCount !== undefined)?.wordCount;
      return { actual: words.length, declared };
    });
    if (counts.declared !== undefined) assert.equal(counts.declared, counts.actual, path);
  }
  await page.locator('section[aria-labelledby="next-step"] a.btn-primary').click();
  await page.waitForURL('**/contact.html?product=Turnkey-Test-Cell');
  assert.equal(await page.locator('#equipmentModel').inputValue(), 'Turnkey-Test-Cell');
}

async function chatSubmission(page, outcome) {
  const endpoint = 'https://api.web3forms.com/submit';
  const pending = Promise.withResolvers();
  let requests = 0;
  await page.route(endpoint, route => {
    requests++;
    pending.resolve(route);
  });
  await page.clock.install();
  await open(page, '/');
  const button = name => page.getByRole('button', { name, exact: true });
  const restart = page.getByLabel('Start over', { exact: true });
  const reply = page.getByLabel('Your reply');
  await button('Chat with us').tap();
  await button('Something else').tap();
  await button('Nothing else').tap();
  for (const value of ['Test Visitor', 'Example', 'sample@example.invalid']) {
    await reply.fill(value);
    await reply.press('Enter');
  }
  await Promise.all([page.waitForRequest(endpoint), button('Send').tap()]);
  await page.getByText('Sending…', { exact: true }).waitFor();
  assert(await restart.isDisabled(), 'Start over must wait for the pending inquiry');
  await button('Close chat').tap();
  await button('Chat with us').tap();
  assert(await restart.isDisabled(), 'Reopening chat must not unlock Start over');

  const route = await pending.promise;
  assert.equal(route.request().postDataJSON().email, 'sample@example.invalid');
  const draft = () => page.evaluate(() => JSON.parse(localStorage.getItem('nxtrev_chat_v1')));
  if (outcome === 'second tab') {
    const other = await page.context().newPage();
    other.setDefaultTimeout(6000);
    await open(other, '/contact.html');
    await other.getByText('We could not confirm').waitFor();
    assert.equal(await other.getByRole('button', { name: 'Send', exact: true }).count(), 0);
    await other.getByLabel('Start over', { exact: true }).tap();
    await other.getByRole('button', { name: 'Something else' }).tap();
    await other.getByLabel('Your reply').fill('New tab inquiry');
    await other.getByLabel('Your reply').press('Enter');
    await route.fulfill({ json: { success: true } });
    await page.getByText('Sent. Thank you').waitFor();
    await button('Close chat').tap();
    assert.equal((await draft()).answers.details, 'New tab inquiry');
    assert.equal(requests, 1);
    return;
  }
  if (outcome === 'timeout') {
    await page.clock.fastForward(21000);
    await page.getByText('We could not confirm', { exact: false }).waitFor();
  } else {
    await route.fulfill({ status: outcome === 'sent' ? 200 : 400, json: { success: outcome === 'sent' } });
    await page.getByText(outcome === 'sent' ? 'Sent. Thank you' : 'Sorry, that did not go through').waitFor();
  }
  assert(await restart.isEnabled());
  assert.equal(await button('Send').count(), outcome === 'rejected' ? 1 : 0);
  const email = page.locator('.nxc-log a[href^="mailto:"]');
  assert.equal(await email.count(), outcome === 'sent' ? 0 : 1);
  if (outcome !== 'sent') {
    assert(await email.evaluate(link => {
      const box = link.getBoundingClientRect();
      const log = link.closest('.nxc-log').getBoundingClientRect();
      return box.top >= log.top && box.bottom <= log.bottom;
    }), 'Email fallback must remain visible above the chat actions');
  }
  if (outcome === 'sent') assert.equal(await draft(), null);
  else assert.equal((await draft()).answers.email, 'sample@example.invalid');

  await restart.tap();
  await button('Something else').tap();
  await reply.fill('Second inquiry');
  await reply.press('Enter');
  if (outcome === 'timeout') {
    await route.fulfill({ json: { success: true } });
    await page.waitForLoadState('networkidle');
  }
  assert.equal((await draft()).answers.details, 'Second inquiry');
  assert(await reply.isEnabled());
  assert.equal(requests, 1);
}

test('NXTREV responsive layout', async t => {
  const server = await serveBuild();
  t.after(() => new Promise(done => server.close(done)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch();
  t.after(() => browser.close());

  async function check(title, viewport, run) {
    await t.test(`${title} at ${viewport.width} × ${viewport.height}`, async () => {
      const context = await browser.newContext({
        baseURL: origin, viewport, hasTouch: true, isMobile: true,
        reducedMotion: 'reduce', serviceWorkers: 'block',
      });
      try {
        await context.routeWebSocket('**/*', ws => ws.close());
        await context.route('**/*', route => {
          const request = route.request();
          return request.method() === 'GET' && new URL(request.url()).origin === origin
            ? route.continue() : route.abort();
        });
        const page = await context.newPage();
        page.setDefaultTimeout(6000);
        page.setDefaultNavigationTimeout(12000);
        await run(page, viewport);
      } finally {
        await context.close();
      }
    });
  }

  const sitemap = await readFile(resolve(site, 'sitemap.xml'), 'utf8');
  const guides = [...sitemap.matchAll(/<loc>https?:\/\/[^/]+(\/guides\/[^<]+\.html)<\/loc>/g)]
    .map(match => match[1]);
  assert(guides.length > 0, 'The built sitemap must list guide pages');

  for (const viewport of [phone, tablet]) {
    await check('Home product and test socket card gaps', viewport, async page => {
      await open(page, '/');
      await gridGaps(page.locator('section[aria-labelledby="what-we-do"] ul'), viewport === phone ? 1 : 2, 40, 24);
      await open(page, '/products/test-sockets.html');
      await gridGaps(page.locator('section[aria-labelledby="how-to-order"] ol'), viewport === phone ? 1 : 3, 24, 24);
    });
    await check('Mobile menu, chat and footer links', viewport, menuAndFooter);
  }
  for (const viewport of [phone, tablet, { width: 1280, height: 900 }]) {
    await check('Contact entry and inquiry validation', viewport, inquiry);
    await check('Platform details and quick replies', viewport, platformAndChat);
  }
  await check('Guide sequence and article lengths', tablet, guideLinks);
  const team = await readFile(resolve(site, 'about-us/our-people/index.html'), 'utf8');
  assert(team.includes('rel="canonical" href="https://nxtrev.org/about.html"'));
  assert(team.includes('url=/about.html#team') && team.includes('location.replace("/about.html#team")'));
  for (const outcome of ['sent', 'rejected', 'timeout', 'second tab']) {
    await check('Chat submission ' + outcome, phone, page => chatSubmission(page, outcome));
  }
  await check('Short homepage AccoTEST stage', shortLandscape, landscapeStage);
  for (const viewport of [phone, tablet, { width: 900, height: 720 }, tallLandscape]) {
    await check('AccoTEST model lineup', viewport, lineup);
  }
  for (const viewport of [tablet, tallLandscape]) {
    await check('Line Card layout', viewport, lineCard);
  }
  for (const path of guides) {
    for (const viewport of [phone, tablet, shortLandscape, tallLandscape]) {
      await check(path, viewport, page => guideSpacing(page, path, viewport));
    }
  }
});
