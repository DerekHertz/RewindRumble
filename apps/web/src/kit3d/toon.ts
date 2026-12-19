/**
 * Cel shading for the 2.5D kit: a three-band toon material driven by vertex/instance colours (so a whole
 * prop set merges into ONE draw call) plus an inverted-hull ink outline of constant on-screen width.
 */
import * as THREE from "three";
import { mergeGeometries, mergeVertices } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { INK } from "./look";

/** World units per screen pixel; the orthographic stage keeps this uniform for every outline. */
export const outlineUniform = { value: 0.06 };
/** Shared light: upper-right-front, matching the chibi cels. */
const LIGHT = new THREE.Vector3(0.55, 1, 0.25).normalize();

const COMMON_VERTEX = /* glsl */ `
  varying vec3 vColor;
  varying vec3 vNormalW;
  varying float vDeckDistance;
  varying vec3 vLocal;
  varying vec3 vNormalL;
  varying vec3 vObj;
  void main() {
    vObj = position;
    mat4 m = modelMatrix;
    vec3 lp = position;
    #ifdef USE_INSTANCING
      m = modelMatrix * instanceMatrix;
      lp = (instanceMatrix * vec4(position, 1.0)).xyz;
    #endif
    vColor = vec3(1.0);
    #ifdef USE_COLOR
      vColor *= color;
    #endif
    #ifdef USE_INSTANCING_COLOR
      vColor *= instanceColor;
    #endif
    vLocal = lp;
    vNormalL = normal;
    vDeckDistance = abs((m * vec4(position,1.)).y - .24);
    vNormalW = normalize(transpose(inverse(mat3(m))) * normal);
    gl_Position = projectionMatrix * viewMatrix * m * vec4(position, 1.0);
  }
`;

export const sceneTimeUniform = { value: 0 };
const TOON_BANDS = /* glsl */ `
  uniform vec3 uLight;
  vec3 toon(vec3 base, vec3 n) {
    // Colours above 1.0 are self-lit (fairy bulbs, glints): no banding.
    if (max(base.r, max(base.g, base.b)) > 1.01) return base * 0.76;
    float d = dot(normalize(n), uLight);
    vec3 plum = vec3(0.42, 0.30, 0.55);
    vec3 N = normalize(n);
    vec3 eye = vec3(viewMatrix[0].z,viewMatrix[1].z,viewMatrix[2].z);
    vec3 bounce = mix(vec3(1.,.65,.4),vec3(.66,.8,1.),N.y*.5+.5);
    vec3 band = d>.68 ? vec3(1.04) : d>.05 ? vec3(.88) : plum*1.24;
    float rim = pow(1.-clamp(dot(N,eye),0.,1.),3.)*smoothstep(-.4,.6,N.y);
    float gloss = step(.976,dot(N,normalize(eye+uLight)));
    float occlusion = mix(.15,1.,smoothstep(.0,.35,vDeckDistance)) * smoothstep(-1.,.2,N.y);
    return base*(band+.1*bounce)*mix(.78,1.,occlusion)+vec3(1.,.69,.32)*(.16*rim+.16*gloss);
  }
`;

export function makeToonMaterial(opts: { vertexColors?: boolean } = {}): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexColors: opts.vertexColors ?? true,
    uniforms: { uLight: { value: LIGHT } },
    vertexShader: COMMON_VERTEX,
    fragmentShader: /* glsl */ `
      varying vec3 vColor;
      varying vec3 vNormalW;
  varying float vDeckDistance;
      ${TOON_BANDS}
      void main() {
        gl_FragColor = vec4(toon(vColor, vNormalW), 1.0);
        #include <colorspace_fragment>
      }
    `,
  });
}

/**
 * Props on the QR slab: mode 0 = skyscraper (ink/cream window grid on the walls, solid roof), mode 1 = die
 * (pips per face). Works per-instance so a whole skyline is one draw call.
 */
export function makePropMaterial(mode: 0 | 1, base = 0): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uLight: { value: LIGHT },
      uMode: { value: mode },
      uInk: { value: new THREE.Color(INK) },
      uBase: { value: base },
    },
    vertexShader: COMMON_VERTEX,
    fragmentShader: /* glsl */ `
      uniform float uMode;
      uniform vec3 uInk;
      uniform float uBase;
      varying vec3 vObj;
      varying vec3 vColor;
      varying vec3 vNormalW;
  varying float vDeckDistance;
      varying vec3 vLocal;
      varying vec3 vNormalL;
      ${TOON_BANDS}
      float pip(vec2 uv, vec2 c) { return step(length(uv - c), 0.13); }
      void main() {
        vec3 n = vNormalL;
        vec3 base = vColor;
        float lum = dot(base, vec3(0.3, 0.59, 0.11));
        vec3 accent = lum > 0.35 ? uInk : vec3(0.96, 0.88, 0.74);
        if (uMode < 0.5) {
          if (n.y < 0.5) {
            float a = abs(n.x) > 0.5 ? vLocal.z : vLocal.x;
            float h = vLocal.y - uBase;
            float col = fract(a / 0.15 + 0.5);
            float row = fract(h / 0.2);
            float win = step(0.24, col) * step(col, 0.76) * step(0.3, row) * step(row, 0.78);
            // Solid plinth so a retracting tower lands as a clean module.
            win *= step(0.14, h);
            // Plinth, cap and rooftop box stay solid.
            win *= step(0.06, vObj.y) * step(vObj.y, 0.9);
            base = mix(base, accent, win);
          }
        } else {
          vec2 uv = (abs(n.y) > 0.5 ? vObj.xz : abs(n.x) > 0.5 ? vObj.zy : vObj.xy) + 0.5;
          float face = n.y > 0.5 ? 5.0 : abs(n.x) > 0.5 ? 2.0 : 3.0;
          float p = pip(uv, vec2(0.5));
          if (face != 3.0 && face != 5.0) p = 0.0;
          if (face >= 2.0) p += pip(uv, vec2(0.25, 0.25)) + pip(uv, vec2(0.75, 0.75));
          if (face >= 5.0) p += pip(uv, vec2(0.25, 0.75)) + pip(uv, vec2(0.75, 0.25));
          base = mix(base, uInk, clamp(p, 0.0, 1.0));
        }
        gl_FragColor = vec4(toon(base, vNormalW), 1.0);
        #include <colorspace_fragment>
      }
    `,
  });
}

/** Back-face hull pushed out along smoothed normals by a constant number of screen pixels. */
export function makeOutlineMaterial(px = 2.6, color: string = INK): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide,
    uniforms: { uWidth: outlineUniform, uPx: { value: px }, uColor: { value: new THREE.Color(color) } },
    vertexShader: /* glsl */ `
      uniform float uWidth;
      uniform float uPx;
      void main() {
        mat4 m = modelMatrix;
        #ifdef USE_INSTANCING
          m = modelMatrix * instanceMatrix;
        #endif
        vec3 n = normalize(transpose(inverse(mat3(m))) * normal);
        vec4 wp = m * vec4(position, 1.0);
        wp.xyz += n * uWidth * uPx;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      void main() {
        gl_FragColor = vec4(uColor, 1.0);
        #include <colorspace_fragment>
      }
    `,
  });
}

/** Smooth-normal copy of a geometry for the ink hull (no cracks at hard box corners). */
export function hullGeometry(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", geo.getAttribute("position").clone());
  if (geo.index) g.setIndex(geo.index.clone());
  const merged = mergeVertices(g, 1e-4);
  merged.computeVertexNormals();
  return merged;
}

const tmpColor = new THREE.Color();

/** Paints a flat vertex colour onto a (non-indexed or indexed) geometry; `glow` marks it self-lit. */
export function paint(geo: THREE.BufferGeometry, hex: string, glow = 1): THREE.BufferGeometry {
  tmpColor.set(hex);
  const count = geo.getAttribute("position").count;
  const arr = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    arr[i * 3] = tmpColor.r * glow;
    arr[i * 3 + 1] = tmpColor.g * glow;
    arr[i * 3 + 2] = tmpColor.b * glow;
  }
  geo.setAttribute("color", new THREE.BufferAttribute(arr, 3));
  return geo;
}

/** Positions a geometry in place (bakes the transform) and paints it. */
export function part(
  geo: THREE.BufferGeometry,
  hex: string,
  pos: [number, number, number],
  rot: [number, number, number] = [0, 0, 0],
  glow = 1,
): THREE.BufferGeometry {
  const m = new THREE.Matrix4().compose(
    new THREE.Vector3(...pos),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(...rot)),
    new THREE.Vector3(1, 1, 1),
  );
  const g = (geo.index ? geo.toNonIndexed() : geo).clone();
  g.deleteAttribute("uv");
  g.applyMatrix4(m);
  return paint(g, hex, glow);
}

export function merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const merged = mergeGeometries(parts, false);
  if (!merged) throw new Error("mergeGeometries failed (attribute mismatch)");
  return merged;
}

// ---------------------------------------------------------------------------
// Rigid "skinned" props: many independently moving bodies, ONE draw call
// ---------------------------------------------------------------------------

/** Max bodies one rigid mesh can carry (uniform mat4 array length). */
export const MAX_RIGID_BODIES = 16;

/** Shared per-body world matrices for a rigid mesh and its ink hull. */
export function rigidBodiesUniform(): { value: THREE.Matrix4[] } {
  return { value: Array.from({ length: MAX_RIGID_BODIES }, () => new THREE.Matrix4()) };
}

const RIGID_HEAD = /* glsl */ `
  attribute float aBody;
  uniform mat4 uBodies[${MAX_RIGID_BODIES}];
`;

/**
 * Toon material for a merged geometry whose vertices carry `aBody`: each vertex follows its body's matrix,
 * so a whole set of loose physics props (each its own Rapier body) draws in one call.
 */
export function makeRigidToonMaterial(bodies: { value: THREE.Matrix4[] }): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexColors: true,
    uniforms: { uLight: { value: LIGHT }, uBodies: bodies },
    vertexShader: /* glsl */ `
      ${RIGID_HEAD}
      varying vec3 vColor;
      varying vec3 vNormalW;
  varying float vDeckDistance;
      void main() {
        mat4 m = modelMatrix * uBodies[int(aBody + 0.5)];
        vColor = color;
        vDeckDistance = abs((m * vec4(position,1.)).y - .24);
    vNormalW = normalize(transpose(inverse(mat3(m))) * normal);
        gl_Position = projectionMatrix * viewMatrix * m * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 vColor;
      varying vec3 vNormalW;
  varying float vDeckDistance;
      ${TOON_BANDS}
      void main() {
        gl_FragColor = vec4(toon(vColor, vNormalW), 1.0);
        #include <colorspace_fragment>
      }
    `,
  });
}

/** Ink hull for a rigid mesh (same constant screen-width outline as `makeOutlineMaterial`). */
export function makeRigidOutlineMaterial(bodies: { value: THREE.Matrix4[] }, px = 2.4): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide,
    uniforms: { uWidth: outlineUniform, uPx: { value: px }, uColor: { value: new THREE.Color(INK) }, uBodies: bodies },
    vertexShader: /* glsl */ `
      ${RIGID_HEAD}
      uniform float uWidth;
      uniform float uPx;
      void main() {
        mat4 m = modelMatrix * uBodies[int(aBody + 0.5)];
        vec3 n = normalize(transpose(inverse(mat3(m))) * normal);
        vec4 wp = m * vec4(position, 1.0);
        wp.xyz += n * uWidth * uPx;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      void main() {
        gl_FragColor = vec4(uColor, 1.0);
        #include <colorspace_fragment>
      }
    `,
  });
}

/** Tags every vertex of `geo` with body index `body` (the `aBody` attribute rigid materials read). */
export function tagBody(geo: THREE.BufferGeometry, body: number): THREE.BufferGeometry {
  const n = geo.getAttribute("position").count;
  geo.setAttribute("aBody", new THREE.BufferAttribute(new Float32Array(n).fill(body), 1));
  return geo;
}

/** Smooth-normal ink hull that keeps each vertex's `aBody` (vertices only weld within one body). */
export function rigidHullGeometry(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", geo.getAttribute("position").clone());
  g.setAttribute("aBody", geo.getAttribute("aBody").clone());
  if (geo.index) g.setIndex(geo.index.clone());
  const merged = mergeVertices(g, 1e-4);
  merged.computeVertexNormals();
  return merged;
}
