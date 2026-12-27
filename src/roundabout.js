import { CONTROL_POINTS, ROUND_APPROACH, WORLD } from './data.js';

// 方位角从北顺时针计；lateral 从驶入者视角计，负数在左侧。
export const ROUND_ARMS = CONTROL_POINTS.filter(control => control.type === 'round-give');
export const roundArmIndex = arm => ((Math.round(arm / (Math.PI / 2)) % 4) + 4) % 4;
export const roundPoint = (arm, outward, lateral = 0) => ({
  x: WORLD.roundabout.x + Math.sin(arm) * outward - Math.cos(arm) * lateral,
  y: WORLD.roundabout.y - Math.cos(arm) * outward - Math.sin(arm) * lateral
});
export const roundLocal = (point, arm) => {
  const dx = point.x - WORLD.roundabout.x, dy = point.y - WORLD.roundabout.y;
  return { outward: dx * Math.sin(arm) - dy * Math.cos(arm), lateral: -dx * Math.cos(arm) - dy * Math.sin(arm) };
};
export const roundApproach = () => ROUND_APPROACH;
export function roundSection(outward, arm) {
  const { taper, full } = roundApproach(arm);
  const factor = Math.max(0, Math.min(1, (taper + 24 - outward) / (taper + 24 - full - 20)));
  return { left: -47 - 49 * factor, right: 47, divider: -48 };
}
export const ROUND_ROAD_POLYGONS = ROUND_ARMS.map(({ arm }) => {
  const { taper, full } = roundApproach(arm);
  return [[taper + 24, -47], [full + 20, -96], [95, -96], [95, 47], [taper + 24, 47]]
    .map(([outward, lateral]) => { const p = roundPoint(arm, outward, lateral); return [p.x, p.y]; });
});

const paths = new Map();
export function roundaboutPath(entryArm, exitArm) {
  const key = `${roundArmIndex(entryArm)}:${roundArmIndex(exitArm)}`;
  if (paths.has(key)) return paths.get(key);
  entryArm = roundArmIndex(entryArm) * Math.PI / 2;
  const quarters = (roundArmIndex(exitArm) - roundArmIndex(entryArm) + 4) % 4 || 4;
  exitArm = entryArm + quarters * Math.PI / 2;
  const turn = quarters === 1 ? 'left' : quarters === 2 ? 'straight' : 'right';
  const lane = turn === 'left' ? 'left' : 'right', lateral = lane === 'left' ? -72 : -24;
  const ring = WORLD.roundabout, radius = lane === 'left' ? ring.outerLane : ring.innerLane;
  const points = [], markers = {};
  const add = p => { if (!points.length || Math.hypot(p.x - points.at(-1).x, p.y - points.at(-1).y) > .001) points.push(p); };
  const mark = name => { markers[name] = points.length - 1; };
  const line = end => {
    const start = points.at(-1), count = Math.ceil(Math.hypot(end.x - start.x, end.y - start.y) / 4);
    for (let i = 1; i <= count; i++) add({ x: start.x + (end.x - start.x) * i / count, y: start.y + (end.y - start.y) * i / count });
  };
  const curve = (c1, c2, end) => {
    const start = points.at(-1);
    const length = Math.hypot(start.x - c1.x, start.y - c1.y) + Math.hypot(c1.x - c2.x, c1.y - c2.y) + Math.hypot(c2.x - end.x, c2.y - end.y);
    const count = Math.ceil(length / 3);
    for (let i = 1; i <= count; i++) {
      const t = i / count, v = 1 - t;
      add({ x: v ** 3 * start.x + 3 * v * v * t * c1.x + 3 * v * t * t * c2.x + t ** 3 * end.x,
        y: v ** 3 * start.y + 3 * v * v * t * c1.y + 3 * v * t * t * c2.y + t ** 3 * end.y });
    }
  };
  const polar = a => ({ x: ring.x + Math.sin(a) * radius, y: ring.y - Math.cos(a) * radius });
  const tangent = (p, a, step) => ({ x: p.x + Math.cos(a) * step, y: p.y + Math.sin(a) * step });
  const approach = roundApproach(entryArm);
  add(roundPoint(entryArm, approach.taper, -25));
  // 两段相切圆弧完成选道，延长渐宽段后左道半径约 165，避免短三次曲线末端的急转。
  const span = approach.taper - approach.full, shift = lateral + 25;
  if (Math.abs(shift) < 2) line(roundPoint(entryArm, approach.full, lateral));
  else {
    const radius = (span * span + shift * shift) / (4 * Math.abs(shift));
    const angle = 2 * Math.atan(Math.abs(shift) / span), sign = Math.sign(shift);
    const count = Math.ceil(radius * angle / 3);
    for (let i = 1; i <= count; i++) {
      const a = angle * i / count;
      add(roundPoint(entryArm, approach.taper - radius * Math.sin(a), -25 + sign * radius * (1 - Math.cos(a))));
    }
    for (let i = 1; i <= count; i++) {
      const a = angle * (1 - i / count);
      add(roundPoint(entryArm, approach.full + radius * Math.sin(a), lateral - sign * radius * (1 - Math.cos(a))));
    }
  }
  line(roundPoint(entryArm, ring.giveDistance, lateral)); mark('entry');
  const start = entryArm + (lane === 'left' ? .65 : .5), end = exitArm - (lane === 'left' ? .65 : .82);
  curve(roundPoint(entryArm, ring.giveDistance - 32, lateral), tangent(polar(start), start, -22), polar(start)); mark('circulate');
  const steps = Math.ceil((end - start) * radius / 4);
  for (let i = 1; i <= steps; i++) add(polar(start + (end - start) * i / steps));
  mark('merge');
  curve(tangent(polar(end), end, 38), roundPoint(exitArm, ring.giveDistance - 40, 25), roundPoint(exitArm, ring.giveDistance, 25));
  mark('exit');
  line(roundPoint(exitArm, roundApproach(exitArm).taper, 25)); mark('clear');
  const plan = { points, markers, entryArm, exitArm, turn, lane };
  paths.set(key, plan);
  return plan;
}
