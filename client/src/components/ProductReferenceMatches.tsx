import { History, PackageCheck, Search } from 'lucide-react';
import type { ProductSearchCandidate } from '../lib/productSearch';

interface ProductReferenceMatchesProps {
  candidates: ProductSearchCandidate[];
  onSelect: (name: string) => void;
}

export function ProductReferenceMatches({ candidates, onSelect }: ProductReferenceMatchesProps) {
  if (candidates.length === 0) return null;

  return (
    <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-2.5 space-y-2">
      <div className="flex items-start gap-2">
        <Search className="w-4 h-4 text-amber-700 mt-0.5 shrink-0" />
        <div>
          <div className="text-xs font-semibold text-amber-950">Encontramos nomes parecidos</div>
          <p className="text-[11px] leading-relaxed text-amber-900/75">
            Confira antes de criar um item novo. Clique em uma opção para usar o nome padronizado.
          </p>
        </div>
      </div>

      <div className="space-y-1.5">
        {candidates.map((candidate) => {
          const isCatalog = candidate.source === 'catalog';
          return (
            <button
              key={`${candidate.source}-${candidate.name}`}
              type="button"
              onClick={() => onSelect(candidate.name)}
              className="w-full rounded-md border border-amber-200/80 bg-white px-2.5 py-2 text-left transition-colors hover:border-amber-400 hover:bg-amber-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
            >
              <div className="flex items-start gap-2">
                {isCatalog ? (
                  <PackageCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-700" />
                ) : (
                  <History className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700" />
                )}
                <div className="min-w-0 flex-1">
                  <div className="truncate text-xs font-semibold text-slate-800">{candidate.name}</div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-slate-500">
                    <span>{isCatalog ? 'Já está no catálogo' : 'Encontrado no histórico'}</span>
                    {candidate.category && <span>• {candidate.category}</span>}
                    {candidate.unit && <span>• {candidate.unit}</span>}
                    {!isCatalog && candidate.occurrences && (
                      <span>• {candidate.occurrences} ocorrência(s)</span>
                    )}
                  </div>
                </div>
                <span className="shrink-0 text-[10px] font-semibold text-amber-800">Usar nome</span>
              </div>
            </button>
          );
        })}
      </div>

      <p className="text-[10px] leading-relaxed text-amber-900/65">
        Histórico serve apenas como referência. Nada é incluído automaticamente no catálogo ou na lista mestra.
      </p>
    </div>
  );
}
