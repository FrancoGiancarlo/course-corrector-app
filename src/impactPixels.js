// Visual zones follow the reference sketch, not a calibrated gauge-to-impact model.
// Each of the 5 × 2 zones contains 8 × 10 square-ish display cells.
export const IMPACT_GRID = { left: 30, top: 20, columns: 40, rows: 20, cellWidth: 11.5, cellHeight: 12 };
export const LEGACY_IMPACT_GRID = { left: 30, top: 20, columns: 20, rows: 10, cellWidth: 23, cellHeight: 24 };
export const IMPACT_COLORS = ['#286078', '#469da6', '#c7bc70', '#e9904f', '#ee5940'];

function seededRandom(shot) {
  let seed = 2166136261;
  for (const character of `${shot.id}:${shot.createdAt}:${shot.x}:${shot.y}`) {
    seed = Math.imul(seed ^ character.charCodeAt(0), 16777619);
  }
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

export function createImpactPattern(shot) {
  // Seeded noise also gives previously saved shots a stable pixel pattern.
  const random = seededRandom(shot);
  const { left, top, columns, rows, cellWidth, cellHeight } = IMPACT_GRID;
  const x = 260 + shot.x * 1.9;
  const y = 140 + shot.y * 1.5;
  const spreadX = 58 + random() * 20;
  const spreadY = 44 + random() * 18;
  const zoneGains = Array.from({ length: 10 }, () => 0.8 + random() * 0.4);
  const cells = [];
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const dx = (left + (column + 0.5) * cellWidth - x) / spreadX;
      const dy = (top + (row + 0.5) * cellHeight - y) / spreadY;
      const distance = Math.hypot(dx, dy);
      const zone = Math.floor(row / (rows / 2)) * 5 + Math.floor(column / (columns / 5));
      // Uneven edges, small gaps and discrete response bands replace the soft glow.
      const signal = (1 - distance) * zoneGains[zone] + (random() - 0.5) * 0.3;
      if (distance > 1.15 || signal < 0.12 || (distance > 0.65 && random() < 0.18)) continue;
      const level = Math.max(0, Math.min(IMPACT_COLORS.length - 1, Math.floor(signal * 6)));
      cells.push({ column, row, level });
    }
  }
  return { version: 2, grid: { ...IMPACT_GRID }, cells };
}
