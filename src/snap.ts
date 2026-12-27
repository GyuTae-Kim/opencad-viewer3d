/**
 * 측정 점 붙잡기 고르기(0.8.0, 순수 함수 — DOM·WebGL 없음). Viewer3d.setMeasureSnap이 쓴다.
 *
 * 고르기(pickScene)가 붙잡은 점(꼭짓점·끝점·가운데 점)과 앱 붙잡기 점(원 중심 등) 가운데 커서에서 붙잡기 거리 안이고
 * 화면에 가장 가까운 보이는 것을 고른다. 거리가 같으면 앞의 것(고르기가 붙잡은 점 → 앱 점 차례)을 지킨다.
 * 보이는지(단면·가림) 따지기는 비싸므로 지금 고른 것보다 가까운 후보에만 묻는다.
 *
 * 0.14.0 다듬기(MeasureSnapOptions.refine): 코어가 고른 수직 발·선분 가운데 점·붙잡지 않은 선분 위 점은 화면용 꺾은선 토막 위의 점이다.
 * 앱이 정확한 형상(B-rep 곡선 등) 위로 옮길 수 있게 무엇을 넘길지(refineTarget), 돌려받은 점을 받을지(acceptRefined)를 여기서 정한다.
 *
 * 0.15.0: 교차점(두 토막 — other)도 넘기고, 꺾은선으로는 후보가 없지만 곡선 위에는 있을 수 있는 "열린 후보"(토막 밖으로 떨어진 수직 발,
 * 허용치보다 조금 떨어져 지나가는 두 토막의 교차)는 앱이 다듬어 준 점으로 후보를 만든다(refineOpen — 호출 한도와 기억 RefineMemo).
 *
 * 0.18.0: 축(첫 점 축·끌어온 축)과 선분의 교차('axisEdge')도 그 축 직선(line)과 함께 넘긴다. 앱이 축 직선과 곡선의 교차점을 주면
 * 그 점을 축 직선 위로 내린 자리를 쓴다(acceptOnLine — 축에서 화면 반 화소 넘게 벗어난 점은 버린다).
 *
 * 0.19.0: 축(첫 점 축·끌어온 축·잠근 축)이 면을 뚫는 점('axisFace')을 선분 대신 그 면(SnapRefineFaceInput.face)과 축 직선으로 넘긴다
 * (따로 둔 손잡이 MeasureSnapOptions.refineFace — 받는 규칙은 'axisEdge'와 같다).
 *
 * 0.20.0: 축이 아닌 잠근 선도 'axisEdge'·'axisFace'로 넘긴다(SnapRefineLine.axis 없음). 축·잠근 선이 꺾은선 토막과 3D로 만나지 않고 그 활꼴만 지나는
 * 열린 후보('axisEdge', open — 계산은 track.ts openEdgeSnap)도 넘긴다.
 *
 * 0.21.0: 붙잡지 않은 면 위 점('onFace' — line은 커서 광선)도 refineFace로 넘기고(acceptOnFace — 광선 위로 내린 자리, 삼각형 크기로 자른다),
 * 기억을 비우는 RefineMemo.clear(Viewer3d.clearMeasureRefine)를 둔다.
 *
 * 0.22.0: 축·잠근 선이 곡면을 나눈 삼각형을 비켜 가지만 그 삼각형과 곡면 사이를 지날 만큼 가까운 열린 후보('axisFace', open — 계산은 track.ts openFaceSnap)도
 * refineFace로 넘긴다. 'axisEdge' 열린 후보는 선이 한 토막의 활꼴을 두 번 지날 수 있으면 힌트(point)를 두 자리로 나눠 부른다(track.ts openEdgeCandidates의 twin).
 */
import type { Pick3d, SnapKind } from './types';
import { type ViewFrame, projectToScreen, viewDepth, worldPerPixel } from './camera';
import { OPEN_INTERSECTION_CHORD, type SnapAxis, unitDir } from './inference';
import type { V3 } from './math';
import type { MeasureResult } from './viewer';

/**
 * 측정 점 고르기 결과: 찍을 점, 붙잡았는지, 붙잡은 종류(붙잡지 않았으면 null), 0.10.0부터 그 후보의 선분(수직 발 — 있을 때만),
 * 0.14.0부터 그 후보가 놓인 선분의 식별자(코어 수직 발 — 있을 때만), 0.15.0부터 교차점의 둘째 선분 식별자와
 * 열린 후보(앱이 이미 다듬은 점 — refined, 다듬기 전 코어 점 core)
 */
export interface MeasureSnapPick {
  p: V3;
  vertex: boolean;
  kind: SnapKind | null;
  edge?: [V3, V3];
  seg?: SnapSegment;
  other?: SnapSegment;
  refined?: boolean;
  core?: V3;
}

/**
 * 앱 붙잡기 후보(세계 점·종류·묶음 id, 0.10.0부터 추론 후보의 선분, 0.14.0부터 코어 수직 발이 놓인 선분의 식별자,
 * 0.15.0부터 코어 교차점의 둘째 선분 식별자, 열린 후보면 refined = true(p는 앱이 다듬은 점)와 다듬기 전 코어 점 core)
 */
export interface SnapCandidate {
  p: V3;
  kind: SnapKind;
  id?: string;
  edge?: [V3, V3];
  seg?: SnapSegment;
  other?: SnapSegment;
  refined?: boolean;
  core?: V3;
  /** 0.41.0 앱 점의 우선(SnapPoint.priority — 'normal'이면 이 필드가 없다) */
  priority?: 'low' | 'fallback';
  /** 0.45.0 앱 점이 놓인 기본 도형 번호(SnapPoint.raw — pointsFor 점은 고른 것의 raw도, 없으면 이 필드가 없다)와 그것이 윤곽선 번호인지 */
  raw?: number;
  rawEdges?: boolean;
}

/**
 * 'low' 앱 점(0.41.0 SnapPoint.priority)이 다른 점 붙잡기를 이기려면 화면에서 이만큼(CSS 화소) 넘게 더 가까워야 한다 — 같은 화면 거리(겹친 점·반올림만큼 다른 점)면 뒤.
 * 0.8.0 가운데 점의 MIDPOINT_YIELD_PX(2)·0.17.0 끌어온 점 후보의 TRACK_YIELD_PX(1)와 같은 꼴의 양보 거리다
 */
export const LOW_PRIORITY_YIELD_PX = 0.5;

/** SnapPoint.priority 값 고르기(0.41.0): 'low'·'fallback'만 그대로, 그 밖('normal'·없음·모르는 값)은 null(보통 점 — 0.40.0 그대로) */
export function snapPriority(v: unknown): 'low' | 'fallback' | null {
  return v === 'low' || v === 'fallback' ? v : null;
}

/** SnapPoint.raw 값 고르기(0.45.0): 0 이상 정수(2³¹ 아래)만 그대로, 그 밖(없음·음수·소수·수 아님)은 null(기본 도형을 모르는 점 — 0.44.0 그대로) */
export function snapRaw(v: unknown): number | null {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < 2 ** 31 ? v : null;
}

/**
 * 다듬을 점이 놓인 선분(0.14.0 — MeasureSnapOptions.refine에 넘긴다). 식별자는 고르기 결과(Pick3d)와 같은 뜻이라
 * 앱이 pointsFor에서 쓰던 찾기(그물 id와 윤곽선 선분 번호 → 앱의 모서리 표)를 그대로 쓴다
 */
export interface SnapSegment {
  /** 'line' = 선분 묶음(LineSet3d), 'edge' = 그물 윤곽선(Mesh3d.edges) — Pick3d.kind와 같다 */
  kind: 'line' | 'edge';
  /** 선분 묶음 id, 윤곽선이면 그 그물 id(Pick3d.id) */
  id: string;
  /** 원본 식별 번호: 선분 묶음은 segmentIds를 거친 값, 윤곽선은 Mesh3d.edges의 선분 번호(Pick3d.index) */
  index: number;
  /** 배열 안 선분 번호(Pick3d.raw): 선분 묶음 positions·윤곽선 edges에서 이 선분은 raw × 6부터 여섯 값 */
  raw: number;
  /** 세계 끝점 둘(묶음 origin·행렬을 거친 값, 단면으로 자르기 전 — 복사본) */
  ends: [V3, V3];
}

/**
 * 붙잡은 점이 놓인 그물 면(0.18.0 — 축과 면의 교차, MeasureHoverSnap·MeasurePoint의 face): 그물 id, 삼각형 번호(Pick3d.index — 고르기 결과와 같은 뜻),
 * 맞은 면의 세계 단위 법선(눈 쪽)
 */
export interface SnapFace {
  id: string;
  index: number;
  normal: V3;
}

/**
 * 다듬을 점의 종류(0.14.0): 'perpendicular' = 첫 점에서 커서 둘레 선분으로 내린 수직 발(추론 붙잡기),
 * 'midpoint' = 코어가 붙잡은 선분 가운데 점(midpoints — 앱 점 pointsFor의 가운데 점은 아니다), 'onEdge' = 붙잡지 않은 선분·윤곽선 위 점.
 * 0.15.0: 'intersection' = 커서 둘레 두 선분의 교차점(추론 붙잡기 — 둘째 선분은 SnapRefineInput.other).
 * 0.18.0: 'axisEdge' = 축(첫 점 축 — inference.axisEdges, 끌어온 축 — inference.track)이 선분과 만나는 점(그 축 직선은 SnapRefineInput.line)
 */
export type SnapRefineKind = 'perpendicular' | 'midpoint' | 'onEdge' | 'intersection' | 'axisEdge';

/**
 * 다듬을 점이 놓인 직선(0.18.0 'axisEdge'·0.19.0 'axisFace'): 지나는 점(첫 측정 점이나 끌어온 점), 단위 방향, 축 이름. 모두 복사본.
 * 0.20.0: 축이 아닌 잠근 선(나란함·수직·선분 방향·앱이 정한 방향 — inference.lockEdges·lockFaces)도 넘기며 그때는 axis가 없다(앱은 origin·dir만으로 푼다)
 */
export interface SnapRefineLine {
  origin: V3;
  dir: V3;
  /** 세계 축 직선이면 그 축(첫 점 축·끌어온 축·축 잠금). 0.20.0부터 축이 아닌 잠근 선이면 없다 */
  axis?: SnapAxis;
}

/** 다듬기 손잡이(MeasureSnapOptions.refine)가 받는 것(0.14.0 — 모두 복사본, 세계 좌표) */
export interface SnapRefineInput {
  kind: SnapRefineKind;
  /** 코어가 고른 점(꺾은선 토막 위). 열린 후보(open)면 아래 open의 뜻 */
  point: V3;
  /** 그 점이 놓인 선분(교차점이면 첫째 선분) */
  segment: SnapSegment;
  /** 0.15.0: 교차점('intersection')일 때만 — 둘째 선분 */
  other?: SnapSegment;
  /**
   * 0.18.0: 축과 선분의 교차('axisEdge')일 때만 — 그 축 직선. 앱은 이 직선이 segment의 곡선과 만나는 점(point 둘레)을 돌려준다.
   * 만나지 않거나 모르면 null. 결과는 종류·코어 점·토막·축 직선·첫 점으로만 정해져야 한다(뷰어가 커서 광선을 빼고 기억한다 — 0.15.0 열린 후보와 같다).
   * 0.20.0: 축이 아닌 잠근 선이면 axis가 없다. 열린 후보(open — 직선이 토막과 3D로 만나지 않고 그 활꼴만 지난다)면 point는 직선 위에서 토막에 가장 가까운 점이고,
   * 곡선 평면을 뚫는 직선이면 그 점이 곧 교차일 수 있다(그대로 돌려줘도 받는다 — 모르면 null)
   */
  line?: SnapRefineLine;
  /** 첫 측정 점(찍었으면 — 수직 발의 기준점), 없으면 null */
  first: V3 | null;
  /** 커서 광선(원점은 가까운 면 위, 방향은 단위) — 선분 위 점을 곡선에서 광선에 가장 가까운 점으로 다듬을 때 */
  ray: { origin: V3; dir: V3 };
  /**
   * 0.15.0 열린 후보면 true(아니면 이 필드가 없다): 꺾은선으로는 후보가 없지만 곡선 위에는 있을 수 있는 점이다.
   * 수직 발은 첫 점에서 그 토막으로 내린 발이 토막 밖(또는 끝점)이라 point는 그 발을 토막 범위로 자른 토막 끝(곡선 위 발이 그쪽에 있다),
   * 교차점은 두 토막이 허용치보다 조금 떨어져 지나가 point는 가장 가까운 두 점의 가운데다. 앱이 정확한 점을 모르면 null을 돌려준다 — 그러면 후보가 없다.
   * 결과는 종류·토막·첫 점으로만 정해져야 한다(뷰어가 커서 광선을 빼고 기억해 커서가 움직여도 다시 부르지 않는다).
   * 0.20.0: 'axisEdge'도 열린 후보가 있다 — 직선(line)이 토막과 3D로 만나지 않지만 그 활꼴(현과 곡선 사이)을 지날 만큼 가까이 지나간다. point는 직선 위에서 토막에 가장 가까운 점.
   * 0.22.0: 직선이 현의 직선과 같은 평면에서 토막 밖에서 만나거나 나란하면(활꼴을 두 번 지날 수 있다) 현의 다른 끝(나란하면 각 끝)에서 직선에 내린 발을 point로
   * 한 번 더 부른다. 앱은 같은 계산(point 둘레의 교차 하나)이면 두 교차를 따로 준다
   * 0.123.0 약속이 바뀜: 'intersection'은 모르거나 두 곡선이 만나지 않으면 null만 돌려준다. 점을 돌려주면 point와 꼭 같아도 앱이 확인한 교차점으로 받는다
   * (0.122.0까지는 point에서 화면 반 화소 안이면 모른다는 뜻으로 보고 버렸다). 'perpendicular'는 그대로 — point(토막 끝)에서 반 화소 안의 발은 끝점 붙잡기가 맡아 후보가 없다
   */
  open?: boolean;
}

/**
 * 축이 면을 뚫는 점의 다듬기 입력(0.19.0 — 'axisFace', MeasureSnapOptions.refineFace가 받는다, 모두 복사본, 세계 좌표). 축(첫 점 축·끌어온 축 — inference.axisFaces,
 * 잠근 축 — inference.lockFaces)이 그물 면을 뚫는 점은 면을 나눈 삼각형 위 점이라, 앱이 아는 정확한 곡면(B-rep 면 등)과 그 축 직선의 교차로 옮길 수 있게 넘긴다.
 * 선분이 없으므로 SnapRefineInput(0.14.0부터 segment가 늘 있는 꼴 — 앱 함수가 그 꼴로 적혀 있다)과 따로 두고 손잡이도 따로다.
 * 0.21.0: 붙잡지 않은 면 위 점('onFace' — 커서 광선이 그 삼각형을 맞은 점)도 같은 꼴로 넘긴다. line이 곧 커서 광선이라 앱은 'axisFace'와 같은 계산
 * (그 직선이 face가 놓인 곡면을 뚫는 점, point 둘레)으로 커서 아래 곡면 위 점을 준다
 */
export interface SnapRefineFaceInput {
  /** 'axisFace' = 축·잠근 선이 면을 뚫는 점(0.19.0), 'onFace' = 붙잡지 않은 면 위 점(0.21.0 — 커서 광선과 그 삼각형의 교차) */
  kind: SnapRefineFaceKind;
  /** 코어가 고른 점(축 직선과 그 삼각형 평면의 교차, 'onFace'면 커서 광선이 맞은 삼각형 위 점 — 고르기 Pick3d.point) */
  point: V3;
  /** 뚫은 면(그물 id·삼각형 번호 — Pick3d.index와 같은 뜻·세계 단위 법선(눈 쪽)) — MeasureHoverSnap.face와 같은 값 */
  face: SnapFace;
  /**
   * 그 축 직선(지나는 점·단위 방향·축 이름 — 0.20.0부터 축이 아닌 잠근 선이면 축 이름이 없다). 앱은 이 직선이 face가 놓인 곡면을 뚫는 점(point 둘레)을 돌려준다. 모르면 null.
   * 0.21.0 'onFace'면 커서 광선 그대로(ray와 같은 값, 축 이름 없음)
   */
  line: SnapRefineLine;
  /** 첫 측정 점(없으면 null) */
  first: V3 | null;
  /**
   * 커서 광선. 'axisFace'의 결과는 이것과 상관없이 종류·코어 점·면·축 직선·첫 점으로만 정해져야 한다(뷰어가 커서 광선을 빼고 기억한다 — 'axisEdge'와 같다).
   * 'onFace'는 커서마다 다른 점이라 바로 앞 호출과 입력이 같을 때만 다시 쓴다(0.14.0 'onEdge'와 같다)
   */
  ray: { origin: V3; dir: V3 };
  /**
   * 0.22.0 열린 후보면 true(아니면 이 필드가 없다 — 'axisFace'만): 선(line)이 face 삼각형을 뚫지 않지만 그 삼각형과 곡면 사이를 지날 만큼 가까이 지나간다
   * (곡면이 삼각형 밖으로 볼록해 선이 곡면만 뚫는 자리 — 실루엣 둘레 등). point는 선 위에서 그 삼각형에 가장 가까운 점이다.
   * 앱은 열린 후보가 아닐 때와 같이 그 선이 face가 놓인 곡면을 뚫는 점(point 둘레)을 돌려준다. 만나지 않거나 모르면 null — 그러면 후보가 없다.
   * 0.34.0: 선이 face 삼각형을 뚫어도 그 뚫는 자리가 커서에서 붙잡기 거리 밖이고 커서가 그 삼각형 위면 열린 후보다(0.36.0부터 커서 쪽 활꼴 두께는 보지 않는다).
   * 0.36.0: 그때 point는 그 뚫는 자리다(열린 후보가 아닌 'axisFace'(0.19.0)의 코어 점과 같은 자리일 수 있다). 뷰어는 open을 기억 열쇠에 넣어(openRefineKey)
   * 같은 입력이라도 open이 다르면 따로 묻고 각자 제 답을 쓴다 — open일 때 다른 길로 푸는 앱도 된다
   */
  open?: boolean;
  /**
   * 0.55.0(NC 57차 요청) 열린 후보가 아닌 'axisFace'에서 코어 점을 구한 평면(평면 위 점·법선 — 길이는 상관없다): point는 line과 이 평면의 교차다.
   * 커서 아래 칸이나 앞서 다시 맞춘 칸의 평면이라 face(point의 화면 자리에서 다시 맞춘 칸 — 그 칸 위 점이 point에서 tol 안이라 받았다)의 평면과 다를 수 있다
   * (선이 곡면 벽을 스치면 이웃 칸 — 그때 point는 face 평면 밖이다). 다른 꼴('onFace'·열린 후보)에는 이 필드가 없다
   */
  plane?: { point: V3; normal: V3 };
  /**
   * 0.55.0 plane과 함께: 그 받기의 같은 자리 허용치(point 깊이에서 화면 반 화소, 아주 큰 좌표면 좌표 크기의 1e-9배 — 앱이 문턱을 화면 크기로 맞출 때).
   * tol은 기억 열쇠(openRefineKey)에 든다 — 확대·축소로 tol이 바뀌면 다시 묻는다(plane은 같은 코어 점·축 직선이면 같은 평면이라 넣지 않는다)
   */
  tol?: number;
}

/** 면 위 점 다듬기 종류(0.21.0 — SnapRefineFaceInput.kind): 'axisFace'(0.19.0)·'onFace' */
export type SnapRefineFaceKind = 'axisFace' | 'onFace';

/**
 * base = 고르기 결과(붙잡은 점이면 kind가 있다, 아무것도 고르지 않았으면 null), cands = 앱 붙잡기 후보,
 * visible(p, 화면 x, y, id) = 그 점이 보이는지(단면에 잘리지 않고 가리지 않음).
 * 원근에서 가까운 면(near)보다 앞의 점(눈 뒤 포함)은 뺀다.
 * 0.41.0 우선(SnapCandidate.priority): 'low' 후보는 다른 후보(base 포함)보다 LOW_PRIORITY_YIELD_PX 넘게 가까울 때만, 'fallback' 후보는 다른 후보가 하나도 없을 때만
 * (그 안에서는 가장 가까운 것, 같으면 앞의 것). 둘 다 없으면 0.40.0과 같은 차례로 같은 점을 묻는다(보이는지 묻는 횟수도 같다).
 * 뷰어는 'fallback' 점을 여기에 넘기지 않고 다른 붙잡기(축 등)가 모두 없을 때 따로 이 함수로 고른다.
 * 0.45.0: visible의 다섯째 인자로 후보 자체를 넘긴다(앱 점의 기본 도형 번호 raw — 구간 단면 판정)
 */
export function chooseMeasureSnap(
  f: ViewFrame,
  x: number,
  y: number,
  snapPx: number,
  base: { p: V3; kind: SnapKind | null } | null,
  cands: Iterable<SnapCandidate>,
  visible: (p: V3, sx: number, sy: number, id: string | undefined, c: SnapCandidate) => boolean,
): MeasureSnapPick | null {
  let best: { dist: number; c: SnapCandidate } | null = null;
  // 0.41.0: 'low'·'fallback' 후보는 따로 가장 가까운 것을 둔다
  let low: { dist: number; c: SnapCandidate } | null = null;
  let fb: { dist: number; c: SnapCandidate } | null = null;
  if (base && base.kind) {
    const s = projectToScreen(f, base.p);
    best = { c: { p: base.p, kind: base.kind }, dist: s ? Math.hypot(s[0] - x, s[1] - y) : 0 };
  }
  for (const c of cands) {
    const s = projectToScreen(f, c.p);
    if (!s || !Number.isFinite(s[0]) || !Number.isFinite(s[1])) continue;
    const dist = Math.hypot(s[0] - x, s[1] - y);
    if (dist > snapPx) continue;
    const pr = c.priority;
    if (pr === 'low') {
      // 보통 후보는 줄기만 하므로 지금 이미 양보 거리 안이면 끝까지 진다
      if ((low && dist >= low.dist) || (best && dist >= best.dist - LOW_PRIORITY_YIELD_PX)) continue;
    } else if (pr === 'fallback') {
      if (best || low || (fb && dist >= fb.dist)) continue;
    } else if (best && dist >= best.dist) continue;
    if (f.projection === 'perspective' && s[2] < f.near * 0.999) continue;
    if (!visible(c.p, s[0], s[1], c.id, c)) continue;
    if (pr === 'low') low = { c, dist };
    else if (pr === 'fallback') fb = { c, dist };
    else best = { c, dist };
  }
  if (low && (!best || low.dist < best.dist - LOW_PRIORITY_YIELD_PX)) best = low;
  else if (!best && !low && fb) best = fb;
  if (best) {
    const c = best.c;
    const r: MeasureSnapPick = { p: c.p, vertex: true, kind: c.kind };
    if (c.edge) r.edge = c.edge;
    if (c.seg) r.seg = c.seg;
    if (c.other) r.other = c.other;
    if (c.refined) r.refined = true;
    if (c.core) r.core = c.core;
    return r;
  }
  return base ? { p: base.p, vertex: false, kind: null } : null;
}

/**
 * 다듬을 후보(0.14.0): 고른 점 r이 코어 수직 발(선분 식별자가 실린 후보), 고르기가 붙잡은 선분 가운데 점, 붙잡지 않은 선분·윤곽선 위 점이면
 * 그 종류와 선분(복사본), 아니면 null. base = 고르기 결과(붙잡은 점 snap·종류·고른 것·고른 선분의 세계 끝점).
 * 0.15.0: 코어 교차점(두 선분 식별자가 실린 후보)도 — 둘째 선분은 other. 열린 후보(refined — 앱이 이미 다듬었다)는 넘기지 않는다.
 * 끝점·꼭짓점(꺾은선 꼭짓점은 곡선 위다), 앱 점(points·pointsFor — 앱이 이미 정확히 준다), 축·나란함(첫 점을 지나는 선)은 넘기지 않는다
 */
export function refineTarget(
  r: MeasureSnapPick | null,
  base: { snap: V3; snapKind: SnapKind | null; pick: Pick3d; ends?: [V3, V3] | undefined } | null,
): { kind: SnapRefineKind; segment: SnapSegment; other?: SnapSegment } | null {
  if (!r || r.refined) return null;
  if (r.kind === 'perpendicular') return r.seg ? { kind: 'perpendicular', segment: copySegment(r.seg) } : null;
  if (r.kind === 'intersection') return r.seg && r.other ? { kind: 'intersection', segment: copySegment(r.seg), other: copySegment(r.other) } : null;
  // 고르기가 고른 점 그대로일 때만(앱 점이 이기면 다른 객체다)
  if (!base || r.p !== base.snap || !base.ends) return null;
  const pk = base.pick;
  if (pk.kind !== 'line' && pk.kind !== 'edge') return null;
  const kind: SnapRefineKind | null = r.kind === null ? 'onEdge' : r.kind === 'midpoint' && base.snapKind === 'midpoint' ? 'midpoint' : null;
  if (!kind) return null;
  return { kind, segment: copySegment({ kind: pk.kind, id: pk.id, index: pk.index, raw: pk.raw ?? pk.index, ends: base.ends }) };
}

/** 선분 식별자의 복사본(끝점 배열까지 새로) */
export function copySegment(s: SnapSegment): SnapSegment {
  return { kind: s.kind, id: s.id, index: s.index, raw: s.raw, ends: [[s.ends[0][0], s.ends[0][1], s.ends[0][2]], [s.ends[1][0], s.ends[1][1], s.ends[1][2]]] };
}

/**
 * 붙잡은 점이 놓인 선분의 식별자(0.16.0 — MeasureHoverSnap·MeasurePoint의 segment·other, 복사본). r = 고른 점, base = 고르기 결과.
 * - 코어 수직 발·교차점·열린 후보(선분 식별자가 실린 후보 — 다듬은 점도 같다): 그 선분, 교차점이면 둘째 선분 other도
 * - 고르기가 고른 점 그대로이고 고른 것이 선분 묶음·윤곽선이면 그 선분: 끝점(두 선분이 만나는 꺾은선 꼭짓점이면 고르기가 고른 쪽 하나 —
 *   커서에 가까운 선분), 가운데 점, 붙잡지 않은 선분 위 점(다듬은 점도)
 * - 그 밖은 null: 그물 꼭짓점·점 묶음의 점·면 위 점(선분이 아니다), 앱 점(points·pointsFor — 앱이 준 점이라 앱이 안다),
 *   축·나란함·잠근 선 위 점(첫 점을 지나는 선 위 점 — 이 함수를 거치지 않는다)
 */
export function snapSegmentsOf(
  r: MeasureSnapPick | null,
  base: { snap: V3; pick: Pick3d; ends?: [V3, V3] | undefined } | null,
): { segment: SnapSegment; other?: SnapSegment } | null {
  if (!r) return null;
  if (r.seg) return r.other ? { segment: copySegment(r.seg), other: copySegment(r.other) } : { segment: copySegment(r.seg) };
  // 고르기가 고른 점 그대로일 때만(앱 점이 이기면 다른 객체다 — refineTarget과 같은 판정)
  if (!base || r.p !== base.snap || !base.ends) return null;
  const pk = base.pick;
  if (pk.kind !== 'line' && pk.kind !== 'edge') return null;
  return { segment: copySegment({ kind: pk.kind, id: pk.id, index: pk.index, raw: pk.raw ?? pk.index, ends: base.ends }) };
}

/** 앱이 돌려준 값이 수 셋이 모두 유한한 점이면 그 복사본(0.14.0 — 배열·Float64Array 등), 아니면 null */
export function finitePoint(q: unknown): V3 | null {
  if (!q || typeof q !== 'object') return null;
  const a = q as ArrayLike<unknown>;
  const x = a[0], y = a[1], z = a[2];
  return typeof x === 'number' && typeof y === 'number' && typeof z === 'number' && Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z) ? [x, y, z] : null;
}

/**
 * 앱이 다듬은 점 q를 받을지(0.14.0 안전장치): 화면에 투영되고(원근에서 가까운 면보다 앞·눈 뒤가 아님) 코어 점 core와 화면 거리가 maxPx(붙잡기 거리) 안이면 true.
 * 앱이 다른 모서리·곡선의 먼 점을 돌려주면 버리고 코어 점을 쓴다(미리 본 표식이 커서에서 튀지 않게)
 */
export function acceptRefined(f: ViewFrame, core: readonly number[], q: readonly number[], maxPx: number): boolean {
  const s = projectToScreen(f, q), c = projectToScreen(f, core);
  if (!s || !c || !Number.isFinite(s[0]) || !Number.isFinite(s[1])) return false;
  if (f.projection === 'perspective' && s[2] < f.near * 0.999) return false;
  return Math.hypot(s[0] - c[0], s[1] - c[1]) <= maxPx;
}

/**
 * 축과 선분의 교차를 앱이 다듬은 점 q를 받을지(0.18.0, 'axisEdge'): q를 축 직선(origin을 지나는 방향 dir — 길이는 상관없다) 위로 수직으로 내린 자리 p가
 * q에서 그 깊이의 화면 반 화소(아주 큰 좌표는 좌표 크기의 1e-9배) 안이고, acceptRefined(코어 점 core에서 화면 maxPx 안, 눈 뒤·가까운 면 앞이 아님)면 p.
 * 아니면 null. 축 직선 위로 내리므로 세계 축이면 지나는 점과 남은 두 좌표가 정확히 같다(찍은 점이 첫 점 축에서 셈 오차만큼도 벗어나지 않게).
 * 앱이 축과 상관없는 곡선 위 점(모르는 종류를 모서리 위 점처럼 푼 값 등)을 돌려주면 버리고 코어 점을 쓴다
 */
export function acceptOnLine(f: ViewFrame, core: readonly number[], q: readonly number[], line: { origin: readonly number[]; dir: readonly number[] }, maxPx: number): V3 | null {
  const e = unitDir([0, 0, 0], line.dir);
  const o = line.origin;
  if (!e || !Number.isFinite(o[0]!) || !Number.isFinite(o[1]!) || !Number.isFinite(o[2]!)) return null;
  const t = (q[0]! - o[0]!) * e[0] + (q[1]! - o[1]!) * e[1] + (q[2]! - o[2]!) * e[2];
  const p: V3 = [o[0]! + e[0] * t, o[1]! + e[1] * t, o[2]! + e[2] * t];
  if (!p.every(Number.isFinite)) return null;
  const tol = Math.max(0.5 * worldPerPixel(f, viewDepth(f, p)), 1e-9 * (1 + Math.max(Math.abs(p[0]), Math.abs(p[1]), Math.abs(p[2]))));
  return dist3(q, p) <= tol && acceptRefined(f, core, p, maxPx) ? p : null;
}

const same3 = (a: readonly number[] | null, b: readonly number[] | null): boolean => (!a || !b ? a === b : a[0] === b[0] && a[1] === b[1] && a[2] === b[2]);

/** 같은 축 직선인지(0.18.0 — 지나는 점·방향·축 이름, 둘 다 없으면 같다) */
const sameLine = (a: SnapRefineLine | undefined, b: SnapRefineLine | undefined): boolean =>
  !a || !b ? a === b : a.axis === b.axis && same3(a.origin, b.origin) && same3(a.dir, b.dir);

/** 같은 선분 식별자인지(종류·id·번호·끝점, 둘 다 없으면 같다) */
const sameSeg = (s: SnapSegment | undefined, t: SnapSegment | undefined): boolean =>
  !s || !t ? s === t : s.kind === t.kind && s.id === t.id && s.index === t.index && s.raw === t.raw && same3(s.ends[0], t.ends[0]) && same3(s.ends[1], t.ends[1]);

/**
 * 같은 다듬기 입력인지(0.14.0 — 같은 자리에서 미리 본 뒤 누르기, 한도가 바뀌어 다시 구하기): 종류·코어 점·선분(종류·id·번호·끝점)·첫 점·커서 광선이 모두 같으면 true.
 * 같으면 뷰어는 앱 함수를 다시 부르지 않고 앞 결과를 쓴다(미리 본 점이 그대로 찍힌다). 0.15.0: 둘째 선분(other)·열린 후보(open)도 견준다.
 * 0.18.0: 축 직선(line)도 견준다
 */
export function sameRefineInput(a: SnapRefineInput, b: SnapRefineInput): boolean {
  return (
    a.kind === b.kind &&
    same3(a.point, b.point) &&
    sameSeg(a.segment, b.segment) &&
    sameSeg(a.other, b.other) &&
    sameLine(a.line, b.line) &&
    !!a.open === !!b.open &&
    same3(a.first, b.first) &&
    same3(a.ray.origin, b.ray.origin) &&
    same3(a.ray.dir, b.ray.dir)
  );
}

/** 열린 후보 다듬기(0.15.0)에서 미리 보기(측정 점 고르기) 한 번에 앱 함수를 새로 부르는 최대 횟수(기억에 있는 것은 세지 않는다) */
export const OPEN_REFINE_CALLS = 6;

/** 열린 후보 다듬기 기억(0.15.0)의 최대 항목 수(넘으면 가장 오래 쓰지 않은 것부터 지운다) */
export const OPEN_REFINE_MEMO = 256;

const segKey = (s: SnapSegment): string => `${s.kind}|${s.id.length}:${s.id}|${s.index}|${s.raw}|${s.ends[0].join(',')}|${s.ends[1].join(',')}`;

/**
 * 열린 후보 다듬기 기억의 열쇠(0.15.0): 종류·코어 점·선분(둘째 선분)·첫 점. 커서 광선은 넣지 않는다 —
 * 열린 후보의 코어 점은 토막과 첫 점으로만 정해지므로(커서와 상관없다) 커서가 그 둘레에서 움직이는 동안 같은 열쇠다.
 * 0.18.0: 축과 선분의 교차('axisEdge')도 이 기억을 쓴다 — 축 직선(line)이 있으면 열쇠 끝에 붙는다(없으면 0.15.0 열쇠 그대로).
 * 0.19.0: 축이 면을 뚫는 점('axisFace')은 선분 자리에 면(그물 id·삼각형 번호·법선)이 들어간다. 0.21.0 'onFace'도 같은 꼴이다(line이 커서 광선이라 커서마다 다른 열쇠 —
 * 뷰어는 이 기억에 넣지 않고 바로 앞 입력 하나만 견준다).
 * 0.36.0: 열린 후보(open = true)면 열쇠 끝에 '#open'이 붙는다(아니면 그대로). 뚫는 칸의 열린 후보(0.34.0)는 코어 'axisFace'·'axisEdge'와 같은 입력일 수 있는데,
 * open일 때 다른 길로 푸는 앱(높이 판정을 달리하는 등)이면 먼저 물은 쪽 답이 다른 쪽에 쓰이지 않게 따로 묻는다.
 * 0.55.0: 면 입력에 같은 자리 허용치(tol)가 있으면 열쇠 끝에 붙는다(없으면 그대로 — 앱이 tol로 문턱을 맞추면 배율이 바뀔 때 다시 묻게).
 * 점을 구한 평면(plane)은 넣지 않는다 — 같은 코어 점·축 직선이면 같은 평면이다(같은 평면을 이웃 삼각형으로 맞춰 평면 위 점만 다를 때 다시 묻지 않게)
 */
export function openRefineKey(
  c: Pick<SnapRefineInput, 'kind' | 'point' | 'segment' | 'other' | 'first' | 'line' | 'open'> | Pick<SnapRefineFaceInput, 'kind' | 'point' | 'face' | 'first' | 'line' | 'open' | 'tol'>,
): string {
  const l = c.line;
  const where = 'face' in c ? `face|${c.face.id.length}:${c.face.id}|${c.face.index}|${c.face.normal.join(',')}#-` : `${segKey(c.segment)}#${c.other ? segKey(c.other) : '-'}`;
  const tol = 'face' in c && c.tol !== undefined ? `#tol|${c.tol}` : '';
  return `${c.kind}#${c.point.join(',')}#${where}#${c.first ? c.first.join(',') : '-'}${l ? `#${l.axis ?? '-'}|${l.origin.join(',')}|${l.dir.join(',')}` : ''}${c.open ? '#open' : ''}${tol}`;
}

/** 열린 후보 다듬기 기억(0.15.0): 열쇠 → 앱이 돌려준 점(받을 수 있는 수 셋의 복사본, 아니면 null). 가장 오래 쓰지 않은 것부터 지운다 */
export class RefineMemo {
  private readonly m = new Map<string, V3 | null>();
  constructor(readonly max = OPEN_REFINE_MEMO) {}
  /** 기억한 결과(없으면 undefined) */
  get(key: string): V3 | null | undefined {
    const v = this.m.get(key);
    if (v !== undefined) {
      this.m.delete(key);
      this.m.set(key, v);
    }
    return v;
  }
  set(key: string, v: V3 | null): void {
    this.m.delete(key);
    this.m.set(key, v);
    while (this.m.size > this.max) this.m.delete(this.m.keys().next().value as string);
  }
  get size(): number {
    return this.m.size;
  }
  /** 모두 잊는다(0.21.0 — Viewer3d.clearMeasureRefine). 지운 항목 수를 돌려준다 */
  clear(): number {
    const n = this.m.size;
    this.m.clear();
    return n;
  }
}

/**
 * 면 위 점 다듬기에서 받는 점이 코어 점(삼각형 위)에서 떨어져도 되는 거리의 삼각형 변 길이 비(0.21.0 'onFace' — 0.15.0 OPEN_INTERSECTION_CHORD와 같은 0.1).
 * 곡면을 나눈 삼각형의 한 변이 45°보다 덜 도는 나눔이면 곡면과 그 변 사이(활꼴 높이)는 변 길이의 0.1배 안이다
 */
export const ON_FACE_CHORD = OPEN_INTERSECTION_CHORD;

/**
 * 붙잡지 않은 면 위 점을 앱이 다듬은 점 q를 받을지(0.21.0, 'onFace'): q를 커서 광선 ray 위로 내린 자리 p(acceptOnLine — q에서 그 깊이 화면 반 화소 안,
 * 눈 뒤·가까운 면 앞이 아님. 광선 위 점이라 화면 자리는 코어 점과 같다)가 코어 점 core에서 ON_FACE_CHORD × (맞은 삼각형 corners의 가장 긴 변) 안이면 p, 아니면 null.
 * 화면 거리로는 광선을 따라 앞뒤로 벗어난 점(곡면의 맞은편 근 등)을 가를 수 없어 삼각형 크기로 자른다
 */
export function acceptOnFace(
  f: ViewFrame,
  core: readonly number[],
  q: readonly number[],
  ray: { origin: readonly number[]; dir: readonly number[] },
  corners: readonly (readonly number[])[],
  maxPx: number,
): V3 | null {
  if (corners.length < 3) return null;
  const p = acceptOnLine(f, core, q, ray, maxPx);
  if (!p) return null;
  let edge = 0;
  for (let i = 0; i < 3; i++) edge = Math.max(edge, dist3(corners[i]!, corners[(i + 1) % 3]!));
  const tol = Math.max(0.5 * worldPerPixel(f, viewDepth(f, p)), 1e-9 * (1 + Math.max(Math.abs(p[0]), Math.abs(p[1]), Math.abs(p[2]))));
  return Number.isFinite(edge) && dist3(p, core) <= ON_FACE_CHORD * edge + tol ? p : null;
}

/** 열린 후보(0.15.0 — inference.openCandidates가 만든다): 종류, 코어 점, 선분 식별자(교차점이면 둘째도), 기준 선분, 남는 쪽 판정, 같은 점으로 볼 거리 */
export interface OpenSnapCandidate {
  kind: 'perpendicular' | 'intersection';
  /** 코어 점(SnapRefineInput.open의 뜻) */
  p: V3;
  /** 붙잡기 후보 묶음 id(가림·단면 판정 — 첫째 선분의 묶음) */
  id: string;
  seg: SnapSegment;
  other?: SnapSegment;
  /** 수직 발이면 그 토막(잠글 때 기준 선분) */
  edge?: [V3, V3];
  /** 다듬은 점이 그 묶음(둘 다)의 단면에서 남는 쪽인지 */
  keep?: (p: readonly number[]) => boolean;
  /** 같은 점(수직 발이면 토막 끝과 같은 자리도 — footAtEnd)으로 볼 세계 거리(그 깊이에서 화면 반 화소) */
  tol: number;
}

/**
 * 앱이 준 점 q가 토막 끝(코어 점)에서 화면 반 화소(tol) 안의 열린 수직 발이라 끝점 붙잡기에 맡길지(0.15.0부터의 규칙 — 0.123.0부터 수직 발에만 쓴다).
 * - 열린 수직 발: 코어 점이 곡선 위 꼭짓점이라 끝점 붙잡기가 같은 자리를 이미 맡는다. 그 안의 발까지 받으면 모서리 끝마다 끝점과 수직 발이 한자리에 겹쳐 커서 쪽에 따라
 *   종류가 바뀐다(그물 꼭짓점은 float32라 앱의 발과 셈 오차보다 크게 다르다)
 * - 넓힌 교차('intersection'): 거르지 않는다(늘 false). 코어 점은 비켜 지나가는 두 토막 사이 가운데라 다른 붙잡기가 없는 자리다. 앱이 점을 돌려주면 코어 점과 꼭 같아도
 *   확인한 교차점이다(지름이 같은 두 원이 맞닿는 자리는 두 현 사이 가운데가 곧 교차점이다) — 모르면 앱이 null을 준다
 */
function footAtEnd(c: Pick<OpenSnapCandidate, 'kind' | 'p' | 'tol'>, q: V3): boolean {
  return c.kind === 'perpendicular' && dist3(q, c.p) <= c.tol;
}

/**
 * 열린 후보 풀기(0.15.0, 순수 — 앱 함수는 refine으로 받는다): 차례대로 기억(memo)을 먼저 보고, 없으면 남은 호출 수(budget.calls) 안에서만
 * 앱 다듬기를 불러(입력은 복사본, open = true) 기억한다. 받을 수 있는 점만 붙잡기 후보(refined = true, p = 다듬은 점, core = 코어 점)로 돌려준다:
 * 수 셋인 점이고(모르면 null — 0.123.0부터 교차점은 코어 점과 같은 점도 받는다), 수직 발이면 코어 점(토막 끝)에서 tol보다 멀고(footAtEnd), 그 묶음의 단면에서 남는 쪽이며,
 * 앞서 받은 같은 종류의 점과 tol 안에서 겹치지 않을 때(같은 곡선의 이웃 토막에서 같은 발·교차점이 여러 번 나오면 하나 — 커서에 가까운 토막 것).
 * 커서 거리·가림·눈 뒤는 붙잡기 고르기(chooseMeasureSnap)가 다듬은 점으로 따진다
 */
export function refineOpen(
  cands: Iterable<OpenSnapCandidate>,
  first: V3 | null,
  ray: { origin: V3; dir: V3 },
  refine: (c: SnapRefineInput) => unknown,
  memo: RefineMemo,
  budget: { calls: number },
): SnapCandidate[] {
  const out: SnapCandidate[] = [];
  for (const c of cands) {
    const key = openRefineKey({ kind: c.kind, point: c.p, segment: c.seg, other: c.other, first, open: true });
    let q = memo.get(key);
    if (q === undefined) {
      if (budget.calls <= 0) continue;
      budget.calls--;
      const input: SnapRefineInput = {
        kind: c.kind,
        point: [c.p[0], c.p[1], c.p[2]],
        segment: copySegment(c.seg),
        first: first ? [first[0], first[1], first[2]] : null,
        ray: { origin: [ray.origin[0], ray.origin[1], ray.origin[2]], dir: [ray.dir[0], ray.dir[1], ray.dir[2]] },
        open: true,
      };
      if (c.other) input.other = copySegment(c.other);
      q = finitePoint(refine(input));
      memo.set(key, q);
    }
    if (!q || footAtEnd(c, q) || (c.keep && !c.keep(q))) continue;
    if (out.some((o) => o.kind === c.kind && dist3(o.p, q) <= c.tol)) continue;
    const s: SnapCandidate = { p: [q[0], q[1], q[2]], kind: c.kind, id: c.id, seg: c.seg, refined: true, core: c.p };
    if (c.other) s.other = c.other;
    if (c.edge) s.edge = c.edge;
    out.push(s);
  }
  return out;
}

const dist3 = (a: readonly number[], b: readonly number[]): number => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);

/**
 * 붙잡기 한도 값 고르기(0.10.0, setMeasureSnapLimit·setMeasureSnap({ limit })): 수(NaN 아님, +Infinity 아님)면 그대로, 아니면 null(한도 없음).
 * −Infinity는 차례 값이 있는 점을 모두 뺀다
 */
export function snapLimit(n: unknown): number | null {
  return typeof n === 'number' && !Number.isNaN(n) && n !== Infinity ? n : null;
}

/** 차례 값 order인 점이 한도 limit 안인지(차례가 없거나 한도가 없으면 늘 안) */
export function withinSnapLimit(order: number | undefined, limit: number | null): boolean {
  return limit === null || typeof order !== 'number' || Number.isNaN(order) || order < limit;
}

/**
 * 같은 고르기인지(0.10.0 — pointsFor 결과를 다시 쓸 때): 종류·묶음 id·번호(index·raw)·고른 점·법선·잘린 면이 모두 같으면 true.
 * 커서가 움직이면 고른 점이 달라지므로, 앱 점이 고른 점에 따라 달라도(가장 가까운 요소 찾기 등) 다시 쓴 결과가 부른 결과와 같다
 */
export function samePick(a: Pick3d, b: Pick3d): boolean {
  if (a.kind !== b.kind || a.id !== b.id || a.index !== b.index || a.raw !== b.raw || !!a.section !== !!b.section) return false;
  const p = a.point, q = b.point;
  if (p[0] !== q[0] || p[1] !== q[1] || p[2] !== q[2]) return false;
  const n = a.normal, m = b.normal;
  if (!n || !m) return !n && !m;
  return n[0] === m[0] && n[1] === m[1] && n[2] === m[2];
}

/**
 * 같은 첫 점인지(0.38.0 — pointsForFirst의 pointsFor 기억 열쇠): 둘 다 없거나 세 좌표가 모두 같으면 true.
 * 좌표 값으로 견준다(같은 자리를 다시 찍어 배열 객체가 달라도 같은 첫 점 — 앱 점은 첫 점으로 정해지므로 다시 쓴 결과가 부른 결과와 같다)
 */
export function sameFirst(a: readonly number[] | null, b: readonly number[] | null): boolean {
  if (!a || !b) return !a && !b;
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}

/**
 * 찍은 측정 점의 붙잡기: 종류(붙잡지 않았으면 null)와 축 붙잡기('axis')면 그 축,
 * 0.10.0부터 방향 추론(축·나란함·수직)이면 첫 점을 지나는 그 선의 단위 방향과 잠갔는지
 */
export interface MeasurePointSnap {
  kind: SnapKind | null;
  axis?: SnapAxis;
  direction?: V3;
  locked?: boolean;
  /** 0.14.0: 앱이 다듬은 점(MeasureSnapOptions.refine)이면 true — 측정 결과에는 싣지 않는다(measurePoints·measureHoverSnap에만) */
  refined?: boolean;
  /** 0.16.0: 그 점이 놓인 선분(snapSegmentsOf)과 교차점의 둘째 선분 — 측정 결과에는 싣지 않는다(measurePoints·measureHoverSnap에만) */
  segment?: SnapSegment;
  other?: SnapSegment;
  /** 0.16.0: 끌어온 축(inference.track)으로 찍은 점이면 그 축을 끌어온 점 — 측정 결과에는 싣지 않는다 */
  trackFrom?: V3;
  /** 0.17.0: 끌어온 축끼리의 교차로 찍은 점이면 둘째 끌어온 축 — 측정 결과에는 싣지 않는다 */
  trackOther?: { from: V3; axis: SnapAxis };
  /** 0.18.0: 축과 면의 교차로 찍은 점이면 그 면 — 측정 결과에는 싣지 않는다 */
  face?: SnapFace;
  /** 0.30.0: 두 끌어온 점의 안내 선끼리 만나는 점으로 찍었으면 둘째 끌어온 점의 선(점·종류·단위 방향) — 측정 결과에는 싣지 않는다 */
  trackGuide?: { from: V3; kind: 'parallel' | 'perpendicular'; dir: V3 };
  /** 0.115.0: 첫 점에서 기준 선분에 수직인 방향 위 점(inference.perpendicularDirs — 수직 발이 아니다)으로 찍었으면 true — 측정 결과에는 싣지 않는다 */
  perpendicularDir?: true;
}

/**
 * 두 점 측정 결과(Viewer3d.measurement·onMeasure). snaps를 주면(붙잡기 선택을 켰을 때 — 찍은 점마다, 모르는 점은 undefined) snapA·snapB를 싣고,
 * 0.9.1부터 축 붙잡기('axis')인 점은 그 축을 axisA·axisB로 싣는다(다른 종류면 그 필드가 없다). snaps가 없으면 0.7.2 꼴(a·b·거리·dx dy dz).
 * 0.10.0: 방향 추론으로 찍은 점은 directionA·directionB(단위 방향 — 복사본), 잠금(Shift·setMeasureInferenceLock)으로 찍은 점은 lockedA·lockedB = true
 */
export function measureResult(a: V3, b: V3, snaps?: readonly [MeasurePointSnap | undefined, MeasurePointSnap | undefined] | null): MeasureResult {
  const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
  const r: MeasureResult = { a, b, distance: Math.hypot(dx, dy, dz), dx, dy, dz };
  if (snaps) {
    const [sa, sb] = snaps;
    r.snapA = sa?.kind ?? null;
    r.snapB = sb?.kind ?? null;
    if (sa?.kind === 'axis' && sa.axis) r.axisA = sa.axis;
    if (sb?.kind === 'axis' && sb.axis) r.axisB = sb.axis;
    if (sa?.direction) r.directionA = [...sa.direction] as V3;
    if (sb?.direction) r.directionB = [...sb.direction] as V3;
    if (sa?.locked) r.lockedA = true;
    if (sb?.locked) r.lockedB = true;
  }
  return r;
}
