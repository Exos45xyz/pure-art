// First, so the loading screen marks the code as here before anything heavy runs.
import { step } from './loader.js';

import {
  FloatType, FramebufferTexture, HalfFloatType, Mesh, OrthographicCamera, Plane, PlaneGeometry, Raycaster, Scene,
  ShaderMaterial, Vector2, Vector3, WebGLRenderTarget, WebGLRenderer,
} from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';

import { compileAhead } from './compile.js';
import { RAMP, createCube } from './cube.js';
import { MOST_SIDES, glasses, rimOf, shapeIndex } from './glass.js';
import { GradeShader } from './grade.js';
import { EDDIES, HANDS, createSimulation } from './simulation.js';
import { beatPeriod, breathAt, clipLooks, controls, isGradient, linkOf, lookOf, readGradient, readHash, readLink, readRig, rgbAt, spinRate, timeScale, writeHash } from './settings.js';
import { createLightHandles, createRig } from './light.js';
import { createLighting, createSmoke } from './smoke.js';
import { createUI } from './ui.js';
import { createView } from './view.js';
import { colourList, colourMap, readImage } from './palette.js';
import { download, formatSize, recordVideo, saveImage, stamp } from './capture.js';

const canvas = document.querySelector('canvas');
// Read when it is used, so turning the setting on with the page open takes effect at once.
const motionQuery = matchMedia('(prefers-reduced-motion: reduce)');
const reducedMotion = () => motionQuery.matches;
const coarse = matchMedia('(pointer: coarse)').matches;

let renderer;
try {
  renderer = new WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
} catch {
  document.body.classList.add('no-webgl');
  throw new Error('WebGL 2 is not available.');
}
renderer.autoClear = false;
// Checking every shader for errors makes the GPU finish compiling each one before the next can start.
// The shaders are known good, so only the dev build checks; the published page compiles them in parallel.
renderer.debug.checkShaderErrors = import.meta.env.DEV;
// Accumulate light in full floats where the GPU can blend into them (see smoke.js).
const accumulate = renderer.extensions.has('EXT_color_buffer_float') && renderer.extensions.has('EXT_float_blend') ? FloatType : HalfFloatType;

// ---- State ---------------------------------------------------------------------------------

// Opening a link opens the look it holds; reloading the page starts again from the original look. (The address bar
// keeps a link to the look on screen as you go, so the look can still be shared.)
// Embedded, the link is the page's own: a reload keeps it.
// ?embed: the smoke alone, for a page of your own (README › Embed it): no panel, title or credit lines,
// the wheel and a vertical swipe left to the page, and a small link back here (with the look it shows).
// &bare: nothing but the smoke on pure black, to lay over a page that tells it where the pointer is (README).
const asked = new URLSearchParams(location.search);
const embedded = asked.has('embed');
const bare = embedded && asked.has('bare');
if (!embedded && performance.getEntriesByType('navigation')[0]?.type === 'reload') history.replaceState(null, '', location.pathname + location.search);
const state = readHash();
if (embedded) document.body.classList.add('embed');
if (embedded && !bare) {
  const back = document.createElement('a');
  back.className = 'embed-credit micro out';
  back.href = `${location.origin}/${location.hash}`;
  back.target = '_blank';
  back.rel = 'noopener';
  back.innerHTML = '<b>Pure Art</b><svg viewBox="0 0 8 8" aria-hidden="true"><path d="M2 6 6 2M2.8 2H6v3.2"/></svg>';
  document.body.append(back);
}
// Phones start light. Computers start at a million grains and step down if they can't keep up.
state.particles = coarse ? 256 : 1024;
// &grains=708: how many to start with, for a frame that needs fewer (a computer's only; a phone stays light).
const askedGrains = Number(asked.get('grains'));
if (embedded && !coarse && controls.find((c) => c.key === 'particles').options.some(([n]) => n === askedGrains)) state.particles = askedGrains;
let qualityCheck = coarse ? null : { frames: 0, time: 0 };
// A look or a view can ask for more than the one before, so each is watched again, unless you have
// chosen the grains yourself.
let grainsChosen = false;
const watchQuality = () => { if (!coarse) qualityCheck = { frames: 0, time: 0 }; };
// How much of the screen's own resolution is drawn. Macro is mostly blur, so half is plenty; a look that is still
// slow with fewer grains gets 70%. Only the screen: a picture or a video is always drawn in full.
let eased70 = false;
const screenRatio = () => Math.max(1, Math.min(devicePixelRatio, 2) * (view.macro ? 0.5 : eased70 ? 0.7 : 1));
// Reduced motion: no turning camera and no breathing blasts unless a shared link asks for them.
if (reducedMotion() && !location.hash.includes('spin=')) state.spin = 0;
if (reducedMotion() && !location.hash.includes('pulse=')) state.pulse = 0;

// The shaders read eased copies of the sliders, so every change glides instead of jumping.
const live = { ...state, colourMix: 0 };
const eased = ['flow', 'turbulence', 'twist', 'spread', 'gather', 'pulse', 'escape', 'rebound', 'beat', 'speed', 'brightness', 'shadows', 'glow', 'film', 'grain', 'blur', 'focus', 'spin', 'lamp', 'magnet', 'repel', 'shutter', 'relief', 'body', 'wake'];

// Every change goes into the address bar, and the library shows which of its scenes is on.
function remember() {
  writeHash(state);
  ui.showScene();
}

// ---- Scene ---------------------------------------------------------------------------------

const scene = new Scene();
// Dragging the camera out of a held view puts the panel and the link back on orbit.
const view = createView(canvas, () => {
  state.view = 'orbit';
  ui.sync();
  remember();
}, () => state.touch === 'stir');
view.setLens(state.lens);
// One lamp, and the lights you add, light the smoke and the cube's edges alike.
const rig = createRig(state.lights, (what) => {
  state.lights = rig.value;
  if (what !== 'edit') handles.sync();
  ui.syncLights(what);
  if (what !== 'select') remember();
});
const lighting = createLighting(accumulate);
lighting.setDetail(state.detail);
const cube = createCube(lighting);
// Put the smoke, its light and the edges in this glass. The simulation sees live.shape on its next step.
function wearShape(name) {
  live.shape = name;
  lighting.uniforms.uShape.value = shapeIndex(name);
  cube.setShape(name);
  view.setRise(glasses[name].frontTilt ?? 0);
}
wearShape(state.shape);
view.setView(state.view, true);
// &zoom=1.5: how close it starts, for a frame that is all smoke. &from=front: the view it starts from, free to
// turn with the spin.
if (bare && Number(asked.get('zoom')) > 0) view.setZoom(Number(asked.get('zoom')));
if (bare && asked.has('from')) {
  view.setView(asked.get('from'), true);
  view.setView(state.view);
}

let simulation;
let smoke;
// The colours the grains wear: white, a palette that ships with the app, your gradient or an uploaded
// image. Each is read into its colour map (palette.js): a palette once, your gradient each time it changes.
const bundled = {
  dusk: new URL('./colours/dusk.webp', import.meta.url).href,
  pearl: new URL('./colours/pearl.webp', import.meta.url).href,
};
const palettes = {}; // colour choice → { image, map } (your gradient: under 'gradient', with its value)
let colours = null; // the palette the grains wear now, or null for white
let retired = []; // replaced uploads' colour maps, freed once no grain turns from them
// Lifts dark images so the smoke keeps about the brightness it has in white.
const colourGain = (image) => Math.min(2.5, Math.max(1, 0.7 / Math.max(image.meanLuminance, 0.01)));
const slotOf = (choice) => (isGradient(choice) ? 'gradient' : choice);
// turn: the grains turn to the new colours over about half a second; a gradient being edited changes at
// once instead, so the smoke answers the hand.
function wear(choice, turn = true) {
  colours = palettes[slotOf(choice)] ?? null;
  if (colours) smoke.setColours(colours.map, colourGain(colours.image), turn);
  ui.showColours(colours?.image ?? null);
  const ramp = edgeRamp(choice);
  cube.setRamp(ramp);
  ui.showEdgeRamp(ramp, !colours);
}
// The smoke's colours as one gradient, for the edges that wear them: your gradient (or plain colour)
// exactly as its bar shows it; a palette or a picture across its colour map hue by hue, each at a light
// shade of itself (the map's upper rows) and softened over its neighbours, lifted as the smoke is; white
// for white.
function edgeRamp(choice) {
  const rgb = new Uint8Array(RAMP * 3).fill(255);
  const stops = readGradient(choice);
  if (stops) {
    for (let i = 0; i < RAMP; i++) rgb.set(rgbAt(stops, (i / (RAMP - 1)) * 100), i * 3);
    return rgb;
  }
  if (!colours) return rgb;
  const { data } = colours.map.texture.image;
  const size = colours.map.size;
  const gain = colourGain(colours.image);
  for (let i = 0; i < RAMP; i++) {
    const x0 = Math.floor((i / RAMP) * size);
    const sum = [0, 0, 0];
    let n = 0;
    for (let x = Math.max(0, x0 - 8); x < Math.min(size, x0 + 9); x++) {
      for (const y of [0.6, 0.7, 0.8]) {
        const o = (Math.floor(y * size) * size + x) * 4;
        for (let c = 0; c < 3; c++) sum[c] += data[o + c];
        n++;
      }
    }
    rgb.set(sum.map((v) => Math.min(255, Math.round((v / n) * gain))), i * 3);
  }
  return rgb;
}
// Your gradient as colours: 512 samples along it, read like a picture's pixels (palette.js colourList),
// so every stretch of the bar colours its share of the smoke. While it is edited it is read every frame,
// so it is written into two colour maps in turn, the one the smoke isn't wearing, instead of a new one
// each time; no picture is drawn or decoded (that took about 85 ms a reading, and a drag stuttered).
const gradientMaps = [null, null];
let gradientSide = 0;
function gradientPalette(value) {
  const stops = readGradient(value);
  const rgb = new Uint8Array(512 * 3);
  for (let i = 0; i < 512; i++) rgb.set(rgbAt(stops, (i / 511) * 100), i * 3);
  const image = colourList(rgb, 'gradient');
  // Both maps are made and sent to the GPU with the first reading (as the editor opens), so the first
  // drag doesn't wait for the second one.
  if (!gradientMaps[0]) {
    gradientMaps[0] = colourMap(image);
    gradientMaps[1] = colourMap(image);
    for (const map of gradientMaps) renderer.initTexture(map.texture);
  }
  gradientSide = 1 - gradientSide;
  gradientMaps[gradientSide] = colourMap(image, gradientMaps[gradientSide]);
  return { image, map: gradientMaps[gradientSide], value };
}
// A drag changes the gradient on every move: it is read once a frame, always the newest.
let gradientWanted = null;
let gradientTurn = false;
let gradientFrame = 0;
let gradientDark = null; // the too-dark gradient the panel was told about, so it is said once
function useGradient(value, turn) {
  gradientWanted = value;
  gradientTurn ||= turn;
  gradientFrame ||= requestAnimationFrame(() => {
    gradientFrame = 0;
    try {
      if (palettes.gradient?.value !== gradientWanted) palettes.gradient = gradientPalette(gradientWanted);
      if (state.colour === gradientWanted) wear(gradientWanted, gradientTurn);
      gradientTurn = false;
      gradientDark = null;
    } catch {
      if (gradientDark === null) ui.toast('that gradient is too dark to colour the smoke', { error: true });
      gradientDark = gradientWanted;
    }
  });
}
async function loadBundled(choice) {
  if (palettes[choice]) return;
  const blob = await (await fetch(bundled[choice])).blob();
  const image = await readImage(blob, choice);
  palettes[choice] = { image, map: colourMap(image) };
}
// The clip's clock: zero when the original look starts, so its pulse lands on the clip's beats.
let clock = 0;
const towardCamera = new Vector3();
function simStep(dt, withStir = true) {
  advance(simulation, dt, clock, withStir ? stir : null);
  clock += dt;
}
// One step of a simulation at a breath clock (the loop recording also steps a second one).
function advance(sim, dt, at, stirring = null) {
  // The breath turns in the picture's plane, so the sim needs to know where the camera looks from.
  view.camera.getWorldDirection(towardCamera).negate();
  // The smoke answers the breath a little early (a compact mass springs back out on its own), so the
  // breath is fed 0.2 s late; measured inside the simulation, its swell then lines up with the clip's.
  // Rebound carries its momentum, which lags the breath by about a quarter second: it is fed that much
  // earlier, so the smoke reaches the glass on the clip's beat.
  sim.step(dt, live, state.source, stirring, breathAt(at - (live.motion === 'rebound' ? -0.05 : 0.2), beatPeriod(live.beat)), towardCamera);
}
function make(size) {
  simulation?.dispose();
  if (smoke) {
    scene.remove(smoke.object);
    smoke.dispose();
  }
  simulation = createSimulation(renderer, size);
  smoke = createSmoke(size, lighting, accumulate);
  if (colours) smoke.setColours(colours.map, colourGain(colours.image));
  scene.add(smoke.object);
}
// Laid over a page it fades in over the page's own picture, so it settles for less.
// Opening with the release (&intro) it starts empty, so there is nothing to settle.
const SETTLE = bare ? (asked.has('intro') ? 2 : 36) : 90;
function build(size) {
  make(size);
  // Let the smoke settle before anyone sees it.
  const settle = clock;
  for (let i = 0; i < SETTLE; i++) simStep(1 / 45, false);
  clock = settle;
}
// A mark in the GPU's queue (a fence), and a wait until the GPU has reached it (checked between tasks),
// so its work doesn't queue up far ahead of the browser drawing the page. A hidden tab doesn't wait.
function gpuMark() {
  const gl = renderer.getContext();
  const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  gl.flush();
  return fence;
}
async function gpuReached(fence) {
  const gl = renderer.getContext();
  while (!document.hidden && gl.getSyncParameter(fence, gl.SYNC_STATUS) !== gl.SIGNALED) {
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  gl.deleteSync(fence);
}
// Let the loading screen paint "code" before the grains are built. A tab opened in the background
// never paints, so it builds after a moment anyway and is ready when shown.
await Promise.race([
  new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  new Promise((resolve) => setTimeout(resolve, 100)),
]);
// The first build leaves the browser room to draw the loading bar. The passes compile on its own
// threads (compile.js), then the smoke takes the same 90 settling steps as build, two at a time, with
// never more than two pairs on the GPU: a step is about 9 ms of GPU work, and sent at once the 90 held
// the screen for most of a second. A tab in the background builds at once.
const gently = !document.hidden;
if (gently) {
  make(state.particles);
  await simulation.compile();
  const settle = clock;
  let ahead = null;
  for (let i = 0; i < SETTLE; i++) {
    simStep(1 / 45, false);
    if (i % 2 === 0) continue;
    const mark = gpuMark();
    if (ahead) await gpuReached(ahead);
    ahead = mark;
  }
  await gpuReached(ahead);
  clock = settle;
} else {
  build(state.particles);
}
step('grains');

// ---- Post ----------------------------------------------------------------------------------

const composer = new EffectComposer(renderer, new WebGLRenderTarget(1, 1, { type: accumulate }));
const renderPass = new RenderPass(scene, view.camera);
composer.addPass(renderPass);
// The grains as matter go over the additive ones, before the glow (smoke.js, body).
const drawGrains = renderPass.render.bind(renderPass);
renderPass.render = (gl, write, read, ...rest) => {
  drawGrains(gl, write, read, ...rest);
  smoke.renderMatter(gl, renderPass.camera, read);
};
// A low threshold on purpose: the glow gives the grains a soft body of smoke around them.
const bloom = new UnrealBloomPass(new Vector2(256, 256), 0.4, 0.45, 0.08);
// All the grains in one point (as a page opens) can pass what the buffers hold: an infinite spot would spread
// through the glow as a flash, as black or in the opposite colour. The glow takes at most 64 from a pixel, in its
// own hue: the film is long white by then. Only where a page opens with it (bare), so no look changes.
if (bare) bloom.materialHighPassFilter.fragmentShader = bloom.materialHighPassFilter.fragmentShader.replace('vec4 texel = texture2D( tDiffuse, vUv );', 'vec4 texel = texture2D( tDiffuse, vUv ); if (any(isnan(texel.rgb)) || any(isinf(texel.rgb))) texel.rgb = vec3(64.0); texel.rgb *= min(1.0, 64.0 / max(max(texel.r, max(texel.g, texel.b)), 1e-4));');
composer.addPass(bloom);
const grade = new ShaderPass(GradeShader);
composer.addPass(grade);

// The cube's edges are drawn after the grade, so they stay crisp and never bloom.
const edgeScene = new Scene();
edgeScene.add(cube.object);

// A change of lens, or the original look's camera, crossfades: the last frame through the old camera
// is kept and fades out over the new one, so the picture changes instead of jumping.
const cut = { pending: null, fade: 0, texture: new FramebufferTexture(1, 1) };
const stillScene = new Scene();
const still = new Mesh(new PlaneGeometry(2, 2), new ShaderMaterial({
  uniforms: { tStill: { value: cut.texture }, uFade: { value: 0 } },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tStill;
    uniform float uFade;
    varying vec2 vUv;
    void main() { gl_FragColor = vec4(texture2D(tStill, vUv).rgb, uFade); }`,
  transparent: true,
  depthTest: false,
  depthWrite: false,
}));
still.frustumCulled = false;
stillScene.add(still);
const stillCamera = new OrthographicCamera();
const bufferSize = new Vector2();

// ---- Output --------------------------------------------------------------------------------

// What the renderer draws into: the screen, or for a moment an export size.
const output = { width: 0, height: 0, ratio: 1, offsetX: 0, offsetY: 0, room: 0 };
// The cube sits in the middle of the space the panel leaves free, and on a phone keeps to its height (room).
const pan = { x: 0, y: 0, vx: 0, vy: 0, targetX: 0, targetY: 0, room: 0, vroom: 0, targetRoom: 0 };
// It glides there on a critically damped spring (Apple's reposition: damping 1, response 0.4 s): it starts
// from rest, never overshoots, and a click while it moves turns it round without a jolt. Exact per step.
const panW = (2 * Math.PI) / 0.4;
function springPan(dt) {
  const e = Math.exp(-panW * dt);
  for (const [at, speed, target] of [['x', 'vx', 'targetX'], ['y', 'vy', 'targetY'], ['room', 'vroom', 'targetRoom']]) {
    const off = pan[at] - pan[target];
    const c = pan[speed] + panW * off;
    pan[at] = pan[target] + (off + c * dt) * e;
    pan[speed] = (pan[speed] - panW * c * dt) * e;
  }
}
let exporting = false;
// While an image is encoded the loop holds still: the screen keeps the frame being saved, and the
// browser's PNG encoder gets the idle time it waits for (with the loop running it took 5 to 10 s).
let holding = false;
let rendering = false;

function applyOutput() {
  renderer.setPixelRatio(output.ratio);
  renderer.setSize(output.width, output.height, false);
  composer.setPixelRatio(output.ratio);
  composer.setSize(output.width, output.height);
  // A kept frame belongs to the old size.
  cut.fade = 0;
  applyFrame();
}

function applyFrame() {
  const pixelsHigh = output.height * output.ratio;
  // Edges are 2.8 px on a 1280 px frame with the flat lens (the reference's weight), 2.4 px with depth,
  // and never thinner than one screen point, so the stroke always reads.
  const lineWidth = ((view.lens === 'flat' ? 2.8 : 2.4) * pixelsHigh) / 1280;
  cube.setOutput(output.width * output.ratio, pixelsHigh, Math.max(output.ratio, lineWidth));
  view.frame(output.width, output.height, output.offsetX, output.offsetY, output.room || output.height);
  grade.uniforms.uAspect.value = output.width / output.height;
  grade.uniforms.uCenter.value = [0.5 - output.offsetX / output.width, 0.5 + output.offsetY / output.height];
}

// The screen the canvas was last fitted to.
const fitted = { width: 0, height: 0 };
const aspects = { '16:9': 16 / 9, '9:16': 9 / 16, '4:5': 4 / 5, '1:1': 1 };
function fitScreen(instant = false) {
  // A page opened in a background tab can start with no size; wait for a real one.
  if (!innerWidth || !innerHeight || exporting) return;
  frameGlide?.cancel();
  Object.assign(fitted, { width: innerWidth, height: innerHeight });
  // In the record window the canvas becomes the frame of the file: you see what is saved.
  const framed = ui.recordOpen;
  document.body.classList.toggle('framed', framed);
  const ratio = screenRatio();
  if (framed) {
    const box = ui.frameBox(aspects[state.format] ?? innerWidth / innerHeight);
    Object.assign(canvas.style, { left: `${box.x}px`, top: `${box.y}px`, width: `${box.w}px`, height: `${box.h}px` });
    Object.assign(output, { width: box.w, height: box.h, ratio, offsetX: 0, offsetY: 0, room: box.h });
  } else {
    Object.assign(canvas.style, { left: '', top: '', width: '', height: '' });
    Object.assign(output, { width: innerWidth, height: innerHeight, ratio });
  }
  app.layoutChanged(instant);
  if (!framed) Object.assign(output, { offsetX: pan.x, offsetY: pan.y, room: pan.room });
  applyOutput();
}

// The cube on the page as drawn now (through any glide under way): its centre, and its size up to a
// constant.
function cubeOnPage() {
  const box = canvas.getBoundingClientRect();
  const s = box.width / output.width;
  return {
    x: box.left + (output.width / 2 - output.offsetX) * s,
    y: box.top + (output.height / 2 - output.offsetY) * s,
    size: view.scale(output.width, output.height, output.room || output.height) * s,
  };
}

// Opening or closing the record window, the canvas glides between the screen and the frame. It is
// laid out at once in its new place, then drawn from where the cube was, at the size it was, and
// settles: the cube stays under the eye while the frame closes in around it (or opens out).
let frameGlide = null;
function glideFrom(from) {
  const box = canvas.getBoundingClientRect();
  const to = cubeOnPage();
  const s = from.size / to.size;
  const x = from.x - box.left - s * (to.x - box.left);
  const y = from.y - box.top - s * (to.y - box.top);
  frameGlide = canvas.animate(
    [{ transform: `translate(${x}px, ${y}px) scale(${s})` }, { transform: 'none' }],
    // The panel's own drawer curve (style.css), so the canvas and the panel move as one.
    { duration: 300, easing: getComputedStyle(document.documentElement).getPropertyValue('--ease-drawer').trim() },
  );
}

// ---- Stir: hovering moves the smoke -------------------------------------------------------

const pointer = { x: 0, y: 0, inside: false };
const raycaster = new Raycaster();
const facing = new Plane();
const hit = new Vector3();
const lastHit = new Vector3();
const stir = { origin: new Vector3(), direction: new Vector3(), velocity: new Vector3(), magnet: 0, repel: 0, at: new Vector3(), along: new Vector3(0, 0, -1), hands: [], eddies: [] };
let hasLastHit = false;

// Where the pointer is, from a page that holds the smoke in a frame it can't feel through (bare): its own
// pixels from the frame's corner. And whether the page has scrolled it away (asleep: nothing is drawn).
let asleep = false;
if (bare) {
  addEventListener('message', (e) => {
    if (e.source !== parent || typeof e.data !== 'object' || !e.data) return;
    const { pureArt, x, y, inside, on, value } = e.data;
    if (pureArt === 'pointer') {
      pointer.x = (x / innerWidth) * 2 - 1;
      pointer.y = 1 - (y / innerHeight) * 2;
      pointer.inside = !!inside;
      if (!inside) hasLastHit = false;
    } else if (pureArt === 'sleep') asleep = !!on;
    // A colour as the link has it: white, a palette that ships with the app, or a gradient. The grains turn to it.
    else if (pureArt === 'release') opening?.begin();
    else if (pureArt === 'colour' && (value === 'white' || value in bundled || isGradient(value))) app.set('colour', value);
    // The palettes to come, read ahead, so the first press changes the colour at once.
    else if (pureArt === 'ready-colours' && Array.isArray(value)) for (const name of value) if (name in bundled) loadBundled(name).catch(() => {});
  });
}
canvas.addEventListener('pointermove', (e) => {
  const box = canvas.getBoundingClientRect();
  pointer.x = ((e.clientX - box.left) / box.width) * 2 - 1;
  pointer.y = -((e.clientY - box.top) / box.height) * 2 + 1;
  pointer.inside = e.pointerType === 'mouse';
  const hand = hands.get(e.pointerId);
  if (hand) Object.assign(hand, { x: pointer.x, y: pointer.y });
});
// Fingers that stir (touch: stir), each on its own.
const hands = new Map();
canvas.addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'mouse' || state.touch !== 'stir' || hands.size >= HANDS) return;
  canvas.setPointerCapture(e.pointerId);
  const box = canvas.getBoundingClientRect();
  hands.set(e.pointerId, {
    x: ((e.clientX - box.left) / box.width) * 2 - 1, y: 1 - ((e.clientY - box.top) / box.height) * 2,
    at: new Vector3(), along: new Vector3(0, 0, -1), velocity: new Vector3(), trail: null, down: true, placed: false,
  });
});
for (const end of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  canvas.addEventListener(end, (e) => { const hand = hands.get(e.pointerId); if (hand) hand.down = false; });
}
canvas.addEventListener('pointerleave', () => { pointer.inside = false; hasLastHit = false; });

// A stroke leaves eddies behind it, one to each side in turn, as an oar does. They drift on a little, spin
// down over a few seconds, and the oldest gives way to the newest.
const side = new Vector3();
const mouseTrail = { last: null, side: 1 };
function leaveEddies(trail, at, velocity, away) {
  const speed = velocity.length();
  if (live.wake < 0.002 || speed < 0.5) return;
  if (trail.last && trail.last.distanceTo(at) < 0.17) return;
  trail.last = (trail.last ?? new Vector3()).copy(at);
  trail.side = -(trail.side ?? 1);
  side.crossVectors(away, velocity).normalize().multiplyScalar(0.12 * trail.side);
  stir.eddies.push({ at: at.clone().add(side), move: velocity.clone().multiplyScalar(0.1), turn: trail.side * Math.min(speed, 4) * 4.2 * live.wake });
  if (stir.eddies.length > EDDIES) stir.eddies.shift();
}
const away = new Vector3();
const handHit = new Vector3();
function updateHands(dt) {
  const camera = view.camera;
  camera.getWorldDirection(away).negate();
  for (const eddy of stir.eddies) {
    eddy.turn *= Math.exp(-dt * 0.75);
    eddy.at.addScaledVector(eddy.move, dt);
    eddy.move.multiplyScalar(Math.exp(-dt * 1.2));
  }
  stir.eddies = stir.eddies.filter((e) => Math.abs(e.turn) > 0.15);
  if (dt > 0) for (const [id, hand] of hands) {
    if (hand.down) {
      raycaster.setFromCamera(new Vector2(hand.x, hand.y), camera);
      facing.setFromNormalAndCoplanarPoint(away, new Vector3());
      if (raycaster.ray.intersectPlane(facing, handHit)) {
        if (hand.placed) hand.velocity.lerp(handHit.clone().sub(hand.at).divideScalar(dt).clampLength(0, 6), 1 - Math.exp(-dt * 18));
        hand.at.copy(handHit);
        hand.along.copy(raycaster.ray.direction);
        hand.placed = true;
        leaveEddies(hand.trail ??= {}, hand.at, hand.velocity, away);
      }
    } else {
      hand.velocity.multiplyScalar(Math.exp(-dt * 6));
      if (hand.velocity.lengthSq() < 0.01) hands.delete(id);
    }
  }
  stir.hands = [...hands.values()];
}

function updateStir(dt) {
  updateHands(dt);
  const active = pointer.inside && !view.dragging && !exporting && dt > 0;
  if (active) {
    const camera = view.camera;
    raycaster.setFromCamera(new Vector2(pointer.x, pointer.y), camera);
    facing.setFromNormalAndCoplanarPoint(camera.getWorldDirection(hit).negate(), new Vector3());
    if (raycaster.ray.intersectPlane(facing, hit)) {
      if (hasLastHit) {
        const v = hit.clone().sub(lastHit).divideScalar(dt).clampLength(0, 6);
        stir.velocity.lerp(v.multiplyScalar(0.9), 1 - Math.exp(-dt * 18));
        leaveEddies(mouseTrail, hit, stir.velocity, away);
      }
      lastHit.copy(hit);
      hasLastHit = true;
    }
    stir.origin.copy(raycaster.ray.origin);
    stir.direction.copy(raycaster.ray.direction);
  } else {
    hasLastHit = hasLastHit && !view.dragging;
  }
  if (!active || !hasLastHit) stir.velocity.multiplyScalar(Math.exp(-dt * 6));
  // The magnet: strongest by the glass, gone well off it, and it lets go more slowly than it takes hold.
  // Its line follows the pointer a little behind, so a quick hand draws the smoke along. Over the glass itself
  // the pointer pushes instead, where the scene asks for it (repel).
  let pull = 0;
  let push = 0;
  if (active && live.magnet + live.repel > 0.001) {
    const free = opening?.free ?? 1;
    const over = live.repel > 0.001 && overGlass();
    const off = Math.min(1, Math.max(0, (hit.length() - 1.5) / 1.9));
    if (!over) pull = live.magnet * free * (1 - off * off * (3 - 2 * off));
    else push = live.repel * free;
    const follow = stir.magnet + stir.repel < 0.02 ? 1 : 1 - Math.exp(-dt * 16);
    stir.at.lerp(hit, follow);
    stir.along.copy(raycaster.ray.direction);
  }
  stir.magnet += (pull - stir.magnet) * (1 - Math.exp(-dt * (pull > stir.magnet ? 10 : push > 0 ? 9 : 3)));
  stir.repel += (push - stir.repel) * (1 - Math.exp(-dt * (push > stir.repel ? 12 : 6)));
}

// ---- The release: how a page that lays the smoke over itself can open (&intro) -----------------

// The glass stands empty. On the page's word every grain is in a ball at its heart, which brightens, tightens
// and lights the edges from inside; then they are let go all at once, and the smoke lives on from there. The
// page hears the moment ({ pureArt: 'released' }), so it can answer the blast.
const CHARGE = 0.8; // seconds
const opening = bare && asked.has('intro') ? createOpening() : null;
function createOpening() {
  const heart = new Vector3(0, glasses[live.shape].heart ?? 0, 0);
  let phase = 'empty';
  let t = 0;
  let haze = 1;
  const place = new Vector3();
  const zoom = Number(asked.get('zoom')) || 1;
  return {
    heart,
    // How much of the glow there is.
    get haze() { return phase === 'done' ? 1 : haze; },
    get phase() { return phase; },
    // How much of the spin and the magnet has come back.
    get free() { return phase === 'done' ? 1 : phase === 'out' ? Math.min(1, t / 2.2) ** 2 : 0; },
    begin() {
      if (phase !== 'empty') return;
      phase = 'charge';
      t = 0;
      parent.postMessage({ pureArt: 'charging', ms: CHARGE * 1000 }, '*');
    },
    update(dt) {
      if (phase === 'done') return;
      t += dt;
      const { shown } = smoke;
      const { flash } = lighting;
      flash.at.copy(heart);
      if (phase === 'empty') {
        simulation.hold(heart, 0.02);
        shown.light = shown.shade = 0;
        shown.part = 0.02;
        flash.level = 0;
      } else if (phase === 'charge') {
        const e = Math.min(1, t / CHARGE);
        // It swells as it fills, then draws in hard just before it goes.
        const draw = e > 0.84 ? (e - 0.84) / 0.16 : 0;
        const flicker = 1 + 0.16 * Math.sin(t * 43) * e + 0.1 * Math.sin(t * 71) * e;
        simulation.hold(heart, (0.02 + 0.13 * e * e) * (1 - 0.86 * draw * draw));
        shown.light = (0.0006 + 0.012 * e ** 3) * flicker * (1 - 0.75 * draw);
        shown.shade = 0;
        shown.part = 0.1;
        // The lines that meet behind it are lost in its light.
        view.camera.updateMatrixWorld();
        place.copy(heart).project(view.camera);
        const size = (0.02 + 0.13 * e * e) * (1 - 0.86 * draw * draw) + 0.05 * e;
        cube.veil.set((place.x * 0.5 + 0.5) * canvas.width, (place.y * 0.5 + 0.5) * canvas.height, (size * canvas.height * view.camera.projectionMatrix.elements[5]) / 2 * 1.5);
        flash.level = (0.002 + 0.05 * e ** 3) * flicker;
        haze = 0.5 - 0.2 * e;
        if (e >= 1) {
          simulation.letGo();
          phase = 'out';
          t = 0;
          clock = 0;
          parent.postMessage({ pureArt: 'released' }, '*');
        }
      } else {
        shown.part = 1;
        // Out: the light of it goes off at once and dies away as the smoke takes over its own.
        cube.veil.z = t < 0.5 ? cube.veil.z * Math.exp(-dt * 5) : 0;
        // Little haze at first: the blast is seen as grains, not as a glow.
        flash.level = 0.4 * Math.exp(-t * 3);
        const back = Math.min(1, t / 0.9);
        shown.light = 0.16 + 0.84 * back * back * (3 - 2 * back);
        shown.shade = 0.22 + 0.78 * Math.min(1, t / 1);
        haze = 0.22 + 0.78 * Math.min(1, t / 1.7) ** 2;
        view.setZoom(zoom * (1 + 0.07 * Math.exp(-t * 3.4) * Math.sin(Math.min(1, t * 9) * Math.PI / 2)));
        if (t > 3) {
          phase = 'done';
          flash.level = 0;
          shown.light = shown.shade = 1;
          view.setZoom(zoom);
        }
      }
    },
  };
}

// ---- Render ----------------------------------------------------------------------------------

let paused = false;
let time = 0;
let rendered = false;

// The glass's outline on screen: the convex hull of its projected corners, as inward-facing lines in
// drawing-buffer pixels (bottom-left origin, like gl_FragCoord).
const projected = glasses.polygon.corners.map(() => new Vector3());
function cubeOutline(camera, width, height) {
  // The camera may have just moved (spin, drag, an export's own framing): use where it is now.
  camera.updateMatrixWorld();
  const pts = glasses[live.shape].corners.map((c, i) => {
    const p = projected[i].copy(c).project(camera);
    return [(p.x * 0.5 + 0.5) * width, (p.y * 0.5 + 0.5) * height];
  }).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower.at(-2), lower.at(-1), p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper = [];
  for (const p of [...pts].reverse()) {
    while (upper.length >= 2 && cross(upper.at(-2), upper.at(-1), p) <= 0) upper.pop();
    upper.push(p);
  }
  const hull = [...lower.slice(0, -1), ...upper.slice(0, -1)]; // counter-clockwise
  return hull.slice(0, MOST_SIDES).map((a, i) => {
    const b = hull[(i + 1) % hull.length];
    // Inside is to the left of each counter-clockwise side; half a pixel of room for anti-aliasing.
    const nx = -(b[1] - a[1]), ny = b[0] - a[0];
    const len = Math.hypot(nx, ny) || 1;
    return new Vector3(nx / len, ny / len, -(nx * a[0] + ny * a[1]) / len + 0.5);
  });
}

// The sphere has no corners: its outline on screen is one circle, in the same pixels (x, y, radius),
// half a pixel of room for anti-aliasing.
const rim = new Vector3();
const rimEdge = new Vector3();
function sphereOutline(camera, radius, width, height) {
  camera.updateMatrixWorld();
  const size = rimOf(radius, camera, rim);
  rimEdge.setFromMatrixColumn(camera.matrixWorld, 0).multiplyScalar(size).add(rim).project(camera);
  rim.project(camera);
  const x = (rim.x * 0.5 + 0.5) * width;
  const y = (rim.y * 0.5 + 0.5) * height;
  return rim.set(x, y, Math.hypot((rimEdge.x * 0.5 + 0.5) * width - x, (rimEdge.y * 0.5 + 0.5) * height - y) + 0.5);
}

// Whether the pointer is on the glass, as it stands on screen now.
function overGlass() {
  const [w, h] = [output.width * output.ratio, output.height * output.ratio];
  const [x, y] = [(pointer.x * 0.5 + 0.5) * w, (pointer.y * 0.5 + 0.5) * h];
  const { radius } = glasses[live.shape];
  if (radius) {
    const circle = sphereOutline(view.camera, radius, w, h);
    return Math.hypot(x - circle.x, y - circle.y) < circle.z;
  }
  return cubeOutline(view.camera, w, h).every((line) => line.x * x + line.y * y + line.z >= 0);
}

function render(dt) {
  const camera = view.camera;
  renderPass.camera = camera;
  smoke.update(simulation, live, output.height * output.ratio, camera, view.macro);
  smoke.setOutline(cubeOutline(camera, output.width * output.ratio, output.height * output.ratio));
  const { radius } = glasses[live.shape];
  smoke.setCircle(radius ? sphereOutline(camera, radius, output.width * output.ratio, output.height * output.ratio) : null);
  smoke.colourMix = live.colourMix;
  smoke.turnColours(dt);
  if (retired.length && !smoke.turning) {
    for (const texture of retired) texture.dispose();
    retired = [];
  }
  lighting.update(camera, live, rig.slots);
  smoke.renderShadow(renderer);

  bloom.strength = live.glow * 0.85 * (opening?.haze ?? 1);
  // Linear up to 0.6, then steeper: the original look (0.85) needs about four times the light.
  grade.uniforms.uExposure.value = 0.35 + live.brightness * 1.9 + 56.24 * Math.max(live.brightness - 0.6, 0) ** 2;
  grade.uniforms.uFilm.value = live.film;
  grade.uniforms.uLift.value = Math.min(1, live.glow * 4);
  grade.uniforms.uTime.value = time;
  grade.uniforms.uBlack.value = bare ? 1 : 0;

  // The cube's frame is a plain stroke, lit by the lamp and hidden by the smoke in front of it.
  // Close in, a sharp line in front of a blurred picture would give the lens away.
  cube.update(view.macro ? 'off' : state.edges, camera, exporting || !rendered ? Infinity : dt, grade.uniforms.uExposure.value);
  rendered = true;
  renderer.setClearColor(0x000000, 1);
  composer.render(dt);
  renderer.setRenderTarget(null);
  renderer.render(edgeScene, camera);
  if (cut.fade > 0 && !exporting) layKeptFrame(cut.fade);
}

// Move the camera to a new lens or to the original look's start, keeping the frame just drawn so it
// can fade out over the new view.
// Keep the frame just drawn, to lay over a later one.
function keepFrame() {
  renderer.getDrawingBufferSize(bufferSize);
  if (cut.texture.image.width !== bufferSize.x || cut.texture.image.height !== bufferSize.y) {
    cut.texture.dispose();
    cut.texture = new FramebufferTexture(bufferSize.x, bufferSize.y);
    still.material.uniforms.tStill.value = cut.texture;
  }
  renderer.setRenderTarget(null);
  renderer.copyFramebufferToTexture(cut.texture);
}
// Lay the kept frame over what is drawn, at this opacity.
function layKeptFrame(opacity) {
  still.material.uniforms.uFade.value = opacity;
  renderer.render(stillScene, stillCamera);
}
function takeCut() {
  const { lens, original, shape, view: seen } = cut.pending;
  cut.pending = null;
  if (rendered && !exporting) {
    keepFrame();
    cut.fade = 1;
  }
  if (lens) view.setLens(lens);
  if (shape) wearShape(shape);
  if (seen) {
    view.setView(seen);
    if (!exporting && output.ratio !== screenRatio()) {
      const { fade } = cut;
      output.ratio = screenRatio();
      applyOutput();
      cut.fade = fade; // the kept frame is laid over the whole screen, whatever its size
    }
  }
  if (original) {
    view.original();
    clock = 0;
  }
  applyFrame();
}

let last = performance.now();
function tick(now) {
  const wall = (now - last) / 1000;
  const dt = Math.min(wall, 1 / 20);
  last = now;
  // A loop being rendered draws its own frames; an image being saved keeps the one it saves.
  if (rendering || holding || asleep) return requestAnimationFrame(tick);
  if (!exporting && (innerWidth !== fitted.width || innerHeight !== fitted.height)) fitScreen();
  if (!output.width || !output.height) return requestAnimationFrame(tick);
  time += dt;

  const k = 1 - Math.exp(-dt * 10);
  for (const key of eased) live[key] += (state[key] - live[key]) * k;
  live.motion = state.motion;
  lighting.setDetail(state.detail);

  rig.ease(k);
  live.colourMix += ((state.colour !== 'white' && colours ? 1 : 0) - live.colourMix) * (1 - Math.exp(-dt * 6));

  if (!exporting) {
    springPan(dt);
    if (Math.abs(pan.x - output.offsetX) + Math.abs(pan.y - output.offsetY) + Math.abs(pan.room - output.room) > 0.01) {
      output.offsetX = pan.x;
      output.offsetY = pan.y;
      output.room = pan.room;
      applyFrame();
    }
  }

  // On the clock, whatever the frame rate: a slow computer opens as fast as a quick one.
  opening?.update(Math.min(wall, 0.12));
  view.update(dt, paused ? 0 : spinRate(live.spin) * (opening?.free ?? 1));
  updateStir(dt);
  handles.update(!embedded && !exporting, !ui.panelShown);
  ui.lightHints({ turn: view.dragging, stir: pointer.inside && !view.dragging && stir.velocity.lengthSq() > 0.09, zoom: view.zooming });

  // Speed runs the smoke's own time faster or slower (the camera and the panel keep the wall clock).
  if (!paused) simStep(dt * timeScale(live.speed));
  // The kept frame fades like the sliders glide.
  cut.fade = cut.fade > 0.01 ? cut.fade * Math.exp(-dt * 10) : 0;
  render(dt);
  if (cut.pending) takeCut();
  checkQuality(dt);
  requestAnimationFrame(tick);
}

// Over the first two seconds, and the two after a new look or view, a computer that stays under 45 fps drops to 500k grains.
function checkQuality(dt) {
  if (!qualityCheck || document.hidden) return;
  qualityCheck.frames++;
  if (qualityCheck.frames < 20) return;
  qualityCheck.time += dt;
  if (qualityCheck.time < 2) return;
  const fps = (qualityCheck.frames - 20) / qualityCheck.time;
  qualityCheck = null;
  if (fps >= 45 || exporting) return;
  if (state.particles === 1024 && !grainsChosen) {
    app.set('particles', 708);
    grainsChosen = false;
    ui.sync();
    watchQuality(); // and see whether that was enough
  } else if (!eased70 && !view.macro) {
    eased70 = true;
    output.ratio = screenRatio();
    applyOutput();
  }
}

// ---- Capture -------------------------------------------------------------------------------

// A video rendered frame by frame instead of filmed live, so every computer gets every frame. The
// simulation always steps at 60 a second, as it does live; at 30 fps every other step is kept.
// A loop lasts whole breaths (the length asked for, rounded to them) and the camera turns by whole
// repeats of the glass (a quarter turn for the cube, a third for the triangle, a fifth for the polygon): it looks the same at each,
// so it lines up where the loop closes (a slow spin, or a held view, holds still for the loop). Its last second crossfades into its first: a second
// simulation, started from the first frame's grains, replays that second under the end, so the last
// frame leads into the first. A single take ("once") keeps the length and the spin as they are.
const STEP = 1 / 60;
const smoothstep = (x) => {
  x = Math.min(1, Math.max(0, x));
  return x * x * (3 - 2 * x);
};
async function renderVideo(job, { length, loop, fps }) {
  const { createEncoder } = await import('./loop.js');
  const stride = Math.round(60 / fps);
  const breathing = loop && live.pulse > 0.001;
  // The smoke's time runs at the speed set, so a beat lasts the beat over the speed on the clock.
  const pace = timeScale(live.speed);
  const beat = beatPeriod(live.beat) / pace;
  const seconds = breathing ? Math.max(1, Math.round(length / beat)) * beat : length;
  const spin = paused || state.view !== 'orbit' ? 0 : spinRate(live.spin);
  const repeat = glasses[live.shape].symmetry;
  const frames = Math.round(seconds * fps);
  const steps = frames * stride;
  // Over the steps it really takes (whole frames), so the glass closes its turn exactly where the loop does.
  const omega = loop ? (Math.round((spin * seconds) / repeat) * repeat) / (steps * STEP) : spin;
  // The crossfade: a second, or a quarter of a short loop.
  const blend = loop ? Math.round(Math.min(1, seconds / 4) * fps) * stride : 0;
  const start = view.theta;
  const drift = view.macroTime;
  // The macro camera goes out and comes back over a loop, at its own pace; a single take just goes on.
  const round = steps * STEP;
  const turn = (i) => {
    view.macroTime = drift + (loop ? (round / (2 * Math.PI)) * Math.sin((i / steps) * 2 * Math.PI) : i * STEP);
    view.turnTo(start + omega * i * STEP);
    view.update(0, 0);
  };

  const encoder = await createEncoder(canvas, fps);
  const main = simulation;
  const replay = loop ? createSimulation(renderer, main.size) : null;
  replay?.copyFrom(main);
  let replayClock = clock;
  rendering = true;
  try {
    for (let i = 0; i < steps + blend; i++) {
      if (job.cancelled) throw new Error('recording cancelled');
      // Every step: the camera at this moment, then the smoke moves on.
      turn(i);
      simStep(STEP * pace, false);
      const tail = i >= steps;
      if (tail) {
        turn(i - steps);
        advance(replay, STEP * pace, replayClock);
        replayClock += STEP * pace;
      }
      // A frame after every stride of steps, once the first (crossfaded) second has gone by.
      if (i < blend || (i + 1 - blend) % stride) continue;
      time += stride * STEP;
      if (tail) {
        // The replayed beginning, kept, then the end with the beginning laid over it, more and more,
        // so the last frame is the one before the first.
        simulation = replay;
        render(STEP);
        simulation = main;
        keepFrame();
        turn(i);
        render(STEP);
        layKeptFrame(smoothstep((i - steps + 1) / blend));
      } else {
        render(STEP);
      }
      await encoder.add();
      job.onProgress?.((i + 1) / (steps + blend));
      // Let the page breathe (the preview shows the frames as they come).
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    const blob = await encoder.finish();
    const name = `pure-art-${loop ? 'loop' : 'video'}-${canvas.width}x${canvas.height}-${Math.round(seconds)}s-${fps}fps-${stamp()}.mp4`;
    download(blob, name);
    return 'mp4';
  } catch (e) {
    encoder.cancel();
    throw e;
  } finally {
    simulation = main;
    replay?.dispose();
    view.turnTo(start);
    rendering = false;
  }
}

async function atSize(width, height, ratio, task) {
  exporting = true;
  Object.assign(output, { width, height, ratio, offsetX: 0, offsetY: 0, room: height });
  applyOutput();
  try {
    return await task();
  } finally {
    exporting = false;
    fitScreen();
  }
}

// A removed light can come back: the toast offers it.
function removeLight(light) {
  const n = rig.list.indexOf(light) + 1;
  const undo = rig.remove(light);
  if (undo) ui.toast(`light ${n} removed`, { action: { label: 'undo', run: undo } });
}
// The first light of a visit: the toast says how to move it.
let lightTaught = false;
function addLight() {
  const light = rig.add();
  if (!light) return ui.toast('four lights at most');
  if (lightTaught) return;
  lightTaught = true;
  ui.toast(coarse ? 'drag the light to place it' : 'drag the light to place it, scroll on it for depth');
}

const app = {
  rig,
  addLight,
  removeLight,
  state,
  set(key, value) {
    if (state[key] === value) return;
    // Image colours need an image first: ask for one instead.
    if (key === 'colour' && value === 'image' && !palettes.image) {
      ui.pickImage();
      return;
    }
    const was = state[key];
    state[key] = value;
    if (key === 'colour' && isGradient(value)) useGradient(value, !isGradient(was));
    else if (key === 'colour') {
      wear(value);
      // A bundled palette is read the first time it is chosen; the smoke turns to it once it is ready.
      if (bundled[value] && !palettes[value]) {
        loadBundled(value)
          .then(() => { if (state.colour === value) wear(value); })
          .catch(() => ui.toast('those colours did not load', { error: true }));
      }
    }
    if (key === 'particles') {
      qualityCheck = null;
      grainsChosen = true;
      build(value);
    }
    if (key === 'lens') cut.pending = { ...cut.pending, lens: value };
    // The new glass crossfades in; the view glides there, or is simply there with reduced motion.
    if (key === 'shape') cut.pending = { ...cut.pending, shape: value };
    if (key === 'view') watchQuality();
    // Into the macro view and out of it is a cut (crossfaded): the two cameras have nothing between them.
    if (key === 'view' && (value === 'macro' || was === 'macro')) cut.pending = { ...cut.pending, view: value };
    else if (key === 'view') view.setView(value, reducedMotion());
    if (key === 'format') {
      ui.sync();
      app.reframe(true);
    }
    remember();
  },
  apply(values, look) {
    // The colour is put on through set (it loads and fades the palette); the panel decides when a look's
    // colour comes and goes (ui.js applyLook).
    for (const [key, value] of Object.entries(values)) if (key !== 'particles' && key !== 'format' && key !== 'colour') state[key] = value;
    // A lighter look gets the full resolution back.
    if (eased70) {
      eased70 = false;
      output.ratio = screenRatio();
      applyOutput();
    }
    watchQuality();
    // The original looks start the camera where the reference clip starts. Both moves crossfade.
    if (state.lens !== view.lens) cut.pending = { ...cut.pending, lens: state.lens };
    if (clipLooks.includes(look)) cut.pending = { ...cut.pending, original: true };
    remember();
  },
  // The whole scene as a link's text: the look, the colour, the glass, the lights and the camera. And one
  // opened: what differs crossfades or glides, as it does from the panel. Returns a way back.
  get scene() { return linkOf(state); },
  openScene(link) {
    const before = linkOf(state);
    const worn = state.colour;
    const next = readLink(link);
    app.apply(lookOf(next));
    for (const key of ['colour', 'shape', 'touch', 'view', 'lamp']) app.set(key, next[key]);
    rig.load(readRig(next.lights));
    ui.sync();
    return () => {
      app.openScene(before);
      if (worn === 'image') app.set('colour', 'image');
      ui.sync();
    };
  },
  // A small square picture of the glass as it is on screen, for a scene kept in the library.
  snapshot(size = 240) {
    render(0);
    const s = output.ratio;
    const [cx, cy] = [(output.width / 2 - output.offsetX) * s, (output.height / 2 - output.offsetY) * s];
    const side = Math.min(view.scale(output.width, output.height, output.room || output.height) * 0.52 * s, 2 * Math.min(cx, canvas.width - cx), 2 * Math.min(cy, canvas.height - cy));
    const small = Object.assign(document.createElement('canvas'), { width: size, height: size });
    const draw = small.getContext('2d');
    draw.imageSmoothingQuality = 'high';
    // Shrunk this far the grains average out, and the picture with them: lift it back.
    draw.filter = 'brightness(1.7)';
    draw.drawImage(canvas, cx - side / 2, cy - side / 2, side, side, 0, 0, size, size);
    return small.toDataURL('image/webp', 0.84);
  },
  // Colour the grains from an image file, in the image's own proportions.
  async useImage(file) {
    const image = await readImage(file);
    if (palettes.image) retired.push(palettes.image.map.texture);
    palettes.image = { image, map: colourMap(image) };
    state.colour = 'image';
    wear('image');
    return image;
  },
  get paused() { return paused; },
  togglePause() { paused = !paused; return paused; },
  recording: null,
  // The panel opened, closed, or gave way to the record window: fit the canvas or the frame again.
  // glide: the canvas moves to its new place from where it was (the record window opening or closing).
  reframe(instant = false, glide = false) {
    const from = glide && !instant && !reducedMotion() ? cubeOnPage() : null;
    fitScreen(instant || !!from);
    if (from) glideFrom(from);
  },
  layoutChanged(instant = false) {
    // A framed canvas is placed in the free space itself; the full screen pans the cube into it.
    const framed = document.body.classList.contains('framed');
    const reserve = app.recording || framed ? { x: 0, y: 0 } : ui.reserve();
    pan.targetX = reserve.x / 2;
    pan.targetY = reserve.y / 2;
    pan.targetRoom = app.recording || framed ? output.height : ui.room();
    if (framed) instant = true;
    // With reduced motion the scene moves to its new centre (and size) at once instead of sliding.
    if (instant || reducedMotion()) {
      Object.assign(pan, { x: pan.targetX, y: pan.targetY, vx: 0, vy: 0, room: pan.targetRoom, vroom: 0 });
    }
  },
  // What you see: the chosen frame in the record window, the screen everywhere else (the S key).
  async saveImage() {
    const size = formatSize(ui.recordOpen ? state.format : 'screen', 'image', innerWidth, innerHeight);
    holding = true;
    try {
      return await atSize(size.width, size.height, 1, () => saveImage({ canvas, render, ...size }));
    } finally {
      holding = false;
    }
  },
  // A browser with a video encoder renders the video (a loop or a single take); one without films it live.
  canLoop: typeof VideoEncoder !== 'undefined' && typeof VideoFrame !== 'undefined',
  async recordVideo(onProgress) {
    const size = formatSize(state.format, 'video', innerWidth, innerHeight);
    app.recording = { canvas, onProgress, seconds: state.length, cancelled: false };
    app.layoutChanged();
    document.body.classList.add('rendering');
    const settings = { length: state.length, loop: state.loop === 'loop', fps: state.fps };
    try {
      return await atSize(size.width, size.height, 1, () => (app.canLoop ? renderVideo(app.recording, settings) : recordVideo(app.recording)));
    } finally {
      document.body.classList.remove('rendering');
      app.recording = null;
      app.layoutChanged();
    }
  },
  stopRecording() {
    if (app.recording) app.recording.cancelled = true;
  },
};

// Dev only: worst-case data for the panel and its switch (src/dev-data.js); production never loads it.
const dev = import.meta.env.DEV ? await import('./dev-data.js') : null;
app.devLooks = dev?.devLooks() ?? null;
const ui = createUI(app);
dev?.mountDataToggle();
// The smoke opens in your colour (the panel chose it: the blue gradient the app ships with, or the one
// you made in this browser), on from the first frame rather than faded in.
if (isGradient(state.colour)) {
  live.colourMix = 1;
  useGradient(state.colour, false);
} else if (bundled[state.colour]) {
  // A link in dusk or pearl: the palette is read first, then the smoke turns to it.
  loadBundled(state.colour)
    .then(() => { if (bundled[state.colour]) wear(state.colour); })
    .catch(() => ui.toast('those colours did not load', { error: true }));
}

// The lights' handles in the scene.
const handles = createLightHandles({
  canvas, rig, remove: removeLight,
  camera: () => view.camera,
  // In the record window the lights stay in the frame being saved.
  free: () => {
    if (!document.body.classList.contains('framed')) return ui.free();
    const box = canvas.getBoundingClientRect();
    return { left: box.left + 4, top: box.top + 4, right: box.right - 4, bottom: box.bottom - 4 };
  },
});
handles.sync();

if (import.meta.env.DEV) {
  window.pureSmoke = {
    renderer, view, state, live, stir, app, lighting, rig,
    get simulation() { return simulation; },
    get smoke() { return smoke; },
    // Draw frame n of the original timing at width × height and hand back a PNG blob.
    async frame(n, width = 720, height = 1280, fps = 30) {
      paused = true;
      return atSize(width, height, 1, () => {
        view.atOriginalTime(n / fps);
        view.update(0, 0);
        render(0);
        return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
      });
    },
    resume() { paused = false; },
    step(seconds) { for (let t = 0; t < seconds - 1e-6; t += 1 / 30) simStep(1 / 30, false); },
    setClock(t) { clock = t; },
    // Milliseconds per frame (simulation + drawing) at the current screen size, synced with a pixel read.
    bench(n = 30) {
      const gl = renderer.getContext();
      const px = new Uint8Array(4);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      const t0 = performance.now();
      for (let i = 0; i < n; i++) { simStep(1 / 60, false); render(1 / 60); }
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      return +((performance.now() - t0) / n).toFixed(2);
    },
  };
}

fitScreen();
pan.x = pan.targetX;
pan.y = pan.targetY;
pan.room = pan.targetRoom;
output.offsetX = pan.x;
output.offsetY = pan.y;
output.room = pan.room;
applyFrame();
addEventListener('resize', fitScreen);

// The first frame's programs compile ahead too: render once with every draw a compile, then forget it
// was drawn (the cube's edges snap on the first real frame).
if (gently) {
  await compileAhead(renderer, () => render(0));
  rendered = false;
}
// Two frames, so the loading screen paints "grains" before the first frame.
requestAnimationFrame(() => requestAnimationFrame((now) => {
  last = now;
  tick(now);
  step('shaders');
  document.body.classList.add('ready');
  if (bare) parent.postMessage({ pureArt: 'ready' }, '*');
  // After the one-time entrance, the panel opens and closes on its own, faster timing.
  setTimeout(() => document.body.classList.add('settled'), 1000);
}));
