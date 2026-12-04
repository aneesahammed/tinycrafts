import { expect, test, type Page } from '@playwright/test';
import { createServer, type Server } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, relative, resolve, sep } from 'node:path';

const siteRoot = resolve(process.cwd(), '..');
const seeqliteDist = resolve(process.cwd(), 'dist');

const viewports = [
  { name: 'narrow', width: 375, height: 812 },
  { name: 'tablet', width: 768, height: 900 },
  { name: 'desktop', width: 1024, height: 900 },
  { name: 'wide', width: 1440, height: 900 },
] as const;

const seeqlite = {
  href: 'seeqlite/',
  name: 'Open SeeQLite, browser-only SQLite explorer',
  title: 'SeeQLite',
  caption: 'browser-only SQLite explorer',
  blurb:
    'Open a local SQLite file, inspect schema and declared relationships, run read-only SQL, and export displayed results. Your database stays in the browser.',
  tags: ['sqlite', 'browser-only', 'read-only'],
  domain: 'tinycrafts.ai/seeqlite',
} as const;

// Every catalogue card in page order. SeeQLite is fifth; the other cards must stay as shipped.
const catalogue = [
  {
    href: 'https://sentinel.tinycrafts.ai',
    name: 'Open sentinel, log-tail error tracker',
    title: 'sentinel',
    caption: 'log-tail error tracker',
    blurb:
      'Error tracking that reads the logs you already write. No SDK to install, no third-party cloud - point it at a file and it surfaces what broke.',
    tags: ['no-sdk', 'self-host'],
  },
  {
    // An article, not a link: its title link stretches over the card beside a changelog link.
    titleLink: true,
    href: 'markv/',
    name: 'Open markV, browser-only markdown viewer',
    title: 'markV',
    caption: 'browser-only markdown viewer',
    blurb:
      'Calm, drag-and-drop Markdown reader with Mermaid diagrams, an outline that follows you, and six reading palettes. Files stay in your browser. Optional AI with your own Groq or OpenRouter key sends excerpts; Ollama stays on your machine. Built with WCAG 2.2 AA in mind.',
    tags: ['browser-only', 'mermaid'],
  },
  {
    href: 'https://chronicle.tinycrafts.ai/',
    name: 'Open Chronicle, daily AI signal filter',
    title: 'Chronicle',
    caption: 'daily AI signal filter',
    blurb:
      'Daily AI/ML links clustered, classified, and ranked for builders. Hacker News stays in the mix, while repeated hype and low-signal coverage gets pushed down.',
    tags: ['ai', 'hacker-news', 'daily'],
  },
  {
    href: 'dataduck/',
    name: 'Open DataDuck, browser-only Parquet and CSV viewer',
    title: 'DataDuck',
    caption: 'browser-only data viewer',
    blurb:
      'Open local Parquet and CSV files, inspect schema, run SQL, and export results. DuckDB-WASM does the work in the browser. The optional AI analyst uses your own Claude or Groq key and sees column stats, not your file.',
    tags: ['parquet', 'csv', 'duckdb-wasm'],
  },
  seeqlite,
  {
    href: 'pagecrumb/',
    name: 'Open Pagecrumb, clean transcript and page Markdown copier',
    title: 'Pagecrumb',
    caption: 'clean transcript and page Markdown copier',
    blurb:
      'Copy YouTube transcripts and readable web pages as clean Markdown. No account, no sync service, no AI key - just copy the source you need.',
    tags: ['chrome', 'markdown', 'copy-only'],
  },
] as const;
const markv = catalogue[1];

let server: Server;
let landingOrigin: string;

test.beforeAll(async () => {
  server = createServer((request, response) => {
    void (async () => {
      const pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname);
      const file = resolveStaticFile(pathname);

      if (!file) {
        response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
        response.end('Not found');
        return;
      }

      try {
        await stat(file);
        const body = await readFile(file);
        response.writeHead(200, { 'content-type': contentType(file), 'cache-control': 'no-store' });
        response.end(body);
      } catch {
        response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
        response.end('Not found');
      }
    })();
  });

  await new Promise<void>((resolveReady) => {
    server.listen(0, '127.0.0.1', () => resolveReady());
  });

  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Landing server did not expose a port');
  landingOrigin = `http://127.0.0.1:${address.port}`;
});

test.afterAll(async () => {
  await new Promise<void>((resolveClosed, reject) => server.close((error) => (error ? reject(error) : resolveClosed())));
});

test.beforeEach(async ({ page }) => {
  await page.route('https://fonts.googleapis.com/**', (route) => route.abort());
  await page.route('https://fonts.gstatic.com/**', (route) => route.abort());
  await page.route('https://gc.zgo.at/**', (route) => route.abort());
  await page.addInitScript(() => window.localStorage.setItem('tinycrafts-theme', 'light'));
});

test('renders SeeQLite as the fifth of six specimens without changing the other cards', async ({ page }) => {
  await openLanding(page, { width: 1440, height: 900 });

  const cards = page.locator('.catalogue > .specimen');
  await expect(cards).toHaveCount(catalogue.length);

  for (const [index, expected] of catalogue.entries()) {
    const card = cards.nth(index);
    const link = 'titleLink' in expected ? card.locator('h2 > a.specimen-link') : card;
    await expect(link).toHaveAttribute('href', expected.href);
    await expect(link).toHaveAttribute('aria-label', expected.name);
    await expect(card.locator('h2')).toHaveText(expected.title);
    await expect(card.locator('.caption')).toHaveText(expected.caption);
    await expect(card.locator('.blurb')).toHaveText(expected.blurb);
    await expect(card.locator('.tag')).toHaveText(expected.tags);
  }

  const card = cards.nth(catalogue.indexOf(seeqlite));
  await expect(card.locator('.glyph')).toHaveText('Sq');
  await expect(card.locator('h2')).toHaveAttribute('translate', 'no');
  await expect(card.locator('.open-chip')).toContainText('open');
  await expect(card.locator('.domain')).toHaveText(seeqlite.domain);

  await card.focus();
  await expect(card).toBeFocused();
  const beforeHover = await card.evaluate((element) => getComputedStyle(element).backgroundColor);
  await card.hover();
  const afterHover = await card.evaluate((element) => getComputedStyle(element).backgroundColor);
  expect(afterHover).not.toBe(beforeHover);

  const themeToggle = page.getByRole('button', { name: 'Switch to dark theme' });
  await expect(themeToggle).toHaveAttribute('aria-pressed', 'false');
  await themeToggle.click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.getByRole('button', { name: 'Switch to light theme' })).toHaveAttribute('aria-pressed', 'true');
  await expect(card).toBeVisible();
});

for (const viewport of viewports) {
  test(`keeps the complete catalogue usable at ${viewport.name} width`, async ({ page }) => {
    await openLanding(page, viewport);
    await expect(page.getByRole('link', { name: seeqlite.name })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await page.getByRole('link', { name: seeqlite.name }).focus();
    await expect(page.getByRole('link', { name: seeqlite.name })).toBeFocused();
  });
}

test('keeps the landing catalogue usable at 200% zoom', async ({ page }) => {
  await openLanding(page, { width: 1024, height: 900 });
  await page.evaluate(() => {
    document.documentElement.style.zoom = '2';
  });
  await expect(page.getByRole('link', { name: seeqlite.name })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});

for (const view of ['list', 'grid'] as const) {
  for (const theme of ['light', 'dark'] as const) {
    test(`the markV arrow and changelog open separate destinations in ${view} view (${theme})`, async ({ page }) => {
      await openLanding(page, viewports[3]);
      if (theme === 'dark') await page.getByRole('button', { name: 'Switch to dark theme' }).click();
      await page.getByRole('button', { name: view, exact: true }).click();
      await expect(page.locator('html')).toHaveAttribute('data-view', view);
      await page.waitForFunction(() => (
        !CSS.supports('selector(:active-view-transition)') ||
        !document.documentElement.matches(':active-view-transition')
      ));

      const card = page.locator('article.specimen').filter({ has: page.getByRole('link', { name: markv.name }) });
      const arrow = card.locator('.open-chip > span');
      await arrow.scrollIntoViewIfNeeded();
      const box = await arrow.boundingBox();
      if (!box) throw new Error('markV Open arrow is missing');
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      await page.mouse.move(x, y);
      await arrow.evaluate(async (element) => {
        const animations = element.parentElement!.getAnimations();
        await Promise.all(animations.map((animation) => animation.finished));
      });
      await page.mouse.click(x, y);
      await expect(page).toHaveURL(`${landingOrigin}/markv/`, { timeout: 1500 });
      await expect(page).toHaveTitle(/markV|Markdown Viewer/i);

      await openLanding(page, viewports[3]);
      await expect(page.locator('html')).toHaveAttribute('data-view', view);
      await card.getByRole('link', { name: 'changelog' }).click();
      await expect(page).toHaveURL(`${landingOrigin}/markv/changelog/`);
      await expect(page).toHaveTitle(/changelog/i);
    });
  }
}

test('resolves the direct SeeQLite route as an app document', async ({ page }) => {
  const response = await page.goto(`${landingOrigin}/seeqlite/`);
  expect(response?.status()).toBe(200);
  await expect(page).toHaveTitle(/SeeQLite/);
  await expect(page.locator('body')).not.toContainText('Not found');
});

test('captures full-page light and dark catalogue snapshots', async ({ page, browserName }) => {
  if (browserName !== 'chromium') {
    await openLanding(page, viewports[0]);
    await expect(page.getByRole('link', { name: seeqlite.name })).toBeVisible();
    return;
  }

  for (const theme of ['light', 'dark'] as const) {
    for (const viewport of viewports) {
      await openLanding(page, viewport);
      if (theme === 'dark') await page.getByRole('button', { name: 'Switch to dark theme' }).click();
      await expect(page.getByRole('link', { name: seeqlite.name })).toBeVisible();
      await page.mouse.move(0, 0);
      // The theme swap fades colours over 0.15s; capture the settled theme, not a frame mid-fade.
      await expect(await page.screenshot({ fullPage: true, animations: 'disabled' })).toMatchSnapshot(`landing-${theme}-${viewport.name}.png`);
    }
  }
});

async function openLanding(page: Page, viewport: { width: number; height: number }) {
  await page.setViewportSize(viewport);
  await page.goto(`${landingOrigin}/`);
  await expect(page.locator('main#tools')).toBeVisible();
}

function resolveStaticFile(pathname: string): string | null {
  if (pathname === '/' || pathname === '/index.htm') return join(siteRoot, 'index.htm');

  const [base, relativePath] = pathname.startsWith('/seeqlite/')
    ? [seeqliteDist, pathname.slice('/seeqlite/'.length) || 'index.html']
    : [siteRoot, pathname.slice(1) + (pathname.endsWith('/') ? 'index.html' : '')];
  const candidate = resolve(base, relativePath);
  const relativeCandidate = relative(base, candidate);
  if (relativeCandidate.startsWith(`..${sep}`) || relativeCandidate === '..' || relativeCandidate.includes(`${sep}..${sep}`)) return null;
  return candidate;
}

function contentType(file: string): string {
  return {
    '.css': 'text/css; charset=utf-8',
    '.htm': 'text/html; charset=utf-8',
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.wasm': 'application/wasm',
  }[extname(file)] ?? 'application/octet-stream';
}
