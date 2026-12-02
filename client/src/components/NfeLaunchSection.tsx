import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import type { AppDatabase, Supplier } from '../types';
import { matchSupplierForTakeatNfe, resolveOrCreateSupplierFromTakeatNfe } from '../lib/takeatIntegration';
import { saveDatabase } from '../lib/storage';
import { learnRules } from '../lib/nfeLearning';
import * as XLSX from 'xlsx';
import {
  fetchTakeatNfeDetail,
  fetchTakeatReceivedNfes,
  type TakeatNfeDetailParsed,
  type TakeatNfeListItem
} from '../lib/takeatApi';
import {
  NFE_PAYMENT_FORMS,
  PAYMENT_KIND_LABELS,
  applyRulesToLines,
  compareOrderWithInvoice,
  findSupplierByDocument,
  launchReadiness,
  openOrdersForSupplier,
  suggestInputs,
  suggestRuleFromConversions,
  parseInputSheetRows,
  type LaunchLine,
  type SupplierProductConversion,
  type PaymentKind,
  type SupplierFinanceDefaults,
  type SupplierItemRule
} from '../lib/nfeLaunch';
import {
  loadFinanceDefaults,
  loadLaunchStatuses,
  loadProductConversions,
  replaceTakeatInputCatalog,
  loadLearnedRules,
  loadTakeatInputsById,
  saveLearnedRules,
  type StoredLearnedRule,
  loadSupplierRules,
  loadTakeatInputNames,
  saveFinanceDefaults,
  saveLaunchStatus,
  upsertSupplierRule,
  type LaunchPatch,
  type LaunchStatus
} from '../lib/nfeLaunchCloud';
import { getSupabaseClient } from '../lib/supabaseClient';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { AlertTriangle, CheckCircle2, ClipboardCopy, FileCheck2, RefreshCw, Save, Sparkles, Upload } from 'lucide-react';

/** Por enquanto o fluxo atende só a Kantine Matriz. */
const MATRIZ_RESTAURANT_ID = '40695';

interface Props {
  db: AppDatabase;
  onUpdateDb: (db: AppDatabase) => void;
  currentUserId?: string;
  currentUserName?: string;
}

interface RuleDraft {
  productId: string;
  takeatInputName: string;
  takeatUnit: string;
  conversionFactor: string;
  takeatInputId?: number;
}

const brl = (v?: number) =>
  v === undefined || Number.isNaN(v) ? '—' : v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const num = (v?: number, d = 3) =>
  v === undefined || Number.isNaN(v) ? '—' : v.toLocaleString('pt-BR', { maximumFractionDigits: d });
const dateBr = (s?: string) => {
  if (!s) return '—';
  const d = new Date(s.length === 10 ? `${s}T12:00:00` : s);
  return Number.isNaN(d.getTime()) ? s : d.toLocaleDateString('pt-BR');
};
/** A Takeat exige data e hora ISO com fuso (ex.: 2026-11-15T00:00:00-03:00). */
export const daysAgoIso = (days: number, now = new Date()) => {
  const d = new Date(now.getTime() - days * 86_400_000);
  const local = d.toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
  return `${local}T00:00:00-03:00`;
};

function statusBadge(status?: LaunchStatus) {
  if (status?.handsPostedAt && status?.takeatPostedAt) return <Badge className="bg-emerald-600 text-white">Lançada</Badge>;
  if (status?.takeatPostedAt) return <Badge className="bg-sky-600 text-white">Takeat ok · falta Hands</Badge>;
  if (status?.approvedAt) return <Badge className="bg-indigo-600 text-white">Aprovada</Badge>;
  return <Badge variant="outline" className="text-slate-600">A conferir</Badge>;
}

const LINE_STATUS: Record<LaunchLine['status'], { label: string; cls: string }> = {
  ready: { label: 'Pronto', cls: 'bg-emerald-100 text-emerald-800' },
  needs_rule: { label: 'Sem regra', cls: 'bg-amber-100 text-amber-800' },
  incomplete_rule: { label: 'Regra incompleta', cls: 'bg-amber-100 text-amber-800' },
  unit_changed: { label: 'Unidade mudou', cls: 'bg-rose-100 text-rose-800' }
};

export function NfeLaunchSection({ db, onUpdateDb, currentUserId, currentUserName }: Props) {
  const user = useMemo(() => ({ id: currentUserId, name: currentUserName }), [currentUserId, currentUserName]);
  const [periodDays, setPeriodDays] = useState(15);
  const [loadingList, setLoadingList] = useState(false);
  const [nfes, setNfes] = useState<TakeatNfeListItem[]>([]);
  const [statuses, setStatuses] = useState<Map<string, LaunchStatus>>(new Map());
  const [inputCatalog, setInputCatalog] = useState<Array<{ name: string; unit?: string }>>([]);

  const [openNfe, setOpenNfe] = useState<TakeatNfeListItem | null>(null);
  const [detail, setDetail] = useState<TakeatNfeDetailParsed | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [rules, setRules] = useState<SupplierItemRule[]>([]);
  const [drafts, setDrafts] = useState<Record<string, RuleDraft>>({});
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [finance, setFinance] = useState<SupplierFinanceDefaults | undefined>();
  const [handsAccount, setHandsAccount] = useState('');
  const [paymentKind, setPaymentKind] = useState<PaymentKind | ''>('');
  const [saveAsDefault, setSaveAsDefault] = useState(true);
  const [launchNotes, setLaunchNotes] = useState('');
  const [selectedOrderId, setSelectedOrderId] = useState('');
  const [busy, setBusy] = useState(false);
  const [linkSupplierId, setLinkSupplierId] = useState('');
  const [suggestionNotes, setSuggestionNotes] = useState<Record<string, string>>({});
  const [importingCatalog, setImportingCatalog] = useState(false);
  const [inputsById, setInputsById] = useState<Map<number, { name: string; unit?: string }>>(new Map());
  const [learned, setLearned] = useState<StoredLearnedRule[]>([]);
  const [learning, setLearning] = useState<string | null>(null);

  useEffect(() => {
    loadTakeatInputsById(MATRIZ_RESTAURANT_ID).then(setInputsById).catch(() => undefined);
  }, []);

  /** Lê as NFs confirmadas dos últimos 90 dias e aprende insumo e fator de cada item. */
  const learnFromHistory = async () => {
    setLearning('Buscando NFs confirmadas…');
    try {
      const list = await fetchTakeatReceivedNfes({ restaurantId: MATRIZ_RESTAURANT_ID, startDate: daysAgoIso(90), pendente: false });
      const confirmed = list.filter((n) => n.manifestationType === 'confirmacao');
      const details: TakeatNfeDetailParsed[] = [];
      let done = 0;
      let failed = 0;
      const queue = [...confirmed];
      const worker = async () => {
        while (queue.length) {
          const n = queue.shift()!;
          try {
            details.push(await fetchTakeatNfeDetail({ restaurantId: MATRIZ_RESTAURANT_ID, nfeReceivedId: n.id }));
          } catch {
            failed += 1;
          }
          done += 1;
          setLearning(`Lendo NFs confirmadas… ${done} de ${confirmed.length}`);
        }
      };
      await Promise.all([worker(), worker(), worker(), worker()]);
      const rules = learnRules(details);
      setLearning('Gravando regras aprendidas…');
      await saveLearnedRules(MATRIZ_RESTAURANT_ID, rules);
      const ids = await loadTakeatInputsById(MATRIZ_RESTAURANT_ID);
      setInputsById(ids);
      const missing = new Set(rules.map((r) => r.takeatInputId).filter((id) => !ids.has(id))).size;
      const conflicts = rules.filter((r) => r.conflicting).length;
      toast.success(
        `${rules.length} regras aprendidas de ${details.length} NFs confirmadas` +
        (conflicts ? ` (${conflicts} com insumos ou fatores diferentes entre NFs)` : '') +
        (missing ? `. ${missing} insumos ainda sem nome no catálogo.` : '.') +
        (failed ? ` ${failed} NFs não puderam ser lidas.` : '')
      );
    } catch (err) {
      toast.error(`Não foi possível aprender com o histórico: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setLearning(null);
    }
  };
  const catalogFileRef = React.useRef<HTMLInputElement>(null);

  const importCatalogFile = async (file: File) => {
    setImportingCatalog(true);
    try {
      const buffer = await file.arrayBuffer();
      const wb = XLSX.read(buffer, { type: 'array' });
      const sheet = wb.Sheets[wb.SheetNames[0]];
      const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, blankrows: false, defval: '' });
      const inputs = parseInputSheetRows(rows);
      if (inputs.length === 0) {
        toast.error('Não encontrei a coluna com o nome do insumo. A planilha precisa ter um cabeçalho como "Insumo" ou "Nome".');
        return;
      }
      const result = await replaceTakeatInputCatalog(MATRIZ_RESTAURANT_ID, inputs);
      setInputCatalog(await loadTakeatInputNames(MATRIZ_RESTAURANT_ID));
      toast.success(`${result.active} insumos carregados${result.deactivated ? `, ${result.deactivated} que não estavam na lista foram desativados` : ''}.`);
    } catch (err) {
      toast.error(`Erro ao importar a lista: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setImportingCatalog(false);
      if (catalogFileRef.current) catalogFileRef.current.value = '';
    }
  };

  const productsSorted = useMemo(
    () => [...db.products].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')),
    [db.products]
  );
  const productById = useMemo(() => new Map(db.products.map((p) => [p.id, p])), [db.products]);
  const productNameById = useMemo(() => new Map(db.products.map((p) => [p.id, p.name])), [db.products]);

  /** Rascunho de regra: a regra salva; sem ela, a conversão da cotação; sem nada, vazio. */
  const draftsFor = (lines: LaunchLine[], conversions: SupplierProductConversion[], learnedRules: StoredLearnedRule[] = []) => {
    const learnedByCode = new Map(learnedRules.map((r) => [r.supplierItemCode, r]));
    const next: Record<string, RuleDraft> = {};
    const notes: Record<string, string> = {};
    for (const l of lines) {
      if (l.rule) {
        next[l.itemKey] = {
          productId: l.rule.productId || '',
          takeatInputName: l.rule.takeatInputName || '',
          takeatUnit: l.rule.takeatUnit || '',
          conversionFactor: String(l.rule.conversionFactor),
          takeatInputId: l.rule.takeatInputId
        };
        continue;
      }
      const sug = suggestRuleFromConversions(l.line, conversions, productNameById);
      const lr = learnedByCode.get(l.itemKey);
      if (lr?.takeatInputId && lr.conversionFactor) {
        const input = inputsById.get(lr.takeatInputId);
        notes[l.itemKey] = `Aprendido de ${lr.samples} NF(s) confirmada(s)` +
          (lr.conflicting ? ' — atenção: já caiu em insumos/fatores diferentes' : '') +
          (input ? '' : ` — insumo #${lr.takeatInputId} sem nome no catálogo`);
        next[l.itemKey] = {
          productId: sug?.productId || '',
          takeatInputName: input?.name || `#${lr.takeatInputId}`,
          takeatUnit: input?.unit || sug?.takeatUnit || '',
          conversionFactor: String(lr.conversionFactor),
          takeatInputId: lr.takeatInputId
        };
        continue;
      }
      if (sug) notes[l.itemKey] = sug.note;
      next[l.itemKey] = {
        productId: sug?.productId || '',
        takeatInputName: sug?.takeatInputName || '',
        takeatUnit: sug?.takeatUnit || (l.line.rawUnit || l.line.unit || ''),
        conversionFactor: sug?.conversionFactor !== undefined ? String(sug.conversionFactor) : (sug ? '' : '1')
      };
    }
    return { next, notes };
  };
  const inputNames = useMemo(() => inputCatalog.map((i) => i.name), [inputCatalog]);

  const resolveSupplier = useCallback(
    (nfe: { supplierName: string; supplierDocument?: string }): Supplier | undefined =>
      findSupplierByDocument(db.suppliers, nfe.supplierDocument) ||
      matchSupplierForTakeatNfe(nfe, db.suppliers, db.takeatNfeImports || []),
    [db.suppliers, db.takeatNfeImports]
  );
  const supplier = useMemo(() => (detail ? resolveSupplier(detail) : undefined), [detail, resolveSupplier]);
  const suppliersWithoutDocument = useMemo(
    () => db.suppliers.filter((s) => !s.taxDocument?.replace(/\D/g, '')).sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')),
    [db.suppliers]
  );

  // Quando o fornecedor passa a ser reconhecido (ex.: CNPJ vinculado agora), carrega as regras dele.
  useEffect(() => {
    if (!detail || !supplier) return;
    let cancelled = false;
    Promise.all([
      loadSupplierRules(supplier.id, MATRIZ_RESTAURANT_ID),
      loadFinanceDefaults(supplier.id),
      loadProductConversions(supplier.id, MATRIZ_RESTAURANT_ID).catch(() => [])
    ])
      .then(([r, f, convs]) => {
        if (cancelled) return;
        setRules(r);
        setFinance(f);
        const { next: fresh, notes } = draftsFor(applyRulesToLines(detail.lines, r), convs, learned);
        setSuggestionNotes(notes);
        setDrafts((prev) => {
          const next = { ...prev };
          for (const [key, draft] of Object.entries(fresh)) {
            const current = prev[key];
            // Mantém o que o usuário já digitou; só preenche o que está vazio.
            if (!current || !current.takeatInputName.trim() || r.some((rule) => rule.supplierItemCode === key)) next[key] = draft;
          }
          return next;
        });
        if (f) {
          setHandsAccount((cur) => cur || f.handsAccount || '');
          setPaymentKind((cur) => cur || f.paymentKind || '');
        }
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [detail, supplier?.id]);

  const commitSuppliers = (nextSuppliers: Supplier[], message: string) => {
    const updatedDb = { ...db, suppliers: nextSuppliers };
    onUpdateDb(updatedDb);
    saveDatabase(updatedDb);
    toast.success(message);
  };

  const linkDocumentToSupplier = () => {
    if (!detail || !linkSupplierId) return;
    const target = db.suppliers.find((s) => s.id === linkSupplierId);
    if (!target) return;
    commitSuppliers(
      db.suppliers.map((s) => (s.id === target.id ? { ...s, taxDocument: detail.supplierDocument } : s)),
      `CNPJ vinculado a ${target.name}.`
    );
    setLinkSupplierId('');
  };

  const createSupplierFromNfe = () => {
    if (!detail) return;
    try {
      const { supplier: created, created: isNew } = resolveOrCreateSupplierFromTakeatNfe(detail, db.suppliers, db.takeatNfeImports || []);
      const next = isNew ? [...db.suppliers, created] : db.suppliers.map((s) => (s.id === created.id ? created : s));
      commitSuppliers(next, isNew ? `Fornecedor ${created.name} cadastrado.` : `Fornecedor ${created.name} atualizado.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };
  const launchLines = useMemo(() => (detail ? applyRulesToLines(detail.lines, rules) : []), [detail, rules]);
  const readiness = launchReadiness(launchLines);
  const openOrders = useMemo(() => openOrdersForSupplier(db.purchaseOrders, supplier?.id), [db.purchaseOrders, supplier]);
  const selectedOrder = openOrders.find((o) => o.id === selectedOrderId);
  const comparison = useMemo(
    () => (selectedOrder ? compareOrderWithInvoice(selectedOrder, launchLines) : []),
    [selectedOrder, launchLines]
  );
  const currentStatus = openNfe ? statuses.get(openNfe.accessKey) : undefined;

  const refreshList = useCallback(async () => {
    if (!getSupabaseClient()) return;
    setLoadingList(true);
    try {
      const list = await fetchTakeatReceivedNfes({
        restaurantId: MATRIZ_RESTAURANT_ID,
        startDate: daysAgoIso(periodDays),
        pendente: true
      });
      list.sort((a, b) => (b.issuedAt || '').localeCompare(a.issuedAt || ''));
      setNfes(list);
      setStatuses(await loadLaunchStatuses(MATRIZ_RESTAURANT_ID, list.map((n) => n.accessKey).filter(Boolean)));
    } catch (err) {
      toast.error(`Não foi possível buscar as NFs: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setLoadingList(false);
    }
  }, [periodDays]);

  useEffect(() => {
    refreshList();
  }, [refreshList]);

  useEffect(() => {
    loadTakeatInputNames(MATRIZ_RESTAURANT_ID).then(setInputCatalog).catch(() => setInputCatalog([]));
  }, []);

  const openDetail = async (nfe: TakeatNfeListItem) => {
    setOpenNfe(nfe);
    setDetail(null);
    setRules([]);
    setFinance(undefined);
    setSelectedOrderId('');
    setLoadingDetail(true);
    try {
      const d = await fetchTakeatNfeDetail({ restaurantId: MATRIZ_RESTAURANT_ID, nfeReceivedId: nfe.id });
      const sup = resolveSupplier(d);
      const learnedRules = await loadLearnedRules(MATRIZ_RESTAURANT_ID, (d.supplierDocument || '').replace(/\D/g, '')).catch(() => [] as StoredLearnedRule[]);
      setLearned(learnedRules);
      const [r, f, convs] = sup
        ? await Promise.all([
          loadSupplierRules(sup.id, MATRIZ_RESTAURANT_ID),
          loadFinanceDefaults(sup.id),
          loadProductConversions(sup.id, MATRIZ_RESTAURANT_ID).catch(() => [] as SupplierProductConversion[])
        ])
        : [[] as SupplierItemRule[], undefined, [] as SupplierProductConversion[]];
      setDetail(d);
      setRules(r);
      setFinance(f);
      const { next, notes } = draftsFor(applyRulesToLines(d.lines, r), convs, learnedRules);
      setDrafts(next);
      setSuggestionNotes(notes);
      const st = statuses.get(nfe.accessKey);
      setHandsAccount(st?.handsAccount || f?.handsAccount || '');
      setPaymentKind(st?.paymentKind || f?.paymentKind || '');
      setLaunchNotes(st?.launchNotes || '');
      const orders = openOrdersForSupplier(db.purchaseOrders, sup?.id);
      setSelectedOrderId(st?.purchaseOrderId || orders[0]?.id || '');
    } catch (err) {
      toast.error(`Não foi possível abrir a NF: ${err instanceof Error ? err.message : String(err)}`);
      setOpenNfe(null);
    } finally {
      setLoadingDetail(false);
    }
  };

  const updateDraft = (key: string, patch: Partial<RuleDraft>) =>
    setDrafts((prev) => ({ ...prev, [key]: { ...prev[key], ...patch } }));

  const saveRule = async (l: LaunchLine, quiet = false): Promise<boolean> => {
    if (!supplier) {
      toast.error('Cadastre o fornecedor com o CNPJ antes de salvar regras.');
      return false;
    }
    const d = drafts[l.itemKey];
    const factor = Number(String(d?.conversionFactor || '').replace(',', '.'));
    if (!d?.takeatInputName.trim()) {
      if (!quiet) toast.error('Informe o insumo da Takeat.');
      return false;
    }
    if (!(factor > 0)) {
      if (!quiet) toast.error('O fator de conversão precisa ser maior que zero.');
      return false;
    }
    setSavingKey(l.itemKey);
    try {
      const saved = await upsertSupplierRule({
        supplierId: supplier.id,
        restaurantId: MATRIZ_RESTAURANT_ID,
        supplierItemCode: l.itemKey,
        supplierItemDescription: l.line.productName,
        nfeUnit: l.line.rawUnit || l.line.unit,
        productId: d.productId || undefined,
        takeatInputName: d.takeatInputName,
        takeatInputId: d.takeatInputId ?? Array.from(inputsById.entries()).find(([, v]) => v.name === d.takeatInputName)?.[0],
        takeatUnit: d.takeatUnit,
        conversionFactor: factor
      }, user);
      setRules((prev) => [...prev.filter((r) => r.supplierItemCode !== saved.supplierItemCode), saved]);
      if (!inputNames.includes(saved.takeatInputName || '')) {
        // O catálogo cresce com os insumos usados nas regras.
        const c = getSupabaseClient();
        await c?.from('takeat_inputs').upsert({
          restaurant_id: MATRIZ_RESTAURANT_ID,
          name: saved.takeatInputName,
          unit: saved.takeatUnit || null
        }, { onConflict: 'restaurant_id,name' });
        setInputCatalog((prev) => [...prev, { name: saved.takeatInputName!, unit: saved.takeatUnit }]);
      }
      if (!quiet) toast.success('Regra salva. A próxima NF deste fornecedor já vem convertida.');
      return true;
    } catch (err) {
      toast.error(`Erro ao salvar a regra: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    } finally {
      setSavingKey(null);
    }
  };

  const saveAllRules = async () => {
    let saved = 0;
    let skipped = 0;
    for (const l of launchLines) {
      const d = drafts[l.itemKey];
      if (!d?.takeatInputName.trim()) { skipped += 1; continue; }
      if (await saveRule(l, true)) saved += 1; else skipped += 1;
    }
    if (saved > 0) toast.success(`${saved} regra(s) salva(s).${skipped ? ` ${skipped} item(ns) ficaram sem insumo ou fator.` : ''}`);
    else toast.error('Nenhuma regra salva: preencha o insumo da Takeat e o fator.');
  };

  const persist = async (patch: LaunchPatch, okMessage: string) => {
    if (!detail || !openNfe) return;
    setBusy(true);
    try {
      await saveLaunchStatus(detail, supplier?.id, patch, user);
      if (saveAsDefault && supplier && (handsAccount || paymentKind)) {
        await saveFinanceDefaults({
          supplierId: supplier.id,
          handsAccount: handsAccount || undefined,
          paymentKind: (paymentKind || undefined) as PaymentKind | undefined
        }, user);
      }
      setStatuses(await loadLaunchStatuses(MATRIZ_RESTAURANT_ID, nfes.map((n) => n.accessKey).filter(Boolean)));
      toast.success(okMessage);
    } catch (err) {
      toast.error(`Erro ao salvar: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const financeFields = (): LaunchPatch => ({
    hands_account: handsAccount.trim() || null,
    payment_kind: (paymentKind || null) as PaymentKind | null,
    launch_notes: launchNotes.trim() || null
  });

  const approve = () => {
    if (detail && detail.lines.length === 0) {
      toast.error('A Takeat ainda não tem os itens desta NF (só o resumo). Aguarde a NF completa para aprovar.');
      return;
    }
    if (!readiness.allReady) {
      toast.error(supplier ? 'Ainda há itens sem regra salva. Use “Salvar todas as regras”.' : 'Vincule ou cadastre o fornecedor antes de aprovar.');
      return;
    }
    if (!handsAccount.trim() || !paymentKind) {
      toast.error('Informe a conta contábil da Hands e o tipo.');
      return;
    }
    const now = new Date().toISOString();
    persist({ ...financeFields(), approved_at: now, approved_by: user.id || null, approved_by_name: user.name || null }, 'NF aprovada para lançamento.');
  };

  const markPosted = (target: 'takeat' | 'hands', undo = false) => {
    const now = undo ? null : new Date().toISOString();
    const by = undo ? null : user.name || null;
    const patch: LaunchPatch = target === 'takeat'
      ? { takeat_posted_at: now, takeat_posted_by_name: by }
      : { hands_posted_at: now, hands_posted_by_name: by };
    persist({ ...financeFields(), ...patch }, undo ? 'Marcação desfeita.' : `Marcada como lançada na ${target === 'takeat' ? 'Takeat' : 'Hands'}.`);
  };

  const fichaText = () => {
    if (!detail) return '';
    const lines = launchLines.map((l) =>
      `- [${l.itemKey}] ${l.line.productName}: ${num(l.line.quantity)} ${l.line.rawUnit || l.line.unit}` +
      (l.status === 'ready'
        ? ` → ${l.rule?.takeatInputName}: ${num(l.stockQuantity)} ${l.stockUnit || ''} (custo un. ${brl(l.stockUnitCost)})`
        : ` → PENDENTE (${LINE_STATUS[l.status].label})`)
    );
    const dups = (detail.billing?.duplicatas || []).map((d) => `${d.numero || '-'} venc. ${dateBr(d.vencimento)} ${brl(d.valor)}`).join('; ');
    const forms = (detail.billing?.formasPagamento || []).map((f) => NFE_PAYMENT_FORMS[f.forma || ''] || f.forma || '?').join(', ');
    return [
      `NF ${detail.number || ''} — ${detail.supplierName} (CNPJ ${detail.supplierDocument || '—'})`,
      `Emissão ${dateBr(detail.issuedAt)} · Total ${brl(detail.totalAmount)} · Chave ${detail.accessKey}`,
      `Pedido: ${selectedOrder ? `${dateBr(selectedOrder.orderDate)} (${selectedOrder.id})` : 'sem pedido / regularização'}`,
      'TAKEAT (manifesto):',
      ...lines,
      'HANDS:',
      `- Conta contábil: ${handsAccount || '—'} · Tipo: ${paymentKind ? PAYMENT_KIND_LABELS[paymentKind] : '—'}`,
      `- Pagamento: ${forms || '—'} · Parcelas: ${dups || '—'}`,
      launchNotes ? `Obs.: ${launchNotes}` : ''
    ].filter(Boolean).join('\n');
  };

  const copyFicha = async () => {
    try {
      await navigator.clipboard.writeText(fichaText());
      toast.success('Ficha copiada.');
    } catch {
      toast.error('Não foi possível copiar.');
    }
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle className="text-base flex items-center gap-2"><FileCheck2 className="w-4 h-4 text-indigo-600" /> Lançamento de NFs — Kantine Matriz</CardTitle>
              <CardDescription className="text-xs">
                NFs pendentes no manifesto da Takeat. Confira as regras de conversão, aprove e acompanhe o lançamento na Takeat e na Hands.
              </CardDescription>
            </div>
            <div className="flex items-center gap-2">
              <select
                className="h-9 rounded-md border border-slate-200 bg-white px-2 text-xs"
                value={periodDays}
                onChange={(e) => setPeriodDays(Number(e.target.value))}
              >
                <option value={7}>Últimos 7 dias</option>
                <option value={15}>Últimos 15 dias</option>
                <option value={30}>Últimos 30 dias</option>
                <option value={60}>Últimos 60 dias</option>
              </select>
              <input
                ref={catalogFileRef}
                type="file"
                accept=".xlsx,.xls,.csv"
                className="hidden"
                onChange={(e) => { const f = e.target.files?.[0]; if (f) void importCatalogFile(f); }}
              />
              <Button size="sm" variant="outline" className="h-9 text-xs gap-1.5" disabled={Boolean(learning)}
                title="Lê as NFs já confirmadas na Takeat (90 dias) e aprende insumo e fator de cada item"
                onClick={() => { void learnFromHistory(); }}>
                <Sparkles className="w-3.5 h-3.5" /> {learning || 'Aprender com o histórico'}
              </Button>
              <Button size="sm" variant="outline" className="h-9 text-xs gap-1.5" disabled={importingCatalog}
                title="Envie a planilha de insumos exportada da Takeat (Kantine Matriz)"
                onClick={() => catalogFileRef.current?.click()}>
                <Upload className="w-3.5 h-3.5" />
                {importingCatalog ? 'Importando…' : `Atualizar lista de insumos (${inputCatalog.length})`}
              </Button>
              <Button size="sm" variant="outline" onClick={refreshList} disabled={loadingList} className="h-9 text-xs gap-1.5">
                <RefreshCw className={`w-3.5 h-3.5 ${loadingList ? 'animate-spin' : ''}`} /> Atualizar
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {nfes.length === 0 ? (
            <p className="text-sm text-slate-500 py-6 text-center">{loadingList ? 'Buscando NFs na Takeat…' : 'Nenhuma NF pendente no período.'}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-left text-slate-500 border-b">
                    <th className="py-2 pr-3">Emissão</th>
                    <th className="py-2 pr-3">Fornecedor</th>
                    <th className="py-2 pr-3">NF</th>
                    <th className="py-2 pr-3 text-right">Valor</th>
                    <th className="py-2 pr-3">Situação</th>
                    <th className="py-2" />
                  </tr>
                </thead>
                <tbody>
                  {nfes.map((n) => {
                    const known = Boolean(resolveSupplier(n));
                    return (
                      <tr key={n.id} className="border-b last:border-0 hover:bg-slate-50">
                        <td className="py-2 pr-3 whitespace-nowrap">{dateBr(n.issuedAt)}</td>
                        <td className="py-2 pr-3">
                          <div className="font-medium text-slate-800">{n.supplierName}</div>
                          {!known && <div className="text-[10px] text-amber-700">Fornecedor sem CNPJ no gestor</div>}
                          {n.complete === false && <div className="text-[10px] text-slate-500">Takeat ainda sem os itens (só o resumo da NF)</div>}
                        </td>
                        <td className="py-2 pr-3">{Number(n.number || 0) || n.number}</td>
                        <td className="py-2 pr-3 text-right whitespace-nowrap">{brl(n.totalAmount)}</td>
                        <td className="py-2 pr-3">{statusBadge(statuses.get(n.accessKey))}</td>
                        <td className="py-2 text-right">
                          <Button size="sm" className="h-7 text-xs" onClick={() => openDetail(n)}>Abrir</Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <datalist id="takeat-input-catalog">
        {inputNames.map((name) => <option key={name} value={name} />)}
      </datalist>

      <Dialog open={Boolean(openNfe)} onOpenChange={(open) => { if (!open) { setOpenNfe(null); setDetail(null); } }}>
        <DialogContent className="sm:max-w-[1280px] max-h-[92vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-base">
              NF {openNfe ? Number(openNfe.number || 0) || openNfe.number : ''} — {openNfe?.supplierName}
            </DialogTitle>
            <DialogDescription className="text-xs">
              {detail
                ? `Emissão ${dateBr(detail.issuedAt)} · CNPJ ${detail.supplierDocument || '—'} · Total ${brl(detail.totalAmount)}`
                : 'Carregando detalhes da NF…'}
            </DialogDescription>
          </DialogHeader>

          {loadingDetail && <p className="text-sm text-slate-500 py-6 text-center">Carregando…</p>}

          {detail && (
            <div className="space-y-5">
              {!supplier && (
                <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 space-y-2">
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
                    <span>
                      Nenhum fornecedor do gestor tem o CNPJ {detail.supplierDocument}. Para salvar regras e o padrão da Hands,
                      vincule este CNPJ a um fornecedor já cadastrado ou cadastre um novo com os dados da NF.
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 pl-6">
                    <select
                      className="h-8 max-w-xs rounded-md border border-amber-300 bg-white px-2 text-xs"
                      value={linkSupplierId}
                      onChange={(e) => setLinkSupplierId(e.target.value)}
                    >
                      <option value="">Fornecedor sem CNPJ…</option>
                      {suppliersWithoutDocument.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                    </select>
                    <Button size="sm" variant="outline" className="h-8 text-xs" disabled={!linkSupplierId} onClick={linkDocumentToSupplier}>
                      Vincular CNPJ
                    </Button>
                    <span className="text-amber-700">ou</span>
                    <Button size="sm" className="h-8 text-xs" onClick={createSupplierFromNfe}>
                      Cadastrar “{detail.supplierName}”
                    </Button>
                  </div>
                </div>
              )}

              {/* Pedido */}
              <section className="space-y-2">
                <h3 className="text-sm font-semibold text-slate-800">Pedido no gestor</h3>
                {openOrders.length === 0 ? (
                  <p className="text-xs text-slate-500">Nenhum pedido aberto deste fornecedor — esta NF deve virar regularização na aba Takeat NF-e.</p>
                ) : (
                  <>
                    <select
                      className="h-8 rounded-md border border-slate-200 bg-white px-2 text-xs"
                      value={selectedOrderId}
                      onChange={(e) => setSelectedOrderId(e.target.value)}
                    >
                      <option value="">Sem pedido (regularização)</option>
                      {openOrders.map((o) => (
                        <option key={o.id} value={o.id}>{`Pedido de ${dateBr(o.orderDate)} · ${o.items.length} itens · ${brl(o.totalAmount)}`}</option>
                      ))}
                    </select>
                    {selectedOrder && (
                      <div className="overflow-x-auto">
                        <table className="w-full text-xs">
                          <thead>
                            <tr className="text-left text-slate-500 border-b">
                              <th className="py-1.5 pr-3">Produto</th>
                              <th className="py-1.5 pr-3 text-right">Pedido</th>
                              <th className="py-1.5 pr-3 text-right">Na NF</th>
                              <th className="py-1.5">Situação</th>
                            </tr>
                          </thead>
                          <tbody>
                            {comparison.map((row) => (
                              <tr key={row.productId} className="border-b last:border-0">
                                <td className="py-1.5 pr-3">{row.productName}</td>
                                <td className="py-1.5 pr-3 text-right">{row.orderedQuantity !== undefined ? `${num(row.orderedQuantity)} ${row.orderedUnit || ''}` : '—'}</td>
                                <td className="py-1.5 pr-3 text-right">{row.invoicedQuantity !== undefined ? num(row.invoicedQuantity) : '—'}</td>
                                <td className="py-1.5">
                                  {row.kind === 'ok' && <span className="text-emerald-700">Confere</span>}
                                  {row.kind === 'quantity_diff' && <span className="text-amber-700">Quantidade diferente</span>}
                                  {row.kind === 'not_invoiced' && <span className="text-rose-700">Não veio na NF</span>}
                                  {row.kind === 'not_in_order' && <span className="text-amber-700">Fora do pedido</span>}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                        <p className="text-[10px] text-slate-500 mt-1">A comparação usa os produtos ligados nas regras abaixo, na unidade da NF.</p>
                      </div>
                    )}
                  </>
                )}
              </section>

              {/* Itens */}
              {detail.lines.length === 0 && (
                <div className="flex items-start gap-2 rounded-md border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700">
                  <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0 text-slate-500" />
                  <span>
                    A Takeat ainda só tem o <strong>resumo</strong> desta NF (valor, emitente e chave), sem os itens. Isso é normal logo depois
                    da emissão: os itens aparecem quando a Takeat baixa a NF completa da Sefaz. Volte a abrir mais tarde — quando a leitura de
                    e-mails estiver ativa, o XML enviado pelo fornecedor também vai preencher os itens.
                  </span>
                </div>
              )}
              <section className="space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-slate-800">Itens e conversão para o estoque da Takeat</h3>
                  <div className="flex items-center gap-3">
                    <span className="text-xs text-slate-500">{readiness.ready} de {launchLines.length} prontos</span>
                    <Button size="sm" variant="outline" className="h-8 text-xs gap-1" disabled={!supplier || savingKey !== null} onClick={saveAllRules}>
                      <Save className="w-3.5 h-3.5" /> Salvar todas as regras
                    </Button>
                  </div>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="text-left text-slate-500 border-b">
                        <th className="py-1.5 pr-2">Item da NF</th>
                        <th className="py-1.5 pr-2 text-right">Qtd NF</th>
                        <th className="py-1.5 pr-2 text-right">Total</th>
                        <th className="py-1.5 pr-2">Produto do gestor</th>
                        <th className="py-1.5 pr-2">Insumo na Takeat</th>
                        <th className="py-1.5 pr-2">Unid.</th>
                        <th className="py-1.5 pr-2">Fator</th>
                        <th className="py-1.5 pr-2 text-right">Entra no estoque</th>
                        <th className="py-1.5" />
                      </tr>
                    </thead>
                    <tbody>
                      {launchLines.map((l) => {
                        const d = drafts[l.itemKey] || { productId: '', takeatInputName: '', takeatUnit: '', conversionFactor: '1' };
                        const factor = Number(String(d.conversionFactor).replace(',', '.'));
                        const preview = factor > 0 ? l.line.quantity * factor : undefined;
                        const exact = inputNames.includes(d.takeatInputName);
                        const suggestions = exact ? [] : suggestInputs(d.takeatInputName || l.line.productName, inputNames, 5);
                        return (
                          <tr key={l.itemKey + l.line.lineNumber} className="border-b last:border-0 align-top">
                            <td className="py-2 pr-2 max-w-[220px]">
                              <div className="font-medium text-slate-800">{l.line.productName}</div>
                              <div className="text-[10px] text-slate-500">cód. {l.line.takeatSku || '—'}</div>
                              <span className={`inline-block mt-1 rounded px-1.5 py-0.5 text-[10px] ${LINE_STATUS[l.status].cls}`}>{LINE_STATUS[l.status].label}</span>
                              {!l.rule && suggestionNotes[l.itemKey] && (
                                <div className="text-[10px] text-indigo-700 mt-0.5">{suggestionNotes[l.itemKey]}</div>
                              )}
                              {l.status === 'unit_changed' && (
                                <div className="text-[10px] text-rose-700 mt-0.5">Regra feita para {l.rule?.nfeUnit}; NF veio em {l.line.rawUnit || l.line.unit}.</div>
                              )}
                            </td>
                            <td className="py-2 pr-2 text-right whitespace-nowrap">{num(l.line.quantity)} {l.line.rawUnit || l.line.unit}</td>
                            <td className="py-2 pr-2 text-right whitespace-nowrap">{brl(l.line.totalPrice)}</td>
                            <td className="py-2 pr-2">
                              <select
                                className="h-8 w-44 rounded-md border border-slate-200 bg-white px-1 text-xs"
                                value={d.productId}
                                onChange={(e) => updateDraft(l.itemKey, { productId: e.target.value })}
                              >
                                <option value="">—</option>
                                {productsSorted.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                              </select>
                              {d.productId && productById.get(d.productId) && (
                                <div className="text-[10px] text-slate-500 mt-0.5">unid. gestor: {productById.get(d.productId)!.unit}</div>
                              )}
                            </td>
                            <td className="py-2 pr-2">
                              <Input
                                list="takeat-input-catalog"
                                className="h-8 w-56 text-xs"
                                placeholder="Nome exato do insumo"
                                value={d.takeatInputName}
                                onChange={(e) => updateDraft(l.itemKey, { takeatInputName: e.target.value, takeatInputId: undefined })}
                              />
                              {suggestions.length > 0 && (
                                <div className="flex flex-wrap gap-1 mt-1">
                                  {suggestions.map((s) => (
                                    <button
                                      key={s}
                                      type="button"
                                      className="rounded border border-slate-200 px-1.5 py-0.5 text-[10px] text-slate-600 hover:bg-slate-100"
                                      onClick={() => updateDraft(l.itemKey, { takeatInputName: s, takeatInputId: undefined })}
                                    >
                                      {s}
                                    </button>
                                  ))}
                                </div>
                              )}
                            </td>
                            <td className="py-2 pr-2">
                              <Input
                                className="h-8 w-16 text-xs uppercase"
                                value={d.takeatUnit}
                                onChange={(e) => updateDraft(l.itemKey, { takeatUnit: e.target.value.toUpperCase() })}
                              />
                            </td>
                            <td className="py-2 pr-2">
                              <Input
                                className="h-8 w-20 text-xs"
                                inputMode="decimal"
                                value={d.conversionFactor}
                                onChange={(e) => updateDraft(l.itemKey, { conversionFactor: e.target.value })}
                              />
                            </td>
                            <td className="py-2 pr-2 text-right whitespace-nowrap">
                              {preview !== undefined ? `${num(preview)} ${d.takeatUnit}` : '—'}
                              {l.stockUnitCost !== undefined && <div className="text-[10px] text-slate-500">{brl(l.stockUnitCost)}/{l.stockUnit}</div>}
                            </td>
                            <td className="py-2">
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-8 text-xs gap-1"
                                disabled={savingKey === l.itemKey || !supplier}
                                onClick={() => { void saveRule(l); }}
                              >
                                <Save className="w-3.5 h-3.5" /> Salvar regra
                              </Button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </section>

              {/* Hands */}
              <section className="space-y-2">
                <h3 className="text-sm font-semibold text-slate-800">Hands</h3>
                <div className="grid gap-3 sm:grid-cols-3">
                  <label className="text-xs space-y-1">
                    <span className="text-slate-600">Conta contábil da Hands</span>
                    <Input className="h-8 text-xs" value={handsAccount} onChange={(e) => setHandsAccount(e.target.value)} placeholder="Ex.: Insumos / Laticínios" />
                  </label>
                  <label className="text-xs space-y-1">
                    <span className="text-slate-600">Tipo</span>
                    <select
                      className="h-8 w-full rounded-md border border-slate-200 bg-white px-2 text-xs"
                      value={paymentKind}
                      onChange={(e) => setPaymentKind(e.target.value as PaymentKind | '')}
                    >
                      <option value="">—</option>
                      <option value="despesa_financeira">{PAYMENT_KIND_LABELS.despesa_financeira}</option>
                      <option value="cartao_credito">{PAYMENT_KIND_LABELS.cartao_credito}</option>
                    </select>
                  </label>
                  <label className="text-xs flex items-end gap-2 pb-1.5">
                    <input type="checkbox" checked={saveAsDefault} onChange={(e) => setSaveAsDefault(e.target.checked)} disabled={!supplier} />
                    <span className="text-slate-600">Usar como padrão deste fornecedor{finance?.handsAccount ? ` (atual: ${finance.handsAccount})` : ''}</span>
                  </label>
                </div>
                <div className="text-xs text-slate-600">
                  <span className="font-medium">Pagamento na NF:</span>{' '}
                  {(detail.billing?.formasPagamento || []).map((f) => NFE_PAYMENT_FORMS[f.forma || ''] || f.forma).join(', ') || '—'}
                  {' · '}
                  <span className="font-medium">Parcelas:</span>{' '}
                  {(detail.billing?.duplicatas || []).length === 0
                    ? 'nenhuma informada'
                    : detail.billing!.duplicatas.map((d) => `${dateBr(d.vencimento)} ${brl(d.valor)}`).join(' · ')}
                </div>
                <label className="text-xs space-y-1 block">
                  <span className="text-slate-600">Observações do lançamento</span>
                  <Input className="h-8 text-xs" value={launchNotes} onChange={(e) => setLaunchNotes(e.target.value)} />
                </label>
              </section>

              {/* Ações */}
              <section className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
                <div className="text-xs text-slate-600 space-y-0.5">
                  <div>{statusBadge(currentStatus)}</div>
                  {currentStatus?.approvedAt && <div>Aprovada por {currentStatus.approvedByName || '—'} em {dateBr(currentStatus.approvedAt)}</div>}
                  {currentStatus?.takeatPostedAt && <div>Takeat: {currentStatus.takeatPostedByName || '—'} em {dateBr(currentStatus.takeatPostedAt)}</div>}
                  {currentStatus?.handsPostedAt && <div>Hands: {currentStatus.handsPostedByName || '—'} em {dateBr(currentStatus.handsPostedAt)}</div>}
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" className="h-9 text-xs gap-1.5" onClick={copyFicha}>
                    <ClipboardCopy className="w-3.5 h-3.5" /> Copiar ficha
                  </Button>
                  {!currentStatus?.approvedAt ? (
                    <Button size="sm" className="h-9 text-xs gap-1.5" disabled={busy} onClick={approve}>
                      <CheckCircle2 className="w-3.5 h-3.5" /> Aprovar para lançamento
                    </Button>
                  ) : (
                    <>
                      <Button size="sm" variant={currentStatus.takeatPostedAt ? 'outline' : 'default'} className="h-9 text-xs" disabled={busy}
                        onClick={() => markPosted('takeat', Boolean(currentStatus.takeatPostedAt))}>
                        {currentStatus.takeatPostedAt ? 'Desfazer Takeat' : 'Marcar lançada na Takeat'}
                      </Button>
                      <Button size="sm" variant={currentStatus.handsPostedAt ? 'outline' : 'default'} className="h-9 text-xs" disabled={busy}
                        onClick={() => markPosted('hands', Boolean(currentStatus.handsPostedAt))}>
                        {currentStatus.handsPostedAt ? 'Desfazer Hands' : 'Marcar lançada na Hands'}
                      </Button>
                    </>
                  )}
                </div>
              </section>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
