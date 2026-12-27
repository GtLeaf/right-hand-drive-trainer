import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
  await context.addInitScript(() => {
    window.requestAnimationFrame = () => 0;
    localStorage.setItem('right-side-ready-progress-v2', JSON.stringify({ nz: 7, uk: 7 }));
  });
  await context.route('**/src/game.js', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, body: `${await response.text()}\nwindow.roundTest = { startLevel, checkDriving, updateCheckpoints, render, renderMiniMap, get game() { return game; } };` });
  });
  await context.route('**/src/render.js', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, body: `${await response.text()}\nwindow.drawRoundOverview = (ctx, region) => { drawGround(ctx, region, true); drawStopAndGiveWay(ctx, region, true); };` });
  });
  const page = await context.newPage(), errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto('http://localhost:5173/');
  const checks = await page.evaluate(async () => {
    const { ROUND_ARMS, roundaboutPath } = await import('/src/roundabout.js');
    const { roundaboutIndicator } = await import('/src/rules.js');
    const { startLevel, checkDriving } = window.roundTest;
    const checks = [];
    for (const { arm, id } of ROUND_ARMS) for (const quarters of [1, 2, 3]) {
      startLevel(8);
      const game = window.roundTest.game;
      game.npcs = []; game.pedestrians = []; game.elapsed = 4;
      const plan = roundaboutPath(arm, arm + quarters * Math.PI / 2);
      const initialSignal = roundaboutIndicator(plan.entryArm, plan.exitArm, plan.points[0], false);
      Object.assign(game.car, plan.points[0], { angle: arm + Math.PI, speed: 20, signal: initialSignal, observedSignal: initialSignal, signalSince: 0 });
      let entered = false;
      for (let i = 1; i < plan.points.length; i++) {
        const previous = { ...game.car }, point = plan.points[i], next = plan.points[Math.min(i + 1, plan.points.length - 1)];
        const dt = Math.hypot(point.x - previous.x, point.y - previous.y) / 20;
        game.elapsed += dt;
        Object.assign(game.car, point, { speed: 20, angle: i === plan.points.length - 1 ? game.car.angle : Math.atan2(next.x - point.x, point.y - next.y),
          signal: roundaboutIndicator(plan.entryArm, plan.exitArm, point, i >= plan.markers.entry) });
        checkDriving(previous, dt);
        entered ||= Boolean(game.roundaboutState.active?.entered);
      }
      if (!entered || game.roundaboutState.active || game.violations.length) throw new Error(`${id}/${quarters}: ${JSON.stringify(game.violations)}`);
      checks.push(`${id} ${['', '左转', '直行', '右转'][quarters]}：玩家实际判定无误报`);
    }
    // 正式关卡的终点必须在出口判定之后，不能提前结算漏掉选道／出口示意错误。
    for (const [level, arm, quarters, checkpoint] of [[6, Math.PI, 3, 0], [7, 0, 1, 3]]) {
      startLevel(level);
      const game = window.roundTest.game;
      game.npcs = []; game.pedestrians = []; game.elapsed = 4; game.checkpoint = checkpoint;
      const plan = roundaboutPath(arm, arm + quarters * Math.PI / 2);
      const signal = roundaboutIndicator(plan.entryArm, plan.exitArm, plan.points[0], false);
      Object.assign(game.car, plan.points[0], { angle: arm + Math.PI, speed: 20, signal, observedSignal: signal, signalSince: 0 });
      for (let i = 1; i < plan.points.length && !game.paused; i++) {
        const previous = { ...game.car }, point = plan.points[i], next = plan.points[Math.min(i + 1, plan.points.length - 1)];
        const dt = Math.hypot(point.x - previous.x, point.y - previous.y) / 20;
        game.elapsed += dt;
        Object.assign(game.car, point, { speed: 20, angle: i === plan.points.length - 1 ? game.car.angle : Math.atan2(next.x - point.x, point.y - next.y),
          signal: roundaboutIndicator(plan.entryArm, plan.exitArm, point, i >= plan.markers.entry) });
        checkDriving(previous, dt); window.roundTest.updateCheckpoints();
      }
      if (!game.completed || game.roundaboutState.active || game.violations.length) throw new Error(`关卡 ${level}: ${JSON.stringify(game.violations)}`);
      checks.push(`第 ${level} 关：驶出环岛并完成出口判定后结算`);
    }
    return checks;
  });
  for (const [width, height, arm] of [[1280, 800, Math.PI], [390, 844, Math.PI], [844, 390, Math.PI], [1280, 800, Math.PI / 2]]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(250);
    await page.evaluate(async arm => {
      const { roundPoint, roundApproach } = await import('/src/roundabout.js');
      const { startLevel, render, renderMiniMap } = window.roundTest;
      startLevel(6);
      const game = window.roundTest.game;
      game.npcs = []; game.pedestrians = []; game.elapsed = 4;
      Object.assign(game.car, roundPoint(arm, roundApproach(arm).full + 22, -24), { angle: arm + Math.PI, signal: 'right' });
      for (const [selector, renderer] of [['#game-canvas', render], ['#mini-map', renderMiniMap]]) {
        const canvas = document.querySelector(selector), bounds = canvas.getBoundingClientRect();
        canvas.width = bounds.width; canvas.height = bounds.height;
        renderer(canvas.getContext('2d'), game, bounds.width, bounds.height);
      }
    }, arm);
    await page.screenshot({ path: `tools/roundabout-${width}-${arm === Math.PI ? 'south' : 'east'}.png` });
  }
  const overview = await page.evaluate(async () => {
    const { REGIONS, WORLD } = await import('/src/data.js');
    const canvas = document.createElement('canvas'); canvas.width = 1080; canvas.height = 1080;
    const ctx = canvas.getContext('2d'); ctx.translate(540, 540); ctx.translate(-WORLD.roundabout.x, -WORLD.roundabout.y);
    window.drawRoundOverview(ctx, REGIONS.nz);
    return canvas.toDataURL('image/png');
  });
  const { writeFile } = await import('node:fs/promises');
  await writeFile('tools/roundabout-overview.png', Buffer.from(overview.split(',')[1], 'base64'));
  assert.deepEqual(errors, []);
  console.log(JSON.stringify(checks, null, 2));
} finally { await browser.close(); }
