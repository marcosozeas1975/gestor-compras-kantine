import React, { useState, useEffect, useMemo } from 'react';
import {
  AppDatabase,
  Product,
  PurchaseOrderRecord,
  Supplier,
  TakeatNfeImportLine,
  TakeatNfeImportRecord,
  UnitOfMeasure
} from '../types';
import {
  fetchTakeatStatus,
  fetchTakeatRestaurants,
  fetchTakeatBrands,
  fetchTakeatReceivedNfes,
  fetchTakeatNfeDetail,
  TakeatRestaurantOption,
  TakeatBrandOption,
  TakeatNfeListItem,
  TakeatNfeDetailParsed
} from '../lib/takeatApi';
import {
  REGULARIZATION_REASONS,
  matchProductForTakeatLine,
  matchSupplierForTakeatNfe,
  resolveOrCreateSupplierFromTakeatNfe,
  createRegularizationDraftOrder,
  resolveRegularizationBuyer,
  linkProductToTakeatSku,
  linkTakeatLineToProduct,
  updateTakeatLineQuantity
} from '../lib/takeatIntegration';
import { saveDatabase, confirmPurchaseReceipt, deletePurchaseOrder, getPurchaseOrderLineIds } from '../lib/storage';
import { deletePurchaseOrderFromSupabase } from '../lib/cloudDatabase';
import { toast } from 'sonner';
import { Card, CardHeader, CardTitle, CardContent, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from '@/components/ui/dialog';
import {
  RefreshCw,
  FileCheck2,
  AlertTriangle,
  ArrowRight,
  Link2,
  CheckCircle2,
  Building2,
  Clock,
  Sparkles,
  Receipt,
  ShoppingCart,
  Search,
  Trash2
} from 'lucide-react';

interface TakeatIntegrationSectionProps {
  db: AppDatabase;
  onUpdateDb: (newDb: AppDatabase) => void;
  currentUserId?: string;
  currentUserName?: string;
}

export function TakeatIntegrationSection({
  db,
  onUpdateDb,
  currentUserId,
  currentUserName
}: TakeatIntegrationSectionProps) {
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [restaurants, setRestaurants] = useState<TakeatRestaurantOption[]>([]);
  const [selectedRestaurantId, setSelectedRestaurantId] = useState<string>('40695');
  const [brands, setBrands] = useState<TakeatBrandOption[]>([]);
  const [selectedBrandId, setSelectedBrandId] = useState<string>('all');
  const [startDate, setStartDate] = useState<string>('2026-10-08T00:00:00-03:00');
  const [fetchingNfes, setFetchingNfes] = useState(false);
  const [remoteNfes, setRemoteNfes] = useState<TakeatNfeListItem[]>([]);
  const [statusFilter, setStatusFilter] = useState<'all' | 'pending' | 'resolved'>('all');

  // Modal de conciliação lado a lado
  const [activeNfe, setActiveNfe] = useState<TakeatNfeDetailParsed | null>(null);
  const [activeImportRecord, setActiveImportRecord] = useState<TakeatNfeImportRecord | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [sideBySideLines, setSideBySideLines] = useState<TakeatNfeImportLine[]>([]);
  const [quantityDrafts, setQuantityDrafts] = useState<Record<string, string>>({});
  const [productSearchByLine, setProductSearchByLine] = useState<Record<string, string>>({});
  const [selectedSupplierId, setSelectedSupplierId] = useState<string>('');
  const [supplierSearch, setSupplierSearch] = useState('');
  const [selectedOrderId, setSelectedOrderId] = useState<string>('');
  const [resolutionMode, setResolutionMode] = useState<'validate_receipt' | 'create_regularization'>('validate_receipt');
  const [deleteRegularizationTarget, setDeleteRegularizationTarget] = useState<{ nfe: TakeatNfeImportRecord; order: PurchaseOrderRecord } | null>(null);
  const [deletingRegularization, setDeletingRegularization] = useState(false);
  const [savingConciliation, setSavingConciliation] = useState(false);

  // Dados para regularização
  const [regularizationReasonCode, setRegularizationReasonCode] = useState<string>('ceo_purchase');
  const [regularizationReasonText, setRegularizationReasonText] = useState<string>('Compra feita pela CEO');
  const [regularizationBuyerId, setRegularizationBuyerId] = useState<string>(currentUserId || '');
  const [regularizationBuyerName, setRegularizationBuyerName] = useState<string>(currentUserName || '');

  // Modal para vincular SKU Takeat ao produto Kantine
  const [skuModalOpen, setSkuModalOpen] = useState(false);
  const [skuLineTarget, setSkuLineTarget] = useState<TakeatNfeImportLine | null>(null);
  const [skuSelectedProductId, setSkuSelectedProductId] = useState<string>('');

  const formatCurrency = (val?: number) => {
    if (val === undefined || isNaN(val)) return 'R$ 0,00';
    return val.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  };

  const formatDate = (dateStr?: string) => {
    if (!dateStr) return '-';
    try {
      const d = new Date(dateStr);
      return d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' });
    } catch {
      return dateStr;
    }
  };

  const applyConciliationLines = (lines: TakeatNfeImportLine[]) => {
    setSideBySideLines(lines);
    setActiveImportRecord((record) => record
      ? { ...record, supplierId: selectedSupplierId || undefined, lines }
      : record);
  };

  const updateLineProduct = (index: number, productId: string) => {
    const line = sideBySideLines[index];
    if (!line) return;
    const product = db.products.find((candidate) => candidate.id === productId);
    const updatedLines = sideBySideLines.map((candidate, candidateIndex) => {
      if (candidateIndex !== index) return candidate;
      if (!product) {
        return {
          ...candidate,
          nfeProductName: candidate.nfeProductName || candidate.productName,
          productId: undefined,
          productName: candidate.nfeProductName || candidate.productName
        };
      }
      return linkTakeatLineToProduct(candidate, product);
    });
    applyConciliationLines(updatedLines);
  };

  const updateLineQuantity = (index: number, rawValue: string) => {
    const line = sideBySideLines[index];
    if (!line) return;
    const normalized = rawValue.trim().replace(',', '.');
    if (!normalized || /\.$/.test(normalized)) return;
    const quantity = Number(normalized);
    if (!Number.isFinite(quantity) || quantity <= 0) return;
    applyConciliationLines(sideBySideLines.map((candidate, candidateIndex) =>
      candidateIndex === index ? updateTakeatLineQuantity(candidate, quantity) : candidate));
  };

  const handleSaveConciliation = () => {
    if (!activeNfe) return;
    setSavingConciliation(true);
    try {
      const record: TakeatNfeImportRecord = {
        ...(activeImportRecord || {
          id: `takeat_nfe_${activeNfe.id}_${Date.now()}`,
          takeatNfeId: String(activeNfe.id),
          restaurantId: String(activeNfe.restaurantId),
          accessKey: String(activeNfe.accessKey),
          number: activeNfe.number,
          series: activeNfe.series,
          issuedAt: activeNfe.issuedAt,
          receivedAt: activeNfe.receivedAt,
          supplierName: activeNfe.supplierName,
          supplierDocument: activeNfe.supplierDocument,
          totalAmount: activeNfe.totalAmount,
          status: 'pending_review' as const,
          importedAt: new Date().toISOString(),
          importedBy: currentUserId,
          detailsFetchedAt: new Date().toISOString()
        }),
        supplierId: selectedSupplierId || undefined,
        lines: sideBySideLines
      };
      const updatedDb: AppDatabase = {
        ...db,
        takeatNfeImports: [
          ...(db.takeatNfeImports || []).filter((item) => item.accessKey !== record.accessKey),
          record
        ]
      };
      saveDatabase(updatedDb);
      onUpdateDb(updatedDb);
      setActiveImportRecord(record);
      toast.success('Conciliação e ajustes manuais da NF-e foram salvos.');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Não foi possível salvar a conciliação.');
    } finally {
      setSavingConciliation(false);
    }
  };

  // Carregar status da integração
  useEffect(() => {
    let mounted = true;
    setLoadingStatus(true);
    fetchTakeatStatus()
      .then((status) => {
        if (!mounted) return;
        setConfigured(status.configured);
      })
      .catch((err) => {
        if (!mounted) return;
        setConfigured(false);
        console.error('Erro ao verificar status da Takeat:', err);
      })
      .finally(() => {
        if (mounted) setLoadingStatus(false);
      });
    return () => { mounted = false; };
  }, []);

  // Carregar lojas autorizadas
  useEffect(() => {
    if (!configured) return;
    fetchTakeatRestaurants()
      .then((list) => {
        setRestaurants(list);
        if (list.length > 0 && !list.some((r) => r.id === selectedRestaurantId)) {
          setSelectedRestaurantId(list[0].id);
        }
      })
      .catch((err) => {
        toast.error(`Erro ao carregar lojas Takeat: ${err.message}`);
      });
  }, [configured]);

  // Carregar marcas da loja selecionada
  useEffect(() => {
    if (!selectedRestaurantId) return;
    fetchTakeatBrands(selectedRestaurantId)
      .then((b) => setBrands(b))
      .catch(() => setBrands([]));
  }, [selectedRestaurantId]);

  // Consultar NF-e recebidas da Takeat
  const handleConsultNfes = async () => {
    if (!selectedRestaurantId) {
      toast.error('Selecione uma loja para consultar.');
      return;
    }
    setFetchingNfes(true);
    try {
      const nfes = await fetchTakeatReceivedNfes({
        restaurantId: selectedRestaurantId,
        startDate,
        brandId: selectedBrandId === 'all' ? undefined : selectedBrandId,
        pendente: true
      });
      setRemoteNfes(nfes);
      toast.success(`${nfes.length} NF-e recebida(s) encontrada(s) no Takeat.`);
    } catch (err: any) {
      toast.error(`Erro ao consultar NF-e: ${err.message}`);
    } finally {
      setFetchingNfes(false);
    }
  };

  // Pedidos de compra ativos elegíveis para validação de recebimento
  const activeOrdersForSupplier = useMemo(() => {
    if (!selectedSupplierId) return [];
    return db.purchaseOrders.filter((order) => {
      const isSameSupplier = order.supplierId === selectedSupplierId;
      const isNotCancelled = order.orderStatus !== 'cancelled';
      const isRegularPurchase = order.source !== 'regularization';
      const isPendingOrPartial = order.receiptStatus === 'pending' || order.receiptStatus === 'partially_received';
      return isSameSupplier && isNotCancelled && isRegularPurchase && isPendingOrPartial;
    });
  }, [db.purchaseOrders, selectedSupplierId]);

  const sortedFilteredSuppliers = useMemo(() => {
    const search = supplierSearch.trim().toLocaleLowerCase('pt-BR');
    return [...db.suppliers]
      .filter((supplier) => supplier.id === selectedSupplierId || !search || supplier.name.toLocaleLowerCase('pt-BR').includes(search))
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR', { sensitivity: 'base' }));
  }, [db.suppliers, selectedSupplierId, supplierSearch]);

  const savedRegularizationImports = useMemo(() =>
    [...(db.takeatNfeImports || [])]
      .filter((record) => record.status === 'regularization_pending' || record.status === 'regularized')
      .sort((a, b) => b.issuedAt.localeCompare(a.issuedAt)),
    [db.takeatNfeImports]
  );

  const savedPendingImportsNotLoadedFromTakeat = useMemo(() => {
    const loadedKeys = new Set(remoteNfes.map((nfe) => nfe.accessKey));
    return [...(db.takeatNfeImports || [])]
      .filter((record) => record.status === 'pending_review' && !loadedKeys.has(record.accessKey))
      .sort((a, b) => b.issuedAt.localeCompare(a.issuedAt));
  }, [db.takeatNfeImports, remoteNfes]);

  const handleOpenSavedNfe = (record: TakeatNfeImportRecord) => {
    const detail: TakeatNfeDetailParsed = {
      id: record.takeatNfeId,
      restaurantId: record.restaurantId,
      accessKey: record.accessKey,
      number: record.number,
      series: record.series,
      issuedAt: record.issuedAt,
      receivedAt: record.receivedAt,
      supplierName: record.supplierName,
      supplierDocument: record.supplierDocument,
      totalAmount: record.totalAmount,
      lines: record.lines
    };
    const matchedSupplier = db.suppliers.find((supplier) => supplier.id === record.supplierId)
      || matchSupplierForTakeatNfe(
        { supplierName: record.supplierName, supplierDocument: record.supplierDocument },
        db.suppliers,
        db.takeatNfeImports || []
      );
    setActiveNfe(detail);
    setActiveImportRecord(record);
    setSideBySideLines(record.lines.map((line) => ({
      ...line,
      nfeProductName: line.nfeProductName || line.productName,
      nfeUnit: line.nfeUnit || line.unit,
      nfeQuantity: line.nfeQuantity ?? line.quantity,
      nfeUnitPrice: line.nfeUnitPrice ?? line.unitPrice
    })));
    setQuantityDrafts({});
    setProductSearchByLine({});
    setSelectedSupplierId(matchedSupplier?.id || '');
    setSupplierSearch('');
    setSelectedOrderId('');
    setResolutionMode('create_regularization');
    setRegularizationReasonCode(record.regularizationReasonCode || 'ceo_purchase');
    setRegularizationReasonText(record.regularizationReason || 'Compra feita pela CEO');
    setRegularizationBuyerName(record.buyerName || currentUserName || '');
    setRegularizationBuyerId(record.buyerId || currentUserId || '');
  };

  // Abre a conciliação lado a lado de uma NF-e
  const handleOpenConciliation = async (nfeItem: TakeatNfeListItem) => {
    setLoadingDetail(true);
    try {
      const detail = await fetchTakeatNfeDetail({
        restaurantId: nfeItem.restaurantId,
        nfeReceivedId: nfeItem.id
      });
      setActiveNfe(detail);

      // Descobrir fornecedor correspondente
      const matchedSupplier = matchSupplierForTakeatNfe(
        { supplierName: detail.supplierName, supplierDocument: detail.supplierDocument },
        db.suppliers,
        db.takeatNfeImports || []
      );
      setSelectedSupplierId(matchedSupplier?.id || '');
      setSupplierSearch('');

      // Mapear cada linha com de-para automático
      const preparedLines: TakeatNfeImportLine[] = detail.lines.map((line) => {
        const product = matchProductForTakeatLine(line, db.products);
        return {
          ...line,
          nfeProductName: line.productName,
          nfeUnit: line.unit,
          nfeQuantity: line.quantity,
          nfeUnitPrice: line.unitPrice,
          productId: product?.id,
          productName: product?.name || line.productName,
          unit: product?.unit || line.unit
        };
      });
      setSideBySideLines(preparedLines);
      setQuantityDrafts({});
      setProductSearchByLine({});

      // Verificar se há pedido correspondente aberto
      const candidateOrders = db.purchaseOrders.filter((o) =>
        o.supplierId === matchedSupplier?.id &&
        o.orderStatus !== 'cancelled' &&
        o.source !== 'regularization' &&
        (o.receiptStatus === 'pending' || o.receiptStatus === 'partially_received')
      );
      if (candidateOrders.length === 1) {
        setSelectedOrderId(candidateOrders[0].id);
        setResolutionMode('validate_receipt');
      } else {
        setSelectedOrderId('');
        setResolutionMode(candidateOrders.length > 0 ? 'validate_receipt' : 'create_regularization');
      }

      // Preparar snapshot auditável da NF-e
      const existingImport = (db.takeatNfeImports || []).find((imp) => imp.accessKey === detail.accessKey);
      setActiveImportRecord(existingImport || {
        id: `takeat_nfe_${detail.id}_${Date.now()}`,
        takeatNfeId: detail.id,
        restaurantId: detail.restaurantId,
        accessKey: detail.accessKey,
        number: detail.number,
        series: detail.series,
        issuedAt: detail.issuedAt,
        receivedAt: detail.receivedAt,
        supplierName: detail.supplierName,
        supplierDocument: detail.supplierDocument,
        supplierId: matchedSupplier?.id,
        totalAmount: detail.totalAmount,
        status: 'pending_review',
        lines: preparedLines,
        importedAt: new Date().toISOString(),
        importedBy: currentUserId,
        detailsFetchedAt: new Date().toISOString()
      });
    } catch (err: any) {
      toast.error(`Erro ao carregar detalhes da NF-e: ${err.message}`);
    } finally {
      setLoadingDetail(false);
    }
  };

  // Salvar associação de SKU Takeat
  const handleSaveSkuLink = () => {
    if (!skuLineTarget || !skuSelectedProductId) return;
    const sku = skuLineTarget.takeatSku;
    if (!sku) {
      toast.error('Esta linha da NF-e não possui código/SKU Takeat.');
      return;
    }
    const updatedDb = linkProductToTakeatSku(
      db,
      skuSelectedProductId,
      sku,
      skuLineTarget.takeatBarcode
    );
    saveDatabase(updatedDb);
    onUpdateDb(updatedDb);

    // Atualiza a linha na conciliação atual
    const product = updatedDb.products.find((p) => p.id === skuSelectedProductId);
    if (product) {
      applyConciliationLines(sideBySideLines.map((line) =>
        line.lineNumber === skuLineTarget.lineNumber ? linkTakeatLineToProduct(line, product) : line));
    }

    setSkuModalOpen(false);
    toast.success(`SKU Takeat ${sku} vinculado a "${product?.name}".`);
  };

  // Executar 1: Validação do recebimento a partir da NF-e
  const handleConfirmValidationReceipt = () => {
    if (!selectedOrderId) {
      toast.error('Selecione o pedido de compras do Gestor para validar o recebimento.');
      return;
    }
    const targetOrder = db.purchaseOrders.find((o) => o.id === selectedOrderId);
    if (!targetOrder) {
      toast.error('Pedido de compra não encontrado.');
      return;
    }

    // Mapear quantidades e valores efetivamente faturados na NF-e para cada item do pedido
    const linesByProduct = new Map<string, typeof sideBySideLines>();
    sideBySideLines.forEach((line) => {
      if (!line.productId) return;
      const lines = linesByProduct.get(line.productId) || [];
      lines.push(line);
      linesByProduct.set(line.productId, lines);
    });
    const orderLineIds = getPurchaseOrderLineIds(targetOrder);
    const receiptItems = targetOrder.items.map((orderItem, index) => {
      const matchedLine = linesByProduct.get(orderItem.productId)?.shift();
      const qtyReceived = matchedLine ? matchedLine.quantity : 0;
      const priceReceived = matchedLine?.unitPrice ?? orderItem.pricePaid;

      return {
        purchaseOrderItemId: orderLineIds[index],
        productId: orderItem.productId,
        productName: orderItem.productName,
        unit: matchedLine?.unit || orderItem.unit,
        quantityOrdered: orderItem.quantityBought,
        quantityReceived: qtyReceived,
        orderedUnitPrice: orderItem.pricePaid,
        receivedUnitPrice: priceReceived,
        notes: matchedLine ? `Validado via NF-e Takeat #${activeNfe?.number || activeNfe?.id}` : 'Item não presente na NF-e'
      };
    });

    const hasAnyReceived = receiptItems.some((item) => item.quantityReceived > 0);
    if (!hasAnyReceived) {
      toast.error('Nenhum item da NF-e foi associado aos produtos deste pedido.');
      return;
    }

    const { db: dbWithReceipt } = confirmPurchaseReceipt(db, {
      purchaseOrder: targetOrder,
      receivedDate: activeNfe?.issuedAt ? activeNfe.issuedAt.slice(0, 10) : new Date().toISOString().slice(0, 10),
      items: receiptItems,
      confirmedBy: currentUserId,
      confirmedByName: currentUserName,
      notes: `Recebimento validado via NF-e Takeat ${activeNfe?.number ? `Nº ${activeNfe.number}` : `ID ${activeNfe?.id}`}`
    });

    // Atualizar snapshot da NF-e como postada/conciliada
    const updatedImport: TakeatNfeImportRecord = {
      ...(activeImportRecord || {
        id: `takeat_nfe_${activeNfe?.id}_${Date.now()}`,
        takeatNfeId: String(activeNfe?.id),
        restaurantId: String(activeNfe?.restaurantId),
        accessKey: String(activeNfe?.accessKey),
        issuedAt: String(activeNfe?.issuedAt),
        supplierName: String(activeNfe?.supplierName),
        totalAmount: Number(activeNfe?.totalAmount || 0),
        importedAt: new Date().toISOString(),
        lines: sideBySideLines
      }),
      status: 'posted',
      resolutionType: 'purchase_order',
      purchaseOrderId: targetOrder.id,
      supplierId: selectedSupplierId || targetOrder.supplierId,
      lines: sideBySideLines
    };

    const finalDb: AppDatabase = {
      ...dbWithReceipt,
      takeatNfeImports: [
        ...(dbWithReceipt.takeatNfeImports || []).filter((imp) => imp.accessKey !== activeNfe?.accessKey),
        updatedImport
      ]
    };

    saveDatabase(finalDb);
    onUpdateDb(finalDb);
    setActiveNfe(null);
    toast.success(`Recebimento do pedido validado e registrado com sucesso.`);
  };

  // Executar 2: Criação de pedido espelho de regularização
  const handleCreateRegularizationOrder = () => {
    if (!activeNfe) return;
    if (!regularizationReasonCode) {
      toast.error('O motivo da regularização é obrigatório.');
      return;
    }
    if (!regularizationBuyerName.trim()) {
      toast.error('Informe o comprador responsável pela compra antes de criar o pedido.');
      return;
    }

    const reasonObj = REGULARIZATION_REASONS.find((r) => r.code === regularizationReasonCode);
    const finalReason = regularizationReasonText.trim() || reasonObj?.label || 'Regularização de compra';
    const buyer = resolveRegularizationBuyer(regularizationBuyerName, currentUserId, currentUserName);

    let baseDb = db;
    let supplierId = selectedSupplierId || activeImportRecord?.supplierId || '';
    let supplierCreated = false;
    let supplierUpdated = false;
    if (supplierId && !db.suppliers.some((supplier) => supplier.id === supplierId)) supplierId = '';
    if (supplierId && activeNfe.supplierDocument) {
      const selectedSupplier = db.suppliers.find((supplier) => supplier.id === supplierId)!;
      const invoiceDocument = activeNfe.supplierDocument.replace(/\D/g, '');
      const registeredDocument = (selectedSupplier.taxDocument || '').replace(/\D/g, '');
      if (registeredDocument && registeredDocument !== invoiceDocument) {
        toast.error(`O documento fiscal da NF-e diverge do cadastro de "${selectedSupplier.name}". Corrija o CNPJ/CPF ou selecione outro fornecedor antes de continuar.`);
        return;
      }
      if (!registeredDocument) {
        supplierUpdated = true;
        baseDb = {
          ...db,
          suppliers: db.suppliers.map((supplier) => supplier.id === supplierId
            ? { ...supplier, taxDocument: activeNfe.supplierDocument }
            : supplier)
        };
      }
    }
    if (!supplierId) {
      try {
        const resolution = resolveOrCreateSupplierFromTakeatNfe(
          { supplierName: activeNfe.supplierName, supplierDocument: activeNfe.supplierDocument },
          db.suppliers,
          db.takeatNfeImports || []
        );
        supplierId = resolution.supplier.id;
        supplierCreated = resolution.created;
        supplierUpdated = resolution.updated;
        if (resolution.created) {
          baseDb = { ...db, suppliers: [...db.suppliers, resolution.supplier] };
        } else if (resolution.updated) {
          baseDb = {
            ...db,
            suppliers: db.suppliers.map((supplier) => supplier.id === resolution.supplier.id ? resolution.supplier : supplier)
          };
        }
      } catch (error) {
        toast.error(error instanceof Error ? error.message : 'Não foi possível cadastrar ou identificar o fornecedor da NF-e.');
        return;
      }
    }

    const importRecord: TakeatNfeImportRecord = activeImportRecord || {
      id: `takeat_nfe_${activeNfe.id}_${Date.now()}`,
      takeatNfeId: String(activeNfe.id),
      restaurantId: String(activeNfe.restaurantId),
      accessKey: String(activeNfe.accessKey),
      number: activeNfe.number,
      series: activeNfe.series,
      issuedAt: activeNfe.issuedAt,
      receivedAt: activeNfe.receivedAt,
      supplierName: activeNfe.supplierName,
      supplierDocument: activeNfe.supplierDocument,
      supplierId: supplierId || undefined,
      totalAmount: activeNfe.totalAmount,
      status: 'pending_review',
      lines: sideBySideLines,
      importedAt: new Date().toISOString(),
      importedBy: currentUserId
    };

    let dbWithOrder: AppDatabase;
    let purchaseOrder: PurchaseOrderRecord;
    try {
      const result = createRegularizationDraftOrder(baseDb, {
        nfe: {
          ...importRecord,
          lines: sideBySideLines,
          supplierId: supplierId || importRecord.supplierId
        },
        buyerId: buyer.buyerId,
        buyerName: buyer.buyerName,
        regularizationReasonCode,
        regularizationReason: finalReason
      });
      dbWithOrder = result.db;
      purchaseOrder = result.purchaseOrder;
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Não foi possível criar o pedido de regularização. Revise os itens da NF-e.');
      return;
    }

    saveDatabase(dbWithOrder);
    onUpdateDb(dbWithOrder);
    setActiveNfe(null);
    toast.success(`${supplierCreated ? 'Fornecedor cadastrado automaticamente a partir da NF-e. ' : supplierUpdated ? 'Documento fiscal do fornecedor atualizado a partir da NF-e. ' : ''}Pedido espelho de regularização criado (${purchaseOrder.id}) para ${dbWithOrder.suppliers.find((supplier) => supplier.id === supplierId)?.name || activeNfe.supplierName}. Aguardando confirmação no Estoque.`);
  };

  const handleDeleteRegularizationOrder = async () => {
    if (!deleteRegularizationTarget) return;
    const { nfe, order } = deleteRegularizationTarget;
    if (order.orderStatus === 'cancelled') {
      toast.error('Pedido cancelado é preservado para auditoria e não pode ser excluído por aqui.');
      return;
    }
    if ((db.purchaseReceipts || []).some((receipt) => receipt.purchaseOrderId === order.id)) {
      toast.error('Este pedido já tem recebimento registrado. Não pode ser excluído para preservar o estoque e a rastreabilidade.');
      return;
    }
    const result = deletePurchaseOrder(db, order.id);
    if (!result.purchaseOrder || result.blockedByCancellation || result.blockedByReceipt) {
      toast.error('Não foi possível excluir este pedido de regularização.');
      return;
    }

    setDeletingRegularization(true);
    try {
      // A ação é explícita e só exclui o pedido sem recebimentos. A NF permanece
      // auditável, volta à fila e pode ser conciliada com o pedido correto.
      await deletePurchaseOrderFromSupabase(order.id);
      const reopenedNfe: TakeatNfeImportRecord = {
        ...nfe,
        status: 'pending_review',
        resolutionType: undefined,
        purchaseOrderId: undefined,
        supplierId: undefined,
        regularizationReasonCode: undefined,
        regularizationReason: undefined,
        buyerId: undefined,
        buyerName: undefined
      };
      const updatedDb: AppDatabase = {
        ...result.db,
        takeatNfeImports: (result.db.takeatNfeImports || []).map((entry) => entry.id === nfe.id ? reopenedNfe : entry)
      };
      saveDatabase(updatedDb);
      onUpdateDb(updatedDb);
      setDeleteRegularizationTarget(null);
      toast.success('Pedido espelho excluído. A NF-e voltou para Aguardando Conciliação.');
    } catch (error) {
      console.error('[Takeat] Erro ao excluir pedido espelho:', error);
      toast.error('Não foi possível excluir o pedido no Supabase. Nenhuma alteração local foi aplicada.');
    } finally {
      setDeletingRegularization(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Cabeçalho da Integração */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 p-5 bg-gradient-to-r from-blue-50/80 via-white to-indigo-50/80 rounded-2xl border border-blue-100 shadow-sm">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <h2 className="text-xl font-bold tracking-tight text-gray-900">Integração Takeat — NF-e Recebidas</h2>
            <Badge variant="outline" className="bg-blue-100/60 text-blue-800 border-blue-200">
              PDV / Fiscal V1.0
            </Badge>
          </div>
          <p className="text-sm text-gray-600 max-w-2xl">
            Validação de recebimentos a partir das NF-e emitidas para a Kantine e criação de pedidos espelho de regularização com motivo e comprador responsável.
          </p>
        </div>

        <div className="flex items-center gap-3">
          <Badge
            variant="outline"
            className={configured ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-amber-50 text-amber-700 border-amber-200'}
          >
            {loadingStatus ? 'Verificando...' : configured ? 'Conectado à Matriz' : 'Pendente de Configuração'}
          </Badge>
          <Button
            size="sm"
            variant="outline"
            onClick={handleConsultNfes}
            disabled={fetchingNfes || !configured}
            className="gap-2 shadow-xs"
          >
            <RefreshCw className={`w-4 h-4 ${fetchingNfes ? 'animate-spin' : ''}`} />
            Consultar NF-e
          </Button>
        </div>
      </div>

      {/* Filtros da Consulta */}
      <Card className="shadow-xs border-gray-200">
        <CardContent className="pt-6">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <div>
              <label className="text-xs font-semibold text-gray-600 uppercase tracking-wider block mb-1">Loja / Restaurante</label>
              <select
                className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                value={selectedRestaurantId}
                onChange={(e) => setSelectedRestaurantId(e.target.value)}
              >
                {restaurants.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name} (#{r.id})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="text-xs font-semibold text-gray-600 uppercase tracking-wider block mb-1">Marca Fiscal</label>
              <select
                className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                value={selectedBrandId}
                onChange={(e) => setSelectedBrandId(e.target.value)}
              >
                <option value="all">Todas as marcas ativas</option>
                {brands.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name} {b.isDefault ? '(Padrão)' : ''}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="text-xs font-semibold text-gray-600 uppercase tracking-wider block mb-1">Recebidas a partir de</label>
              <Input
                type="text"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                placeholder="2026-10-08T00:00:00-03:00"
                className="text-sm"
              />
            </div>

            <div className="flex items-end">
              <Button
                className="w-full bg-blue-600 hover:bg-blue-700 text-white gap-2"
                onClick={handleConsultNfes}
                disabled={fetchingNfes || !configured}
              >
                <RefreshCw className={`w-4 h-4 ${fetchingNfes ? 'animate-spin' : ''}`} />
                {fetchingNfes ? 'Buscando...' : 'Carregar NF-e'}
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Pedidos espelho salvos localmente: a Takeat pode deixar de listá-los como pendentes. */}
      <Card className="border-purple-200 bg-purple-50/40 shadow-xs">
        <CardHeader className="pb-3 border-b border-purple-100">
          <CardTitle className="text-base text-purple-950">Pedidos espelho de regularização ({savedRegularizationImports.length})</CardTitle>
          <CardDescription className="text-xs text-purple-800">
            Esta lista permanente vem do Gestor e permanece visível mesmo quando a NF-e deixa de aparecer entre as pendências da Takeat. O pedido pode ser excluído enquanto não houver recebimento registrado.
          </CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          {savedRegularizationImports.length === 0 ? (
            <p className="px-4 py-5 text-sm text-slate-500">Não há pedidos espelho de regularização pendentes.</p>
          ) : (
            <div className="divide-y divide-purple-100">
              {savedRegularizationImports.map((record) => {
                const linkedOrder = record.purchaseOrderId
                  ? db.purchaseOrders.find((order) => order.id === record.purchaseOrderId)
                  : undefined;
                const hasReceipt = Boolean(linkedOrder && (db.purchaseReceipts || []).some((receipt) => receipt.purchaseOrderId === linkedOrder.id));
                const deletable = Boolean(linkedOrder && linkedOrder.source === 'regularization' && linkedOrder.orderStatus !== 'cancelled' && !hasReceipt);
                const supplierName = db.suppliers.find((supplier) => supplier.id === record.supplierId)?.name || record.supplierName;
                return (
                  <div key={record.id} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-slate-900">NF-e {record.number || record.takeatNfeId}</span>
                        <Badge className="border-purple-200 bg-purple-100 text-[10px] text-purple-800">Regularização</Badge>
                        {linkedOrder && <Badge variant="outline" className="text-[10px]">Pedido {linkedOrder.id}</Badge>}
                        {linkedOrder && <Badge variant="outline" className="text-[10px]">{linkedOrder.receiptStatus === 'received' ? 'Recebido' : linkedOrder.receiptStatus === 'partially_received' ? 'Parcialmente recebido' : linkedOrder.receiptStatus === 'pending' ? 'Aguardando recebimento' : 'Sem rastreamento de recebimento'}</Badge>}
                      </div>
                      <p className="text-xs font-medium text-slate-700">{supplierName}</p>
                      <p className="text-[11px] text-slate-500">
                        Emissão: {formatDate(record.issuedAt)} • {record.lines.length} item(ns) • Total NF: {formatCurrency(record.totalAmount)}
                        {record.supplierDocument ? ` • CNPJ/CPF: ${record.supplierDocument}` : ''}
                      </p>
                      <p className="text-[11px] text-slate-500">Motivo: {record.regularizationReason || 'Não informado'} • Comprador: {record.buyerName || 'Não informado'}</p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      {deletable && linkedOrder && (
                        <Button size="sm" type="button" variant="outline" className="gap-1.5 border-rose-200 text-xs text-rose-700 hover:bg-rose-50" onClick={() => setDeleteRegularizationTarget({ nfe: record, order: linkedOrder })}>
                          <Trash2 className="h-3.5 w-3.5" /> Excluir pedido
                        </Button>
                      )}
                      {!deletable && <Badge variant="outline" className="text-[10px]">{hasReceipt ? 'Recebimento já registrado' : 'Somente consulta'}</Badge>}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {savedPendingImportsNotLoadedFromTakeat.length > 0 && (
        <Card className="border-amber-200 bg-amber-50/30 shadow-xs">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm text-amber-950">NF-e salvas aguardando conciliação ({savedPendingImportsNotLoadedFromTakeat.length})</CardTitle>
            <CardDescription className="text-xs text-amber-800">Inclui notas guardadas no Gestor que não vieram na última consulta da Takeat.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 pt-0">
            {savedPendingImportsNotLoadedFromTakeat.map((record) => (
              <div key={record.id} className="flex flex-col gap-2 rounded-lg border border-amber-100 bg-white p-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <p className="text-xs font-semibold text-slate-800">NF-e {record.number || record.takeatNfeId} • {record.supplierName}</p>
                  <p className="text-[11px] text-slate-500">{formatDate(record.issuedAt)} • {formatCurrency(record.totalAmount)} • {record.lines.length} item(ns)</p>
                </div>
                <Button type="button" size="sm" variant="outline" className="gap-1.5 text-xs" onClick={() => handleOpenSavedNfe(record)}>
                  <FileCheck2 className="h-3.5 w-3.5" /> Retomar conciliação
                </Button>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {/* Lista de NF-e consultadas e conciliações */}
      <Card className="shadow-xs border-gray-200">
        <CardHeader className="pb-3 border-b border-gray-100 flex flex-row items-center justify-between">
          <div>
            <CardTitle className="text-base font-semibold text-gray-900">Notas Fiscais Recebidas (Takeat V1)</CardTitle>
            <CardDescription className="text-xs text-gray-500">
              Selecione uma nota fiscal para abrir a conferência lado a lado contra pedidos ou gerar a regularização.
            </CardDescription>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs text-gray-500">Filtrar:</span>
            <select
              className="text-xs px-2 py-1 border border-gray-300 rounded-md"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as any)}
            >
              <option value="all">Todas ({remoteNfes.length})</option>
              <option value="pending">Aguardando Conciliação</option>
              <option value="resolved">Conciliadas / Postadas</option>
            </select>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {remoteNfes.length === 0 ? (
            <div className="p-12 text-center text-gray-500">
              <Receipt className="w-10 h-10 mx-auto mb-3 text-gray-300" />
              <p className="font-medium text-gray-700">Nenhuma NF-e carregada para este filtro.</p>
              <p className="text-xs text-gray-400 mt-1">
                Clique em "Consultar NF-e" para carregar as notas recebidas na matriz a partir de 08/10/2026.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-gray-100">
              {remoteNfes.map((nfe) => {
                const existingImport = (db.takeatNfeImports || []).find((imp) => imp.accessKey === nfe.accessKey);
                const isPosted = existingImport?.status === 'posted';
                const isRegularized = existingImport?.status === 'regularization_pending' || existingImport?.status === 'regularized';
                const linkedOrder = existingImport?.purchaseOrderId
                  ? db.purchaseOrders.find((order) => order.id === existingImport.purchaseOrderId)
                  : undefined;
                const linkedOrderHasReceipt = Boolean(linkedOrder && (db.purchaseReceipts || []).some((receipt) => receipt.purchaseOrderId === linkedOrder.id));
                const canDeleteRegularization = Boolean(
                  isRegularized && linkedOrder?.source === 'regularization' &&
                  linkedOrder.orderStatus !== 'cancelled' && !linkedOrderHasReceipt
                );

                if (statusFilter === 'pending' && (isPosted || isRegularized)) return null;
                if (statusFilter === 'resolved' && !isPosted && !isRegularized) return null;

                return (
                  <div key={nfe.id} className="p-4 hover:bg-gray-50/80 transition-colors flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-gray-900 text-sm">
                          {nfe.number ? `NF-e Nº ${nfe.number}` : `NF-e ID ${nfe.id}`}
                        </span>
                        {nfe.series && <Badge variant="outline" className="text-[10px] py-0">Série {nfe.series}</Badge>}
                        {isPosted && <Badge className="bg-emerald-100 text-emerald-800 text-[10px]">Recebimento Validado</Badge>}
                        {isRegularized && <Badge className="bg-purple-100 text-purple-800 text-[10px]">Regularização Gerada</Badge>}
                        {!isPosted && !isRegularized && (
                          <Badge variant="outline" className="bg-amber-50 text-amber-700 border-amber-200 text-[10px]">
                            Aguardando Conciliação
                          </Badge>
                        )}
                      </div>
                      <p className="text-xs text-gray-600 font-medium">{nfe.supplierName}</p>
                      <div className="flex items-center gap-4 text-[11px] text-gray-400">
                        <span>Emissão: {formatDate(nfe.issuedAt)}</span>
                        <span>Total: <strong className="text-gray-700">{formatCurrency(nfe.totalAmount)}</strong></span>
                        <span className="font-mono truncate max-w-xs" title={nfe.accessKey}>
                          Chave: {nfe.accessKey.slice(0, 18)}...{nfe.accessKey.slice(-6)}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 w-full md:w-auto">
                      <Button
                        size="sm"
                        variant={isPosted || isRegularized ? 'outline' : 'default'}
                        className="gap-2 text-xs"
                        onClick={() => handleOpenConciliation(nfe)}
                      >
                        <FileCheck2 className="w-4 h-4" />
                        {isPosted || isRegularized ? 'Ver Conciliação' : 'Conciliar / Validar'}
                      </Button>
                      {canDeleteRegularization && existingImport && linkedOrder && (
                        <Button
                          size="sm"
                          type="button"
                          variant="outline"
                          className="gap-1.5 text-xs border-rose-200 text-rose-700 hover:bg-rose-50"
                          onClick={() => setDeleteRegularizationTarget({ nfe: existingImport, order: linkedOrder })}
                          title="Excluir o pedido espelho e devolver a NF-e à conciliação"
                        >
                          <Trash2 className="w-3.5 h-3.5" /> Excluir pedido
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Modal de Conciliação Lado a Lado */}
      <Dialog open={Boolean(activeNfe)} onOpenChange={(open) => !open && setActiveNfe(null)}>
        <DialogContent className="max-w-5xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-lg">
              <FileCheck2 className="w-5 h-5 text-blue-600" />
              Conciliação Lado a Lado: NF-e {activeNfe?.number ? `Nº ${activeNfe.number}` : `ID ${activeNfe?.id}`}
            </DialogTitle>
            <DialogDescription className="text-xs text-gray-500">
              Fornecedor: <strong>{activeNfe?.supplierName}</strong> | Valor Total: <strong>{formatCurrency(activeNfe?.totalAmount)}</strong> | Emissão: {formatDate(activeNfe?.issuedAt)}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-6 my-2">
            {/* Escolha do Fornecedor e Modalidade */}
            <div className="p-4 bg-gray-50 rounded-xl border border-gray-200 space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="text-xs font-semibold text-gray-700 block mb-1">Fornecedor no Gestor Kantine</label>
                  <div className="relative mb-2">
                    <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                    <Input
                      value={supplierSearch}
                      onChange={(event) => setSupplierSearch(event.target.value)}
                      placeholder="Pesquisar fornecedor..."
                      className="pl-9 text-sm bg-white"
                    />
                  </div>
                  <select
                    className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg bg-white"
                    value={selectedSupplierId}
                    onChange={(e) => {
                      setSelectedSupplierId(e.target.value);
                      setSelectedOrderId('');
                    }}
                  >
                    <option value="">-- Selecione o Fornecedor --</option>
                    {sortedFilteredSuppliers.map((s) => (
                      <option key={s.id} value={s.id}>{s.name}</option>
                    ))}
                  </select>
                  <p className="mt-1 text-[11px] text-gray-500">
                    {selectedSupplierId
                      ? 'Fornecedor sugerido automaticamente pela NF-e; confirme ou altere se necessário. Lista em ordem alfabética.'
                      : resolutionMode === 'create_regularization' && activeNfe?.supplierDocument
                        ? `Fornecedor ausente do cadastro. Ao gerar a regularização, será criado com a razão social e o CNPJ/CPF ${activeNfe.supplierDocument} da NF-e.`
                        : 'Não foi possível identificar automaticamente com segurança. Para validar um pedido existente, pesquise e selecione o fornecedor correto; para criar cadastro automático, a NF-e precisa trazer CNPJ/CPF.'}
                  </p>
                </div>

                <div>
                  <label className="text-xs font-semibold text-gray-700 block mb-1">Destino da NF-e</label>
                  <div className="flex gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant={resolutionMode === 'validate_receipt' ? 'default' : 'outline'}
                      className="flex-1 text-xs"
                      onClick={() => setResolutionMode('validate_receipt')}
                    >
                      Validar Pedido Existente
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant={resolutionMode === 'create_regularization' ? 'default' : 'outline'}
                      className="flex-1 text-xs"
                      onClick={() => setResolutionMode('create_regularization')}
                    >
                      Criar Pedido de Regularização
                    </Button>
                  </div>
                </div>
              </div>

              {resolutionMode === 'validate_receipt' && (
                <div>
                  <label className="text-xs font-semibold text-gray-700 block mb-1">Vincular ao Pedido de Compra</label>
                  {activeOrdersForSupplier.length === 0 ? (
                    <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-800 flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                      <span>Nenhum pedido de compra aguardando recebimento para este fornecedor. Escolha <strong>Criar Pedido de Regularização</strong> caso a compra não tenha tido pedido prévio.</span>
                    </div>
                  ) : (
                    <select
                      className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg bg-white"
                      value={selectedOrderId}
                      onChange={(e) => setSelectedOrderId(e.target.value)}
                    >
                      <option value="">-- Selecione o Pedido Aguardando Recebimento --</option>
                      {activeOrdersForSupplier.map((order) => (
                        <option key={order.id} value={order.id}>
                          {order.weekLabel} — {formatDate(order.orderDate)} — {formatCurrency(order.totalAmount)} ({order.items.length} itens)
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              )}

              {resolutionMode === 'create_regularization' && (
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3 p-3 bg-purple-50/60 border border-purple-200 rounded-lg">
                  <div>
                    <label className="text-xs font-semibold text-purple-900 block mb-1">Motivo Padrão da Regularização *</label>
                    <select
                      className="w-full px-2 py-1.5 text-xs border border-purple-300 rounded bg-white"
                      value={regularizationReasonCode}
                      onChange={(e) => {
                        setRegularizationReasonCode(e.target.value);
                        const r = REGULARIZATION_REASONS.find((item) => item.code === e.target.value);
                        if (r) setRegularizationReasonText(r.label);
                      }}
                    >
                      {REGULARIZATION_REASONS.map((r) => (
                        <option key={r.code} value={r.code}>{r.label}</option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="text-xs font-semibold text-purple-900 block mb-1">Comprador Responsável *</label>
                    <Input
                      type="text"
                      className="text-xs h-8 bg-white"
                      value={regularizationBuyerName}
                      onChange={(e) => setRegularizationBuyerName(e.target.value)}
                      placeholder="Nome do responsável"
                    />
                  </div>

                  <div>
                    <label className="text-xs font-semibold text-purple-900 block mb-1">Justificativa Detalhada</label>
                    <Input
                      type="text"
                      className="text-xs h-8 bg-white"
                      value={regularizationReasonText}
                      onChange={(e) => setRegularizationReasonText(e.target.value)}
                      placeholder="Ex: Compra direta autorizada pela diretoria"
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Tabela de Itens Lado a Lado (NF-e x Catálogo Kantine) */}
            <div className="border border-gray-200 rounded-xl overflow-hidden">
              <div className="px-4 py-2 bg-gray-100/80 border-b border-gray-200 flex items-center justify-between">
                <span className="text-xs font-bold text-gray-700 uppercase tracking-wider">Itens da NF-e vs. Catálogo do Gestor Kantine</span>
                <span className="text-xs text-gray-500">{sideBySideLines.length} item(ns) na nota</span>
              </div>

              <div className="divide-y divide-gray-100 max-h-[26rem] overflow-y-auto">
                {sideBySideLines.map((line, idx) => {
                  const hasMatch = Boolean(line.productId);
                  const lineKey = `${line.lineNumber}:${idx}`;
                  const rawQuantity = quantityDrafts[lineKey] ?? String(line.quantity).replace('.', ',');
                  const search = (productSearchByLine[lineKey] || '').trim().toLocaleLowerCase('pt-BR');
                  const visibleProducts = [...db.products]
                    .filter((product) => product.id === line.productId || !search || product.name.toLocaleLowerCase('pt-BR').includes(search))
                    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR', { sensitivity: 'base' }));
                  const fiscalQuantity = line.nfeQuantity ?? line.quantity;
                  const fiscalUnit = line.nfeUnit || line.unit;
                  const fiscalUnitPrice = line.nfeUnitPrice ?? line.unitPrice;
                  const fiscalTotal = line.totalPrice ?? ((line.nfeQuantity ?? line.quantity) * (line.nfeUnitPrice ?? line.unitPrice ?? 0));

                  return (
                    <div key={lineKey} className="grid grid-cols-1 xl:grid-cols-[minmax(12rem,1fr)_minmax(15rem,1.2fr)_6rem_7rem_8rem] items-start gap-3 p-3 text-xs hover:bg-gray-50">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge variant="outline" className="text-[10px]">NF-e • linha {line.lineNumber}</Badge>
                          {line.takeatSku && <Badge variant="outline" className="text-[10px]">SKU: {line.takeatSku}</Badge>}
                          {line.takeatBarcode && <Badge variant="outline" className="text-[10px] font-mono">{line.takeatBarcode}</Badge>}
                        </div>
                        <p className="font-semibold leading-snug text-gray-800">{line.nfeProductName || line.productName}</p>
                        <p className="text-[11px] text-gray-500">
                          Original: {fiscalQuantity} {fiscalUnit} • {formatCurrency(fiscalUnitPrice)} / {fiscalUnit} • Total fiscal: <strong>{formatCurrency(fiscalTotal)}</strong>
                        </p>
                      </div>

                      <div className="min-w-0 space-y-1">
                        <label className="block text-[10px] font-semibold uppercase tracking-wide text-slate-500">Produto no catálogo Kantine</label>
                        <Input
                          type="search"
                          className="h-8 bg-white text-xs"
                          value={productSearchByLine[lineKey] ?? ''}
                          onChange={(event) => setProductSearchByLine((previous) => ({ ...previous, [lineKey]: event.target.value }))}
                          placeholder="Pesquisar produto por nome..."
                          aria-label={`Pesquisar produto para a linha ${line.lineNumber}`}
                        />
                        <select
                          className="h-8 w-full rounded-md border border-gray-300 bg-white px-2 text-xs"
                          value={line.productId || ''}
                          onChange={(event) => updateLineProduct(idx, event.target.value)}
                          aria-label={`Produto conciliado para a linha ${line.lineNumber}`}
                        >
                          <option value="">— Sem vínculo: selecione um produto —</option>
                          {visibleProducts.map((product) => (
                            <option key={product.id} value={product.id}>{product.name} ({product.unit})</option>
                          ))}
                        </select>
                        <div className="flex items-center gap-2">
                          {hasMatch ? (
                            <Badge className="bg-emerald-50 text-emerald-700 border-emerald-200 gap-1 text-[10px]">
                              <CheckCircle2 className="w-3 h-3" /> Vinculado
                            </Badge>
                          ) : (
                            <Badge variant="outline" className="bg-amber-50 text-amber-700 border-amber-200 gap-1 text-[10px]">
                              <AlertTriangle className="w-3 h-3" /> Escolha um produto
                            </Badge>
                          )}
                          {line.takeatSku && (
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              className="h-6 px-1.5 text-[10px]"
                              onClick={() => {
                                setSkuLineTarget(line);
                                setSkuSelectedProductId(line.productId || '');
                                setSkuModalOpen(true);
                              }}
                            >
                              <Link2 className="mr-1 h-3 w-3" /> Salvar de-para SKU
                            </Button>
                          )}
                        </div>
                      </div>

                      <div className="space-y-1">
                        <label className="block text-[10px] font-semibold uppercase tracking-wide text-slate-500">Qtd.</label>
                        <Input
                          type="text"
                          inputMode="decimal"
                          className="h-8 bg-white px-2 text-right text-xs"
                          value={rawQuantity}
                          onChange={(event) => {
                            const value = event.target.value;
                            setQuantityDrafts((previous) => ({ ...previous, [lineKey]: value }));
                            if (/^\d+(?:[,.]\d+)?$/.test(value)) updateLineQuantity(idx, value);
                          }}
                          onBlur={() => {
                            updateLineQuantity(idx, rawQuantity);
                            setQuantityDrafts((previous) => {
                              const next = { ...previous };
                              delete next[lineKey];
                              return next;
                            });
                          }}
                          aria-label={`Quantidade conciliada da linha ${line.lineNumber}`}
                        />
                      </div>

                      <div className="space-y-1">
                        <label className="block text-[10px] font-semibold uppercase tracking-wide text-slate-500">Unidade</label>
                        <select
                          className="h-8 w-full rounded-md border border-gray-300 bg-white px-2 text-xs"
                          value={line.unit}
                          onChange={(event) => applyConciliationLines(sideBySideLines.map((candidate, candidateIndex) =>
                            candidateIndex === idx ? { ...candidate, unit: event.target.value as UnitOfMeasure } : candidate))}
                          aria-label={`Unidade conciliada da linha ${line.lineNumber}`}
                        >
                          {(['UN', 'CX', 'KG', 'PCT', 'LT', 'L', 'ML', 'FD', 'LATA', 'MÇ'] as UnitOfMeasure[]).map((unit) => (
                            <option key={unit} value={unit}>{unit}</option>
                          ))}
                        </select>
                      </div>

                      <div className="space-y-1 text-right">
                        <span className="block text-[10px] font-semibold uppercase tracking-wide text-slate-500">Preço recalculado</span>
                        <p className="pt-1 font-semibold text-gray-800">{formatCurrency(line.unitPrice)} <span className="font-normal text-gray-500">/ {line.unit}</span></p>
                        <p className="text-[11px] text-gray-600">Total fiscal preservado: {formatCurrency(fiscalTotal)}</p>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          <DialogFooter className="gap-2 sm:gap-0">
            <Button variant="outline" onClick={() => setActiveNfe(null)}>
              Fechar
            </Button>
            <Button
              variant="outline"
              onClick={handleSaveConciliation}
              disabled={savingConciliation}
            >
              {savingConciliation ? 'Salvando...' : 'Salvar conciliação'}
            </Button>
            {resolutionMode === 'validate_receipt' ? (
              <Button
                className="bg-emerald-600 hover:bg-emerald-700 text-white gap-2"
                onClick={handleConfirmValidationReceipt}
                disabled={!selectedOrderId}
              >
                <CheckCircle2 className="w-4 h-4" />
                Validar Recebimento do Pedido
              </Button>
            ) : (
              <Button
                className="bg-purple-600 hover:bg-purple-700 text-white gap-2"
                onClick={handleCreateRegularizationOrder}
              >
                <ShoppingCart className="w-4 h-4" />
                Criar Pedido Espelho de Regularização
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Modal De-para Manual de SKU Takeat */}
      <Dialog open={skuModalOpen} onOpenChange={setSkuModalOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="text-base flex items-center gap-2">
              <Link2 className="w-4 h-4 text-blue-600" />
              Vincular SKU Takeat ao Catálogo Kantine
            </DialogTitle>
            <DialogDescription className="text-xs text-gray-500">
              Item na NF-e: <strong>{skuLineTarget?.productName}</strong>
              <br />
              Código/SKU no Takeat: <strong>{skuLineTarget?.takeatSku || 'Sem SKU'}</strong>
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 my-2">
            <label className="text-xs font-semibold text-gray-700 block">Produto no Gestor de Compras Kantine</label>
            <select
              className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg bg-white"
              value={skuSelectedProductId}
              onChange={(e) => setSkuSelectedProductId(e.target.value)}
            >
              <option value="">-- Selecione o produto correspondente --</option>
              {db.products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.unit}) {p.takeatSku ? `[SKU: ${p.takeatSku}]` : ''}
                </option>
              ))}
            </select>
          </div>

          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setSkuModalOpen(false)}>Cancelar</Button>
            <Button size="sm" className="bg-blue-600 text-white" onClick={handleSaveSkuLink} disabled={!skuSelectedProductId}>
              Salvar Vínculo
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(deleteRegularizationTarget)} onOpenChange={(open) => !open && !deletingRegularization && setDeleteRegularizationTarget(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base text-rose-900">
              <Trash2 className="w-4 h-4" /> Excluir pedido espelho de regularização?
            </DialogTitle>
            <DialogDescription className="text-sm text-slate-600">
              {deleteRegularizationTarget && (
                <span>
                  Pedido <strong>{deleteRegularizationTarget.order.id}</strong> • NF-e <strong>{deleteRegularizationTarget.nfe.number || deleteRegularizationTarget.nfe.takeatNfeId}</strong> • {deleteRegularizationTarget.nfe.supplierName}
                </span>
              )}
            </DialogDescription>
          </DialogHeader>
          <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-900">
            O pedido e os históricos associados a ele serão removidos. A NF-e e suas linhas serão preservadas e voltarão para <strong>Aguardando Conciliação</strong>, para que você possa refazer o vínculo correto. Pedidos com recebimento são protegidos e não podem ser excluídos.
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" size="sm" disabled={deletingRegularization} onClick={() => setDeleteRegularizationTarget(null)}>Manter pedido</Button>
            <Button type="button" size="sm" disabled={deletingRegularization} onClick={handleDeleteRegularizationOrder} className="gap-1.5 bg-rose-700 text-white hover:bg-rose-800">
              <Trash2 className="w-3.5 h-3.5" /> {deletingRegularization ? 'Excluindo...' : 'Excluir e reabrir NF-e'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
