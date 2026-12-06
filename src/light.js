import { Plane, Quaternion, Raycaster, Vector2, Vector3 } from 'three';
import { MOST_LIGHTS, clampUnit, newLight, readRig, rigValue } from './settings.js';

// Your lights: up to four, beside the studio lamp, each a point, a spot or a sun, as in Blender. They stand in
// the studio like the lamp: a light's place is kept in the camera's own directions (right, up, towards you)
// around the glass's middle, so it stays where you put it on screen while the glass turns under it. How they
// light the smoke is in smoke.js; their rows in the panel are in ui.js.

// How far a light goes from the middle each way: past the sides of a wide frame, and from behind the glass to
// well in front of it. (The cube reaches 1 from its middle to each face.)
const SPAN = new Vector3(4.5, 3.6, 2.6);
const fromUnit = (v, span) => (v - 0.5) * 2 * span;
const toUnit = (p, span) => clampUnit(Math.round((p / span / 2 + 0.5) * 1e4) / 1e4);

// Where a light (or, aim: the spot it looks at) is in the scene, seen from this camera.
export function lightPlace(light, camera, target, aim = false) {
  const [x, y, z] = aim ? [light.tx, light.ty, light.tz] : [light.x, light.y, light.z];
  return target.set(fromUnit(x, SPAN.x), fromUnit(y, SPAN.y), fromUnit(z, SPAN.z)).applyQuaternion(camera.quaternion);
}

// A light's colour as light, its size, and half its cone, in the units the shaders use.
const rgbOf = (colour) => (colour === 'white' ? [1, 1, 1] : [1, 3, 5].map((i) => parseInt(colour.slice(i, i + 2), 16) / 255));
export const radiusOf = (soft) => 0.04 + 0.96 * soft * soft;
export const halfCone = (cone) => ((10 + 110 * cone) * Math.PI) / 360;

const NUMBERS = ['power', 'soft', 'cone', 'x', 'y', 'z', 'tx', 'ty', 'tz'];

// The rig: the lights as they are set, and for each a slot of eased values the shaders read, so a light fades
// in and out, a slider glides, and a change of kind turns one into the other. changed: called after any change.
export function createRig(value, changed) {
  const list = readRig(value);
  const slots = Array.from({ length: MOST_LIGHTS }, () => ({ ...newLight(0), light: null, level: 0, rgb: [1, 1, 1], sun: 0, spot: 0 }));
  const snap = (slot) => {
    for (const key of NUMBERS) slot[key] = slot.light[key];
    slot.rgb = rgbOf(slot.light.colour);
    slot.sun = slot.light.kind === 'sun' ? 1 : 0;
    slot.spot = slot.light.kind === 'spot' ? 1 : 0;
  };
  // A free slot: the one that has faded the most.
  const take = (light) => {
    const slot = slots.filter((s) => !s.light).sort((a, b) => a.level - b.level)[0];
    slot.light = light;
    snap(slot);
    return slot;
  };
  const slotOf = (light) => slots.find((s) => s.light === light);
  for (const light of list) take(light).level = light.on ? 1 : 0;

  const rig = {
    list,
    slots,
    // The light whose controls show in the panel: one of the list, 'lamp' for the studio's own, or null.
    selected: null,
    get value() { return rigValue(list); },
    get full() { return list.length >= MOST_LIGHTS; },
    slotOf,
    select(light) {
      rig.selected = light;
      changed('select');
    },
    // A new light, or one that was removed (undo).
    add(light = newLight(list.length), at = list.length) {
      if (rig.full) return null;
      list.splice(at, 0, light);
      take(light);
      rig.selected = light;
      changed('list');
      return light;
    },
    // Returns a way to bring it back.
    remove(light) {
      const at = list.indexOf(light);
      if (at < 0) return null;
      list.splice(at, 1);
      slotOf(light).light = null;
      if (rig.selected === light) rig.selected = list[Math.min(at, list.length - 1)] ?? null;
      changed('list');
      return () => rig.add(light, Math.min(at, list.length));
    },
    // These lights in place of the ones there are (a scene opened): the old fade out as the new fade in.
    load(lights) {
      if (rigValue(lights) === rigValue(list)) return;
      for (const light of list.splice(0)) slotOf(light).light = null;
      for (const light of lights) {
        list.push(light);
        take(light);
      }
      rig.selected = null;
      changed('list');
    },
    // byHand: at once, under the pointer; otherwise the light glides there.
    edit(light, values, byHand = false) {
      Object.assign(light, values);
      const slot = slotOf(light);
      if (byHand && slot) for (const key of NUMBERS) if (key in values) slot[key] = values[key];
      changed('edit');
    },
    // Every frame. k: how far the eased values go this frame.
    ease(k) {
      for (const slot of slots) {
        const { light } = slot;
        slot.level += ((light?.on ? 1 : 0) - slot.level) * k;
        if (!light) continue;
        for (const key of NUMBERS) slot[key] += (light[key] - slot[key]) * k;
        rgbOf(light.colour).forEach((v, i) => { slot.rgb[i] += (v - slot.rgb[i]) * k; });
        slot.sun += ((light.kind === 'sun' ? 1 : 0) - slot.sun) * k;
        slot.spot += ((light.kind === 'spot' ? 1 : 0) - slot.spot) * k;
      }
    },
  };
  return rig;
}

// Near enough that the handles show themselves while the panel is away.
const NEAR = 90;
const SVG = 'http://www.w3.org/2000/svg';

// The lights in the scene: a numbered disc on each, drawn by the page over the canvas, so no file you save
// shows them. Drag a disc to move its light across the frame, scroll on it (or Page Up and Down) to bring it
// nearer or send it back, arrows for small steps, Delete to remove it. A spot has a second, smaller disc: what
// it looks at. A dashed ring says the light is behind the glass's middle. The chosen light shows its shape, as
// in Blender: a point its size, a spot its cone, a sun the way its light falls.
// camera(): the camera in use. free(): the part of the page they may be dragged in.
export function createLightHandles({ canvas, rig, camera, free, remove }) {
  const box = document.createElement('div');
  box.className = 'lights';
  const lines = document.createElementNS(SVG, 'svg');
  lines.setAttribute('class', 'light-lines');
  lines.setAttribute('aria-hidden', 'true');
  const shape = document.createElementNS(SVG, 'path');
  lines.append(shape);
  box.append(lines);
  canvas.after(box);

  const raycaster = new Raycaster();
  const plane = new Plane();
  const ndc = new Vector2();
  const world = new Vector3();
  const other = new Vector3();
  const normal = new Vector3();
  const hit = new Vector3();
  const turn = new Quaternion();
  const u = new Vector3();
  const v = new Vector3();
  const hand = { x: -1e4, y: -1e4 };
  let drag = null;
  let frame = null; // the canvas on the page, this frame

  const keepIn = (x, y) => {
    const f = free();
    return [Math.min(Math.max(x, f.left), f.right), Math.min(Math.max(y, f.top), f.bottom)];
  };
  const onPage = (p) => {
    other.copy(p).project(camera());
    return [frame.left + (other.x * 0.5 + 0.5) * frame.width, frame.top + (0.5 - other.y * 0.5) * frame.height];
  };
  // Move a light (or its aim) under a point of the page, at the depth it has now.
  function moveTo(light, aim, x, y) {
    const cam = camera();
    frame = canvas.getBoundingClientRect();
    ndc.set(((x - frame.left) / frame.width) * 2 - 1, 1 - ((y - frame.top) / frame.height) * 2);
    raycaster.setFromCamera(ndc, cam);
    plane.setFromNormalAndCoplanarPoint(cam.getWorldDirection(normal), lightPlace(light, cam, world, aim));
    if (!raycaster.ray.intersectPlane(plane, hit)) return;
    hit.applyQuaternion(turn.copy(cam.quaternion).invert());
    const [px, py] = [toUnit(hit.x, SPAN.x), toUnit(hit.y, SPAN.y)];
    rig.edit(light, aim ? { tx: px, ty: py } : { x: px, y: py }, true);
  }

  addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse') Object.assign(hand, { x: e.clientX, y: e.clientY }); }, { passive: true });

  function createHandle(light, aim) {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = aim ? 'light-handle aim' : 'light-handle';
    el.innerHTML = aim ? '<i class="light-ring"></i>' : '<i class="light-ring"></i><i class="light-disc"><b></b></i>';
    box.append(el);
    const at = { x: 0, y: 0 };
    const keys = aim ? ['tx', 'ty', 'tz'] : ['x', 'y', 'z'];
    const nudge = (key, by) => rig.edit(light, { [key]: clampUnit(Math.round((light[key] + by) * 1e4) / 1e4) }, true);
    const choose = () => { if (rig.selected !== light) rig.select(light); };

    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || drag) return;
      el.setPointerCapture(e.pointerId);
      el.classList.add('dragging');
      choose();
      // It moves from where it was grabbed, without jumping under the pointer.
      drag = { id: e.pointerId, dx: at.x - e.clientX, dy: at.y - e.clientY, x: e.clientX, y: e.clientY, moved: false };
    });
    el.addEventListener('pointermove', (e) => {
      if (drag?.id !== e.pointerId) return;
      if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 2) return;
      drag.moved = true;
      moveTo(light, aim, ...keepIn(e.clientX + drag.dx, e.clientY + drag.dy));
    });
    const release = (e) => {
      if (drag?.id !== e.pointerId) return;
      drag = null;
      el.classList.remove('dragging');
    };
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) el.addEventListener(type, release);
    el.addEventListener('click', choose);
    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      choose();
      nudge(keys[2], -e.deltaY * (e.ctrlKey ? 0.004 : 0.0007));
    }, { passive: false });
    el.addEventListener('keydown', (e) => {
      const d = e.shiftKey ? 0.05 : 0.005;
      const step = { ArrowLeft: [0, -d], ArrowRight: [0, d], ArrowUp: [1, d], ArrowDown: [1, -d], PageUp: [2, d * 4], PageDown: [2, -d * 4] }[e.key];
      if (step) nudge(keys[step[0]], step[1]);
      else if (!aim && (e.key === 'Delete' || e.key === 'Backspace')) remove(light);
      else return;
      e.preventDefault();
    });
    return { el, at, light, aim };
  }

  // The chosen light's shape, as one path of page pixels.
  function shapeOf(light, slot) {
    const cam = camera();
    const path = (points, closed) => points.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('') + (closed ? 'Z' : '');
    const ring = (centre, radius, a, b, n = 48) => Array.from({ length: n }, (_, i) => {
      const t = (i / n) * 2 * Math.PI;
      return onPage(hit.copy(centre).addScaledVector(a, Math.cos(t) * radius).addScaledVector(b, Math.sin(t) * radius));
    });
    lightPlace(slot, cam, world);
    if (light.kind === 'point') {
      u.setFromMatrixColumn(cam.matrixWorld, 0);
      v.setFromMatrixColumn(cam.matrixWorld, 1);
      return path(ring(world, radiusOf(slot.soft), u, v), true);
    }
    const from = world.clone();
    const to = light.kind === 'sun' ? new Vector3() : lightPlace(slot, cam, new Vector3(), true);
    const axis = to.clone().sub(from);
    const length = axis.length();
    if (length < 1e-3) return '';
    axis.divideScalar(length);
    u.set(0, 1, 0).applyQuaternion(cam.quaternion);
    if (Math.abs(u.dot(axis)) > 0.95) u.set(1, 0, 0).applyQuaternion(cam.quaternion);
    u.cross(axis).normalize();
    v.crossVectors(axis, u);
    if (light.kind === 'sun') {
      // Three parallel rays, towards the middle.
      const reach = Math.min(length * 0.72, 1.3);
      return [[0, 0], [0.24, 0], [-0.24, 0]].map(([a, b]) => {
        const start = from.clone().addScaledVector(u, a).addScaledVector(v, b);
        return path([onPage(start.clone().addScaledVector(axis, 0.18)), onPage(start.addScaledVector(axis, a ? reach * 0.7 : reach))]);
      }).join('');
    }
    // The cone, down to what it looks at: its circle, and its sides.
    const wide = Math.min(length * Math.tan(Math.min(halfCone(slot.cone), 1.35)), 3);
    const rim = ring(to, wide, u, v);
    const apex = onPage(from);
    return path(rim, true) + [0, 12, 24, 36].map((i) => path([apex, rim[i]])).join('');
  }

  let handles = [];
  return {
    get dragging() { return drag !== null; },
    // Put the keyboard on a light's handle.
    focus(light) { handles.find((h) => h.light === light && !h.aim)?.el.focus({ preventScroll: true }); },
    // The lights changed: a handle for each, and an aim for each (shown for a spot).
    sync() {
      const kept = handles.filter((h) => rig.list.includes(h.light));
      for (const h of handles) if (!kept.includes(h)) h.el.remove();
      handles = rig.list.flatMap((light) => [false, true].map((aim) => kept.find((h) => h.light === light && h.aim === aim) ?? createHandle(light, aim)));
      if (drag && !handles.some((h) => h.el.classList.contains('dragging'))) drag = null;
      for (const { el, light, aim } of handles) {
        const n = rig.list.indexOf(light) + 1;
        if (!aim) el.querySelector('b').textContent = n;
        el.setAttribute('aria-label', aim ? `What spot ${n} looks at. Drag, or use the arrows.`
          : `${light.kind} light ${n}. Drag or use the arrows to move it, Page Up and Page Down for depth, Delete to remove it.`);
      }
    },
    // Called every frame, after the camera moved. wanted: the lights may be handled now. out: the panel is
    // away, so the handles wait until the mouse comes near one.
    update(wanted, out) {
      box.classList.toggle('show', wanted && rig.list.length > 0);
      if (!wanted || !rig.list.length) return;
      const cam = camera();
      cam.updateMatrixWorld();
      frame = canvas.getBoundingClientRect();
      let near = !out || drag !== null || box.contains(document.activeElement);
      for (const { el, at, light, aim } of handles) {
        const slot = rig.slotOf(light);
        [at.x, at.y] = keepIn(...onPage(lightPlace(slot, cam, world, aim)));
        near ||= Math.hypot(hand.x - at.x, hand.y - at.y) < NEAR;
        const z = aim ? slot.tz : slot.z;
        el.style.transform = `translate(${at.x.toFixed(2)}px, ${at.y.toFixed(2)}px)`;
        el.style.setProperty('--near', (0.86 + 0.28 * z).toFixed(3));
        el.style.setProperty('--light', light.colour === 'white' ? '#f2f2f2' : light.colour);
        el.classList.toggle('behind', z < 0.5);
        el.classList.toggle('chosen', rig.selected === light);
        el.classList.toggle('off', !light.on);
        el.hidden = aim && (light.kind !== 'spot' || rig.selected !== light);
      }
      box.classList.toggle('away', !near);
      const chosen = rig.selected !== 'lamp' && rig.selected ? rig.selected : null;
      shape.setAttribute('d', chosen ? shapeOf(chosen, rig.slotOf(chosen)) : '');
    },
  };
}


