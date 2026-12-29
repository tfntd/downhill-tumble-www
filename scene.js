// The start of a run, as the game lays it out: the mountain around a skier who waits at the top. scene.bin holds it,
// gzipped: the length of a JSON list of parts, that list, and then each part's corners and triangles (see unpack).
(async () => {
  const canvas = document.getElementById('view');
  const box = document.getElementById('scene');
  const room = document.getElementById('room'); // what the words leave free for the skier

  /** The still picture that is there while the scene loads stays for good. */
  function giveUp() {
    canvas.remove();
    box.classList.remove('live');
  }

  const gl = canvas.getContext('webgl2', { antialias: true, alpha: false });
  if (!gl) return giveUp();
  canvas.addEventListener('webglcontextlost', giveUp);

  // ---- Shaders

  const VERTEX = `#version 300 es
    layout(location = 0) in vec3 corner;
    layout(location = 1) in vec3 normal;
    layout(location = 2) in vec4 colour;
    uniform mat4 model, camera, sunView;
    uniform vec4 part; // where it starts, and its size
    out vec3 at, facing, rest;
    out vec4 tint, shade;
    void main() {
      rest = corner * part.w + part.xyz;
      vec4 world = model * vec4(rest, 1);
      at = world.xyz;
      facing = mat3(model) * normal;
      tint = colour;
      shade = sunView * vec4(at + normalize(facing) * 0.06, 1);
      gl_Position = camera * world;
    }`;

  const FRAGMENT = `#version 300 es
    precision highp float;
    precision highp sampler2DShadow;
    in vec3 at, facing, rest;
    in vec4 tint, shade;
    uniform vec3 eye, sun;
    uniform int kind; // 0 is anything painted, 1 is fur, 2 is snow
    uniform vec3 haze;
    uniform sampler2DShadow shadows;
    out vec4 result;

    float speck(vec3 p) {
      p = fract(p * vec3(0.1031, 0.1030, 0.0973));
      p += dot(p, p.yxz + 33.33);
      return fract((p.x + p.y) * p.z);
    }
    float noise(vec3 p) {
      vec3 i = floor(p), f = fract(p);
      f = f * f * (3.0 - 2.0 * f);
      return mix(
        mix(mix(speck(i), speck(i + vec3(1, 0, 0)), f.x), mix(speck(i + vec3(0, 1, 0)), speck(i + vec3(1, 1, 0)), f.x), f.y),
        mix(mix(speck(i + vec3(0, 0, 1)), speck(i + vec3(1, 0, 1)), f.x), mix(speck(i + vec3(0, 1, 1)), speck(i + vec3(1, 1, 1)), f.x), f.y), f.z);
    }
    float hash(vec2 p) {
      p = fract(p * vec2(0.1031, 0.1130));
      p += dot(p, p.yx + 33.33);
      return fract((p.x + p.y) * p.x * 7.31);
    }
    float speckle(vec2 p) {
      vec2 i = floor(p), f = p - i;
      f = f * f * (3.0 - 2.0 * f);
      return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
    }
    // The game's patches on the snow: at most one in each square of a grid, with a wavy edge.
    float patches(vec2 p, vec3 many, float footprint) {
      float side = many.z * 3.0;
      vec2 q = p / side, cell = floor(q);
      if (hash(cell + 7.7) >= many.x) return 0.0;
      float radius = mix(many.y, many.z, hash(cell + 19.1));
      vec2 v = (q - cell - 0.5) * side - (vec2(hash(cell + 41.3), hash(cell + 73.9)) * 2.0 - 1.0) * (side * 0.5 - radius * 1.45);
      float far = length(v), turn = hash(cell + 97.7) * 6.2832;
      vec2 u = v / max(far, 1e-3);
      vec2 two = vec2(u.x * u.x - u.y * u.y, 2.0 * u.x * u.y);
      vec2 three = vec2(two.x * u.x - two.y * u.y, two.x * u.y + two.y * u.x);
      float edge = radius * (1.0 + 0.26 * dot(two, vec2(cos(turn), sin(turn))) + 0.18 * dot(three, vec2(cos(turn * 5.0), sin(turn * 5.0))));
      float blur = 0.10 * radius + 0.7 * footprint;
      return smoothstep(blur, -blur, far - edge) * (1.0 - smoothstep(0.3, 0.9, footprint / side));
    }

    void main() {
      vec3 n = normalize(facing), v = normalize(eye - at), h = normalize(sun + v);
      vec3 base = tint.rgb;
      float gloss = 1.0 - tint.a;
      if (kind == 1) {
        float fur = smoothstep(0.2, 0.5, tint.a);
        vec3 lie = mix(vec3(26.0, 150.0, 150.0), vec3(130.0, 20.0, 130.0), smoothstep(0.7, 0.95, tint.a)) * 0.45;
        float lock_ = noise((rest + 9.0) * lie * 0.36), hair = noise((rest + 9.0) * lie + lock_ * 2.0);
        vec3 fine = fwidth(rest * lie);
        float size = max(fine.x, max(fine.y, fine.z));
        base *= 1.0 + fur * ((lock_ - 0.5) * 0.45 * (1.0 - smoothstep(0.25, 0.8, size * 0.36)) + (hair - 0.5) * 0.5 * (1.0 - smoothstep(0.25, 0.8, size)));
        gloss = 0.6 * (1.0 - fur);
      } else if (kind == 2) {
        vec2 p = at.xz;
        float footprint = max(fwidth(p.x), fwidth(p.y));
        float grain = (speckle(p * vec2(1.6, 0.9) + 90.0) - 0.5) * (1.0 - smoothstep(0.3, 1.2, footprint));
        p += vec2(211.0, 347.0);
        float bright = patches(mat2(0.921, 0.389, -0.389, 0.921) * p, vec3(0.75, 1.2, 4.0), footprint);
        float dirty = patches(mat2(0.292, 0.956, -0.956, 0.292) * p, vec3(0.5, 0.4, 1.7), footprint);
        float ice = patches(mat2(0.697, -0.717, 0.717, 0.697) * p, vec3(0.6, 0.7, 2.6), footprint) * (1.0 - dirty);
        base *= 0.80 + 0.12 * grain;
        base = mix(base, vec3(0.97, 0.98, 1.0), bright * 0.8);
        base = mix(base, vec3(0.90, 0.95, 1.0), ice * 0.6);
        base = mix(base, base * vec3(0.74, 0.70, 0.64), dirty * 0.8);
        gloss = 0.7 * ice;
      }

      float lit = 0.0;
      vec3 s = shade.xyz * 0.5 + 0.5;
      for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++) lit += texture(shadows, vec3(s.xy + vec2(x, y) / float(textureSize(shadows, 0).x), s.z - 0.0005));
      vec2 edge = abs(shade.xy);
      lit = mix(lit / 9.0, 1.0, smoothstep(0.85, 0.98, max(edge.x, edge.y)));

      float straight = max(0.0, dot(n, sun)) * lit;
      vec3 sky = mix(vec3(0.62, 0.68, 0.78), vec3(0.66, 0.86, 1.18), n.y * 0.5 + 0.5);
      vec3 light = base * (vec3(2.55, 2.36, 2.08) * straight + sky * (kind == 2 ? 1.0 : 1.35));
      float rim = pow(1.0 - max(0.0, dot(n, v)), 4.0);
      light += vec3(1.0, 0.95, 0.88) * pow(max(0.0, dot(n, h)), mix(14.0, 90.0, gloss)) * mix(0.03, 1.1, gloss) * straight;
      light += vec3(0.5, 0.68, 0.9) * rim * mix(0.03, 0.3, gloss);

      light *= 0.40;
      light = light * (2.51 * light + 0.03) / (light * (2.43 * light + 0.59) + 0.14);
      light = pow(clamp(light, 0.0, 1.0), vec3(1.0 / 2.2));
      light = mix(vec3(dot(light, vec3(0.30, 0.59, 0.11))), light, 1.15);
      // The haze of a clear day begins 60 metres away.
      float clear = exp(-0.0065 * max(0.0, length(eye - at) - 60.0));
      result = vec4(mix(haze, clamp(light, 0.0, 1.0), clear), 1);
    }`;

  // The sky, on one triangle that covers the view, with a sun larger than life.
  const ABOVE = `#version 300 es
    uniform mat4 out_;
    out vec3 way;
    void main() {
      vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
      vec4 far = out_ * vec4(p, 1, 1), near = out_ * vec4(p, -1, 1);
      way = far.xyz / far.w - near.xyz / near.w;
      gl_Position = vec4(p, 1, 1);
    }`;
  const SKY = `#version 300 es
    precision highp float;
    in vec3 way;
    uniform vec3 sun, haze, sky;
    out vec4 result;
    void main() {
      vec3 v = normalize(way);
      float off = acos(clamp(dot(v, sun), -1.0, 1.0));
      vec3 colour = mix(haze, sky, smoothstep(-0.2, 0.7, v.y));
      colour = mix(colour, vec3(1.0, 0.98, 0.93), max(0.7 * exp(-off * 6.0), smoothstep(0.07, 0.05, off)));
      result = vec4(min(colour, 1.0), 1);
    }`;

  // Mountains on the skyline, around whoever looks. Their colour says how much air is in front, how they lean, and how much is snow.
  const RIDGE = `#version 300 es
    layout(location = 0) in vec3 corner;
    layout(location = 2) in vec4 colour;
    uniform mat4 camera;
    uniform vec4 part;
    uniform vec3 eye;
    out vec3 away, look;
    void main() {
      away = corner * part.w + part.xyz;
      look = colour.rgb;
      gl_Position = camera * vec4(eye + away, 1);
    }`;
  const FAR = `#version 300 es
    precision highp float;
    in vec3 away, look;
    uniform vec3 sun, haze, sky;
    uniform float shown;
    out vec4 result;
    void main() {
      vec2 o = normalize(away.xz);
      float lean = (look.g - 0.5) * 3.0;
      float lit = smoothstep(-0.1, 0.9, dot(normalize(vec3(-o.x * 0.7 + o.y * lean, 0.6, -o.y * 0.7 - o.x * lean)), sun));
      vec3 rock = mix(sky, haze, 0.4) * mix(0.76, 0.90, lit);
      vec3 snow = mix(haze * 0.94, vec3(max(haze.r, haze.b)) * 1.08, lit);
      result = vec4(mix(mix(rock, snow, look.b), haze, look.r), shown);
    }`;

  const NOTHING = `#version 300 es
    precision mediump float;
    void main() {}`;

  function program(vertex, fragment) {
    const made = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(made, shader);
    }
    gl.linkProgram(made);
    if (!gl.getProgramParameter(made, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(made));
    const at = {};
    for (const name of ['model', 'camera', 'sunView', 'part', 'eye', 'sun', 'kind', 'shadows', 'haze', 'sky', 'shown', 'out_']) at[name] = gl.getUniformLocation(made, name);
    return { made, at };
  }

  // ---- Matrices, column by column

  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const unit = a => a.map(x => x / Math.hypot(...a));
  const minus = (a, b) => a.map((x, i) => x - b[i]);
  const times = (a, b) => {
    const out = new Float32Array(16);
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) for (let k = 0; k < 4; k++) out[i * 4 + j] += b[i * 4 + k] * a[k * 4 + j];
    return out;
  };
  const lookAt = (eye, target) => {
    const back = unit(minus(eye, target)), right = unit(cross([0, 1, 0], back)), up = cross(back, right);
    return new Float32Array([right[0], up[0], back[0], 0, right[1], up[1], back[1], 0, right[2], up[2], back[2], 0, -dot(right, eye), -dot(up, eye), -dot(back, eye), 1]);
  };
  const perspective = (f, wide, near, far) => new Float32Array([f / wide, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, 2 * far * near / (near - far), 0]);
  /** Of a camera's matrix, to get back from the screen into the world. */
  const inverse = m => {
    const a = Array.from({ length: 4 }, (_, i) => [m[i], m[i + 4], m[i + 8], m[i + 12], ...[0, 1, 2, 3].map(j => +(i === j))]);
    for (let c = 0; c < 4; c++) {
      const best = [c, c + 1, c + 2, c + 3].filter(i => i < 4).reduce((x, y) => Math.abs(a[y][c]) > Math.abs(a[x][c]) ? y : x);
      [a[c], a[best]] = [a[best], a[c]];
      const by = a[c][c];
      a[c] = a[c].map(x => x / by);
      for (let i = 0; i < 4; i++) if (i !== c) { const f = a[i][c]; a[i] = a[i].map((x, k) => x - f * a[c][k]); }
    }
    return new Float32Array(16).map((_, k) => a[k % 4][4 + (k >> 2)]);
  };
  const flat = (half, near, far) => new Float32Array([1 / half, 0, 0, 0, 0, 1 / half, 0, 0, 0, 0, 2 / (near - far), 0, 0, 0, (far + near) / (near - far), 1]);
  const move = (x, y, z) => new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]);
  const nod = a => new Float32Array([1, 0, 0, 0, 0, Math.cos(a), Math.sin(a), 0, 0, -Math.sin(a), Math.cos(a), 0, 0, 0, 0, 1]);
  const turn = (a, s) => new Float32Array([s * Math.cos(a), 0, -s * Math.sin(a), 0, 0, s, 0, 0, s * Math.sin(a), 0, s * Math.cos(a), 0, 0, 0, 0, 1]);
  const STAY = move(0, 0, 0);

  // ---- The models

  /**
   * Corners come one property after another (position, normal, colour), and triangles after them, always as the step from
   * the one before, and numbers of several bytes with all of their low bytes first.
   */
  function unpack(data, offset, { v, i }) {
    const corners = new ArrayBuffer(v * 16), places = new Uint16Array(corners), rest = new Uint8Array(corners);
    const faces = new Uint32Array(i);
    let from = offset;
    for (let axis = 0; axis < 3; axis++, from += 2 * v) for (let k = 0, last = 0; k < v; k++) places[k * 8 + axis] = last = last + data[from + k] + (data[from + v + k] << 8);
    for (const at of [8, 9, 10, 12, 13, 14, 15]) { for (let k = 0, last = 0; k < v; k++) rest[k * 16 + at] = last = last + data[from + k]; from += v; }
    for (let k = 0, last = 0; k < i; k++) faces[k] = last = (last + data[from + k] + (data[from + i + k] << 8) + (data[from + 2 * i + k] << 16)) & 0xffffff;
    return { corners, faces, end: from + 3 * i };
  }

  async function load() {
    const response = await fetch('scene.bin');
    if (!response.ok) throw new Error(`scene.bin: ${response.status}`);
    let data = new Uint8Array(await response.arrayBuffer());
    if (data[0] === 0x1f && data[1] === 0x8b) data = new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
    const length = new DataView(data.buffer).getUint32(0, true);
    const scene = JSON.parse(new TextDecoder().decode(data.subarray(4, 4 + length)));
    let offset = 4 + length;
    const parts = {};
    for (const it of scene.parts) {
      const { corners, faces, end } = unpack(data, offset, it);
      offset = end;
      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, corners, gl.STATIC_DRAW);
      gl.vertexAttribPointer(0, 3, gl.UNSIGNED_SHORT, true, 16, 0);
      gl.vertexAttribPointer(1, 3, gl.BYTE, true, 16, 8);
      gl.vertexAttribPointer(2, 4, gl.UNSIGNED_BYTE, true, 16, 12);
      for (const i of [0, 1, 2]) gl.enableVertexAttribArray(i);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, faces, gl.STATIC_DRAW);
      parts[it.name] = { ...it, vao };
    }
    return { parts, heights: scene.heights };
  }

  /** How high the snow is, within 16 metres of the skier. */
  function snowAt(x, z) {
    const u = Math.min(31.99, Math.max(0, x + 16)), v = Math.min(31.99, Math.max(0, z + 16)), i = u | 0, j = v | 0;
    const h = (a, b) => heights[b * 33 + a];
    return (h(i, j) * (1 - u + i) + h(i + 1, j) * (u - i)) * (1 - v + j) + (h(i, j + 1) * (1 - u + i) + h(i + 1, j + 1) * (u - i)) * (v - j);
  }

  const SUN = unit([-0.0976, 0.1592, -0.9824]); // late in the morning
  const HAZE = [0.705, 0.825, 0.885], OVERHEAD = [0.60, 0.755, 0.87];
  const CROW = { x: -2.7, z: -9.5, size: 1.25, faces: -2.2 };
  const SHADOWS = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE), matchMedia('(pointer: coarse)').matches ? 2048 : 4096);
  let parts, heights, ridge, painted, dark, above, far, shadowMap, shadowFrame;
  try {
    painted = program(VERTEX, FRAGMENT);
    dark = program(VERTEX, NOTHING);
    above = program(ABOVE, SKY);
    far = program(RIDGE, FAR);
    shadowMap = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, shadowMap);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, SHADOWS, SHADOWS);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
    for (const [name, value] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, name, value);
    shadowFrame = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, shadowFrame);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, shadowMap, 0);
    gl.drawBuffers([gl.NONE]);
    ({ parts, heights } = await load());
    ridge = parts.backdrop;
    delete parts.backdrop;
  } catch (problem) {
    console.error(problem);
    return giveUp();
  }
  const crowStands = times(move(CROW.x, snowAt(CROW.x, CROW.z), CROW.z), turn(CROW.faces, CROW.size));
  const LIT = [0, -6, -16]; // the middle of what has shadows
  const sunView = times(flat(SHADOWS > 2048 ? 75 : 50, 1, 260), lookAt(LIT.map((x, i) => x + SUN[i] * 130), LIT));

  // ---- Drawing

  let quality = 1; // the share of the pixels across that are drawn
  const AWAY = 7.6; // metres from the skier
  const empty = gl.createVertexArray();
  gl.enable(gl.DEPTH_TEST);
  gl.enable(gl.CULL_FACE);

  /** Upright, and now and then it pecks at something. */
  let bow = 0.55;
  function crow(seconds, dt) {
    const now = seconds % 6.5;
    const wanted = now > 4 && now < 5.8 && now % 0.6 > 0.27 ? -0.85 : 0.55;
    bow += (wanted - bow) * (1 - Math.exp(-16 * dt));
    const body = times(times(move(0, 0.145, 0), nod(bow)), move(0, 0.03, -0.02));
    return { crow: times(crowStands, body), legL: times(crowStands, move(-0.028, 0.145, 0)), legR: times(crowStands, move(0.028, 0.145, 0)) };
  }

  /** Everything, but for what is behind someone who looks [ahead] from the [eye]. */
  function drawAll(using, moved, eye, ahead) {
    for (const [name, part] of Object.entries(parts)) {
      if (eye && !moved[name] && dot(part.at.map((x, i) => x + part.size / 2 - eye[i]), ahead) < -part.size * 0.87) continue;
      gl.uniformMatrix4fv(using.at.model, false, moved[name] ?? STAY);
      gl.uniform4f(using.at.part, ...part.at, part.size);
      gl.uniform1i(using.at.kind, part.kind);
      gl.bindVertexArray(part.vao);
      gl.drawElements(gl.TRIANGLES, part.i, gl.UNSIGNED_INT, 0);
    }
  }

  /** Nothing that has a shadow worth seeing moves, so they are only drawn once. */
  function castShadows() {
    gl.bindFramebuffer(gl.FRAMEBUFFER, shadowFrame);
    gl.viewport(0, 0, SHADOWS, SHADOWS);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.useProgram(dark.made);
    gl.uniformMatrix4fv(dark.at.camera, false, sunView);
    drawAll(dark, crow(0, 0));
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }
  castShadows();

  /** From [yaw] radians round the skier, where 0 is up the hill as in the game, and [lift] metres above the snow there. */
  function draw(yaw, lift, seconds, dt) {
    const scale = Math.min(devicePixelRatio || 1, 2, 1300 / Math.min(canvas.clientWidth, canvas.clientHeight)) * quality;
    const width = Math.round(canvas.clientWidth * scale), height = Math.round(canvas.clientHeight * scale);
    if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
    const wide = width / height;
    const x = Math.sin(yaw) * AWAY, z = Math.cos(yaw) * AWAY;
    const eye = [x, snowAt(x, z) + lift, z], target = [0, 1.0, 0], ahead = unit(minus(target, eye));
    const all = canvas.getBoundingClientRect(), free = room.getBoundingClientRect();
    // Not so close that the skier would not fit in there.
    const zoom = Math.min(1.75 * Math.min(1, Math.max(0.62, wide)), 0.62 * free.height / all.height * 2 * AWAY / 1.9);
    const lens = perspective(zoom, wide, 0.3, 1000);
    // Slides the picture until the skier is in the middle of it, a little below.
    lens[8] = 1 - 2 * (free.left + free.width / 2 - all.left) / all.width;
    lens[9] = 2 * (free.top + free.height * 0.54 - all.top) / all.height - 1;
    const camera = times(lens, lookAt(eye, target));

    gl.viewport(0, 0, width, height);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.depthMask(false);
    gl.disable(gl.DEPTH_TEST);
    gl.useProgram(above.made);
    // Without the eye's place, or it would drown the directions.
    gl.uniformMatrix4fv(above.at.out_, false, inverse(times(lens, lookAt([0, 0, 0], ahead))));
    for (const it of [above, far]) {
      gl.useProgram(it.made);
      gl.uniform3fv(it.at.sun, SUN);
      gl.uniform3fv(it.at.haze, HAZE);
      gl.uniform3fv(it.at.sky, OVERHEAD);
    }
    gl.useProgram(above.made);
    gl.bindVertexArray(empty);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    // As in the game they only show to those who look away from the run.
    const off = Math.min(1, Math.max(0, (Math.abs(Math.atan2(ahead[0], -ahead[2])) - 0.44) / 0.36)), shown = off * off * (3 - 2 * off);
    if (shown > 0) {
      gl.useProgram(far.made);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.disable(gl.CULL_FACE);
      gl.uniformMatrix4fv(far.at.camera, false, camera);
      gl.uniform4f(far.at.part, ...ridge.at, ridge.size);
      gl.uniform3fv(far.at.eye, eye);
      gl.uniform1f(far.at.shown, shown);
      gl.bindVertexArray(ridge.vao);
      gl.drawElements(gl.TRIANGLES, ridge.i, gl.UNSIGNED_INT, 0);
      gl.disable(gl.BLEND);
      gl.enable(gl.CULL_FACE);
    }
    gl.depthMask(true);
    gl.enable(gl.DEPTH_TEST);

    gl.useProgram(painted.made);
    gl.uniformMatrix4fv(painted.at.camera, false, camera);
    gl.uniformMatrix4fv(painted.at.sunView, false, sunView);
    gl.uniform3fv(painted.at.eye, eye);
    gl.uniform3fv(painted.at.sun, SUN);
    gl.uniform3fv(painted.at.haze, HAZE);
    gl.uniform1i(painted.at.shadows, 0);
    drawAll(painted, crow(seconds, dt), eye, ahead);
  }

  // ---- Turning, by itself or by hand

  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const TURNS = 0.2; // radians a second
  let yaw = 0, lift = 2.1, speed = TURNS, held = null, last = 0, frames = 0, spent = 0, seconds = 0, seen = true, asked = false;

  canvas.addEventListener('pointerdown', it => { held = [it.clientX, it.clientY]; speed = 0; canvas.setPointerCapture(it.pointerId); });
  canvas.addEventListener('pointermove', it => {
    if (!held) return;
    yaw -= (it.clientX - held[0]) * 0.006;
    lift = Math.min(6, Math.max(0.9, lift + (it.clientY - held[1]) * 0.02));
    held = [it.clientX, it.clientY];
    ask();
  });
  for (const over of ['pointerup', 'pointercancel']) canvas.addEventListener(over, () => { held = null; ask(); });
  new IntersectionObserver(([it]) => { seen = it.isIntersecting; ask(); }).observe(canvas);
  new ResizeObserver(ask).observe(canvas);
  new ResizeObserver(ask).observe(room);
  addEventListener('scroll', ask, { passive: true });
  still.addEventListener('change', ask);

  function ask() {
    if (asked || !seen) return;
    asked = true;
    requestAnimationFrame(frame);
  }

  function frame(now) {
    asked = false;
    const dt = Math.min(0.05, (now - last) / 1000);
    // Smooth matters more than sharp: whoever cannot keep up gets fewer pixels. Pauses do not count.
    if (now - last < 200) { frames++; spent += now - last; }
    if (frames === 45) {
      if (spent / frames > 21 && quality > 0.5) quality *= 0.82;
      frames = spent = 0;
    }
    last = now;
    if (!still.matches) {
      seconds += dt;
      speed += ((held ? 0 : TURNS) - speed) * (1 - Math.exp(-1.5 * dt));
      if (!held) yaw += speed * dt;
    }
    draw(yaw, lift, seconds, dt);
    box.classList.add('live');
    if (!still.matches) ask();
  }
  ask();
})();
