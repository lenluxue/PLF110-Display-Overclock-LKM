// Run with Playwright available on NODE_PATH and its Chromium headless shell installed.
// An optional argument points at an unpacked webroot; defaults to the source WebUI.
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs/promises');
const { chromium } = require('playwright');

const root = path.resolve(process.argv[2] || path.join(__dirname, '../webui'));
const contentTypes = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.jpg': 'image/jpeg' };
const server = http.createServer(async (request, response) => {
  const pathname = new URL(request.url, 'http://localhost').pathname;
  const file = path.join(root, pathname === '/' ? 'index.html' : pathname);
  try {
    const data = await fs.readFile(file);
    response.writeHead(200, { 'Content-Type': contentTypes[path.extname(file)] || 'application/octet-stream' });
    response.end(data);
  } catch (_) {
    response.writeHead(404).end();
  }
});

async function run() {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, colorScheme: 'light' });
    const errors = [];
    page.on('pageerror', error => errors.push(String(error)));
    page.on('response', response => { if (response.status() >= 400 && !response.url().endsWith('/favicon.ico')) errors.push(response.url()); });
    await page.goto(url);
    const html = page.locator('html');
    const about = page.locator('.dock-item[data-pane="about"]');
    const openAbout = async () => {
      await about.click();
      await page.getByRole('link', { name: '界面外观' }).click();
    };
    assert.deepEqual(await page.locator('.dock-item').evaluateAll(items => items.map(item => item.dataset.pane)), ['apps', 'brightness', 'reload', 'status', 'about']);
    for (const pane of ['brightness', 'reload', 'status']) {
      await page.locator(`.dock-item[data-pane="${pane}"]`).click();
      assert.equal(await page.locator(`#pane-${pane}`).isVisible(), true);
    }
    for (const pane of ['apps', 'brightness', 'reload', 'status', 'about']) {
      await page.locator(`.dock-item[data-pane="${pane}"]`).click();
      assert.ok(await page.locator(`#pane-${pane} .card-head`).count() >= 1, `${pane} card header`);
      assert.ok(await page.locator(`#pane-${pane} .card-icon`).count() >= 1, `${pane} card icon`);
    }
    await openAbout();
    assert.equal(await html.getAttribute('data-theme'), 'light');
    for (const theme of ['m3', 'miuix', 'soft', 'md4', 'glass']) {
      const tile = page.locator(`.style-tile[data-theme-id="${theme}"]`);
      await tile.click();
      assert.equal(await tile.getAttribute('aria-pressed'), 'true');
      assert.equal(await html.getAttribute('data-theme-id'), theme);
      const icon = await page.locator('#appearance-settings .card-icon').evaluate(el => {
        const style = getComputedStyle(el);
        return { width: style.width, radius: style.borderRadius };
      });
      const expected = { m3: ['38px', '12px'], miuix: [null, '999px'], soft: ['42px', '16px'], glass: [null, '999px'] }[theme];
      if (expected) {
        if (expected[0]) assert.equal(icon.width, expected[0], `${theme} icon width`);
        assert.equal(icon.radius, expected[1], `${theme} icon radius`);
      }
    }
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    await page.locator('[data-theme-mode="light"]').click();
    assert.equal(await html.getAttribute('data-theme'), 'light');
    await page.locator('[data-theme-mode="dark"]').click();
    assert.equal(await html.getAttribute('data-theme'), 'dark');

    const accent = page.getByRole('button', { name: '青绿', exact: true });
    await accent.click();
    assert.equal(await accent.getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('#wallpaperTag').textContent(), '青绿');
    await page.locator('#wallpaperInput').setInputFiles({ name: 'invalid.png', mimeType: 'image/png', buffer: Buffer.from('not an image') });
    await page.waitForSelector('#accentStatus[data-tone="error"]');
    assert.equal(await accent.getAttribute('aria-pressed'), 'true');
    const image = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 4;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#28789c';
      ctx.fillRect(0, 0, 4, 4);
      return canvas.toDataURL().split(',')[1];
    });
    await page.locator('#wallpaperInput').setInputFiles({ name: 'image.png', mimeType: 'image/png', buffer: Buffer.from(image, 'base64') });
    await page.waitForSelector('#accentStatus[data-tone="success"]');
    assert.equal(await page.locator('#wallpaperTag').textContent(), '图片 · #28789c');
    assert.ok(await page.evaluate(() => document.documentElement.style.getPropertyValue('--accent')));

    const menu = page.locator('#tabbarMenu');
    const menuToggle = page.locator('#tabbarValue');
    for (const style of ['docked', 'glass', 'miuix', 'floating']) {
      await menuToggle.scrollIntoViewIfNeeded();
      await page.waitForTimeout(100);
      await menuToggle.click();
      await page.waitForFunction(() => !document.getElementById('tabbarMenu').hidden, null, { timeout: 1500 }).catch(async error => {
        console.error('menu failed', style, await menuToggle.getAttribute('aria-expanded'), await page.evaluate(() => ({ hidden: tabbarMenu.hidden, y: scrollY, style: document.documentElement.dataset.tabbarStyle })));
        throw error;
      });
      const item = menu.locator(`[data-tabbar="${style}"]`);
      const bounds = await menu.boundingBox();
      assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 390 && bounds.y >= 0 && bounds.y + bounds.height <= 844);
      await item.click();
      assert.equal(await html.getAttribute('data-tabbar-style'), style);
      assert.equal(await item.getAttribute('aria-checked'), 'true');
      assert.equal(await menu.isVisible(), false);
      await page.waitForFunction(() => {
        const center = el => { const box = el.getBoundingClientRect(); return box.left + box.width / 2; };
        return Math.abs(center(document.querySelector('.dock-item.active')) - center(document.getElementById('nav-pill'))) < 1;
      });
    }
    await menuToggle.press('ArrowDown');
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    assert.equal(await html.getAttribute('data-tabbar-style'), 'miuix');
    await menuToggle.click();
    await page.keyboard.press('Escape');
    assert.equal(await menuToggle.getAttribute('aria-expanded'), 'false');
    assert.equal(await menuToggle.evaluate(el => el === document.activeElement), true);

    await page.reload();
    await openAbout();
    assert.equal(await html.getAttribute('data-theme'), 'dark');
    assert.equal(await html.getAttribute('data-theme-id'), 'glass');
    assert.equal(await html.getAttribute('data-tabbar-style'), 'miuix');
    assert.equal(await page.locator('#wallpaperTag').textContent(), '图片 · #28789c');
    assert.ok(await page.evaluate(() => document.documentElement.style.getPropertyValue('--accent')));
    await page.getByRole('button', { name: '主题默认', exact: true }).click();
    assert.equal(await html.getAttribute('data-custom-accent'), null);
    assert.equal(await page.evaluate(() => document.documentElement.style.getPropertyValue('--accent')), '');
    await page.setViewportSize({ width: 320, height: 568 });
    for (const pane of ['apps', 'brightness', 'reload', 'status', 'about']) {
      await page.locator(`.dock-item[data-pane="${pane}"]`).click();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${pane} fits 320px`);
    }
    if (process.env.PLF_SCREENSHOT) {
      await page.locator('#appearance-settings').evaluate(el => el.scrollIntoView());
      await page.screenshot({ path: process.env.PLF_SCREENSHOT });
    }
    assert.deepEqual(errors, []);
    console.log('PASS: five tabs, theme and accent switching, local image sampling, dock geometry and keyboard menu, reload persistence, narrow layout');
  } finally {
    await browser.close();
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => server.close());
