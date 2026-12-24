// The living fleet: a Three.js scene behind the page. All text lives in index.html;
// if anything here fails, <html> never gets .fleet-on and the CSS-only page stays.
import * as THREE from 'three';
import { COUNTS, GRADES, rng, splitContainers, assignGrades, serverLayout, serverEdges, FILE_TREE,
  damp, SETTLE_LAMBDA, clampDt } from './fleet-data.js';

const root = document.documentElement;
const canvas = document.getElementById('fleet');
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const mobile = innerWidth < 680;
const color = name => new THREE.Color(getComputedStyle(root).getPropertyValue(name).trim());

let scene, camera, renderer, world;
const effects = {};

function dotTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d'), grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255,255,255,1)'); grad.addColorStop(0.35, 'rgba(255,255,255,.6)'); grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad; g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}
const DOT = dotTexture();
const pointsMaterial = (size, opts = {}) => new THREE.PointsMaterial({
  size, map: DOT, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, ...opts,
});
const sprite = (c, scale) => {
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: DOT, color: c, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
  s.scale.setScalar(scale); return s;
};
const dynamicPoints = (n, material, withColor = false) => {
  const geo = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
  if (withColor) geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
  return new THREE.Points(geo, material);
};

// ---- hero: servers, containers, packets --------------------------------------------------
function buildFleet() {
  const rand = rng(7);
  const layout = serverLayout(COUNTS.servers, rand).map(p => new THREE.Vector3(p.x, p.y, p.z));
  const edges = serverEdges(COUNTS.servers, rand);
  const split = splitContainers(COUNTS.containers, COUNTS.servers, rand);
  const group = new THREE.Group();

  const servers = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.28, 3), new THREE.MeshBasicMaterial(), COUNTS.servers);
  const m = new THREE.Matrix4();
  layout.forEach((p, i) => { servers.setMatrixAt(i, m.makeTranslation(p.x, p.y, p.z)); servers.setColorAt(i, color('--node')); });
  group.add(servers);
  group.add(new THREE.Points(new THREE.BufferGeometry().setFromPoints(layout), pointsMaterial(2.2, { color: color('--node'), opacity: 0.22 })));
  group.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(edges.flatMap(([i, j]) => [layout[i], layout[j]])),
    new THREE.LineBasicMaterial({ color: color('--edge'), transparent: true, opacity: 0.7 })));

  // the monitoring hub at the centre, where alerts go
  const hub = new THREE.Mesh(new THREE.OctahedronGeometry(0.34), new THREE.MeshBasicMaterial({ color: color('--alert'), wireframe: true }));
  group.add(hub);

  const orbits = [];
  split.forEach((n, s) => { for (let k = 0; k < n; k++) orbits.push({
    s, r: 0.6 + rand() * 0.8, phase: rand() * Math.PI * 2, speed: 0.25 + rand() * 0.5, tilt: (rand() - 0.5) * 1.4 }); });
  const containers = dynamicPoints(orbits.length, pointsMaterial(0.28, { color: color('--node'), opacity: 0.9 }));
  group.add(containers);

  const adjacency = Array.from({ length: COUNTS.servers }, () => []);
  edges.forEach(([i, j]) => { adjacency[i].push(j); adjacency[j].push(i); });
  const hops = Array.from({ length: 24 }, () => {
    const [a, b] = edges[Math.floor(rand() * edges.length)];
    return { a, b, t: rand(), speed: 0.35 + rand() * 0.4 };
  });
  const packets = dynamicPoints(hops.length, pointsMaterial(0.55, { color: color('--packet') }));
  group.add(packets);

  return { group, layout, servers, hub, containers, packets, orbits, hops, adjacency, rand };
}

function updateFleet(t, dt) {
  const { layout, orbits, hops, adjacency, rand, containers, packets } = world.fleet;
  const cp = containers.geometry.attributes.position;
  orbits.forEach((o, i) => {
    const a = o.phase + t * o.speed, c = layout[o.s];
    cp.setXYZ(i, c.x + Math.cos(a) * o.r, c.y + Math.sin(a) * o.r * o.tilt * 0.5, c.z + Math.sin(a) * o.r);
  });
  cp.needsUpdate = true;
  const pp = packets.geometry.attributes.position, v = new THREE.Vector3();
  hops.forEach((h, i) => {
    h.t += dt * h.speed;
    if (h.t >= 1) { const next = adjacency[h.b]; h.a = h.b; h.b = next[Math.floor(rand() * next.length)]; h.t = 0; }
    v.lerpVectors(layout[h.a], layout[h.b], h.t);
    pp.setXYZ(i, v.x, v.y, v.z);
  });
  pp.needsUpdate = true;
}

// ---- config store: a file tree, one request walks down a path --------------------------------
const TREE_CENTER = new THREE.Vector3(-16, 2, -4);
function buildTree() {
  const depth = FILE_TREE.map(n => n.path === '/' ? 0 : n.path.split('/').length - 1);
  const children = FILE_TREE.map((_, i) => FILE_TREE.map((n, j) => n.parent === i ? j : -1).filter(j => j >= 0));
  const x = []; let leaf = 0;
  (function place(i) {
    if (!children[i].length) { x[i] = leaf++; return; }
    children[i].forEach(place);
    x[i] = children[i].reduce((a, c) => a + x[c], 0) / children[i].length;
  })(0);
  const pos = FILE_TREE.map((_, i) => new THREE.Vector3((x[i] - (leaf - 1) / 2) * 1.6, 3 - depth[i] * 2, 0).add(TREE_CENTER));
  const group = new THREE.Group();

  const nodes = new THREE.InstancedMesh(new THREE.BoxGeometry(0.42, 0.42, 0.42), new THREE.MeshBasicMaterial(), FILE_TREE.length);
  const m = new THREE.Matrix4();
  pos.forEach((p, i) => { nodes.setMatrixAt(i, m.makeTranslation(p.x, p.y, p.z)); nodes.setColorAt(i, color('--node')); });
  group.add(nodes);
  group.add(new THREE.Points(new THREE.BufferGeometry().setFromPoints(pos), pointsMaterial(1.8, { color: color('--node'), opacity: 0.2 })));

  // one segment per non-root node, child → parent, coloured per vertex so a segment can light up
  const segs = FILE_TREE.slice(1).map((n, k) => [k + 1, n.parent]);
  const lines = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(segs.flatMap(([c, p]) => [pos[p], pos[c]])),
    new THREE.LineBasicMaterial({ vertexColors: true }));
  lines.geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(segs.length * 6), 3));
  group.add(lines);

  const request = sprite(color('--packet'), 0.9);
  request.visible = false;
  group.add(request);

  const route = [0, 1, 2, 3]; // / → /configs → /configs/ci → /configs/ci/jenkins.json
  const paint = lit => {
    const c = lines.geometry.attributes.color, edge = color('--edge'), hot = color('--packet');
    segs.forEach(([child], k) => { const col = lit.has(child) ? hot : edge; c.setXYZ(2 * k, col.r, col.g, col.b); c.setXYZ(2 * k + 1, col.r, col.g, col.b); });
    c.needsUpdate = true;
  };
  paint(new Set());

  effects.config = {
    active: false,
    update(t) {
      const cycle = t % 4.5, legs = route.length - 1, step = Math.min(cycle / 0.9, legs + 0.999);
      const leg = Math.floor(step);
      if (leg < legs) {
        request.visible = true;
        request.position.lerpVectors(pos[route[leg]], pos[route[leg + 1]], step - leg);
        paint(new Set(route.slice(1, leg + 1)));
      } else {
        request.visible = cycle < legs * 0.9 + 0.8;
        request.position.copy(pos[route[legs]]);
        request.scale.setScalar(0.9 + Math.max(0, 1 - (cycle - legs * 0.9)) * 1.4);
        paint(new Set(route.slice(1)));
      }
    },
    reset() { request.visible = false; request.scale.setScalar(0.9); paint(new Set()); },
  };
  return { group, nodes, pos };
}

// ---- proxy pool: a ring of proxies, re-graded by a sweep every 8 s -----------------------------
const RING_CENTER = new THREE.Vector3(16, 0, -6);
function buildRing() {
  const n = mobile ? COUNTS.proxiesMobile : COUNTS.proxiesDesktop;
  const rand = rng(11), grades = assignGrades(n, rand);
  const gradeColors = ['--g-good', '--g-ok', '--g-poor', '--g-fail'].map(color);
  const dim = color('--edge').multiplyScalar(0.45);
  const angle = new Float32Array(n);
  const ring = dynamicPoints(n, pointsMaterial(0.22, { vertexColors: true }), true);
  const p = ring.geometry.attributes.position;
  for (let i = 0; i < n; i++) {
    angle[i] = (i / n) * Math.PI * 2;
    const r = 5 + (rand() - 0.5) * 1.4;
    p.setXYZ(i, Math.cos(angle[i]) * r, Math.sin(angle[i]) * r, (rand() - 0.5) * 0.8);
  }
  const sweep = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(6, 0, 0)]),
    new THREE.LineBasicMaterial({ color: color('--text'), transparent: true, opacity: 0.5 }));
  sweep.visible = false;
  const group = new THREE.Group();
  group.add(ring, sweep);
  group.position.copy(RING_CENTER);
  group.rotation.x = -0.3;

  const paint = upTo => { // grade colour behind the sweep, dim ahead of it
    const c = ring.geometry.attributes.color;
    for (let i = 0; i < n; i++) { const col = angle[i] <= upTo ? gradeColors[grades[i]] : dim; c.setXYZ(i, col.r, col.g, col.b); }
    c.needsUpdate = true;
  };
  paint(Infinity);

  effects.proxy = {
    active: false,
    update(t) {
      const a = ((t % 8) / 8) * Math.PI * 2;
      sweep.visible = true; sweep.rotation.z = a;
      paint(a);
    },
    reset() { sweep.visible = false; paint(Infinity); },
  };
  return { group, ring, grades };
}

// ---- observability: heartbeats, one server goes quiet every 6 s, the alert travels to the hub -----
function buildHeartbeats() {
  const { layout, servers, hub, group } = world.fleet;
  const node = color('--node'), quietColor = color('--edge').multiplyScalar(0.5);
  const beats = layout.map(p => { const s = sprite(node, 1); s.position.copy(p); s.visible = false; group.add(s); return s; });
  const alert = sprite(color('--alert'), 1.2); alert.visible = false; group.add(alert);
  let lastQuiet = -1;

  effects.observe = {
    active: false,
    update(t) {
      const quiet = Math.floor(t / 6) % layout.length, cycle = t % 6;
      if (quiet !== lastQuiet) { if (lastQuiet >= 0) servers.setColorAt(lastQuiet, node); lastQuiet = quiet; }
      servers.setColorAt(quiet, cycle < 2 ? quietColor : node);
      servers.instanceColor.needsUpdate = true;
      beats.forEach((b, i) => {
        const phase = (t + i * 0.083) % 1, silent = i === quiet && cycle < 2;
        b.visible = !silent;
        b.scale.setScalar(0.6 + phase * 2.4);
        b.material.opacity = (1 - phase) * 0.8;
      });
      // alert: travels quiet server → hub during 0.5–1.5 s, bursts at the hub until 2 s
      alert.visible = cycle > 0.5 && cycle < 2;
      if (cycle < 1.5) { alert.position.lerpVectors(layout[quiet], hub.position, Math.max(0, cycle - 0.5)); alert.scale.setScalar(1.2); }
      else { alert.position.copy(hub.position); alert.scale.setScalar(1.2 + (cycle - 1.5) * 8); alert.material.opacity = 1 - (cycle - 1.5) * 2; }
      if (cycle < 1.5) alert.material.opacity = 1;
    },
    reset() {
      beats.forEach(b => (b.visible = false)); alert.visible = false;
      if (lastQuiet >= 0) { servers.setColorAt(lastQuiet, node); servers.instanceColor.needsUpdate = true; }
    },
  };
}

// ---- section clusters fade in only while their section (or the overview) is active -------------
const faders = [];
function fader(group, shownIn) {
  const mats = [];
  group.traverse(o => { if (o.material) { o.material.transparent = true; mats.push([o.material, o.material.opacity]); } });
  faders.push({ group, shownIn, mats, f: 0 });
}
function updateFaders(dt, snap) {
  for (const fd of faders) {
    const target = fd.shownIn.includes(active) ? 1 : 0;
    fd.f = snap ? target : damp(fd.f, target, 4, dt);
    fd.group.visible = fd.f > 0.01;
    for (const [m, base] of fd.mats) m.opacity = base * fd.f;
  }
}

// ---- camera choreography ----------------------------------------------------------------
const side = mobile ? 0 : 1; // desktop panels sit on the left, so clusters are framed on the right
const pose = (pos, look) => ({ pos: new THREE.Vector3(...pos), look: new THREE.Vector3(...look) });
const POSES = {
  hero: pose([0, 5, mobile ? 26 : 20], [-8 * side, mobile ? 7 : 0, 0]),
  config: pose([TREE_CENTER.x, TREE_CENTER.y + 1, TREE_CENTER.z + (mobile ? 17 : 13)], [TREE_CENTER.x - 5 * side, TREE_CENTER.y, TREE_CENTER.z]),
  proxy: pose([RING_CENTER.x, RING_CENTER.y + 3, RING_CENTER.z + (mobile ? 24 : 21)], [RING_CENTER.x - 8 * side, RING_CENTER.y, RING_CENTER.z]),
  observe: pose([2, 3, mobile ? 17 : 12], [-4.5 * side, 0, 0]),
  overview: pose([0, 9, mobile ? 44 : 28], [0, 0, -4]),
};
let active = 'hero', snapNext = true;
const camPos = POSES.hero.pos.clone(), look = POSES.hero.look.clone();

function setActive(name) {
  active = name;
  for (const [k, e] of Object.entries(effects)) {
    const on = k === name && !reduced;
    if (e.active && !on) e.reset();
    e.active = on;
  }
  if (snapNext || reduced) { camPos.copy(POSES[name].pos); look.copy(POSES[name].look); updateFaders(0, true); snapNext = false; }
  if (reduced && revealed) render(0, 0);
}

const pointer = { x: 0, y: 0 };
const tilt = new THREE.Vector3();
function render(t, dt) {
  if (!reduced) world.fleet.group.rotation.y += dt * 0.05;
  updateFleet(t, dt);
  for (const e of Object.values(effects)) if (e.active) e.update(t, dt);
  updateFaders(dt, false);
  const target = POSES[active];
  for (const k of ['x', 'y', 'z']) {
    camPos[k] = damp(camPos[k], target.pos[k], SETTLE_LAMBDA, dt);
    look[k] = damp(look[k], target.look[k], SETTLE_LAMBDA, dt);
  }
  camera.position.copy(camPos);
  if (!mobile && !reduced) camera.position.add(tilt.set(pointer.x * 1.5, -pointer.y, 0));
  camera.lookAt(look);
  renderer.render(scene, camera);
}

function countUp() {
  const stats = document.getElementById('stats');
  const io = new IntersectionObserver(([e]) => {
    if (!e.isIntersecting) return;
    io.disconnect();
    const els = [...stats.querySelectorAll('[data-count]')], start = performance.now();
    (function tick(now) {
      const k = Math.min(1, (now - start) / 1200), ease = 1 - (1 - k) ** 3;
      els.forEach(b => { b.textContent = Math.round(+b.dataset.count * ease).toLocaleString('en-US') + b.dataset.suffix; });
      if (k < 1) requestAnimationFrame(tick);
    })(start);
  }, { threshold: 0.3 });
  io.observe(stats);
}

// ---- hover / tap labels: what a node is, never invented metrics --------------------------------
const label = document.getElementById('fleet-label');
const raycaster = new THREE.Raycaster();
raycaster.params.Points.threshold = 0.15;
const ndc = new THREE.Vector2();
let pickAt = null, pickQueued = false, hideTimer = 0;

function pick() {
  pickQueued = false;
  if (!pickAt) return;
  const { x, y } = pickAt;
  ndc.set((x / innerWidth) * 2 - 1, -(y / innerHeight) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  const [hit] = raycaster.intersectObjects([world.fleet.servers, world.tree.nodes, world.ring.ring].filter(o => o.parent.visible), false);
  if (!hit) { label.hidden = true; return; }
  label.textContent =
    hit.object === world.fleet.servers ? `server ${hit.instanceId + 1} of ${COUNTS.servers}` :
    hit.object === world.tree.nodes ? FILE_TREE[hit.instanceId].path :
    `proxy · graded ${GRADES[world.ring.grades[hit.index]]}`;
  label.hidden = false; // show first: a hidden label measures 0 wide
  label.style.left = Math.min(x + 12, innerWidth - label.offsetWidth - 8) + 'px';
  label.style.top = Math.min(y + 12, innerHeight - label.offsetHeight - 8) + 'px';
}
function queuePick(x, y, overContent) {
  pickAt = overContent ? null : { x, y };
  if (overContent) { label.hidden = true; return; }
  if (!pickQueued) { pickQueued = true; requestAnimationFrame(pick); } // at most one raycast per frame
}
const overContent = e => !!e.target.closest?.('.panel, a, .hero .col');

function listenForLabels() {
  addEventListener('pointermove', e => { if (e.pointerType !== 'touch') queuePick(e.clientX, e.clientY, overContent(e)); });
  addEventListener('pointerdown', e => {
    if (e.pointerType !== 'touch') return;
    queuePick(e.clientX, e.clientY, overContent(e));
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => { label.hidden = true; }, 2000);
  });
  addEventListener('scroll', () => { label.hidden = true; }, { passive: true });
  // touch pointers 'leave' as soon as the finger lifts, so only mouse/pen leaving hides the label
  document.documentElement.addEventListener('pointerleave', e => { if (e.pointerType !== 'touch') label.hidden = true; });
}

function resize() {
  renderer.setSize(innerWidth, innerHeight, false);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
}

// One loop for the page's lifetime. Browsers already pause requestAnimationFrame in hidden tabs,
// and clampDt keeps the first frame back from jumping.
let last = 0;
function frame(now) {
  const dt = clampDt((now - last) / 1000); last = now;
  render(now / 1000, dt);
  requestAnimationFrame(frame);
}

// Reveal on the first section callback, once the browser has applied any #hash scroll,
// so the canvas first appears with the right pose instead of the hero's.
let revealed = false;
function reveal() {
  revealed = true;
  root.classList.add('fleet-on');
  render(0, 0);
  if (!reduced) { last = performance.now(); requestAnimationFrame(frame); }
}

function main() {
  const gl = canvas.getContext('webgl2', { antialias: !mobile, alpha: true });
  if (!gl) return; // CSS-only page stays
  renderer = new THREE.WebGLRenderer({ canvas, context: gl });
  renderer.setPixelRatio(Math.min(devicePixelRatio, mobile ? 1.5 : 2));
  renderer.setClearColor(0x000000, 0);
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(50, innerWidth / innerHeight, 0.1, 200);
  world = { fleet: buildFleet() };
  world.tree = buildTree();
  world.ring = buildRing();
  buildHeartbeats();
  scene.add(world.fleet.group, world.tree.group, world.ring.group);
  fader(world.tree.group, ['config', 'overview']);
  fader(world.ring.group, ['proxy', 'overview']);
  updateFaders(0, true);
  resize();

  const sections = new IntersectionObserver(entries => {
    for (const e of entries) if (e.isIntersecting) setActive(e.target.dataset.scene);
    if (!revealed) reveal();
  }, { rootMargin: '-50% 0px -50% 0px' });
  document.querySelectorAll('[data-scene]').forEach(s => sections.observe(s));
  if (!reduced) countUp();
  listenForLabels();

  addEventListener('resize', () => { resize(); if (reduced) render(0, 0); });
  addEventListener('pointermove', e => { pointer.x = e.clientX / innerWidth - 0.5; pointer.y = e.clientY / innerHeight - 0.5; });
}

main();
