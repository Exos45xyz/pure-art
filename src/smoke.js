import {
  BufferAttribute,
  DataTexture,
  BufferGeometry,
  CustomBlending,
  GLSL3,
  HalfFloatType,
  LinearFilter,
  Matrix4,
  Mesh,
  OneFactor,
  OneMinusSrcAlphaFactor,
  OrthographicCamera,
  PerspectiveCamera,
  Vector2,
  Vector3,
  Vector4,
  PlaneGeometry,
  Points,
  Scene,
  ShaderMaterial,
  WebGLRenderTarget,
  ZeroFactor,
} from 'three';
import { MOST_SIDES, glassGlsl } from './glass.js';
import { halfCone, lightPlace, radiusOf } from './light.js';
import { MOST_LIGHTS, timeScale } from './settings.js';

// How the grains are drawn: each one is a soft dot of smoke lit by one studio lamp, a point light up
// and to the left of the camera, in front of the cube. The light is physical: it falls off with the
// square of the distance, the smoke between a grain and the lamp shades it, and the smoke between a
// grain and the camera hides it. Both come from opacity maps (Kim & Neumann 2001): the smoke's density
// seen from an eye (the lamp, or the camera), in 16 slices across the cube's bounding sphere, each
// summed with every slice in front of it.
//
// Your own lights can join the lamp (light.js), anywhere in the scene, inside the smoke too. They follow
// Blender's: a point or a spot gives its power all round and falls off with the square of the distance, a
// light's size softens its shadows and its hottest spot but not how far it carries, a spot's cone has
// Blender's soft edge, and a sun is the same everywhere. Each grain takes their light through the smoke in
// the way and scatters it as smoke does, a little more of it straight on: a light behind the smoke rims it.
// An eye can't see all around itself, so their shadows come another way: the smoke's density seen from the
// camera is a small volume already, and for each cell of it a pass walks straight lines to each light and
// adds up the smoke on the way. One texel holds what is left of all four lights, so a grain reads one cell.

// The opacity maps' grid: how many cells across a slice, and the slices laid out in columns and rows.
// soft is version 1's; fine has eight times the cells, so narrow folds keep their own shadow.
const GRIDS = {
  soft: { tile: 64, cols: 4, rows: 4, slices: 16 },
  fine: { tile: 128, cols: 8, rows: 4, slices: 32 },
};
const MOST_SLICES = 32;
// The cube's bounding sphere, a little generous: every corner is √3 ≈ 1.732 from the middle.
const REACH = 1.75;
// The lamp, seen from the camera: up and to the left, a little in front of the cube, 4.5 from its
// middle, like the reference clip's key light. It turns with the camera, like a studio light with the
// cube turning under it.
const LAMP = new Vector3(-0.7, 0.65, 0.35).normalize().multiplyScalar(4.5);
// The shadows slider sets how dense the smoke is. Light from the lamp is shaded by 1.6 times that
// density, so its shadows read clearly; the camera sees through 0.8 times it, so thick smoke hides
// what is behind it while thin veils stay see-through.
const LAMP_DENSITY = 1.6;
const SEEN_DENSITY = 0.8;
// How much more light the smoke sends straight on than back (Henyey & Greenstein's g; Blender's anisotropy).
const SCATTER = 0.22;
// The lights' strengths at full power (the slider squared): a point or a spot's at one unit away, a sun's
// anywhere. The lamp gives 1 at the glass's middle.
const POINT_POWER = 14;
const SUN_POWER = 4;
// Four lines to each light, from four corners of its size, and how many steps each takes.
const RAYS = 4;
const STEPS = 8;

// The opacity maps' shared GLSL: where a point falls in an eye's map, and how much smoke lies between
// it and that eye. lens = (tan of the half-angle that fits the sphere, or 0 for a flat lens; distance
// from the eye to the cube's middle).
export const opacityGlsl = /* glsl */ `
uniform vec4 uAtlas; // cells across a slice, columns, rows, slices
uniform sampler2D tLightMap;
uniform mat4 uLightEye;
uniform vec2 uLightLens;
uniform sampler2D tViewMap;
uniform mat4 uViewEye;
uniform vec2 uViewLens;
uniform vec3 uLamp;
uniform float uLampDist2;
uniform float uLampLevel;
uniform sampler2D tRigMap;
uniform float uRigLit;
uniform vec4 uRigAt[${MOST_LIGHTS}]; // where it is; w = how much of a sun it is
uniform vec3 uRigGlow[${MOST_LIGHTS}]; // its colour and power, 0 while it is off
uniform vec4 uRigAim[${MOST_LIGHTS}]; // the way it looks; w = how much of a spot it is
uniform vec3 uRigShape[${MOST_LIGHTS}]; // the cosine at its cone's edge, how soft that edge is, its size squared
uniform vec3 uToCamera;
uniform float uShadow;
vec3 mapCoord(vec3 p, mat4 eye, vec2 lens) {
  vec3 e = (eye * vec4(p, 1.0)).xyz;
  float depth = -e.z;
  vec2 uv = (lens.x > 0.0 ? e.xy / (max(depth, 0.1) * lens.x) : e.xy / ${REACH.toFixed(3)}) * 0.5 + 0.5;
  return vec3(uv, (depth - lens.y + ${REACH.toFixed(3)}) / ${(2 * REACH).toFixed(3)} * uAtlas.w);
}
vec2 sliceUv(float slice, vec2 local) {
  return (vec2(mod(slice, uAtlas.y), floor(slice / uAtlas.y)) + local) / uAtlas.yz;
}
float smokeBetween(sampler2D map, mat4 eye, vec2 lens, vec3 p) {
  vec3 m = mapCoord(p, eye, lens);
  vec2 local = clamp(m.xy, 0.5 / uAtlas.x, 1.0 - 0.5 / uAtlas.x);
  float s = clamp(m.z - 0.5, 0.0, uAtlas.w - 1.0);
  float s0 = floor(s);
  float s1 = min(s0 + 1.0, uAtlas.w - 1.0);
  return mix(texture2D(map, sliceUv(s0, local)).r, texture2D(map, sliceUv(s1, local)).r, s - s0);
}
// How much light a surface facing n takes from the way l: a lit side, a soft terminator and a shadow side.
// The bright side gains about what the dark side loses, so relief shapes the picture without dimming it.
float facing(vec3 n, vec3 l, float relief) {
  return mix(1.0, 0.1 + 1.55 * smoothstep(-0.45, 1.0, dot(n, l)), relief);
}
// The lamp's light at p: 1 at the cube's middle with no smoke in the way.
float lampLight(vec3 p) {
  vec3 toLamp = uLamp - p;
  return uLampDist2 / dot(toLamp, toLamp) * exp(-smokeBetween(tLightMap, uLightEye, uLightLens, p) * uShadow * ${LAMP_DENSITY.toFixed(2)});
}
// Your lights at p, with a twentieth of each bounced into its own shadow, as the lamp has. scatter: how much more the smoke sends straight on (0 for the glass's lines).
// n and relief: the way the smoke's surface faces there, and how much the light reads it (0: not at all).
vec3 rigLight(vec3 p, float scatter, vec3 n, float relief) {
  if (uRigLit < 0.5) return vec3(0.0);
  vec3 m = mapCoord(p, uViewEye, uViewLens);
  vec2 local = clamp(m.xy, 0.5 / uAtlas.x, 1.0 - 0.5 / uAtlas.x);
  float s = clamp(m.z - 0.5, 0.0, uAtlas.w - 1.0);
  float s0 = floor(s);
  vec4 clear = mix(texture2D(tRigMap, sliceUv(s0, local)), texture2D(tRigMap, sliceUv(min(s0 + 1.0, uAtlas.w - 1.0), local)), s - s0);
  vec3 sum = vec3(0.0);
  for (int i = 0; i < ${MOST_LIGHTS}; i++) {
    if (dot(uRigGlow[i], vec3(1.0)) <= 0.0) continue;
    float sun = uRigAt[i].w;
    vec3 way = uRigAt[i].xyz - p;
    float far2 = dot(way, way);
    vec3 dir = normalize(mix(way / sqrt(max(far2, 1e-6)), normalize(uRigAt[i].xyz + vec3(0.0, 0.0, 1e-4)), sun));
    float fall = mix(${POINT_POWER.toFixed(1)} / (far2 + uRigShape[i].z), ${SUN_POWER.toFixed(1)}, sun);
    // Blender's spot: full inside the cone, easing out over its soft edge.
    float cone = smoothstep(0.0, 1.0, (dot(-dir, uRigAim[i].xyz) - uRigShape[i].x) / uRigShape[i].y);
    float g = scatter;
    float phase = (1.0 - g * g) / pow(1.0 + g * g - 2.0 * g * dot(-dir, uToCamera), 1.5);
    sum += uRigGlow[i] * (fall * mix(1.0, cone, uRigAim[i].w) * phase * (0.05 + 0.95 * clear[i]) * facing(n, dir, relief));
  }
  return sum;
}
// How much of p the camera still sees through the smoke in front of it.
float seenThrough(vec3 p) {
  return exp(-smokeBetween(tViewMap, uViewEye, uViewLens, p) * uShadow * ${SEEN_DENSITY.toFixed(2)});
}
`;

// The lamp and the two maps. The cube's edges read the same uniforms, so they are lit and hidden by
// the same smoke. type: FloatType where the GPU can blend into it; with millions of faint grains, half
// floats lose the small additions once a cell is dense.
export function createLighting(type = HalfFloatType) {
  let grid = GRIDS.soft;
  const target = () => new WebGLRenderTarget(grid.tile * grid.cols, grid.tile * grid.rows, {
    type, depthBuffer: false, minFilter: LinearFilter, magFilter: LinearFilter,
  });
  const maps = {
    light: { density: target(), sum: target(), eye: new Matrix4(), lens: new Vector2() },
    view: { density: target(), sum: target(), eye: new Matrix4(), lens: new Vector2() },
  };
  // The smoke's form, read from the camera's volume: which way its surface faces (rgb) and how thick it is (a).
  const form = { smooth: target(), out: target() };
  const uniforms = {
    uAtlas: { value: new Vector4(grid.tile, grid.cols, grid.rows, grid.slices) },
    tForm: { value: form.out.texture },
    tLightMap: { value: maps.light.sum.texture },
    uLightEye: { value: maps.light.eye },
    uLightLens: { value: maps.light.lens },
    tViewMap: { value: maps.view.sum.texture },
    uViewEye: { value: maps.view.eye },
    uViewLens: { value: maps.view.lens },
    uLamp: { value: new Vector3() },
    uLampDist2: { value: LAMP.lengthSq() },
    uLampLevel: { value: 1 },
    tRigMap: { value: null },
    uRigLit: { value: 0 },
    uRigAt: { value: Array.from({ length: MOST_LIGHTS }, () => new Vector4()) },
    uRigGlow: { value: Array.from({ length: MOST_LIGHTS }, () => new Vector3()) },
    uRigAim: { value: Array.from({ length: MOST_LIGHTS }, () => new Vector4()) },
    uRigShape: { value: Array.from({ length: MOST_LIGHTS }, () => new Vector3(0, 1, 1)) },
    uToCamera: { value: new Vector3() },
    uShadow: { value: 1 },
    // Which glass the grains are in (glass.js): 0 the cube, 1 the triangle, 2 the sphere.
    uShape: { value: 0 },
  };
  // What is left of each of your lights in each cell, half floats: a share, so never large.
  const rigMap = new WebGLRenderTarget(grid.tile * grid.cols, grid.tile * grid.rows, { type: HalfFloatType, depthBuffer: false, minFilter: LinearFilter, magFilter: LinearFilter });
  uniforms.tRigMap.value = rigMap.texture;
  // The same lights in the camera's own space, for the pass that fills it; w = the light's size.
  const rigEye = Array.from({ length: MOST_LIGHTS }, () => new Vector4());
  const at = new Vector3();
  const aim = new Vector3();
  const lampCamera = new PerspectiveCamera();
  // The camera's map always looks at the middle of the glass, even when the camera itself looks past it (macro).
  const mapCamera = new PerspectiveCamera();
  // An eye's lens fits the bounding sphere: a cone just wide enough, or the flat lens's square.
  const fit = (lens, distance, perspective) => lens.set(perspective ? Math.tan(Math.asin(Math.min(REACH / distance, 0.99))) : 0, distance);
  return {
    maps,
    uniforms,
    rigMap,
    rigEye,
    form,
    get grid() { return grid; },
    // How fine the shadows are: soft (version 1's) or fine.
    setDetail(name) {
      const next = GRIDS[name] ?? GRIDS.soft;
      if (next === grid) return;
      grid = next;
      uniforms.uAtlas.value.set(grid.tile, grid.cols, grid.rows, grid.slices);
      for (const t of [maps.light.density, maps.light.sum, maps.view.density, maps.view.sum, form.smooth, form.out, rigMap]) t.setSize(grid.tile * grid.cols, grid.tile * grid.rows);
    },
    // A light at the heart of the glass, for the moment a page opens (main.js): its level, 0 almost always.
    flash: { level: 0, at: new Vector3(), tint: [1, 1, 1] },
    get rigLit() { return uniforms.uRigLit.value > 0.5; },
    // camera: the view's camera, already placed for this frame. live: the eased controls. slots: your lights,
    // eased (light.js).
    update(camera, live, slots) {
      camera.updateMatrixWorld();
      uniforms.uLamp.value.copy(LAMP).applyQuaternion(camera.quaternion);
      lampCamera.position.copy(uniforms.uLamp.value);
      lampCamera.up.copy(camera.up);
      lampCamera.lookAt(0, 0, 0);
      lampCamera.updateMatrixWorld();
      maps.light.eye.copy(lampCamera.matrixWorldInverse);
      fit(maps.light.lens, LAMP.length(), true);
      mapCamera.position.copy(camera.position);
      mapCamera.up.copy(camera.up);
      mapCamera.lookAt(0, 0, 0);
      mapCamera.updateMatrixWorld();
      maps.view.eye.copy(mapCamera.matrixWorldInverse);
      fit(maps.view.lens, camera.position.length(), camera.isPerspectiveCamera);
      uniforms.uShadow.value = live.shadows * 2.4;
      uniforms.uLampLevel.value = live.lamp;
      camera.getWorldDirection(uniforms.uToCamera.value).negate();
      let lit = 0;
      slots.forEach((slot, i) => {
        const level = slot.level > 0.002 ? slot.level * slot.power ** 2 : 0;
        uniforms.uRigGlow.value[i].fromArray(slot.rgb).multiplyScalar(level);
        if (!level) return;
        lit = 1;
        lightPlace(slot, camera, at);
        const radius = radiusOf(slot.soft);
        uniforms.uRigAt.value[i].set(at.x, at.y, at.z, slot.sun);
        lightPlace(slot, camera, aim, true).sub(at);
        if (aim.lengthSq() < 1e-6) aim.copy(at).negate();
        aim.normalize();
        uniforms.uRigAim.value[i].set(aim.x, aim.y, aim.z, slot.spot);
        const edge = Math.cos(halfCone(slot.cone));
        uniforms.uRigShape.value[i].set(edge, Math.max((1 - edge) * (0.08 + 0.92 * slot.soft), 1e-3), radius * radius);
        // A sun shines from far off in its direction; its size is how wide it looks from here.
        const push = 1 + slot.sun * (8 / Math.max(at.length(), 1e-3) - 1);
        at.multiplyScalar(push).applyMatrix4(mapCamera.matrixWorldInverse);
        rigEye[i].set(at.x, at.y, at.z, radius * (1 + slot.sun * 1.5));
      });
      if (this.flash.level > 0.001) {
        lit = 1;
        const i = MOST_LIGHTS - 1;
        const { level, at: heart, tint } = this.flash;
        uniforms.uRigGlow.value[i].fromArray(tint).multiplyScalar(level);
        uniforms.uRigAt.value[i].set(heart.x, heart.y, heart.z, 0);
        uniforms.uRigAim.value[i].set(0, 0, -1, 0);
        uniforms.uRigShape.value[i].set(0, 1, 0.05);
        at.copy(heart).applyMatrix4(mapCamera.matrixWorldInverse);
        rigEye[i].set(at.x, at.y, at.z, 0.12);
      }
      uniforms.uRigLit.value = lit;
    },
    dispose() {
      for (const m of Object.values(maps)) {
        m.density.dispose();
        m.sum.dispose();
      }
      rigMap.dispose();
      form.smooth.dispose();
      form.out.dispose();
    },
  };
}


const white = new DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
white.needsUpdate = true;

const fade = /* glsl */ `
// Fade in slowly, so a newborn cloud is already spreading by the time it shows.
float lifeFade(float age) { return smoothstep(0.0, 0.25, age) * (1.0 - smoothstep(0.7, 1.0, age)); }
`;

function grainGeometry(size) {
  // Each point only carries where its grain lives in the simulation textures.
  const refs = new Float32Array(size * size * 3);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 3;
      refs[i] = (x + 0.5) / size;
      refs[i + 1] = (y + 0.5) / size;
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(refs, 3));
  return geometry;
}

const additive = {
  transparent: true,
  depthTest: false,
  depthWrite: false,
  blending: CustomBlending,
  blendSrc: OneFactor,
  blendDst: OneFactor,
};

// lighting: from createLighting, shared with the cube's edges.
export function createSmoke(size, lighting, type = HalfFloatType) {
  const count = size * size;
  const geometry = grainGeometry(size);
  // Keep the look the same at any particle count: more grains, each a little fainter.
  const share = 262144 / count;

  // 1. Density seen from each eye: every grain lands in the slice at its depth, at its place in the
  // eye's view. Weighted so a cell holds the same smoke per unit of area whatever the eye.
  const splat = (map) => {
    const material = new ShaderMaterial({
      ...additive,
      uniforms: { ...lighting.uniforms, tPosition: { value: null }, uWeight: { value: 0 }, uEye: { value: map.eye }, uLens: { value: map.lens } },
      vertexShader: /* glsl */ `
        uniform sampler2D tPosition;
        uniform float uWeight;
        uniform mat4 uEye;
        uniform vec2 uLens;
        varying float vWeight;
        ${fade}
        ${opacityGlsl}
        ${glassGlsl}
        void main() {
          vec4 pos = texture2D(tPosition, position.xy);
          vec3 p = pos.xyz;
          vec3 m = mapCoord(p, uEye, uLens);
          float inside = step(reachOf(p), 1.0);
          float onMap = step(0.0, m.x) * step(m.x, 1.0) * step(0.0, m.y) * step(m.y, 1.0);
          float slice = floor(clamp(m.z, 0.0, uAtlas.w - 0.001));
          vec2 atlas = sliceUv(slice, clamp(m.xy, 0.0, 0.999));
          gl_Position = vec4(atlas * 2.0 - 1.0, 0.0, 1.0);
          gl_PointSize = 1.0;
          vWeight = uWeight * lifeFade(pos.w) * inside * onMap;
        }`,
      fragmentShader: /* glsl */ `
        varying float vWeight;
        void main() { gl_FragColor = vec4(vWeight, 0.0, 0.0, 1.0); }`,
    });
    const scene = new Scene();
    const points = new Points(geometry, material);
    points.frustumCulled = false;
    scene.add(points);
    return { material, scene };
  };
  const splats = { light: splat(lighting.maps.light), view: splat(lighting.maps.view) };
  // The smoke's density scale: 0.03 per grain in a cell 2/64 of a unit across, kept per unit of area.
  const cellArea = (lens) => (2 * (lens.x > 0 ? lens.y * lens.x : REACH) / lighting.grid.tile) ** 2;
  const weight = (lens) => (0.03 * share * (2 / 64) ** 2) / cellArea(lens);

  // 2. How much smoke lies in front of each slice: the sum of every slice before it, softened a little.
  const sumMaterial = new ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    uniforms: { tDensity: { value: null }, uAtlas: lighting.uniforms.uAtlas },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D tDensity;
      uniform vec4 uAtlas;
      varying vec2 vUv;
      float tap(vec2 tile, vec2 local) {
        vec2 size = uAtlas.x * uAtlas.yz;
        vec2 lo = (tile * uAtlas.x + 0.5) / size;
        vec2 hi = (tile * uAtlas.x + uAtlas.x - 0.5) / size;
        vec2 uv = (tile + local) / uAtlas.yz;
        vec4 o = vec4(1.5 / size.x, 0.0, 1.5 / size.y, 0.0);
        return texture2D(tDensity, clamp(uv, lo, hi)).r * 0.4
          + texture2D(tDensity, clamp(uv + o.xy, lo, hi)).r * 0.15
          + texture2D(tDensity, clamp(uv - o.xy, lo, hi)).r * 0.15
          + texture2D(tDensity, clamp(uv + o.yz, lo, hi)).r * 0.15
          + texture2D(tDensity, clamp(uv - o.yz, lo, hi)).r * 0.15;
      }
      void main() {
        vec2 px = vUv * uAtlas.x * uAtlas.yz;
        vec2 tile = floor(px / uAtlas.x);
        vec2 local = (px - tile * uAtlas.x) / uAtlas.x;
        float slice = tile.x + tile.y * uAtlas.y;
        float sum = 0.0;
        for (int i = 0; i < ${MOST_SLICES}; i++) {
          float fi = float(i);
          if (fi > slice) break;
          sum += tap(vec2(mod(fi, uAtlas.y), floor(fi / uAtlas.y)), local) * (fi == slice ? 0.5 : 1.0);
        }
        gl_FragColor = vec4(sum, 0.0, 0.0, 1.0);
      }`,
  });
  const sumScene = new Scene();
  const sumQuad = new Mesh(new PlaneGeometry(2, 2), sumMaterial);
  sumQuad.frustumCulled = false;
  sumScene.add(sumQuad);
  const flatCamera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);

  // 3. What is left of each of your lights in each cell of the camera's volume, after the smoke between them:
  // lines from the cell to four corners of the light's size, walked inside the sphere the maps cover. In the
  // camera's own space, where the volume lives.
  const rigMaterial = new ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    uniforms: {
      tDensity: { value: lighting.maps.view.density.texture },
      uViewLens: lighting.uniforms.uViewLens,
      uRigGlow: lighting.uniforms.uRigGlow,
      uShadow: lighting.uniforms.uShadow,
      uAtlas: lighting.uniforms.uAtlas,
      uRigEye: { value: lighting.rigEye },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D tDensity;
      uniform vec2 uViewLens;
      uniform vec4 uAtlas;
      uniform vec3 uRigGlow[${MOST_LIGHTS}];
      uniform vec4 uRigEye[${MOST_LIGHTS}];
      uniform float uShadow;
      varying vec2 vUv;
      const float R = ${REACH.toFixed(3)};
      float tap(float slice, vec2 local) {
        return texture2D(tDensity, (vec2(mod(slice, uAtlas.y), floor(slice / uAtlas.y)) + local) / uAtlas.yz).r;
      }
      // The smoke in a slice's thickness at e, between the two nearest slices.
      float smokeAt(vec3 e) {
        float depth = -e.z;
        vec2 uv = (uViewLens.x > 0.0 ? e.xy / (max(depth, 0.1) * uViewLens.x) : e.xy / R) * 0.5 + 0.5;
        vec2 local = clamp(uv, 0.5 / uAtlas.x, 1.0 - 0.5 / uAtlas.x);
        float s = clamp((depth - uViewLens.y + R) / (2.0 * R) * uAtlas.w - 0.5, 0.0, uAtlas.w - 1.0);
        float s0 = floor(s);
        return mix(tap(s0, local), tap(min(s0 + 1.0, uAtlas.w - 1.0), local), s - s0);
      }
      // All the smoke from e to a light at to, start: where in its step each line begins.
      float smokeTo(vec3 e, vec3 to, float start) {
        vec3 way = to - e;
        float far = length(way);
        vec3 dir = way / max(far, 1e-4);
        // Only the part of the line inside the sphere has smoke on it.
        vec3 o = e + vec3(0.0, 0.0, uViewLens.y);
        float b = dot(o, dir);
        float h = b * b - dot(o, o) + R * R;
        if (h <= 0.0) return 0.0;
        float from = max(0.0, -b - sqrt(h));
        float till = min(far, -b + sqrt(h));
        if (till <= from) return 0.0;
        float stride = (till - from) / ${STEPS}.0;
        float sum = 0.0;
        for (int i = 0; i < ${STEPS}; i++) sum += smokeAt(e + dir * (from + (float(i) + start) * stride));
        return sum * stride * uAtlas.w / (2.0 * R);
      }
      vec3 corner(int k) {
        return (k == 0 ? vec3(1.0, 1.0, 1.0) : k == 1 ? vec3(1.0, -1.0, -1.0) : k == 2 ? vec3(-1.0, 1.0, -1.0) : vec3(-1.0, -1.0, 1.0)) * 0.577;
      }
      void main() {
        vec2 px = vUv * uAtlas.x * uAtlas.yz;
        vec2 tile = floor(px / uAtlas.x);
        vec2 local = (px - tile * uAtlas.x) / uAtlas.x * 2.0 - 1.0;
        float depth = (tile.x + tile.y * uAtlas.y + 0.5) / uAtlas.w * 2.0 * R - R + uViewLens.y;
        vec3 e = vec3(local * (uViewLens.x > 0.0 ? max(depth, 0.1) * uViewLens.x : R), -depth);
        vec4 clear = vec4(1.0);
        for (int i = 0; i < ${MOST_LIGHTS}; i++) {
          if (dot(uRigGlow[i], vec3(1.0)) <= 0.0) continue;
          float left = 0.0;
          for (int k = 0; k < ${RAYS}; k++) {
            left += exp(-smokeTo(e, uRigEye[i].xyz + corner(k) * uRigEye[i].w, (float(k) + 0.5) / ${RAYS}.0) * uShadow * ${LAMP_DENSITY.toFixed(2)});
          }
          clear[i] = left / ${RAYS}.0;
        }
        gl_FragColor = clear;
      }`,
  });
  const rigScene = new Scene();
  const rigQuad = new Mesh(new PlaneGeometry(2, 2), rigMaterial);
  rigQuad.frustumCulled = false;
  rigScene.add(rigQuad);
  let rigWarm = 2;

  // 3b. The smoke's form. The camera's volume is softened, then its slope says which way the smoke's surface
  // faces at each cell, so a million grains are lit as one body. Steps are a 64th of the glass whatever the
  // grid, so the form stays the same and only the shadows get finer.
  const formMaterial = (body) => new ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    uniforms: { tDensity: { value: null }, uAtlas: lighting.uniforms.uAtlas, uViewLens: lighting.uniforms.uViewLens },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: /* glsl */ `
      uniform sampler2D tDensity;
      uniform vec4 uAtlas;
      uniform vec2 uViewLens;
      varying vec2 vUv;
      float at(vec2 local, float slice) {
        if (slice < 0.0 || slice > uAtlas.w - 1.0) return 0.0;
        vec2 l = clamp(local, 0.5 / uAtlas.x, 1.0 - 0.5 / uAtlas.x);
        return texture2D(tDensity, (vec2(mod(slice, uAtlas.y), floor(slice / uAtlas.y)) + l) / uAtlas.yz).r;
      }
      void main() {
        vec2 px = vUv * uAtlas.x * uAtlas.yz;
        vec2 tile = floor(px / uAtlas.x);
        vec2 local = (px - tile * uAtlas.x) / uAtlas.x;
        float slice = tile.x + tile.y * uAtlas.y;
        const float o = 1.25 / 64.0;
        float deep = uAtlas.w / 16.0;
        ${body}
      }`,
  });
  const smoothMaterial = formMaterial(/* glsl */ `
        float sum = 0.0;
        for (int k = -2; k <= 2; k++) {
          float z = slice + float(k) * deep * 0.5;
          float wz = k == 0 ? 0.36 : abs(k) == 1 ? 0.24 : 0.08;
          float layer = at(local, z) * 0.25;
          for (int i = 0; i < 4; i++) {
            vec2 side = i == 0 ? vec2(o, 0.0) : i == 1 ? vec2(-o, 0.0) : i == 2 ? vec2(0.0, o) : vec2(0.0, -o);
            layer += at(local + side, z) * 0.125 + at(local + vec2(side.x - side.y, side.x + side.y), z) * 0.0625;
          }
          sum += layer * wz;
        }
        gl_FragColor = vec4(sum * deep, 0.0, 0.0, 1.0);`);
  const slopeMaterial = formMaterial(/* glsl */ `
        float depth = (slice + 0.5) / uAtlas.w * ${(2 * REACH).toFixed(3)} - ${REACH.toFixed(3)} + uViewLens.y;
        float wide = 2.0 * (uViewLens.x > 0.0 ? max(depth, 0.1) * uViewLens.x : ${REACH.toFixed(3)});
        vec3 slope = vec3(
          (at(local + vec2(o, 0.0), slice) - at(local - vec2(o, 0.0), slice)) / (2.0 * o * wide),
          (at(local + vec2(0.0, o), slice) - at(local - vec2(0.0, o), slice)) / (2.0 * o * wide),
          // Deeper slices are further from the camera, which looks down -z.
          -(at(local, slice + deep) - at(local, slice - deep)) / (2.0 * ${((2 * REACH) / 16).toFixed(5)}));
        gl_FragColor = vec4(slope, at(local, slice));`);
  const smoothScene = new Scene().add(Object.assign(new Mesh(new PlaneGeometry(2, 2), smoothMaterial), { frustumCulled: false }));
  const slopeScene = new Scene().add(Object.assign(new Mesh(new PlaneGeometry(2, 2), slopeMaterial), { frustumCulled: false }));

  // 4. The grains themselves, accumulated as light in a float buffer.
  const material = new ShaderMaterial({
    ...additive,
    uniforms: {
      // Version 2's: each at 0 draws the grains exactly as version 1 did.
      uShutter: { value: 0 }, // seconds of the smoke's own movement a grain is smeared along
      uRelief: { value: 0 },
      uWide: { value: 18 }, // the lens's reach: how fast grains open away from the focus, and how far
      uWidest: { value: 28 },
      uBokeh: { value: 0 },
      uLampView: { value: LAMP.clone().normalize() },
      uDeepest: { value: 16 },
      uShade: { value: 0.03 }, // how far a grain's own shade strays from its region's
      ...lighting.uniforms,
      tPosition: { value: null },
      tVelocity: { value: null },
      tDye: { value: null },
      uSize: { value: 0.006 },
      uHeight: { value: 1000 },
      uAlpha: { value: 0.1 },
      uBlur: { value: 0 },
      uFocusDepth: { value: 11.5 },
      uOutline: { value: Array.from({ length: MOST_SIDES }, () => new Vector3(0, 0, 1)) },
      uOutlineSides: { value: 0 },
      uCircle: { value: new Vector3() },
      tColour: { value: white },
      uMap: { value: 1 },
      uColour: { value: 0 },
      uColourGain: { value: 1 },
      // The palette the grains are turning from, and how far the turn is (1 = done).
      tColourFrom: { value: white },
      uMapFrom: { value: 1 },
      uColourGainFrom: { value: 1 },
      uTurn: { value: 1 },
    },
    vertexShader: /* glsl */ `
      uniform sampler2D tPosition;
      uniform sampler2D tVelocity;
      uniform sampler2D tDye;
      uniform float uSize;
      uniform float uHeight;
      uniform float uAlpha;
      uniform float uBlur;
      uniform float uFocusDepth;
      uniform float uShutter;
      uniform float uRelief;
      uniform float uWide;
      uniform float uWidest;
      uniform float uBokeh;
      uniform float uDeepest;
      uniform float uShade;
      uniform sampler2D tForm;
      uniform sampler2D tColour;
      uniform float uMap;
      uniform float uColour;
      uniform float uColourGain;
      uniform sampler2D tColourFrom;
      uniform float uMapFrom;
      uniform float uColourGainFrom;
      uniform float uTurn;
      varying float vAlpha;
      varying vec3 vLight;
      varying float vSoft;
      varying vec3 vColour;
      varying vec4 vSweep; // the streak's way on screen, half its length, and the sprite's size, in the grain's radius
      varying float vNear;
      varying float vBall;
      ${fade}
      ${opacityGlsl}
      ${glassGlsl}
      // The pixel at a place on a colour map (palette.js), size × size pixels.
      vec3 mapColour(sampler2D map, float size, float gain, vec2 at) {
        vec2 uv = (min(floor(at * size), size - 1.0) + 0.5) / size;
        return texture2D(map, uv).rgb * gain;
      }
      void main() {
        vec4 pos = texture2D(tPosition, position.xy);
        vec4 moving = texture2D(tVelocity, position.xy);
        float seed = moving.w;
        vec3 p = pos.xyz;
        vec4 view = modelViewMatrix * vec4(p, 1.0);
        gl_Position = projectionMatrix * view;

        // Perspective grains shrink with distance; orthographic ones (the flat lens) don't.
        float perspective = projectionMatrix[3][3] == 0.0 ? 1.0 / -view.z : 1.0;
        float px = uSize * (0.6 + 0.8 * seed) * uHeight * projectionMatrix[1][1] * 0.5 * perspective;
        float reach = reachOf(p);
        float alpha = uAlpha * lifeFade(pos.w) * (1.0 - smoothstep(1.0, 1.7, reach));
        // Below 1.6 px a dot would shimmer; keep the size and dim it by the area it lost instead.
        if (px < 1.6) { alpha *= px * px / 2.56; px = 1.6; }

        // Depth of field: away from the focus plane a grain opens into a soft disc. It keeps the same
        // total light, so blurred smoke gets softer, not brighter.
        float coc = min(uBlur * abs(-view.z - uFocusDepth) * uWide, uWidest) * uHeight / 1280.0;
        float blurred = sqrt(px * px + coc * coc);
        alpha *= (px * px) / (blurred * blurred);
        vSoft = coc / blurred;
        gl_PointSize = blurred;
        vBall = smoothstep(2.5, 7.0, px) * (1.0 - smoothstep(0.2, 0.7, vSoft));
        // Through the close lens most grains open into large discs: draw fewer of them, each as much brighter.
        if (uBokeh > 0.5 && blurred > 12.0) {
          float part = 12.0 / blurred;
          if (fract(seed * 91.73) > part) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; return; }
          alpha /= part;
        }
        // The shutter: a round grain smeared along the path it has just come. Slow grains stay dots.
        vSweep = vec4(1.0, 0.0, 0.0, 1.0);
        if (uShutter > 0.0) {
          vec4 was = projectionMatrix * modelViewMatrix * vec4(p - moving.xyz * uShutter, 1.0);
          vec2 way = (gl_Position.xy / gl_Position.w - was.xy / was.w) * 0.5 * uHeight * vec2(projectionMatrix[1][1] / projectionMatrix[0][0], 1.0);
          float len = length(way);
          float most = 40.0 * uHeight / 1280.0;
          float kept = min(len, most);
          float r = blurred * 0.5;
          if (kept > 0.3) {
            vec2 dir = way / len;
            gl_Position.xy -= dir * kept / (uHeight * vec2(projectionMatrix[1][1] / projectionMatrix[0][0], 1.0)) * gl_Position.w;
            vSweep = vec4(dir, kept * 0.5 / r, (r + kept * 0.5) / r);
            gl_PointSize = blurred + kept;
          }
        }
        vNear = exp(-(-view.z - length((uViewEye * vec4(0.0, 0.0, 0.0, 1.0)).xyz)) * uDeepest);

        // The lamp's light and your lights', shaded by the smoke on their way in; then hidden by the smoke in
        // front of it.
        vec3 n = vec3(0.0, 1.0, 0.0);
        float relief = 0.0;
        float open = 1.0;
        if (uRelief > 0.001) {
          vec3 m = mapCoord(p, uViewEye, uViewLens);
          vec2 local = clamp(m.xy, 0.5 / uAtlas.x, 1.0 - 0.5 / uAtlas.x);
          float s = clamp(m.z - 0.5, 0.0, uAtlas.w - 1.0);
          float s0 = floor(s);
          vec4 shape = mix(texture2D(tForm, sliceUv(s0, local)), texture2D(tForm, sliceUv(min(s0 + 1.0, uAtlas.w - 1.0), local)), s - s0);
          float steep = length(shape.xyz);
          // The way out of the smoke, from the camera's space to the scene's.
          n = -(shape.xyz / max(steep, 1e-6)) * mat3(uViewEye);
          // Loose grains have no surface: only where there is a body with a side to it does the light read one.
          relief = uRelief * smoothstep(0.6, 3.5, steep / max(shape.a, 1e-4)) * smoothstep(0.004, 0.05, shape.a);
          // Deep in a fold less of the room's light gets in.
          open = mix(1.0, 0.35 + 1.25 * exp(-shape.a * 4.0), uRelief);
        }
        // A grain on the skin must not stand in its own cell's shadow: look a little way towards the lamp.
        vec3 toLamp = normalize(uLamp - p);
        float lamp = lampLight(p + toLamp * 0.07 * uRelief);
        vLight = vec3(0.06 * open + 0.94 * lamp * facing(n, toLamp, relief)) * uLampLevel + rigLight(p, ${SCATTER.toFixed(2)}, n, relief);
        float bounce = relief > 0.0 ? 0.14 * relief * lampLight(p + n * 0.2) * uLampLevel * open : 0.0;
        #ifdef MATTER
          vAlpha = alpha;
        #else
          vAlpha = alpha * seenThrough(p);
        #endif
        // The grain's colour: the pigment it carries (simulation.js), two phases that walk the image's
        // colour map across (hue) and up (light) and back, so neighbouring places are neighbouring
        // colours. A touch of the seed gives each grain its own shade within its region's colours.
        vec4 dye = texture2D(tDye, position.xy);
        vec2 phase = vec2(atan(dye.y, dye.x), atan(dye.w, dye.z)) / 6.2831853 + 0.5 + (seed - 0.5) * uShade;
        vec2 at = 1.0 - abs(2.0 * fract(phase) - 1.0);
        vec3 pigment = mapColour(tColour, uMap, uColourGain, at);
        // Turning to a new palette, every grain crossfades from its colour in the old one.
        if (uTurn < 1.0) pigment = mix(mapColour(tColourFrom, uMapFrom, uColourGainFrom, at), pigment, uTurn);
        vColour = mix(vec3(1.0), pigment, uColour);
        // One bounce: light from the lit smoke next to it, in the smoke's own colour.
        vLight += bounce * vColour;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uOutline[${MOST_SIDES}];
      uniform float uOutlineSides;
      uniform vec3 uCircle;
      varying float vAlpha;
      varying vec3 vLight;
      varying float vSoft;
      varying vec3 vColour;
      varying vec4 vSweep;
      varying float vNear;
      varying float vBall;
      uniform float uBokeh;
      uniform vec3 uLampView;
      #ifdef MATTER
        layout(location = 0) out vec4 outLight;
        layout(location = 1) out vec4 outWeight;
      #endif
      float erf_(float x) { return tanh(1.2 * x * (1.0 + 0.045 * x * x)); }
      void main() {
        // The glass's outline on screen: any part of a dot beyond it is not drawn, so the smoke never
        // shows outside the glass, and every grain keeps its own shape and softness.
        for (int i = 0; i < ${MOST_SIDES}; i++) {
          if (float(i) < uOutlineSides && dot(uOutline[i], vec3(gl_FragCoord.xy, 1.0)) < 0.0) discard;
        }
        if (uCircle.z > 0.0 && distance(gl_FragCoord.xy, uCircle.xy) > uCircle.z) discard;
        vec2 c = gl_PointCoord - 0.5;
        float d = dot(c, c) * 4.0;
        float half_ = vSweep.z;
        vec2 q = vec2(0.0);
        float swept = 1.0;
        if (half_ > 0.0) {
          // In the grain's own radius, along the streak (x) and across it (y). What a pixel gets is how long the
          // disc covers it while the shutter is open, so the light is the same however far the grain went.
          c = vec2(c.x, -c.y) * 2.0 * vSweep.w;
          q = vec2(dot(c, vSweep.xy), dot(c, vec2(-vSweep.y, vSweep.x)));
          if (abs(q.y) > 1.0) discard;
          float reach = sqrt(1.0 - q.y * q.y);
          swept = clamp((min(q.x + reach, half_) - max(q.x - reach, -half_)) / (2.0 * half_), 0.0, 1.0);
          if (swept <= 0.0) discard;
          d = q.y * q.y;
        } else {
          q = vec2(c.x, -c.y) * 2.0;
          if (d > 1.0) discard;
        }
        // In focus a soft dot; out of focus a flatter disc with a soft rim, scaled to the same light.
        float dot_ = exp(-d * 3.0);
        float disc = (1.0 - smoothstep(0.45, 1.0, d)) * 0.42;
        // The close lens draws its discs as a real one does: even, with a clean edge a little brighter.
        if (uBokeh > 0.5) disc = (1.0 - smoothstep(0.86, 1.0, d)) * (0.27 + 0.1 * d);
        if (half_ > 0.0) {
          float l = max(half_, 0.05);
          dot_ *= 0.5117 * (erf_(1.732 * (q.x + l)) - erf_(1.732 * (q.x - l))) / (2.0 * l);
          disc *= swept;
        }
        #ifdef MATTER
          // Grains as matter: each covers what is behind it. No sorting: the nearer a grain, the more it weighs
          // in its pixel's colour, by so much that the front ones all but decide it (McGuire & Bavoil 2013).
          float solid = (1.0 - smoothstep(0.55, 1.0, d)) * swept;
          float a = min(vAlpha * mix(solid, disc * 3.0, vSoft), 0.97);
          if (a < 0.002) discard;
          // Close enough, a grain is a little ball: a lit side and a glint.
          vec3 ball = vec3(half_ > 0.0 ? vec2(0.0) : q, 0.0);
          ball.z = sqrt(max(0.0, 1.0 - dot(ball.xy, ball.xy)));
          float shine = pow(max(dot(ball, normalize(uLampView + vec3(0.0, 0.0, 1.0))), 0.0), 28.0) * 0.55;
          vec3 light = vColour * vLight * mix(1.0, 0.5 + 0.75 * max(dot(ball, uLampView), 0.0), vBall) + vLight * shine * vBall;
          outLight = vec4(light * a * vNear, a);
          outWeight = vec4(a * vNear, 0.0, 0.0, 0.0);
        #else
          gl_FragColor = vec4(vColour * vLight * (vAlpha * mix(dot_, disc, vSoft)), 1.0);
        #endif
      }`,
  });
  const points = new Points(geometry, material);
  points.frustumCulled = false;

  // 5. The same grains as matter (body): they hide each other instead of adding up. One draw into two buffers:
  // the weighted light with what still shows through (its alpha multiplies down), and the weights.
  const matterMaterial = new ShaderMaterial({
    ...additive,
    blendSrcAlpha: ZeroFactor,
    blendDstAlpha: OneMinusSrcAlphaFactor,
    glslVersion: GLSL3,
    defines: { MATTER: 1 },
    uniforms: { ...material.uniforms, uAlpha: { value: 1 } },
    vertexShader: material.vertexShader,
    fragmentShader: material.fragmentShader,
  });
  const matterPoints = new Points(geometry, matterMaterial);
  matterPoints.frustumCulled = false;
  const matterScene = new Scene().add(matterPoints);
  const matterTarget = new WebGLRenderTarget(1, 1, { count: 2, type, depthBuffer: false });
  const layMaterial = new ShaderMaterial({
    ...additive,
    uniforms: { tLight: { value: matterTarget.textures[0] }, tWeight: { value: matterTarget.textures[1] }, uBody: { value: 0 } },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: /* glsl */ `
      uniform sampler2D tLight;
      uniform sampler2D tWeight;
      uniform float uBody;
      varying vec2 vUv;
      void main() {
        vec4 light = texture2D(tLight, vUv);
        float weight = texture2D(tWeight, vUv).r;
        gl_FragColor = vec4(weight > 0.0 ? light.rgb / weight * (1.0 - light.a) * uBody : vec3(0.0), 1.0);
      }`,
  });
  const layScene = new Scene().add(Object.assign(new Mesh(new PlaneGeometry(2, 2), layMaterial), { frustumCulled: false }));
  const drawn = new Vector2();
  let body = 0;
  let colours = null;
  // How much of the smoke shows, and how much it shades and hides: both 1, but while a page opens (main.js).
  // part: the share of the grains that is drawn, each as much brighter (in one bright point they all land on the
  // same few pixels, which is slow and looks no different).
  const shown = { light: 1, shade: 1, part: 1 };

  return {
    object: points,
    shown,
    // live: eased control values. height: drawing-buffer height in pixels. camera: for the focus plane.
    // lens: the macro view's own focus and aperture (view.js), or null.
    update(simulation, live, height, camera, lens = null) {
      const u = material.uniforms;
      u.uBlur.value = lens ? Math.max(live.blur, 0.5) : live.blur;
      u.uWide.value = lens ? 78 : 18;
      u.uWidest.value = lens ? 96 : 28;
      u.uBokeh.value = lens ? 1 : 0;
      // Up to a fiftieth of a second, in the smoke's own time: slow motion makes shorter streaks.
      u.uShutter.value = live.shutter > 0.002 ? (live.shutter * timeScale(live.speed)) / (lens ? 90 : 50) : 0;
      u.uRelief.value = live.relief;
      u.uDeepest.value = type === HalfFloatType ? 4 : 16;
      body = live.body < 0.002 ? 0 : live.body > 0.998 ? 1 : live.body;
      points.visible = body < 1;
      layMaterial.uniforms.uBody.value = body * shown.light;
      // Focus 0.5 is the middle of the cube; 0 and 1 reach just past its front and back corners.
      material.uniforms.uFocusDepth.value = camera.position.length() + (0.5 - live.focus) * -3.6;
      if (lens) u.uFocusDepth.value = lens.focus + (live.focus - 0.5) * 1.6;
      for (const { material: m } of Object.values(splats)) m.uniforms.tPosition.value = simulation.positions;
      material.uniforms.tPosition.value = simulation.positions;
      material.uniforms.tVelocity.value = simulation.velocities;
      material.uniforms.tDye.value = simulation.dyes;
      material.uniforms.uHeight.value = height;
      // Linear up to 0.6, then steeper, so the top of the slider reaches the original's big grains.
      material.uniforms.uSize.value = 0.0035 + live.grain * 0.009 + 0.1944 * Math.max(live.grain - 0.6, 0) ** 2;
      // As matter, and close in, the same million grains need to be finer to read as a surface.
      material.uniforms.uSize.value *= (1 - 0.35 * body) * (lens ? 0.55 : 1);
      material.uniforms.uShade.value = 0.03 * (1 - body);
      // Bigger grains cover more pixels each; keep the total light the same. Smoke in front hides what
      // is behind it, so each grain carries enough light for the picture to keep its brightness.
      material.uniforms.uAlpha.value = (2.0 * share * 0.0071 * 0.0071) / (material.uniforms.uSize.value ** 2) * (shown.light / shown.part) * (1 - body);
      geometry.setDrawRange(0, shown.part < 1 ? Math.ceil(count * shown.part) : Infinity);
    },
    // map: the image's colour map (palette.js), or null for white. gain: lifts dark images so the
    // smoke keeps about the brightness it has in white. turn: the grains turn from the palette they
    // wear to this one (see turnColours) instead of changing in one frame.
    setColours(map, gain = 1, turn = false) {
      const u = material.uniforms;
      const next = map?.texture ?? null;
      if (next === colours) return;
      if (turn && colours && next) {
        // Turn from what the grains mostly wear: past halfway through a turn, that is its new palette.
        if (u.uTurn.value >= 0.5) {
          u.tColourFrom.value = colours;
          u.uMapFrom.value = u.uMap.value;
          u.uColourGainFrom.value = u.uColourGain.value;
        }
        u.uTurn.value = 0;
      } else {
        this.endTurn();
      }
      colours = next;
      u.tColour.value = colours ?? white;
      if (map) u.uMap.value = map.size;
      u.uColourGain.value = gain;
    },
    // Move a palette turn on by dt seconds. It eases like the change to and from white (main.js).
    turnColours(dt) {
      const u = material.uniforms;
      if (u.uTurn.value >= 1) return;
      u.uTurn.value += (1 - u.uTurn.value) * (1 - Math.exp(-dt * 6));
      if (u.uTurn.value > 0.998) this.endTurn();
    },
    endTurn() {
      material.uniforms.uTurn.value = 1;
      material.uniforms.tColourFrom.value = white;
    },
    // A palette the grains may still be turning from, so its texture must stay alive.
    get turning() { return material.uniforms.uTurn.value < 1; },
    // The glass's outline in drawing-buffer pixels: up to MOST_SIDES lines a*x + b*y + c >= 0 inside.
    setOutline(lines) {
      lines.forEach((l, i) => material.uniforms.uOutline.value[i].copy(l));
      material.uniforms.uOutlineSides.value = lines.length;
    },
    // The sphere's outline instead, a circle in the same pixels (x, y, radius); null for a straight glass.
    setCircle(circle) {
      if (circle) material.uniforms.uCircle.value.copy(circle);
      else material.uniforms.uCircle.value.set(0, 0, 0);
    },
    // 0 = white, 1 = the image's colours; eased by the caller.
    set colourMix(value) {
      material.uniforms.uColour.value = colours ? value : 0;
    },
    // Fill both opacity maps for this frame; lighting.update has placed the lamp and the camera.
    renderShadow(renderer) {
      renderer.setClearColor(0x000000, 0);
      for (const [name, { material: m, scene }] of Object.entries(splats)) {
        const map = lighting.maps[name];
        m.uniforms.uWeight.value = weight(map.lens) * shown.shade;
        renderer.setRenderTarget(map.density);
        renderer.clear();
        // Nothing to shade with: the maps are empty.
        if (shown.shade > 0 || rigWarm > 0) renderer.render(scene, flatCamera);
        sumMaterial.uniforms.tDensity.value = map.density.texture;
        renderer.setRenderTarget(map.sum);
        renderer.render(sumScene, flatCamera);
      }
      if (material.uniforms.uRelief.value > 0.001) {
        smoothMaterial.uniforms.tDensity.value = lighting.maps.view.density.texture;
        renderer.setRenderTarget(lighting.form.smooth);
        renderer.render(smoothScene, flatCamera);
        slopeMaterial.uniforms.tDensity.value = lighting.form.smooth.texture;
        renderer.setRenderTarget(lighting.form.out);
        renderer.render(slopeScene, flatCamera);
      }
      // Your lights' map, while any is on (and once before, so its program is compiled by then).
      if (lighting.rigLit || rigWarm > 0) {
        rigWarm--;
        renderer.setRenderTarget(lighting.rigMap);
        renderer.render(rigScene, flatCamera);
      }
    },
    // The grains as matter, laid into target over what is there (main.js, after the additive ones).
    renderMatter(renderer, camera, target) {
      if (!body) return;
      renderer.getDrawingBufferSize(drawn);
      if (target) drawn.set(target.width, target.height);
      if (matterTarget.width !== drawn.x || matterTarget.height !== drawn.y) matterTarget.setSize(drawn.x, drawn.y);
      renderer.setRenderTarget(matterTarget);
      renderer.setClearColor(0x000000, 1);
      renderer.clear();
      renderer.render(matterScene, camera);
      renderer.setRenderTarget(target);
      renderer.render(layScene, flatCamera);
    },
    dispose() {
      geometry.dispose();
      matterMaterial.dispose();
      matterTarget.dispose();
      layMaterial.dispose();
      smoothMaterial.dispose();
      slopeMaterial.dispose();
      material.dispose();
      for (const { material: m } of Object.values(splats)) m.dispose();
      sumMaterial.dispose();
      rigMaterial.dispose();
    },
  };
}
