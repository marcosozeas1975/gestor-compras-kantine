import React, { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import type { Product, UnitOfMeasure } from '../types';
import { suggestInputs, type SupplierProductConversion } from '../lib/nfeLaunch';
import { loadProductConversions, loadTakeatInputNames, saveProductConversions } from '../lib/nfeLaunchCloud';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Save, Scale } from 'lucide-react';

/** Por enquanto o fluxo de lançamento atende só a Kantine Matriz. */
const MATRIZ_RESTAURANT_ID = '40695';

interface Props {
  supplierId: string;
  items: Array<{ productId: string; productName: string; unit: UnitOfMeasure }>;
  productMap: Map<string, Product>;
  currentUserId?: string;
  currentUserName?: string;
}

interface Row {
  supplierUnit: string;
  conversionFactor: string;
  takeatUnit: string;
  takeatInputName: string;
}

/**
 * Conversão de unidades por produto, preenchida na cotação. Quando a NF
 * deste fornecedor chegar, a tela de Lançamentos usa estes dados para
 * sugerir a regra de cada item.
 */
export function QuoteConversionPanel({ supplierId, items, productMap, currentUserId, currentUserName }: Props) {
  const [saved, setSaved] = useState<Map<string, SupplierProductConversion>>(new Map());
  const [rows, setRows] = useState<Record<string, Row>>({});
  const [inputNames, setInputNames] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [unavailable, setUnavailable] = useState(false);

  const uniqueItems = useMemo(() => {
    const seen = new Set<string>();
    return items.filter((i) => i.productId && !seen.has(i.productId) && seen.add(i.productId));
  }, [items]);
  const itemsKey = uniqueItems.map((i) => `${i.productId}:${i.unit}`).join('|');

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    Promise.all([
      loadProductConversions(supplierId, MATRIZ_RESTAURANT_ID),
      loadTakeatInputNames(MATRIZ_RESTAURANT_ID).catch(() => [])
    ])
      .then(([convs, catalog]) => {
        if (cancelled) return;
        const map = new Map(convs.map((c) => [c.productId, c]));
        setSaved(map);
        setInputNames(catalog.map((c) => c.name));
        const next: Record<string, Row> = {};
        for (const item of uniqueItems) {
          const conv = map.get(item.productId);
          const product = productMap.get(item.productId);
          next[item.productId] = {
            supplierUnit: conv?.supplierUnit || item.unit,
            conversionFactor: conv ? String(conv.conversionFactor) : '1',
            takeatUnit: conv?.takeatUnit || product?.unit || item.unit,
            takeatInputName: conv?.takeatInputName || ''
          };
        }
        setRows(next);
      })
      .catch(() => { if (!cancelled) setUnavailable(true); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [supplierId, itemsKey]);

  const update = (productId: string, patch: Partial<Row>) =>
    setRows((prev) => ({ ...prev, [productId]: { ...prev[productId], ...patch } }));

  const configuredCount = uniqueItems.filter((i) => saved.get(i.productId)?.takeatInputName).length;

  const save = async () => {
    const toSave: SupplierProductConversion[] = [];
    for (const item of uniqueItems) {
      const r = rows[item.productId];
      if (!r) continue;
      const factor = Number(String(r.conversionFactor).replace(',', '.'));
      if (!(factor > 0)) {
        toast.error(`Fator inválido em ${item.productName}.`);
        return;
      }
      toSave.push({
        supplierId,
        restaurantId: MATRIZ_RESTAURANT_ID,
        productId: item.productId,
        supplierUnit: r.supplierUnit,
        conversionFactor: factor,
        takeatInputName: r.takeatInputName || undefined,
        takeatUnit: r.takeatUnit
      });
    }
    setSaving(true);
    try {
      await saveProductConversions(toSave, { id: currentUserId, name: currentUserName });
      setSaved(new Map(toSave.map((c) => [c.productId, c])));
      toast.success('Conversões salvas. Elas serão usadas quando a NF deste fornecedor chegar.');
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      toast.error(/does not exist|could not find the table/i.test(message)
        ? 'A tabela de conversões ainda não foi criada no banco.'
        : `Erro ao salvar as conversões: ${message}`);
    } finally {
      setSaving(false);
    }
  };

  if (uniqueItems.length === 0) return null;

  return (
    <details className="rounded border border-slate-200 bg-white">
      <summary className="flex cursor-pointer flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs">
        <span className="flex items-center gap-2 font-semibold text-slate-800">
          <Scale className="h-3.5 w-3.5 text-indigo-600" /> Conversão para o estoque (Takeat)
        </span>
        <span className="text-[11px] text-slate-500">
          {loading ? 'carregando…' : `${configuredCount} de ${uniqueItems.length} produtos com conversão`}
        </span>
      </summary>
      <div className="space-y-2 border-t border-slate-100 px-3 py-3">
        <p className="text-[11px] text-slate-500">
          Informe como o fornecedor vende cada produto e quanto isso vale no estoque. Ex.: vende em CX, 1 CX = 10 KG.
          Quando a NF chegar, a aba Lançamentos NF já sugere a regra com estes dados.
        </p>
        {inputNames.length === 0 && !loading && (
          <p className="text-[11px] text-amber-700">
            A lista de insumos da Takeat ainda não foi carregada: use “Atualizar lista de insumos” na aba Lançamentos NF para ter sugestões.
          </p>
        )}
        {unavailable ? (
          <p className="text-xs text-amber-700">Não foi possível carregar as conversões agora.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[860px] text-xs">
              <thead className="text-[10px] uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-2 py-1.5 text-left">Produto</th>
                  <th className="px-2 py-1.5 text-left">Fornecedor vende em</th>
                  <th className="px-2 py-1.5 text-left">1 unidade do fornecedor =</th>
                  <th className="px-2 py-1.5 text-left">Insumo na Takeat</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {uniqueItems.map((item) => {
                  const r = rows[item.productId];
                  if (!r) return null;
                  const exact = inputNames.includes(r.takeatInputName);
                  const suggestions = exact ? [] : suggestInputs(r.takeatInputName || item.productName, inputNames, 5);
                  return (
                    <tr key={item.productId} className="align-top">
                      <td className="px-2 py-2 font-medium text-slate-800">{item.productName}</td>
                      <td className="px-2 py-2">
                        <Input className="h-8 w-20 text-xs uppercase" value={r.supplierUnit}
                          onChange={(e) => update(item.productId, { supplierUnit: e.target.value.toUpperCase() })} />
                      </td>
                      <td className="px-2 py-2">
                        <div className="flex items-center gap-1">
                          <Input className="h-8 w-20 text-xs" inputMode="decimal" value={r.conversionFactor}
                            onChange={(e) => update(item.productId, { conversionFactor: e.target.value })} />
                          <Input className="h-8 w-16 text-xs uppercase" value={r.takeatUnit}
                            onChange={(e) => update(item.productId, { takeatUnit: e.target.value.toUpperCase() })} />
                        </div>
                      </td>
                      <td className="px-2 py-2">
                        <Input list="quote-takeat-input-catalog" className="h-8 w-64 text-xs" placeholder="Nome do insumo na Takeat"
                          value={r.takeatInputName}
                          onChange={(e) => update(item.productId, { takeatInputName: e.target.value })} />
                        {suggestions.length > 0 && (
                          <div className="mt-1 flex flex-wrap gap-1">
                            {suggestions.map((s) => (
                              <button key={s} type="button"
                                className="rounded border border-slate-200 px-1.5 py-0.5 text-[10px] text-slate-600 hover:bg-slate-100"
                                onClick={() => update(item.productId, { takeatInputName: s })}>
                                {s}
                              </button>
                            ))}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <datalist id="quote-takeat-input-catalog">
              {inputNames.map((n) => <option key={n} value={n} />)}
            </datalist>
          </div>
        )}
        <div className="flex justify-end">
          <Button type="button" size="sm" className="h-8 gap-1 text-xs" disabled={saving || loading || unavailable} onClick={save}>
            <Save className="h-3.5 w-3.5" /> Salvar conversões
          </Button>
        </div>
      </div>
    </details>
  );
}
