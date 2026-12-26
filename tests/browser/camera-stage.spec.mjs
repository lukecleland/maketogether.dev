import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';

test('camera stage toggles for the room and releases on Space up or blur', async ({ page: host, context }) => {
  const peer = await readFile(new URL('./fixtures/peer.mjs', import.meta.url), 'utf8');
  await context.route('**/node_modules/.vite/deps/peerjs.js*', route => route.fulfill({ contentType: 'application/javascript', body: peer }));
  await context.exposeBinding('sendTestPeerFrame', async ({ page }, frame) => {
    for (const other of context.pages()) if (other !== page) await other.evaluate(data => window.receiveTestPeerFrame?.(data), frame);
  });
  await context.addInitScript(() => {
    Object.getPrototypeOf(navigator.mediaDevices).getUserMedia = async () => {
      const canvas = document.createElement('canvas');
      window.cameraCanvas = canvas;
      canvas.getContext('2d').fillRect(0, 0, 32, 32);
      return canvas.captureStream(1);
    };
  });
  await host.goto('/');
  await host.getByRole('button', { name: 'Start Session', exact: true }).click();
  const takeStage = host.getByLabel('Take the stage for everyone');
  await expect(takeStage).toBeDisabled();
  await host.getByLabel('Start camera', { exact: true }).click();
  await expect(takeStage).toBeEnabled();
  await host.evaluate(() => {
    for (const peer of window.testPeers) peer.call = () => null;
  });
  const guest = await context.newPage();
  await guest.addInitScript(() => { Object.getPrototypeOf(navigator.mediaDevices).getUserMedia = async () => new MediaStream(); });
  await guest.goto(host.url());
  await expect(guest.getByText('Connected · 2/4', { exact: true })).toBeVisible();
  // Supply a synthetic incoming video track to the data-only peer fixture.
  await guest.evaluate(() => {
    const peer = [...window.testPeers][0];
    const connection = [...peer.connections.values()][0];
    connection.answer = () => {};
    peer.emit('call', connection);
    window.remoteCanvas = document.createElement('canvas');
    connection.emit('stream', window.remoteCanvas.captureStream(1));
  });
  const stage = page => page.getByRole('dialog', { name: 'Camera stage' });
  await takeStage.click();
  await expect(stage(host)).toBeVisible();
  await expect(stage(guest)).toBeVisible();
  expect(await stage(guest).boundingBox()).toEqual({ x: 0, y: 0, ...guest.viewportSize() });
  expect(await stage(guest).locator('video').evaluate(video => video.muted)).toBe(true);
  await guest.getByText('Back to room').click();
  await expect(stage(guest)).toHaveCount(0);
  await host.getByText('Leave stage').click();
  await host.bringToFront();
  await host.keyboard.down('Space');
  await expect(stage(guest)).toBeVisible();
  await host.keyboard.up('Space');
  await expect(stage(host)).toHaveCount(0);
  await expect(stage(guest)).toHaveCount(0);
  await host.keyboard.down('Space');
  await expect(stage(host)).toBeVisible();
  await host.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect(stage(guest)).toHaveCount(0);
  await host.keyboard.up('Space');
  await takeStage.click();
  await host.keyboard.press('Escape');
  await expect(stage(host)).toHaveCount(0);
  await host.getByTitle('Add a sticky note', { exact: true }).click();
  const note = host.getByRole('textbox', { name: 'Note text', exact: true });
  await note.press('Space');
  await expect(note).toHaveValue(' ');
  await expect(stage(host)).toHaveCount(0);
});
