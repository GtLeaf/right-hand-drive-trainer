import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

// 常见手机尺寸：横竖屏都要求按键完整可见、够大、互不遮挡，车辆周围没有控件。
const SIZES = [[320, 568], [360, 640], [375, 667], [390, 844], [430, 932], [568, 320], [667, 375], [844, 330], [844, 390], [932, 430]];
const BUTTONS = ['#back-button', '#restart-button', '#pause-button', '#density-button', '#mini-toggle', '#review-button',
  '#signal-left', '#signal-right', '#brake', '#throttle', '#steer-track'];
const PANELS = ['.hud-left', '.hud-right', '.compass', '#mini-map', '#status-banner'];
const shots = process.argv[2];
const browser = await chromium.launch({ channel: 'chrome', headless: true });

async function check([width, height]) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
  await context.addInitScript(() => localStorage.setItem('right-side-ready-progress-v2', JSON.stringify({ nz: 7, uk: 7 })));
  const page = await context.newPage(), errors = [], name = `${width}x${height}`;
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.goto('http://localhost:5173/');
  const home = await page.evaluate(() => {
    const box = selector => document.querySelector(selector).getBoundingClientRect();
    const title = box('.brand strong'), bar = box('.topbar');
    return { wide: document.documentElement.scrollWidth - innerWidth, titleInside: title.top >= bar.top && title.bottom <= bar.bottom && title.height < 30,
      clear: box('.brand').right <= box('.region-switch').left && box('.region-switch').right <= innerWidth };
  });
  assert.ok(home.wide <= 0 && home.titleInside && home.clear, `${name} 首页标题栏 ${JSON.stringify(home)}`);
  if (shots) await page.screenshot({ path: `${shots}/${name}-home.png` });

  for (let level = 1; level <= 8; level += 1) {
    await page.locator(`[data-level="${level}"]`).tap();
    await page.waitForTimeout(60);
    const result = await page.evaluate(({ buttons, panels }) => {
      const read = selector => {
        const node = document.querySelector(selector), box = node.getBoundingClientRect();
        return { selector, left: box.left, top: box.top, right: box.right, bottom: box.bottom, width: box.width, height: box.height };
      };
      const shown = list => list.map(read).filter(box => box.width && box.height);
      const canvas = read('#game-canvas');
      const carX = canvas.left + canvas.width / 2, carY = canvas.top + canvas.height * .62;
      return { buttons: shown(buttons), panels: shown(panels), canvas, mission: read('.hud-left').width > 0,
        car: { selector: '车辆', left: carX - 32, right: carX + 32, top: carY - 60, bottom: carY + 30 },
        overflow: [document.documentElement.scrollWidth - innerWidth, document.documentElement.scrollHeight - innerHeight] };
    }, { buttons: BUTTONS, panels: PANELS });
    const label = `${name} 第 ${level} 关`;
    assert.ok(result.overflow.every(value => value <= 0), `${label} 页面溢出`);
    assert.equal(result.buttons.length, level === 8 ? 11 : 9, `${label} 按键数量`);
    assert.equal(result.mission, level !== 8, `${label} 首次进入就应显示任务提示`);
    for (const box of [...result.buttons, ...result.panels]) {
      assert.ok(box.left >= -.5 && box.top >= -.5 && box.right <= width + .5 && box.bottom <= height + .5, `${label} ${box.selector} 超出屏幕`);
    }
    for (const box of result.buttons) assert.ok(box.width >= 43.5 && box.height >= 43.5, `${label} ${box.selector} 过小 ${box.width}x${box.height}`);
    const all = [...result.buttons, ...result.panels, result.car];
    all.forEach((first, index) => all.slice(index + 1).forEach(second => assert.ok(
      first.right <= second.left + .5 || second.right <= first.left + .5 || first.bottom <= second.top + .5 || second.bottom <= first.top + .5,
      `${label} ${first.selector} 与 ${second.selector} 重叠`)));
    const mission = result.panels.find(box => box.selector === '.hud-left');
    if (mission && height > width) assert.ok(mission.right <= width / 2 - 24, `${label} 任务提示遮住前方车道`);
    const road = result.canvas.height / height;
    assert.ok(width > height ? road > .99 : road > .54, `${label} 道路高度 ${road}`);
    if (shots && [5, 6, 8].includes(level)) await page.screenshot({ path: `${shots}/${name}-${level}.png` });
    if (level === 8) break;
    await page.locator('#pause-button').tap();
    const card = await page.locator('.dialog-card').boundingBox();
    assert.ok(card.y >= 0 && card.y + card.height <= height, `${label} 暂停窗口超出屏幕`);
    await page.locator('#dialog-secondary').tap();
  }

  // 左手转向、右手油门同时按下。
  const center = async selector => { const box = await page.locator(selector).boundingBox(); return { x: box.x + box.width / 2, y: box.y + box.height / 2, width: box.width }; };
  const go = await center('#throttle'), track = await center('#steer-track'), session = await context.newCDPSession(page);
  const pedal = { x: go.x, y: go.y, id: 1 };
  await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [pedal] });
  await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [pedal, { x: track.x + track.width * .3, y: track.y, id: 2 }] });
  await page.waitForTimeout(500);
  const driving = await page.evaluate(() => ({ speed: Number(document.querySelector('#speed').textContent), steer: Number(document.querySelector('#steer-track').getAttribute('aria-valuenow')) }));
  await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  assert.ok(driving.speed > 5 && driving.steer > 50, `${name} 双指操作 ${JSON.stringify(driving)}`);
  await page.locator('#signal-left').tap();
  assert.equal(await page.locator('#signal-left').getAttribute('aria-pressed'), 'true');
  await page.locator('#back-button').tap();
  assert.equal(await page.locator('.region-switch').isVisible(), true, `${name} 返回首页后可切换地区`);
  assert.deepEqual(errors, []);
  await context.close();
  return name;
}

try {
  const passed = [];
  for (let index = 0; index < SIZES.length; index += 4) passed.push(...await Promise.all(SIZES.slice(index, index + 4).map(check)));
  console.log(`通过：${passed.join('、')} 的八关布局、按键大小、遮挡及双指操作。`);
} finally { await browser.close(); }
