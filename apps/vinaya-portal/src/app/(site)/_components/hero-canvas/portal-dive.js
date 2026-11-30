import { tokenHex } from '@vinaya/ui'

/* The portal: a hexagon opening in the brain's own wall that the camera flies through at the end of the dive
   (hero-scene.js, the `portal` option). Through it lies a world of its own, empty: nothing in it but a deep, soft
   glow, no fabric, no harness, no particles. The edge of the opening ripples like water.

   How it is drawn: while the portal is in play the outer scene (the hero) and the inner scene (the glow) are
   each rendered to an image, and one full-screen pass cuts the hexagon out of the outer image, shows the inner image
   through it, and warps and lights both in a band round the edge. Once the camera is through, only the inner scene is
   drawn. Colours are theme tokens only: the scenes' own, the rim in --ring (handed in as a number), and the inside's
   glow from the background toward --chart-2.

   When the opening is the shield itself (the portal test), it is made of the shield's own cells: as the opening's
   shape comes up to a cell, that same cell turns into the portal from its middle out to its own outline, so the
   opening grows cell by cell, never past the shield, and its edge is always whole cells. */

/* The opening's shape, shared by the composite and the cells' mask so both agree: two lumpy, rippling holes near the
   middle that run together, never past the shield's outline. Needs uOpen and uTime declared before it. */
const SHAPE = `
  /* signed distance (pixels) to a lumpy, rippling blob of radius ro round c; s varies its lumps, irr how lumpy */
  float blobDist(vec2 p, vec2 c, float ro, float s, float irr) {
    vec2 q = p - c;
    float th = atan(q.y, q.x);
    float lump = sin(th * 2.0 + 1.3 + s + uTime * 0.4) * 0.5 + sin(th * 3.0 - 0.7 + s * 1.7 - uTime * 0.55) * 0.35
      + sin(th * 5.0 + 2.1 + s * 0.6 + uTime * 0.8) * 0.2;
    float wob = (sin(th * 5.0 + s + uTime * 1.3) * 0.5 + sin(th * 9.0 + s - uTime * 2.1) * 0.3 + sin(th * 17.0 + uTime * 3.2) * 0.15)
      * ro * 0.06;
    return length(q) - ro * (1.0 + irr * lump) - wob;
  }
  /* the two blobs run together smoothly where they meet */
  float smin(float a, float b, float k) {
    float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
    return mix(b, a, h) - k * h * (1.0 - h);
  }
  /* signed distance (pixels) to the opening, p from the shield's centre on screen, r its outline's radius there. It
     opens as two holes near the middle, not one: the first at once, the second a moment later beside it, smaller,
     growing at its own pace, until they run together; each is a lumpy shape whose middle drifts and whose edge leads on
     some sides and lags on others, most uneven while it is small. Cut to the shield's outline: never past it. */
  float portalDist(vec2 p, float r) {
    if (uOpen <= 0.0) return 1e5;
    float oA = uOpen;
    float oB = pow(clamp((uOpen - 0.16) / 0.84, 0.0, 1.0), 1.3);
    float driftK = r * 0.06 * (1.0 - 0.6 * uOpen);
    vec2 drift = vec2(sin(uTime * 0.31 + 1.7), cos(uTime * 0.27 + 0.4));
    float dA = blobDist(p, vec2(-0.17, 0.08) * r + drift * driftK, r * oA, 0.0, mix(0.45, 0.12, oA));
    float dB = oB > 0.0
      ? blobDist(p, vec2(0.2, -0.1) * r - drift.yx * driftK, r * oB * 0.8, 2.3, mix(0.55, 0.15, oB))
      : 1e5;
    return max(smin(dA, dB, r * 0.04 + 4.0), length(p) - r * 0.985);
  }`

const COMPOSITE_VS = `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`
const COMPOSITE_FS = `
  uniform sampler2D tOuter; uniform sampler2D tInner;
  uniform vec2 uRes; uniform vec2 uCentre; uniform float uRadius; uniform float uInside; uniform float uTime;
  uniform vec3 uRim; uniform float uRimAlpha;
  uniform vec2 uPoly[6]; uniform float uN; uniform float uOpen; uniform float uWarp; uniform float uCircle;
  uniform sampler2D tMask; uniform float uMask; uniform float uCellPx; uniform float uClose; uniform vec3 uSpark;
  uniform float uDisc;
  varying vec2 vUv;
  /* signed distance (pixels) to a pointy-top hexagon of circumradius r */
  float hexDist(vec2 p, float r) {
    const vec3 k = vec3(-0.866025404, 0.5, 0.577350269);
    p = abs(p.yx);
    p -= 2.0 * min(dot(k.xy, p), 0.0) * k.xy;
    p -= vec2(clamp(p.x, -k.z * r, k.z * r), r);
    return length(p) * sign(p.y);
  }
  /* signed distance (pixels) to the convex polygon uPoly[0..uN), relative to the centre: an actual cell's outline */
  float polyDist(vec2 p) {
    float d = dot(p - uPoly[0], p - uPoly[0]);
    float s = 1.0;
    for (int i = 0; i < 6; i++) {
      if (float(i) >= uN) break;
      int j = i == 0 ? int(uN) - 1 : i - 1;
      vec2 vi = uPoly[i];
      vec2 vj = uPoly[0];
      for (int k = 0; k < 6; k++) if (k == j) vj = uPoly[k];
      vec2 e = vj - vi;
      vec2 w = p - vi;
      vec2 b = w - e * clamp(dot(w, e) / dot(e, e), 0.0, 1.0);
      d = min(d, dot(b, b));
      bvec3 c = bvec3(p.y >= vi.y, p.y < vj.y, e.x * w.y > e.y * w.x);
      if (all(c) || all(not(c))) s *= -1.0;
    }
    return s * sqrt(d);
  }
  /* the approach: a liquid flow over the whole screen, two sine fields folded into each other */
  vec2 flow(vec2 px, float t) {
    float a = sin(px.y * 0.011 + t * 1.1 + sin(px.x * 0.007 - t * 0.6) * 2.2);
    float b = sin(px.x * 0.009 - t * 0.9 + sin(px.y * 0.008 + t * 0.5) * 2.4);
    return vec2(a, b);
  }
  /* an image smeared along d, its three colours pulled apart, a few taps each for the blur */
  vec3 smear(sampler2D tex, vec2 uv, vec2 d) {
    vec3 c = vec3(0.0);
    for (int i = 0; i < 4; i++) {
      float k = 1.0 + float(i) * 0.4;
      c.r += texture2D(tex, uv + d * k).r;
      c.g += texture2D(tex, uv + d * (k + 0.6)).g;
      c.b += texture2D(tex, uv + d * (k + 1.2)).b;
    }
    return c / 4.0;
  }
${SHAPE}
  float wave(vec2 p, float t) {
    return sin(p.x * 0.045 + t * 1.7) * sin(p.y * 0.05 - t * 1.3) + 0.5 * sin(length(p) * 0.09 - t * 2.6);
  }
  void main() {
    vec2 px = vUv * uRes;
    vec2 p = px - uCentre;
    float r = max(uRadius, 0.0);
    vec2 dir = length(p) > 0.001 ? normalize(p) : vec2(0.0);
    if (uCircle > 0.5) {
      /* The whole shield as the portal, opened by its own cells (the mask, drawn from them: uMask). Each cell, as the
         opening's shape reaches it, turns into the portal from its middle out, up to its own outline and no further:
         the same hexagon; once it has turned, it reaches over the gap to the turned cells beside it, so turned cells
         run together with no gap, while the cells not turned keep their outlines. Inside a turned cell is the
         portal's substance, the world beyond. Round the opening's edge, on both sides of it, within about a third of a cell,
         reality bends: this side's world flows like liquid and splits its colours, the edge itself moves, and just
         inside it this side's world fades into the world beyond. Beyond that band nothing changes. Once the camera is close, the
         middle of the opening is solid whatever the mask says (cells the camera has passed); once through, the whole
         screen is the world beyond. Without a mask (no shield) the shape itself is the opening. */
      float dd = portalDist(p, r);
      float ring = max(r * uOpen * 0.12, 6.0);
      float shape = (1.0 - smoothstep(-ring, -ring * 0.15, dd)) * step(0.001, uOpen);
      float core = 1.0 - smoothstep(-ring - uCellPx * 1.9, -uCellPx * 1.7, dd);
      float solid = core * shape * uClose;
      float hole0 = uMask > 0.5 ? max(texture2D(tMask, vUv).r, solid) : shape;
      vec2 fl = flow(px, uTime);
      /* the band where reality bends: within about a third of a cell of the opening's edge, on both sides of it, wherever the
         edge runs (the mask blurred: 1 on the edge, 0 well inside or outside) */
      float band = 0.0;
      if (uMask > 0.5) {
        float reach = max(6.0, uCellPx * 0.3);
        float sum = 0.0;
        for (int i = 0; i < 8; i++) {
          float a = float(i) * 0.785398 + 0.3;
          vec2 o = vec2(cos(a), sin(a)) * reach / uRes;
          sum += texture2D(tMask, vUv + o).r + texture2D(tMask, vUv + o * 0.5).r;
        }
        float mb = (sum + 2.0 * hole0) / 18.0;
        band = clamp(4.0 * mb * (1.0 - mb), 0.0, 1.0) * (1.0 - uInside);
      }
      /* a plain round opening (uDisc: the intelligence's ring): open to uOpen of the radius, its edge rippling, and
         reality bending in a band round that edge */
      if (uDisc > 0.5) {
        float rr0 = length(p);
        float edgeR = r * uOpen;
        shape = (1.0 - smoothstep(edgeR - 2.0, edgeR + 2.0, rr0 + wave(p, uTime) * 3.0 * uOpen)) * step(0.001, uOpen);
        band = (1.0 - smoothstep(0.0, max(8.0, r * 0.14), abs(rr0 - edgeR))) * (1.0 - uInside) * step(0.001, uOpen);
      }
      /* the edge itself moves like liquid */
      float hole = uMask > 0.5 ? max(texture2D(tMask, vUv + fl * band * 0.012).r, solid) : shape;
      /* Round the edge, as in the reference: this side's world (the cells' lines, the harness) streaks round the
         opening and splits into its colours, red, green and blue each pulled a different way, and fine sparks run
         round it, their colours split too. One look per colour, no copies. */
      vec3 outer = texture2D(tOuter, vUv).rgb;
      if (band > 0.002) {
        vec2 tang = vec2(-dir.y, dir.x);
        vec2 d = (tang * (0.022 + 0.014 * fl.x) + fl * 0.012 + dir * 0.006) * band;
        outer = vec3(texture2D(tOuter, vUv + d).r, texture2D(tOuter, vUv + d * 1.6).g, texture2D(tOuter, vUv + d * 2.3).b)
          * (1.0 + 0.6 * band);
        /* the sparks: short streaks along the edge, drifting round it, each colour a step apart */
        float ang = atan(p.y, p.x);
        float rr = length(p);
        float lane = floor(rr / max(3.0, uCellPx * 0.05));
        vec3 spark = vec3(0.0);
        for (int c = 0; c < 3; c++) {
          float a = (ang + float(c) * 0.012 * band) / 6.2832 * 140.0 + uTime * (0.6 + 0.4 * sin(lane * 1.7));
          float h = fract(sin(dot(vec2(floor(a), lane), vec2(127.1, 311.7))) * 43758.5453);
          float on = step(0.9, h) * smoothstep(0.0, 0.3, fract(a)) * (1.0 - smoothstep(0.3, 1.0, fract(a)));
          spark[c] = on;
        }
        /* toward the ink, colour by colour: light sparks on a dark page, dark ones on a light page */
        outer = mix(outer, uSpark, clamp(spark * band * band * 0.9, 0.0, 1.0));
      }
      vec2 di = fl * (0.004 + 0.02 * uInside) * uWarp;
      vec3 inner = smear(tInner, vUv + di, di * 0.6);
      /* just inside the edge this side's world still shows through, bent, fading into the world beyond */
      float through = hole * (1.0 - 0.75 * band);
      gl_FragColor = vec4(mix(outer, inner, max(through, uInside)), 1.0); // display colours already, as below
      return;
    }
    float d = uN > 2.5 ? polyDist(p) : hexDist(p, r);
    /* the watery band round the edge: widest just outside it, fading both ways */
    float band = 18.0 + r * 0.45;
    /* inside the opening only: outside it the world stays exactly as it is */
    float inEdge = 1.0 - smoothstep(-1.0, 1.0, d);
    float near = (1.0 - smoothstep(0.0, band, abs(d))) * uOpen * inEdge;
    vec2 warp = (dir * wave(p, uTime) + vec2(wave(p.yx + 31.0, uTime), wave(p + 57.0, uTime)) * 0.6) * near;
    vec2 off = warp * (0.004 + 0.012 * near) ;
    /* a soft blur inside the band: a few taps along the warp */
    vec3 outer = vec3(0.0);
    vec3 inner = vec3(0.0);
    for (int i = -2; i <= 2; i++) {
      vec2 o = off * (1.0 + float(i) * 0.6 * near);
      outer += texture2D(tOuter, vUv + o).rgb;
      inner += texture2D(tInner, vUv - o * 0.6).rgb;
    }
    outer /= 5.0;
    inner /= 5.0;
    /* as the camera comes in, what is seen through the opening starts to move like liquid, blurs and splits its
       colours, and the world inside opens through it; outside the opening nothing changes. Once the camera is
       through, the whole screen is inside, and the ripple settles there */
    float ins = 1.0 - smoothstep(-max(r * 0.25, 6.0), 0.0, d);
    float pw = mix(ins, 1.0, uInside) * uWarp;
    /* just inside the rim the world round the opening is drawn in, stretched into streaks that split their colours,
       fading toward the middle, where the world inside shows, blurred */
    float eb = ins * exp(min(d, 0.0) / max(r * 0.3, 4.0)) * (1.0 - uInside);
    if (pw > 0.002) {
      vec2 dw = flow(px, uTime) * pw * 0.03 + dir * pw * (0.006 + 0.06 * eb);
      outer = mix(outer, smear(tOuter, vUv + off, dw), smoothstep(0.0, 0.08, pw));
      inner = mix(inner, smear(tInner, vUv - off * 0.6, dw), smoothstep(0.0, 0.08, pw));
    }
    float hole = 1.0 - smoothstep(-1.5, 1.5, d + wave(p, uTime) * near * 3.0);
    vec3 col = mix(outer, inner, max(hole * uOpen * (1.0 - 0.85 * eb * uWarp), uInside));
    /* light along the rim */
    col += uRim * uRimAlpha * exp(-abs(d) / (3.0 + r * 0.02)) * (1.0 - uInside) * inEdge;
    gl_FragColor = vec4(col, 1.0); // the two images already hold display colours: no second conversion
  }`

/* The cells' mask: the shield's cells drawn flat, each a fan round its middle (aR 0 there, 1 at its full corner), into
   an image the composite reads. A cell's drawn outline lies at aR = uInset. Red: the part of the cell that has turned
   into the portal, a hexagon growing from its middle out to that outline and then over the gap to the cell's whole
   outline. Only the near half of the shield is drawn: the far half would cover the same
   disc a second time. */
const MASK_VS = `
  uniform vec2 uRes; uniform vec2 uCentre; uniform float uRadius; uniform float uOpen; uniform float uTime;
  uniform float uCellR;
  attribute vec3 aCell; attribute float aR; attribute float aRnd;
  varying float vR; varying float vF;
  ${SHAPE}
  void main() {
    vec4 mvC = modelViewMatrix * vec4(aCell, 1.0);
    float facing = dot(normalize(normalMatrix * aCell), normalize(-mvC.xyz));
    vR = aR;
    vF = 0.0;
    if (facing < 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
    vec4 clipC = projectionMatrix * mvC;
    float f = 1.0;
    if (clipC.w > 0.0) {
      vec2 sc = (clipC.xy / clipC.w * 0.5 + 0.5) * uRes;
      float cellPx = uCellR * projectionMatrix[1][1] / clipC.w * uRes.y * 0.5;
      /* how far inside the opening's shape this cell's middle is, in cells, a little different for each cell */
      float s = (-portalDist(sc - uCentre, uRadius)) / cellPx + (aRnd - 0.5) * 1.4;
      f = smoothstep(-0.6, 0.9, s);
    }
    vF = f;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }`
const MASK_FS = `
  uniform float uInset;
  varying float vR; varying float vF;
  void main() {
    /* out to the drawn outline first, then on over the gap to the cell's whole outline, so two turned cells side by
       side meet with no gap between them */
    float edge = vF < 0.8 ? vF / 0.8 * uInset : mix(uInset, 1.0, (vF - 0.8) / 0.2);
    float fw = max(fwidth(vR), 0.002);
    /* a fully turned cell fills to its very edge, unsoftened, so no seam shows where it meets the next one */
    float gone = vF <= 0.0 ? 0.0 : edge >= 0.999 ? 1.0 : 1.0 - smoothstep(edge - fw, edge + fw, vR);
    gl_FragColor = vec4(gone, 0.0, 0.0, 1.0);
  }`

/* Through the opening the world inside is the page's own background, flat. Once the camera is through, a deep radial
   glow comes up as the dive goes on (render's `glowOn`, 0..1): the background at the edges, brightening toward the
   middle with a touch of --chart-2 (the theme's blue), at most GLOW_MIX of it, falling off over GLOW_REACH of the
   screen's height */
const GLOW_TOKEN = '--chart-2'
const GLOW_MIX = 0.09
const GLOW_REACH = 0.75
const GLOW_VS = `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = vec4(position.xy, 0.9999, 1.0); }`
const GLOW_FS = `
  uniform vec3 uBg; uniform vec3 uGlow; uniform vec2 uRes; uniform float uOn;
  varying vec2 vUv;
  void main() {
    vec2 p = (vUv - 0.5) * vec2(uRes.x / uRes.y, 1.0);
    float d = length(p) / ${GLOW_REACH.toFixed(2)};
    float g = exp(-d * d * 2.2) * ${GLOW_MIX.toFixed(2)} * uOn;
    gl_FragColor = vec4(mix(uBg, uGlow, g), 1.0);
    #include <colorspace_fragment>
  }`

/* the sparks are in the ink: they show on the shield, which is in the page's background, in either scheme */
const sparkHex = () => tokenHex('--foreground')

/* `shield`, when given ({ group, cells, tiles, cellRadius }, cosmos.js buildShield, or a function returning it), is the
   shell of cells the opening is made of: it then opens cell by cell (the mask above) */
export function buildPortal(THREE, { renderer, background, shield = null }) {
  const size = new THREE.Vector2()
  renderer.getDrawingBufferSize(size)
  /* Each image is drawn exactly as the screen would be: three writes a plain render target in linear colour, so every
     material that converts to display colour (the harness's, the cosmos's) would come out darker in the dive than
     before it, while the shaders that write display values directly would not. Marked as an output target in display
     colour (sRGB), three draws into it as it draws to the screen, and the images hold display colours throughout. */
  const target = () => {
    const rt = new THREE.WebGLRenderTarget(size.x, size.y, {
      samples: 4,
      type: THREE.HalfFloatType,
      depthBuffer: true,
      colorSpace: THREE.SRGBColorSpace
    })
    rt.isXRRenderTarget = true
    return rt
  }
  const rtOuter = target()
  const rtInner = target()
  /* the cells' mask: plain data, not colour */
  const rtMask = new THREE.WebGLRenderTarget(size.x, size.y, { samples: 4 })

  /* the world inside: only the glow */
  const inner = new THREE.Scene()
  const lin = (hex) => new THREE.Color().setHex(hex, THREE.SRGBColorSpace)
  const glow = new THREE.Mesh(
    new THREE.PlaneGeometry(2, 2),
    new THREE.ShaderMaterial({
      uniforms: {
        uBg: { value: lin(background) },
        uGlow: { value: lin(tokenHex(GLOW_TOKEN)) },
        uOn: { value: 0 },
        uRes: { value: new THREE.Vector2(size.x, size.y) }
      },
      vertexShader: GLOW_VS,
      fragmentShader: GLOW_FS,
      depthWrite: false
    })
  )
  glow.frustumCulled = false
  glow.renderOrder = -1
  inner.add(glow)

  const quad = new THREE.Mesh(
    new THREE.PlaneGeometry(2, 2),
    new THREE.ShaderMaterial({
      uniforms: {
        tOuter: { value: rtOuter.texture },
        tInner: { value: rtInner.texture },
        uRes: { value: new THREE.Vector2(size.x, size.y) },
        uCentre: { value: new THREE.Vector2() },
        uRadius: { value: 0 },
        uInside: { value: 0 },
        uTime: { value: 0 },
        uRim: { value: new THREE.Color() },
        uRimAlpha: { value: 0 },
        uPoly: { value: Array.from({ length: 6 }, () => new THREE.Vector2()) },
        uN: { value: 0 },
        uOpen: { value: 1 },
        uWarp: { value: 0 },
        uCircle: { value: 0 },
        tMask: { value: rtMask.texture },
        uMask: { value: 0 },
        uCellPx: { value: 0 },
        uClose: { value: 0 },
        /* the sparks round the opening's edge: the ink (display colour) */
        uSpark: { value: new THREE.Color().setHex(sparkHex(), THREE.LinearSRGBColorSpace) },
        uDisc: { value: 0 }
      },
      vertexShader: COMPOSITE_VS,
      fragmentShader: COMPOSITE_FS,
      depthTest: false,
      depthWrite: false
    })
  )
  quad.frustumCulled = false
  const quadScene = new THREE.Scene()
  quadScene.add(quad)
  const quadCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)
  const u = quad.material.uniforms

  /* the cells as a flat mesh, each a fan from its middle to its outline, drawn where the shield is */
  const maskScene = new THREE.Scene()
  let maskMesh = null
  let cells = null
  /* built the first time it is needed: the shield may not exist yet when the portal is built */
  function ensureMask() {
    if (maskMesh || !shield) return maskMesh
    cells = typeof shield === 'function' ? shield() : shield
    if (!cells) return null
    const pos = []
    const aCell = []
    const aR = []
    const aRnd = []
    cells.tiles.forEach((tile, i) => {
      const c = cells.cells[i]
      const rnd = (Math.sin(i * 12.9898 + 4.1) * 43758.5453) % 1
      for (let j = 0; j < tile.length; j++) {
        const a = tile[j]
        const b = tile[(j + 1) % tile.length]
        for (const [v, r] of [
          [c, 0],
          [a, 1],
          [b, 1]
        ]) {
          pos.push(v.x, v.y, v.z)
          aCell.push(c.x, c.y, c.z)
          aR.push(r)
          aRnd.push(Math.abs(rnd))
        }
      }
    })
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
    geo.setAttribute('aCell', new THREE.Float32BufferAttribute(aCell, 3))
    geo.setAttribute('aR', new THREE.Float32BufferAttribute(aR, 1))
    geo.setAttribute('aRnd', new THREE.Float32BufferAttribute(aRnd, 1))
    maskMesh = new THREE.Mesh(
      geo,
      new THREE.ShaderMaterial({
        uniforms: {
          uRes: u.uRes,
          uCentre: u.uCentre,
          uRadius: u.uRadius,
          uOpen: u.uOpen,
          /* still: which cells have turned depends on the scroll alone, never on time, so cells never open and close
             while the page is still */
          uTime: { value: 0 },
          uCellR: { value: cells.cellRadius },
          /* just inside the drawn outline, so the outline itself stays */
          uInset: { value: (cells.inset ?? 0.82) * 0.96 }
        },
        vertexShader: MASK_VS,
        fragmentShader: MASK_FS,
        side: THREE.DoubleSide,
        depthTest: false,
        depthWrite: false,
        blending: THREE.NoBlending
      })
    )
    maskMesh.frustumCulled = false
    maskMesh.matrixAutoUpdate = false
    maskScene.add(maskMesh)
    return maskMesh
  }
  const MASK_EMPTY = new THREE.Color(0, 0, 0) // the mask's empty value: data, not a colour
  const savedClear = new THREE.Color()
  const scaleW = new THREE.Vector3()
  function drawMask(camera) {
    cells.group.updateWorldMatrix(true, false)
    maskMesh.matrix.copy(cells.group.matrixWorld)
    maskMesh.material.uniforms.uCellR.value = cells.cellRadius * cells.group.getWorldScale(scaleW).x
    maskMesh.matrixWorldNeedsUpdate = true
    renderer.getClearColor(savedClear)
    const alpha = renderer.getClearAlpha()
    renderer.setClearColor(MASK_EMPTY, 1)
    renderer.setRenderTarget(rtMask)
    renderer.clear(true, false, false)
    renderer.render(maskScene, camera)
    renderer.setClearColor(savedClear, alpha)
  }

  function resize() {
    renderer.getDrawingBufferSize(size)
    if (rtOuter.width === size.x && rtOuter.height === size.y) return
    rtOuter.setSize(size.x, size.y)
    rtInner.setSize(size.x, size.y)
    rtMask.setSize(size.x, size.y)
    u.uRes.value.set(size.x, size.y)
    glow.material.uniforms.uRes.value.set(size.x, size.y)
  }
  resize()

  /* draw a frame: `centre` and `radius` are the opening's on screen, in device pixels from the bottom left;
     `poly`, when given, is its actual outline there (3 to 6 corners, in order), which then replaces the hexagon, and
     `circle`, when set, makes it a circle of `radius` instead (the whole shield, as the portal test's dive sees it);
     `open` (0..1) how far the world inside shows through it; `warp` (0..1) how far the screen round it ripples;
     `inside` 1 once the camera is through (the outer scene is then not drawn at all); `glowOn` (0..1) how far the
     glow inside has come up, once through; `cellPx` about the largest a shield cell looks on screen (device pixels);
     `close` (0..1) how near the camera is to the shield, by which the opening's middle turns solid */
  function render({
    outer,
    camera,
    centre,
    radius,
    poly,
    circle = false,
    disc = false,
    open = 1,
    warp = 0,
    inside,
    glowOn = 0,
    cellPx = 0,
    close = 0,
    rim,
    rimAlpha,
    time
  }) {
    resize()
    if (inside < 1) {
      renderer.setRenderTarget(rtOuter)
      renderer.render(outer, camera)
    }
    glow.material.uniforms.uOn.value = inside >= 1 ? glowOn : 0
    renderer.setRenderTarget(rtInner)
    renderer.render(inner, camera)
    u.uCentre.value.set(centre.x, centre.y)
    u.uRadius.value = radius
    u.uN.value = poly ? poly.length : 0
    u.uOpen.value = poly || circle ? open : 1
    u.uCircle.value = circle ? 1 : 0
    u.uWarp.value = warp
    for (const [i, v] of (poly ?? []).entries()) u.uPoly.value[i].set(v.x - centre.x, v.y - centre.y)
    u.uInside.value = inside
    u.uTime.value = time
    u.uCellPx.value = cellPx
    u.uClose.value = close
    u.uDisc.value = disc ? 1 : 0
    u.uMask.value = circle && !disc && inside < 1 && ensureMask() ? 1 : 0
    if (u.uMask.value > 0) drawMask(camera)
    renderer.setRenderTarget(null)
    u.uRim.value.setHex(rim, THREE.LinearSRGBColorSpace) // a display colour, like the two images
    u.uRimAlpha.value = rimAlpha
    renderer.render(quadScene, quadCamera)
  }

  return {
    render,
    retheme(bg) {
      glow.material.uniforms.uBg.value.copy(lin(bg))
      glow.material.uniforms.uGlow.value.copy(lin(tokenHex(GLOW_TOKEN)))
      u.uSpark.value.setHex(sparkHex(), THREE.LinearSRGBColorSpace)
    },
    dispose() {
      rtOuter.dispose()
      rtInner.dispose()
      rtMask.dispose()
      maskMesh?.geometry.dispose()
      maskMesh?.material.dispose()
      quad.geometry.dispose()
      quad.material.dispose()
      glow.geometry.dispose()
      glow.material.dispose()
    }
  }
}
