import { OrthographicCamera, PerspectiveCamera } from 'three';
import { ORIGINAL_CAMERA } from './settings.js';

// The camera rig: drag to orbit (with a little momentum), scroll to zoom, and a steady spin.
// Two lenses share it: "flat" is the reference clip's orthographic view, "depth" a 26° lens.

const DISTANCE = 11.5;
// Narrower than 9:16, the lens widens so the cube stays in frame. At 9:16 and wider, the cube
// keeps the same share of the frame's height, so any export format frames it the same way.
const NARROWEST = 9 / 16;
// On a phone the cube lives in the room between the name and the sheet. It draws about 0.48 of the
// frame's height unwidened; the lens widens so it keeps to about three quarters of a short room
// (0.48 / 0.75). A room as tall as the frame never widens it: the desktop is framed as before.
const ROOM_FILL = 0.64;
const widenFor = (width, height, room) => Math.max(1, NARROWEST / (width / height), (ROOM_FILL * height) / room);

// How far the camera zooms, by the wheel or a pinch.
const ZOOM_MIN = 0.6;
const ZOOM_MAX = 2.2;
const clampZoom = (z) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z));
// Past a limit a pinch still follows, less the further it goes: the cube resists instead of stopping dead.
const stretchZoom = (z) => (z > ZOOM_MAX ? ZOOM_MAX * (z / ZOOM_MAX) ** 0.3 : z < ZOOM_MIN ? ZOOM_MIN * (z / ZOOM_MIN) ** 0.3 : z);

// How close to the poles the tilt goes.
const LIMIT = 0.12;
// The views the camera can hold: it glides to one and stays, until the hand takes over. Any other name
// (orbit) leaves the camera free. Corner is the classic isometric angle, along a cube's long diagonal.
const VIEWS = {
  front: { theta: 0, phi: Math.PI / 2 },
  side: { theta: Math.PI / 2, phi: Math.PI / 2 },
  top: { theta: 0, phi: LIMIT },
  corner: { theta: Math.PI / 4, phi: Math.acos(1 / Math.sqrt(3)) },
};
// The long way round is never the way: this is the shortest turn from one angle to another.
const shortest = (from, to) => Math.atan2(Math.sin(to - from), Math.cos(to - from));

// onFree: the hand took the camera out of a held view.
// stirs: whether fingers stir the smoke now, so they are not the camera's.
export function createView(canvas, onFree, stirs = () => false) {
  const depth = new PerspectiveCamera(26, 1, 0.1, 100);
  const flat = new OrthographicCamera(-1, 1, 1, -1, 0.1, 100);
  const rig = { theta: 0, phi: 0, zoom: 1, zoomTarget: 1, vTheta: 0, vPhi: 0 };
  // The macro view: a long lens close to the glass, drifting around the smoke, with a focus that goes its own way
  // ahead of and behind each move. It stays outside the sphere the light's maps cover, so the light is the same.
  const close = new PerspectiveCamera(20, 1, 0.1, 100);
  const macro = { on: false, t: 0, focus: 3 };
  function drift() {
    const t = macro.t;
    const far = 3.25 + 0.4 * Math.sin(t * 0.23);
    const theta = rig.theta + 0.55 * Math.sin(t * 0.13);
    const phi = Math.min(Math.PI - 0.3, Math.max(0.3, rig.phi + 0.16 * Math.sin(t * 0.19 + 1)));
    close.position.setFromSphericalCoords(far, phi, theta);
    close.lookAt(0.32 * Math.sin(t * 0.17), 0.3 * Math.sin(t * 0.21 + 2), 0.32 * Math.cos(t * 0.15));
    macro.focus = far - 0.3 + 0.42 * Math.sin(t * 0.31 + 0.7);
    if (close.zoom !== rig.zoom) {
      close.zoom = rig.zoom;
      close.updateProjectionMatrix();
    }
  }
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  let lens = 'flat';
  let drag = null;
  let held = null;
  // How far the front view rises above level for this glass (glass.js).
  let rise = 0;
  const heldPhi = () => held.phi - (held === VIEWS.front ? rise : 0);
  // Fingers on the cube, by pointer, and the pinch two of them make (its first spread and zoom).
  const fingers = new Map();
  let pinch = null;

  function original() {
    rig.zoom = rig.zoomTarget = 1;
    rig.vTheta = rig.vPhi = 0;
    // A held view stays held when a look starts the clip's camera.
    if (held) return;
    rig.theta = ORIGINAL_CAMERA.theta0;
    rig.phi = Math.PI / 2 - ORIGINAL_CAMERA.tilt;
  }
  original();

  const spread = () => {
    const [a, b] = [...fingers.values()];
    return Math.hypot(a.x - b.x, a.y - b.y);
  };
  const startDrag = (id, x, y) => {
    drag = { id, x, y, t: performance.now() };
    rig.vTheta = rig.vPhi = 0;
  };
  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || (e.pointerType !== 'mouse' && stirs())) return;
    if (e.pointerType !== 'mouse') fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    // Two fingers pinch: the turn stops where it is and the zoom follows the fingers' spread. A third
    // finger changes nothing.
    if (fingers.size === 2 && !pinch) {
      canvas.setPointerCapture(e.pointerId);
      drag = null;
      rig.vTheta = rig.vPhi = 0;
      pinch = { spread: Math.max(spread(), 1), zoom: rig.zoom };
      return;
    }
    // One hand turns the cube: a second mouse button or pen mid-drag must not take it over.
    if (drag || pinch) return;
    canvas.setPointerCapture(e.pointerId);
    startDrag(e.pointerId, e.clientX, e.clientY);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (fingers.has(e.pointerId)) fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch) {
      if (fingers.size < 2) return;
      // 1:1 with the fingers, inside the wheel's limits; past one it stretches and settles back on release.
      rig.zoom = rig.zoomTarget = stretchZoom(pinch.zoom * (spread() / pinch.spread));
      return;
    }
    if (!drag || e.pointerId !== drag.id) return;
    // Turning by hand lets go of a held view. A click on the cube does not: it has to move.
    if (held) {
      held = null;
      onFree?.();
    }
    const k = (2 * Math.PI * 0.5) / canvas.clientHeight;
    const dTheta = -(e.clientX - drag.x) * k;
    const dPhi = -(e.clientY - drag.y) * k;
    const now = performance.now();
    const dt = Math.max((now - drag.t) / 1000, 1 / 240);
    rig.theta += dTheta;
    rig.phi = tilt(rig.phi, dPhi);
    // Remember how fast the hand was moving, so a flick keeps turning after release.
    rig.vTheta = rig.vTheta * 0.5 + (dTheta / dt) * 0.5;
    rig.vPhi = rig.vPhi * 0.5 + (dPhi / dt) * 0.5;
    Object.assign(drag, { x: e.clientX, y: e.clientY, t: now });
  });
  const release = (e) => {
    fingers.delete(e.pointerId);
    if (pinch) {
      if (fingers.size >= 2) return;
      pinch = null;
      // Let go past a limit, the zoom glides back inside it.
      rig.zoomTarget = clampZoom(rig.zoom);
      // The finger still down turns the cube from where it is, without a jump.
      const [left] = fingers.entries();
      if (left) startDrag(left[0], left[1].x, left[1].y);
      return;
    }
    if (!drag || e.pointerId !== drag.id) return;
    if (performance.now() - drag.t > 80) rig.vTheta = rig.vPhi = 0;
    drag = null;
  };
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);
  // Capture can end without a pointerup (the browser takes the touch); never leave the drag stuck.
  canvas.addEventListener('lostpointercapture', release);
  let wheelAt = -Infinity;
  canvas.addEventListener('wheel', (e) => {
    // Embedded in someone's page, the wheel scrolls their page.
    if (document.body.classList.contains('embed')) return;
    e.preventDefault();
    wheelAt = performance.now();
    // A trackpad pinch arrives as a wheel with Ctrl held, in much smaller steps than a wheel's notches.
    rig.zoomTarget = clampZoom(rig.zoomTarget * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)));
  }, { passive: false });

  // How far the tilt can stretch past a limit, so it stays clear of the poles (where lookAt flips).
  const BAND = 0.08;
  const clampPhi = (phi) => Math.min(Math.PI - LIMIT, Math.max(LIMIT, phi));
  // How far past the top or bottom limit the camera is (0 inside).
  const past = (phi) => Math.max(LIMIT - phi, phi - (Math.PI - LIMIT), 0);
  // Tilt by d, for the hand and for momentum alike. Inside the limits the camera follows exactly;
  // past one it stretches like a rubber band, slower the further it goes, and never beyond BAND.
  function tilt(phi, d) {
    const top = phi < Math.PI / 2;
    const over = top ? LIMIT - phi : phi - (Math.PI - LIMIT);
    const pulled = (over > 0 ? over / (1 - over / BAND) : over) + (top ? -d : d);
    const next = pulled > 0 ? pulled / (1 + pulled / BAND) : pulled;
    return top ? LIMIT - next : Math.PI - LIMIT + next;
  }

  return {
    get camera() { return macro.on ? close : lens === 'flat' ? flat : depth; },
    // The macro view's focus (its distance from the camera), or null in any other.
    get macro() { return macro.on ? macro : null; },
    // Its own clock, so a loop can take it out and back.
    get macroTime() { return macro.t; },
    set macroTime(t) { macro.t = t; },
    get dragging() { return drag !== null; },
    // The wheel is turning (its events come every frame or so while it does), or two fingers pinch.
    get zooming() { return pinch !== null || performance.now() - wheelAt < 200; },
    get lens() { return lens; },
    setLens(name) { lens = name; },
    // How close, at once.
    setZoom(z) { rig.zoom = rig.zoomTarget = clampZoom(z); },
    // Hold one of the views, or free the camera with any other name. instant: be there now, no glide.
    setView(name, instant = false) {
      held = VIEWS[name] ?? null;
      macro.on = name === 'macro';
      rig.vTheta = rig.vPhi = 0;
      if (held && instant) Object.assign(rig, { theta: held.theta, phi: heldPhi() });
    },
    // A glass whose front face leans back: the front view rises this much, to look straight at it.
    setRise(angle) { rise = angle; },
    // The camera's turn around the cube, read and set exactly (the loop recording drives it).
    get theta() { return rig.theta; },
    turnTo(theta) {
      rig.theta = theta;
      rig.vTheta = rig.vPhi = 0;
    },
    original,
    // For checks against the reference: the clip's camera at second t.
    atOriginalTime(t) {
      original();
      rig.theta += ORIGINAL_CAMERA.rate * t;
    },
    update(dt, spin) {
      if (macro.on) {
        if (!still.matches) macro.t += dt; // with reduced motion it holds its place
        spin = 0;
      }
      if (held && !drag) {
        // Glide to the view the short way round. The spin rests while a view is held.
        const k = 1 - Math.exp(-dt * 5);
        rig.theta += shortest(rig.theta, held.theta) * k;
        rig.phi += (heldPhi() - rig.phi) * k;
      } else if (!drag) {
        rig.theta += spin * dt + rig.vTheta * dt;
        rig.phi = tilt(rig.phi, rig.vPhi * dt);
        if (past(rig.phi) > 0) {
          // Let go past the limit: the tilt springs back inside it, and any momentum toward it stops.
          rig.vPhi = 0;
          rig.phi += (clampPhi(rig.phi) - rig.phi) * (1 - Math.exp(-dt * 14));
        }
        const decay = Math.exp(-dt * 4);
        rig.vTheta *= decay;
        rig.vPhi *= decay;
      }
      // The zoom glides to where the wheel asked for, so a mouse wheel's notches don't jump the camera.
      rig.zoom += (rig.zoomTarget - rig.zoom) * (1 - Math.exp(-dt * 12));
      for (const camera of [depth, flat]) {
        camera.position.setFromSphericalCoords(lens === 'depth' ? DISTANCE / rig.zoom : DISTANCE, rig.phi, rig.theta);
        camera.lookAt(0, 0, 0);
      }
      if (macro.on) drift();
      if (flat.zoom !== rig.zoom) {
        flat.zoom = rig.zoom;
        flat.updateProjectionMatrix();
      }
    },
    // How large the scene draws in a frame this size, up to a constant (both lenses fit it the same way).
    scale(width, height, room = height) {
      return height / widenFor(width, height, room);
    },
    // Fit both lenses to an output of width × height, shifted by the panel's offset.
    // room: the height the cube has to itself (the whole frame but on a phone with its sheet up).
    frame(width, height, offsetX = 0, offsetY = 0, room = height) {
      const aspect = width / height;
      const widen = widenFor(width, height, room);
      depth.aspect = aspect;
      depth.fov = (2 * Math.atan(Math.tan((13 * Math.PI) / 180) * widen) * 180) / Math.PI;
      const half = ORIGINAL_CAMERA.halfHeight * widen;
      Object.assign(flat, { left: -half * aspect, right: half * aspect, top: half, bottom: -half });
      close.aspect = aspect;
      close.fov = (2 * Math.atan(Math.tan((10 * Math.PI) / 180) * widen) * 180) / Math.PI;
      for (const camera of [depth, flat, close]) {
        camera.setViewOffset(width, height, offsetX, offsetY, width, height);
        camera.updateProjectionMatrix();
      }
    },
  };
}
