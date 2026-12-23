import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DataTexture,
  DoubleSide,
  LinearFilter,
  Group,
  Mesh,
  NormalBlending,
  RGBAFormat,
  SRGBColorSpace,
  ShaderMaterial,
  UnsignedByteType,
  Vector2,
  Vector3,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { glasses, rimOf } from './glass.js';
import { opacityGlsl } from './smoke.js';

// The glass's lines (the cube's 12 edges, the triangle's 6, the polygon's 30, the sphere's rings; glass.js), drawn as quads
// with analytic anti-aliasing, so they are smooth at any width without multisampling. Each edge is a plain stroke, one width from end to end, meeting the next
// edge with a round join.
//
// The edges belong to the scene: they take the smoke's light exactly as a grain would at the same
// place (the lamp's light falling off with distance, shaded by the smoke on its way in), go through the
// same exposure and film roll-off as the smoke, and smoke in front of an edge hides it as much as it
// hides the smoke behind it. They read the same opacity maps as the grains (smoke.js).

// The edge's own colour, sRGB, lit to at most about 0.98. Red is the reference clip's edge colour.
const colors = { white: new Color(1, 1, 1), red: new Color(0.82, 0.021, 0.105), off: new Color(1, 1, 1) };
// Any other edge colour is one picked in the panel (#rrggbb, read as a screen colour).
const picked = new Color();
const colourOf = (choice) => colors[choice] ?? (/^#[0-9a-f]{6}$/i.test(choice) ? picked.set(choice) : colors.white);
// The choice "smoke": the smoke's colours as one gradient (main.js edgeRamp), running down the cube, its
// first colour at the top. Read as screen colours, as a picked colour is.
export const RAMP = 256;

const vertexShader = /* glsl */ `
  attribute vec3 other;
  attribute float side;
  attribute float end;
  attribute float butt;
  uniform vec2 uResolution;
  uniform float uWidth;
  varying float vAcross;
  varying float vAlong;
  varying float vLength;
  varying float vHalf;
  varying vec3 vPoint;
  void main() {
    vec4 a = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    vec4 b = projectionMatrix * modelViewMatrix * vec4(other, 1.0);
    vec2 sa = a.xy / a.w * 0.5 * uResolution;
    vec2 sb = b.xy / b.w * 0.5 * uResolution;
    // One direction for the whole edge, start to end, so both ends agree which side is which and the
    // strip is a true rectangle (worked out from each end separately, it twisted into a bow tie).
    vec2 along = end < 0.5 ? normalize(sb - sa) : normalize(sa - sb);
    vec2 across = vec2(-along.y, along.x);

    // Half the width and a pixel for the soft edge, on both sides and past each end, so the round
    // joins have room.
    float reach = uWidth * 0.5 + 1.0;
    // A ring's short segments stop at their ends: round ends would overlap, and show as beads wherever
    // smoke in front makes the line see-through.
    float past = butt > 0.5 ? 0.0 : reach;
    vec2 s = sa + across * side * reach + along * past * (end < 0.5 ? -1.0 : 1.0);
    // w = 1 keeps every varying linear on screen, so distances stay in true pixels.
    gl_Position = vec4(s / (0.5 * uResolution), a.z / a.w, 1.0);

    float len = length(sb - sa);
    vAcross = side * reach;
    vAlong = end < 0.5 ? -past : len + past;
    vLength = len;
    vHalf = uWidth * 0.5;
    // Where along the edge this is, in the glass, for the light and the smoke in front of it.
    vPoint = (modelMatrix * vec4(position, 1.0)).xyz;
  }`;

const fragmentShader = /* glsl */ `
  uniform vec3 uColor;
  uniform sampler2D uRamp;
  uniform float uRampMix;
  uniform float uOpacity;
  uniform float uExposure;
  uniform vec3 uVeil;
  varying float vAcross;
  varying float vAlong;
  varying float vLength;
  varying float vHalf;
  varying vec3 vPoint;
  ${opacityGlsl}
  void main() {
    // Distance to the segment, with round ends, so two edges meet in one clean corner.
    float d = vAlong < 0.0 ? length(vec2(vAlong, vAcross))
            : vAlong > vLength ? length(vec2(vAlong - vLength, vAcross))
            : abs(vAcross);
    float core = (1.0 - smoothstep(vHalf - 0.5, vHalf + 0.5, d)) * min(vHalf * 2.0, 1.0);
    // The grains' light (0.06 + 0.94 x the lamp), with twice their ambient so an edge deep in shadow
    // still reads faintly; then the smoke's exposure and film roll-off (grade.js). At 0.75 an edge at
    // the cube's middle sits mid-curve like the smoke, so it brightens and darkens with the light as
    // much as the smoke does: about 0.93 nearest the lamp, 0.66 at the middle, 0.42 at the far corner.
    // Your lights light them too, in their colours.
    vec3 light = (vec3((0.12 + 0.94 * lampLight(vPoint)) * uLampLevel) + rigLight(vPoint, 0.0, vec3(0.0, 1.0, 0.0), 0.0)) * uExposure * 0.75;
    vec3 shade = 1.0 - exp(-light);
    shade = mix(shade, shade * shade * (3.0 - 2.0 * shade), 0.3);
    float a = clamp(core * seenThrough(vPoint) * uOpacity, 0.0, 1.0);
    // Lost in the light at the heart of the glass, while a page opens (main.js): x, y, radius in pixels.
    if (uVeil.z > 0.0) a *= smoothstep(0.55, 1.35, distance(gl_FragCoord.xy, uVeil.xy) / uVeil.z);
    if (a <= 0.002) discard;
    vec3 tint = uColor;
    if (uRampMix > 0.0) tint = mix(uColor, texture2D(uRamp, vec2(0.5 - 0.5 * vPoint.y, 0.5)).rgb, uRampMix);
    gl_FragColor = vec4(tint * shade, a);
  }`;

function edgeGeometry(a, b, butt = 0) {
  // Two vertices at each end, one either side of the line.
  const positions = [...a, ...a, ...b, ...b];
  const others = [...b, ...b, ...a, ...a];
  // Corners in order around the strip: start right, start left, end left, end right.
  const sides = [-1, 1, 1, -1];
  const ends = [0, 0, 1, 1];
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  geometry.setAttribute('other', new BufferAttribute(new Float32Array(others), 3));
  geometry.setAttribute('side', new BufferAttribute(new Float32Array(sides), 1));
  geometry.setAttribute('end', new BufferAttribute(new Float32Array(ends), 1));
  geometry.setAttribute('butt', new BufferAttribute(new Float32Array(4).fill(butt), 1));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  return geometry;
}

// A closed ring through these points, as one mesh.
const ringGeometry = (points) => mergeGeometries(points.map((p, i) => edgeGeometry(p, points[(i + 1) % points.length], 1)));

// lighting: from createLighting (smoke.js), shared with the grains.
export function createCube(lighting) {
  const ramp = new DataTexture(new Uint8Array(RAMP * 4).fill(255), RAMP, 1, RGBAFormat, UnsignedByteType);
  ramp.colorSpace = SRGBColorSpace;
  ramp.minFilter = ramp.magFilter = LinearFilter;
  ramp.needsUpdate = true;
  // DoubleSide: the strips are flat on the screen, so which way they wind must never hide them.
  const material = new ShaderMaterial({
    vertexShader, fragmentShader, side: DoubleSide,
    uniforms: {
      ...lighting.uniforms,
      uColor: { value: new Color() },
      uRamp: { value: ramp },
      uRampMix: { value: 0 },
      uOpacity: { value: 1 },
      uExposure: { value: 1 },
      uVeil: { value: new Vector3() },
      uWidth: { value: 1.4 },
      uResolution: { value: new Vector2(1, 1) },
    },
    transparent: true, depthTest: false, depthWrite: false, blending: NormalBlending,
  });

  const group = new Group();
  // Each glass's edges, built once; the one in use is the one showing.
  const shapes = Object.fromEntries(Object.entries(glasses).map(([name, glass]) => {
    const shape = new Group();
    const line = (geometry) => {
      const mesh = new Mesh(geometry, material);
      mesh.frustumCulled = false;
      shape.add(mesh);
      return mesh;
    };
    const edges = glass.edges.map(({ a, b, faces }) => ({ line: line(edgeGeometry(a, b)), faces }));
    glass.rings.forEach((points) => line(ringGeometry(points)));
    // The sphere's rim is the one line that follows the camera: a unit circle, turned to face it.
    const rim = glass.rim ? line(ringGeometry(glass.rim)) : null;
    shape.visible = false;
    group.add(shape);
    return [name, { group: shape, edges, rim, radius: glass.radius }];
  }));
  let edges = [];
  let shown = null;

  const color = colors.white.clone();
  let strength = 1;
  let rampMix = 0;
  const toCamera = new Vector3();
  const view = new Vector3();

  return {
    object: group,
    veil: material.uniforms.uVeil.value,
    // Show this glass's lines.
    setShape(name) {
      for (const [key, shape] of Object.entries(shapes)) shape.group.visible = key === name;
      shown = shapes[name];
      edges = shown.edges;
    },
    // Size of the output in device pixels, and the line width in device pixels.
    setOutput(width, height, lineWidth) {
      material.uniforms.uResolution.value.set(width, height);
      material.uniforms.uWidth.value = lineWidth;
    },
    // The smoke's colours for the choice "smoke": RAMP colours, top to bottom, as rgb bytes.
    setRamp(rgb) {
      const data = ramp.image.data;
      for (let i = 0; i < RAMP; i++) data.set(rgb.subarray(i * 3, i * 3 + 3), i * 4);
      ramp.needsUpdate = true;
    },
    // Called every frame with the edge choice, the camera and the smoke's exposure. dt = Infinity jumps
    // straight to the choice.
    update(choice, camera, dt, exposure) {
      const k = dt === Infinity ? 1 : 1 - Math.exp(-dt * 12);
      if (choice !== 'off') color.lerp(colourOf(choice), k);
      strength += ((choice === 'off' ? 0 : 1) - strength) * k;
      // Off fades the edges in the colours they wore.
      if (choice !== 'off') rampMix += ((choice === 'smoke' ? 1 : 0) - rampMix) * k;
      if (rampMix < 0.001) rampMix = 0;
      material.uniforms.uColor.value.copy(color);
      material.uniforms.uRampMix.value = rampMix;
      material.uniforms.uOpacity.value = strength;
      material.uniforms.uExposure.value = exposure;
      group.visible = strength > 0.005;
      if (shown.rim) {
        shown.rim.scale.setScalar(rimOf(shown.radius, camera, shown.rim.position));
        shown.rim.quaternion.copy(camera.quaternion);
      }
      camera.getWorldDirection(view).negate();
      const orthographic = camera.isOrthographicCamera;
      for (const { line, faces } of edges) {
        // A face looks at the camera when the camera is in front of its plane. Back edges are drawn
        // first, so the front ones always lie on top.
        const seen = faces.some(({ normal, at }) => (orthographic ? view.dot(normal) : toCamera.copy(camera.position).sub(at).dot(normal)) > 0);
        line.renderOrder = seen ? 2 : 1;
      }
    },
  };
}
