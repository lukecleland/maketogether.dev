import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
const peer = await readFile(new URL('./fixtures/peer.mjs', import.meta.url), 'utf8');

test('YouTube controls and DAW transport work across desktop and a blocked iPhone', async ({ browser }) => {
  const pages = [], contexts = [], errors = [];
  async function device(mobile = false) {
    const context = await browser.newContext({ viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 }, hasTouch: mobile, isMobile: mobile });
    contexts.push(context);
    await context.route('**/node_modules/.vite/deps/peerjs.js*', route => route.fulfill({ contentType: 'application/javascript', body: peer }));
    await context.exposeBinding('sendTestPeerFrame', async ({ page: source }, frame) => {
      await Promise.all(pages.filter(page => page !== source && !page.isClosed()).map(page => page.evaluate(frame => window.receiveTestPeerFrame?.(frame), frame).catch(() => {})));
    });
    await context.addInitScript(({ mobile }) => {
      if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = () => Promise.reject(new Error('No test devices'));
      window.blockPlayback = mobile;
      window.YT = { Player: class {
        constructor(_element, options) { this.options = options; this.state = -1; this.time = 0; this.at = Date.now(); window.testYoutube = this; setTimeout(() => options.events.onReady({ target: this }), 50); }
        emit(state) { setTimeout(() => this.options.events.onStateChange({ data: state, target: this }), 800); }
        getCurrentTime() { return this.time + (this.state === 1 ? (Date.now() - this.at) / 1000 : 0); }
        getDuration() { return 300; }
        getPlayerState() { return this.state; }
        getVideoData() { return { title: 'Test video' }; }
        loadVideoById(_id, time = 0) { this.time = time; this.state = 2; this.playVideo(); }
        cueVideoById(_id, time = 0) { this.time = time; this.state = 5; this.emit(5); }
        playVideo() { if (window.blockPlayback) { this.options.events.onAutoplayBlocked(); return; } this.time = this.getCurrentTime(); this.at = Date.now(); this.state = 1; this.emit(1); }
        pauseVideo() { this.time = this.getCurrentTime(); this.state = 2; this.emit(2); }
        seekTo(time) { this.time = time; this.at = Date.now(); }
        captions = true; // Simulate a saved YouTube preference.
        unloadModule(name) { if (name === 'captions') this.captions = false; }
        loadModule(name) { if (name === 'captions') this.options.events.onApiChange({ target: this }); }
        getOption() { return [{ languageCode: 'fr' }]; }
        setOption(name, option, track) { if (name === 'captions' && option === 'track') this.captions = track.languageCode || false; }
        setVolume(value) { this.volume = value; }
        destroy() {}
      } };
    }, { mobile });
    const page = await context.newPage(); pages.push(page); page.on('pageerror', error => errors.push(error.message)); return page;
  }
  try {
    const desktop = await device();
    await desktop.goto('http://127.0.0.1:5178');
    await desktop.getByRole('button', { name: 'Start Session', exact: true }).click();
    await desktop.getByTitle('Add a YouTube player', { exact: true }).click();
    await desktop.getByPlaceholder('Paste a YouTube URL…').fill('https://www.youtube.com/watch?v=M7lc1UVf-VE');
    await desktop.getByPlaceholder('Paste a YouTube URL…').press('Enter');
    const phone = await device(true); await phone.goto(desktop.url());
    await expect(phone.getByRole('button', { name: 'Enable playback on this device' })).toBeVisible();
    await phone.getByRole('button', { name: 'Pause YouTube for everyone' }).click();
    await expect(desktop.getByRole('button', { name: 'Play YouTube for everyone' })).toBeVisible();
    await phone.getByRole('slider', { name: 'YouTube playback position' }).fill('65');
    await expect.poll(() => desktop.evaluate(() => window.testYoutube.getCurrentTime())).toBe(65);
    await phone.getByRole('button', { name: 'Play YouTube for everyone' }).click();
    await expect(desktop.getByRole('button', { name: 'Pause YouTube for everyone' })).toBeVisible();
    await phone.evaluate(() => { window.blockPlayback = false; });
    await phone.getByRole('button', { name: 'Enable playback on this device' }).click();
    await expect.poll(() => phone.evaluate(() => window.testYoutube.getPlayerState())).toBe(1);
    await expect(phone.getByRole('button', { name: 'Enable playback on this device' })).toHaveCount(0);
    // Delayed API callbacks must not generate a pause or rewind on either device.
    await expect.poll(async () => (await phone.evaluate(() => window.testYoutube.getCurrentTime())) > 66).toBe(true);
    await expect(desktop.getByRole('button', { name: 'Pause YouTube for everyone' })).toBeVisible();
    await phone.getByRole('button', { name: 'Pause YouTube for everyone' }).click();
    await expect(desktop.getByRole('button', { name: 'Play YouTube for everyone' })).toBeVisible();
    const nativeControls = () => desktop.evaluate(() => window.testYoutube.options.playerVars.controls);
    const beforeBackground = await desktop.evaluate(() => window.testYoutube.getCurrentTime());
    expect(await nativeControls()).toBe(1);
    await desktop.getByLabel('Set YouTube as desktop background').click();
    await expect.poll(nativeControls).toBe(0);
    await expect.poll(() => desktop.evaluate(() => window.testYoutube.getCurrentTime())).toBeCloseTo(beforeBackground, 1);
    const background = desktop.locator('[data-video-background]');
    const poster = background.locator('.youtube-background-poster');
    await expect(poster).toBeVisible();
    await expect(poster).toHaveCSS('background-image', /M7lc1UVf-VE/);
    await expect(poster.locator('xpath=preceding-sibling::div[1]')).toBeHidden();
    const phoneBackground = phone.locator('[data-video-background]');
    await expect(phoneBackground).toBeVisible();
    await expect.poll(() => phone.evaluate(() => window.testYoutube.getCurrentTime())).toBeCloseTo(beforeBackground, 1);
    await phone.getByLabel('Restore YouTube panel on this device').click();
    await expect(phoneBackground).toHaveCount(0);
    await expect(background).toBeVisible();
    const tablet = await device(); await tablet.goto(desktop.url());
    await expect(tablet.getByRole('button', { name: 'Play YouTube for everyone' })).toBeVisible();
    await expect.poll(() => tablet.evaluate(() => window.testYoutube.getCurrentTime())).toBeGreaterThan(65);

    await tablet.evaluate(() => { window.testYoutube.time = 1; });
    await expect.poll(() => tablet.evaluate(() => window.testYoutube.getCurrentTime()), { timeout: 8000 }).toBeGreaterThan(65);
    await expect(tablet.locator('[data-video-background]')).toBeVisible();
    await expect(phoneBackground).toHaveCount(0);
    await phone.getByLabel('Rejoin YouTube background').click({ timeout: 5000 });
    await expect(phoneBackground).toBeVisible();
    await desktop.mouse.move(400, 400);
    await desktop.mouse.wheel(0, -120);
    await expect.poll(async () => {
      const box = await background.boundingBox();
      return box && [box.x, box.y, box.width, box.height].map(Math.round);
    }).toEqual([0, 0, desktop.viewportSize().width, desktop.viewportSize().height]);
    const bar = desktop.getByRole('group', { name: 'YouTube background controls' });
    const centerPlay = desktop.getByRole('button', { name: 'Play background video for everyone' });
    await expect(centerPlay).toHaveCSS('opacity', '0');
    // The local camera overlaps the center until minimized. It must still receive clicks.
    await desktop.locator('[data-panel-shell="local"]').getByLabel('Minimise to dock').click();
    await expect(desktop.locator('[data-panel-shell="local"]')).toHaveCSS('opacity', '0');
    await centerPlay.hover({ timeout: 5000 });
    await expect(centerPlay).toHaveCSS('opacity', '1');
    await desktop.evaluate(() => { window.blockPlayback = true; });
    await centerPlay.click({ timeout: 5000 });
    await expect(phone.getByLabel('Pause YouTube for everyone')).toBeVisible();
    const retry = desktop.getByRole('button', { name: 'Resume background video on this device' });
    await expect(retry).toHaveCSS('opacity', '1');
    await desktop.evaluate(() => { window.blockPlayback = false; });
    await retry.click();
    await expect(retry).toHaveCount(0);
    await expect(phone.getByLabel('Pause YouTube for everyone')).toBeVisible();
    await expect(poster).toHaveCount(0);
    const cc = bar.getByRole('button', { name: 'Closed captions on this device' });
    const captionState = () => desktop.evaluate(() => window.testYoutube.captions);
    expect(await desktop.evaluate(() => window.testYoutube.options.playerVars.cc_load_policy)).toBe(0);
    await expect.poll(captionState).toBe(false);
    await expect(cc).toHaveAttribute('aria-pressed', 'false');
    await cc.click();
    await expect.poll(captionState).toBe('fr');
    await expect(cc).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => phone.evaluate(() => window.testYoutube.captions)).toBe(false);
    await cc.click();
    await expect.poll(captionState).toBe(false);
    expect(await desktop.evaluate(() => window.testYoutube.getPlayerState())).toBe(1);
    await bar.getByLabel('Pause YouTube for everyone').click();
    await expect(poster).toHaveCount(0);
    await expect(phone.getByLabel('Play YouTube for everyone')).toBeVisible();
    await centerPlay.click();
    await expect(phone.getByLabel('Pause YouTube for everyone')).toBeVisible();
    await bar.getByLabel('Pause YouTube for everyone').click();
    await bar.getByRole('slider').fill('70');
    await bar.getByLabel('Forward 10 seconds').click();
    await expect.poll(() => phone.evaluate(() => window.testYoutube.getCurrentTime())).toBe(80);
    await bar.getByLabel('Rewind 10 seconds').click();
    await expect.poll(() => phone.evaluate(() => window.testYoutube.getCurrentTime())).toBe(70);
    await bar.getByLabel('Mute on this device').click();
    await expect.poll(() => desktop.evaluate(() => window.testYoutube.volume)).toBe(0);
    await bar.getByLabel('Unmute on this device').click();
    await expect.poll(() => desktop.evaluate(() => window.testYoutube.volume)).toBe(100);
    await bar.screenshot({ path: '/private/tmp/mt-mini.png' });
    await desktop.getByTitle('Add a document').click();
    await desktop.getByLabel('Document text').fill('Shared draft');
    await expect(phone.getByLabel('Document text')).toHaveText('Shared draft');
    await desktop.getByLabel('Close document').click();
    await bar.getByLabel('Restore YouTube panel').click();
    await expect(background).toHaveCount(0);
    await expect(phoneBackground).toHaveCount(0);
    await expect(tablet.locator('[data-video-background]')).toHaveCount(0);
    await expect.poll(nativeControls).toBe(1);
    await expect.poll(() => desktop.evaluate(() => window.testYoutube.getCurrentTime())).toBe(70);

    await desktop.getByTitle('Add a shared multitrack DAW', { exact: true }).click();
    await desktop.getByRole('button', { name: 'New Session', exact: true }).click();
    await phone.getByRole('button', { name: 'Go to New Session', exact: true }).click();
    const daw = page => page.locator('[data-daw-root]');
    await daw(phone).getByRole('button', { name: 'Play', exact: true }).click();
    await expect(daw(desktop).getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
    await expect(daw(tablet).getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
    await daw(desktop).getByRole('button', { name: 'Pause', exact: true }).click();
    await expect(daw(phone).getByRole('button', { name: 'Play', exact: true })).toBeVisible();
    await daw(phone).getByRole('button', { name: 'Forward', exact: true }).click();
    await daw(phone).getByRole('spinbutton', { name: 'Tempo' }).fill('90');
    await expect(daw(desktop).getByRole('spinbutton', { name: 'Tempo' })).toHaveValue('90');
    await expect(daw(tablet).getByRole('spinbutton', { name: 'Tempo' })).toHaveValue('90');
    const sharedSize = await daw(desktop).evaluate(el => {
      const panel = el.closest('.draggable-panel'); return [panel.style.width, panel.style.height];
    });
    for (const viewport of [{ width: 844, height: 390 }, { width: 667, height: 375 }, { width: 568, height: 320 }, { width: 932, height: 430 }]) {
      await phone.setViewportSize(viewport);
      expect((await phone.locator('.session-header').boundingBox()).height).toBeLessThanOrEqual(38);
      expect((await phone.locator('[data-dock]').boundingBox()).height).toBeLessThanOrEqual(30);
      expect(await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await expect(phone.locator('.whiteboard-tools')).toHaveCount(0);
      await phone.getByRole('button', { name: 'Open menu', exact: true }).click();
      await phone.getByRole('button', { name: 'Pen', exact: true }).click();
      await expect(phone.getByRole('button', { name: 'Pen', exact: true })).toHaveAttribute('aria-pressed', 'true');
      await phone.getByRole('button', { name: 'Pointer', exact: true }).click();
      await phone.getByRole('button', { name: 'Open menu', exact: true }).click();
      expect((await phone.locator('.canvas-system-controls').boundingBox()).height).toBeLessThanOrEqual(34);
      if (viewport.width === 844) await phone.screenshot({ path: '/private/tmp/maketogether-compact-toolbar.png' });
      await phone.getByRole('button', { name: 'Go to New Session', exact: true }).click();
      if (viewport.width === 844) await phone.screenshot({ path: '/private/tmp/maketogether-space-landscape.png' });
      await phone.getByRole('button', { name: 'Expand DAW', exact: true }).click();
      const expanded = phone.locator('[data-panel-expanded]');
      await expect(expanded).toHaveCount(1);
      const bounds = await expanded.boundingBox();
      expect(bounds.width).toBe(viewport.width); expect(bounds.height).toBe(viewport.height);
      const play = daw(phone).getByRole('button', { name: 'Play', exact: true });
      const control = await play.boundingBox();
      expect(control.width).toBeGreaterThanOrEqual(30); expect(control.height).toBeGreaterThanOrEqual(30);
      const timeline = await phone.locator('[data-daw-timeline]').boundingBox();
      expect(timeline.height).toBeGreaterThanOrEqual(120);
      await play.click();
      await expect(daw(desktop).getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
      await daw(phone).getByRole('button', { name: 'Pause', exact: true }).click();
      await phone.getByRole('button', { name: 'Back to canvas', exact: true }).click();
      await phone.getByRole('button', { name: 'Go to Test video', exact: true }).click();
      await phone.getByRole('button', { name: 'Expand YouTube', exact: true }).click();
      await expect(phone.getByRole('button', { name: 'Play YouTube for everyone' })).toBeVisible();
      await phone.getByRole('button', { name: 'Play YouTube for everyone' }).click();
      await expect(desktop.getByRole('button', { name: 'Pause YouTube for everyone' })).toBeVisible();
      await phone.getByRole('button', { name: 'Pause YouTube for everyone' }).click();
      await phone.getByRole('slider', { name: 'YouTube playback position' }).fill('80');
      await expect.poll(() => desktop.evaluate(() => window.testYoutube.getCurrentTime())).toBe(80);
      if (viewport.width === 844) await phone.screenshot({ path: '/private/tmp/maketogether-landscape-youtube.png' });
      await phone.getByRole('button', { name: 'Back to canvas', exact: true }).click();
    }
    await phone.getByRole('button', { name: 'Go to New Session', exact: true }).click();
    await phone.getByRole('button', { name: 'Expand DAW', exact: true }).click();
    await phone.screenshot({ path: '/private/tmp/maketogether-landscape-daw.png' });
    await phone.setViewportSize({ width: 390, height: 844 });
    await expect(phone.locator('[data-panel-expanded]')).toHaveCount(0);
    expect((await phone.locator('.session-header').boundingBox()).height).toBeLessThanOrEqual(38);
    await phone.getByRole('button', { name: 'Actions for New Session', exact: true }).click();
    await expect(phone.getByRole('button', { name: 'Rename New Session', exact: true })).toBeVisible();
    await phone.getByRole('button', { name: 'Actions for New Session', exact: true }).click();
    await phone.getByRole('button', { name: 'Go to New Session', exact: true }).click();
    await phone.getByRole('button', { name: 'Expand DAW', exact: true }).click();
    expect((await phone.locator('[data-daw-timeline]').boundingBox()).height).toBeGreaterThan(500);
    await phone.screenshot({ path: '/private/tmp/maketogether-space-portrait.png' });
    await phone.getByRole('button', { name: 'Back to canvas', exact: true }).click();
    await expect(phone.locator('.whiteboard-tools')).toHaveCount(0);
    await phone.getByRole('button', { name: 'Open menu', exact: true }).click();
    await expect(phone.getByRole('button', { name: 'Clear canvas', exact: true })).toBeVisible();
    expect(await daw(desktop).evaluate(el => {
      const panel = el.closest('.draggable-panel'); return [panel.style.width, panel.style.height];
    })).toEqual(sharedSize);
    // A guest can present too. The lead can end it if that guest disconnects.
    await tablet.getByLabel('Set YouTube as desktop background for everyone').press('Enter');
    await expect(bar.getByLabel('Restore YouTube panel on this device')).toBeVisible();
    await expect(phoneBackground).toBeVisible();
    await tablet.evaluate(() => { for (const peer of window.testPeers) peer.destroy(); });
    await bar.getByLabel('Restore YouTube panel for everyone').click({ timeout: 5000 });
    await expect(phoneBackground).toHaveCount(0);

    expect(errors).toEqual([]);
  } finally { await Promise.all(contexts.map(context => context.close().catch(() => {}))); }
});
