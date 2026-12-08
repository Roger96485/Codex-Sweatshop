import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { desktopCapturer, screen } from 'electron';

// Captures the real on-screen composition of the native app and its transparent
// Whip overlay using the isolated smoke-test driver. No Codex account is used.
export async function captureWhipScreenshot({ window, service, screenshotPath }) {
  if (process.platform !== 'win32') throw new Error('Whip screenshot requires a Windows desktop.');
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  const wait = async (check, label) => {
    const deadline = Date.now() + 8_000;
    while (Date.now() < deadline) {
      if (await check()) return;
      await pause(30);
    }
    throw new Error(`Whip screenshot timed out: ${label}`);
  };
  const display = screen.getPrimaryDisplay();
  const workArea = display.workArea;
  window.setBounds({ x: workArea.x, y: workArea.y, width: workArea.width, height: workArea.height });
  window.showInactive();

  // The repository's built-in preset is loaded from openwhip.config.json.
  // Interact with the actual UI so the top-right switch visibly turns on.
  const presetQuestion = service.whip.configuration.messages[0].question;
  assert.ok(presetQuestion);
  await window.webContents.executeJavaScript("document.getElementById('whip-toggle').click()");
  await wait(() => window.webContents.executeJavaScript("document.getElementById('whip-dialog').open"), 'enable reminder');
  await window.webContents.executeJavaScript("document.getElementById('whip-form').requestSubmit()");
  await wait(() => service.whip.enabled, 'Whip enabled');
  await wait(() => window.webContents.executeJavaScript("document.getElementById('whip-toggle').getAttribute('aria-checked')==='true'"), 'Whip switch on');

  const runtime = service.whip.runtime;
  await runtime.activate();
  await wait(() => runtime.overlay?.isVisible() && !runtime.overlay.webContents.isLoading(), 'overlay visible');
  const overlay = runtime.overlay;
  // Keep the actual physics and UI renderer; only move the test whip away from
  // CI's otherwise unpredictable mouse position for a legible documentation shot.
  overlay.setIgnoreMouseEvents(true);
  const point = {
    x: Math.round(display.bounds.width * 0.32),
    y: Math.round(display.bounds.height * 0.68),
  };
  await overlay.webContents.executeJavaScript(`(() => {
    const x = ${point.x}, y = ${point.y};
    mouseX = pointerX = prevMouseX = x;
    mouseY = pointerY = prevMouseY = y;
    whip = spawnWhip(x, y);
  })()`);
  // Real overlay IPC invokes the real preview controller, but the smoke-test
  // driver records submissions instead of sending anything to Codex.
  await overlay.webContents.executeJavaScript('window.bridge.whipCrack()');
  await wait(() => runtime.status.question === presetQuestion, 'preset prompt shown');
  await wait(() => overlay.webContents.executeJavaScript(
    `document.getElementById('question').textContent === ${JSON.stringify(presetQuestion)}`), 'HUD prompt painted');
  await overlay.webContents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  await pause(90);

  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: display.bounds.width, height: display.bounds.height },
  });
  const capture = sources.find(item => item.display_id === String(display.id)) ?? sources[0];
  assert.ok(capture && !capture.thumbnail.isEmpty(), 'The Windows desktop capture must be nonempty');
  const screenshot = capture.thumbnail;
  const size = screenshot.getSize();
  assert.ok(size.width >= 900 && size.height >= 600, 'The Windows desktop capture is unexpectedly small');
  await fs.mkdir(new URL('.', `file:///${screenshotPath.replaceAll('\\','/')}`), { recursive: true }).catch(() => {});
  await fs.writeFile(screenshotPath, screenshot.toPNG());
  return { presetQuestion, screenshotSize: size, screenshot: screenshotPath };
}
