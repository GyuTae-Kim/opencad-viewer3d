/**
 * 0.123.0 다듬은 교차점을 버리지 않기(refineOpen·후보 돌리기). 열린 교차점의 약속은 「모르면 null만」이다 — 앱이 점을 돌려주면 코어 점과 꼭 같아도 확인한 교차점이다.
 * - 순수: 앱이 준 교차점이 코어 점에서 화면 반 화소(tol) 안이어도, 코어 점과 꼭 같아도 후보, null이면 후보 없음, 같은 교차점은 하나,
 *   열린 수직 발은 0.15.0 그대로(tol 안이면 끝점 붙잡기가 맡는다), sameMeasured
 * - 뷰어(두 원의 교차를 실제로 푸는 가짜 앱): 서로 마주 보고 거의 같은 만큼 휜 두 원(꺾은선 사이 가운데 = 교차점에서 반 화소 안)과 지름이 같은 두 원이 맞닿는 자리(가운데 = 교차점) —
 *   0.122.0은 이 자리에 붙잡을 것이 없었다. 배율을 바꿔도 같은 점, 비켜 지나가는 두 원은 앱이 null을 주어 교차점 없음, 코어 교차점과 열린 후보가 같은 교차점을
 *   끝자리만 다르게 받아도 Tab 후보는 하나, 원호 끝의 수직 발은 끝점 하나 그대로
 * 가짜 DOM·가짜 WebGL2로 만든 뷰어에 실제 포인터 사건을 넣는다.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { type FakeElement, installDom } from './fakedom';
import { looseIntersection, segmentIntersection } from '../src/inference';
import { sameMeasured } from '../src/keysnap';
import { type OpenSnapCandidate, type SnapRefineInput, type SnapSegment, RefineMemo, refineOpen } from '../src/snap';
import { Viewer3d } from '../src/viewer';
import type { V3 } from '../src/math';
import type { LineSet3d, Scene3d } from '../src/types';

const dist = (p: readonly number[], q: readonly number[]): number => Math.hypot(p[0]! - q[0]!, p[1]! - q[1]!, p[2]! - q[2]!);

// ───────────── 순수 함수 ─────────────
describe('refineOpen: 코어 점과 반 화소 안의 교차점', () => {
  const seg = (raw: number): SnapSegment => ({ kind: 'edge', id: '판', index: raw, raw, ends: [[raw, 0, 0], [raw + 1, 0, 0]] });
  const ray = { origin: [0, 0, 100] as V3, dir: [0, 0, -1] as V3 };
  const cross = (raw: number, p: V3, tol = 0.5): OpenSnapCandidate => ({ kind: 'intersection', p, id: '판', seg: seg(raw), other: seg(raw + 50), tol });
  const run = (cs: OpenSnapCandidate[], refine: (i: SnapRefineInput) => unknown) => refineOpen(cs, null, ray, refine, new RefineMemo(), { calls: 9 });

  it('반 화소 안이어도 앱이 준 점이 후보다(0.122.0은 버렸다)', () => {
    for (const z of [0.6, 0.5, 0.3, 1e-3, 1e-6]) {
      const out = run([cross(0, [10, 0, 0])], () => [10, 0, z]);
      expect(out).toHaveLength(1);
      expect(out[0]).toMatchObject({ p: [10, 0, z], kind: 'intersection', refined: true, core: [10, 0, 0], other: seg(50) });
    }
  });
  it('코어 점과 꼭 같은 점도 앱이 확인한 교차점이다(약속: 모르면 null만). null·수가 아닌 값·단면에 잘린 쪽은 후보가 아니다', () => {
    const c = cross(0, [1000, -2000, 0]);
    for (const same of [run([c], (i) => i.point), run([c], (i) => [i.point[0] + 1e-10, i.point[1], i.point[2]])]) {
      expect(same).toHaveLength(1);
      expect(same[0]).toMatchObject({ kind: 'intersection', refined: true, core: [1000, -2000, 0] });
      expect(dist(same[0]!.p, c.p)).toBeLessThan(1e-9);
    }
    expect(run([c], () => null)).toEqual([]);
    expect(run([c], () => undefined)).toEqual([]);
    expect(run([c], () => [NaN, 0, 0])).toEqual([]);
    expect(run([{ ...c, keep: (p) => p[2]! < 0 }], (i) => [i.point[0], i.point[1], 0.2])).toEqual([]);
    expect(run([{ ...c, keep: (p) => p[2]! < 0 }], (i) => [i.point[0], i.point[1], -0.2])).toHaveLength(1);
  });
  it('이웃 토막 짝마다 같은 교차점을 받으면 하나만(커서에 가까운 짝 것)', () => {
    const X: V3 = [10, 0, 0.2];
    const out = run([cross(0, [10, 0, 0]), cross(1, [10, 0.1, 0]), cross(2, [12, 0, 0])], (i) => [X[0], X[1], X[2] + i.segment.raw * 1e-13]);
    expect(out).toHaveLength(1);
    expect(out[0]!.seg).toEqual(seg(0));
  });
  it('열린 수직 발은 그대로: 토막 끝에서 반 화소 안의 발은 끝점 붙잡기가 맡는다', () => {
    const c: OpenSnapCandidate = { kind: 'perpendicular', p: [1, 0, 0], id: '판', seg: seg(0), edge: seg(0).ends, tol: 0.5 };
    expect(run([c], (i) => i.point)).toEqual([]);
    expect(run([c], () => [1, 0.3, 0])).toEqual([]);
    expect(run([c], () => [1, 0.6, 0])).toHaveLength(1);
  });
});

describe('sameMeasured(후보 돌리기에서 한 후보)', () => {
  it('꼭 같은 자리, 또는 둘 다 다듬은 같은 종류이고 셈 오차만 다른 자리', () => {
    const a = { p: [30, 0, 0], kind: 'intersection' as const, refined: true };
    expect(sameMeasured(a, { p: [30, 0, 0], kind: null })).toBe(true);
    expect(sameMeasured(a, { ...a, p: [30, 4e-15, 0] })).toBe(true);
    expect(sameMeasured(a, { ...a, p: [30, 1e-6, 0] })).toBe(false);
    expect(sameMeasured(a, { ...a, p: [30, 4e-15, 0], kind: 'perpendicular' })).toBe(false);
    // 다듬지 않은 점은 0.122.0 그대로(꼭 같을 때만)
    expect(sameMeasured(a, { p: [30, 4e-15, 0], kind: 'intersection' })).toBe(false);
  });
});

// ───────────── 뷰어 ─────────────
let dom: ReturnType<typeof installDom>;
beforeAll(() => {
  dom = installDom();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
});
afterAll(() => {
  vi.useRealTimers();
  dom.restore();
});

interface Circle {
  c: V3;
  r: number;
  u: V3;
  v: V3;
}
const SEGS = 24;
const STEP = (2 * Math.PI) / SEGS;
/** 꺾은선 꼭짓점 i — 첫 토막의 가운데가 각 0(교차점 X)이 되게 반 토막 물린다 */
const onCircle = (k: Circle, a: number): V3 => [0, 1, 2].map((i) => k.c[i]! + k.r * (k.u[i]! * Math.cos(a) + k.v[i]! * Math.sin(a))) as V3;
const vtx = (k: Circle, i: number): V3 => onCircle(k, (i - 0.5) * STEP);
const polyline = (id: string, k: Circle): LineSet3d => ({ id, positions: new Float32Array(Array.from({ length: SEGS }, (_, i) => [...vtx(k, i), ...vtx(k, i + 1)]).flat()) });
const f32 = (p: V3): V3 => [Math.fround(p[0]), Math.fround(p[1]), Math.fround(p[2])];

const X: V3 = [30, 0, 0];
/** 누운 원(중심 원점, 반지름 30)과 그 바깥에서 마주 보는 세로 원: X 한 점에서 만난다. 두 현이 서로 반대쪽으로 처져 그 사이 가운데가 X 바로 옆이다 */
const LYING: Circle = { c: [0, 0, 0], r: 30, u: [1, 0, 0], v: [0, 1, 0] };
const upright = (r: number, dy = 0): Circle => ({ c: [30 + r, dy, 0], r, u: [-1, 0, 0], v: [0, 0, 1] });
const pairScene = (k: Circle): Scene3d => ({ name: 't', units: 'mm', meshes: [], lines: [polyline('누운 원', LYING), polyline('마주 원', k)], points: [] });
/** 누운 원의 토막 0과 세로 원의 토막 0(float32) 사이 코어 점 — 두 현이 0.2로는 만나지 않는 것도 본다 */
const coreOf = (k: Circle): V3 => {
  const [a, b, c, d] = [f32(vtx(LYING, 0)), f32(vtx(LYING, 1)), f32(vtx(k, 0)), f32(vtx(k, 1))];
  expect(segmentIntersection(a, b, c, d, 0.2)).toBeNull();
  return looseIntersection(a, b, c, d, 1e-6, 5)!;
};
/**
 * 누운 원과 세로 원 k(평면 y = k.c[1])의 교차를 푸는 가짜 앱(STEP·NC와 같은 약속): 누운 원이 그 평면을 지나는 두 점 가운데 세로 원 위(1e-6)인 것 —
 * 코어 점에 가까운 쪽. 만나지 않거나 모르는 종류면 null
 */
const solver = (k: Circle, asked: SnapRefineInput[] = []) => (i: SnapRefineInput): V3 | null => {
  asked.push(i);
  if (i.kind !== 'intersection' || !i.other || i.segment.id === i.other.id) return null;
  const y = k.c[1];
  const x = Math.sqrt(LYING.r * LYING.r - y * y);
  const on = [x, -x].map((q): V3 => [q, y, 0]).filter((p) => Math.abs(dist(p, k.c) - k.r) <= 1e-6);
  return on.sort((p, q) => dist(p, i.point) - dist(q, i.point))[0] ?? null;
};

interface View {
  v: Viewer3d;
  canvas: FakeElement;
}
function view(scene: Scene3d, dir: 'seIso' | 'top' = 'seIso'): View {
  const v = new Viewer3d(dom.host() as unknown as HTMLElement, { animate: false, keyboard: false, renderMode: 'wireframe' });
  v.setScene(scene);
  v.setView(dir, false);
  v.fit(false);
  v.renderNow();
  v.setMeasureMode(true);
  return { v, canvas: v.canvas as unknown as FakeElement };
}
const ptr = (w: View, type: string, x: number, y: number, buttons: number): void =>
  w.canvas.fire(type, { clientX: x, clientY: y, pointerId: 1, pointerType: 'mouse', button: type === 'pointermove' ? -1 : 0, buttons, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false });
const at = (w: View, p: readonly number[]): { x: number; y: number } => {
  const s = w.v.project(p)!;
  expect(s.onScreen).toBe(true);
  return { x: s.x, y: s.y };
};
const px = (w: View, p: readonly number[], q: readonly number[]): number => {
  const a = at(w, p), b = at(w, q);
  return Math.hypot(a.x - b.x, a.y - b.y);
};
const hover = (w: View, p: readonly number[], dx = 0, dy = 0) => {
  const s = at(w, p);
  ptr(w, 'pointermove', s.x + dx, s.y + dy, 0);
  w.v.renderNow();
  return w.v.measureHoverSnap;
};
const click = (w: View, p: readonly number[]): void => {
  const s = at(w, p);
  ptr(w, 'pointerdown', s.x, s.y, 1);
  ptr(w, 'pointerup', s.x, s.y, 0);
};
const candidates = (w: View, p: readonly number[], dx = 0, dy = 0) => {
  const s = at(w, p);
  return w.v.measureCandidates(s.x + dx, s.y + dy, { pointerType: 'mouse' });
};
/** p 둘레 half(mm)만큼을 화면에 채운다 */
const zoomTo = (w: View, p: V3, half: number): void => {
  w.v.fit(false);
  w.v.renderNow();
  const c = at(w, p);
  const h = (px(w, p, [p[0], p[1] + 1, p[2]]) || 1) * half;
  w.v.zoomToRect(c.x - h, c.y - h, c.x + h, c.y + h, false);
  w.v.renderNow();
};

describe('Viewer3d: 마주 보고 휜 두 원의 교차점', () => {
  const inference = { intersections: true };

  it('앱이 준 교차점이 코어 점에서 반 화소 안이어도 배율마다 꼭 그 점에 붙고, 찍은 점도 같다', () => {
    const k = upright(33);
    const core = coreOf(k);
    const w = view(pairScene(k));
    const { v } = w;
    v.setMeasureSnap({ inference, refine: solver(k) });
    let inside = 0;
    for (const half of [0, 60, 40, 30, 25]) {
      if (half) zoomTo(w, X, half);
      const gap = px(w, core, X);
      if (gap > 0 && gap < 0.5) inside++;
      for (const [dx, dy] of [[0, 0], [2, 1], [-2, 2], [1, -3]] as const) {
        const h = hover(w, X, dx, dy)!;
        expect(h.snap).toBe('intersection');
        expect(h.refined).toBe(true);
        expect(h.point).toEqual(X);
      }
      expect(candidates(w, X, 2, 1).filter((c) => c.snap === 'intersection')).toHaveLength(1);
    }
    expect(inside).toBe(5);
    click(w, X);
    expect(v.measurePoints[0]).toMatchObject({ point: X, snap: 'intersection', refined: true });
  });

  it('지름이 같은 두 원이 맞닿는 자리(정수 치수 — 코어 점이 곧 교차점)에도 교차점이 있고 Tab 후보에 하나다', () => {
    const k = upright(30);
    // 두 현의 처짐이 꼭 같아 그 사이 가운데가 교차점과 비트까지 같다 — 거리로는 「그대로 돌려준 것」과 가를 수 없다
    expect(coreOf(k)).toEqual(X);
    const w = view(pairScene(k));
    const asked: SnapRefineInput[] = [];
    w.v.setMeasureSnap({ inference, refine: solver(k, asked) });
    for (const half of [0, 60, 40, 25]) {
      if (half) zoomTo(w, X, half);
      for (const [dx, dy] of [[0, 0], [2, 1], [-2, 2]] as const) {
        expect(hover(w, X, dx, dy)).toMatchObject({ snap: 'intersection', refined: true, point: X });
        const list = candidates(w, X, dx, dy);
        expect(list.filter((c) => dist(c.point, X) < 0.01)).toHaveLength(1);
        expect(list.filter((c) => c.snap === 'intersection')).toHaveLength(1);
      }
    }
    expect(asked.some((i) => i.open && dist(i.point, X) === 0)).toBe(true);
  });

  it('두 원이 비켜 지나가면(3D로 만나지 않음) 앱이 물음에 null을 주어 교차점이 없고, refine 없는 뷰어와 같다', () => {
    // 세로 원을 옆으로 3mm 옮기면 누운 원과 그 평면에서 0.15mm 떨어진다: 현끼리는 여전히 가까워 앱에 묻는다
    const k = upright(30, 3);
    const run = (refine: ((i: SnapRefineInput) => unknown) | null): unknown[] => {
      const w = view(pairScene(k));
      w.v.setMeasureSnap({ midpoints: true, inference: { intersections: true, perpendicular: true, axes: true }, ...(refine ? { refine: refine as never } : {}) });
      const out: unknown[] = [];
      for (const p of [X, [30, 3, 0]] as V3[]) for (const [dx, dy] of [[0, 0], [3, 2], [-4, 1]] as const) out.push(hover(w, p, dx, dy), candidates(w, p, dx, dy));
      return out;
    };
    const asked: SnapRefineInput[] = [];
    const got = run(solver(k, asked));
    expect(asked.some((i) => i.open && i.kind === 'intersection')).toBe(true);
    expect(JSON.stringify(got)).not.toContain('"intersection"');
    expect(JSON.stringify(got)).not.toContain('"refined"');
    expect(got).toEqual(run(null));
  });

  it('열린 교차점은 모두 앱이 확인한 점이다(refined) — 앱에 묻지 않은 자리·null인 자리의 코어 점은 후보가 되지 않는다', () => {
    const k = upright(30);
    const w = view(pairScene(k));
    w.v.setMeasureSnap({ inference, refine: () => null });
    expect(candidates(w, X, 1, 1).filter((c) => c.snap === 'intersection')).toEqual([]);
    w.v.setMeasureSnap({ inference, refine: solver(k) });
    const xs = candidates(w, X, 1, 1).filter((c) => c.snap === 'intersection');
    expect(xs).toHaveLength(1);
    expect(xs[0]!.refined).toBe(true);
  });
});

describe('Viewer3d: Tab 차례에 겹친 후보가 없다', () => {
  it('코어 교차점과 이웃 토막의 열린 후보가 같은 교차점을 끝자리만 다르게 받아도 교차점은 하나', () => {
    // 가로선이 누운 원의 꼭짓점 하나를 조금 비켜 지나간다: 한 토막과는 만나고(코어 교차점) 이웃 토막과는 조금 떨어져 지나간다(열린 후보)
    const y = vtx(LYING, 4)[1] + 0.35;
    const C: V3 = [Math.sqrt(900 - y * y), y, 0];
    const w = view({ name: 't', units: 'mm', meshes: [], lines: [polyline('누운 원', LYING), { id: '가로선', positions: new Float32Array([-50, y, 0, 50, y, 0]) }], points: [] });
    const seen = new Set<string>();
    w.v.setMeasureSnap({
      inference: { intersections: true },
      refine: (i) => {
        if (i.kind !== 'intersection') return null;
        seen.add(i.open ? 'open' : 'core');
        return [C[0] + (i.open ? 2e-14 : 0), C[1], C[2]];
      },
    });
    const list = candidates(w, C, 1, -1);
    expect([...seen].sort()).toEqual(['core', 'open']);
    const xs = list.filter((c) => c.snap === 'intersection');
    expect(xs).toHaveLength(1);
    expect(xs[0]!.refined).toBe(true);
    expect(dist(xs[0]!.point, C)).toBeLessThan(1e-12);
  });

  it('원호 끝에 떨어지는 수직 발(그물 꼭짓점과 float32만큼 다르다)은 끝점 하나 그대로', () => {
    const k: Circle = { c: [10.1, 20.3, 0], r: 4.2, u: [Math.cos(0.4), Math.sin(0.4), 0], v: [-Math.sin(0.4), Math.cos(0.4), 0] };
    const N = 12;
    const P = Array.from({ length: N }, (_, i) => [...onCircle(k, (i * Math.PI) / 2 / N), ...onCircle(k, ((i + 1) * Math.PI) / 2 / N)]).flat();
    const end = onCircle(k, 0);
    const F: V3 = [k.c[0] + 3 * k.r * k.u[0], k.c[1] + 3 * k.r * k.u[1], 0];
    const w = view({ name: 't', units: 'mm', meshes: [], lines: [{ id: '호', positions: new Float32Array(P) }, { id: '기준', positions: new Float32Array([...F, F[0] + 1, F[1] + 2, 3]) }], points: [] }, 'top');
    let open = 0;
    w.v.setMeasureSnap({
      inference: { perpendicular: true },
      refine: (i) => {
        if (i.kind !== 'perpendicular' || i.segment.id !== '호') return null;
        if (i.open) open++;
        const d = [i.first![0] - k.c[0], i.first![1] - k.c[1]];
        const l = Math.hypot(d[0]!, d[1]!);
        return [k.c[0] + (k.r * d[0]!) / l, k.c[1] + (k.r * d[1]!) / l, 0];
      },
    });
    click(w, F);
    for (const [dx, dy] of [[0, 0], [2, 1], [-2, 1], [1, 3]] as const) {
      expect(hover(w, end, dx, dy)!.snap).toBe('endpoint');
      expect(candidates(w, end, dx, dy).filter((c) => c.snap && dist(c.point, end) < 1e-4)).toHaveLength(1);
    }
    expect(open).toBeGreaterThan(0);
  });
});
