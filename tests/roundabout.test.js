import test from 'node:test';
import assert from 'node:assert/strict';
import { REGIONS, WORLD } from '../src/data.js';
import { ROUND_ARMS, roundaboutPath, roundLocal, roundPoint, roundApproach } from '../src/roundabout.js';
import { createNpcs, npcRoutes, sampleRoute, updateNpcs } from '../src/npc.js';
import { isOnRoad, wrongSide, roundaboutIndicator, roundaboutEvents, recordIndicator, roundaboutConflict, roundaboutMergeConflict, steeringStep } from '../src/rules.js';

const ring = WORLD.roundabout;
const away = { x: 75, y: 75, angle: 0, speed: 0 };
function drive(entryArm, quarters, edit = p => p) {
  const plan = roundaboutPath(entryArm, entryArm + quarters * Math.PI / 2);
  const state = {}, events = [];
  let car = null, time = 4, entered = false;
  for (const [i, original] of plan.points.entries()) {
    const point = edit({ ...original }, i, plan);
    const next = edit({ ...plan.points[Math.min(i + 1, plan.points.length - 1)] }, i + 1, plan);
    const angle = i === plan.points.length - 1 ? car.angle : Math.atan2(next.x - point.x, point.y - next.y);
    const signal = roundaboutIndicator(plan.entryArm, plan.exitArm, point, i >= plan.markers.entry);
    const previous = car ? { ...car } : { ...point, angle, speed: 20 };
    car = { ...car, ...point, angle, speed: 20, signal };
    if (!i) { car.signalSince = 0; car.observedSignal = signal; }
    time += Math.hypot(car.x - previous.x, car.y - previous.y) / 20;
    recordIndicator(car, time);
    assert.equal(isOnRoad(car, REGIONS.nz, true), true, '轨迹须在真实路面内');
    events.push(...roundaboutEvents(state, previous, car, time, REGIONS.nz));
    entered ||= Boolean(state.active?.entered);
  }
  assert.equal(entered, true, '必须实际穿越让行线');
  assert.equal(state.completed, true, '必须实际驶离环岛，不能靠空状态通过测试');
  return events;
}

for (const { arm, id } of ROUND_ARMS) {
  test(`${id} 左转、直行、右转及 NPC 折返均可按标线完成`, () => {
    for (const quarters of [1, 2, 3, 4]) assert.deepEqual(drive(arm, quarters), [], `出口 ${quarters}`);
  });
  test(`${id} 左道继续直行、右道第一出口驶出均记录选道错误`, () => {
    for (const quarters of [1, 2, 3]) {
      const events = drive(arm, quarters, (p, i, plan) => {
        const local = roundLocal(p, arm);
        if (local.outward <= roundApproach(arm).full && i <= plan.markers.entry + 1) return roundPoint(arm, local.outward, quarters === 1 ? -24 : -72);
        return p;
      });
      assert.ok(events.includes('round-entry-lane'));
    }
  });
  test(`${id} 双入口属于靠左侧，单出口方向不能颠倒`, () => {
    for (const lateral of [-72, -24]) {
      const p = roundPoint(arm, 188, lateral);
      assert.equal(isOnRoad(p, REGIONS.nz), true);
      assert.equal(wrongSide(p, arm + Math.PI, false, REGIONS.nz), false);
      assert.equal(wrongSide(p, arm, false, REGIONS.nz), true);
    }
    const p = roundPoint(arm, 188, 25);
    assert.equal(wrongSide(p, arm, false, REGIONS.nz), false);
    assert.equal(wrongSide(p, arm + Math.PI, false, REGIONS.nz), true);
    const control = ROUND_ARMS.find(item => item.id === id);
    const incoming = { ...roundPoint(arm, ring.giveDistance + 22, -24), angle: arm + Math.PI };
    for (const radius of [ring.innerLane, ring.outerLane]) {
      const other = { ...roundPoint(arm - .5, radius), angle: arm + 1, speed: 28 };
      assert.equal(roundaboutConflict(incoming, control, [other]), true, '两条环道的右侧来车都须检查');
    }
  });
}

test('右道车辆不能沿外侧道绕过本应驶出的出口', () => {
  const events = drive(Math.PI, 3, p => {
    const radius = Math.hypot(p.x - ring.x, p.y - ring.y);
    if (radius > 80 && radius < 90) return { x: ring.x + (p.x - ring.x) * ring.outerLane / radius, y: ring.y + (p.y - ring.y) * ring.outerLane / radius };
    return p;
  });
  assert.ok(events.includes('round-lane'));
});

test('驶出单车道出口时检查对向入口误入', () => {
  const arm = Math.PI, exit = arm + Math.PI;
  const events = drive(arm, 2, (p, i, plan) => i >= plan.markers.exit
    ? roundPoint(exit, roundLocal(p, exit).outward, -24) : p);
  assert.ok(events.includes('round-exit-lane'));
});

test('内道驶向出口须让外侧车；入口等候车不会反向堵住出口', () => {
  for (const { arm } of ROUND_ARMS) {
    const car = { ...roundPoint(arm - .82, ring.innerLane), angle: arm + Math.PI / 2, speed: 20 };
    const outer = { ...roundPoint(arm - .6, ring.outerLane), angle: arm + Math.PI / 2, speed: 20 };
    assert.equal(roundaboutMergeConflict(car, [outer], arm), true);
    assert.equal(roundaboutMergeConflict(car, [{ ...roundPoint(arm - Math.PI / 2, ring.giveDistance + 22, -72), speed: 0 }], arm), false);
    const state = { active: { arm: arm - Math.PI, entered: true, lane: 'right', leftProgress: 2, samples: [] } };
    const previous = { ...roundPoint(arm - .55, ring.divider - 1), angle: arm, speed: 20, signal: 'left' };
    const current = { ...previous, ...roundPoint(arm - .55, ring.divider + 1) };
    assert.ok(roundaboutEvents(state, previous, current, 5, REGIONS.nz, [outer]).includes('round-merge-yield'));
  }
});

test('NPC 出口等待外侧玩家，空间清空后继续驶出', () => {
  const npc = createNpcs(8, 'normal', REGIONS.nz).find(n => n.route.id === 'town');
  const plan = npc.route.roundabout, marker = npc.route.markers.find(m => m.name === 'ring-merge');
  npc.progress = marker.at - 3;
  Object.assign(npc, sampleRoute(npc.route, npc.progress), { speed: 0 });
  const player = { ...roundPoint(plan.exitArm - .6, ring.outerLane), angle: plan.exitArm + Math.PI / 2, speed: 0 };
  for (let i = 0; i < 180; i++) updateNpcs([npc], 1 / 60, i / 60, REGIONS.nz, player);
  assert.equal(npc.speed, 0);
  assert.ok(npc.progress < marker.at);
  for (let i = 0; i < 600; i++) updateNpcs([npc], 1 / 60, 3 + i / 60, REGIONS.nz, away);
  assert.ok(npc.progress > plan.exit + 20);
});

test('四个进口的过渡路线都留在道路内，出口保持单车道', () => {
  for (const { arm } of ROUND_ARMS) for (const q of [1, 2, 3, 4]) {
    const plan = roundaboutPath(arm, arm + q * Math.PI / 2);
    for (const [index, p] of plan.points.entries()) {
      const next = plan.points[Math.min(index + 1, plan.points.length - 1)];
      const previous = plan.points[Math.max(0, index - 1)];
      const angle = Math.atan2(next.x - previous.x, previous.y - next.y);
      for (const forward of [-19, 19]) for (const side of [-11, 11]) {
        const corner = { x: p.x + Math.sin(angle) * forward + Math.cos(angle) * side,
          y: p.y - Math.cos(angle) * forward + Math.sin(angle) * side };
        assert.equal(isOnRoad(corner, REGIONS.nz), true, '渐宽与转弯处应容纳完整车身');
      }
    }
    const last = plan.points.at(-1), local = roundLocal(last, plan.exitArm);
    assert.ok(Math.abs(local.lateral - 25) < .001);
    assert.ok(Math.abs(local.outward - roundApproach(plan.exitArm).taper) < .001);
  }
  for (const route of npcRoutes(REGIONS.nz, true)) {
    const stop = sampleRoute(route, route.roundabout.entry - 3);
    const expected = route.roundabout.lane === 'left' ? -72 : -24;
    assert.ok(Math.abs(roundLocal(stop, route.roundabout.entryArm).lateral - expected) < 1);
  }
});

function ringNpc(arm, quarters, id) {
  const plan = roundaboutPath(arm, arm + quarters * Math.PI / 2);
  const points = [...plan.points];
  // 测试仅跑首次通过，长尾防止短测试路线循环后重新进入。
  points.push(roundPoint(plan.exitArm, 1500, 25));
  const lengths = [0];
  for (let i = 1; i < points.length; i++) lengths.push(lengths.at(-1) + Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y));
  const entry = lengths[plan.markers.entry] - 19;
  const route = { id: `ring-test-${id}`, points, lengths, length: lengths.at(-1), turns: [], junctionPasses: [],
    markers: [{ name: ROUND_ARMS.find(item => Math.abs(item.arm - arm) < .01).id, at: entry }],
    roundabout: { entry, entered: lengths[plan.markers.circulate], exit: lengths[plan.markers.exit], clear: lengths[plan.markers.clear], merge: lengths[plan.markers.merge],
      entryArm: arm, exitArm: plan.exitArm, lane: plan.lane,
      path: plan.points.slice(plan.markers.entry), entryPath: plan.points.slice(plan.markers.entry, plan.markers.circulate + 1),
      mergePath: plan.points.slice(plan.markers.merge, plan.markers.exit + 1) } };
  if (plan.lane === 'right') route.markers.push({ name: 'ring-merge', at: lengths[plan.markers.merge] });
  const npc = createNpcs(8, 'normal', REGIONS.nz)[0];
  Object.assign(npc, { id, route, progress: entry - 3, speed: 0 });
  Object.assign(npc, sampleRoute(route, npc.progress));
  return npc;
}

test('同一进口的左转和直行车可并行起步，不互锁整个环岛', () => {
  for (const reverse of [false, true]) {
    const npcs = [ringNpc(Math.PI, 1, 0), ringNpc(Math.PI, 2, 1)];
    if (reverse) npcs.reverse();
    updateNpcs(npcs, .1, 4, REGIONS.nz, away);
    assert.ok(npcs.every(npc => npc.roundReservation && npc.speed > 0));
  }
});

test('不同入口去同一单车道出口时会让行，双方最终通过且不碰撞', () => {
  for (const reverse of [false, true]) {
    const npcs = [ringNpc(Math.PI, 1, 0), ringNpc(Math.PI / 2, 2, 1)];
    for (const npc of npcs) {
      npc.progress = npc.route.roundabout.merge - (npc.route.roundabout.lane === 'left' ? 10 : 3);
      Object.assign(npc, sampleRoute(npc.route, npc.progress), { speed: npc.route.roundabout.lane === 'left' ? 20 : 0 });
    }
    if (reverse) npcs.reverse();
    let waited = false;
    for (let i = 0; i < 2400; i++) {
      updateNpcs(npcs, 1 / 60, i / 60, REGIONS.nz, away);
      assert.ok(Math.hypot(npcs[0].x - npcs[1].x, npcs[0].y - npcs[1].y) >= 24);
      waited ||= npcs.some(n => n.waiting && n.speed < 1);
      if (npcs.every(n => n.progress > n.route.roundabout.exit + 45)) break;
    }
    assert.ok(waited, '必须实际出现让行');
    assert.ok(npcs.every(n => n.progress > n.route.roundabout.exit + 45));
  }
});

test('玩家实际转向与加减速模型能完成四向左转、直行及右转', () => {
  for (const { arm, id } of ROUND_ARMS) for (const quarters of [1, 2, 3]) {
    const plan = roundaboutPath(arm, arm + quarters * Math.PI / 2), points = plan.points;
    const state = {}, events = [];
    const car = { ...points[0], angle: arm + Math.PI, speed: 0, signalSince: 0 };
    car.signal = roundaboutIndicator(plan.entryArm, plan.exitArm, car, false); car.observedSignal = car.signal;
    let nearest = 0;
    for (let frame = 0; frame < 5000 && !state.completed; frame++) {
      for (let i = nearest; i < Math.min(points.length, nearest + 70); i++) {
        if (Math.hypot(points[i].x - car.x, points[i].y - car.y) < Math.hypot(points[nearest].x - car.x, points[nearest].y - car.y)) nearest = i;
      }
      let targetIndex = nearest;
      while (targetIndex < points.length - 1 && Math.hypot(points[targetIndex].x - car.x, points[targetIndex].y - car.y) < 27) targetIndex++;
      const target = points[targetIndex], range = Math.hypot(target.x - car.x, target.y - car.y);
      const heading = Math.atan2(target.x - car.x, car.y - target.y);
      const curvature = 2 * Math.sin(heading - car.angle) / Math.max(1, range);
      const steer = Math.max(-1, Math.min(1, curvature * 85 / 1.75));
      const previous = { ...car };
      steeringStep(car, { steer, throttle: car.speed < 28, brake: car.speed > 32 }, 1 / 60);
      car.signal = roundaboutIndicator(plan.entryArm, plan.exitArm, car, Boolean(state.active?.entered));
      const time = 4 + frame / 60;
      recordIndicator(car, time);
      events.push(...roundaboutEvents(state, previous, car, time, REGIONS.nz));
      assert.equal(isOnRoad(car, REGIONS.nz), true, `${id}/${quarters} 驶出道路`);
      assert.equal(wrongSide(car, car.angle, false, REGIONS.nz), false, `${id}/${quarters} 驶入对向车道`);
    }
    assert.equal(state.completed, true, `${id}/${quarters} 无法完成`);
    assert.deepEqual(events, [], `${id}/${quarters} 实际转向出现误判`);
  }
});
