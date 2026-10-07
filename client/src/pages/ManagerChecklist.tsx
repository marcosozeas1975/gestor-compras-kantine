import React, { useState, useEffect, useMemo, useRef } from 'react';
import { AppDatabase, PendingProductSuggestion, UnitOfMeasure, WeeklyOrderExport } from '../types';
import { demandNeedsIdentityRepair, getDatabase, generateManagerCatalog, getInventoryBalanceMap, isWeeklyOrderItemSelected, mergeWeeklyDemandSnapshots, recordInventoryCount, saveDatabase, saveDatabaseLocalOnly } from '../lib/storage';
import { loadDatabaseFromSupabase, queueWeeklyDemandSync, subscribeToCloudDatabaseChanges } from '../lib/cloudDatabase';
import { HISTORICAL_PRODUCT_REFERENCES } from '../lib/historicalProductReferences';
import { findSimilarProductReferences } from '../lib/productSearch';
import { ProductReferenceMatches } from '../components/ProductReferenceMatches';
import { useAuth } from '../contexts/AuthContext';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { toast } from 'sonner';
import {
  Search,
  CheckCircle2,
  Circle,
  ArrowLeft,
  ClipboardList,
  ShoppingCart,
  Sparkles,
  Plus,
  Users,
  LogOut,
  RefreshCw,
  Save,
  X
} from 'lucide-react';
import { Link } from 'wouter';

export default function ManagerChecklist() {
  const { logout, user, isCloudAuth } = useAuth();
  const operationalRoleLabel = user?.role === 'coordinator' ? 'Coordenador' : 'Gerente';
  const requesterName = user?.name?.trim() || user?.email?.trim() || 'usuário não identificado';
  const [db, setDb] = useState<AppDatabase>(() => getDatabase());
  const [catalog, setCatalog] = useState<WeeklyOrderExport | null>(null);
  const [selectedCategory, setSelectedCategory] = useState<string>('TODAS');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedOnly, setSelectedOnly] = useState<boolean>(false);
  const cloudDemandHydratedRef = useRef(!isCloudAuth);
  const suppressDemandPersistenceRef = useRef(false);
  const [isCloudReady, setIsCloudReady] = useState(!isCloudAuth);

  const [isSuggestionModalOpen, setIsSuggestionModalOpen] = useState(false);
  const [suggestionName, setSuggestionName] = useState('');
  const [suggestionCategory, setSuggestionCategory] = useState(db.categories[0] || 'Geral');
  const [suggestionUnit, setSuggestionUnit] = useState<UnitOfMeasure>('UN');
  const [suggestionSupplierIds, setSuggestionSupplierIds] = useState<string[]>([]);
  const [suggestionSupplierSearch, setSuggestionSupplierSearch] = useState('');
  const [inventoryEditProductId, setInventoryEditProductId] = useState<string | null>(null);
  const [inventoryCountValue, setInventoryCountValue] = useState('');
  const [inventoryCountNotes, setInventoryCountNotes] = useState('');
  const [isSavingInventoryCount, setIsSavingInventoryCount] = useState(false);
  const suggestionMatches = useMemo(
    () => findSimilarProductReferences(suggestionName, db.products, HISTORICAL_PRODUCT_REFERENCES),
    [suggestionName, db.products]
  );
  const filteredSuggestionSuppliers = useMemo(() => {
    const query = suggestionSupplierSearch.trim().toLowerCase();
    if (!query) return db.suppliers;
    return db.suppliers.filter((supplier) => [
      supplier.name,
      supplier.contactName,
      supplier.email,
      supplier.phone
    ].some((value) => value?.toLowerCase().includes(query)));
  }, [db.suppliers, suggestionSupplierSearch]);

  useEffect(() => {
    if (!isCloudAuth || !user?.id) return;
    let cancelled = false;
    void loadDatabaseFromSupabase()
      .then((remote) => {
        if (cancelled || !remote) return;
        const remoteHasData = Boolean(
          (remote.products?.length || 0) > 0 ||
          (remote.suppliers?.length || 0) > 0 ||
          (remote.pendingProductSuggestions?.length || 0) > 0 ||
          Boolean(remote.weeklyDemand)
        );
        if (remoteHasData) {
          const localDb = getDatabase();
          const mergedWeeklyDemand = mergeWeeklyDemandSnapshots(remote.weeklyDemand, localDb.weeklyDemand);
          const onlineDb = {
            ...localDb,
            ...remote,
            weeklyDemand: mergedWeeklyDemand,
            archivedSuppliers: remote.archivedSuppliers || [],
            categories: remote.categories || localDb.categories
          };
          setDb(onlineDb);
          const baseCatalog = generateManagerCatalog(onlineDb.products);
          let persistedItems: WeeklyOrderExport['items'] = [];
          try {
            const persistedCatalog = JSON.parse(sessionStorage.getItem('active_manager_catalog') || 'null') as WeeklyOrderExport | null;
            persistedItems = Array.isArray(persistedCatalog?.items) ? persistedCatalog.items : [];
          } catch {
            persistedItems = [];
          }
          const remoteItems = mergedWeeklyDemand?.items || [];
          const sourceItems = remoteItems.length > 0 ? remoteItems : persistedItems;
          const demandItems = new Map(sourceItems.map((item) => [item.productId, item]));
          const onlineCatalog: WeeklyOrderExport = {
            ...baseCatalog,
            orderDate: onlineDb.weeklyDemand?.orderDate || baseCatalog.orderDate,
            title: onlineDb.weeklyDemand?.title || baseCatalog.title,
            items: baseCatalog.items.map((item) => {
              const demandItem = demandItems.get(item.productId);
              return demandItem
                ? { ...item, ...demandItem, desiredQuantity: demandItem.desiredQuantity, notes: demandItem.notes || '' }
                : item;
            })
          };
          cloudDemandHydratedRef.current = true;
          suppressDemandPersistenceRef.current = Boolean(remote.weeklyDemand);
          sessionStorage.setItem('active_manager_catalog', JSON.stringify(onlineCatalog));
          setCatalog(onlineCatalog);
          saveDatabaseLocalOnly(onlineDb);
          if (user?.id && onlineDb.weeklyDemand && demandNeedsIdentityRepair(remote.weeklyDemand, mergedWeeklyDemand)) {
            queueWeeklyDemandSync(onlineDb.weeklyDemand, user.id);
          }
        } else {
          cloudDemandHydratedRef.current = true;
        }
      })
      .catch((error) => console.error('[Supabase] Falha ao carregar dados da gerente:', error))
      .finally(() => {
        if (!cancelled) setIsCloudReady(true);
      });
    return () => { cancelled = true; };
  }, [isCloudAuth, user?.id]);

  useEffect(() => {
    if (!isCloudAuth || !user?.id || !isCloudReady) return;
    let cancelled = false;
    const unsubscribe = subscribeToCloudDatabaseChanges(async () => {
      try {
        const remote = await loadDatabaseFromSupabase();
        if (cancelled || !remote) return;
        const localDb = getDatabase();
        const mergedWeeklyDemand = mergeWeeklyDemandSnapshots(remote.weeklyDemand, localDb.weeklyDemand);
        const onlineDb = {
          ...localDb,
          ...remote,
          weeklyDemand: mergedWeeklyDemand,
          archivedSuppliers: remote.archivedSuppliers || [],
          categories: remote.categories || localDb.categories
        };
        const baseCatalog = generateManagerCatalog(onlineDb.products);
        const demandItems = new Map((onlineDb.weeklyDemand?.items || []).map((item) => [item.productId, item]));
        const onlineCatalog: WeeklyOrderExport = {
          ...baseCatalog,
          orderDate: onlineDb.weeklyDemand?.orderDate || baseCatalog.orderDate,
          title: onlineDb.weeklyDemand?.title || baseCatalog.title,
          items: baseCatalog.items.map((item) => {
            const demandItem = demandItems.get(item.productId);
            return demandItem
              ? { ...item, ...demandItem, desiredQuantity: demandItem.desiredQuantity, notes: demandItem.notes || '' }
              : item;
          })
        };
        saveDatabaseLocalOnly(onlineDb);
        setDb(onlineDb);
        suppressDemandPersistenceRef.current = true;
        setCatalog(onlineCatalog);
        if (user?.id && onlineDb.weeklyDemand && demandNeedsIdentityRepair(remote.weeklyDemand, mergedWeeklyDemand)) {
          queueWeeklyDemandSync(onlineDb.weeklyDemand, user.id);
        }
      } catch (error) {
        if (!cancelled) console.error('[Supabase] Falha ao atualizar a gerente em tempo real:', error);
      }
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [isCloudAuth, user?.id, isCloudReady]);

  // Inicializa o catálogo do banco atual. O sessionStorage só é reutilizado
  // quando corresponde exatamente à mesma base de produtos.
  useEffect(() => {
    const currentDb = getDatabase();
    const currentProducts = currentDb.products;
    const saved = sessionStorage.getItem('active_manager_catalog');
    if (saved) {
      try {
        const savedCatalog = JSON.parse(saved) as WeeklyOrderExport;
        const savedItems = Array.isArray(savedCatalog.items) ? savedCatalog.items : [];
        const hasSameProductBase =
          savedItems.length === currentProducts.length &&
          currentProducts.every((product) => {
            const savedItem = savedItems.find((item) => item.productId === product.id);
            return Boolean(
              savedItem &&
              savedItem.productName === product.name &&
              savedItem.category === product.category &&
              savedItem.unit === product.unit
            );
          });

        if (savedCatalog?.version === '1.0' && hasSameProductBase) {
          setCatalog(savedCatalog);
          setDb(currentDb);
          return;
        }

        // O catálogo antigo (por exemplo, os 11 itens de teste) não pode
        // bloquear a base mestra atualizada.
        sessionStorage.removeItem('active_manager_catalog');
      } catch (e) {
        console.error(e);
        sessionStorage.removeItem('active_manager_catalog');
      }
    }

    const newCatalog = generateManagerCatalog(currentProducts);
    setCatalog(newCatalog);
    setDb(currentDb);
  }, []);

  // Salva no sessionStorage para a gerente não perder caso recarregue no celular
  useEffect(() => {
    if (catalog) {
      sessionStorage.setItem('active_manager_catalog', JSON.stringify(catalog));
    }
  }, [catalog]);

  useEffect(() => {
    if (!catalog || (isCloudAuth && !cloudDemandHydratedRef.current)) return;
    if (suppressDemandPersistenceRef.current) {
      suppressDemandPersistenceRef.current = false;
      return;
    }
    const selectedItems = catalog.items
      .filter(isWeeklyOrderItemSelected)
      .map((item) => ({
        productId: item.productId,
        productName: item.productName,
        category: item.category,
        unit: item.unit,
        selected: true,
        requestedAt: item.requestedAt || new Date().toISOString(),
        requestedQuantity: item.desiredQuantity,
        desiredQuantity: item.desiredQuantity,
        lastPurchasedQuantity: item.lastPurchasedQuantity,
        requesterId: item.requesterId,
        requesterName: item.requesterName,
        notes: item.notes || ''
      }));
    const base = getDatabase();
    const nextDb: AppDatabase = {
      ...base,
      weeklyDemand: {
        id: base.weeklyDemand?.id || 'weekly_demand_active',
        orderDate: catalog.orderDate,
        title: catalog.title || `Pedido da Semana - ${catalog.orderDate}`,
        status: 'draft',
        generatedBy: base.weeklyDemand?.generatedBy || user?.id,
        updatedAt: new Date().toISOString(),
        items: selectedItems
      }
    };
    saveDatabase(nextDb);
    if (isCloudAuth && user?.id && nextDb.weeklyDemand) {
      queueWeeklyDemandSync(nextDb.weeklyDemand, user.id);
    }
  }, [catalog, isCloudAuth, user?.id]);

  const categories = useMemo(() => {
    if (!catalog) return [];
    const set = new Set<string>();
    catalog.items.forEach((it) => set.add(it.category));
    return Array.from(set).sort();
  }, [catalog]);

  const filteredItems = useMemo(() => {
    if (!catalog) return [];
    return catalog.items.filter((item) => {
      const matchesSearch =
        item.productName.toLowerCase().includes(searchQuery.toLowerCase()) ||
        item.category.toLowerCase().includes(searchQuery.toLowerCase());
      const matchesCategory =
        selectedCategory === 'TODAS' || item.category === selectedCategory;
      const isMarked = isWeeklyOrderItemSelected(item);
      const matchesSelected = !selectedOnly || isMarked;
      return matchesSearch && matchesCategory && matchesSelected;
    });
  }, [catalog, searchQuery, selectedCategory, selectedOnly]);

  const selectedCount = useMemo(() => {
    if (!catalog) return 0;
    return catalog.items.filter((it) => isWeeklyOrderItemSelected(it)).length;
  }, [catalog]);

  const inventoryBalances = useMemo(() => getInventoryBalanceMap(db), [db.inventoryMovements]);

  const formatInventoryQuantity = (value: number) => value.toLocaleString('pt-BR', {
    maximumFractionDigits: 3
  });

  const handleOpenInventoryCount = (productId: string) => {
    const currentBalance = inventoryBalances.get(productId) || 0;
    setInventoryEditProductId(productId);
    setInventoryCountValue(String(currentBalance));
    setInventoryCountNotes('');
  };

  const handleCancelInventoryCount = () => {
    setInventoryEditProductId(null);
    setInventoryCountValue('');
    setInventoryCountNotes('');
  };

  const handleSaveInventoryCount = () => {
    if (!inventoryEditProductId || isSavingInventoryCount) return;
    const countedQuantity = Number(inventoryCountValue.replace(',', '.'));
    if (!Number.isFinite(countedQuantity) || countedQuantity < 0) {
      toast.warning('Informe um saldo contado igual ou maior que zero.');
      return;
    }
    if (!inventoryCountNotes.trim()) {
      toast.warning('Explique o motivo da atualização do saldo.');
      return;
    }

    setIsSavingInventoryCount(true);
    try {
      const result = recordInventoryCount(db, {
        productId: inventoryEditProductId,
        countedQuantity,
        countedDate: new Date().toISOString().slice(0, 10),
        countedBy: user?.id,
        countedByName: requesterName,
        notes: inventoryCountNotes
      });
      saveDatabase(result.db);
      setDb(result.db);
      handleCancelInventoryCount();
      toast.success(result.movement
        ? 'Saldo atualizado e ajuste de inventário registrado no estoque.'
        : 'Saldo conferido. Nenhum ajuste foi necessário.');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Não foi possível atualizar o saldo.');
    } finally {
      setIsSavingInventoryCount(false);
    }
  };

  const handleToggleItem = (productId: string) => {
    if (!catalog) return;
    setCatalog((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        items: prev.items.map((it) => {
          if (it.productId === productId) {
            const isCurrentlySelected = isWeeklyOrderItemSelected(it);
            return {
              ...it,
              selected: !isCurrentlySelected,
              requestedAt: isCurrentlySelected ? undefined : (it.requestedAt || new Date().toISOString()),
              desiredQuantity: isCurrentlySelected
                ? undefined
                : it.lastPurchasedQuantity || 1,
              requesterId: isCurrentlySelected ? undefined : user?.id,
              requesterName: isCurrentlySelected ? undefined : requesterName
            };
          }
          return it;
        })
      };
    });
  };

  const handleQuantityChange = (productId: string, val: string) => {
    const num = val === '' ? undefined : parseFloat(val);
    setCatalog((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        items: prev.items.map((it) => {
          if (it.productId === productId) {
            return {
              ...it,
              desiredQuantity: isNaN(num as number) ? undefined : num,
              requestedAt: it.requestedAt || new Date().toISOString(),
              requesterId: it.requesterId || user?.id,
              requesterName: it.requesterName || requesterName
            };
          }
          return it;
        })
      };
    });
  };

  const handleNotesChange = (productId: string, val: string) => {
    setCatalog((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        items: prev.items.map((it) => {
          if (it.productId === productId) {
            return {
              ...it,
              notes: val,
              requestedAt: isWeeklyOrderItemSelected(it) ? (it.requestedAt || new Date().toISOString()) : it.requestedAt,
              requesterId: isWeeklyOrderItemSelected(it) ? (it.requesterId || user?.id) : it.requesterId,
              requesterName: isWeeklyOrderItemSelected(it) ? (it.requesterName || requesterName) : it.requesterName
            };
          }
          return it;
        })
      };
    });
  };

  const handleCreateSuggestion = (e: React.FormEvent) => {
    e.preventDefault();
    if (!suggestionName.trim()) {
      toast.error('Informe o nome do produto.');
      return;
    }
    if (suggestionSupplierIds.length === 0) {
      toast.error('Escolha ao menos um fornecedor para cotar este produto.');
      return;
    }
    const suggestion: PendingProductSuggestion = {
      id: `suggestion_${Date.now()}`,
      name: suggestionName.trim(),
      category: suggestionCategory,
      unit: suggestionUnit,
      supplierIds: suggestionSupplierIds,
      createdAt: new Date().toISOString(),
      submittedBy: 'manager'
    };
    const newDb: AppDatabase = {
      ...db,
      pendingProductSuggestions: [suggestion, ...db.pendingProductSuggestions]
    };
    saveDatabase(newDb);
    setDb(newDb);
    setSuggestionName('');
    setSuggestionSupplierIds([]);
    setSuggestionSupplierSearch('');
    setIsSuggestionModalOpen(false);
    toast.success('Sugestão salva online e já está disponível para aprovação.');
  };

  // Resetar checklist
  const handleResetChecklist = () => {
    if (!confirm('Deseja limpar as quantidades marcadas neste formulário?')) return;
    if (!catalog) return;
    setCatalog((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        items: prev.items.map((it) => ({
          ...it,
          selected: false,
          desiredQuantity: undefined,
          notes: ''
        }))
      };
    });
    toast.info('Checklist reiniciado.');
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 pb-28">
      {/* Barra superior fixa de navegação */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur border-b border-slate-200 px-4 py-3 shadow-xs">
        <div className="max-w-4xl mx-auto flex items-center justify-between gap-2">
          <div className="flex items-center gap-3">
            <Link href="/">
              <Button variant="ghost" size="sm" className="h-9 w-9 p-0 rounded-full">
                <ArrowLeft className="w-5 h-5" />
              </Button>
            </Link>
            <div>
              <div className="flex items-center gap-2">
                <span className="font-semibold text-slate-900 text-base">Modo {operationalRoleLabel}</span>
                <Badge variant="secondary" className="text-xs bg-emerald-100 text-emerald-800 font-medium">
                  {selectedCount} selecionado(s)
                </Badge>
                <Badge variant="outline" className={`text-[10px] font-medium ${isCloudAuth ? 'border-emerald-300 text-emerald-700 bg-emerald-50' : 'border-amber-300 text-amber-700 bg-amber-50'}`}>
                  {isCloudAuth ? 'Supabase Online' : 'Modo local'}
                </Badge>
              </div>
              <p className="text-xs text-slate-500">Checklist semanal de reposição</p>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <Link href="/">
              <Button type="button" variant="outline" size="sm" className="h-9 px-2.5 text-xs gap-1.5 border-blue-300 text-blue-700 bg-blue-50 hover:bg-blue-100">
                <ArrowLeft className="w-4 h-4" />
                <span className="hidden sm:inline">Abrir Compras</span>
              </Button>
            </Link>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setIsSuggestionModalOpen(true)}
              className="h-9 px-2.5 text-xs gap-1.5 border-amber-300 text-amber-800 bg-amber-50 hover:bg-amber-100"
            >
              <Plus className="w-4 h-4" />
              <span className="hidden sm:inline">Sugerir Produto</span>
            </Button>
            <Button
              onClick={handleResetChecklist}
              variant="ghost"
              size="sm"
              className="h-9 px-2 text-xs text-slate-500 hover:text-rose-600"
            >
              Limpar
            </Button>

            <Button
              onClick={logout}
              variant="ghost"
              size="sm"
              className="h-9 px-2 text-xs text-rose-600 hover:bg-rose-50"
              title="Encerrar sessão"
            >
              <LogOut className="w-4 h-4" />
              <span className="sr-only">Sair</span>
            </Button>
          </div>
        </div>
      </header>

      {/* Conteúdo Principal */}
      <main className="max-w-4xl mx-auto px-4 py-4 space-y-4">
        {/* Banner de orientações rápidas para a gerente */}
        <div className="bg-gradient-to-r from-emerald-600 to-teal-700 text-white p-4 rounded-xl shadow-xs">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold flex items-center gap-2">
                <ClipboardList className="w-5 h-5 text-emerald-200" />
                Andando pelo estoque ou loja?
              </h2>
              <p className="text-xs text-emerald-100 mt-1 leading-relaxed">
                Consulte o estoque atual, ajuste o saldo diretamente quando fizer a conferência e informe quanto precisa comprar. Tudo fica registrado nesta mesma tela.
              </p>
              <div className="mt-2.5 inline-flex items-center gap-1.5 bg-emerald-800/60 text-emerald-100 text-[11px] px-2.5 py-1 rounded-md font-medium">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-300" />
                <span>Cada marcação é salva online e aparece imediatamente no Pedido da Semana.</span>
              </div>
            </div>
          </div>
        </div>

        <Card className="border-amber-200 bg-amber-50/70 p-3.5 shadow-xs">
          <div className="flex items-start gap-3">
            <Sparkles className="w-5 h-5 text-amber-700 mt-0.5" />
            <div>
              <div className="text-sm font-semibold text-amber-950">Produto novo ou diferente?</div>
              <p className="text-xs text-amber-900/75 mt-0.5">
                Use <strong>Sugerir Produto</strong> no topo. O item ficará pendente e só entrará no catálogo depois que o gerente de compras revisar, ajustar e aprovar.
              </p>
              {db.pendingProductSuggestions.length > 0 && (
                <p className="text-xs font-semibold text-amber-900 mt-1.5">{db.pendingProductSuggestions.length} sugestão(ões) aguardando aprovação.</p>
              )}
            </div>
          </div>
        </Card>

        {/* Barra de Busca e Filtros */}
        <div className="bg-white p-3 rounded-xl border border-slate-200 shadow-xs space-y-3">
          <div className="relative">
            <Search className="w-4 h-4 absolute left-3 top-3 text-slate-400" />
            <Input
              type="text"
              placeholder="Buscar produto por nome ou categoria..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="pl-9 bg-slate-50 border-slate-200 text-sm h-10 rounded-lg"
            />
            {searchQuery && (
              <button
                onClick={() => setSearchQuery('')}
                className="absolute right-3 top-2.5 text-xs text-slate-400 hover:text-slate-600"
              >
                Limpar
              </button>
            )}
          </div>

          {/* Filtros em carrossel horizontal de categorias */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1 text-xs no-scrollbar">
            <button
              onClick={() => setSelectedCategory('TODAS')}
              className={`px-3 py-1.5 rounded-full font-medium whitespace-nowrap transition-colors ${
                selectedCategory === 'TODAS'
                  ? 'bg-slate-900 text-white'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              Todas as Categorias
            </button>
            {categories.map((cat) => (
              <button
                key={cat}
                onClick={() => setSelectedCategory(cat)}
                className={`px-3 py-1.5 rounded-full font-medium whitespace-nowrap transition-colors ${
                  selectedCategory === cat
                    ? 'bg-emerald-700 text-white'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                {cat}
              </button>
            ))}
          </div>

          <div className="flex items-center justify-between text-xs text-slate-600 pt-1 border-t border-slate-100">
            <span>
              Exibindo <strong>{filteredItems.length}</strong> produtos
            </span>
            <button
              onClick={() => setSelectedOnly(!selectedOnly)}
              className={`flex items-center gap-1.5 font-medium px-2 py-1 rounded-md transition-colors ${
                selectedOnly ? 'bg-emerald-100 text-emerald-800' : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              Ver apenas marcados ({selectedCount})
            </button>
          </div>
        </div>

        {/* Lista de Itens por Categoria */}
        {filteredItems.length === 0 ? (
          <Card className="p-8 text-center bg-white border-dashed border-slate-300">
            <p className="text-slate-500 text-sm">Nenhum produto encontrado com os filtros atuais.</p>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setSearchQuery('');
                setSelectedCategory('TODAS');
                setSelectedOnly(false);
              }}
              className="mt-3 text-xs"
            >
              Resetar Filtros
            </Button>
          </Card>
        ) : (
          <div className="space-y-3">
            {filteredItems.map((item) => {
              const isSelected = isWeeklyOrderItemSelected(item);
              const currentStock = inventoryBalances.get(item.productId) || 0;
              const isEditingInventory = inventoryEditProductId === item.productId;
              const typedCount = inventoryCountValue.trim() === '' ? undefined : Number(inventoryCountValue.replace(',', '.'));
              const deltaPreview = typedCount !== undefined && Number.isFinite(typedCount) ? typedCount - currentStock : undefined;

              return (
                <div
                  key={item.productId}
                  className={`bg-white rounded-xl border p-3.5 transition-all shadow-xs ${
                    isSelected
                      ? 'border-emerald-500 bg-emerald-50/20 ring-1 ring-emerald-500/20'
                      : 'border-slate-200 hover:border-slate-300'
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    {/* Botão de Check / Nome do Produto */}
                    <div
                      className="flex items-start gap-3 flex-1 cursor-pointer select-none"
                      onClick={() => handleToggleItem(item.productId)}
                    >
                      <button
                        type="button"
                        aria-label="Selecionar item"
                        className="mt-0.5 text-slate-400 hover:text-emerald-600 transition-colors"
                      >
                        {isSelected ? (
                          <CheckCircle2 className="w-6 h-6 text-emerald-600 fill-emerald-50" />
                        ) : (
                          <Circle className="w-6 h-6 text-slate-300" />
                        )}
                      </button>

                      <div>
                        <h3 className={`font-semibold text-sm ${isSelected ? 'text-slate-900' : 'text-slate-800'}`}>
                          {item.productName}
                        </h3>
                        <div className="flex flex-wrap items-center gap-2 mt-1">
                          <Badge variant="outline" className="text-[11px] font-normal py-0 px-2 bg-slate-50 text-slate-600">
                            {item.category}
                          </Badge>
                          <span className="text-[11px] font-medium text-slate-500 bg-slate-100 px-1.5 py-0.5 rounded">
                            Unidade: {item.unit}
                          </span>
                          {item.lastPurchasedQuantity !== undefined && (
                            <span className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200/60 px-1.5 py-0.5 rounded">
                              Última compra: <strong>{item.lastPurchasedQuantity} {item.unit}</strong>
                            </span>
                          )}
                          <span className={`text-[11px] border px-1.5 py-0.5 rounded ${currentStock > 0 ? 'text-emerald-800 bg-emerald-50 border-emerald-200/70' : 'text-slate-600 bg-slate-100 border-slate-200'}`}>
                            Estoque atual: <strong>{formatInventoryQuantity(currentStock)} {item.unit}</strong>
                          </span>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={(event) => {
                              event.stopPropagation();
                              handleOpenInventoryCount(item.productId);
                            }}
                            className="h-6 px-2 text-[10px] gap-1 border-blue-200 text-blue-700 bg-blue-50 hover:bg-blue-100"
                          >
                            <RefreshCw className="w-3 h-3" /> Atualizar saldo
                          </Button>
                          {isSelected && item.requesterName && (
                            <span className="text-[11px] text-blue-800 bg-blue-50 border border-blue-200/60 px-1.5 py-0.5 rounded">
                              Requisitante: <strong>{item.requesterName}</strong>
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Inputs de Quantidade Desejada */}
                    <div className="w-32 flex flex-col items-end">
                      <div className="flex items-center gap-1.5 w-full">
                        <Input
                          type="number"
                          min="0"
                          step="any"
                          placeholder={item.lastPurchasedQuantity ? `${item.lastPurchasedQuantity}` : '0'}
                          value={item.desiredQuantity ?? ''}
                          onChange={(e) => handleQuantityChange(item.productId, e.target.value)}
                          className={`text-right h-9 font-semibold text-sm ${
                            isSelected
                              ? 'border-emerald-500 bg-white ring-1 ring-emerald-400'
                              : 'border-slate-200 bg-slate-50'
                          }`}
                        />
                        <span className="text-xs font-medium text-slate-500 w-7">{item.unit}</span>
                      </div>
                      <span className="text-[10px] text-slate-400 mt-1 text-right">Qtd para comprar</span>
                    </div>
                  </div>

                  {isEditingInventory && (
                    <div className="mt-3 pt-3 border-t border-blue-100 bg-blue-50/60 rounded-lg p-3" onClick={(event) => event.stopPropagation()}>
                      <div className="flex items-start justify-between gap-2 mb-2">
                        <div>
                          <p className="text-xs font-bold text-blue-950">Atualizar saldo deste produto</p>
                          <p className="text-[11px] text-blue-800/80 mt-0.5">O sistema está em <strong>{formatInventoryQuantity(currentStock)} {item.unit}</strong>. Informe a contagem real; a diferença será registrada no inventário.</p>
                        </div>
                        <Button type="button" variant="ghost" size="sm" onClick={handleCancelInventoryCount} disabled={isSavingInventoryCount} className="h-7 px-1.5 text-slate-500 hover:text-slate-800">
                          <X className="w-3.5 h-3.5" />
                        </Button>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-[150px_1fr_auto] gap-2 items-end">
                        <div>
                          <label className="text-[10px] font-semibold uppercase tracking-wide text-blue-900 block mb-1">Saldo conferido</label>
                          <div className="flex items-center gap-1.5">
                            <Input
                              type="number"
                              min="0"
                              step="any"
                              value={inventoryCountValue}
                              onChange={(event) => setInventoryCountValue(event.target.value)}
                              className="h-9 text-right text-sm font-semibold bg-white"
                              autoFocus
                              disabled={isSavingInventoryCount}
                            />
                            <span className="text-xs font-semibold text-blue-900">{item.unit}</span>
                          </div>
                          {deltaPreview !== undefined && Number.isFinite(deltaPreview) && (
                            <p className={`text-[10px] mt-1 ${deltaPreview === 0 ? 'text-slate-500' : deltaPreview > 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                              Ajuste: {deltaPreview > 0 ? '+' : ''}{formatInventoryQuantity(deltaPreview)} {item.unit}
                            </p>
                          )}
                        </div>
                        <div>
                          <label className="text-[10px] font-semibold uppercase tracking-wide text-blue-900 block mb-1">Explicação da atualização *</label>
                          <Textarea
                            value={inventoryCountNotes}
                            onChange={(event) => setInventoryCountNotes(event.target.value)}
                            placeholder="Ex.: saldo incorreto atualizado após conferência física"
                            rows={2}
                            className="min-h-9 resize-y text-xs bg-white"
                            disabled={isSavingInventoryCount}
                          />
                        </div>
                        <Button type="button" onClick={handleSaveInventoryCount} disabled={isSavingInventoryCount} className="h-9 bg-blue-700 hover:bg-blue-800 text-white text-xs gap-1.5">
                          <Save className="w-3.5 h-3.5" /> {isSavingInventoryCount ? 'Salvando...' : 'Salvar saldo'}
                        </Button>
                      </div>
                    </div>
                  )}

                  {/* Campo opcional de observação quando o item estiver marcado */}
                  {isSelected && (
                    <div className="mt-3 pt-2.5 border-t border-slate-100 flex items-center gap-2">
                      <Input
                        type="text"
                        placeholder="Observação rápida (ex: marca de preferência, urgência)..."
                        value={item.notes || ''}
                        onChange={(e) => handleNotesChange(item.productId, e.target.value)}
                        className="h-8 text-xs bg-white border-slate-200"
                      />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </main>

      <Dialog
        open={isSuggestionModalOpen}
        onOpenChange={(open) => {
          setIsSuggestionModalOpen(open);
          if (!open) setSuggestionSupplierSearch('');
        }}
      >
        <DialogContent className="sm:max-w-[500px] max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Sugerir novo produto</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleCreateSuggestion} className="space-y-3 pt-2">
            <div>
              <label className="text-xs font-semibold text-slate-700 block mb-1">Nome do produto *</label>
              <Input required value={suggestionName} onChange={(e) => setSuggestionName(e.target.value)} placeholder="Ex.: Queijo mussarela fatiado" className="h-9 text-xs" />
              <ProductReferenceMatches
                candidates={suggestionMatches}
                onSelect={(name) => setSuggestionName(name)}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">Categoria</label>
                <select value={suggestionCategory} onChange={(e) => setSuggestionCategory(e.target.value)} className="w-full text-xs bg-white border border-slate-200 rounded-md py-2 px-2">
                  {db.categories.map((category) => <option key={category} value={category}>{category}</option>)}
                </select>
              </div>
              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">Unidade</label>
                <select value={suggestionUnit} onChange={(e) => setSuggestionUnit(e.target.value as UnitOfMeasure)} className="w-full text-xs bg-white border border-slate-200 rounded-md py-2 px-2">
                  {(['UN', 'CX', 'KG', 'PCT', 'LT', 'L', 'ML', 'FD', 'LATA', 'MÇ'] as UnitOfMeasure[]).map((unit) => <option key={unit} value={unit}>{unit}</option>)}
                </select>
              </div>
            </div>
            <div>
              <div className="flex items-center justify-between gap-2 mb-1">
                <label className="text-xs font-semibold text-slate-700">Fornecedores que poderão cotar *</label>
                <span className="text-[10px] text-slate-500">{suggestionSupplierIds.length} selecionado(s)</span>
              </div>
              <div className="relative mb-2">
                <Search className="w-3.5 h-3.5 absolute left-2.5 top-2.5 text-slate-400" />
                <Input
                  value={suggestionSupplierSearch}
                  onChange={(event) => setSuggestionSupplierSearch(event.target.value)}
                  placeholder="Pesquisar fornecedor por nome, contato ou telefone..."
                  className="h-8 pl-8 text-xs bg-white"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-64 overflow-y-auto rounded-md border border-slate-200 bg-white p-2">
                {filteredSuggestionSuppliers.map((supplier) => (
                  <label key={supplier.id} className="flex items-center gap-2 rounded px-2 py-1.5 text-xs text-slate-700 hover:bg-slate-50 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={suggestionSupplierIds.includes(supplier.id)}
                      onChange={(e) => setSuggestionSupplierIds((current) => e.target.checked ? [...current, supplier.id] : current.filter((id) => id !== supplier.id))}
                      className="h-4 w-4 accent-amber-700"
                    />
                    <span>{supplier.name}</span>
                  </label>
                ))}
                {filteredSuggestionSuppliers.length === 0 && (
                  <p className="col-span-full px-2 py-3 text-xs text-slate-500">Nenhum fornecedor encontrado.</p>
                )}
              </div>
              <p className="text-[11px] text-slate-500 mt-1">O produto só poderá compor uma lista depois da aprovação.</p>
            </div>
            <DialogFooter className="pt-2">
              <Button type="button" variant="outline" size="sm" onClick={() => setIsSuggestionModalOpen(false)} className="text-xs h-9">Cancelar</Button>
              <Button type="submit" size="sm" className="bg-amber-700 hover:bg-amber-800 text-white text-xs h-9">Salvar Sugestão</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Barra Inferior Fixa com confirmação da demanda online */}
      <footer className="fixed bottom-0 left-0 right-0 z-30 bg-white/95 backdrop-blur border-t border-slate-200 px-4 py-3 shadow-lg">
        <div className="max-w-4xl mx-auto flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="text-xs text-slate-500">Itens marcados no pedido:</div>
            <div className="text-base font-bold text-slate-900">
              {selectedCount} item(s) selecionados
            </div>
            <div className="text-[10px] text-slate-400 mt-0.5">
              Salvo online • disponível em Pedido da Semana
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
            <Link href="/">
              <Button
                size="sm"
                className="h-10 bg-blue-700 hover:bg-blue-800 text-white text-xs gap-1.5 font-bold shadow-xs px-4"
              >
                <ShoppingCart className="w-4 h-4" />
                <span>Abrir Pedido da Semana</span>
              </Button>
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
