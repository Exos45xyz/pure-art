import { Vector3 } from 'three';

// The glass the smoke lives in, in one place: its corners and lines (cube.js, main.js) and its walls as
// shader code (simulation.js, smoke.js). Everything else asks "how far from the glass?", so a new shape
// is a new entry here.
//
// The triangle is a regular tetrahedron standing on one face: one point at the top, and all four faces
// equilateral triangles. The axis the camera turns around runs through that point. The solid sits a
// little low on it (DROP), so it looks level in the frame, with every corner still inside the sphere the
// lamp's maps cover. One face looks at the camera in the front view, seen dead on (frontTilt).
// The polygon is a regular icosahedron standing on one point, with one at the top: twenty equilateral
// triangles, a band of ten between two caps of five. It holds about the cube's volume. One of the band's
// faces looks at the camera in the front view, where the outline is an exact regular hexagon.
// The sphere has no corners or edges: its lines are three great circles and the rim it shows the camera.
const S = Math.sqrt(3) / 2;
const RHO = 1.6; // from the tetrahedron's own middle to each corner
const DROP = 0.33; // how far that middle sits below the turn's
const K = (2 * Math.SQRT2) / 3; // a floor corner's distance from the axis, over RHO
const WIDE = RHO * K; // the floor's corners from the axis
const POINT = RHO - DROP; // the point's height
const FLOOR = RHO / 3 + DROP; // how far below the turn's middle the floor is
const SIDE = POINT / 3; // from the turn's middle to each sloping side
const SMALLER = 0.5; // the moving centres stay this far in, so they never leave the tetrahedron
const FAR = 1.47; // from the polygon's middle to each corner
const RING_Y = FAR / Math.sqrt(5); // how far above and below the middle its two rings of five are
const RADIUS = 1.25; // the sphere's; about the cube's volume, so the smoke fills it the same
const RING = 128; // segments in a circle: at any size on screen, too short to show as straight
export const MOST_SIDES = 10; // of any glass's outline on screen: the polygon's, seen from above

const face = (x, y, z, distance) => {
  const normal = new Vector3(x, y, z);
  return { normal, at: normal.clone().multiplyScalar(distance) };
};

function cube() {
  const corners = [-1, 1].flatMap((x) => [-1, 1].flatMap((y) => [-1, 1].map((z) => new Vector3(x, y, z))));
  const edges = [];
  // An edge runs along one axis; its two neighbouring faces face along the other two.
  for (let axis = 0; axis < 3; axis++) {
    const [u, v] = [0, 1, 2].filter((i) => i !== axis);
    for (const su of [-1, 1]) {
      for (const sv of [-1, 1]) {
        const a = [0, 0, 0];
        const b = [0, 0, 0];
        a[axis] = -1; b[axis] = 1;
        a[u] = b[u] = su;
        a[v] = b[v] = sv;
        const onU = [0, 0, 0];
        const onV = [0, 0, 0];
        onU[u] = su;
        onV[v] = sv;
        edges.push({ a, b, faces: [face(...onU, 1), face(...onV, 1)] });
      }
    }
  }
  return { corners, edges, rings: [], symmetry: Math.PI / 2 };
}

// The point, and the floor's corners: one at the back, two at the front.
const POINT_AT = [0, POINT, 0];
const FLOOR_AT = [[0, -FLOOR, -WIDE], [S * WIDE, -FLOOR, WIDE / 2], [-S * WIDE, -FLOOR, WIDE / 2]];
// Each sloping side, by the floor corner it faces away from.
const SIDES = FLOOR_AT.map(([x, , z]) => [-x / RHO, 1 / 3, -z / RHO]);

function triangle() {
  const sides = SIDES.map(([x, y, z]) => face(x, y, z, SIDE));
  const under = face(0, -1, 0, FLOOR);
  const edges = [];
  FLOOR_AT.forEach((corner, i) => {
    const [next, last] = [(i + 1) % 3, (i + 2) % 3];
    edges.push({ a: corner, b: FLOOR_AT[next], faces: [sides[last], under] });
    edges.push({ a: corner, b: POINT_AT, faces: [sides[next], sides[last]] });
  });
  const corners = [POINT_AT, ...FLOOR_AT].map(([x, y, z]) => new Vector3(x, y, z));
  // Turned a third, it lands back on itself. Its front face leans back by asin(1/3): the front view
  // rises that much to look straight at it, where it is an exact equilateral triangle. heart: its own middle.
  return { corners, edges, rings: [], symmetry: (2 * Math.PI) / 3, frontTilt: Math.asin(1 / 3), heart: -DROP };
}

// The polygon's corners: the top, a ring, the next ring half a step round from it, the bottom.
const ringOf = (y, step) => Array.from({ length: 5 }, (_, i) => {
  const angle = ((i + step) * Math.PI * 2) / 5;
  return [2 * RING_Y * Math.sin(angle), y, 2 * RING_Y * Math.cos(angle)];
});
const POLYGON_AT = [[0, FAR, 0], ...ringOf(RING_Y, 0), ...ringOf(-RING_Y, 0.5), [0, -FAR, 0]];
// Its faces, by corner: a slice of the top cap, the band's two, a slice of the bottom cap, five times over.
const POLYGON_FACES = Array.from({ length: 5 }, (_, i) => {
  const next = (i + 1) % 5;
  return [[0, 1 + i, 1 + next], [1 + i, 1 + next, 6 + i], [1 + next, 6 + i, 6 + next], [11, 6 + i, 6 + next]];
}).flat();
const FRONT_FACE = 18; // the band's face under the corner at the front
const middleOf = (corners) => corners.reduce((sum, i) => sum.add(new Vector3(...POLYGON_AT[i])), new Vector3()).divideScalar(3);
const INNER = middleOf(POLYGON_FACES[0]).length(); // from the polygon's middle to each face
const WALLS = POLYGON_FACES.map((corners) => middleOf(corners).normalize());

function polygon() {
  const walls = WALLS.map(({ x, y, z }) => face(x, y, z, INNER));
  // Each edge is met twice, once from each of the two faces that share it.
  const edges = new Map();
  POLYGON_FACES.forEach((corners, wall) => corners.forEach((a, i) => {
    const b = corners[(i + 1) % 3];
    const key = Math.min(a, b) * 12 + Math.max(a, b);
    const faces = [...(edges.get(key)?.faces ?? []), walls[wall]];
    edges.set(key, { a: POLYGON_AT[a], b: POLYGON_AT[b], faces });
  }));
  const corners = POLYGON_AT.map(([x, y, z]) => new Vector3(x, y, z));
  // Turned a fifth, it lands back on itself. Its front face looks a little down: the front view drops
  // that much to look straight at it.
  return { corners, edges: [...edges.values()], rings: [], symmetry: (2 * Math.PI) / 5, frontTilt: Math.asin(WALLS[FRONT_FACE].y) };
}

function sphere() {
  const circle = (place) => Array.from({ length: RING }, (_, i) => {
    const angle = (i / RING) * Math.PI * 2;
    return place(Math.cos(angle), Math.sin(angle));
  });
  const rings = [
    circle((c, s) => [c * RADIUS, s * RADIUS, 0]),
    circle((c, s) => [0, c * RADIUS, s * RADIUS]),
    circle((c, s) => [c * RADIUS, 0, s * RADIUS]),
  ];
  return { corners: [], edges: [], rings, rim: circle((c, s) => [c, s, 0]), radius: RADIUS, symmetry: Math.PI / 2 };
}

export const glasses = { cube: cube(), triangle: triangle(), polygon: polygon(), sphere: sphere() };

// For the uShape uniform: 0 the cube, 1 the triangle, 2 the polygon, 3 the sphere.
export const shapeIndex = (name) => Object.keys(glasses).indexOf(name);

const toCamera = new Vector3();
// The circle a sphere shows this camera: its middle (into centre) and returns its radius. A lens sees a
// little less than half the sphere, so that circle is a little smaller and nearer the camera.
export function rimOf(radius, camera, centre) {
  if (camera.isOrthographicCamera) {
    centre.set(0, 0, 0);
    return radius;
  }
  const distance = toCamera.copy(camera.position).length();
  centre.copy(toCamera).multiplyScalar((radius * radius) / (distance * distance));
  return radius * Math.sqrt(1 - (radius * radius) / (distance * distance));
}

const f = (n) => n.toFixed(6);
const v3 = ([x, y, z]) => `vec3(${f(x)}, ${f(y)}, ${f(z)})`;
const sides = SIDES.map(v3);
const walls = WALLS.map(v3);

export const glassGlsl = /* glsl */ `
uniform float uShape;
vec4 closerWall(vec4 best, vec3 p, vec3 n, float h) {
  float gap = h - dot(n, p);
  return gap < best.w ? vec4(n, gap) : best;
}
// The nearest wall: which way it faces (out of the glass), and how far inside it p is (negative outside).
vec4 nearestWall(vec3 p) {
  if (uShape < 0.5) {
    vec3 gaps = 1.0 - abs(p);
    float d = min(gaps.x, min(gaps.y, gaps.z));
    vec3 n = gaps.x <= gaps.y && gaps.x <= gaps.z ? vec3(sign(p.x), 0.0, 0.0)
           : gaps.y <= gaps.z ? vec3(0.0, sign(p.y), 0.0) : vec3(0.0, 0.0, sign(p.z));
    return vec4(n, d);
  }
  if (uShape > 2.5) {
    float len = length(p);
    return vec4(len > 1e-4 ? p / len : vec3(0.0, 1.0, 0.0), ${f(RADIUS)} - len);
  }
  if (uShape > 1.5) {
    vec4 best = vec4(0.0, 1.0, 0.0, 1e3);
${walls.map((n) => `    best = closerWall(best, p, ${n}, ${f(INNER)});`).join('\n')}
    return best;
  }
  vec4 best = vec4(0.0, -1.0, 0.0, ${f(FLOOR)} + p.y);
${sides.map((n) => `  best = closerWall(best, p, ${n}, ${f(SIDE)});`).join('\n')}
  return best;
}
// How far out p is: below 1 inside the glass, 1 on it, above 1 outside.
float reachOf(vec3 p) {
  return uShape < 0.5 ? max(abs(p.x), max(abs(p.y), abs(p.z))) : 1.0 - nearestWall(p).w;
}
vec3 offWall(vec3 p, vec3 n, float h, float margin, float push) {
  float over = dot(p, n) - (h - margin);
  return over > 0.0 ? p - n * over * push : p;
}
// The walls that aren't the cube's hand back what passed them: push 2 mirrors it off the wall, push 1
// rests it there.
vec3 offWalls(vec3 p, float margin, float push) {
  if (uShape > 2.5) {
    float len = length(p);
    float over = len - (${f(RADIUS)} - margin);
    return over > 0.0 ? p - p / len * over * push : p;
  }
  if (uShape > 1.5) {
${walls.map((n) => `    p = offWall(p, ${n}, ${f(INNER)}, margin, push);`).join('\n')}
    return p;
  }
  p = offWall(p, vec3(0.0, -1.0, 0.0), ${f(FLOOR)}, margin, push);
${sides.map((n) => `  p = offWall(p, ${n}, ${f(SIDE)}, margin, push);`).join('\n')}
  return p;
}
// A point evenly anywhere in the triangle or the sphere, or the ball inside the polygon, from three
// random numbers.
vec3 anywhereInGlass(vec3 h) {
  if (uShape > 1.5) {
    float y = h.y * 2.0 - 1.0;
    float around = h.z * 6.2831853;
    float across = sqrt(1.0 - y * y);
    float size = uShape > 2.5 ? ${f(RADIUS * 0.95)} : ${f(INNER * 0.95)};
    return vec3(across * cos(around), y, across * sin(around)) * pow(h.x, 1.0 / 3.0) * size;
  }
  // Fold the cube of random numbers into a tetrahedron (Rocchini & Cignoni 2000): evenly, with no waste.
  float s = h.x, t = h.y, u = h.z;
  if (s + t > 1.0) { s = 1.0 - s; t = 1.0 - t; }
  if (t + u > 1.0) { float k = u; u = 1.0 - s - t; t = 1.0 - k; }
  else if (s + t + u > 1.0) { float k = u; u = s + t + u - 1.0; s = 1.0 - t - k; }
  vec3 q = (1.0 - s - t - u) * ${v3(POINT_AT)} + s * ${v3(FLOOR_AT[0])} + t * ${v3(FLOOR_AT[1])} + u * ${v3(FLOOR_AT[2])};
  vec3 middle = vec3(0.0, ${f(-DROP)}, 0.0);
  return middle + (q - middle) * 0.95;
}
// A moving centre's path, drawn in so it stays inside the glass.
vec3 insideGlass(vec3 c) {
  return uShape > 0.5 && uShape < 1.5 ? c * ${f(SMALLER)} + vec3(0.0, ${f(-DROP)}, 0.0) : c;
}
// Where a plume starts: just above the floor.
float floorOfGlass() {
  return uShape < 0.5 ? -0.9 : uShape < 1.5 ? ${f(0.1 - FLOOR)} : uShape < 2.5 ? ${f(0.25 - FAR)} : ${f(0.15 - RADIUS)};
}
`;
