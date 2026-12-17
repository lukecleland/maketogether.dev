import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
const peer = await readFile(new URL('./fixtures/peer.mjs', import.meta.url), 'utf8');

test('room lock gates joins and rejoining until the correct key is supplied', async ({ browser }) => {
  const pages = [], contexts = [];
  async function device() {
    const context = await browser.newContext(); contexts.push(context);
    await context.route('**/node_modules/.vite/deps/peerjs.js*', route => route.fulfill({ contentType: 'application/javascript', body: peer }));
    await context.exposeBinding('sendTestPeerFrame', async ({ page: source }, frame) => {
      await Promise.all(pages.filter(page => page !== source && !page.isClosed()).map(page => page.evaluate(frame => window.receiveTestPeerFrame?.(frame), frame).catch(() => {})));
    });
    await context.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = async () => { throw new Error('No devices'); };
    });
    const page = await context.newPage(); pages.push(page); return page;
  }
  try {
    const host = await device(); await host.goto('/');
    await host.getByRole('button', { name: 'Start Session' }).click();
    const button = (page, name) => page.getByRole('button', { name, exact: true });
    await button(host, 'Lock room').click();
    const key = await host.locator('output[aria-label="Room key"]').innerText();
    expect(key).toMatch(/^[a-f0-9-]{36}$/);
    await host.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: { writeText: async value => { window.copied = value; } } }));
    await button(host, 'Copy key').click();
    await expect(host.getByText('Key copied')).toBeVisible();
    expect(await host.evaluate(() => window.copied)).toBe(key);
    expect(host.url()).not.toContain(key);
    await button(host, 'Done').click();
    await host.getByTitle('Add a sticky note', { exact: true }).click();
    await host.getByRole('textbox', { name: 'Note text' }).fill('Locked content');
    const guest = await device();
    await guest.goto(host.url());
    const join = async value => {
      await guest.getByLabel('Room key', { exact: true }).fill(value);
      await button(guest, 'Join room').click();
    };
    await join('wrong');
    await expect(guest.getByText('Incorrect room key. Try again.')).toBeVisible();
    await expect(guest.getByRole('textbox', { name: 'Note text', includeHidden: true })).toHaveCount(0);
    await join(key);
    await expect(guest.getByRole('textbox', { name: 'Note text' })).toHaveValue('Locked content');
    await guest.evaluate(() => { for (const peer of window.testPeers) peer.destroy(); });
    await guest.reload();
    await expect(guest.getByRole('dialog', { name: 'Enter room key' })).toBeVisible();
    await join(key);
    await expect(guest.locator('.session-connection-status')).toContainText('2/4');
    const waiting = await device();
    await waiting.goto(host.url());
    await expect(waiting.getByRole('dialog', { name: 'Enter room key' })).toBeVisible();
    await button(host, 'Room locked').click();
    await button(host, 'Unlock room').click();
    await expect(waiting.getByRole('dialog', { name: 'Enter room key' })).toHaveCount(0);
    await expect(guest.locator('.session-connection-status')).toContainText('3/4');
    await button(host, 'Lock room').click();
    const next = await host.locator('output[aria-label="Room key"]').innerText();
    expect(next).not.toBe(key);
    await button(host, 'Done').click();
    await expect(button(guest, 'Room locked')).toBeDisabled();
    await expect(guest.locator('.session-connection-status')).toContainText('3/4');
    // Leave just one successor and verify that taking over does not open the room.
    await waiting.evaluate(() => { for (const peer of window.testPeers) peer.destroy(); });
    await waiting.close();
    await expect(host.locator('.session-connection-status')).toContainText('2/4');
    const url = host.url();
    await host.evaluate(() => { for (const peer of window.testPeers) peer.destroy(); });
    await host.close();
    await expect(button(guest, 'Room locked')).toBeEnabled();
    const arriving = await device();
    await arriving.goto(url);
    await arriving.getByLabel('Room key', { exact: true }).fill(next);
    await button(arriving, 'Join room').click();
    await expect(arriving.locator('.session-connection-status')).toContainText('2/4');
  } finally { await Promise.all(contexts.map(context => context.close())); }
});
