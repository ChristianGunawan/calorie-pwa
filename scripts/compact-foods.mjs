import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const srcPath = resolve(rootDir, 'node_modules/tempo-food-db/data/tempolife-foods.json');
const outPath = resolve(rootDir, 'public/tempo-compact.json');

const round1 = (n) => Math.round((Number(n) || 0) * 10) / 10;

const raw = JSON.parse(readFileSync(srcPath, 'utf8'));
const compact = [];
for (const item of raw) {
  if (!item || typeof item.name !== 'string' || item.kcal_per_100g == null) continue;
  const name = item.brand ? `${item.name} (${item.brand})` : item.name;
  compact.push([
    name,
    Math.round(Number(item.kcal_per_100g) || 0),
    round1(item.protein_g),
    round1(item.fat_g),
    round1(item.carbs_g),
  ]);
}

mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, JSON.stringify(compact));
console.log(`Wrote ${compact.length} foods to ${outPath}`);
