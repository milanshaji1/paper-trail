// Drawing names by lot in a way that can be repeated, and summing up many results.

// A small random number generator (mulberry32). The same seed gives the same numbers.
export function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t = (t + Math.imul(t ^ (t >>> 7), t | 61)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

// `size` different names, each with the same chance. They are sorted first, so the draw
// depends on which names there are and not on the order they arrive in.
export function draw(names, size, random) {
  const left = [...names].sort();
  const n = Math.min(size, left.length);
  for (let i = 0; i < n; i++) {
    const j = i + Math.floor(random() * (left.length - i));
    [left[i], left[j]] = [left[j], left[i]];
  }
  return left.slice(0, n);
}

// Deals every name into one of `count` groups of nearly equal size, like cards.
export function deal(names, count, random) {
  const shuffled = draw(names, names.length, random);
  return Array.from({ length: count }, (_, g) => shuffled.filter((_, i) => i % count === g));
}

export function median(values) {
  const v = [...values].sort((a, b) => a - b);
  const mid = v.length >> 1;
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}
