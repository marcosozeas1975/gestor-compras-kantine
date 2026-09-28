import type { Product, UnitOfMeasure } from '../types';
import type { HistoricalProductReference } from './historicalProductReferences';

export type ProductSearchSource = 'catalog' | 'historical';

export interface ProductSearchCandidate {
  name: string;
  unit?: UnitOfMeasure;
  category?: string;
  productId?: string;
  occurrences?: number;
  source: ProductSearchSource;
  score: number;
}

export function normalizeProductName(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function levenshteinRatio(left: string, right: string): number {
  if (left === right) return 1;
  if (!left.length || !right.length) return 0;

  const previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= right.length; j += 1) {
      const substitutionCost = left[i - 1] === right[j - 1] ? 0 : 1;
      current[j] = Math.min(
        current[j - 1] + 1,
        previous[j] + 1,
        previous[j - 1] + substitutionCost
      );
    }
    for (let j = 0; j <= right.length; j += 1) previous[j] = current[j];
  }

  return 1 - previous[right.length] / Math.max(left.length, right.length);
}

function candidateScore(query: string, candidate: string): number {
  if (query === candidate) return 1;

  const queryTokens = query.split(' ').filter((token) => token.length > 1);
  const candidateTokens = candidate.split(' ').filter((token) => token.length > 1);
  const candidateTokenSet = new Set(candidateTokens);
  const queryTokenSet = new Set(queryTokens);
  const matchingTokens = queryTokens.filter((token) =>
    candidateTokens.some((candidateToken) =>
      candidateToken === token || candidateToken.startsWith(token) || token.startsWith(candidateToken)
    )
  );
  const tokenCoverage = queryTokens.length ? matchingTokens.length / queryTokens.length : 0;
  const unionSize = new Set(queryTokens.concat(candidateTokens)).size;
  const exactTokenOverlap = unionSize
    ? matchingTokens.filter((token) => candidateTokenSet.has(token)).length / unionSize
    : 0;
  const characterSimilarity = levenshteinRatio(query, candidate);
  const containsScore = candidate.includes(query)
    ? 0.94
    : query.includes(candidate)
      ? 0.9
      : 0;

  return Math.max(
    containsScore,
    tokenCoverage * 0.62 + characterSimilarity * 0.25 + exactTokenOverlap * 0.13
  );
}

/**
 * Retorna candidatos para revisão humana. Itens históricos são apenas referências:
 * não entram no catálogo e não criam fornecedores ou vínculos automaticamente.
 */
export function findSimilarProductReferences(
  query: string,
  products: Product[],
  historicalReferences: HistoricalProductReference[],
  limit = 6
): ProductSearchCandidate[] {
  const normalizedQuery = normalizeProductName(query);
  if (normalizedQuery.length < 3) return [];

  const candidates = new Map<string, ProductSearchCandidate>();

  products.forEach((product) => {
    const normalizedName = normalizeProductName(product.name);
    if (!normalizedName) return;
    candidates.set(normalizedName, {
      name: product.name,
      unit: product.unit,
      category: product.category,
      productId: product.id,
      source: 'catalog',
      score: candidateScore(normalizedQuery, normalizedName)
    });
  });

  historicalReferences.forEach((reference) => {
    const normalizedName = normalizeProductName(reference.name);
    if (!normalizedName || candidates.has(normalizedName)) return;
    candidates.set(normalizedName, {
      name: reference.name,
      unit: reference.unit,
      occurrences: reference.occurrences,
      source: 'historical',
      score: candidateScore(normalizedQuery, normalizedName)
    });
  });

  return Array.from(candidates.values())
    .filter((candidate) => candidate.score >= 0.42)
    .sort((left, right) =>
      right.score - left.score ||
      (left.source === 'catalog' ? -1 : 1) - (right.source === 'catalog' ? -1 : 1) ||
      (right.occurrences || 0) - (left.occurrences || 0) ||
      left.name.localeCompare(right.name, 'pt-BR')
    )
    .slice(0, limit);
}
