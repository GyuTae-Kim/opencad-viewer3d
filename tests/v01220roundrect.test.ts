/**
 * 0.122.0 roundRect가 없는 2D 문맥(NC 292·SKP 306차 코어 요청 — Safari 16 전, iOS 15.4~15.x): 0.121.0은 손가락으로 편 뷰 큐브 바탕을
 * `ctx.roundRect`로 있는지 보지 않고 그려, 그 브라우저에서 그림마다 TypeError로 큐브 그리기가 끊겼다(편 큐브가 빈 칸, renderNow를 부른 앱에 그대로 던짐).
 *  - roundRect가 없으면 던지지 않고 arcTo 넷으로 같은 둥근 바탕을 그린 뒤 큐브를 그린다(save·restore 짝)
 *  - roundRect가 있으면 0.121.0 그대로 roundRect 한 번(arcTo 없음) — 바탕 밖 호출·fill·stroke 수는 없는 쪽과 같다
 *  - 접힌 큐브는 roundRect를 부르지 않는다(있는·없는 문맥이 같은 호출)
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeElement, installDom } from './fakedom';
import { VIEW_DIRS, cameraBasis } from '../src/camera';
import { dot, normalize } from '../src/math';
import { boxMesh } from '../src/synth';
import { Viewer3d } from '../src/viewer';
import { CUBE_BAND, CUBE_TOUCH_SIZE, cubeLayout, cubeTargets } from '../src/viewcube';

let dom: ReturnType<typeof installDom>;
const views: Viewer3d[] = [];
beforeAll(() => {
  dom = installDom();
});
afterAll(() => {
  for (const v of views) v.dispose();
  views.length = 0;
  dom.restore();
});

/** 호출을 적는 가짜 2D 문맥(fake2d 꼴). round가 false면 roundRect가 없다(Safari 16 전) */
function rec2d(round: boolean): { ctx: CanvasRenderingContext2D; log: string[] } {
  const log: string[] = [];
  const store: Record<string | symbol, unknown> = { fillStyle: '#000000', strokeStyle: '#000000', font: '10px sans-serif', globalAlpha: 1 };
  const ret = { width: 10, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2, addColorStop() {} };
  const ctx = new Proxy(store, {
    has: (t, k) => (k === 'roundRect' ? round : k in t),
    get: (t, k) => {
      if (k in t) return t[k];
      if (k === 'roundRect' && !round) return undefined;
      return (...a: unknown[]): unknown => {
        log.push(`${String(k)}(${a.join(',')})`);
        return ret;
      };
    },
    set: (t, k, v) => {
      log.push(`${String(k)}=${String(v)}`);
      t[k] = v;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
  return { ctx, log };
}

type W = { v: Viewer3d; cube: FakeElement; log: string[]; th: { background: string; cubeEdge: string } };
/** 2D 문맥(덧그림·큐브)을 적는 문맥으로 만든 뷰어 */
function view(round: boolean): W {
  const host = dom.host();
  const orig = FakeElement.prototype.getContext;
  const made = new Map<FakeElement, string[]>();
  FakeElement.prototype.getContext = function (this: FakeElement, type: string): unknown {
    if (type !== '2d') return orig.call(this, type);
    const r = rec2d(round);
    made.set(this, r.log);
    return r.ctx;
  };
  let v: Viewer3d;
  try {
    v = new Viewer3d(host as unknown as HTMLElement, { animate: false, keyboard: false, viewCubeSize: 76 });
  } finally {
    FakeElement.prototype.getContext = orig;
  }
  views.push(v);
  v.setScene({ name: 't', units: 'mm', meshes: [boxMesh('a', [0, 0, 0], [10, 10, 10], [0.6, 0.7, 0.8, 1])], lines: [] });
  const cube = host.querySelector('.v3d-cube')!;
  const th = (v as unknown as { theme: W['th'] }).theme;
  return { v, cube, log: made.get(cube)!, th };
}
let pid = 10;
/** 큐브 캔버스 위 (x, y)(큐브 CSS 화소)를 손가락으로 눌렀다 뗀다 */
function tap(el: FakeElement, x: number, y: number): void {
  const id = ++pid;
  const ev = { clientX: x, clientY: y, pointerId: id, pointerType: 'touch', button: 0, buttons: 1, isPrimary: true, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false };
  el.fire('pointerdown', ev);
  el.fire('pointerup', { ...ev, buttons: 0 });
}
/** 접힌 큐브(76화소)의 위 면 가운데 */
function topAt(v: Viewer3d): [number, number] {
  const t = cubeTargets(cameraBasis(v.getCamera()), cubeLayout(76), CUBE_BAND).find((x) => dot(x.dir, normalize(VIEW_DIRS.top)) > 0.9999)!;
  const q = t.pieces[0]!;
  return [(q[0]![0] + q[2]![0]) / 2, (q[0]![1] + q[2]![1]) / 2];
}
/** 편 큐브를 한 번 그린 큐브 문맥 호출 */
function drawn(w: W): string[] {
  w.log.length = 0;
  w.v.renderNow();
  return [...w.log];
}
const count = (log: readonly string[], s: string): number => log.filter((x) => x === s).length;

describe('0.122.0 roundRect가 없는 2D 문맥에서 편 뷰 큐브', () => {
  it('roundRect가 없으면(Safari 16 전) 던지지 않고 arcTo 넷으로 둥근 바탕·테두리를 그린 뒤 큐브를 그린다', () => {
    const w = view(false);
    const [x, y] = topAt(w.v);
    tap(w.cube, x, y);
    expect(w.v.viewCubeExpanded).toBe(true);
    const s = CUBE_TOUCH_SIZE;
    const e = s - 0.5;
    let log: string[] = [];
    expect(() => (log = drawn(w))).not.toThrow();
    expect(log.slice(0, 19)).toEqual([
      'setTransform(1,0,0,1,0,0)',
      `clearRect(0,0,${s},${s})`,
      'setTransform(1,0,0,1,0,0)',
      'save()',
      'globalAlpha=0.86',
      `fillStyle=${w.th.background}`,
      'beginPath()',
      'moveTo(10.5,0.5)',
      `arcTo(${e},0.5,${e},${e},10)`,
      `arcTo(${e},${e},0.5,${e},10)`,
      `arcTo(0.5,${e},0.5,0.5,10)`,
      `arcTo(0.5,0.5,${e},0.5,10)`,
      'closePath()',
      'fill()',
      'globalAlpha=1',
      `strokeStyle=${w.th.cubeEdge}`,
      'lineWidth=1',
      'stroke()',
      'restore()',
    ]);
    // 바탕 뒤 큐브(면 채우기·글)도 그렸다
    expect(log.length).toBeGreaterThan(19);
    expect(log.some((c) => c.startsWith('fillText('))).toBe(true);
    expect(log.some((c) => c.startsWith('roundRect('))).toBe(false);
    // 편 동안 여러 번 그려도 던지지 않고 save·restore가 짝(0.121.0은 그림마다 save만 쌓였다)
    for (let i = 0; i < 3; i++) {
      const again = drawn(w);
      expect(again).toEqual(log);
      expect(count(again, 'save()')).toBe(count(again, 'restore()'));
    }
  });

  it('roundRect가 있으면 0.121.0 그대로 roundRect 한 번 — 바탕 밖 호출·fill·stroke 수는 없는 쪽과 같다', () => {
    const a = view(true);
    const b = view(false);
    for (const w of [a, b]) {
      const [x, y] = topAt(w.v);
      tap(w.cube, x, y);
      expect(w.v.viewCubeExpanded).toBe(true);
    }
    const s = CUBE_TOUCH_SIZE;
    const la = drawn(a);
    const lb = drawn(b);
    expect(count(la, `roundRect(0.5,0.5,${s - 1},${s - 1},10)`)).toBe(1);
    expect(la.filter((c) => c.startsWith('roundRect(')).length).toBe(1);
    expect(la.some((c) => c.startsWith('arcTo('))).toBe(false);
    // 없는 쪽의 moveTo·arcTo 넷·closePath를 roundRect 하나로 바꾸면 같은 호출
    const i = lb.indexOf('moveTo(10.5,0.5)');
    expect(i).toBe(7);
    const swapped = [...lb.slice(0, i), `roundRect(0.5,0.5,${s - 1},${s - 1},10)`, ...lb.slice(i + 6)];
    expect(swapped).toEqual(la);
    for (const c of ['fill()', 'stroke()', 'save()', 'restore()', 'fillText(']) {
      const n = (l: readonly string[]): number => l.filter((x) => x === c || (c.endsWith('(') && x.startsWith(c))).length;
      expect(n(lb), c).toBe(n(la));
    }
  });

  it('접힌 큐브는 roundRect를 부르지 않는다 — 편 적 없음·접은 뒤 모두 있는·없는 문맥이 같은 호출', () => {
    const a = view(true);
    const b = view(false);
    const fold = drawn(a);
    expect(drawn(b)).toEqual(fold);
    expect(fold.some((c) => c.startsWith('roundRect(') || c.startsWith('arcTo('))).toBe(false);
    for (const w of [a, b]) {
      const [x, y] = topAt(w.v);
      tap(w.cube, x, y);
      expect(w.v.viewCubeExpanded).toBe(true);
      w.v.renderNow();
      // 편 큐브 밖(큐브 캔버스 구석)을 누르면 고르지 않고 접는다
      tap(w.cube, 3, 3);
      expect(w.v.viewCubeExpanded).toBe(false);
    }
    const la = drawn(a);
    expect(drawn(b)).toEqual(la);
    expect(la).toEqual(fold);
  });
});
