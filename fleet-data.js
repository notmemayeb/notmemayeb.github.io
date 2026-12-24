// Pure, seeded layout and math for the fleet scene. No imports, so Node can test it.

export const COUNTS = { servers: 12, containers: 140, proxiesDesktop: 4300, proxiesMobile: 1500 };
export const GRADES = ['good', 'acceptable', 'poor', 'failed'];
export const GRADE_SPLIT = [0.70, 0.26, 0.03, 0.01]; // good + acceptable = 96%, the real figure
export const SETTLE_LAMBDA = 6; // leaves < 1% of the distance after 0.8 s

// mulberry32
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function splitContainers(total, servers, rand) {
  const weights = Array.from({ length: servers }, () => 0.4 + rand());
  const sum = weights.reduce((a, b) => a + b, 0);
  const out = weights.map(w => Math.max(1, Math.floor((w / sum) * total)));
  let diff = total - out.reduce((a, b) => a + b, 0);
  for (let i = 0; diff !== 0; i = (i + 1) % servers) {
    if (diff > 0) { out[i]++; diff--; } else if (out[i] > 1) { out[i]--; diff++; }
  }
  return out;
}

export function assignGrades(n, rand) {
  const counts = GRADE_SPLIT.map(f => Math.round(n * f));
  counts[0] += n - counts.reduce((a, b) => a + b, 0);
  const out = new Uint8Array(n);
  let k = 0;
  counts.forEach((c, g) => { out.fill(g, k, k + c); k += c; });
  for (let i = n - 1; i > 0; i--) { // Fisher-Yates
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export function serverLayout(count, rand) {
  return Array.from({ length: count }, (_, i) => {
    const angle = (i / count) * Math.PI * 2 + (rand() - 0.5) * 0.5;
    const r = 3.5 + rand() * 3;
    return { x: Math.cos(angle) * r, y: (rand() - 0.5) * 3, z: Math.sin(angle) * r };
  });
}

export function serverEdges(count, rand) {
  const edges = [], seen = new Set();
  const add = (i, j) => {
    const key = `${Math.min(i, j)}-${Math.max(i, j)}`;
    if (i === j || seen.has(key)) return false;
    seen.add(key); edges.push([i, j]); return true;
  };
  for (let i = 1; i < count; i++) add(i, Math.floor(rand() * i)); // spanning tree
  for (let extra = 0, tries = 0; extra < 6 && tries < 100; tries++)
    if (add(Math.floor(rand() * count), Math.floor(rand() * count))) extra++;
  return edges;
}

export const FILE_TREE = [
  { path: '/', parent: -1 },
  { path: '/configs', parent: 0 },
  { path: '/configs/ci', parent: 1 },
  { path: '/configs/ci/jenkins.json', parent: 2 },
  { path: '/configs/n8n', parent: 1 },
  { path: '/configs/n8n/alerts.json', parent: 4 },
  { path: '/catalogs', parent: 0 },
  { path: '/catalogs/sources.json', parent: 6 },
  { path: '/assets', parent: 0 },
  { path: '/assets/logo.png', parent: 8 },
];

export const damp = (current, target, lambda, dt) => target + (current - target) * Math.exp(-lambda * dt);
export const clampDt = dt => Math.min(Math.max(dt, 0), 0.1);
