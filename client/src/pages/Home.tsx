import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  AppDatabase,
  Product,
  Supplier,
  PendingProductSuggestion,
  ProductSuggestionExport,
  SupplierProductLink,
  QuoteRequestRecord,
  QuoteRequestItem,
  QuoteResponseLine,
  QuoteResponseRecord,
  QuoteResponseSource,
  PurchaseOrderRecord,
  PurchaseReceiptItem,
  WeeklyOrderSelectionItem,
  UnitOfMeasure,
  ProductItemType
} from '../types';
import {
  getDatabase,
  saveDatabase,
  saveDatabaseLocalOnly,
  getLastPurchase,
  getPreviousPurchase,
  sortPurchaseHistory,
  calculatePriceChange,
  recordFinalPurchase,
  buildWhatsAppSendUrl,
  formatSupplierOrderForWhatsApp,
  formatPurchaseConfirmationForWhatsApp,
  DEFAULT_CATEGORIES,
  getSupplierIdsForProduct,
  normalizeDatabase,
  withActiveWeeklyDemand,
  mergeWeeklyDemandSnapshots,
  demandNeedsIdentityRepair,
  formatTodayBrazilianDate,
  sortPendingWeeklyItems,
  buildPendingWeeklyListText,
  escapeHtml,
  confirmPurchaseReceipt,
  getInventoryBalanceMap,
  getInventoryLastCostMap,
  getPurchaseOrderReceivedQuantities,
  getPurchaseOrderLineIds,
  getPurchaseOrderLineReceivedQuantities,
  hasPurchaseOrderReceiptActivity,
  getPurchaseOrderReceiptStatus,
  getUnitConversionFactor,
  calculateUnitPriceFromLineTotal,
  calculateQuoteItemUnitPrice,
  updatePurchaseOrderItems,
  recordInventoryCount,
  recordManualInventoryIssue,
  markPurchaseOrderForReceiptTracking,
  createSuggestionExport,
  createQuoteRequest,
  buildQuoteRequestItems,
  calculateQuoteItemTotal,
  markQuoteRequestConverted,
  updateQuoteRequestMessage,
  updateQuoteRequestItems,
  saveQuoteResponse,
  deleteQuoteRequest,
  deletePurchaseOrder,
  restoreTakeatNfeAfterRegularizationDelete,
  cancelPurchaseOrder,
  removeSupplierFromCatalog
} from '../lib/storage';
import { HISTORICAL_PRODUCT_REFERENCES } from '../lib/historicalProductReferences';
import { findSimilarProductReferences } from '../lib/productSearch';
import { parseBrazilianNumber, parseSupplierQuoteText } from '../lib/quoteParsing';
import { cancelPurchaseOrderInSupabase, deletePurchaseOrderFromSupabase, deleteQuoteRequestFromSupabase, loadDatabaseFromSupabase, queueWeeklyDemandSync, savePurchaseOrderToSupabase, saveQuoteRequestToSupabase, subscribeToCloudDatabaseChanges, waitForCloudDatabaseSync } from '../lib/cloudDatabase';
import * as XLSX from 'xlsx';
import { ProductReferenceMatches } from '../components/ProductReferenceMatches';
import { TakeatIntegrationSection } from '../components/TakeatIntegrationSection';
import { NfeLaunchSection } from '../components/NfeLaunchSection';
import { QuoteConversionPanel } from '../components/QuoteConversionPanel';
import { useAuth } from '../contexts/AuthContext';
import { getAppSettings, getUsers } from '../lib/authService';
import { listActiveSupabaseBuyers, type BuyerOption } from '../lib/supabaseUserAdminService';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Card, CardHeader, CardTitle, CardContent, CardDescription } from '@/components/ui/card';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { toast } from 'sonner';
import {
  ShoppingCart,
  Send,
  Upload,
  Download,
  Plus,
  TrendingDown,
  TrendingUp,
  Minus,
  Copy,
  ExternalLink,
  History,
  Package,
  Users,
  Search,
  CheckCircle,
  Smartphone,
  Trash2,
  FolderSync,
  CalendarPlus,
  ListChecks,
  FileCode,
  Sparkles,
  ScanText,
  AlertTriangle,
  Trophy,
  CheckCircle2,
  XCircle,
  RotateCcw,
  Settings,
  LogOut,
  Building2,
  ClipboardCheck,
  MinusCircle,
  Warehouse,
  ShieldCheck,
  Printer,
  Pencil,
  Save,
  Receipt
} from 'lucide-react';
import { Link } from 'wouter';

const SUPPLIER_CSV_COLUMNS = [
  { key: 'id', label: 'ID' },
  { key: 'name', label: 'Fornecedor' },
  { key: 'taxDocument', label: 'CNPJ / CPF' },
  { key: 'contactName', label: 'Contato' },
  { key: 'email', label: 'E-mail' },
  { key: 'phone', label: 'WhatsApp / Telefone' },
  { key: 'paymentCondition', label: 'Condição de pagamento' },
  { key: 'paymentMethod', label: 'Forma de pagamento' },
  { key: 'deliveryDeadline', label: 'Prazo de entrega' }
] as const;

type SupplierCsvKey = (typeof SUPPLIER_CSV_COLUMNS)[number]['key'];
type SupplierEditableField = Exclude<SupplierCsvKey, 'id'>;
type ProductEditableField = 'name' | 'category' | 'unit' | 'suppliers';
const ACTIVE_QUOTE_EDITOR_STORAGE_KEY = 'kantine_active_quote_editor_v1';

const PRODUCT_UNIT_OPTIONS: UnitOfMeasure[] = ['UN', 'CX', 'KG', 'PCT', 'LT', 'L', 'ML', 'FD', 'LATA', 'MÇ'];

function escapeCsvCell(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

function parseDelimitedText(text: string): string[][] {
  const cleanText = text.replace(/^\uFEFF/, '');
  const firstLine = cleanText.split(/\r?\n/, 1)[0] || '';
  const delimiter = (firstLine.match(/;/g) || []).length > (firstLine.match(/,/g) || []).length ? ';' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let index = 0; index < cleanText.length; index += 1) {
    const character = cleanText[index];
    const nextCharacter = cleanText[index + 1];
    if (character === '"') {
      if (inQuotes && nextCharacter === '"') {
        cell += '"';
        index += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (character === delimiter && !inQuotes) {
      row.push(cell);
      cell = '';
    } else if ((character === '\n' || character === '\r') && !inQuotes) {
      if (character === '\r' && nextCharacter === '\n') index += 1;
      row.push(cell);
      if (row.some((value) => value.trim())) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += character;
    }
  }

  if (cell || row.length > 0) {
    row.push(cell);
    if (row.some((value) => value.trim())) rows.push(row);
  }
  return rows;
}

function normalizeSupplierImportKey(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

function formatCurrency(value: number): string {
  return value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function formatHistoryDate(value?: string): string {
  if (!value) return '';
  const dateOnly = value.slice(0, 10);
  const parsed = new Date(`${dateOnly}T12:00:00`);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleDateString('pt-BR');
}

function receiptStatusLabel(status: PurchaseOrderRecord['receiptStatus']): string {
  if (status === 'partially_received') return 'Parcialmente recebido';
  if (status === 'received') return 'Recebido';
  if (status === 'not_tracked') return 'Fora do controle';
  return 'Pendente';
}

function receiptStatusClass(status: PurchaseOrderRecord['receiptStatus']): string {
  if (status === 'partially_received') return 'border-blue-200 bg-blue-50 text-blue-700';
  if (status === 'received') return 'border-emerald-200 bg-emerald-50 text-emerald-700';
  if (status === 'not_tracked') return 'border-slate-200 bg-slate-50 text-slate-600';
  return 'border-amber-200 bg-amber-50 text-amber-800';
}

function receiptItemStatusLabel(received: number, ordered: number): string {
  if (received <= 0) return 'Pendente';
  if (received + 0.000001 >= ordered) return 'Recebido';
  return 'Parcialmente recebido';
}

function receiptItemStatusClass(received: number, ordered: number): string {
  if (received <= 0) return 'border-amber-200 bg-amber-50 text-amber-800';
  if (received + 0.000001 >= ordered) return 'border-emerald-200 bg-emerald-50 text-emerald-700';
  return 'border-blue-200 bg-blue-50 text-blue-700';
}

export default function Home() {
  const { user, isAdmin, logout, isCloudAuth } = useAuth();
  const appSettings = useMemo(() => getAppSettings(), []);
  const currentBuyerName = user?.name?.trim() || user?.email?.trim() || 'contato@mogsis.com.br';
  const currentRequesterName = user?.name?.trim() || user?.email?.trim() || 'usuário não identificado';
  const [db, setDb] = useState<AppDatabase>(() => getDatabase());
  const [isCloudLoading, setIsCloudLoading] = useState(isCloudAuth);
  const [activeTab, setActiveTab] = useState<'order' | 'products' | 'suppliers' | 'history' | 'inventory' | 'issues' | 'takeat' | 'lancamentos'>('order');
  const [historyView, setHistoryView] = useState<'prices' | 'orders' | 'quotes'>('prices');
  const [historyRequesterFilter, setHistoryRequesterFilter] = useState('');
  const [historyBuyerFilter, setHistoryBuyerFilter] = useState('');
  const [masterSupplierId, setMasterSupplierId] = useState('');
  const [isSavingQuote, setIsSavingQuote] = useState(false);
  const [quoteEditorRequestId, setQuoteEditorRequestId] = useState<string | null>(() => {
    try {
      return sessionStorage.getItem(ACTIVE_QUOTE_EDITOR_STORAGE_KEY);
    } catch {
      return null;
    }
  });
  const [quoteDraftMessage, setQuoteDraftMessage] = useState('');
  const [quoteDraftItems, setQuoteDraftItems] = useState<QuoteRequestItem[]>([]);
  const quoteDraftInitializedRef = useRef<string | null>(null);
  const operationDate = new Date().toISOString().split('T')[0];
  const isQuoteConverted = (request: QuoteRequestRecord) =>
    request.status === 'converted' || Boolean(request.convertedPurchaseOrderId);

  // Referências para os inputs de arquivo ocultos (corrige o bug do botão dentro de label)
  const backupFileInputRef = useRef<HTMLInputElement>(null);
  const supplierFileInputRef = useRef<HTMLInputElement>(null);
  const quoteResponseFileInputRef = useRef<HTMLInputElement>(null);

  // Modal de retorno de cotação: texto, arquivo ou print com revisão antes do pedido.
  const [isQuoteResponseModalOpen, setIsQuoteResponseModalOpen] = useState(false);
  const [activeQuoteRequestId, setActiveQuoteRequestId] = useState<string | null>(null);
  const [quoteRawText, setQuoteRawText] = useState('');
  const [quoteDraftLines, setQuoteDraftLines] = useState<QuoteResponseLine[]>([]);
  const [quoteSource, setQuoteSource] = useState<QuoteResponseSource>('text');
  const [quoteResponseFileName, setQuoteResponseFileName] = useState('');
  const [quotePaymentCondition, setQuotePaymentCondition] = useState('');
  const [quotePaymentMethod, setQuotePaymentMethod] = useState('');
  const [quoteDeliveryDeadline, setQuoteDeliveryDeadline] = useState('');
  const [quoteResponseNotes, setQuoteResponseNotes] = useState('');
  const [isRecognizingQuote, setIsRecognizingQuote] = useState(false);

  // Fechamento por fornecedor e compras manuais independentes da gerente.
  const [purchaseConfirmation, setPurchaseConfirmation] = useState<{
    supplierId: string;
    items: WeeklyOrderSelectionItem[];
    date: string;
    source: 'weekly' | 'manual' | 'operational';
    quoteRequestId?: string;
  } | null>(null);
  const [isSavingPurchase, setIsSavingPurchase] = useState(false);
  const [isManualPurchaseModalOpen, setIsManualPurchaseModalOpen] = useState(false);
  const [manualPurchaseDate, setManualPurchaseDate] = useState(() => new Date().toISOString().split('T')[0]);
  const [manualPurchaseSupplierId, setManualPurchaseSupplierId] = useState('');
  const [manualPurchaseProductSearch, setManualPurchaseProductSearch] = useState('');
  const [manualPurchaseProductId, setManualPurchaseProductId] = useState('');
  const [manualPurchaseQuantity, setManualPurchaseQuantity] = useState('1');
  const [manualPurchasePrice, setManualPurchasePrice] = useState('');
  const [manualPurchaseNotes, setManualPurchaseNotes] = useState('');
  const [manualPurchaseItems, setManualPurchaseItems] = useState<WeeklyOrderSelectionItem[]>([]);
  const [deletePurchaseTarget, setDeletePurchaseTarget] = useState<PurchaseOrderRecord | null>(null);
  const [cancelPurchaseTarget, setCancelPurchaseTarget] = useState<PurchaseOrderRecord | null>(null);
  const [cancellationReason, setCancellationReason] = useState('');
  const [isCancellingPurchase, setIsCancellingPurchase] = useState(false);
  const [deleteSupplierTarget, setDeleteSupplierTarget] = useState<Supplier | null>(null);
  const [reopenPurchaseTarget, setReopenPurchaseTarget] = useState<PurchaseOrderRecord | null>(null);
  const [editPurchaseTarget, setEditPurchaseTarget] = useState<PurchaseOrderRecord | null>(null);
  const [editPurchaseItems, setEditPurchaseItems] = useState<Array<{
    lineId: string;
    productId: string;
    productName: string;
    unit: UnitOfMeasure;
    quantityBought: number;
    receivedQuantity: number;
  }>>([]);
  const [isSavingPurchaseEdit, setIsSavingPurchaseEdit] = useState(false);

  // Recebimento e estoque: o pedido só entra no estoque após confirmação.
  const [receiptTarget, setReceiptTarget] = useState<PurchaseOrderRecord | null>(null);
  const [isReceiptModalOpen, setIsReceiptModalOpen] = useState(false);
  const [receiptDate, setReceiptDate] = useState(() => new Date().toISOString().split('T')[0]);
  const [receiptItems, setReceiptItems] = useState<PurchaseReceiptItem[]>([]);
  const [receiptPriceDrafts, setReceiptPriceDrafts] = useState<Record<string, string>>({});
  const [receiptQuantityDrafts, setReceiptQuantityDrafts] = useState<Record<string, string>>({});
  const [receiptOrderFactorDrafts, setReceiptOrderFactorDrafts] = useState<Record<string, string>>({});
  const [receiptStockFactorDrafts, setReceiptStockFactorDrafts] = useState<Record<string, string>>({});
  const [receiptLineTotalDrafts, setReceiptLineTotalDrafts] = useState<Record<string, string>>({});
  const [receiptProductSearchDrafts, setReceiptProductSearchDrafts] = useState<Record<string, string>>({});
  const [receiptNotes, setReceiptNotes] = useState('');
  const [isIssueModalOpen, setIsIssueModalOpen] = useState(false);
  const [issueProductId, setIssueProductId] = useState('');
  const [issueQuantity, setIssueQuantity] = useState('');
  const [issueDate, setIssueDate] = useState(() => new Date().toISOString().split('T')[0]);
  const [issueDestination, setIssueDestination] = useState('');
  const [issueReason, setIssueReason] = useState('');
  const [issueNotes, setIssueNotes] = useState('');
  const [isCountModalOpen, setIsCountModalOpen] = useState(false);
  const [countProductId, setCountProductId] = useState('');
  const [countQuantity, setCountQuantity] = useState('');
  const [countDate, setCountDate] = useState(() => new Date().toISOString().split('T')[0]);
  const [countNotes, setCountNotes] = useState('');

  // Cadastro de itens usados no estoque e importação de produtos/subprodutos.
  const inventoryCatalogFileInputRef = useRef<HTMLInputElement>(null);
  const [catalogItemName, setCatalogItemName] = useState('');
  const [catalogItemType, setCatalogItemType] = useState<ProductItemType>('product');
  const [catalogParentProductId, setCatalogParentProductId] = useState('');
  const [catalogItemCategory, setCatalogItemCategory] = useState(DEFAULT_CATEGORIES[0]);
  const [catalogItemUnit, setCatalogItemUnit] = useState<UnitOfMeasure>('UN');

  // Modal de inclusão rápida de um produto em um fornecedor específico da semana.
  const [isWeeklyItemModalOpen, setIsWeeklyItemModalOpen] = useState(false);
  const [weeklyItemSupplierId, setWeeklyItemSupplierId] = useState('');
  const [weeklyItemProductSearch, setWeeklyItemProductSearch] = useState('');
  const [weeklyItemProductId, setWeeklyItemProductId] = useState('');
  const [weeklyItemQuantity, setWeeklyItemQuantity] = useState('1');
  const [weeklyItemPrice, setWeeklyItemPrice] = useState('');
  const [weeklyItemNotes, setWeeklyItemNotes] = useState('');

  // Estado do Pedido da Semana ativo
  const [currentOrder, setCurrentOrder] = useState<{
    date: string;
    items: WeeklyOrderSelectionItem[];
  }>(() => {
    const savedOrder = sessionStorage.getItem('active_buyer_order');
    if (savedOrder) {
      try {
        return JSON.parse(savedOrder);
      } catch (e) {
        console.error(e);
      }
    }
    const persistedDemand = getDatabase().weeklyDemand;
    if (persistedDemand) {
      return { date: persistedDemand.orderDate, items: persistedDemand.items };
    }
    const today = new Date().toISOString().split('T')[0];
    return {
      date: today,
      items: []
    };
  });
  const currentOrderRef = useRef(currentOrder);
  currentOrderRef.current = currentOrder;

  const [buyerOptions, setBuyerOptions] = useState<BuyerOption[]>(() =>
    getUsers().filter((buyer) => buyer.isActive).map((buyer) => ({
      id: buyer.id,
      name: buyer.name?.trim() || buyer.email,
      email: buyer.email,
      role: buyer.role
    }))
  );
  const cloudDemandHydratedRef = useRef(!isCloudAuth);
  const suppressDemandPersistenceRef = useRef(false);

  // Salva pedido em andamento no sessionStorage
  useEffect(() => {
    sessionStorage.setItem('active_buyer_order', JSON.stringify(currentOrder));
  }, [currentOrder]);

  useEffect(() => {
    if (!isCloudAuth || !user?.id) return;
    let cancelled = false;
    void listActiveSupabaseBuyers().then((result) => {
      if (!cancelled && result.success && result.buyers) setBuyerOptions(result.buyers);
    });
    return () => { cancelled = true; };
  }, [isCloudAuth, user?.id]);

  // O cartão da cotação é uma visão da última solicitação ativa, não apenas um
  // estado efêmero da tela. Assim, um F5 ou uma troca de aba não faz a cotação
  // desaparecer quando ela já está no localStorage ou no Supabase.
  useEffect(() => {
    const current = quoteEditorRequestId
      ? db.quoteRequests.find((request) => request.id === quoteEditorRequestId && !isQuoteConverted(request))
      : undefined;
    let persistedId: string | null = null;
    try {
      persistedId = sessionStorage.getItem(ACTIVE_QUOTE_EDITOR_STORAGE_KEY);
    } catch {
      persistedId = null;
    }
    const persisted = persistedId
      ? db.quoteRequests.find((request) => request.id === persistedId && !isQuoteConverted(request))
      : undefined;
    const latestOpen = [...db.quoteRequests]
      .filter((request) => !isQuoteConverted(request))
      .sort((left, right) => (right.sentAt || right.createdAt).localeCompare(left.sentAt || left.createdAt))[0];
    const request = current || persisted || latestOpen;

    if (!request) {
      if (quoteEditorRequestId) setQuoteEditorRequestId(null);
      quoteDraftInitializedRef.current = null;
      try {
        sessionStorage.removeItem(ACTIVE_QUOTE_EDITOR_STORAGE_KEY);
      } catch {
        // sessionStorage pode estar bloqueado por políticas do navegador.
      }
      return;
    }

    if (quoteEditorRequestId !== request.id) {
      setQuoteEditorRequestId(request.id);
    }
    if (quoteDraftInitializedRef.current !== request.id) {
      setQuoteDraftMessage(request.message);
      setQuoteDraftItems(request.items.map((item) => ({ ...item })));
      quoteDraftInitializedRef.current = request.id;
    }
    try {
      sessionStorage.setItem(ACTIVE_QUOTE_EDITOR_STORAGE_KEY, request.id);
    } catch {
      // A cotação continua disponível no snapshot remoto mesmo sem storage.
    }
  }, [db.quoteRequests, quoteEditorRequestId]);

  useEffect(() => {
    if (isCloudAuth && !cloudDemandHydratedRef.current) return;
    if (suppressDemandPersistenceRef.current) {
      suppressDemandPersistenceRef.current = false;
      return;
    }
    const base = getDatabase();
    const nextDb = withActiveWeeklyDemand(base, currentOrder, user?.id);
    saveDatabase(nextDb);
    // O db React também precisa acompanhar currentOrder. As operações de
    // estoque usam db; manter somente o localStorage atualizado deixa uma
    // janela para um recebimento salvar a demanda antiga novamente.
    setDb(nextDb);
    if (isCloudAuth && user?.id && nextDb.weeklyDemand) {
      queueWeeklyDemandSync(nextDb.weeklyDemand, user.id);
    }
  }, [currentOrder, isCloudAuth, user?.id]);

  // Modais de Cadastro
  const [isProductModalOpen, setIsProductModalOpen] = useState(false);
  const [newProductName, setNewProductName] = useState('');
  const [newProductCategory, setNewProductCategory] = useState(DEFAULT_CATEGORIES[0]);
  const [newProductUnit, setNewProductUnit] = useState<UnitOfMeasure>('UN');
  const [newProductSupplierIds, setNewProductSupplierIds] = useState<string[]>([]);

  const [isSupplierModalOpen, setIsSupplierModalOpen] = useState(false);
  const [editingSupplierId, setEditingSupplierId] = useState<string | null>(null);
  const [newSupplierName, setNewSupplierName] = useState('');
  const [newSupplierTaxDocument, setNewSupplierTaxDocument] = useState('');
  const [newSupplierContact, setNewSupplierContact] = useState('');
  const [newSupplierEmail, setNewSupplierEmail] = useState('');
  const [newSupplierPhone, setNewSupplierPhone] = useState('');
  const [newSupplierPaymentCondition, setNewSupplierPaymentCondition] = useState('');
  const [newSupplierPaymentMethod, setNewSupplierPaymentMethod] = useState('');
  const [newSupplierDeliveryDeadline, setNewSupplierDeliveryDeadline] = useState('');

  const pendingImportInputRef = useRef<HTMLInputElement>(null);
  const [reviewSuggestion, setReviewSuggestion] = useState<PendingProductSuggestion | null>(null);
  const [reviewName, setReviewName] = useState('');
  const [reviewCategory, setReviewCategory] = useState(DEFAULT_CATEGORIES[0]);
  const [reviewUnit, setReviewUnit] = useState<UnitOfMeasure>('UN');
  const [reviewSupplierIds, setReviewSupplierIds] = useState<string[]>([]);
  const [reviewSupplierSearch, setReviewSupplierSearch] = useState('');

  // Busca e filtros na aba de produtos
  const [productSearch, setProductSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('TODAS');
  const [supplierSearch, setSupplierSearch] = useState('');
  const [inlineSupplierEdit, setInlineSupplierEdit] = useState<{
    supplierId: string;
    field: SupplierEditableField;
    value: string;
  } | null>(null);
  const [inlineProductEdit, setInlineProductEdit] = useState<{
    productId: string;
    field: ProductEditableField;
    value: string;
    supplierIds: string[];
  } | null>(null);
  const [inlineProductSupplierSearch, setInlineProductSupplierSearch] = useState('');

  // Mapa de fornecedores para acesso rápido
  const supplierMap = useMemo(() => {
    const map = new Map<string, Supplier>();
    (db.archivedSuppliers || []).forEach((supplier) => map.set(supplier.id, supplier));
    db.suppliers.forEach((s) => map.set(s.id, s));
    return map;
  }, [db.archivedSuppliers, db.suppliers]);

  // Mapa de produtos para acesso rápido
  const productMap = useMemo(() => {
    const map = new Map<string, Product>();
    db.products.forEach((p) => map.set(p.id, p));
    return map;
  }, [db.products]);

  const inventoryBalances = useMemo(() => getInventoryBalanceMap(db), [db.inventoryMovements]);
  const inventoryLastCosts = useMemo(() => getInventoryLastCostMap(db), [db.inventoryMovements]);
  const receiptStatusByOrderId = useMemo(
    () => new Map(db.purchaseOrders.map((order) => [order.id, getPurchaseOrderReceiptStatus(db, order)])),
    [db, db.purchaseOrders, db.purchaseReceipts]
  );
  const pendingReceiptOrders = useMemo(
    () => db.purchaseOrders
      .filter((order) => {
        if (order.orderStatus === 'cancelled') return false;
        const status = receiptStatusByOrderId.get(order.id);
        return status === 'pending' || status === 'partially_received';
      })
      .sort((left, right) => right.orderDate.localeCompare(left.orderDate)),
    [db.purchaseOrders, receiptStatusByOrderId]
  );
  const trackedPurchaseOrders = useMemo(
    () => db.purchaseOrders
      .filter((order) => order.orderStatus !== 'cancelled' && receiptStatusByOrderId.get(order.id) !== 'not_tracked')
      .sort((left, right) => `${right.orderDate}_${right.recordedAt}`.localeCompare(`${left.orderDate}_${left.recordedAt}`)),
    [db.purchaseOrders, receiptStatusByOrderId]
  );
  const untrackedPurchaseOrders = useMemo(
    () => db.purchaseOrders
      .filter((order) => order.orderStatus !== 'cancelled' && order.receiptStatus === 'not_tracked')
      .sort((left, right) => `${right.orderDate}_${right.recordedAt}`.localeCompare(`${left.orderDate}_${left.recordedAt}`)),
    [db.purchaseOrders]
  );
  const recentInventoryMovements = useMemo(
    () => [...(db.inventoryMovements || [])].sort((left, right) => `${right.movementDate}_${right.id}`.localeCompare(`${left.movementDate}_${left.id}`)).slice(0, 100),
    [db.inventoryMovements]
  );

  useEffect(() => {
    if (!isCloudAuth || !user?.id) return;
    let cancelled = false;
    setIsCloudLoading(true);
    void loadDatabaseFromSupabase()
      .then((remote) => {
        if (cancelled) return;
        const remoteHasData = Boolean(
          remote && (
            (remote.products?.length || 0) > 0 ||
            (remote.suppliers?.length || 0) > 0 ||
            (remote.purchaseOrders?.length || 0) > 0 ||
            (remote.quoteRequests?.length || 0) > 0 ||
            Boolean(remote.weeklyDemand)
          )
        );
        if (remoteHasData && remote) {
          const localDb = getDatabase();
          const remoteItems = remote.weeklyDemand?.items || [];
          const localItems = localDb.weeklyDemand?.items || [];
          const pendingLocalDemand = currentOrder.items.length > 0 ? {
            id: localDb.weeklyDemand?.id || 'weekly_demand_active',
            orderDate: currentOrder.date,
            title: localDb.weeklyDemand?.title || `Pedido da Semana - ${currentOrder.date}`,
            status: 'draft' as const,
            generatedBy: localDb.weeklyDemand?.generatedBy || user?.id,
            updatedAt: new Date().toISOString(),
            items: currentOrder.items
          } : localDb.weeklyDemand;
          const stateDemand = currentOrderRef.current.items.length > 0 ? {
            id: localDb.weeklyDemand?.id || 'weekly_demand_active',
            orderDate: currentOrderRef.current.date,
            title: localDb.weeklyDemand?.title || `Pedido da Semana - ${currentOrderRef.current.date}`,
            status: 'draft' as const,
            generatedBy: localDb.weeklyDemand?.generatedBy || user?.id,
            updatedAt: localDb.weeklyDemand?.updatedAt || new Date().toISOString(),
            items: currentOrderRef.current.items
          } : undefined;
          const localDemand = localItems.length > 0 ? localDb.weeklyDemand : (stateDemand || pendingLocalDemand);
          const weeklyDemand = mergeWeeklyDemandSnapshots(remote.weeklyDemand, localDemand);
          const onlineDb = normalizeDatabase({
            ...localDb,
            ...remote,
            weeklyDemand
          });
          setDb(onlineDb);
          if (onlineDb.weeklyDemand) {
            cloudDemandHydratedRef.current = true;
            suppressDemandPersistenceRef.current = remoteItems.length > 0;
            setCurrentOrder({
              date: onlineDb.weeklyDemand.orderDate,
              items: onlineDb.weeklyDemand.items
            });
          } else {
            cloudDemandHydratedRef.current = true;
          }
          saveDatabaseLocalOnly(onlineDb);
          if (user?.id && demandNeedsIdentityRepair(remote.weeklyDemand, weeklyDemand)) {
            queueWeeklyDemandSync(weeklyDemand!, user.id);
          }
          toast.success('Dados online carregados do Supabase.');
        } else {
          // Primeiro acesso a um projeto vazio: envia o banco local como carga inicial.
          cloudDemandHydratedRef.current = true;
          saveDatabase(db);
          toast.info('Supabase vazio: a base local será enviada como carga inicial.');
        }
      })
      .catch((error) => {
        if (!cancelled) {
          console.error('[Supabase] Falha ao carregar dados:', error);
          toast.error('Não foi possível carregar o Supabase. O app continuará no modo local até a conexão ser corrigida.');
        }
      })
      .finally(() => {
        if (!cancelled) setIsCloudLoading(false);
      });
    return () => { cancelled = true; };
  }, [isCloudAuth, user?.id]);

  useEffect(() => {
    if (!isCloudAuth || !user?.id || isCloudLoading) return;
    let cancelled = false;
    const unsubscribe = subscribeToCloudDatabaseChanges(async () => {
      try {
        // O Supabase emite eventos por tabela. Aguarde o snapshot inteiro ser
        // gravado para não hidratar a tela com uma cotação/pedido intermediário.
        await waitForCloudDatabaseSync();
        if (cancelled) return;
        const remote = await loadDatabaseFromSupabase();
        if (cancelled || !remote) return;
        const localDb = getDatabase();
        const localDemand = localDb.weeklyDemand || (currentOrderRef.current.items.length > 0 ? {
          id: 'weekly_demand_active',
          orderDate: currentOrderRef.current.date,
          title: `Pedido da Semana - ${currentOrderRef.current.date}`,
          status: 'draft' as const,
          generatedBy: user?.id,
          updatedAt: new Date().toISOString(),
          items: currentOrderRef.current.items
        } : undefined);
        const weeklyDemand = mergeWeeklyDemandSnapshots(remote.weeklyDemand, localDemand);
        const onlineDb = normalizeDatabase({
          ...localDb,
          ...remote,
          weeklyDemand
        });
        saveDatabaseLocalOnly(onlineDb);
        setDb(onlineDb);
        if (onlineDb.weeklyDemand) {
          suppressDemandPersistenceRef.current = true;
          setCurrentOrder({
            date: onlineDb.weeklyDemand.orderDate,
            items: onlineDb.weeklyDemand.items
          });
          if (user?.id && demandNeedsIdentityRepair(remote.weeklyDemand, weeklyDemand)) {
            queueWeeklyDemandSync(onlineDb.weeklyDemand, user.id);
          }
        }
      } catch (error) {
        if (!cancelled) console.error('[Supabase] Falha ao atualizar dados em tempo real:', error);
      }
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [isCloudAuth, user?.id, isCloudLoading]);

  const newProductMatches = useMemo(
    () => findSimilarProductReferences(newProductName, db.products, HISTORICAL_PRODUCT_REFERENCES),
    [newProductName, db.products]
  );

  const filteredSuppliers = useMemo(() => {
    const query = supplierSearch.trim().toLowerCase();
    if (!query) return db.suppliers;
    return db.suppliers.filter((supplier) => [
      supplier.name,
      supplier.taxDocument,
      supplier.contactName,
      supplier.email,
      supplier.phone,
      supplier.paymentCondition,
      supplier.paymentMethod,
      supplier.deliveryDeadline
    ].some((value) => value?.toLowerCase().includes(query)));
  }, [db.suppliers, supplierSearch]);

  const reviewSupplierOptions = useMemo(() => {
    const query = reviewSupplierSearch.trim().toLowerCase();
    const selected = new Set(reviewSupplierIds);
    return db.suppliers
      .filter((supplier) => !query || [supplier.name, supplier.contactName, supplier.email, supplier.phone]
        .some((value) => value?.toLowerCase().includes(query)))
      .sort((left, right) => {
        const selectedOrder = Number(selected.has(left.id)) - Number(selected.has(right.id));
        return selectedOrder || left.name.localeCompare(right.name, 'pt-BR', { sensitivity: 'base' });
      });
  }, [db.suppliers, reviewSupplierIds, reviewSupplierSearch]);

  // Remover item do pedido atual
  const handleRemoveOrderItem = (productId: string) => {
    setCurrentOrder((prev) => ({
      ...prev,
      items: prev.items.filter((it) => it.productId !== productId)
    }));
    toast.info('Item removido da lista dinâmica.');
  };

  const handleUpdateMasterItem = (productId: string, patch: Partial<WeeklyOrderSelectionItem>) => {
    if (!masterSupplierId) return;
    setCurrentOrder((prev) => ({
      ...prev,
      items: prev.items.map((item) => item.productId === productId
        ? { ...item, ...patch, supplierId: masterSupplierId }
        : item)
    }));
  };

  const handleSendMasterQuote = async (mode: 'copy' | 'whatsapp') => {
    if (isCloudAuth && isCloudLoading) {
      toast.info('Aguarde o carregamento do Supabase antes de gerar uma cotação.');
      return;
    }
    const supplier = supplierMap.get(masterSupplierId);
    if (!supplier || masterSupplierItems.length === 0) {
      toast.warning('Selecione um fornecedor com ao menos uma pendência vinculada.');
      return;
    }
    const quoteItems = buildQuoteRequestItems(masterSupplierItems);
    if (quoteItems.length === 0) {
      toast.warning('Selecione ao menos um item para gerar a cotação.');
      return;
    }
    const message = formatSupplierOrderForWhatsApp(
      supplier,
      quoteItems.map((item) => ({
        productName: item.productName,
        unit: item.unit,
        quantity: item.quantity,
        price: item.unitPrice,
        notes: item.notes
      })),
      operationDate
    );
    const whatsappWindow = mode === 'whatsapp' ? window.open('about:blank', '_blank') : null;
    const quoteRequest = await upsertQuoteRequest(supplier, masterSupplierItems, message);
    if (!quoteRequest) {
      whatsappWindow?.close();
      return;
    }
    openQuoteEditor(quoteRequest);
    setMasterSupplierId('');
    if (mode === 'copy') {
      navigator.clipboard.writeText(message).then(() => {
        toast.success(`Cotação para ${supplier.name} registrada e mensagem copiada.`);
      });
      return;
    }
    if (whatsappWindow) whatsappWindow.location.href = buildWhatsAppSendUrl(supplier.phone, message);
    else toast.warning('A cotação foi salva, mas o navegador bloqueou a janela do WhatsApp. Permita pop-ups para este site.');
    toast.success(`Cotação para ${supplier.name} registrada e WhatsApp preparado.`);
  };

  const getQuoteEditorRequest = () =>
    quoteEditorRequestId
      ? db.quoteRequests.find((request) => request.id === quoteEditorRequestId && !isQuoteConverted(request))
      : undefined;

  const openQuoteEditor = (request: QuoteRequestRecord) => {
    setQuoteEditorRequestId(request.id);
    setQuoteDraftMessage(request.message);
    setQuoteDraftItems(request.items.map((item) => ({ ...item })));
    quoteDraftInitializedRef.current = request.id;
    try {
      sessionStorage.setItem(ACTIVE_QUOTE_EDITOR_STORAGE_KEY, request.id);
    } catch {
      // A cotação continua salva mesmo sem sessionStorage.
    }
  };

  const persistQuoteDraft = async (): Promise<AppDatabase | null> => {
    const request = getQuoteEditorRequest();
    if (!request) {
      toast.warning('Selecione uma cotação para editar.');
      return null;
    }
    const draftMessage = quoteDraftMessage.trim() || request.message.trim();
    if (!draftMessage) {
      toast.warning('A mensagem da cotação não pode ficar vazia.');
      return null;
    }
    if (quoteDraftItems.length === 0) {
      toast.warning('A cotação precisa ter ao menos um item.');
      return null;
    }
    const items = quoteDraftItems
      .map((item) => ({
        ...item,
        productName: item.productName.trim(),
        quantity: Number.isFinite(item.quantity) && item.quantity > 0 ? item.quantity : 1,
        notes: item.notes?.trim() || undefined
      }))
      .filter((item) => item.productName);
    if (items.length === 0) {
      toast.warning('Informe o nome de pelo menos um item.');
      return null;
    }
    const itemsChanged = items.length !== request.items.length || items.some((item, index) => {
      const previous = request.items[index];
      return !previous || previous.productId !== item.productId || previous.productName !== item.productName || previous.unit !== item.unit || previous.quantity !== item.quantity || previous.unitPrice !== item.unitPrice || previous.notes !== item.notes;
    });
    const message = itemsChanged
      ? formatSupplierOrderForWhatsApp(
          supplierMap.get(request.supplierId) || { id: request.supplierId, name: 'Fornecedor' },
          items.map((item) => ({ productName: item.productName, unit: item.unit, quantity: item.quantity, notes: item.notes })),
          request.orderDate
        )
      : draftMessage;
    const itemsDb = updateQuoteRequestItems(db, request.id, items);
    const newDb = updateQuoteRequestMessage(itemsDb, request.id, message);
    const requestToSave = newDb.quoteRequests.find((item) => item.id === request.id);
    if (!requestToSave) return null;
    if (isCloudAuth) {
      setIsSavingQuote(true);
      try {
        await saveQuoteRequestToSupabase(requestToSave, user?.id, newDb.products);
      } catch (error) {
        console.error('[Supabase] Falha ao salvar a cotação:', error);
        const detail = error instanceof Error ? error.message : String(error);
        toast.error(`A cotação não foi salva no Supabase. ${detail}`);
        return null;
      } finally {
        setIsSavingQuote(false);
      }
    }
    saveDatabase(newDb);
    setDb(newDb);
    setQuoteDraftItems(items);
    setQuoteDraftMessage(message);
    return newDb;
  };

  const handleSaveQuoteDraft = async () => {
    if (!await persistQuoteDraft()) return;
    toast.success('Cotação e itens atualizados.');
  };

  const handleSendEditedQuote = async () => {
    const request = getQuoteEditorRequest();
    if (!request) {
      toast.warning('Selecione uma cotação antes de enviar.');
      return;
    }
    const savedDb = await persistQuoteDraft();
    if (!savedDb) return;
    const savedRequest = savedDb.quoteRequests.find((item) => item.id === request.id);
    const message = savedRequest?.message || quoteDraftMessage.trim();
    const supplier = supplierMap.get(request.supplierId);
    if (!supplier) return;
    window.open(buildWhatsAppSendUrl(supplier.phone, message), '_blank');
    toast.success(`Cotação para ${supplier.name} preparada no WhatsApp.`);
  };

  const handleCopyEditedQuote = async () => {
    const request = getQuoteEditorRequest();
    if (!request) {
      toast.warning('Selecione uma cotação antes de copiar.');
      return;
    }
    const savedDb = await persistQuoteDraft();
    if (!savedDb) return;
    const savedRequest = savedDb.quoteRequests.find((item) => item.id === request.id);
    await navigator.clipboard.writeText(savedRequest?.message || quoteDraftMessage.trim());
    toast.success('Mensagem da cotação copiada.');
  };

  const updateQuoteDraftItem = (index: number, patch: Partial<QuoteRequestItem>) => {
    setQuoteDraftItems((items) => items.map((item, itemIndex) => itemIndex === index ? { ...item, ...patch } : item));
  };

  const updateQuoteDraftItemTotal = (index: number, rawTotal: string) => {
    const item = quoteDraftItems[index];
    if (!item) return;
    if (rawTotal === '') {
      updateQuoteDraftItem(index, { unitPrice: undefined });
      return;
    }
    const total = Number(rawTotal);
    if (!Number.isFinite(total) || total < 0) return;
    updateQuoteDraftItem(index, { unitPrice: calculateQuoteItemUnitPrice(total, item.quantity) });
  };

  const removeQuoteDraftItem = (index: number) => {
    setQuoteDraftItems((items) => items.filter((_, itemIndex) => itemIndex !== index));
  };

  const handleConvertQuoteToOrder = async (request: QuoteRequestRecord) => {
    const savedDb = await persistQuoteDraft();
    if (!savedDb) return;
    const savedRequest = savedDb.quoteRequests.find((item) => item.id === request.id);
    if (!savedRequest) return;
    const supplier = supplierMap.get(request.supplierId);
    const items = savedRequest.items.map((quoteItem) => {
      const existing = currentOrder.items.find((item) => item.productId === quoteItem.productId);
      const responseLine = savedRequest.response?.lines.find((line) => line.productId === quoteItem.productId && line.quoted);
      return {
        productId: quoteItem.productId,
        productName: quoteItem.productName,
        category: productMap.get(quoteItem.productId)?.category || 'Geral',
        unit: quoteItem.unit,
        selected: true,
        requestedAt: existing?.requestedAt || new Date().toISOString(),
        requestedQuantity: quoteItem.quantity,
        desiredQuantity: quoteItem.quantity,
        currentPrice: quoteItem.unitPrice ?? responseLine?.unitPrice ?? existing?.currentPrice,
        supplierId: savedRequest.supplierId,
        requesterId: existing?.requesterId,
        requesterName: existing?.requesterName,
        buyerId: existing?.buyerId || user?.id,
        buyerName: existing?.buyerName || currentBuyerName,
        notes: responseLine?.notes || quoteItem.notes || existing?.notes
      } satisfies WeeklyOrderSelectionItem;
    });
    if (items.length === 0) {
      toast.warning('Esta cotação não possui itens para converter.');
      return;
    }
    const selectedQuoteLines = { ...savedDb.selectedQuoteLines };
    savedRequest.response?.lines.forEach((line) => {
      if (line.productId && line.quoted) selectedQuoteLines[line.productId] = line.id;
    });
    const newDb = { ...savedDb, selectedQuoteLines };
    saveDatabase(newDb);
    setDb(newDb);
    setCurrentOrder((previous) => ({
      ...previous,
      items: [
        ...previous.items.filter((item) => !items.some((selected) => selected.productId === item.productId)),
        ...items
      ]
    }));
    setMasterSupplierId(savedRequest.supplierId);
    setQuoteEditorRequestId(savedRequest.id);
    requestPurchaseConfirmation(savedRequest.supplierId, items, operationDate, 'operational', savedRequest.id);
    toast.success(`Pedido de ${supplier?.name || 'fornecedor'} preparado para confirmação.`);
  };

  // Adicionar produto manual à lista dinâmica
  const handleAddManualProductToOrder = (product: Product) => {
    if (product.inventoryOnly) {
      toast.info('Este item foi cadastrado apenas para controle de estoque e não entra na lista de compras.');
      return;
    }
    if (currentOrder.items.some((it) => it.productId === product.id)) {
      toast.warning('Este produto já está na lista do pedido.');
      return;
    }
    const last = getLastPurchase(product);
    const newItem: WeeklyOrderSelectionItem = {
      productId: product.id,
      productName: product.name,
      category: product.category,
      unit: product.unit,
      selected: true,
      requestedAt: new Date().toISOString(),
      requestedQuantity: last?.quantityBought || 1,
      desiredQuantity: last?.quantityBought || 1,
      lastPurchasedQuantity: last?.quantityBought,
      currentPrice: last?.pricePaid,
      supplierId: getSupplierIdsForProduct(db, product.id)[0] || '',
      requesterId: user?.id,
      requesterName: currentRequesterName,
      buyerId: user?.id,
      buyerName: currentBuyerName,
      notes: ''
    };
    setCurrentOrder((prev) => ({
      ...prev,
      items: [...prev.items, newItem]
    }));
    toast.success(`${product.name} adicionado ao pedido!`);
  };

  const openWeeklyItemModal = (supplierId = '') => {
    setWeeklyItemSupplierId(supplierId);
    setWeeklyItemProductSearch('');
    setWeeklyItemProductId('');
    setWeeklyItemQuantity('1');
    setWeeklyItemPrice('');
    setWeeklyItemNotes('');
    setIsWeeklyItemModalOpen(true);
  };

  const addItemToWeeklyOrder = () => {
    const product = productMap.get(weeklyItemProductId);
    const quantity = parseFloat(weeklyItemQuantity.replace(',', '.'));
    if (!weeklyItemSupplierId) {
      toast.error('Selecione o fornecedor que receberá este item.');
      return;
    }
    if (!product) {
      toast.error('Selecione um produto do catálogo.');
      return;
    }
    if (!Number.isFinite(quantity) || quantity <= 0) {
      toast.error('Informe uma quantidade maior que zero.');
      return;
    }
    if (currentOrder.items.some((item) => item.productId === product.id)) {
      toast.warning('Este produto já está na lista dinâmica. Edite a linha existente ou escolha outro item.');
      return;
    }
    const last = getLastPurchase(product);
    const price = weeklyItemPrice.trim() ? parseBrazilianNumber(weeklyItemPrice) : last?.pricePaid;
    const newItem: WeeklyOrderSelectionItem = {
      productId: product.id,
      productName: product.name,
      category: product.category,
      unit: product.unit,
      selected: true,
      requestedAt: new Date().toISOString(),
      requestedQuantity: quantity,
      desiredQuantity: quantity,
      lastPurchasedQuantity: last?.quantityBought,
      currentPrice: price,
      supplierId: weeklyItemSupplierId,
      requesterId: user?.id,
      requesterName: currentRequesterName,
      buyerId: user?.id,
      buyerName: currentBuyerName,
      notes: weeklyItemNotes.trim()
    };
    setCurrentOrder((previous) => ({ ...previous, items: [...previous.items, newItem] }));
    setIsWeeklyItemModalOpen(false);
    toast.success(`${product.name} adicionado à lista dinâmica.`);
  };

  const openManualPurchaseModal = () => {
    setManualPurchaseDate(new Date().toISOString().split('T')[0]);
    setManualPurchaseSupplierId('');
    setManualPurchaseProductSearch('');
    setManualPurchaseProductId('');
    setManualPurchaseQuantity('1');
    setManualPurchasePrice('');
    setManualPurchaseNotes('');
    setManualPurchaseItems([]);
    setIsManualPurchaseModalOpen(true);
  };

  const addItemToManualPurchase = () => {
    const product = productMap.get(manualPurchaseProductId);
    const quantity = parseFloat(manualPurchaseQuantity.replace(',', '.'));
    if (!manualPurchaseSupplierId) {
      toast.error('Selecione o fornecedor da compra manual.');
      return;
    }
    if (!product) {
      toast.error('Selecione um produto do catálogo.');
      return;
    }
    if (!Number.isFinite(quantity) || quantity <= 0) {
      toast.error('Informe uma quantidade maior que zero.');
      return;
    }
    const last = getLastPurchase(product);
    const price = manualPurchasePrice.trim() ? parseBrazilianNumber(manualPurchasePrice) : undefined;
    const newItem: WeeklyOrderSelectionItem = {
      productId: product.id,
      productName: product.name,
      category: product.category,
      unit: product.unit,
      selected: true,
      requestedAt: new Date().toISOString(),
      requestedQuantity: quantity,
      desiredQuantity: quantity,
      lastPurchasedQuantity: last?.quantityBought,
      currentPrice: price,
      supplierId: manualPurchaseSupplierId,
      requesterId: user?.id,
      requesterName: currentRequesterName,
      buyerId: user?.id,
      buyerName: currentBuyerName,
      notes: manualPurchaseNotes.trim()
    };
    setManualPurchaseItems((previous) => {
      const existing = previous.some((item) => item.productId === product.id);
      return existing
        ? previous.map((item) => item.productId === product.id ? newItem : item)
        : [...previous, newItem];
    });
    setManualPurchaseProductId('');
    setManualPurchaseProductSearch('');
    setManualPurchaseQuantity('1');
    setManualPurchasePrice('');
    setManualPurchaseNotes('');
  };

  const requestPurchaseConfirmation = (
    supplierId: string,
    items: WeeklyOrderSelectionItem[],
    date: string,
    source: 'weekly' | 'manual' | 'operational',
    quoteRequestId?: string
  ) => {
    if (!supplierId || items.length === 0) {
      toast.warning('Selecione um fornecedor com pelo menos um item.');
      return;
    }
    setPurchaseConfirmation({ supplierId, items, date, source, quoteRequestId });
  };

  const handleConfirmPurchase = async () => {
    if (!purchaseConfirmation) return;
    if (isSavingPurchase) return;
    setIsSavingPurchase(true);
    try {
      const purchaseItemsWithBuyer = purchaseConfirmation.items.map((item) => {
        const selectedBuyer = item.buyerId ? buyerOptions.find((buyer) => buyer.id === item.buyerId) : undefined;
        return {
          ...item,
          requesterId: item.requesterId,
          requesterName: item.requesterName,
          buyerId: item.buyerId || user?.id,
          buyerName: item.buyerName || selectedBuyer?.name || currentBuyerName
        };
      });
      const { db: purchaseDb, purchaseOrder } = recordFinalPurchase(db, {
        ...purchaseConfirmation,
        items: purchaseItemsWithBuyer
      });
      const supplier = supplierMap.get(purchaseConfirmation.supplierId);
      const purchasedKeys = new Set(
        purchaseConfirmation.items.map((item) => `${item.productId}:${item.supplierId}`)
      );
      const purchasedProductIds = new Set(purchaseConfirmation.items.map((item) => item.productId));
      const newDb = purchaseConfirmation.quoteRequestId
        ? markQuoteRequestConverted(purchaseDb, purchaseConfirmation.quoteRequestId, purchaseOrder.id)
        : {
            ...purchaseDb,
            quoteRequests: purchaseDb.quoteRequests.map((request) => {
              const wasConverted = request.response?.lines.some((line) =>
                line.productId &&
                db.selectedQuoteLines[line.productId] === line.id &&
                purchasedKeys.has(`${line.productId}:${request.supplierId}`)
              );
              return wasConverted
                ? { ...request, status: 'converted' as const, convertedPurchaseOrderId: purchaseOrder.id }
                : request;
            })
          };

      // Grave primeiro o pedido confirmado, sem depender da demanda semanal nem
      // do snapshot completo. O snapshot geral continua sendo enviado depois
      // para atualizar histórico, catálogo e demais tabelas.
      await savePurchaseOrderToSupabase(purchaseOrder, user?.id, purchaseConfirmation.quoteRequestId);
      saveDatabase(newDb);
      setDb(newDb);

      if (purchaseConfirmation.source !== 'manual') {
        setCurrentOrder((previous) => ({
          ...previous,
          items: previous.items.filter((item) => purchaseConfirmation.source === 'operational'
            ? !purchasedProductIds.has(item.productId)
            : !purchasedKeys.has(`${item.productId}:${item.supplierId}`))
        }));
      } else {
        setManualPurchaseItems([]);
        setIsManualPurchaseModalOpen(false);
      }
      setPurchaseConfirmation(null);
      if (purchaseConfirmation.quoteRequestId) {
        setQuoteEditorRequestId(null);
        setQuoteDraftMessage('');
        setQuoteDraftItems([]);
        quoteDraftInitializedRef.current = null;
        setMasterSupplierId('');
        setActiveTab('history');
        setHistoryView('quotes');
        try {
          sessionStorage.removeItem(ACTIVE_QUOTE_EDITOR_STORAGE_KEY);
        } catch {
          // A cotação já foi consumida no banco; o storage é apenas conveniência visual.
        }
      }

      if (supplier) {
        const message = formatPurchaseConfirmationForWhatsApp(supplier, purchaseOrder);
        const url = buildWhatsAppSendUrl(supplier.phone, message);
        window.open(url, '_blank');
        toast.success('Compra registrada e confirmação preparada no WhatsApp.');
      } else {
        toast.success('Compra registrada. Fornecedor não encontrado para abrir o WhatsApp.');
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Não foi possível registrar a compra.');
    } finally {
      setIsSavingPurchase(false);
    }
  };

  const receiptLineKey = (item: PurchaseReceiptItem) => item.purchaseOrderItemId || item.productId;

  const getOrderLineForReceiptItem = (item: PurchaseReceiptItem) => {
    if (!receiptTarget) return undefined;
    const lineIds = getPurchaseOrderLineIds(receiptTarget);
    const index = lineIds.indexOf(item.purchaseOrderItemId || '');
    return index >= 0 ? receiptTarget.items[index] : undefined;
  };

  const parseConversionFactor = (raw?: string, fallback?: number) => {
    if (raw === undefined) return fallback;
    if (raw.trim() === '') return undefined;
    const value = parseBrazilianNumber(raw);
    return value !== undefined && value > 0 ? value : undefined;
  };

  const handleReceiptProductChange = (item: PurchaseReceiptItem, productId: string) => {
    const product = db.products.find((candidate) => candidate.id === productId);
    const orderItem = getOrderLineForReceiptItem(item);
    if (!product || !orderItem) return;
    const key = receiptLineKey(item);
    const orderFactor = getUnitConversionFactor(product.unit, orderItem.unit);
    setReceiptOrderFactorDrafts((drafts) => ({ ...drafts, [key]: orderFactor === undefined ? '' : String(orderFactor) }));
    setReceiptStockFactorDrafts((drafts) => ({ ...drafts, [key]: '1' }));
    setReceiptProductSearchDrafts((drafts) => ({ ...drafts, [key]: '' }));
    setReceiptQuantityDrafts((drafts) => ({ ...drafts, [key]: '' }));
    setReceiptLineTotalDrafts((drafts) => ({ ...drafts, [key]: '' }));
    setReceiptPriceDrafts((drafts) => ({ ...drafts, [key]: product.id === orderItem.productId ? (orderItem.pricePaid === undefined ? '' : String(orderItem.pricePaid)) : '' }));
    setReceiptItems((items) => items.map((current) => receiptLineKey(current) !== key ? current : {
      ...current,
      productId: product.id,
      productName: product.name,
      unit: product.unit,
      orderProductId: orderItem.productId,
      quantityReceived: 0,
      orderConversionFactor: orderFactor,
      orderQuantityReceived: 0,
      stockUnit: product.unit,
      stockConversionFactor: 1,
      stockQuantityReceived: 0,
      receivedUnitPrice: product.id === orderItem.productId ? orderItem.pricePaid : undefined,
      receivedStockUnitPrice: product.id === orderItem.productId ? orderItem.pricePaid : undefined,
      receivedLineTotal: undefined
    }));
  };

  const handleReceiptUnitChange = (item: PurchaseReceiptItem, unit: UnitOfMeasure) => {
    const key = receiptLineKey(item);
    const orderItem = getOrderLineForReceiptItem(item);
    const stockProduct = db.products.find((product) => product.id === item.productId);
    if (!orderItem || !stockProduct) return;
    const orderFactor = getUnitConversionFactor(unit, orderItem.unit);
    const stockFactor = getUnitConversionFactor(unit, stockProduct.unit);
    const orderFactorDraft = orderFactor === undefined ? '' : String(orderFactor);
    const stockFactorDraft = stockFactor === undefined ? '' : String(stockFactor);
    setReceiptOrderFactorDrafts((drafts) => ({ ...drafts, [key]: orderFactorDraft }));
    setReceiptStockFactorDrafts((drafts) => ({ ...drafts, [key]: stockFactorDraft }));
    setReceiptItems((items) => items.map((current) => {
      if (receiptLineKey(current) !== key) return current;
      const rawTotal = parseBrazilianNumber(receiptLineTotalDrafts[key] || '');
      return {
        ...current,
        unit,
        orderConversionFactor: orderFactor,
        orderQuantityReceived: orderFactor === undefined ? undefined : current.quantityReceived * orderFactor,
        stockConversionFactor: stockFactor,
        stockQuantityReceived: stockFactor === undefined ? undefined : current.quantityReceived * stockFactor,
        receivedLineTotal: rawTotal,
        receivedUnitPrice: rawTotal !== undefined && current.quantityReceived > 0 ? rawTotal / current.quantityReceived : current.receivedUnitPrice,
        receivedStockUnitPrice: rawTotal !== undefined && current.quantityReceived * (stockFactor || 0) > 0
          ? rawTotal / (current.quantityReceived * (stockFactor as number))
          : current.receivedStockUnitPrice
      };
    }));
  };

  const handleReceiptQuantityChange = (item: PurchaseReceiptItem, rawValue: string, commit = false) => {
    const key = receiptLineKey(item);
    setReceiptQuantityDrafts((drafts) => ({ ...drafts, [key]: rawValue }));
    if (!commit && /[,.]$/.test(rawValue.trim())) return;
    const quantity = rawValue.trim() ? parseBrazilianNumber(rawValue) : 0;
    if (quantity === undefined || quantity < 0) return;
    const orderFactor = parseConversionFactor(receiptOrderFactorDrafts[key], item.orderConversionFactor);
    const stockFactor = parseConversionFactor(receiptStockFactorDrafts[key], item.stockConversionFactor);
    const total = parseBrazilianNumber(receiptLineTotalDrafts[key] || '');
    const price = parseBrazilianNumber(receiptPriceDrafts[key] || '');
    setReceiptItems((items) => items.map((current) => receiptLineKey(current) !== key ? current : {
      ...current,
      quantityReceived: quantity,
      orderQuantityReceived: orderFactor === undefined ? undefined : quantity * orderFactor,
      stockQuantityReceived: stockFactor === undefined ? undefined : quantity * stockFactor,
      receivedLineTotal: total,
      receivedUnitPrice: total !== undefined ? calculateUnitPriceFromLineTotal(total, quantity) : price,
      receivedStockUnitPrice: total !== undefined && quantity > 0 && stockFactor !== undefined
        ? total / (quantity * stockFactor)
        : (total === undefined && price !== undefined && stockFactor !== undefined ? price / stockFactor : undefined)
    }));
    if (commit) {
      setReceiptQuantityDrafts((drafts) => {
        const next = { ...drafts };
        delete next[key];
        return next;
      });
    }
    if (total !== undefined && quantity > 0) {
      const calculatedPrice = calculateUnitPriceFromLineTotal(total, quantity);
      if (calculatedPrice !== undefined) setReceiptPriceDrafts((drafts) => ({ ...drafts, [key]: String(calculatedPrice) }));
    }
  };

  const handleReceiptFactorChange = (item: PurchaseReceiptItem, kind: 'order' | 'stock', rawValue: string) => {
    const key = receiptLineKey(item);
    const value = parseConversionFactor(rawValue);
    if (kind === 'order') setReceiptOrderFactorDrafts((drafts) => ({ ...drafts, [key]: rawValue }));
    else setReceiptStockFactorDrafts((drafts) => ({ ...drafts, [key]: rawValue }));
    if (value === undefined) return;
    const quantity = parseBrazilianNumber(receiptQuantityDrafts[key] || '') ?? item.quantityReceived;
    const orderFactor = kind === 'order' ? value : parseConversionFactor(receiptOrderFactorDrafts[key], item.orderConversionFactor);
    const stockFactor = kind === 'stock' ? value : parseConversionFactor(receiptStockFactorDrafts[key], item.stockConversionFactor);
    const total = parseBrazilianNumber(receiptLineTotalDrafts[key] || '');
    const price = parseBrazilianNumber(receiptPriceDrafts[key] || '');
    setReceiptItems((items) => items.map((current) => receiptLineKey(current) !== key ? current : {
      ...current,
      orderConversionFactor: orderFactor,
      orderQuantityReceived: orderFactor === undefined ? undefined : quantity * orderFactor,
      stockConversionFactor: stockFactor,
      stockQuantityReceived: stockFactor === undefined ? undefined : quantity * stockFactor,
      receivedStockUnitPrice: total !== undefined && quantity > 0 && stockFactor !== undefined
        ? total / (quantity * stockFactor)
        : (total === undefined && price !== undefined && stockFactor !== undefined ? price / stockFactor : undefined)
    }));
  };

  const handleReceiptPriceChange = (item: PurchaseReceiptItem, rawValue: string) => {
    const key = receiptLineKey(item);
    setReceiptPriceDrafts((drafts) => ({ ...drafts, [key]: rawValue }));
    setReceiptLineTotalDrafts((drafts) => ({ ...drafts, [key]: '' }));
    const price = parseBrazilianNumber(rawValue);
    const stockFactor = parseConversionFactor(receiptStockFactorDrafts[key], item.stockConversionFactor);
    if (price === undefined || price < 0 || stockFactor === undefined) return;
    setReceiptItems((items) => items.map((current) => receiptLineKey(current) === key ? {
      ...current,
      receivedUnitPrice: price,
      receivedLineTotal: undefined,
      receivedStockUnitPrice: price / stockFactor
    } : current));
  };

  const handleReceiptTotalChange = (item: PurchaseReceiptItem, rawValue: string) => {
    const key = receiptLineKey(item);
    setReceiptLineTotalDrafts((drafts) => ({ ...drafts, [key]: rawValue }));
    const total = parseBrazilianNumber(rawValue);
    const quantity = parseBrazilianNumber(receiptQuantityDrafts[key] || '') ?? item.quantityReceived;
    const stockFactor = parseConversionFactor(receiptStockFactorDrafts[key], item.stockConversionFactor);
    if (total === undefined || total < 0 || quantity <= 0 || stockFactor === undefined) return;
    const price = calculateUnitPriceFromLineTotal(total, quantity);
    if (price === undefined) return;
    setReceiptPriceDrafts((drafts) => ({ ...drafts, [key]: String(price) }));
    setReceiptItems((items) => items.map((current) => receiptLineKey(current) === key ? {
      ...current,
      receivedLineTotal: total,
      receivedUnitPrice: price,
      receivedStockUnitPrice: total / (quantity * stockFactor)
    } : current));
  };

  const handleOpenReceipt = (order: PurchaseOrderRecord) => {
    const status = receiptStatusByOrderId.get(order.id);
    if (status === 'received') {
      toast.info('Este pedido já foi recebido integralmente.');
      return;
    }
    const receivedByLine = getPurchaseOrderLineReceivedQuantities(db, order);
    const lineIds = getPurchaseOrderLineIds(order);
    setReceiptTarget(order);
    setReceiptDate(new Date().toISOString().split('T')[0]);
    setReceiptNotes('');
    setReceiptQuantityDrafts({});
    setReceiptOrderFactorDrafts({});
    setReceiptStockFactorDrafts({});
    setReceiptLineTotalDrafts({});
    setReceiptProductSearchDrafts({});
    setReceiptPriceDrafts(Object.fromEntries(order.items.map((item, index) => [
      lineIds[index], item.pricePaid === undefined ? '' : String(item.pricePaid)
    ])));
    setReceiptItems(order.items.map((item, index) => ({
      purchaseOrderItemId: lineIds[index],
      orderProductId: item.productId,
      orderQuantityReceived: Math.max(0, item.quantityBought - (receivedByLine.get(lineIds[index]) || 0)),
      orderConversionFactor: 1,
      stockQuantityReceived: Math.max(0, item.quantityBought - (receivedByLine.get(lineIds[index]) || 0)),
      stockUnit: item.unit,
      stockConversionFactor: 1,
      receivedStockUnitPrice: item.pricePaid,
      productId: item.productId,
      productName: item.productName,
      unit: item.unit,
      quantityOrdered: item.quantityBought,
      quantityReceived: Math.max(0, item.quantityBought - (receivedByLine.get(lineIds[index]) || 0)),
      ...(item.pricePaid === undefined ? {} : { orderedUnitPrice: item.pricePaid, receivedUnitPrice: item.pricePaid }),
      notes: item.notes
    })));
    setIsReceiptModalOpen(true);
  };

  const handleConfirmReceipt = () => {
    if (!receiptTarget) return;
    try {
      const itemsWithParsedPrices = receiptItems.map((item) => {
        const lineId = item.purchaseOrderItemId || '';
        const orderItem = getOrderLineForReceiptItem(item);
        if (!orderItem) throw new Error(`Não foi possível identificar a linha do pedido para ${item.productName}.`);
        const quantity = parseBrazilianNumber(receiptQuantityDrafts[lineId] ?? String(item.quantityReceived)) ?? 0;
        const orderFactor = parseConversionFactor(receiptOrderFactorDrafts[lineId], item.orderConversionFactor);
        const stockFactor = parseConversionFactor(receiptStockFactorDrafts[lineId], item.stockConversionFactor);
        const stockProduct = db.products.find((product) => product.id === item.productId);
        if (quantity > 0 && orderFactor === undefined) {
          throw new Error(`Informe o fator para converter ${item.unit} em ${orderItem.unit} para ${item.productName}.`);
        }
        if (quantity > 0 && stockFactor === undefined) {
          throw new Error(`Informe o fator para converter ${item.unit} em ${stockProduct?.unit || 'a unidade-base do estoque'} para ${item.productName}.`);
        }
        const draft = receiptPriceDrafts[lineId];
        const lineTotal = parseBrazilianNumber(receiptLineTotalDrafts[lineId] || '');
        let parsedPrice = draft === undefined || !draft.trim() ? item.receivedUnitPrice : parseBrazilianNumber(draft);
        if (lineTotal !== undefined) parsedPrice = calculateUnitPriceFromLineTotal(lineTotal, quantity);
        if (parsedPrice !== undefined && (parsedPrice < 0 || !Number.isFinite(parsedPrice))) {
          throw new Error(`Preço recebido inválido para ${item.productName}. Digite um valor como 12,50.`);
        }
        return {
          ...item,
          quantityReceived: quantity,
          orderProductId: orderItem.productId,
          orderQuantityReceived: quantity * (orderFactor ?? 1),
          orderConversionFactor: orderFactor ?? 1,
          stockUnit: stockProduct?.unit || item.unit,
          stockQuantityReceived: quantity * (stockFactor ?? 1),
          stockConversionFactor: stockFactor ?? 1,
          receivedUnitPrice: parsedPrice,
          receivedStockUnitPrice: parsedPrice === undefined ? undefined : parsedPrice / (stockFactor ?? 1),
          receivedLineTotal: lineTotal ?? (parsedPrice === undefined ? undefined : quantity * parsedPrice)
        };
      });
      // Defesa adicional contra uma ação de estoque disparada no mesmo ciclo
      // de renderização em que currentOrder foi atualizado.
      const demandSynchronizedDb = withActiveWeeklyDemand(db, currentOrder, user?.id);
      const result = confirmPurchaseReceipt(demandSynchronizedDb, {
        purchaseOrder: receiptTarget,
        receivedDate: receiptDate,
        confirmedBy: user?.id,
        confirmedByName: currentBuyerName,
        notes: receiptNotes,
        items: itemsWithParsedPrices
      });
      saveDatabase(result.db);
      setDb(result.db);
      setReceiptTarget(null);
      setIsReceiptModalOpen(false);
      toast.success('Recebimento confirmado. As quantidades recebidas foram lançadas no estoque.');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Não foi possível confirmar o recebimento.');
    }
  };

  const handleOpenPurchaseEdit = (order: PurchaseOrderRecord) => {
    if (order.orderStatus === 'cancelled') {
      toast.info('Pedidos cancelados permanecem bloqueados para edição.');
      return;
    }
    const receivedQuantities = getPurchaseOrderLineReceivedQuantities(db, order);
    const lineIds = getPurchaseOrderLineIds(order);
    setEditPurchaseTarget(order);
    setEditPurchaseItems(order.items.map((item, index) => ({
      lineId: lineIds[index],
      productId: item.productId,
      productName: item.productName,
      unit: item.unit,
      quantityBought: item.quantityBought,
      receivedQuantity: receivedQuantities.get(lineIds[index]) || 0
    })));
  };

  const handleSavePurchaseEdit = async () => {
    if (!editPurchaseTarget || isSavingPurchaseEdit) return;
    setIsSavingPurchaseEdit(true);
    try {
      const result = updatePurchaseOrderItems(
        db,
        editPurchaseTarget.id,
        editPurchaseItems.map((item) => ({
          lineId: item.lineId,
          productId: item.productId,
          unit: item.unit,
          quantityBought: item.quantityBought
        }))
      );
      await savePurchaseOrderToSupabase(result.purchaseOrder!, user?.id);
      saveDatabase(result.db);
      setDb(result.db);
      setEditPurchaseTarget(null);
      setEditPurchaseItems([]);
      toast.success('Pedido atualizado. Unidade, quantidade e total foram recalculados.');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Não foi possível atualizar o pedido.');
    } finally {
      setIsSavingPurchaseEdit(false);
    }
  };

  const handleTrackHistoricalPurchase = (order: PurchaseOrderRecord) => {
    const newDb = markPurchaseOrderForReceiptTracking(db, order.id);
    saveDatabase(newDb);
    setDb(newDb);
    toast.success('Pedido incluído na fila de recebimentos.');
  };

  const handleManualIssue = () => {
    try {
      const result = recordManualInventoryIssue(db, {
        productId: issueProductId,
        quantity: parseBrazilianNumber(issueQuantity) ?? Number.NaN,
        movementDate: issueDate,
        destination: issueDestination,
        reason: issueReason,
        notes: issueNotes,
        createdBy: user?.id,
        createdByName: currentBuyerName
      });
      saveDatabase(result.db);
      setDb(result.db);
      setIsIssueModalOpen(false);
      setIssueProductId('');
      setIssueQuantity('');
      setIssueDestination('');
      setIssueReason('');
      setIssueNotes('');
      toast.success('Baixa manual registrada no estoque.');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Não foi possível registrar a baixa.');
    }
  };

  const handleCreateInventoryCatalogItem = () => {
    const name = catalogItemName.trim();
    if (!name) {
      toast.warning('Informe o nome do produto ou subproduto.');
      return;
    }
    if (catalogItemType === 'subproduct' && !catalogParentProductId) {
      toast.warning('Selecione o produto de origem do subproduto.');
      return;
    }
    const duplicate = db.products.some((product) =>
      product.name.trim().toLocaleLowerCase() === name.toLocaleLowerCase() &&
      (product.itemType || 'product') === catalogItemType
    );
    if (duplicate) {
      toast.warning('Já existe um item com este nome e tipo no catálogo.');
      return;
    }
    const item: Product = {
      id: `prod_inventory_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      name,
      category: catalogItemCategory,
      unit: catalogItemUnit,
      itemType: catalogItemType,
      parentProductId: catalogItemType === 'subproduct' ? catalogParentProductId : undefined,
      inventoryOnly: true,
      supplierIds: [],
      history: []
    };
    const newDb = normalizeDatabase({ ...db, products: [...db.products, item] });
    saveDatabase(newDb);
    setDb(newDb);
    setCatalogItemName('');
    setCatalogItemType('product');
    setCatalogParentProductId('');
    setCatalogItemCategory(DEFAULT_CATEGORIES[0]);
    setCatalogItemUnit('UN');
    toast.success(`${item.itemType === 'subproduct' ? 'Subproduto' : 'Produto'} "${item.name}" cadastrado.`);
  };

  const handleImportInventoryCatalog = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    event.target.value = '';
    try {
      const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array' });
      const rows = workbook.SheetNames.flatMap((sheetName) =>
        XLSX.utils.sheet_to_json<Record<string, unknown>>(workbook.Sheets[sheetName], { defval: '' })
      );
      if (rows.length === 0) throw new Error('A planilha não possui linhas de dados.');

      const aliases: Record<string, string[]> = {
        name: ['nome', 'produto', 'subproduto', 'item', 'name', 'nomeproduto'],
        type: ['tipo', 'tipoitem', 'tipodeitem', 'natureza'],
        parent: ['produtopai', 'produtoorigem', 'origem', 'parentproduct', 'parentproductname'],
        category: ['categoria', 'setor', 'category'],
        unit: ['unidade', 'unidadedemedida', 'unit']
      };
      const readCell = (row: Record<string, unknown>, keys: string[]) => {
        const entry = Object.entries(row).find(([key]) => keys.includes(normalizeSupplierImportKey(key)));
        return String(entry?.[1] ?? '').trim();
      };
      const normalizeItemType = (value: string): ProductItemType => {
        const normalized = normalizeSupplierImportKey(value);
        return normalized.includes('sub') || normalized.includes('semi') ? 'subproduct' : 'product';
      };
      const unitValues = new Set(PRODUCT_UNIT_OPTIONS);
      const existingByName = new Map(db.products.map((product) => [product.name.trim().toLocaleLowerCase(), product]));
      const planned: Array<{ row: Record<string, unknown>; name: string; itemType: ProductItemType; parentToken: string; category: string; unit: UnitOfMeasure }> = [];
      rows.forEach((row) => {
        const name = readCell(row, aliases.name);
        if (!name) return;
        const rawUnit = readCell(row, aliases.unit).toUpperCase() as UnitOfMeasure;
        planned.push({
          row,
          name,
          itemType: normalizeItemType(readCell(row, aliases.type)),
          parentToken: readCell(row, aliases.parent),
          category: readCell(row, aliases.category) || 'Geral',
          unit: unitValues.has(rawUnit) ? rawUnit : 'UN'
        });
      });
      if (planned.length === 0) throw new Error('Não encontrei uma coluna de nome/produto preenchida.');

      const incomingByName = new Map<string, string>();
      planned.forEach((entry) => incomingByName.set(entry.name.toLocaleLowerCase(), `prod_inventory_import_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`));
      const imported: Product[] = [];
      let updated = 0;
      let skipped = 0;
      planned.forEach((entry) => {
        const key = entry.name.toLocaleLowerCase();
        const existing = existingByName.get(key);
        const parentToken = entry.parentToken.toLocaleLowerCase();
        const parentProductId = entry.itemType === 'subproduct'
          ? (existingByName.get(parentToken)?.id || incomingByName.get(parentToken))
          : undefined;
        if (entry.itemType === 'subproduct' && entry.parentToken && !parentProductId) {
          skipped += 1;
          return;
        }
        if (existing && (existing.itemType || 'product') === entry.itemType) {
          imported.push({
            ...existing,
            category: entry.category,
            unit: entry.unit,
            inventoryOnly: existing.inventoryOnly === true,
            parentProductId: parentProductId || existing.parentProductId
          });
          updated += 1;
          return;
        }
        imported.push({
          id: incomingByName.get(key)!,
          name: entry.name,
          category: entry.category,
          unit: entry.unit,
          itemType: entry.itemType,
          parentProductId,
          inventoryOnly: true,
          supplierIds: [],
          history: []
        });
      });
      if (imported.length === 0) throw new Error('Nenhum item válido foi encontrado para importar.');
      const importedIds = new Set(imported.map((product) => product.id));
      const newDb = normalizeDatabase({
        ...db,
        products: [...db.products.filter((product) => !importedIds.has(product.id)), ...imported]
      });
      saveDatabase(newDb);
      setDb(newDb);
      toast.success(`${imported.length} item(ns) processado(s): ${updated} atualizado(s)${skipped ? ` e ${skipped} ignorado(s) por produto-pai não encontrado` : ''}.`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Não foi possível importar a planilha.');
    }
  };

  const handleInventoryCount = () => {
    try {
      const result = recordInventoryCount(db, {
        productId: countProductId,
        countedQuantity: parseBrazilianNumber(countQuantity) ?? Number.NaN,
        countedDate: countDate,
        notes: countNotes,
        countedBy: user?.id,
        countedByName: currentBuyerName
      });
      saveDatabase(result.db);
      setDb(result.db);
      setIsCountModalOpen(false);
      setCountProductId('');
      setCountQuantity('');
      setCountNotes('');
      toast.success(result.movement ? 'Inventário registrado e ajuste lançado no estoque.' : 'Inventário registrado. O saldo já estava correto.');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Não foi possível registrar o inventário.');
    }
  };

  const handleDeletePurchase = () => {
    if (!deletePurchaseTarget) return;
    const result = deletePurchaseOrder(db, deletePurchaseTarget.id);
    if (result.blockedByCancellation) {
      setDeletePurchaseTarget(null);
      toast.error('Pedidos cancelados são mantidos para auditoria e não podem ser excluídos.');
      return;
    }
    if (result.blockedByReceipt) {
      setDeletePurchaseTarget(null);
      toast.error('Este pedido já tem recebimento confirmado e não pode ser excluído. Ajuste o estoque por inventário ou baixa manual.');
      return;
    }
    const deletedOrder = result.purchaseOrder;
    const newDb = deletedOrder
      ? restoreTakeatNfeAfterRegularizationDelete(result.db, deletedOrder)
      : result.db;
    saveDatabase(newDb);
    setDb(newDb);
    void deletePurchaseOrderFromSupabase(result.purchaseOrder?.id || deletePurchaseTarget.id).catch((error) => {
      console.error('[Supabase] Não foi possível excluir o pedido remoto:', error);
      toast.error('O pedido foi removido localmente, mas não foi possível removê-lo do Supabase. Tente novamente.');
    });
    if (result.purchaseOrder?.source !== 'manual' && result.purchaseOrder?.source !== 'regularization' && result.purchaseOrder?.orderDate === currentOrder.date) {
      const currentIds = new Set(currentOrder.items.map((item) => item.productId));
      const productsAfterDelete = new Map(newDb.products.map((product) => [product.id, product]));
      const restoredItems: WeeklyOrderSelectionItem[] = result.purchaseOrder.items
        .filter((item) => !currentIds.has(item.productId))
        .map((item) => ({
          productId: item.productId,
          productName: item.productName,
          category: productsAfterDelete.get(item.productId)?.category || 'Geral',
          unit: item.unit,
          selected: true,
          requestedQuantity: item.quantityRequested,
          desiredQuantity: item.quantityBought,
          lastPurchasedQuantity: productsAfterDelete.get(item.productId) ? getLastPurchase(productsAfterDelete.get(item.productId)!)?.quantityBought : undefined,
          currentPrice: item.pricePaid,
          supplierId: item.supplierId,
          requesterId: item.requesterId,
          requesterName: item.requesterName,
          buyerId: item.buyerId,
          buyerName: item.buyerName,
          notes: item.notes
        }));
      if (restoredItems.length > 0) {
        setCurrentOrder((previous) => ({ ...previous, items: [...previous.items, ...restoredItems] }));
        toast.info('Os itens da compra semanal voltaram para a lista de pendências.');
      }
    }
    setDeletePurchaseTarget(null);
    toast.success(deletedOrder?.source === 'regularization'
      ? 'Pedido de regularização excluído; a NF-e voltou para Aguardando Conciliação.'
      : 'Compra excluída e históricos gerados por ela revertidos.');
  };

  const handleOpenCancelPurchase = (order: PurchaseOrderRecord) => {
    const status = receiptStatusByOrderId.get(order.id) || order.receiptStatus;
    if (order.orderStatus === 'cancelled') {
      toast.info('Este pedido já está cancelado.');
      return;
    }
    if (status === 'partially_received' || status === 'received' || (db.purchaseReceipts || []).some((receipt) => receipt.purchaseOrderId === order.id)) {
      toast.error('Pedidos com recebimento parcial ou total não podem ser cancelados. Ajuste o estoque por baixa ou inventário.');
      return;
    }
    setCancelPurchaseTarget(order);
    setCancellationReason('');
  };

  const handleCancelPurchase = async () => {
    if (!cancelPurchaseTarget || isCancellingPurchase) return;
    const reason = cancellationReason.trim();
    if (!reason) {
      toast.warning('Informe obrigatoriamente o motivo do cancelamento.');
      return;
    }
    setIsCancellingPurchase(true);
    try {
      const result = cancelPurchaseOrder(db, cancelPurchaseTarget.id, {
        reason,
        cancelledBy: user?.id,
        cancelledByName: currentBuyerName
      });
      if (result.blockedByReceipt) {
        toast.error('Este pedido já possui recebimento e não pode ser cancelado.');
        return;
      }
      if (result.alreadyCancelled) {
        toast.info('Este pedido já estava cancelado.');
        return;
      }
      if (!result.purchaseOrder) {
        toast.error('Não foi possível localizar este pedido para cancelamento.');
        return;
      }

      const cancelledOrder = result.purchaseOrder;
      const newDb = result.db;
      const productsAfterCancel = new Map(newDb.products.map((product) => [product.id, product]));
      const restoredItems: WeeklyOrderSelectionItem[] = cancelledOrder.items.map((item) => ({
        productId: item.productId,
        productName: item.productName,
        category: productsAfterCancel.get(item.productId)?.category || 'Geral',
        unit: item.unit,
        selected: true,
        requestedQuantity: item.quantityRequested,
        desiredQuantity: item.quantityBought,
        lastPurchasedQuantity: productsAfterCancel.get(item.productId)
          ? getLastPurchase(productsAfterCancel.get(item.productId)!)?.quantityBought
          : undefined,
        currentPrice: item.pricePaid,
        supplierId: item.supplierId,
        requesterId: item.requesterId,
        requesterName: item.requesterName,
        buyerId: item.buyerId,
        buyerName: item.buyerName,
        notes: item.notes
      }));

      saveDatabase(newDb);
      setDb(newDb);
      if (cancelledOrder.source !== 'manual') {
        setCurrentOrder((previous) => {
          const existingItems = previous.date === cancelledOrder.orderDate ? previous.items : [];
          const existingKeys = new Set(existingItems.map((item) => `${item.productId}:${item.supplierId}`));
          return {
            date: cancelledOrder.orderDate,
            items: [...existingItems, ...restoredItems.filter((item) => !existingKeys.has(`${item.productId}:${item.supplierId}`))]
          };
        });
      }
      setCancelPurchaseTarget(null);
      setCancellationReason('');
      try {
        await cancelPurchaseOrderInSupabase(cancelledOrder.id, {
          reason,
          cancelledBy: user?.id,
          cancelledByName: currentBuyerName
        });
        toast.success('Pedido cancelado. O motivo foi registrado e os itens voltaram para as pendências.');
      } catch (error) {
        console.error('[Supabase] Não foi possível persistir o cancelamento:', error);
        toast.error('Pedido cancelado localmente, mas não foi possível persistir no Supabase. Verifique a migração de cancelamento.');
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Não foi possível cancelar o pedido.');
    } finally {
      setIsCancellingPurchase(false);
    }
  };

  const handleReopenPurchase = () => {
    if (!reopenPurchaseTarget) return;

    const result = deletePurchaseOrder(db, reopenPurchaseTarget.id);
    if (result.blockedByCancellation) {
      setReopenPurchaseTarget(null);
      toast.error('Pedidos cancelados são mantidos para auditoria e não podem ser reabertos por esta ação.');
      return;
    }
    if (result.blockedByReceipt) {
      setReopenPurchaseTarget(null);
      toast.error('Este pedido já tem recebimento confirmado e não pode ser reaberto. Ajuste o estoque por inventário ou baixa manual.');
      return;
    }
    if (!result.purchaseOrder) {
      toast.error('Não foi possível localizar este pedido para reabertura.');
      setReopenPurchaseTarget(null);
      return;
    }

    const reopenedOrder = result.purchaseOrder;
    const newDb = result.db;
    const productsAfterReopen = new Map(newDb.products.map((product) => [product.id, product]));
    const reopenedItems: WeeklyOrderSelectionItem[] = reopenedOrder.items.map((item) => ({
      productId: item.productId,
      productName: item.productName,
      category: productsAfterReopen.get(item.productId)?.category || 'Geral',
      unit: item.unit,
      selected: true,
      requestedQuantity: item.quantityRequested,
      desiredQuantity: item.quantityBought,
      lastPurchasedQuantity: productsAfterReopen.get(item.productId)
        ? getLastPurchase(productsAfterReopen.get(item.productId)!)?.quantityBought
        : undefined,
      currentPrice: item.pricePaid,
      supplierId: item.supplierId,
      requesterId: item.requesterId,
      requesterName: item.requesterName,
      buyerId: item.buyerId,
      buyerName: item.buyerName,
      notes: item.notes
    }));

    saveDatabase(newDb);
    setDb(newDb);
    void deletePurchaseOrderFromSupabase(reopenedOrder.id).catch((error) => {
      console.error('[Supabase] Não foi possível remover o pedido reaberto do cloud:', error);
      toast.error('O pedido foi reaberto localmente, mas não foi possível removê-lo do Supabase. Tente novamente.');
    });

    if (reopenedOrder.source === 'manual') {
      setManualPurchaseDate(reopenedOrder.orderDate);
      setManualPurchaseSupplierId(reopenedOrder.supplierId || reopenedItems[0]?.supplierId || '');
      setManualPurchaseProductSearch('');
      setManualPurchaseProductId('');
      setManualPurchaseQuantity('1');
      setManualPurchasePrice('');
      setManualPurchaseNotes('');
      setManualPurchaseItems(reopenedItems);
      setIsManualPurchaseModalOpen(true);
      toast.info('Compra manual reaberta para edição. Ajuste os itens e feche novamente quando estiver pronta.');
    } else {
      if (currentOrder.items.length > 0 && currentOrder.date !== reopenedOrder.orderDate) {
        toast.warning(`A lista ativa de ${currentOrder.date} foi substituída pela lista reaberta de ${reopenedOrder.orderDate}.`);
      }
      setCurrentOrder((previous) => {
        const existingItems = previous.date === reopenedOrder.orderDate ? previous.items : [];
        const existingKeys = new Set(existingItems.map((item) => `${item.productId}:${item.supplierId}`));
        return {
          date: reopenedOrder.orderDate,
          items: [...existingItems, ...reopenedItems.filter((item) => !existingKeys.has(`${item.productId}:${item.supplierId}`))]
        };
      });
      toast.info('Pedido da semana reaberto para edição. Ajuste os itens e feche novamente quando estiver pronto.');
    }

    setReopenPurchaseTarget(null);
  };

  const handleCancelPurchaseConfirmation = () => {
    const source = purchaseConfirmation?.source;
    setPurchaseConfirmation(null);
    if (source === 'manual') setIsManualPurchaseModalOpen(true);
  };

  const todayDateFormatted = useMemo(() => formatTodayBrazilianDate(), []);

  const handleCopyPendingWeeklyList = async () => {
    if (pendingWeeklyItems.length === 0) return;
    await navigator.clipboard.writeText(buildPendingWeeklyListText(pendingWeeklyItems, todayDateFormatted));
    toast.success('Lista de pendências copiada.');
  };

  const handleDownloadPendingWeeklyList = () => {
    if (pendingWeeklyItems.length === 0) return;
    const blob = new Blob([buildPendingWeeklyListText(pendingWeeklyItems, todayDateFormatted)], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `pendencias_compras_${todayDateFormatted.replace(/\//g, '-')}.txt`;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast.success('Lista de pendências baixada.');
  };

  const handlePrintPendingWeeklyList = () => {
    if (pendingWeeklyItems.length === 0) {
      toast.warning('Nenhuma pendência na lista para imprimir.');
      return;
    }
    const printWindow = window.open('', '_blank', 'width=850,height=750');
    if (!printWindow) {
      toast.error('Não foi possível abrir a janela de impressão. Permita pop-ups no navegador.');
      return;
    }

    const rowsHtml = pendingWeeklyItems.map((item) => {
      const quantityText = item.desiredQuantity ? `${item.desiredQuantity} ${item.unit}` : '—';
      const requestedDate = item.requestedAt ? new Date(item.requestedAt).toLocaleDateString('pt-BR') : 'não informada';
      return `
        <tr>
          <td class="product-cell">${escapeHtml(item.productName)}</td>
          <td class="category-cell">${escapeHtml(item.category || 'Geral')}</td>
          <td class="quantity-cell">${escapeHtml(quantityText)}</td>
          <td class="date-cell">${escapeHtml(requestedDate)}</td>
        </tr>
      `;
    }).join('');

    printWindow.document.write(`
      <!DOCTYPE html>
      <html lang="pt-BR">
      <head>
        <meta charset="utf-8">
        <title>Pendências de Compra - ${todayDateFormatted}</title>
        <style>
          @page {
            size: A4;
            margin: 15mm;
          }
          * {
            box-sizing: border-box;
          }
          body {
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
            color: #0f172a;
            margin: 0;
            padding: 12px;
            font-size: 12px;
          }
          .header {
            display: flex;
            align-items: center;
            justify-content: space-between;
            border-bottom: 2px solid #0f172a;
            padding-bottom: 12px;
            margin-bottom: 16px;
          }
          .brand-title {
            font-size: 18px;
            font-weight: 800;
            color: #0f172a;
            margin: 0 0 4px 0;
          }
          .report-title {
            font-size: 15px;
            font-weight: 700;
            color: #1e40af;
            margin: 0;
          }
          .meta-info {
            text-align: right;
            font-size: 11px;
            color: #475569;
          }
          table {
            width: 100%;
            border-collapse: collapse;
            margin-top: 10px;
          }
          th {
            background-color: #f1f5f9;
            color: #334155;
            font-size: 10px;
            font-weight: 700;
            text-transform: uppercase;
            letter-spacing: 0.05em;
            padding: 8px 12px;
            border-top: 1px solid #cbd5e1;
            border-bottom: 2px solid #94a3b8;
            text-align: left;
          }
          th.quantity-header {
            text-align: right;
          }
          th.date-header {
            text-align: right;
          }
          td {
            padding: 8px 12px;
            border-bottom: 1px solid #e2e8f0;
            font-size: 11.5px;
          }
          tr:nth-child(even) td {
            background-color: #f8fafc;
          }
          .product-cell {
            font-weight: 600;
            color: #0f172a;
            width: 50%;
          }
          .category-cell {
            color: #475569;
            width: 30%;
          }
          .quantity-cell {
            font-weight: 700;
            text-align: right;
            color: #0f172a;
            width: 20%;
          }
          .date-cell {
            text-align: right;
            color: #475569;
            width: 20%;
          }
          .footer {
            margin-top: 24px;
            padding-top: 10px;
            border-top: 1px solid #e2e8f0;
            display: flex;
            justify-content: space-between;
            font-size: 10px;
            color: #64748b;
          }
          @media print {
            body { padding: 0; }
            tr { page-break-inside: avoid; }
          }
        </style>
      </head>
      <body>
        <div class="header">
          <div>
            <h1 class="brand-title">Gestor de Compras Kantine</h1>
            <h2 class="report-title">Pendências de Compra - ${todayDateFormatted}</h2>
          </div>
          <div class="meta-info">
            <div>Data do relatório: <strong>${todayDateFormatted}</strong></div>
            <div>Total: <strong>${pendingWeeklyItems.length} item(ns)</strong></div>
          </div>
        </div>

        <table>
          <thead>
            <tr>
              <th>Produto</th>
              <th>Categoria</th>
              <th class="quantity-header">Quantidade</th>
              <th class="date-header">Solicitado em</th>
            </tr>
          </thead>
          <tbody>
            ${rowsHtml}
          </tbody>
        </table>

        <div class="footer">
          <span>Gestor de Compras Kantine • Relatório de Pendências</span>
          <span>Ordenado por categoria • Itens da lista dinâmica</span>
        </div>

        <script>
          window.onload = function() {
            window.focus();
            window.print();
          };
        </script>
      </body>
      </html>
    `);
    printWindow.document.close();
  };

  // Tela mestre: um fornecedor selecionado enxerga todas as pendências para
  // as quais está vinculado, mesmo que a linha ainda não tenha fornecedor
  // escolhido. A edição da linha atribui o item ao fornecedor ativo.
  const masterSupplierItems = useMemo(() => {
    if (!masterSupplierId) return [];
    return sortPendingWeeklyItems(currentOrder.items.filter((item) => {
      if (item.selected === false) return false;
      const linkedSupplierIds = getSupplierIdsForProduct(db, item.productId);
      return item.supplierId === masterSupplierId || linkedSupplierIds.includes(masterSupplierId);
    }));
  }, [currentOrder.items, db, masterSupplierId]);

  const quoteEditorRequest = useMemo(
    () => quoteEditorRequestId
      ? db.quoteRequests.find((request) => request.id === quoteEditorRequestId && !isQuoteConverted(request))
      : undefined,
    [db.quoteRequests, quoteEditorRequestId]
  );

  const activeQuoteRequests = useMemo(
    () => [...db.quoteRequests]
      .filter((request) => !isQuoteConverted(request))
      .sort((left, right) => (right.sentAt || right.createdAt).localeCompare(left.sentAt || left.createdAt)),
    [db.quoteRequests]
  );

  const convertedQuoteRequests = useMemo(
    () => [...db.quoteRequests]
      .filter(isQuoteConverted)
      .sort((left, right) => (right.sentAt || right.createdAt).localeCompare(left.sentAt || left.createdAt)),
    [db.quoteRequests]
  );

  const quoteStatusByProduct = useMemo(() => {
    const statuses = new Map<string, { label: 'Em cotação' | 'Retorno recebido'; requestId: string; supplierName: string }>();
    const requests = [...db.quoteRequests]
      .filter((request) => !isQuoteConverted(request))
      .sort((left, right) => (right.sentAt || right.createdAt).localeCompare(left.sentAt || left.createdAt));
    requests.forEach((request) => {
      const label = request.response || request.status === 'responded' ? 'Retorno recebido' : 'Em cotação';
      request.items.forEach((item) => {
        const current = statuses.get(item.productId);
        if (!current || (current.label === 'Em cotação' && label === 'Retorno recebido')) {
          statuses.set(item.productId, {
            label,
            requestId: request.id,
            supplierName: supplierMap.get(request.supplierId)?.name || 'Fornecedor'
          });
        }
      });
    });
    return statuses;
  }, [db.quoteRequests, supplierMap]);

  const pendingWeeklyItems = useMemo(
    () => sortPendingWeeklyItems(currentOrder.items),
    [currentOrder.items]
  );

  const manualPurchaseProductOptions = useMemo(() => {
    const query = manualPurchaseProductSearch.trim().toLowerCase();
    const purchasableProducts = db.products.filter((product) => !product.inventoryOnly);
    if (!query) return purchasableProducts.slice(0, 80);
    return purchasableProducts.filter((product) =>
      `${product.name} ${product.category}`.toLowerCase().includes(query)
    ).slice(0, 80);
  }, [db.products, manualPurchaseProductSearch]);

  const weeklyItemProductOptions = useMemo(() => {
    const query = weeklyItemProductSearch.trim().toLowerCase();
    const alreadyAdded = new Set(currentOrder.items.map((item) => item.productId));
    const products = db.products.filter((product) => !product.inventoryOnly && !alreadyAdded.has(product.id));
    if (!query) return products.slice(0, 80);
    return products.filter((product) =>
      `${product.name} ${product.category}`.toLowerCase().includes(query)
    ).slice(0, 80);
  }, [currentOrder.items, db.products, weeklyItemProductSearch]);

  const upsertQuoteRequest = async (supplier: Supplier, items: WeeklyOrderSelectionItem[], message: string): Promise<QuoteRequestRecord | null> => {
    if (supplier.id === 'sem_fornecedor') {
      toast.warning('Atribua um fornecedor antes de enviar a cotação.');
      return null;
    }

    const quoteItems = buildQuoteRequestItems(items);
    if (quoteItems.length === 0) {
      toast.warning('Selecione ao menos um item para gerar a cotação.');
      return null;
    }
    const itemKey = quoteItems.map((item) => `${item.productId}:${item.quantity}`).sort().join('|');
    const existing = db.quoteRequests.find((request) =>
      request.supplierId === supplier.id &&
      request.orderDate === operationDate &&
      ['sent', 'awaiting_response'].includes(request.status) &&
      request.items.map((item) => `${item.productId}:${item.quantity}`).sort().join('|') === itemKey
    );
    let refreshedDb: AppDatabase;
    let quoteRequest: QuoteRequestRecord;
    if (existing) {
      refreshedDb = updateQuoteRequestMessage(
        updateQuoteRequestItems(db, existing.id, quoteItems),
        existing.id,
        message
      );
      quoteRequest = refreshedDb.quoteRequests.find((request) => request.id === existing.id) || existing;
    } else {
      const created = createQuoteRequest(db, {
        supplierId: supplier.id,
        orderDate: operationDate,
        message,
        items: quoteItems
      });
      refreshedDb = created.db;
      quoteRequest = created.quoteRequest;
    }

    if (isCloudAuth) {
      setIsSavingQuote(true);
      try {
        await saveQuoteRequestToSupabase(quoteRequest, user?.id, db.products);
      } catch (error) {
        console.error('[Supabase] Falha ao salvar a cotação:', error);
        const detail = error instanceof Error ? error.message : String(error);
        toast.error(`A cotação não foi salva no Supabase. ${detail}`);
        return null;
      } finally {
        setIsSavingQuote(false);
      }
    }
    saveDatabase(refreshedDb);
    setDb(refreshedDb);
    return quoteRequest;
  };

  // Copiar mensagem para fornecedor
  const handleRemoveCurrentOrderItem = (item: WeeklyOrderSelectionItem) => {
    if (!confirm(`Remover "${item.productName}" desta lista de compra?`)) return;
    setCurrentOrder((previous) => ({
      ...previous,
      items: previous.items.filter((current) => current.productId !== item.productId)
    }));
    toast.info(`"${item.productName}" removido da lista dinâmica.`);
  };

  const openQuoteResponseModal = (quoteRequestId: string) => {
    const request = db.quoteRequests.find((quote) => quote.id === quoteRequestId);
    if (!request) return;
    setActiveQuoteRequestId(quoteRequestId);
    setQuoteRawText(request.response?.rawText || '');
    setQuoteDraftLines(request.response?.lines || request.items.map((item, index) => ({
      id: `${quoteRequestId}_line_${index}`,
      productId: item.productId,
      productName: item.productName,
      unit: item.unit,
      requestedQuantity: item.quantity,
      quoted: false,
      matchStatus: 'matched',
      confidence: 1
    })));
    setQuoteSource(request.response?.source || 'text');
    setQuoteResponseFileName(request.response?.sourceFileName || '');
    setQuotePaymentCondition(request.response?.paymentCondition || '');
    setQuotePaymentMethod(request.response?.paymentMethod || '');
    setQuoteDeliveryDeadline(request.response?.deliveryDeadline || '');
    setQuoteResponseNotes(request.response?.notes || '');
    setIsQuoteResponseModalOpen(true);
  };

  const recognizeQuoteResponse = (rawText: string, source: QuoteResponseSource) => {
    const request = db.quoteRequests.find((quote) => quote.id === activeQuoteRequestId);
    if (!request) return;
    setQuoteRawText(rawText);
    setQuoteSource(source);
    const parsed = parseSupplierQuoteText(rawText, request.items, db.products, source);
    setQuoteDraftLines(parsed.lines);
    if (parsed.paymentCondition) setQuotePaymentCondition(parsed.paymentCondition);
    if (parsed.paymentMethod) setQuotePaymentMethod(parsed.paymentMethod);
    if (parsed.deliveryDeadline) setQuoteDeliveryDeadline(parsed.deliveryDeadline);
    if (parsed.notes) setQuoteResponseNotes(parsed.notes);
  };

  const readQuotePdf = async (file: File): Promise<string> => {
    const pdfjsLib = await import('pdfjs-dist');
    const pdf = await pdfjsLib.getDocument({ data: await file.arrayBuffer() }).promise;
    const pages: string[] = [];
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      pages.push((content.items as Array<{ str?: string }>).map((item) => item.str || '').join(' '));
    }
    return pages.join('\n');
  };

  const readQuoteFile = async (file: File): Promise<{ text: string; source: QuoteResponseSource }> => {
    const lowerName = file.name.toLowerCase();
    if (lowerName.endsWith('.xlsx') || lowerName.endsWith('.xls')) {
      const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array' });
      const text = workbook.SheetNames.map((sheetName) => {
        const sheet = workbook.Sheets[sheetName];
        return XLSX.utils.sheet_to_csv(sheet, { FS: ' | ', RS: '\n' });
      }).join('\n');
      return { text, source: 'xlsx' };
    }
    if (lowerName.endsWith('.pdf')) return { text: await readQuotePdf(file), source: 'pdf' };
    if (/\.(png|jpe?g|webp|heic|bmp)$/i.test(lowerName)) {
      const { createWorker } = await import('tesseract.js');
      const worker = await createWorker('por');
      try {
        const result = await worker.recognize(file);
        return { text: result.data.text, source: 'image-ocr' };
      } finally {
        await worker.terminate();
      }
    }
    const text = await file.text();
    if (lowerName.endsWith('.json')) {
      try {
        const parsed = JSON.parse(text) as Record<string, unknown>;
        const rawLines = Array.isArray(parsed.lines) ? parsed.lines : Array.isArray(parsed.items) ? parsed.items : [];
        if (rawLines.length > 0) {
          const structuredText = rawLines.map((item) => {
            const row = item as Record<string, unknown>;
            return [
              row.productName || row.name || '',
              row.quotedQuantity || row.quantity || row.quantityBought || '',
              row.unit || '',
              row.unitPrice || row.price || row.pricePaid || '',
              row.totalPrice || row.total || ''
            ].join(' | ');
          }).join('\n');
          return {
            text: [structuredText, parsed.paymentCondition ? `Condição: ${parsed.paymentCondition}` : '', parsed.paymentMethod ? `Forma de pagamento: ${parsed.paymentMethod}` : '', parsed.deliveryDeadline ? `Entrega: ${parsed.deliveryDeadline}` : ''].filter(Boolean).join('\n'),
            source: 'json'
          };
        }
      } catch {
        // O reconhecimento textual abaixo também aceita JSON não estruturado.
      }
    }
    const source: QuoteResponseSource = lowerName.endsWith('.csv') ? 'csv' : lowerName.endsWith('.json') ? 'json' : 'text';
    return { text, source };
  };

  const handleQuoteResponseFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file || !activeQuoteRequestId) return;
    event.target.value = '';
    setQuoteResponseFileName(file.name);
    setIsRecognizingQuote(true);
    try {
      const result = await readQuoteFile(file);
      recognizeQuoteResponse(result.text, result.source);
      toast.success(`Retorno carregado de ${file.name}. Revise os itens antes de salvar.`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Não foi possível ler o retorno enviado.');
    } finally {
      setIsRecognizingQuote(false);
    }
  };

  const handleRecognizeQuoteText = () => {
    if (!quoteRawText.trim()) {
      toast.warning('Digite ou cole o retorno do fornecedor antes de reconhecer.');
      return;
    }
    recognizeQuoteResponse(quoteRawText, quoteSource === 'image-ocr' ? 'text' : quoteSource);
    toast.success('Retorno reconhecido. Confira os campos sinalizados antes de salvar.');
  };

  const updateQuoteDraftLine = (lineId: string, patch: Partial<QuoteResponseLine>) => {
    setQuoteDraftLines((lines) => lines.map((line) => line.id === lineId ? { ...line, ...patch } : line));
  };

  const saveQuoteResponseDraft = () => {
    const request = db.quoteRequests.find((quote) => quote.id === activeQuoteRequestId);
    if (!request) return;
    const response: QuoteResponseRecord = {
      id: request.response?.id || `quote_response_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      receivedAt: new Date().toISOString(),
      source: quoteSource,
      sourceFileName: quoteResponseFileName || undefined,
      rawText: quoteRawText,
      paymentCondition: quotePaymentCondition.trim() || undefined,
      paymentMethod: quotePaymentMethod.trim() || undefined,
      deliveryDeadline: quoteDeliveryDeadline.trim() || undefined,
      notes: quoteResponseNotes.trim() || undefined,
      lines: quoteDraftLines
    };
    const newDb = saveQuoteResponse(db, request.id, response);
    saveDatabase(newDb);
    setDb(newDb);
    setIsQuoteResponseModalOpen(false);
    toast.success(`Retorno de ${supplierMap.get(request.supplierId)?.name || 'fornecedor'} salvo para conferência.`);
  };

  const handleDeleteQuoteRequest = async (request: QuoteRequestRecord) => {
    const supplierName = supplierMap.get(request.supplierId)?.name || 'este fornecedor';
    const responseWarning = request.response ? ' O retorno recebido e suas linhas também serão excluídos.' : '';
    if (!confirm(`Excluir a cotação para ${supplierName}?${responseWarning}`)) return;
    try {
      if (isCloudAuth) await deleteQuoteRequestFromSupabase(request.id);
    } catch (error) {
      console.error('[Supabase] Falha ao excluir a cotação:', error);
      toast.error('Não foi possível excluir a cotação do Supabase. Nenhum dado local foi removido.');
      return;
    }
    const newDb = deleteQuoteRequest(db, request.id);
    saveDatabase(newDb);
    setDb(newDb);
    if (quoteEditorRequestId === request.id) {
      setQuoteEditorRequestId(null);
      try {
        sessionStorage.removeItem(ACTIVE_QUOTE_EDITOR_STORAGE_KEY);
      } catch {
        // A exclusão local já foi concluída mesmo sem sessionStorage.
      }
    }
    toast.info(`Cotação para ${supplierName} excluída.`);
  };

  const handleUseQuoteForOrder = (request: QuoteRequestRecord, line: QuoteResponseLine) => {
    if (!line.productId || line.unitPrice === undefined) return;
    setCurrentOrder((previous) => ({
      ...previous,
      items: previous.items.map((item) => item.productId === line.productId
        ? {
            ...item,
            supplierId: request.supplierId,
            currentPrice: line.unitPrice,
            desiredQuantity: line.quotedQuantity ?? item.desiredQuantity
          }
        : item)
    }));
    const newDb = {
      ...db,
      selectedQuoteLines: { ...db.selectedQuoteLines, [line.productId]: line.id }
    };
    saveDatabase(newDb);
    setDb(newDb);
    toast.success(`${line.productName}: proposta selecionada para o pedido.`);
  };

  // Registrar sugestão de produto; a aprovação definitiva ocorre no computador de compras.
  const handleCreateProduct = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newProductName.trim()) {
      toast.error('Informe o nome do produto.');
      return;
    }

    if (newProductSupplierIds.length === 0) {
      toast.error('Escolha ao menos um fornecedor que possa cotar este produto.');
      return;
    }

    const suggestion: PendingProductSuggestion = {
      id: `suggestion_${Date.now()}`,
      name: newProductName.trim(),
      category: newProductCategory,
      unit: newProductUnit,
      supplierIds: newProductSupplierIds,
      createdAt: new Date().toISOString(),
      submittedBy: 'buyer'
    };

    const newDb: AppDatabase = {
      ...db,
      pendingProductSuggestions: [suggestion, ...db.pendingProductSuggestions]
    };

    saveDatabase(newDb);
    setDb(newDb);
    setNewProductName('');
    setNewProductSupplierIds([]);
    setIsProductModalOpen(false);
    toast.success(`Sugestão de "${suggestion.name}" enviada para aprovação!`);
  };

  // Excluir produto
  const handleDeleteProduct = (productId: string) => {
    if (!confirm('Deseja realmente remover este produto e seu histórico?')) return;
    const newDb: AppDatabase = {
      ...db,
      products: db.products.filter((p) => p.id !== productId),
      supplierProductLinks: db.supplierProductLinks.filter((link) => link.productId !== productId),
      quoteHistory: db.quoteHistory.filter((quote) => quote.productId !== productId)
    };
    saveDatabase(newDb);
    setDb(newDb);
    toast.info('Produto removido.');
  };

  const openSupplierModal = (supplier?: Supplier) => {
    setEditingSupplierId(supplier?.id || null);
    setNewSupplierName(supplier?.name || '');
    setNewSupplierTaxDocument(supplier?.taxDocument || '');
    setNewSupplierContact(supplier?.contactName || '');
    setNewSupplierEmail(supplier?.email || '');
    setNewSupplierPhone(supplier?.phone || '');
    setNewSupplierPaymentCondition(supplier?.paymentCondition || '');
    setNewSupplierPaymentMethod(supplier?.paymentMethod || '');
    setNewSupplierDeliveryDeadline(supplier?.deliveryDeadline || '');
    setIsSupplierModalOpen(true);
  };

  const beginSupplierInlineEdit = (supplier: Supplier, field: SupplierEditableField) => {
    setInlineSupplierEdit({
      supplierId: supplier.id,
      field,
      value: supplier[field] || ''
    });
  };

  const cancelSupplierInlineEdit = () => {
    setInlineSupplierEdit(null);
  };

  const saveSupplierInlineEdit = () => {
    if (!inlineSupplierEdit) return;

    const currentSupplier = db.suppliers.find((supplier) => supplier.id === inlineSupplierEdit.supplierId);
    if (!currentSupplier) {
      setInlineSupplierEdit(null);
      return;
    }

    const value = inlineSupplierEdit.value.trim();
    if (inlineSupplierEdit.field === 'name' && !value) {
      toast.error('O nome do fornecedor não pode ficar vazio.');
      setInlineSupplierEdit(null);
      return;
    }

    const updatedSupplier = {
      ...currentSupplier,
      [inlineSupplierEdit.field]: value || undefined
    } as Supplier;

    const newDb: AppDatabase = {
      ...db,
      suppliers: db.suppliers.map((supplier) =>
        supplier.id === updatedSupplier.id ? updatedSupplier : supplier
      )
    };

    saveDatabase(newDb);
    setDb(newDb);
    setInlineSupplierEdit(null);
    toast.success(`Fornecedor "${updatedSupplier.name}" atualizado.`);
  };

  const handleSupplierInlineKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      saveSupplierInlineEdit();
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      cancelSupplierInlineEdit();
    }
  };

  const renderSupplierEditableCell = (
    supplier: Supplier,
    field: SupplierEditableField,
    className = ''
  ) => {
    const isEditing = inlineSupplierEdit?.supplierId === supplier.id && inlineSupplierEdit.field === field;
    const displayValue = supplier[field] || '';

    return (
      <td
        className={`px-3 py-3 text-slate-700 ${className}`}
        onDoubleClick={() => {
          if (!isEditing) beginSupplierInlineEdit(supplier, field);
        }}
        title={isEditing ? undefined : 'Duplo clique para editar'}
      >
        {isEditing ? (
          <Input
            autoFocus
            type={field === 'email' ? 'email' : 'text'}
            value={inlineSupplierEdit.value}
            onChange={(event) => setInlineSupplierEdit((current) => current ? {
              ...current,
              value: event.target.value
            } : current)}
            onBlur={saveSupplierInlineEdit}
            onKeyDown={handleSupplierInlineKeyDown}
            className={`h-8 min-w-[120px] bg-white text-xs ring-2 ring-blue-200 ${field === 'phone' ? 'font-mono' : ''}`}
            aria-label={`Editar ${field}`}
          />
        ) : (
          <span className="block min-h-5 cursor-text">
            {displayValue || '—'}
          </span>
        )}
      </td>
    );
  };

  const beginProductInlineEdit = (product: Product, field: ProductEditableField) => {
    setInlineProductEdit({
      productId: product.id,
      field,
      value: field === 'name' ? product.name : field === 'category' ? product.category : product.unit,
      supplierIds: getSupplierIdsForProduct(db, product.id)
    });
    setInlineProductSupplierSearch('');
  };

  const cancelProductInlineEdit = () => {
    setInlineProductEdit(null);
    setInlineProductSupplierSearch('');
  };

  const saveProductInlineEdit = () => {
    if (!inlineProductEdit) return;

    const currentProduct = db.products.find((product) => product.id === inlineProductEdit.productId);
    if (!currentProduct) {
      cancelProductInlineEdit();
      return;
    }

    const value = inlineProductEdit.value.trim();
    if (inlineProductEdit.field === 'name' && !value) {
      toast.error('O nome do produto não pode ficar vazio.');
      cancelProductInlineEdit();
      return;
    }

    if (inlineProductEdit.field === 'name' && db.products.some((product) =>
      product.id !== currentProduct.id && product.name.trim().toLowerCase() === value.toLowerCase()
    )) {
      toast.error('Já existe outro produto com este nome.');
      cancelProductInlineEdit();
      return;
    }

    if (inlineProductEdit.field === 'suppliers' && inlineProductEdit.supplierIds.length === 0) {
      toast.error('Mantenha ao menos um fornecedor vinculado ao produto.');
      return;
    }

    const updatedProduct: Product = inlineProductEdit.field === 'suppliers'
      ? { ...currentProduct, supplierIds: inlineProductEdit.supplierIds }
      : { ...currentProduct, [inlineProductEdit.field]: value } as Product;

    const nextLinks = inlineProductEdit.field === 'suppliers'
      ? [
          ...db.supplierProductLinks.filter((link) => link.productId !== currentProduct.id),
          ...inlineProductEdit.supplierIds.map((supplierId) => {
            const existing = db.supplierProductLinks.find((link) =>
              link.productId === currentProduct.id && link.supplierId === supplierId
            );
            return existing || {
              id: `link_${currentProduct.id}_${supplierId}`,
              productId: currentProduct.id,
              supplierId,
              linkedAt: new Date().toISOString(),
              source: 'manual' as const
            };
          })
        ]
      : db.supplierProductLinks;

    const newDb: AppDatabase = {
      ...db,
      products: db.products.map((product) => product.id === updatedProduct.id ? updatedProduct : product),
      supplierProductLinks: nextLinks
    };

    saveDatabase(newDb);
    setDb(newDb);
    if (inlineProductEdit.field !== 'suppliers') {
      setCurrentOrder((previous) => ({
        ...previous,
        items: previous.items.map((item) => item.productId === updatedProduct.id
          ? {
              ...item,
              productName: updatedProduct.name,
              category: updatedProduct.category,
              unit: updatedProduct.unit
            }
          : item)
      }));
    }
    cancelProductInlineEdit();
    toast.success(`Produto "${updatedProduct.name}" atualizado.`);
  };

  const handleProductInlineKeyDown = (event: React.KeyboardEvent<HTMLInputElement | HTMLSelectElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      saveProductInlineEdit();
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      cancelProductInlineEdit();
    }
  };

  const renderProductEditableCell = (
    product: Product,
    field: ProductEditableField,
    display: React.ReactNode,
    className = ''
  ) => {
    const isEditing = inlineProductEdit?.productId === product.id && inlineProductEdit.field === field;

    if (field === 'suppliers' && isEditing && inlineProductEdit) {
      const query = inlineProductSupplierSearch.trim().toLowerCase();
      const options = db.suppliers.filter((supplier) => !query || [supplier.name, supplier.contactName, supplier.email]
        .some((value) => value?.toLowerCase().includes(query)));
      return (
        <td className={`px-3 py-2 align-top ${className}`} title="Selecione os fornecedores e salve">
          <div className="min-w-[270px] rounded-lg border border-blue-200 bg-blue-50/60 p-2 shadow-sm">
            <Input
              autoFocus
              value={inlineProductSupplierSearch}
              onChange={(event) => setInlineProductSupplierSearch(event.target.value)}
              placeholder="Buscar fornecedor..."
              className="h-7 bg-white text-[11px]"
            />
            <div className="mt-2 max-h-32 space-y-1 overflow-y-auto rounded border border-slate-200 bg-white p-1">
              {options.map((supplier) => {
                const checked = inlineProductEdit.supplierIds.includes(supplier.id);
                return (
                  <label key={supplier.id} className="flex items-center gap-2 rounded px-1.5 py-1 text-[11px] hover:bg-slate-50">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => setInlineProductEdit((current) => current ? {
                        ...current,
                        supplierIds: checked
                          ? current.supplierIds.filter((id) => id !== supplier.id)
                          : [...current.supplierIds, supplier.id]
                      } : current)}
                    />
                    <span className="truncate">{supplier.name}</span>
                  </label>
                );
              })}
              {options.length === 0 && <p className="px-1.5 py-2 text-[11px] text-slate-500">Nenhum fornecedor encontrado.</p>}
            </div>
            <div className="mt-2 flex items-center justify-end gap-1.5">
              <Button type="button" variant="ghost" size="sm" onClick={cancelProductInlineEdit} className="h-7 px-2 text-[11px]">Cancelar</Button>
              <Button type="button" size="sm" onClick={saveProductInlineEdit} className="h-7 px-2 text-[11px] bg-blue-600 hover:bg-blue-700">Salvar</Button>
            </div>
          </div>
        </td>
      );
    }

    return (
      <td
        className={`px-3 py-3 text-slate-700 ${className}`}
        onDoubleClick={() => {
          if (!isEditing) beginProductInlineEdit(product, field);
        }}
        title={isEditing ? undefined : 'Duplo clique para editar'}
      >
        {isEditing && inlineProductEdit ? (
          field === 'category' ? (
            <select
              autoFocus
              value={inlineProductEdit.value}
              onChange={(event) => setInlineProductEdit((current) => current ? { ...current, value: event.target.value } : current)}
              onBlur={saveProductInlineEdit}
              onKeyDown={handleProductInlineKeyDown}
              className="h-8 w-full min-w-[150px] rounded border border-blue-300 bg-white px-2 text-xs ring-2 ring-blue-100"
              aria-label="Editar categoria do produto"
            >
              {DEFAULT_CATEGORIES.map((category) => <option key={category} value={category}>{category}</option>)}
            </select>
          ) : field === 'unit' ? (
            <select
              autoFocus
              value={inlineProductEdit.value}
              onChange={(event) => setInlineProductEdit((current) => current ? { ...current, value: event.target.value } : current)}
              onBlur={saveProductInlineEdit}
              onKeyDown={handleProductInlineKeyDown}
              className="h-8 min-w-[90px] rounded border border-blue-300 bg-white px-2 text-xs ring-2 ring-blue-100"
              aria-label="Editar unidade do produto"
            >
              {PRODUCT_UNIT_OPTIONS.map((unit) => <option key={unit} value={unit}>{unit}</option>)}
            </select>
          ) : (
            <Input
              autoFocus
              value={inlineProductEdit.value}
              onChange={(event) => setInlineProductEdit((current) => current ? { ...current, value: event.target.value } : current)}
              onBlur={saveProductInlineEdit}
              onKeyDown={handleProductInlineKeyDown}
              className="h-8 min-w-[190px] bg-white text-xs ring-2 ring-blue-200"
              aria-label="Editar nome do produto"
            />
          )
        ) : (
          <span className="block min-h-5 cursor-text">{display}</span>
        )}
      </td>
    );
  };

  // Cadastrar ou editar fornecedor
  const handleCreateSupplier = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSupplierName.trim()) {
      toast.error('Informe o nome do fornecedor.');
      return;
    }

    const supplierFields = {
      name: newSupplierName.trim(),
      contactName: newSupplierContact.trim() || undefined,
      taxDocument: newSupplierTaxDocument.trim() || undefined,
      email: newSupplierEmail.trim() || undefined,
      phone: newSupplierPhone.trim() || undefined,
      paymentCondition: newSupplierPaymentCondition.trim() || undefined,
      paymentMethod: newSupplierPaymentMethod.trim() || undefined,
      deliveryDeadline: newSupplierDeliveryDeadline.trim() || undefined
    };
    const newSupplier: Supplier = {
      id: editingSupplierId || `sup_${Date.now()}`,
      ...supplierFields
    };

    const newDb: AppDatabase = {
      ...db,
      suppliers: editingSupplierId
        ? db.suppliers.map((supplier) => supplier.id === editingSupplierId ? newSupplier : supplier)
        : [...db.suppliers, newSupplier]
    };

    saveDatabase(newDb);
    setDb(newDb);
    setNewSupplierName('');
    setNewSupplierTaxDocument('');
    setNewSupplierContact('');
    setNewSupplierEmail('');
    setNewSupplierPhone('');
    setNewSupplierPaymentCondition('');
    setNewSupplierPaymentMethod('');
    setNewSupplierDeliveryDeadline('');
    setEditingSupplierId(null);
    setIsSupplierModalOpen(false);
    toast.success(editingSupplierId
      ? `Fornecedor "${newSupplier.name}" atualizado!`
      : `Fornecedor "${newSupplier.name}" cadastrado!`);
  };

  const handleExportSuppliersCsv = () => {
    const header = SUPPLIER_CSV_COLUMNS.map((column) => escapeCsvCell(column.label)).join(';');
    const rows = db.suppliers.map((supplier) => SUPPLIER_CSV_COLUMNS.map((column) => {
      const value = supplier[column.key as SupplierCsvKey];
      return escapeCsvCell(value || '');
    }).join(';'));
    const csv = `\uFEFF${[header, ...rows].join('\r\n')}`;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `fornecedores_${new Date().toISOString().split('T')[0]}.csv`;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast.success(`${db.suppliers.length} fornecedor(es) exportado(s) em CSV.`);
  };

  const handleImportSuppliersCsv = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    try {
      const rows = parseDelimitedText(await file.text());
      if (rows.length < 2) throw new Error('O arquivo precisa ter um cabeçalho e pelo menos uma linha de fornecedor.');

      const aliases: Record<SupplierCsvKey, string[]> = {
        id: ['id', 'codigo', 'identificador'],
        name: ['fornecedor', 'nome', 'nomefornecedor', 'nomeempresa', 'empresa'],
        taxDocument: ['cnpj', 'cpf', 'cnpjcpf', 'documentofiscal', 'documento'],
        contactName: ['contato', 'nomecontato', 'vendedor', 'nomevendedor'],
        email: ['email', 'correioeletronico'],
        phone: ['whatsapptelefone', 'whatsapp', 'telefone', 'fone', 'celular'],
        paymentCondition: ['condicaodepagamento', 'condicaopagamento', 'prazo pagamento', 'condicao'],
        paymentMethod: ['formadepagamento', 'formapagamento', 'meiodepagamento', 'forma'],
        deliveryDeadline: ['prazodeentrega', 'entrega', 'prazodefornecimento']
      };
      const normalizedHeaders = rows[0].map(normalizeSupplierImportKey);
      const indexes = Object.fromEntries(SUPPLIER_CSV_COLUMNS.map((column) => [
        column.key,
        normalizedHeaders.findIndex((header) => aliases[column.key].some((alias) => normalizeSupplierImportKey(alias) === header))
      ])) as Record<SupplierCsvKey, number>;

      if (indexes.name < 0) {
        throw new Error('Não encontrei a coluna Fornecedor/Nome no CSV. Baixe o modelo da ferramenta e preencha-o.');
      }

      let suppliers = [...db.suppliers];
      let created = 0;
      let updated = 0;
      let skipped = 0;
      rows.slice(1).forEach((row, rowIndex) => {
        const getValue = (key: SupplierCsvKey) => {
          const index = indexes[key];
          return index >= 0 ? (row[index] || '').trim() : '';
        };
        const name = getValue('name');
        if (!name) {
          skipped += 1;
          return;
        }

        const importedId = getValue('id');
        const normalizedName = normalizeSupplierImportKey(name);
        const existingIndex = suppliers.findIndex((supplier) =>
          (importedId && supplier.id === importedId) || normalizeSupplierImportKey(supplier.name) === normalizedName
        );
        const supplier: Supplier = {
          id: existingIndex >= 0 ? suppliers[existingIndex].id : importedId || `sup_import_${Date.now()}_${rowIndex}`,
          name,
          taxDocument: getValue('taxDocument') || undefined,
          contactName: getValue('contactName') || undefined,
          email: getValue('email') || undefined,
          phone: getValue('phone') || undefined,
          paymentCondition: getValue('paymentCondition') || undefined,
          paymentMethod: getValue('paymentMethod') || undefined,
          deliveryDeadline: getValue('deliveryDeadline') || undefined
        };

        if (existingIndex >= 0) {
          suppliers[existingIndex] = supplier;
          updated += 1;
        } else {
          suppliers.push(supplier);
          created += 1;
        }
      });

      if (created === 0 && updated === 0) {
        throw new Error('Nenhum fornecedor válido foi encontrado no arquivo.');
      }

      const newDb = normalizeDatabase({ ...db, suppliers });
      saveDatabase(newDb);
      setDb(newDb);
      toast.success(`Importação concluída: ${created} novo(s), ${updated} atualizado(s)${skipped ? ` e ${skipped} linha(s) ignorada(s)` : ''}.`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Não foi possível importar o CSV.');
    } finally {
      event.target.value = '';
    }
  };

  // Abre a confirmação antes de remover um fornecedor do cadastro ativo.
  const handleDeleteSupplier = (supplierId: string) => {
    const supplier = db.suppliers.find((item) => item.id === supplierId);
    if (supplier) setDeleteSupplierTarget(supplier);
  };

  const handleConfirmDeleteSupplier = () => {
    if (!deleteSupplierTarget) return;
    const result = removeSupplierFromCatalog(db, deleteSupplierTarget.id);
    if (!result.supplier) {
      toast.error('Não foi possível localizar este fornecedor.');
      setDeleteSupplierTarget(null);
      return;
    }

    saveDatabase(result.db);
    setDb(result.db);
    setCurrentOrder((previous) => ({
      ...previous,
      items: previous.items.map((item) => item.supplierId === deleteSupplierTarget.id ? { ...item, supplierId: '' } : item)
    }));
    setDeleteSupplierTarget(null);
    toast.info(`Fornecedor "${result.supplier.name}" removido do cadastro. Históricos antigos foram preservados.`);
  };

  const handleExportPendingSuggestions = () => {
    if (db.pendingProductSuggestions.length === 0) {
      toast.info('Não há sugestões pendentes para exportar.');
      return;
    }
    const exportData = createSuggestionExport(db.pendingProductSuggestions, db.suppliers);
    const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `sugestoes_produtos_${new Date().toISOString().split('T')[0]}.json`;
    anchor.click();
    URL.revokeObjectURL(url);
    toast.success('Sugestões exportadas. Importe este arquivo no computador de compras.');
  };

  const handleImportPendingSuggestions = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    try {
      const parsed = JSON.parse((await file.text()).replace(/^\uFEFF/, '').trim()) as ProductSuggestionExport;
      if (parsed?.type !== 'product-suggestions' || !Array.isArray(parsed.items)) {
        toast.error('Este arquivo não contém sugestões de produtos.');
        return;
      }
      const byName = new Map(db.suppliers.map((supplier) => [supplier.name.trim().toLowerCase(), supplier.id]));
      const incoming = parsed.items.map((item) => ({
        id: item.id || `suggestion_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        name: item.name,
        category: item.category,
        unit: item.unit,
        supplierIds: item.supplierIds?.length
          ? item.supplierIds.filter((supplierId) => db.suppliers.some((supplier) => supplier.id === supplierId))
          : (item.supplierNames || []).map((name) => byName.get(name.trim().toLowerCase())).filter(Boolean) as string[],
        createdAt: item.createdAt || new Date().toISOString(),
        submittedBy: item.submittedBy || 'manager'
      } satisfies PendingProductSuggestion));
      const existingKeys = new Set(db.pendingProductSuggestions.map((item) => `${item.name.trim().toLowerCase()}|${item.category}|${item.unit}`));
      const fresh = incoming.filter((item) => !existingKeys.has(`${item.name.trim().toLowerCase()}|${item.category}|${item.unit}`));
      if (fresh.length === 0) {
        toast.info('Nenhuma sugestão nova encontrada neste arquivo.');
        return;
      }
      const newDb = { ...db, pendingProductSuggestions: [...fresh, ...db.pendingProductSuggestions] };
      saveDatabase(newDb);
      setDb(newDb);
      toast.success(`${fresh.length} sugestão(ões) importada(s) para revisão.`);
    } catch (error) {
      console.error(error);
      toast.error('Não foi possível ler o arquivo de sugestões.');
    }
  };

  const openSuggestionReview = (suggestion: PendingProductSuggestion) => {
    setReviewSuggestion(suggestion);
    setReviewName(suggestion.name);
    setReviewCategory(suggestion.category);
    setReviewUnit(suggestion.unit);
    setReviewSupplierIds(suggestion.supplierIds);
    setReviewSupplierSearch('');
  };

  const handleApproveSuggestion = (e: React.FormEvent) => {
    e.preventDefault();
    if (!reviewSuggestion || !reviewName.trim()) return;
    if (reviewSupplierIds.length === 0) {
      toast.error('Atribua ao menos um fornecedor antes de aprovar.');
      return;
    }
    const existingProductIds = new Set(db.products.map((product) => product.id));
    let productId = '';
    do {
      productId = `prod_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    } while (existingProductIds.has(productId));
    const product: Product = {
      id: productId,
      name: reviewName.trim(),
      category: reviewCategory,
      unit: reviewUnit,
      supplierIds: reviewSupplierIds,
      history: []
    };
    const links: SupplierProductLink[] = reviewSupplierIds.map((supplierId) => ({
      id: `link_${productId}_${supplierId}`,
      productId,
      supplierId,
      linkedAt: new Date().toISOString(),
      source: 'manual'
    }));
    const newDb = normalizeDatabase({
      ...db,
      products: [product, ...db.products],
      pendingProductSuggestions: db.pendingProductSuggestions.filter((item) => item.id !== reviewSuggestion.id),
      supplierProductLinks: [...db.supplierProductLinks, ...links]
    });
    saveDatabase(newDb);
    setDb(newDb);
    setReviewSuggestion(null);
    setReviewSupplierSearch('');
    toast.success(`Produto "${product.name}" aprovado e incluído no catálogo.`);
  };

  const handleRejectSuggestion = (suggestionId: string) => {
    if (!confirm('Deseja rejeitar esta sugestão de produto?')) return;
    const newDb = {
      ...db,
      pendingProductSuggestions: db.pendingProductSuggestions.filter((item) => item.id !== suggestionId)
    };
    saveDatabase(newDb);
    setDb(newDb);
    toast.info('Sugestão rejeitada.');
  };

  // Backup geral do banco local
  const handleExportFullBackup = () => {
    const jsonStr = JSON.stringify(db, null, 2);
    const blob = new Blob([jsonStr], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `backup_lista_compras_${new Date().toISOString().split('T')[0]}.json`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success('Backup completo baixado com sucesso!');
  };

  // Restaurar backup
  const handleImportFullBackup = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const parsed = JSON.parse(event.target?.result as string);
        if (parsed && Array.isArray(parsed.products) && Array.isArray(parsed.suppliers)) {
          const normalized = normalizeDatabase(parsed);
          saveDatabase(normalized);
          setDb(normalized);
          toast.success('Backup restaurado com sucesso!');
        } else {
          toast.error('Arquivo de backup inválido.');
        }
      } catch (err) {
        toast.error('Erro ao ler arquivo de backup.');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  // Filtragem de produtos para tabela
  const filteredProducts = useMemo(() => {
    return db.products.filter((p) => {
      const matchesSearch =
        p.name.toLowerCase().includes(productSearch.toLowerCase()) ||
        p.category.toLowerCase().includes(productSearch.toLowerCase());
      const matchesCat = categoryFilter === 'TODAS' || p.category === categoryFilter;
      return matchesSearch && matchesCat;
    });
  }, [db.products, productSearch, categoryFilter]);

  // Total estimado do pedido atual
  const totalOrderEstimated = useMemo(() => {
    return currentOrder.items.reduce((acc, it) => {
      if (it.currentPrice && it.desiredQuantity) {
        return acc + it.currentPrice * it.desiredQuantity;
      }
      return acc;
    }, 0);
  }, [currentOrder.items]);

  const quoteOffersByProduct = useMemo(() => {
    const offers = new Map<string, Array<{ request: QuoteRequestRecord; line: QuoteResponseLine; supplier: Supplier }>>();
    const currentProductIds = new Set(currentOrder.items.map((item) => item.productId));
    db.quoteRequests.forEach((request) => {
      const supplier = supplierMap.get(request.supplierId);
      if (!supplier || !request.response) return;
      request.response.lines.forEach((line) => {
        if (!line.productId || !currentProductIds.has(line.productId) || line.unitPrice === undefined) return;
        const current = offers.get(line.productId) || [];
        current.push({ request, line, supplier });
        offers.set(line.productId, current);
      });
    });
    offers.forEach((items, productId) => {
      offers.set(productId, items.sort((left, right) => (left.line.unitPrice || 0) - (right.line.unitPrice || 0)));
    });
    return offers;
  }, [currentOrder.items, db.quoteRequests, supplierMap]);

  const bestQuoteByProduct = useMemo(() => {
    const best = new Map<string, { request: QuoteRequestRecord; line: QuoteResponseLine; supplier: Supplier }>();
    quoteOffersByProduct.forEach((offers, productId) => {
      if (offers[0]) best.set(productId, offers[0]);
    });
    return best;
  }, [quoteOffersByProduct]);

  const purchaseOrdersBySupplier = useMemo(() => {
    const matchesIdentity = (filter: string, id?: string, name?: string) =>
      !filter || filter === id || filter === name;
    const filteredOrders = db.purchaseOrders
      .map((order) => ({
        ...order,
        items: order.items.filter((item) =>
          matchesIdentity(historyRequesterFilter, item.requesterId, item.requesterName) &&
          matchesIdentity(historyBuyerFilter, item.buyerId, item.buyerName)
        )
      }))
      .filter((order) => order.items.length > 0);
    const groups = new Map<string, PurchaseOrderRecord[]>();
    filteredOrders.forEach((order) => {
      const supplierId = order.supplierId || order.items[0]?.supplierId || 'sem-fornecedor';
      const orders = groups.get(supplierId) || [];
      orders.push(order);
      groups.set(supplierId, orders);
    });
    return Array.from(groups.entries())
      .map(([supplierId, orders]) => ({
        supplierId,
        supplier: supplierMap.get(supplierId),
        orders: [...orders].sort((left, right) => right.orderDate.localeCompare(left.orderDate))
      }))
      .sort((left, right) => (left.supplier?.name || 'Fornecedor não informado').localeCompare(right.supplier?.name || 'Fornecedor não informado', 'pt-BR'));
  }, [db.purchaseOrders, historyRequesterFilter, historyBuyerFilter, supplierMap]);

  const historyRequesterOptions = useMemo(() => {
    const values = new Map<string, string>();
    db.purchaseOrders.forEach((order) => order.items.forEach((item) => {
      const value = item.requesterId || item.requesterName;
      if (value) values.set(value, item.requesterName || item.requesterId || 'Não informado');
    }));
    db.products.forEach((product) => product.history?.forEach((item) => {
      const value = item.requesterId || item.requesterName;
      if (value) values.set(value, item.requesterName || item.requesterId || 'Não informado');
    }));
    return Array.from(values.entries()).sort((left, right) => left[1].localeCompare(right[1], 'pt-BR'));
  }, [db.products, db.purchaseOrders]);

  const historyBuyerOptions = useMemo(() => {
    const values = new Map<string, string>();
    db.purchaseOrders.forEach((order) => order.items.forEach((item) => {
      const value = item.buyerId || item.buyerName;
      if (value) values.set(value, item.buyerName || item.buyerId || 'Não informado');
    }));
    db.products.forEach((product) => product.history?.forEach((item) => {
      const value = item.buyerId || item.buyerName;
      if (value) values.set(value, item.buyerName || item.buyerId || 'Não informado');
    }));
    return Array.from(values.entries()).sort((left, right) => left[1].localeCompare(right[1], 'pt-BR'));
  }, [db.products, db.purchaseOrders]);

  const filteredPurchaseOrderCount = purchaseOrdersBySupplier.reduce((total, group) => total + group.orders.length, 0);



  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      {/* Topo / Header da Aplicação */}
      <header className="bg-white border-b border-slate-200 sticky top-0 z-20 shadow-xs">
        <div className="w-full max-w-[1800px] mx-auto px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className={`p-2 rounded-xl shadow-xs flex items-center justify-center ${appSettings.logoUrl ? 'bg-white border border-slate-200' : 'bg-gradient-to-tr from-blue-600 to-indigo-600 text-white'}`}>
              {appSettings.logoUrl ? (
                <img src={appSettings.logoUrl} alt="Logo Kantine" className="w-8 h-8 object-contain rounded" />
              ) : (
                <Building2 className="w-5 h-5" />
              )}
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-lg font-bold text-slate-900 tracking-tight">
                  {appSettings.appName || 'Gestor de Compras Kantine'}
                </h1>
                <Badge variant="outline" className="text-[11px] font-semibold bg-blue-50 text-blue-700 border-blue-200">
                  Corporativo
                </Badge>
                <Badge
                  variant="outline"
                  className={`text-[11px] font-medium hidden sm:inline-flex ${
                    isCloudAuth
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                      : 'bg-amber-50 text-amber-700 border-amber-200'
                  }`}
                >
                  {isCloudLoading ? 'Carregando banco…' : isCloudAuth ? 'Supabase Online' : 'Modo local'}
                </Badge>
              </div>
              <p className="text-xs text-slate-500">Gestão semanal de reposição, fornecedores e histórico de preços</p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {/* Atalho exclusivo de Configurações para Administrador */}
            {isAdmin && (
              <Link href="/configuracoes">
                <Button
                  variant="outline"
                  size="sm"
                  className="h-9 gap-1.5 border-slate-300 text-slate-700 hover:bg-slate-100 font-medium text-xs"
                >
                  <Settings className="w-4 h-4 text-slate-600" />
                  <span>Configurações & Usuários</span>
                </Button>
              </Link>
            )}

            {/* Atalho para o Modo Gerente */}
            <Link href="/gerente">
              <Button
                variant="outline"
                size="sm"
                className="h-9 gap-1.5 border-emerald-600 text-emerald-700 hover:bg-emerald-50 font-medium text-xs"
              >
                <Smartphone className="w-4 h-4" />
                <span>Abrir Visão Gerente</span>
              </Button>
            </Link>

            {/* Menu de Backup */}
            <Button
              onClick={handleExportFullBackup}
              variant="outline"
              size="sm"
              className="h-9 gap-1.5 text-xs border-slate-300"
              title="Baixar cópia de segurança de todos os produtos e preços"
            >
              <Download className="w-4 h-4 text-slate-600" />
              <span className="hidden md:inline">Backup</span>
            </Button>

            {/* Input oculto de restauração de backup com ref direto */}
            <input
              ref={backupFileInputRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={handleImportFullBackup}
            />
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                if (backupFileInputRef.current) {
                  backupFileInputRef.current.value = '';
                  backupFileInputRef.current.click();
                }
              }}
              className="h-9 px-2 text-xs text-slate-600"
              title="Restaurar backup"
            >
              <FolderSync className="w-4 h-4 mr-1" />
              <span className="hidden md:inline">Restaurar</span>
            </Button>

            {/* Botão de Logout */}
            <Button
              onClick={logout}
              variant="ghost"
              size="sm"
              className="h-9 gap-1 text-xs text-rose-600 hover:bg-rose-50 hover:text-rose-700"
              title="Encerrar sessão"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span className="hidden lg:inline">Sair</span>
            </Button>
          </div>
        </div>

        {/* Barra de Navegação por Abas */}
        <div className="w-full max-w-[1800px] mx-auto px-4 sm:px-6 flex items-center gap-2 border-t border-slate-100 overflow-x-auto whitespace-nowrap py-1">
          <button
            onClick={() => setActiveTab('order')}
            className={`py-2.5 px-4 text-xs font-semibold border-b-2 transition-colors flex shrink-0 items-center gap-2 whitespace-nowrap ${
              activeTab === 'order'
                ? 'border-blue-600 text-blue-700 bg-blue-50/50'
                : 'border-transparent text-slate-600 hover:text-slate-900 hover:bg-slate-50'
            }`}
          >
            <ShoppingCart className="w-4 h-4" />
                    <span>Compras</span>
            {currentOrder.items.length > 0 && (
              <Badge className="bg-blue-600 text-white text-[10px] px-1.5 py-0 h-4">
                {currentOrder.items.length}
              </Badge>
            )}
          </button>

          <button
            onClick={() => setActiveTab('products')}
            className={`py-2.5 px-4 text-xs font-semibold border-b-2 transition-colors flex shrink-0 items-center gap-2 whitespace-nowrap ${
              activeTab === 'products'
                ? 'border-blue-600 text-blue-700 bg-blue-50/50'
                : 'border-transparent text-slate-600 hover:text-slate-900 hover:bg-slate-50'
            }`}
          >
            <Package className="w-4 h-4" />
            <span>Produtos ({db.products.length})</span>
          </button>

          <button
            onClick={() => setActiveTab('suppliers')}
            className={`py-2.5 px-4 text-xs font-semibold border-b-2 transition-colors flex shrink-0 items-center gap-2 whitespace-nowrap ${
              activeTab === 'suppliers'
                ? 'border-blue-600 text-blue-700 bg-blue-50/50'
                : 'border-transparent text-slate-600 hover:text-slate-900 hover:bg-slate-50'
            }`}
          >
            <Users className="w-4 h-4" />
            <span>Fornecedores ({db.suppliers.length})</span>
          </button>

          <button
            onClick={() => setActiveTab('history')}
            className={`py-2.5 px-4 text-xs font-semibold border-b-2 transition-colors flex shrink-0 items-center gap-2 whitespace-nowrap ${
              activeTab === 'history'
                ? 'border-blue-600 text-blue-700 bg-blue-50/50'
                : 'border-transparent text-slate-600 hover:text-slate-900 hover:bg-slate-50'
            }`}
          >
            <History className="w-4 h-4" />
            <span>Históricos</span>
          </button>

          <button
            onClick={() => setActiveTab('inventory')}
            className={`py-2.5 px-4 text-xs font-semibold border-b-2 transition-colors flex shrink-0 items-center gap-2 whitespace-nowrap ${
              activeTab === 'inventory'
                ? 'border-emerald-600 text-emerald-700 bg-emerald-50/50'
                : 'border-transparent text-slate-600 hover:text-slate-900 hover:bg-slate-50'
            }`}
          >
            <Warehouse className="w-4 h-4" />
            <span>Estoque</span>
            {pendingReceiptOrders.length > 0 && (
              <Badge className="bg-amber-500 text-white text-[10px] px-1.5 py-0 h-4">{pendingReceiptOrders.length}</Badge>
            )}
          </button>

          <button
            onClick={() => setActiveTab('issues')}
            className={`py-2.5 px-4 text-xs font-semibold border-b-2 transition-colors flex shrink-0 items-center gap-2 whitespace-nowrap ${
              activeTab === 'issues'
                ? 'border-rose-600 text-rose-700 bg-rose-50/50'
                : 'border-transparent text-slate-600 hover:text-slate-900 hover:bg-slate-50'
            }`}
          >
            <MinusCircle className="w-4 h-4" />
            <span>Baixas de estoque</span>
            {db.inventoryMovements.filter((movement) => movement.movementType === 'manual_issue').length > 0 && (
              <Badge className="bg-rose-600 text-white text-[10px] px-1.5 py-0 h-4">
                {db.inventoryMovements.filter((movement) => movement.movementType === 'manual_issue').length}
              </Badge>
            )}
          </button>

          <button
            onClick={() => setActiveTab('takeat')}
            className={`py-2.5 px-4 text-xs font-semibold border-b-2 transition-colors flex shrink-0 items-center gap-2 whitespace-nowrap ${
              activeTab === 'takeat'
                ? 'border-indigo-600 text-indigo-700 bg-indigo-50/50'
                : 'border-transparent text-slate-600 hover:text-slate-900 hover:bg-slate-50'
            }`}
          >
            <Receipt className="w-4 h-4" />
            <span>Takeat NF-e</span>
            {(db.takeatNfeImports || []).filter((imp) => imp.status === 'pending_review' || imp.status === 'regularization_pending').length > 0 && (
              <Badge className="bg-indigo-600 text-white text-[10px] px-1.5 py-0 h-4">
                {(db.takeatNfeImports || []).filter((imp) => imp.status === 'pending_review' || imp.status === 'regularization_pending').length}
              </Badge>
            )}
          </button>
          <button
            onClick={() => setActiveTab('lancamentos')}
            className={`py-2.5 px-4 text-xs font-semibold border-b-2 transition-colors flex shrink-0 items-center gap-2 whitespace-nowrap ${
              activeTab === 'lancamentos'
                ? 'border-indigo-600 text-indigo-700 bg-indigo-50/50'
                : 'border-transparent text-slate-600 hover:text-slate-900 hover:bg-slate-50'
            }`}
          >
            <ClipboardCheck className="w-4 h-4" />
            <span>Lançamentos NF</span>
          </button>
        </div>
      </header>

      {/* Área Central */}
      <main className="w-full max-w-[1800px] mx-auto px-4 sm:px-6 py-6 flex-1 space-y-6">
        {/* ======================================================== */}
        {/* ABA 1: PEDIDO DA SEMANA (FLUXO PRINCIPAL VOCÊ ⇄ GERENTE) */}
        {/* ======================================================== */}
        {activeTab === 'order' && (
          <div className="space-y-6">
            <Card className="border-blue-200 bg-gradient-to-br from-blue-50/70 to-emerald-50/40 shadow-xs">
              <CardHeader className="pb-3">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <span className="text-xs font-bold uppercase tracking-wider text-blue-700 bg-blue-100 px-2 py-0.5 rounded">
                      Demanda compartilhada online
                    </span>
                    <CardTitle className="text-base text-slate-900 mt-2">A demanda já está sendo preenchida</CardTitle>
                    <CardDescription className="text-xs text-slate-600">
                      Cada item marcado na visão de demanda aparece automaticamente nesta lista. Não é necessário baixar, enviar ou carregar arquivos.
                    </CardDescription>
                  </div>
                  <CheckCircle2 className="w-6 h-6 shrink-0 text-emerald-600" />
                </div>
              </CardHeader>
              <CardContent className="pt-0 flex flex-wrap items-center gap-2">
                <Link href="/gerente">
                  <Button variant="outline" size="sm" className="border-blue-300 text-blue-700 bg-white hover:bg-blue-50 text-xs gap-1.5 h-9">
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>Abrir visão de demanda</span>
                  </Button>
                </Link>
                {currentOrder.items.length > 0 && (
                  <Button
                    onClick={() => {
                      if (confirm('Deseja limpar a lista atual do pedido?')) {
                        setCurrentOrder({ date: new Date().toISOString().split('T')[0], items: [] });
                      }
                    }}
                    variant="ghost"
                    size="sm"
                    className="text-xs text-slate-500 hover:text-rose-600 h-9"
                  >
                    Limpar demanda
                  </Button>
                )}
              </CardContent>
            </Card>

            {/* Resumo da lista dinâmica */}
            <Card className="border-slate-200 shadow-xs bg-white">
              <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 pb-3">
                <div>
                  <CardTitle className="text-base text-slate-900">Lista dinâmica de necessidades</CardTitle>
                  <CardDescription className="text-xs text-slate-500 mt-0.5">
                    {currentOrder.items.length} item(ns) pendente(s). Selecione um fornecedor na tela mestre abaixo para negociar e fechar a compra.
                  </CardDescription>
                </div>
                <div className="flex items-center gap-3">
                  <div className="text-right"><span className="text-[11px] text-slate-500 block">Total com preços informados</span><span className="text-base font-bold text-slate-900">R$ {totalOrderEstimated.toFixed(2)}</span></div>
                  <Button type="button" onClick={openManualPurchaseModal} size="sm" className="bg-slate-900 hover:bg-slate-800 text-white text-xs gap-1.5 h-9 shadow-xs"><CalendarPlus className="w-4 h-4" /><span>Nova compra manual</span></Button>
                </div>
              </CardHeader>
            </Card>

            {/* Bloco 3: tela mestre da operação de compras */}
            {currentOrder.items.length > 0 && (
              <Card className="border-emerald-300 bg-emerald-50/40 shadow-sm">
                <CardHeader className="pb-3 border-b border-emerald-100">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <CardTitle className="text-base text-emerald-950 flex items-center gap-2">
                        <CheckCircle className="w-5 h-5 text-emerald-700" />
                        Fechar compras por fornecedor
                      </CardTitle>
                      <CardDescription className="text-xs text-emerald-900/75 mt-1">
                        Esta é a tela mestre: escolha um fornecedor para ver todas as pendências vinculadas a ele, negociar valores, cotar e fechar somente o que for atendido.
                      </CardDescription>
                    </div>
                    <Button type="button" size="sm" onClick={() => openWeeklyItemModal(masterSupplierId)} className="h-9 text-xs gap-1.5 bg-emerald-700 hover:bg-emerald-800 text-white">
                      <Plus className="w-4 h-4" /> Adicionar item à lista
                    </Button>
                  </div>
                </CardHeader>
                <CardContent className="pt-4 space-y-4">
                  <div className="grid grid-cols-1 lg:grid-cols-[minmax(280px,1fr)_auto] gap-3 items-end rounded-lg border border-emerald-200 bg-white p-3">
                    <label className="space-y-1.5">
                      <span className="text-xs font-semibold text-slate-700">Fornecedor em operação</span>
                      <select value={masterSupplierId} onChange={(event) => {
                        const nextSupplierId = event.target.value;
                        setMasterSupplierId(nextSupplierId);
                        const latestQuote = [...db.quoteRequests]
                          .filter((request) => request.supplierId === nextSupplierId && !isQuoteConverted(request))
                          .sort((left, right) => (right.sentAt || right.createdAt).localeCompare(left.sentAt || left.createdAt))[0];
                        if (latestQuote) {
                          openQuoteEditor(latestQuote);
                        } else {
                          setQuoteEditorRequestId(null);
                          setQuoteDraftMessage('');
                          setQuoteDraftItems([]);
                          quoteDraftInitializedRef.current = null;
                        }
                      }} className="w-full h-10 rounded-md border border-emerald-300 bg-white px-3 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-500">
                        <option value="">Selecione um fornecedor para começar</option>
                        {[...db.suppliers].sort((left, right) => left.name.localeCompare(right.name, 'pt-BR', { sensitivity: 'base' })).map((supplier) => (
                          <option key={supplier.id} value={supplier.id}>{supplier.name}</option>
                        ))}
                      </select>
                    </label>
                    <div className="text-xs text-slate-500 lg:text-right">
                      <div>Pendências totais: <strong className="text-slate-800">{currentOrder.items.length}</strong></div>
                      {masterSupplierId && <div>Elegíveis para este fornecedor: <strong className="text-emerald-700">{masterSupplierItems.length}</strong></div>}
                    </div>
                  </div>

                  {!masterSupplierId && (
                    <div className="rounded-lg border border-dashed border-emerald-300 bg-white px-4 py-6 text-center text-sm text-slate-600">
                      Selecione um fornecedor acima. A tela mostrará apenas produtos do catálogo vinculados a ele.
                    </div>
                  )}

                  {masterSupplierId && masterSupplierItems.length === 0 && (
                    <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-4 text-xs text-amber-900">
                      Não há pendências vinculadas a este fornecedor. Para incluí-lo em um produto, ajuste o vínculo no catálogo ou use “Adicionar item à lista”.
                    </div>
                  )}

                  {masterSupplierId && masterSupplierItems.length > 0 && (
                    <>
                      <div className="overflow-x-auto rounded-lg border border-emerald-200 bg-white">
                        <table className="w-full min-w-[930px] text-xs text-left">
                          <thead className="bg-emerald-50 text-[10px] uppercase tracking-wider text-emerald-900 border-b border-emerald-200">
                            <tr>
                              <th className="px-3 py-2.5">Produto / Categoria</th>
                              <th className="px-3 py-2.5 text-center">Unidade</th>
                              <th className="px-3 py-2.5 text-center">Quantidade</th>
                              <th className="px-3 py-2.5 text-center">Preço negociado</th>
                              <th className="px-3 py-2.5">Requisitante</th>
                              <th className="px-3 py-2.5">Solicitado em</th>
                              <th className="px-3 py-2.5 text-right">Subtotal</th>
                              <th className="px-3 py-2.5 text-center">Ação</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-emerald-100">
                            {masterSupplierItems.map((item) => (
                              <tr key={item.productId} className="hover:bg-emerald-50/40">
                                <td className="px-3 py-2.5">
                                  <div className="font-semibold text-slate-900">{item.productName}</div>
                                  <Badge variant="outline" className="mt-1 text-[10px] px-1.5 py-0 text-slate-600">{item.category}</Badge>
                                </td>
                                <td className="px-3 py-2.5 text-center font-semibold text-slate-700">{item.unit}</td>
                                <td className="px-3 py-2.5 text-center">
                                  <Input type="number" min="0" step="any" value={item.desiredQuantity ?? ''} onChange={(event) => handleUpdateMasterItem(item.productId, { desiredQuantity: event.target.value === '' ? undefined : parseFloat(event.target.value) || undefined })} className="mx-auto h-8 w-20 text-center font-bold" />
                                </td>
                                <td className="px-3 py-2.5 text-center">
                                  <div className="flex items-center justify-center gap-1"><span className="text-slate-400">R$</span><Input type="number" min="0" step="0.01" value={item.currentPrice ?? ''} onChange={(event) => handleUpdateMasterItem(item.productId, { currentPrice: event.target.value === '' ? undefined : parseFloat(event.target.value) || undefined })} className="h-8 w-24 text-right font-bold" placeholder="0,00" /></div>
                                </td>
                                <td className="px-3 py-2.5 text-blue-800"><span className="inline-flex max-w-[140px] rounded bg-blue-50 px-2 py-1 font-medium truncate" title={item.requesterName || item.requesterId || 'Não informado'}>{item.requesterName || item.requesterId || 'Não informado'}</span></td>
                                <td className="px-3 py-2.5 whitespace-nowrap text-slate-600">{item.requestedAt ? new Date(item.requestedAt).toLocaleDateString('pt-BR') : new Date(currentOrder.date).toLocaleDateString('pt-BR')}</td>
                                <td className="px-3 py-2.5 text-right font-bold text-slate-800">R$ {((item.desiredQuantity || 0) * (item.currentPrice || 0)).toFixed(2)}</td>
                                <td className="px-3 py-2.5 text-center"><Button type="button" variant="ghost" size="sm" onClick={() => handleRemoveOrderItem(item.productId)} className="h-7 w-7 p-0 text-slate-400 hover:bg-rose-50 hover:text-rose-600" title="Remover da lista dinâmica"><Trash2 className="w-3.5 h-3.5" /></Button></td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-3 py-3">
                        <div className="text-xs text-slate-600">Total deste fornecedor: <strong className="text-sm text-slate-900">R$ {masterSupplierItems.reduce((total, item) => total + (item.desiredQuantity || 0) * (item.currentPrice || 0), 0).toFixed(2)}</strong></div>
                        <div className="flex flex-wrap gap-2">
                          <Button type="button" variant="outline" size="sm" disabled={isSavingQuote || (isCloudAuth && isCloudLoading)} onClick={() => void handleSendMasterQuote('copy')} className="h-9 text-xs gap-1.5 border-blue-200 text-blue-700 hover:bg-blue-50"><Copy className="w-3.5 h-3.5" /> Gerar cotação e copiar</Button>
                          <Button type="button" size="sm" disabled={isSavingQuote || (isCloudAuth && isCloudLoading)} onClick={() => void handleSendMasterQuote('whatsapp')} className="h-9 text-xs gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white"><Send className="w-3.5 h-3.5" /> Gerar Cotação e enviar por WhatsApp</Button>
                          <Button type="button" size="sm" onClick={() => requestPurchaseConfirmation(masterSupplierId, masterSupplierItems.map((item) => ({ ...item, supplierId: masterSupplierId })), operationDate, 'operational')} className="h-9 text-xs gap-1.5 bg-slate-900 hover:bg-slate-800 text-white"><CheckCircle2 className="w-3.5 h-3.5" /> Fechar compra</Button>
                        </div>
                      </div>

                    </>
                  )}
                </CardContent>
              </Card>
            )}

            {activeQuoteRequests.length > 0 && (
              <Card className="border-indigo-200 bg-indigo-50/40 shadow-sm">
                <CardHeader className="pb-3 border-b border-indigo-100">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <CardTitle className="text-sm text-indigo-950 flex items-center gap-2">
                        <Send className="w-4 h-4 text-indigo-700" />
                        Cotações abertas
                        <Badge variant="outline" className="border-indigo-200 bg-white text-indigo-700">{activeQuoteRequests.length}</Badge>
                      </CardTitle>
                      <CardDescription className="text-xs text-indigo-900/75 mt-1">
                        Cada fornecedor mantém sua própria cotação. Iniciar uma nova cotação não exclui nem substitui as anteriores.
                      </CardDescription>
                    </div>
                  </div>
                </CardHeader>
                <CardContent className="pt-3">
                  <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
                    {activeQuoteRequests.map((request) => {
                      const supplier = supplierMap.get(request.supplierId);
                      const isSelected = request.id === quoteEditorRequestId;
                      return (
                        <div key={request.id} className={`rounded-lg border bg-white p-3 transition-colors ${isSelected ? 'border-indigo-400 ring-1 ring-indigo-200' : 'border-indigo-100'}`}>
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="truncate text-xs font-bold text-slate-900" title={supplier?.name || request.supplierId}>
                                {supplier?.name || 'Fornecedor não encontrado'}
                              </div>
                              <div className="mt-1 text-[11px] text-slate-500">
                                {request.items.length} item(ns) • {new Date(request.sentAt || request.createdAt).toLocaleString('pt-BR')}
                              </div>
                            </div>
                            <Badge variant="outline" className={request.response ? 'shrink-0 border-emerald-200 bg-emerald-50 text-emerald-700 text-[10px]' : 'shrink-0 border-amber-200 bg-amber-50 text-amber-700 text-[10px]'}>
                              {request.response ? 'Retorno recebido' : 'Em cotação'}
                            </Badge>
                          </div>
                          <div className="mt-3 flex gap-2">
                            <Button type="button" variant={isSelected ? 'default' : 'outline'} size="sm" onClick={() => openQuoteEditor(request)} className="h-8 min-w-0 flex-1 text-[11px]">
                              {isSelected ? 'Cotação exibida abaixo' : 'Abrir esta cotação'}
                            </Button>
                            <Button type="button" variant="ghost" size="sm" onClick={() => handleDeleteQuoteRequest(request)} className="h-8 px-2 text-rose-600 hover:bg-rose-50 hover:text-rose-700" title="Excluir cotação e retorno" aria-label={`Excluir cotação de ${supplier?.name || 'fornecedor'}`}>
                              <Trash2 className="w-3.5 h-3.5" />
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </CardContent>
              </Card>
            )}

            {quoteEditorRequest && (
              <Card className="border-blue-300 bg-blue-50/50 shadow-sm">
                <CardHeader className="pb-3 border-b border-blue-100">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <CardTitle className="text-base text-blue-950 flex items-center gap-2">
                        <Send className="w-5 h-5 text-blue-700" />
                        Cotação para {supplierMap.get(quoteEditorRequest.supplierId)?.name || 'fornecedor'}
                      </CardTitle>
                      <CardDescription className="text-xs text-blue-900/75 mt-1">
                        Esta cotação é o espelho dos {quoteEditorRequest.items.length} item(ns) selecionados para este fornecedor. Ajuste quantidade e preço por linha, salve e gere o pedido quando estiver pronto.
                      </CardDescription>
                    </div>
                    <Badge variant="outline" className={quoteEditorRequest.response ? 'border-blue-300 bg-white text-blue-700' : 'border-amber-300 bg-amber-50 text-amber-800'}>
                      {quoteEditorRequest.response ? 'Retorno recebido' : 'Em cotação'}
                    </Badge>
                  </div>
                </CardHeader>
                <CardContent className="pt-4 space-y-3">
                  <div className="rounded-lg border border-blue-200 bg-white p-3 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="text-xs font-semibold text-blue-950">Itens da cotação — ajuste antes de gerar o pedido</div>
                      <span className="text-[11px] text-slate-500">Todos os itens entram mesmo sem preço. Quantidade e preço podem ser ajustados antes do pedido.</span>
                    </div>
                    {quoteDraftItems.length === 0 ? (
                      <div className="rounded border border-dashed border-amber-300 bg-amber-50 px-3 py-3 text-xs text-amber-800">Nenhum item na cotação. Exclua esta cotação ou selecione outra.</div>
                    ) : (
                      <div className="overflow-x-auto rounded border border-slate-200">
                        <table className="w-full min-w-[1240px] text-xs text-left">
                          <thead className="bg-slate-50 text-[10px] uppercase tracking-wider text-slate-500">
                            <tr><th className="px-2 py-2">Produto</th><th className="px-2 py-2">Unidade</th><th className="px-2 py-2 text-center">Quantidade</th><th className="px-2 py-2 text-right">Preço unitário</th><th className="px-2 py-2">Última compra (ref.)</th><th className="px-2 py-2 text-right">Total do item</th><th className="px-2 py-2">Observação</th><th className="px-2 py-2 text-center">Ação</th></tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {quoteDraftItems.map((item, index) => {
                              const product = productMap.get(item.productId);
                              const lastPurchase = product ? getLastPurchase(product) : null;
                              const lastPurchaseSupplier = lastPurchase?.supplierId ? supplierMap.get(lastPurchase.supplierId) : undefined;
                              return (
                              <tr key={`${item.productId}-${index}`}>
                                <td className="px-2 py-2"><Input value={item.productName} onChange={(event) => updateQuoteDraftItem(index, { productName: event.target.value })} className="h-8 min-w-[220px] text-xs" aria-label={`Produto da linha ${index + 1}`} /></td>
                                <td className="px-2 py-2"><select value={item.unit} onChange={(event) => updateQuoteDraftItem(index, { unit: event.target.value as UnitOfMeasure })} className="h-8 rounded-md border border-slate-200 bg-white px-2 text-xs"><option value="UN">UN</option><option value="CX">CX</option><option value="KG">KG</option><option value="PCT">PCT</option><option value="LT">LT</option><option value="L">L</option><option value="ML">ML</option><option value="FD">FD</option><option value="LATA">LATA</option><option value="MÇ">MÇ</option></select></td>
                                <td className="px-2 py-2"><Input type="number" min="0.001" step="any" value={item.quantity} onChange={(event) => updateQuoteDraftItem(index, { quantity: parseFloat(event.target.value) || 0 })} className="h-8 w-24 text-center text-xs font-semibold" aria-label={`Quantidade da linha ${index + 1}`} /></td>
                                <td className="px-2 py-2"><div className="flex items-center gap-1"><span className="text-slate-400">R$</span><Input type="number" min="0" step="any" value={item.unitPrice ?? ''} onChange={(event) => {
                                  const rawPrice = event.target.value;
                                  if (rawPrice === '') {
                                    updateQuoteDraftItem(index, { unitPrice: undefined });
                                    return;
                                  }
                                  const unitPrice = Number(rawPrice);
                                  if (Number.isFinite(unitPrice) && unitPrice >= 0) updateQuoteDraftItem(index, { unitPrice });
                                }} className="h-8 w-28 text-right text-xs" placeholder="sem preço" aria-label={`Preço unitário da linha ${index + 1}`} /></div></td>
                                <td className="px-2 py-2">
                                  {lastPurchase?.pricePaid !== undefined ? (
                                    <div className="min-w-[145px] rounded-md bg-amber-50 px-2 py-1.5 text-amber-950" aria-label={`Referência da última compra da linha ${index + 1}`}>
                                      <div className="font-semibold">{formatCurrency(lastPurchase.pricePaid)} / {product?.unit || item.unit}</div>
                                      <div className="mt-0.5 text-[10px] text-amber-800/80">
                                        {[formatHistoryDate(lastPurchase.date), lastPurchaseSupplier?.name].filter(Boolean).join(' · ') || 'Registro mais recente'}
                                      </div>
                                    </div>
                                  ) : (
                                    <span className="text-[11px] text-slate-400">Sem preço histórico</span>
                                  )}
                                </td>
                                <td className="px-2 py-2"><div className="flex items-center justify-end gap-1"><span className="text-slate-400">R$</span><Input type="number" min="0" step="any" value={item.unitPrice === undefined ? '' : Number(calculateQuoteItemTotal(item).toFixed(2))} onChange={(event) => updateQuoteDraftItemTotal(index, event.target.value)} className="h-8 w-28 text-right text-xs font-bold" placeholder="sem preço" aria-label={`Preço total do item ${index + 1}`} /></div></td>
                                <td className="px-2 py-2"><Input value={item.notes || ''} onChange={(event) => updateQuoteDraftItem(index, { notes: event.target.value })} className="h-8 min-w-[210px] text-xs" placeholder="Observação" aria-label={`Observação da linha ${index + 1}`} /></td>
                                <td className="px-2 py-2 text-center"><Button type="button" variant="ghost" size="sm" onClick={() => removeQuoteDraftItem(index)} className="h-8 text-[11px] text-rose-600 hover:bg-rose-50"><Trash2 className="w-3.5 h-3.5 mr-1" /> Remover</Button></td>
                              </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                    {quoteDraftItems.length > 0 && (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-blue-100 bg-blue-50/60 px-3 py-2 text-xs">
                        <span className="text-slate-600">Preço total e preço unitário sincronizados por item; o unitário é calculado sem arredondamento antecipado.</span>
                        <strong className="text-blue-950">Total da cotação: {formatCurrency(quoteDraftItems.reduce((total, item) => total + calculateQuoteItemTotal(item), 0))}</strong>
                      </div>
                    )}
                    {quoteDraftItems.length > 0 && quoteEditorRequest.supplierId && (
                      <QuoteConversionPanel
                        supplierId={quoteEditorRequest.supplierId}
                        items={quoteDraftItems}
                        productMap={productMap}
                        currentUserId={user?.id}
                        currentUserName={user?.name || user?.email}
                      />
                    )}
                  </div>
                  <div>
                    <div className="mb-1 text-xs font-semibold text-blue-950">Mensagem enviada ao fornecedor</div>
                    <Textarea value={quoteDraftMessage || quoteEditorRequest.message} onChange={(event) => setQuoteDraftMessage(event.target.value)} className="min-h-28 bg-white text-xs leading-relaxed" aria-label="Mensagem da cotação" />
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] text-blue-900/70">
                      {quoteDraftItems.length} item(ns) • gerada em {new Date(quoteEditorRequest.sentAt || quoteEditorRequest.createdAt).toLocaleString('pt-BR')}
                    </span>
                    <div className="flex flex-wrap gap-2">
                      <Button type="button" variant="outline" size="sm" disabled={isSavingQuote} onClick={() => void handleSaveQuoteDraft()} className="h-8 text-[11px] border-blue-200 text-blue-700 hover:bg-white">Salvar cotação</Button>
                      <Button type="button" variant="outline" size="sm" disabled={isSavingQuote} onClick={() => void handleCopyEditedQuote()} className="h-8 text-[11px] border-blue-200 text-blue-700 hover:bg-white"><Copy className="w-3.5 h-3.5 mr-1" /> Copiar</Button>
                      <Button type="button" size="sm" disabled={isSavingQuote} onClick={() => void handleSendEditedQuote()} className="h-8 text-[11px] bg-emerald-600 hover:bg-emerald-700 text-white"><Send className="w-3.5 h-3.5 mr-1" /> Enviar por WhatsApp</Button>
                      <Button type="button" size="sm" disabled={isSavingQuote} onClick={() => void handleConvertQuoteToOrder(quoteEditorRequest)} className="h-8 text-[11px] bg-slate-900 hover:bg-slate-800 text-white"><CheckCircle2 className="w-3.5 h-3.5 mr-1" /> Gerar pedido direto</Button>
                      <Button type="button" variant="ghost" size="sm" onClick={() => openQuoteResponseModal(quoteEditorRequest.id)} className="h-8 text-[11px] text-blue-700 hover:bg-white"><Upload className="w-3.5 h-3.5 mr-1" /> {quoteEditorRequest.response ? 'Revisar retorno' : 'Carregar retorno'}</Button>
                      <Button type="button" variant="ghost" size="sm" onClick={() => handleDeleteQuoteRequest(quoteEditorRequest)} className="h-8 text-[11px] text-rose-600 hover:bg-rose-50"><Trash2 className="w-3.5 h-3.5 mr-1" /> Excluir cotação{quoteEditorRequest.response ? ' e retorno' : ''}</Button>
                    </div>
                  </div>
                </CardContent>
              </Card>
            )}

            <Card className="border-slate-200 bg-white shadow-xs">
              <CardHeader className="pb-3 border-b border-slate-100">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div><CardTitle className="text-sm text-slate-900 flex items-center gap-2"><ListChecks className="w-4 h-4 text-blue-600" /> Pendências de compra</CardTitle><CardDescription className="text-xs mt-1">Itens ainda não fechados. A data registra quando cada necessidade entrou na lista dinâmica.</CardDescription></div>
                  <div className="flex items-center gap-2 no-print"><Button type="button" variant="outline" size="sm" onClick={handlePrintPendingWeeklyList} className="h-8 text-[11px] gap-1.5 border-slate-300 text-slate-700 hover:bg-slate-50"><Printer className="w-3.5 h-3.5 text-blue-600" /> Imprimir</Button><Button type="button" variant="outline" size="sm" onClick={handleCopyPendingWeeklyList} className="h-8 text-[11px] gap-1.5"><Copy className="w-3.5 h-3.5" /> Copiar lista</Button><Button type="button" variant="outline" size="sm" onClick={handleDownloadPendingWeeklyList} className="h-8 text-[11px] gap-1.5"><Download className="w-3.5 h-3.5" /> Baixar TXT</Button></div>
                </div>
              </CardHeader>
              <CardContent className="p-0"><div className="overflow-x-auto"><table className="w-full text-xs text-left"><thead className="bg-slate-50 text-[10px] uppercase tracking-wider text-slate-500 border-b border-slate-200"><tr><th className="px-4 py-2.5">Produto</th><th className="px-4 py-2.5">Categoria</th><th className="px-4 py-2.5 text-right">Quantidade</th><th className="px-4 py-2.5 no-print">Status</th><th className="px-4 py-2.5 text-right">Solicitado em</th></tr></thead><tbody className="divide-y divide-slate-100">{pendingWeeklyItems.map((item) => { const quoteStatus = quoteStatusByProduct.get(item.productId); return <tr key={item.productId} className="hover:bg-slate-50"><td className="px-4 py-2 font-semibold text-slate-800">{item.productName}</td><td className="px-4 py-2 text-slate-600">{item.category}</td><td className="px-4 py-2 text-right font-bold text-slate-800">{item.desiredQuantity || '—'} {item.desiredQuantity ? item.unit : ''}</td><td className="px-4 py-2 no-print">{quoteStatus ? <Badge variant="outline" className={quoteStatus.label === 'Em cotação' ? 'border-blue-200 bg-blue-50 text-blue-700 text-[10px]' : 'border-emerald-200 bg-emerald-50 text-emerald-700 text-[10px]'}>{quoteStatus.label}</Badge> : <span className="text-slate-400">Não cotado</span>}</td><td className="px-4 py-2 text-right whitespace-nowrap text-slate-600">{item.requestedAt ? new Date(item.requestedAt).toLocaleDateString('pt-BR') : new Date(currentOrder.date).toLocaleDateString('pt-BR')}</td></tr>; })}</tbody></table></div></CardContent>
            </Card>

            {quoteOffersByProduct.size > 0 && (
              <Card className="border-amber-200 bg-amber-50/40 shadow-xs">
                <CardHeader className="pb-3 border-b border-amber-100">
                  <CardTitle className="text-sm text-amber-950 flex items-center gap-2">
                    <Trophy className="w-4 h-4 text-amber-600" />
                    Comparar propostas recebidas
                  </CardTitle>
                  <CardDescription className="text-xs text-amber-900/75">
                    A melhor proposta de cada item fica destacada. Escolha a oferta e ela será aplicada à linha do fornecedor ativo.
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-3 pt-3">
                  {Array.from(quoteOffersByProduct.entries()).map(([productId, offers]) => {
                    const product = productMap.get(productId);
                    const best = bestQuoteByProduct.get(productId);
                    return (
                      <div key={productId} className="rounded-lg border border-amber-100 bg-white p-3 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div><div className="text-xs font-bold text-slate-900">{product?.name || offers[0]?.line.productName}</div><div className="text-[11px] text-slate-500">{offers.length} proposta(s) com preço informado</div></div>
                          {best && <Badge className="bg-emerald-100 text-emerald-800 border-emerald-200 text-[10px] gap-1"><Trophy className="w-3 h-3" /> Melhor preço: R$ {best.line.unitPrice?.toFixed(2)}</Badge>}
                        </div>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                          {offers.map((offer, offerIndex) => {
                            const isBest = offerIndex === 0;
                            const isSelected = db.selectedQuoteLines[productId] === offer.line.id;
                            return (
                              <div key={`${offer.request.id}_${offer.line.id}`} className={`flex items-center justify-between gap-2 rounded-md border px-2.5 py-2 ${isBest ? 'border-emerald-200 bg-emerald-50/70' : 'border-slate-200 bg-slate-50/60'}`}>
                                <div className="min-w-0"><div className="flex items-center gap-1.5">{isBest && <Trophy className="w-3.5 h-3.5 text-emerald-600 shrink-0" />}<span className="text-[11px] font-semibold text-slate-800 truncate">{offer.supplier.name}</span></div><div className="text-[11px] text-slate-600 mt-0.5">R$ <strong>{offer.line.unitPrice?.toFixed(2)}</strong> / {offer.line.unit}{offer.line.quotedQuantity !== undefined && ` • ${offer.line.quotedQuantity} ${offer.line.unit}`}</div></div>
                                <Button type="button" size="sm" variant={isSelected ? 'default' : 'outline'} onClick={() => handleUseQuoteForOrder(offer.request, offer.line)} className={`h-7 text-[11px] shrink-0 ${isSelected ? 'bg-blue-600 hover:bg-blue-700 text-white' : isBest ? 'border-emerald-300 text-emerald-700 hover:bg-emerald-100' : 'border-slate-300 text-slate-700'}`}>{isSelected ? 'Selecionada' : 'Usar proposta'}</Button>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </CardContent>
              </Card>
            )}

          </div>
        )}

        {/* ABA 2: ESTOQUE, RECEBIMENTOS E INVENTÁRIOS                */}
        {/* ======================================================== */}
        {activeTab === 'inventory' && (
          <div className="space-y-6">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-slate-900">Controle de estoque</h2>
                <p className="text-xs text-slate-500">
                  Pedidos só entram no saldo depois da confirmação do recebimento. Baixas e inventários ficam registrados no histórico de movimentações.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" variant="outline" onClick={() => setActiveTab('issues')} className="h-9 text-xs gap-1.5 border-rose-200 text-rose-700 hover:bg-rose-50">
                  <MinusCircle className="w-4 h-4" /> Lançar baixa de estoque
                </Button>
                <Button type="button" size="sm" onClick={() => setIsCountModalOpen(true)} className="h-9 text-xs gap-1.5 bg-emerald-700 hover:bg-emerald-800">
                  <ClipboardCheck className="w-4 h-4" /> Inventário periódico
                </Button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <Card className="border-blue-200 bg-blue-50/50"><CardContent className="p-4"><p className="text-[11px] uppercase tracking-wide font-semibold text-blue-700">Produtos com saldo</p><p className="text-2xl font-bold text-blue-950 mt-1">{Array.from(inventoryBalances.values()).filter((value) => value > 0).length}</p></CardContent></Card>
              <Card className="border-amber-200 bg-amber-50/50"><CardContent className="p-4"><p className="text-[11px] uppercase tracking-wide font-semibold text-amber-700">Recebimentos pendentes</p><p className="text-2xl font-bold text-amber-950 mt-1">{pendingReceiptOrders.length}</p></CardContent></Card>
              <Card className="border-slate-200 bg-slate-50"><CardContent className="p-4"><p className="text-[11px] uppercase tracking-wide font-semibold text-slate-600">Movimentações registradas</p><p className="text-2xl font-bold text-slate-900 mt-1">{db.inventoryMovements.length}</p></CardContent></Card>
            </div>

            <Card className="border-amber-200 bg-amber-50/30 shadow-xs">
              <CardHeader className="pb-3 border-b border-amber-100">
                <CardTitle className="text-sm text-amber-950 flex items-center gap-2"><Package className="w-4 h-4" /> Recebimentos aguardando conferência</CardTitle>
                <CardDescription className="text-xs text-amber-800">Confira cada item, informe o que chegou nesta entrega e mantenha o saldo restante aberto para uma próxima conferência.</CardDescription>
              </CardHeader>
              <CardContent className="pt-3">
                {pendingReceiptOrders.length === 0 ? (
                  <p className="text-sm text-slate-500 py-5 text-center">Nenhum pedido aguardando recebimento.</p>
                ) : (
                  <div className="space-y-2">
                    {pendingReceiptOrders.map((order) => {
                      const supplier = order.supplierId ? supplierMap.get(order.supplierId) : undefined;
                      const status = receiptStatusByOrderId.get(order.id) || order.receiptStatus;
                      const receivedQuantities = getPurchaseOrderLineReceivedQuantities(db, order);
                      return (
                        <div key={order.id} className="rounded-lg border border-amber-200 bg-white p-3 flex flex-wrap items-center justify-between gap-3">
                          <div className="min-w-0">
                            <p className="text-sm font-bold text-slate-900">{supplier?.name || 'Fornecedor não informado'}</p>
                            <div className="flex flex-wrap items-center gap-2 mt-1"><p className="text-[11px] text-slate-500">Pedido de {order.orderDate.split('-').reverse().join('/')} • {order.items.length} item(ns) • R$ {order.totalAmount.toFixed(2)}</p><Badge variant="outline" className={`text-[10px] ${receiptStatusClass(status)}`}>{receiptStatusLabel(status)}</Badge></div>
                            <p className="text-[11px] text-slate-600 mt-1 truncate">{order.items.map((item) => `${item.productName} (${receivedQuantities.get(item.lineId || '') || 0}/${item.quantityBought} ${item.unit})`).join(' • ')}</p>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <Button type="button" size="sm" onClick={() => handleOpenReceipt(order)} className="h-9 text-xs gap-1.5 bg-amber-600 hover:bg-amber-700 text-white">
                              <ClipboardCheck className="w-4 h-4" /> {status === 'partially_received' ? 'Receber saldo' : 'Conferir recebimento'}
                            </Button>
                            {!hasPurchaseOrderReceiptActivity(db, order) && (
                              <Button type="button" size="sm" variant="outline" onClick={() => setDeletePurchaseTarget(order)} className="h-9 gap-1.5 border-rose-200 text-xs text-rose-700 hover:bg-rose-50">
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

            {trackedPurchaseOrders.length > 0 && (
              <Card className="border-slate-200 bg-white shadow-xs">
                <CardHeader className="pb-3 border-b border-slate-100">
                  <CardTitle className="text-sm text-slate-900 flex items-center gap-2"><ClipboardCheck className="w-4 h-4 text-blue-600" /> Status dos pedidos rastreados</CardTitle>
                  <CardDescription className="text-xs text-slate-500">O status é calculado pela soma recebida de cada item, incluindo todas as entregas parciais.</CardDescription>
                </CardHeader>
                <CardContent className="p-0">
                  <div className="max-h-[42vh] overflow-auto">
                    <table className="w-full min-w-[760px] text-xs text-left">
                      <thead className="sticky top-0 z-20 bg-slate-50 text-[10px] uppercase tracking-wide text-slate-500">
                        <tr><th className="px-3 py-2">Fornecedor / pedido</th><th className="px-3 py-2">Status</th><th className="px-3 py-2">Progresso por item</th><th className="px-3 py-2 text-right">Valor</th></tr>
                      </thead>
                      <tbody>
                        {trackedPurchaseOrders.map((order) => {
                          const supplier = order.supplierId ? supplierMap.get(order.supplierId) : undefined;
                          const status = receiptStatusByOrderId.get(order.id) || order.receiptStatus;
                          const receivedQuantities = getPurchaseOrderLineReceivedQuantities(db, order);
                          return <tr key={order.id} className="border-t border-slate-100 align-top hover:bg-slate-50/70">
                            <td className="px-3 py-2"><div className="font-semibold text-slate-800">{supplier?.name || 'Fornecedor não informado'}</div><div className="text-[10px] text-slate-500">{order.orderDate.split('-').reverse().join('/')} • {order.items.length} item(ns)</div></td>
                            <td className="px-3 py-2"><Badge variant="outline" className={`text-[10px] ${receiptStatusClass(status)}`}>{receiptStatusLabel(status)}</Badge></td>
                            <td className="px-3 py-2"><div className="space-y-1">{order.items.map((item) => <div key={item.lineId || `${order.id}_${item.productId}`} className="flex items-center justify-between gap-3"><span className="max-w-[260px] truncate text-slate-600" title={item.productName}>{item.productName}</span><span className="whitespace-nowrap font-semibold text-slate-700">{receivedQuantities.get(item.lineId || '') || 0}/{item.quantityBought} {item.unit}</span></div>)}</div></td>
                            <td className="px-3 py-2 text-right font-semibold text-slate-700">{formatCurrency(order.totalAmount)}</td>
                          </tr>;
                        })}
                      </tbody>
                    </table>
                  </div>
                </CardContent>
              </Card>
            )}

            {untrackedPurchaseOrders.length > 0 && (
              <Card className="border-slate-200 bg-slate-50/70 shadow-xs">
                <CardHeader className="pb-3 border-b border-slate-200">
                  <CardTitle className="text-sm text-slate-900 flex items-center gap-2"><History className="w-4 h-4 text-slate-600" /> Histórico fora do controle de recebimento</CardTitle>
                  <CardDescription className="text-xs text-slate-600">Pedidos importados ou antigos permanecem preservados, mas não são tratados como recebimentos automaticamente. Inclua somente os pedidos que ainda aguardam entrega.</CardDescription>
                </CardHeader>
                <CardContent className="pt-3 space-y-2">
                  {untrackedPurchaseOrders.slice(0, 40).map((order) => {
                    const supplier = order.supplierId ? supplierMap.get(order.supplierId) : undefined;
                    return (
                      <div key={order.id} className="rounded-lg border border-slate-200 bg-white p-3 flex flex-wrap items-center justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-xs font-bold text-slate-800">{supplier?.name || 'Fornecedor não informado'}</p>
                          <p className="text-[11px] text-slate-500">Pedido de {order.orderDate.split('-').reverse().join('/')} • {order.items.length} item(ns) • R$ {order.totalAmount.toFixed(2)}</p>
                        </div>
                        <Button type="button" size="sm" variant="outline" onClick={() => handleTrackHistoricalPurchase(order)} className="h-8 text-[11px] border-blue-200 text-blue-700 hover:bg-blue-50">Acompanhar recebimento</Button>
                      </div>
                    );
                  })}
                  {untrackedPurchaseOrders.length > 40 && <p className="text-[11px] text-slate-500 text-center pt-1">Exibindo os 40 pedidos mais recentes.</p>}
                </CardContent>
              </Card>
            )}

            <Card className="border-slate-200 bg-white shadow-xs">
              <CardHeader className="pb-3 border-b border-slate-100">
                <CardTitle className="text-sm text-slate-900">Saldo atual por produto</CardTitle>
                <CardDescription className="text-xs">Saldo calculado pelas entradas confirmadas, baixas manuais e ajustes de inventário.</CardDescription>
              </CardHeader>
              <CardContent className="p-0">
                <div className="max-h-[55vh] overflow-auto">
                  <table className="w-full text-xs">
                    <thead className="sticky top-0 z-20 bg-slate-50 text-left text-[10px] uppercase tracking-wide text-slate-500">
                      <tr><th className="px-3 py-2">Produto</th><th className="px-3 py-2">Categoria</th><th className="px-3 py-2">Unidade</th><th className="px-3 py-2 text-right">Saldo</th><th className="px-3 py-2 text-right">Último custo</th></tr>
                    </thead>
                    <tbody>
                      {db.products
                        .map((product) => ({ product, balance: inventoryBalances.get(product.id) || 0, cost: inventoryLastCosts.get(product.id) }))
                        .sort((left, right) => left.product.name.localeCompare(right.product.name, 'pt-BR'))
                        .map(({ product, balance, cost }) => (
                          <tr key={product.id} className="border-t border-slate-100 hover:bg-slate-50/70">
                            <td className="px-3 py-2 font-semibold text-slate-800">{product.name}</td><td className="px-3 py-2 text-slate-500">{product.category}</td><td className="px-3 py-2 text-slate-500">{product.unit}</td><td className={`px-3 py-2 text-right font-bold ${balance < 0 ? 'text-rose-700' : 'text-slate-900'}`}>{balance.toLocaleString('pt-BR')} {product.unit}</td><td className="px-3 py-2 text-right text-slate-600">{cost !== undefined ? `R$ ${cost.toFixed(2)}` : '—'}</td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              </CardContent>
            </Card>

            <Card className="border-slate-200 bg-white shadow-xs">
              <CardHeader className="pb-3 border-b border-slate-100"><CardTitle className="text-sm text-slate-900">Últimas movimentações</CardTitle><CardDescription className="text-xs">Registro auditável de entradas, baixas e ajustes.</CardDescription></CardHeader>
              <CardContent className="p-0">
                {recentInventoryMovements.length === 0 ? <p className="text-sm text-slate-500 py-7 text-center">Ainda não há movimentações de estoque.</p> : (
                  <div className="max-h-[45vh] overflow-auto"><table className="w-full text-xs"><thead className="sticky top-0 z-20 bg-slate-50 text-left text-[10px] uppercase tracking-wide text-slate-500"><tr><th className="px-3 py-2">Data</th><th className="px-3 py-2">Produto</th><th className="px-3 py-2">Tipo</th><th className="px-3 py-2 text-right">Variação</th><th className="px-3 py-2">Destino / justificativa</th><th className="px-3 py-2">Responsável</th></tr></thead><tbody>{recentInventoryMovements.map((movement) => <tr key={movement.id} className="border-t border-slate-100"><td className="px-3 py-2 text-slate-500">{movement.movementDate.split('-').reverse().join('/')}</td><td className="px-3 py-2 font-semibold text-slate-800">{movement.productName}</td><td className="px-3 py-2"><Badge variant="outline" className="text-[10px]">{movement.movementType === 'purchase_receipt' ? 'Recebimento' : movement.movementType === 'manual_issue' ? 'Baixa manual' : 'Ajuste de inventário'}</Badge></td><td className={`px-3 py-2 text-right font-bold ${movement.quantityDelta >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>{movement.quantityDelta > 0 ? '+' : ''}{movement.quantityDelta.toLocaleString('pt-BR')} {movement.unit}</td><td className="px-3 py-2 text-slate-500">{movement.destination || movement.reason || movement.notes || '—'}{movement.destination && movement.reason ? ` • ${movement.reason}` : ''}{movement.notes ? ` • ${movement.notes}` : ''}</td><td className="px-3 py-2 text-slate-500">{movement.createdByName || '—'}</td></tr>)}</tbody></table></div>
                )}
              </CardContent>
            </Card>
          </div>
        )}

        {/* ABA 2B: BAIXAS DE ESTOQUE E CADASTRO DE ITENS                  */}
        {/* ======================================================== */}
        {activeTab === 'issues' && (
          <div className="space-y-6">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                  <MinusCircle className="w-5 h-5 text-rose-600" />
                  Lançamento de baixa de estoque
                </h2>
                <p className="text-xs text-slate-500 mt-1 max-w-3xl">
                  Registre a retirada de insumos feita no dia a dia. Produto, quantidade, destino e justificativa ficam gravados no histórico auditável; por exemplo: 5 KG de farinha T50 para fazer croissant.
                </p>
              </div>
              <Button type="button" variant="outline" size="sm" onClick={() => setActiveTab('inventory')} className="h-9 text-xs gap-1.5">
                <Warehouse className="w-4 h-4" /> Voltar ao estoque
              </Button>
            </div>

            <Card className="border-rose-200 bg-rose-50/40 shadow-xs">
              <CardHeader className="pb-3 border-b border-rose-100">
                <CardTitle className="text-sm text-rose-950">Nova baixa</CardTitle>
                <CardDescription className="text-xs text-rose-900/75">Os campos marcados com * são obrigatórios. O saldo é atualizado assim que a baixa for salva.</CardDescription>
              </CardHeader>
              <CardContent className="pt-4 space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-[minmax(0,2fr)_140px_160px] gap-3">
                  <div>
                    <label className="text-xs font-semibold text-slate-700 block mb-1">Produto / subproduto *</label>
                    <select value={issueProductId} onChange={(event) => setIssueProductId(event.target.value)} className="w-full h-9 rounded-md border border-slate-200 bg-white px-2 text-xs text-slate-800">
                      <option value="">Selecione o item retirado</option>
                      {db.products.slice().sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')).map((product) => (
                        <option key={product.id} value={product.id}>
                          {product.name} • {(product.itemType || 'product') === 'subproduct' ? 'Subproduto' : 'Produto'} • saldo {inventoryBalances.get(product.id) || 0} {product.unit}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="text-xs font-semibold text-slate-700 block mb-1">Quantidade *</label>
                    <Input type="number" min="0.01" step="any" value={issueQuantity} onChange={(event) => setIssueQuantity(event.target.value)} placeholder="5" className="h-9 text-xs bg-white" />
                  </div>
                  <div>
                    <label className="text-xs font-semibold text-slate-700 block mb-1">Data da baixa *</label>
                    <Input type="date" value={issueDate} onChange={(event) => setIssueDate(event.target.value)} className="h-9 text-xs bg-white" />
                  </div>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <label className="text-xs font-semibold text-slate-700 block mb-1">Destino / uso *</label>
                    <Input value={issueDestination} onChange={(event) => setIssueDestination(event.target.value)} placeholder="Ex.: produção de croissant" className="h-9 text-xs bg-white" />
                  </div>
                  <div>
                    <label className="text-xs font-semibold text-slate-700 block mb-1">Justificativa *</label>
                    <Input value={issueReason} onChange={(event) => setIssueReason(event.target.value)} placeholder="Ex.: requisição da produção" className="h-9 text-xs bg-white" />
                  </div>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-[1fr_auto] gap-3 items-end">
                  <div>
                    <label className="text-xs font-semibold text-slate-700 block mb-1">Observação adicional</label>
                    <Textarea value={issueNotes} onChange={(event) => setIssueNotes(event.target.value)} placeholder="Ex.: solicitante, ordem de produção ou observação complementar" className="text-xs min-h-20 bg-white" />
                  </div>
                  <Button type="button" onClick={handleManualIssue} className="h-10 bg-rose-700 hover:bg-rose-800 text-white text-xs gap-1.5">
                    <MinusCircle className="w-4 h-4" /> Registrar baixa
                  </Button>
                </div>
              </CardContent>
            </Card>

            <Card className="border-blue-200 bg-blue-50/30 shadow-xs">
              <CardHeader className="pb-3 border-b border-blue-100">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <CardTitle className="text-sm text-blue-950 flex items-center gap-2"><Package className="w-4 h-4 text-blue-600" /> Cadastro de produtos e subprodutos</CardTitle>
                    <CardDescription className="text-xs text-blue-900/70">Cadastre itens próprios do estoque ou importe uma planilha Excel. Subprodutos podem ser vinculados ao produto de origem.</CardDescription>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <input ref={inventoryCatalogFileInputRef} type="file" accept=".xlsx,.xls,.csv" className="hidden" onChange={handleImportInventoryCatalog} />
                    <Button type="button" variant="outline" size="sm" onClick={() => inventoryCatalogFileInputRef.current?.click()} className="h-8 text-[11px] gap-1.5 border-blue-200 text-blue-700 bg-white hover:bg-blue-50"><Upload className="w-3.5 h-3.5" /> Importar Excel</Button>
                    <Button type="button" variant="outline" size="sm" onClick={() => {
                      const template = '\uFEFFNome;Tipo;Produto Pai;Categoria;Unidade\r\nFarinha T50;produto;;Farinhas;KG\r\nMassa de croissant;subproduto;Farinha T50;Preparos;KG\r\n';
                      const blob = new Blob([template], { type: 'text/csv;charset=utf-8;' });
                      const url = URL.createObjectURL(blob);
                      const anchor = document.createElement('a');
                      anchor.href = url;
                      anchor.download = 'modelo_produtos_subprodutos.csv';
                      anchor.click();
                      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
                      toast.success('Modelo de cadastro baixado. Abra no Excel e salve como .xlsx ou .csv.');
                    }} className="h-8 text-[11px] gap-1.5 border-blue-200 text-blue-700 bg-white hover:bg-blue-50"><Download className="w-3.5 h-3.5" /> Baixar modelo</Button>
                  </div>
                </div>
              </CardHeader>
              <CardContent className="pt-4 space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-[2fr_150px_1.5fr_1fr_100px_auto] gap-2 items-end">
                  <div>
                    <label className="text-[11px] font-semibold text-slate-700 block mb-1">Nome *</label>
                    <Input value={catalogItemName} onChange={(event) => setCatalogItemName(event.target.value)} placeholder="Ex.: Farinha T50" className="h-8 text-xs bg-white" />
                  </div>
                  <div>
                    <label className="text-[11px] font-semibold text-slate-700 block mb-1">Tipo *</label>
                    <select value={catalogItemType} onChange={(event) => { const value = event.target.value as ProductItemType; setCatalogItemType(value); if (value === 'product') setCatalogParentProductId(''); }} className="w-full h-8 rounded-md border border-slate-200 bg-white px-2 text-xs">
                      <option value="product">Produto</option>
                      <option value="subproduct">Subproduto</option>
                    </select>
                  </div>
                  <div>
                    <label className="text-[11px] font-semibold text-slate-700 block mb-1">Produto pai {catalogItemType === 'subproduct' ? '*' : '(opcional)'}</label>
                    <select value={catalogParentProductId} onChange={(event) => setCatalogParentProductId(event.target.value)} disabled={catalogItemType !== 'subproduct'} className="w-full h-8 rounded-md border border-slate-200 bg-white px-2 text-xs disabled:bg-slate-100">
                      <option value="">Selecione o produto de origem</option>
                      {db.products.filter((product) => (product.itemType || 'product') === 'product').sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')).map((product) => <option key={product.id} value={product.id}>{product.name}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="text-[11px] font-semibold text-slate-700 block mb-1">Categoria</label>
                    <select value={catalogItemCategory} onChange={(event) => setCatalogItemCategory(event.target.value)} className="w-full h-8 rounded-md border border-slate-200 bg-white px-2 text-xs">
                      {DEFAULT_CATEGORIES.map((category) => <option key={category} value={category}>{category}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="text-[11px] font-semibold text-slate-700 block mb-1">Unidade</label>
                    <select value={catalogItemUnit} onChange={(event) => setCatalogItemUnit(event.target.value as UnitOfMeasure)} className="w-full h-8 rounded-md border border-slate-200 bg-white px-2 text-xs">
                      {PRODUCT_UNIT_OPTIONS.map((unit) => <option key={unit} value={unit}>{unit}</option>)}
                    </select>
                  </div>
                  <Button type="button" size="sm" onClick={handleCreateInventoryCatalogItem} className="h-8 text-[11px] bg-blue-700 hover:bg-blue-800 text-white gap-1"><Plus className="w-3.5 h-3.5" /> Cadastrar</Button>
                </div>
                <div className="max-h-[34vh] overflow-auto rounded-lg border border-blue-100 bg-white">
                  <table className="w-full min-w-[680px] text-xs text-left">
                    <thead className="sticky top-0 z-10 bg-blue-50 text-[10px] uppercase tracking-wide text-blue-900/70"><tr><th className="px-3 py-2">Item</th><th className="px-3 py-2">Tipo</th><th className="px-3 py-2">Produto pai</th><th className="px-3 py-2">Categoria</th><th className="px-3 py-2">Unidade</th><th className="px-3 py-2 text-right">Saldo</th></tr></thead>
                    <tbody className="divide-y divide-slate-100">
                      {db.products.slice().sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')).map((product) => (
                        <tr key={product.id} className="hover:bg-blue-50/40">
                          <td className="px-3 py-2 font-semibold text-slate-800">{product.name}</td>
                          <td className="px-3 py-2"><Badge variant="outline" className={`text-[10px] ${(product.itemType || 'product') === 'subproduct' ? 'border-violet-200 bg-violet-50 text-violet-700' : 'border-blue-200 bg-blue-50 text-blue-700'}`}>{(product.itemType || 'product') === 'subproduct' ? 'Subproduto' : 'Produto'}</Badge></td>
                          <td className="px-3 py-2 text-slate-500">{product.parentProductId ? productMap.get(product.parentProductId)?.name || 'Não localizado' : '—'}</td>
                          <td className="px-3 py-2 text-slate-500">{product.category}</td>
                          <td className="px-3 py-2 text-slate-500">{product.unit}</td>
                          <td className={`px-3 py-2 text-right font-bold ${(inventoryBalances.get(product.id) || 0) < 0 ? 'text-rose-700' : 'text-slate-800'}`}>{(inventoryBalances.get(product.id) || 0).toLocaleString('pt-BR')} {product.unit}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </CardContent>
            </Card>

            <Card className="border-slate-200 bg-white shadow-xs">
              <CardHeader className="pb-3 border-b border-slate-100"><CardTitle className="text-sm text-slate-900">Histórico de baixas</CardTitle><CardDescription className="text-xs">Cada lançamento preserva item, quantidade, destino, justificativa, responsável e data.</CardDescription></CardHeader>
              <CardContent className="p-0">
                {recentInventoryMovements.filter((movement) => movement.movementType === 'manual_issue').length === 0 ? <p className="text-sm text-slate-500 py-7 text-center">Ainda não há baixas manuais registradas.</p> : (
                  <div className="max-h-[48vh] overflow-auto"><table className="w-full min-w-[900px] text-xs text-left"><thead className="sticky top-0 z-10 bg-slate-50 text-[10px] uppercase tracking-wide text-slate-500"><tr><th className="px-3 py-2">Data</th><th className="px-3 py-2">Produto / subproduto</th><th className="px-3 py-2 text-right">Quantidade</th><th className="px-3 py-2">Destino</th><th className="px-3 py-2">Justificativa</th><th className="px-3 py-2">Responsável</th></tr></thead><tbody>{recentInventoryMovements.filter((movement) => movement.movementType === 'manual_issue').map((movement) => <tr key={movement.id} className="border-t border-slate-100 hover:bg-slate-50"><td className="px-3 py-2 text-slate-500">{movement.movementDate.split('-').reverse().join('/')}</td><td className="px-3 py-2 font-semibold text-slate-800">{movement.productName}</td><td className="px-3 py-2 text-right font-bold text-rose-700">{Math.abs(movement.quantityDelta).toLocaleString('pt-BR')} {movement.unit}</td><td className="px-3 py-2 text-slate-700">{movement.destination || '—'}</td><td className="px-3 py-2 text-slate-600">{movement.reason || movement.notes || '—'}{movement.notes && movement.reason ? ` • ${movement.notes}` : ''}</td><td className="px-3 py-2 text-slate-500">{movement.createdByName || '—'}</td></tr>)}</tbody></table></div>
                )}
              </CardContent>
            </Card>
          </div>
        )}

        {/* ABA 3: CADASTRO DE PRODUTOS                              */}
        {/* ======================================================== */}
        {activeTab === 'products' && (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-slate-900">Catálogo de Produtos</h2>
                <p className="text-xs text-slate-500">
                  Produtos aprovados entram no catálogo; novos cadastros ficam pendentes até sua revisão. Dê duplo clique em nome, categoria, unidade ou fornecedores para editar direto na tabela.
                </p>
              </div>

              <div className="flex items-center gap-2">
                <input
                  ref={pendingImportInputRef}
                  type="file"
                  accept=".json,application/json,text/plain,application/octet-stream,*/*"
                  className="hidden"
                  onChange={handleImportPendingSuggestions}
                />
                <Button
                  onClick={() => pendingImportInputRef.current?.click()}
                  variant="outline"
                  size="sm"
                  className="text-xs gap-1.5 h-9 border-amber-300 text-amber-800 bg-amber-50 hover:bg-amber-100"
                >
                  <Upload className="w-4 h-4" />
                  <span>Importar Sugestões</span>
                </Button>
                <Button
                  onClick={handleExportPendingSuggestions}
                  variant="outline"
                  size="sm"
                  disabled={db.pendingProductSuggestions.length === 0}
                  className="text-xs gap-1.5 h-9 border-amber-300 text-amber-800 bg-amber-50 hover:bg-amber-100"
                >
                  <Download className="w-4 h-4" />
                  <span>Exportar Pendentes ({db.pendingProductSuggestions.length})</span>
                </Button>
                <Button
                  onClick={() => setIsProductModalOpen(true)}
                  size="sm"
                  className="bg-blue-600 hover:bg-blue-700 text-white text-xs gap-1.5 h-9 shadow-xs"
                >
                  <Plus className="w-4 h-4" />
                  <span>Novo Produto</span>
                </Button>
              </div>
            </div>

            {db.pendingProductSuggestions.length > 0 && (
              <Card className="border-amber-200 bg-amber-50/60 shadow-xs">
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm text-amber-950 flex items-center gap-2">
                    <Sparkles className="w-4 h-4 text-amber-700" />
                    Produtos aguardando sua aprovação ({db.pendingProductSuggestions.length})
                  </CardTitle>
                  <CardDescription className="text-xs text-amber-900/70">
                    Revise nome, unidade e fornecedores antes de incluir cada item no catálogo definitivo.
                  </CardDescription>
                </CardHeader>
                <CardContent className="pt-0 space-y-2">
                  {db.pendingProductSuggestions.map((suggestion) => (
                    <div key={suggestion.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-200 bg-white/80 px-3 py-2">
                      <div>
                        <div className="text-sm font-semibold text-slate-900">{suggestion.name}</div>
                        <div className="text-xs text-slate-600">
                          {suggestion.category} • {suggestion.unit} • {suggestion.supplierIds.length} fornecedor(es) indicado(s)
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <Button size="sm" onClick={() => openSuggestionReview(suggestion)} className="h-8 text-xs bg-emerald-700 hover:bg-emerald-800 text-white">
                          Revisar e Aprovar
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => handleRejectSuggestion(suggestion.id)} className="h-8 text-xs text-rose-700 hover:bg-rose-50">
                          Rejeitar
                        </Button>
                      </div>
                    </div>
                  ))}
                </CardContent>
              </Card>
            )}

            {/* Filtros e Busca */}
            <div className="bg-white p-3 rounded-xl border border-slate-200 shadow-xs flex flex-wrap items-center justify-between gap-3">
              <div className="relative flex-1 min-w-[240px]">
                <Search className="w-4 h-4 absolute left-3 top-3 text-slate-400" />
                <Input
                  type="text"
                  placeholder="Buscar produto por nome..."
                  value={productSearch}
                  onChange={(e) => setProductSearch(e.target.value)}
                  className="pl-9 h-9 text-xs bg-slate-50 border-slate-200"
                />
              </div>

              <div className="flex items-center gap-2 text-xs">
                <span className="text-slate-500">Filtrar Setor:</span>
                <select
                  value={categoryFilter}
                  onChange={(e) => setCategoryFilter(e.target.value)}
                  className="bg-slate-50 border border-slate-200 rounded-md py-1.5 px-2 text-slate-700 text-xs"
                >
                  <option value="TODAS">Todos os Setores</option>
                  {DEFAULT_CATEGORIES.map((c) => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                </select>
              </div>
            </div>

            {/* Tabela de Produtos */}
            <Card className="border-slate-200 bg-white shadow-xs overflow-hidden">
              <div className="max-h-[70vh] overflow-auto">
                <table className="w-full text-xs text-left">
                  <thead className="sticky top-0 z-20 bg-slate-50 text-slate-600 uppercase text-[10px] tracking-wider border-b border-slate-200 shadow-sm">
                    <tr>
                      <th className="px-4 py-3">Produto</th>
                      <th className="px-3 py-3">Setor / Categoria</th>
                      <th className="px-3 py-3 text-center">Unidade</th>
                      <th className="px-3 py-3">Fornecedores de Cotação</th>
                      <th className="px-3 py-3 text-center">Última Compra</th>
                      <th className="px-3 py-3 text-center">Último Preço</th>
                      <th className="px-3 py-3 text-center">Ações</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredProducts.map((p) => {
                      const last = getLastPurchase(p);
                      const linkedSuppliers = getSupplierIdsForProduct(db, p.id)
                        .map((supplierId) => supplierMap.get(supplierId))
                        .filter(Boolean) as Supplier[];

                      return (
                        <tr key={p.id} className="hover:bg-slate-50 transition-colors">
                          {renderProductEditableCell(
                            p,
                            'name',
                            <div className="flex items-center gap-2">
                              <span>{p.name}</span>
                              {p.takeatSku && (
                                <Badge variant="outline" className="text-[10px] bg-indigo-50 text-indigo-700 border-indigo-200">
                                  SKU: {p.takeatSku}
                                </Badge>
                              )}
                            </div>,
                            'px-4 font-semibold text-slate-900 text-sm'
                          )}

                          {renderProductEditableCell(
                            p,
                            'category',
                            <Badge variant="outline" className="text-[11px] font-normal text-slate-700 bg-slate-50">{p.category}</Badge>
                          )}

                          {renderProductEditableCell(
                            p,
                            'unit',
                            <span className="font-semibold text-slate-700 bg-slate-100 px-2 py-0.5 rounded text-xs">{p.unit}</span>,
                            'text-center'
                          )}

                          {renderProductEditableCell(
                            p,
                            'suppliers',
                            linkedSuppliers.length > 0 ? (
                              <div className="flex flex-wrap gap-1">
                                {linkedSuppliers.map((supplier) => (
                                  <Badge key={supplier.id} variant="outline" className="text-[10px] bg-emerald-50 text-emerald-800 border-emerald-200">
                                    {supplier.name}
                                  </Badge>
                                ))}
                              </div>
                            ) : (
                              <span className="text-slate-400 italic">Não vinculado</span>
                            ),
                            'font-medium'
                          )}

                          <td className="px-3 py-3 text-center text-slate-600">
                            {last ? (
                              <span>{last.quantityBought ?? '-'} {p.unit}</span>
                            ) : (
                              <span className="text-slate-300">-</span>
                            )}
                          </td>

                          <td className="px-3 py-3 text-center font-bold text-slate-800">
                            {last?.pricePaid ? (
                              <span>R$ {last.pricePaid.toFixed(2)}</span>
                            ) : (
                              <span className="text-slate-300">-</span>
                            )}
                          </td>

                          <td className="px-3 py-3 text-center">
                            <div className="flex items-center justify-center gap-1.5">
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => handleAddManualProductToOrder(p)}
                                className="h-7 px-2 text-[11px] text-blue-700 hover:bg-blue-50"
                                title="Incluir na lista dinâmica"
                              >
                                + Pedido
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => handleDeleteProduct(p.id)}
                                className="h-7 w-7 p-0 text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </Button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </Card>

          </div>
        )}

        {/* ======================================================== */}
        {/* ABA 3: FORNECEDORES                                      */}
        {/* ======================================================== */}
        {activeTab === 'suppliers' && (
          <div className="space-y-6">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                  <Users className="w-5 h-5 text-blue-600" />
                  Cadastro de Fornecedores
                </h2>
                <p className="text-xs text-slate-500 mt-1 max-w-2xl">
                  Mantenha contatos e condições comerciais em uma tabela única. O CSV baixado pode ser aberto no Excel e reenviado depois para atualizar os cadastros.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={supplierFileInputRef}
                  type="file"
                  accept=".csv,text/csv"
                  className="hidden"
                  onChange={handleImportSuppliersCsv}
                />
                <Button
                  onClick={() => {
                    if (supplierFileInputRef.current) {
                      supplierFileInputRef.current.value = '';
                      supplierFileInputRef.current.click();
                    }
                  }}
                  variant="outline"
                  size="sm"
                  className="h-9 text-xs gap-1.5 border-slate-300"
                >
                  <Upload className="w-4 h-4 text-slate-600" />
                  Importar CSV
                </Button>
                <Button
                  onClick={handleExportSuppliersCsv}
                  variant="outline"
                  size="sm"
                  className="h-9 text-xs gap-1.5 border-slate-300"
                >
                  <Download className="w-4 h-4 text-slate-600" />
                  Baixar CSV
                </Button>
                <Button
                  onClick={() => openSupplierModal()}
                  size="sm"
                  className="h-9 text-xs gap-1.5 bg-blue-600 hover:bg-blue-700 text-white"
                >
                  <Plus className="w-4 h-4" />
                  Novo Fornecedor
                </Button>
              </div>
            </div>

            <Card className="border-slate-200 bg-white shadow-xs">
              <CardHeader className="pb-3 border-b border-slate-100">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <CardTitle className="text-sm text-slate-900">Fornecedores cadastrados ({db.suppliers.length})</CardTitle>
                    <CardDescription className="text-xs mt-0.5">
                      {filteredSuppliers.length} registro(s) exibido(s). Dê duplo clique em qualquer célula para editar diretamente ou use Editar para abrir o formulário completo.
                    </CardDescription>
                  </div>
                  <div className="relative w-full sm:w-80">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                    <Input
                      value={supplierSearch}
                      onChange={(e) => setSupplierSearch(e.target.value)}
                      placeholder="Buscar por nome, contato ou condição..."
                      className="pl-9 h-9 text-xs bg-white"
                    />
                  </div>
                </div>
              </CardHeader>
              <CardContent className="p-0">
                <div className="max-h-[70vh] overflow-auto">
                    <table className="w-full min-w-[1280px] text-xs text-left">
                      <thead className="sticky top-0 z-30 bg-slate-50 text-slate-600 uppercase text-[10px] tracking-wider border-b border-slate-200 shadow-sm">
                        <tr>
                        <th className="px-4 py-3 min-w-[220px]">Fornecedor</th>
                        <th className="px-3 py-3 min-w-[170px]">CNPJ / CPF</th>
                        <th className="px-3 py-3 min-w-[150px]">Contato</th>
                        <th className="px-3 py-3 min-w-[145px]">WhatsApp / Telefone</th>
                        <th className="px-3 py-3 min-w-[210px]">E-mail</th>
                        <th className="px-3 py-3 min-w-[170px]">Condição de pagamento</th>
                        <th className="px-3 py-3 min-w-[170px]">Forma de pagamento</th>
                        <th className="px-3 py-3 min-w-[190px]">Prazo de entrega</th>
                        <th className="sticky right-0 z-20 w-[160px] min-w-[160px] px-3 py-3 text-center bg-slate-50 shadow-[-8px_0_12px_-12px_rgba(15,23,42,0.45)]">Ações</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredSuppliers.map((supplier) => (
                        <tr key={supplier.id} className="group hover:bg-slate-50/80 transition-colors">
                          {renderSupplierEditableCell(supplier, 'name', '!px-4 font-semibold text-slate-900')}
                          {renderSupplierEditableCell(supplier, 'taxDocument', 'font-mono')}
                          {renderSupplierEditableCell(supplier, 'contactName')}
                          {renderSupplierEditableCell(supplier, 'phone', 'font-mono')}
                          {renderSupplierEditableCell(supplier, 'email')}
                          {renderSupplierEditableCell(supplier, 'paymentCondition')}
                          {renderSupplierEditableCell(supplier, 'paymentMethod')}
                          {renderSupplierEditableCell(supplier, 'deliveryDeadline')}
                          <td className="sticky right-0 z-10 w-[160px] min-w-[160px] px-3 py-3 bg-white group-hover:bg-slate-50 shadow-[-8px_0_12px_-12px_rgba(15,23,42,0.45)]">
                            <div className="flex items-center justify-center gap-1">
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => openSupplierModal(supplier)}
                                className="h-7 px-2 text-xs text-blue-700 hover:bg-blue-50"
                              >
                                Editar
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => handleDeleteSupplier(supplier.id)}
                                className="h-7 px-2 text-[11px] text-slate-500 hover:text-rose-600 hover:bg-rose-50"
                                title="Excluir fornecedor"
                              >
                                <Trash2 className="w-3.5 h-3.5 mr-1" /> Excluir
                              </Button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {filteredSuppliers.length === 0 && (
                  <p className="text-sm text-slate-500 py-10 text-center">Nenhum fornecedor encontrado.</p>
                )}
              </CardContent>
            </Card>
          </div>
        )}

        {/* ======================================================== */}
        {/* ABA 4: HISTÓRICO DE PREÇOS PAGOS                         */}
        {/* ======================================================== */}
        {activeTab === 'history' && (
          <div className="space-y-6">
            <div>
              <h2 className="text-base font-bold text-slate-900">Históricos de compras</h2>
              <p className="text-xs text-slate-500">
                Consulte preços pagos organizados por produto ou pedidos finalizados organizados por fornecedor.
              </p>
            </div>

            <div className="inline-flex w-full sm:w-auto rounded-lg border border-slate-200 bg-white p-1 shadow-xs">
              <button
                type="button"
                onClick={() => setHistoryView('prices')}
                className={`flex-1 sm:flex-none px-3 py-2 rounded-md text-xs font-semibold transition-colors ${historyView === 'prices' ? 'bg-blue-600 text-white shadow-xs' : 'text-slate-600 hover:bg-slate-50'}`}
              >
                <History className="w-3.5 h-3.5 inline-block mr-1.5 -mt-0.5" />
                Preços por produto
              </button>
              <button
                type="button"
                onClick={() => setHistoryView('orders')}
                className={`flex-1 sm:flex-none px-3 py-2 rounded-md text-xs font-semibold transition-colors ${historyView === 'orders' ? 'bg-emerald-600 text-white shadow-xs' : 'text-slate-600 hover:bg-slate-50'}`}
              >
                <Building2 className="w-3.5 h-3.5 inline-block mr-1.5 -mt-0.5" />
                Pedidos por fornecedor
              </button>
              <button
                type="button"
                onClick={() => setHistoryView('quotes')}
                className={`flex-1 sm:flex-none px-3 py-2 rounded-md text-xs font-semibold transition-colors ${historyView === 'quotes' ? 'bg-indigo-600 text-white shadow-xs' : 'text-slate-600 hover:bg-slate-50'}`}
              >
                <Send className="w-3.5 h-3.5 inline-block mr-1.5 -mt-0.5" />
                Cotações convertidas
              </button>
            </div>

            <Card className="border-slate-200 bg-white shadow-xs">
              <CardContent className="p-3">
                <div className="flex flex-wrap items-end gap-3">
                  <div className="min-w-[220px] flex-1">
                    <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500 mb-1">Filtrar por requisitante</label>
                    <select
                      value={historyRequesterFilter}
                      onChange={(event) => setHistoryRequesterFilter(event.target.value)}
                      className="w-full h-9 rounded-md border border-slate-200 bg-white px-2 text-xs text-slate-700"
                    >
                      <option value="">Todos os requisitantes</option>
                      {historyRequesterOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                    </select>
                  </div>
                  <div className="min-w-[220px] flex-1">
                    <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500 mb-1">Filtrar por comprador</label>
                    <select
                      value={historyBuyerFilter}
                      onChange={(event) => setHistoryBuyerFilter(event.target.value)}
                      className="w-full h-9 rounded-md border border-slate-200 bg-white px-2 text-xs text-slate-700"
                    >
                      <option value="">Todos os compradores</option>
                      {historyBuyerOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                    </select>
                  </div>
                  {(historyRequesterFilter || historyBuyerFilter) && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => { setHistoryRequesterFilter(''); setHistoryBuyerFilter(''); }}
                      className="h-9 text-xs"
                    >
                      Limpar filtros
                    </Button>
                  )}
                </div>
                <p className="text-[11px] text-slate-500 mt-2">Os filtros se aplicam às visões de preços por produto e pedidos por fornecedor. O histórico de cotações convertidas exibe todas as conversões.</p>
              </CardContent>
            </Card>

            {historyView === 'quotes' && convertedQuoteRequests.length > 0 && (
              <Card className="border-indigo-200 bg-indigo-50/40 shadow-xs">
                <CardHeader className="pb-3 border-b border-indigo-100">
                  <CardTitle className="text-sm text-indigo-950 flex items-center gap-2">
                    <Send className="w-4 h-4 text-indigo-700" /> Histórico de cotações convertidas
                    <Badge variant="outline" className="border-indigo-200 bg-white text-indigo-700">{convertedQuoteRequests.length}</Badge>
                  </CardTitle>
                  <CardDescription className="text-xs text-indigo-900/75">Estas cotações foram consumidas por um pedido de compra. Elas permanecem disponíveis para auditoria e não voltam para a tela de cotações abertas.</CardDescription>
                </CardHeader>
                <CardContent className="pt-3 space-y-2">
                  {convertedQuoteRequests.map((request) => {
                    const supplier = supplierMap.get(request.supplierId);
                    const purchaseOrder = request.convertedPurchaseOrderId
                      ? db.purchaseOrders.find((order) => order.id === request.convertedPurchaseOrderId)
                      : undefined;
                    return (
                      <div key={request.id} className="rounded-lg border border-indigo-100 bg-white p-3">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="min-w-0">
                            <p className="text-sm font-bold text-slate-900">{supplier?.name || 'Fornecedor não encontrado'}</p>
                            <p className="mt-1 text-[11px] text-slate-500">Cotação de {new Date(request.sentAt || request.createdAt).toLocaleString('pt-BR')} • {request.items.length} item(ns)</p>
                            {purchaseOrder && <p className="mt-1 text-[11px] text-slate-600">Pedido: <strong>{purchaseOrder.weekLabel}</strong> • {purchaseOrder.orderDate} • R$ {purchaseOrder.totalAmount.toFixed(2)}</p>}
                          </div>
                          <Badge variant="outline" className="shrink-0 border-emerald-200 bg-emerald-50 text-emerald-700 text-[10px]">Convertida em pedido</Badge>
                        </div>
                        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2">
                          <span className="text-[11px] text-slate-500">Status preservado no Supabase e no histórico local.</span>
                          {purchaseOrder && <Button type="button" variant="outline" size="sm" onClick={() => setHistoryView('orders')} className="h-8 text-[11px] border-emerald-200 text-emerald-700 hover:bg-emerald-50">Ver pedido registrado</Button>}
                        </div>
                      </div>
                    );
                  })}
                </CardContent>
              </Card>
            )}

            {historyView === 'quotes' && convertedQuoteRequests.length === 0 && (
              <Card className="p-10 text-center border-dashed border-indigo-300 bg-indigo-50/40">
                <Send className="w-8 h-8 mx-auto text-indigo-600 mb-3" />
                <p className="text-sm font-semibold text-slate-800">Nenhuma cotação convertida em pedido ainda.</p>
                <p className="text-xs text-slate-600 max-w-lg mx-auto mt-1">Quando você confirmar um pedido originado de uma cotação, ela será retirada das cotações abertas e aparecerá aqui com o status de conversão.</p>
              </Card>
            )}

            {historyView === 'orders' && filteredPurchaseOrderCount > 0 && (
              <Card className="border-emerald-200 bg-emerald-50/40 shadow-xs">
                <CardHeader className="pb-3 border-b border-emerald-100">
                  <CardTitle className="text-sm text-emerald-950">Pedidos realizados por fornecedor</CardTitle>
                  <CardDescription className="text-xs text-emerald-800">
                    Registro do pedido original, dos ajustes negociados e do valor efetivamente lançado nos históricos.
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-4 pt-3">
                  {purchaseOrdersBySupplier.map(({ supplierId, supplier, orders }) => (
                    <div key={supplierId} className="rounded-lg border border-emerald-200 bg-white overflow-hidden">
                      <div className="flex flex-wrap items-center justify-between gap-2 bg-emerald-50 px-3 py-2.5 border-b border-emerald-100">
                        <div>
                          <p className="text-sm font-bold text-emerald-950">{supplier?.name || 'Fornecedor não informado'}</p>
                        <p className="text-[11px] text-emerald-800">{orders.length} pedido(s) registrado(s) • {orders.reduce((total, order) => total + order.items.length, 0)} item(ns) no filtro</p>
                      </div>
                        <span className="text-xs font-bold text-emerald-800">R$ {orders.filter((order) => order.orderStatus !== 'cancelled').reduce((total, order) => total + order.items.reduce((sum, item) => sum + item.quantityBought * (item.pricePaid || 0), 0), 0).toFixed(2)} acumulado ativo</span>
                      </div>
                      <div className="space-y-3 p-3">
                        {orders.map((order) => {
                          const isCancelled = order.orderStatus === 'cancelled';
                          const receiptStatus = receiptStatusByOrderId.get(order.id) || order.receiptStatus;
                          return (
                          <div key={order.id} className={`rounded-lg border p-3 space-y-2 ${isCancelled ? 'border-rose-200 bg-rose-50/30' : 'border-slate-200 bg-white'}`}>
                            <div className="flex flex-wrap items-start justify-between gap-2">
                              <div>
                                <div className="flex flex-wrap items-center gap-2"><p className={`text-xs font-bold ${isCancelled ? 'text-rose-950' : 'text-slate-900'}`}>
                                  {order.weekLabel} <span className="font-normal text-slate-400">({order.orderDate})</span>
                                </p>{order.source === 'regularization' && <Badge variant="outline" className="border-purple-200 bg-purple-50 text-[10px] text-purple-700">Regularização NF-e</Badge>}{isCancelled ? <Badge variant="outline" className="border-rose-200 bg-rose-50 text-[10px] text-rose-700">Cancelado</Badge> : <Badge variant="outline" className={`text-[10px] ${receiptStatusClass(receiptStatus)}`}>{receiptStatusLabel(receiptStatus)}</Badge>}</div>
                                <p className="text-[11px] text-slate-500">
                              {order.items.length} item(s) • {order.source === 'manual' ? 'compra manual' : order.source === 'operational' ? 'lista dinâmica' : order.source === 'regularization' ? 'regularização fiscal' : 'compra antiga da semana'} • registrado em {new Date(order.recordedAt).toLocaleDateString('pt-BR')}
                                </p>
                                {order.source === 'regularization' && order.regularizationReason && (
                                  <p className="mt-1 text-[11px] text-purple-800">
                                    <strong>Justificativa da regularização:</strong> {order.regularizationReason}
                                  </p>
                                )}
                                {isCancelled && <p className="mt-1 text-[11px] text-rose-800"><strong>Motivo:</strong> {order.cancellationReason || 'não informado'}{order.cancelledByName && <> • cancelado por {order.cancelledByName}</>}{order.cancelledAt && <> • {new Date(order.cancelledAt).toLocaleString('pt-BR')}</>}</p>}
                              </div>
                              <div className="flex items-center gap-2">
                                <p className={`text-sm font-bold ${isCancelled ? 'text-rose-800' : 'text-emerald-800'}`}>R$ {order.items.reduce((sum, item) => sum + item.quantityBought * (item.pricePaid || 0), 0).toFixed(2)}</p>
                                {!isCancelled && <>
                                  <Button type="button" variant="ghost" size="sm" onClick={() => handleOpenPurchaseEdit(order)} className="h-8 px-2 text-[11px] text-indigo-700 hover:bg-indigo-50" title="Alterar unidade e quantidade do pedido">
                                    <Pencil className="w-3.5 h-3.5 mr-1" /> Editar
                                  </Button>
                                  <Button type="button" variant="ghost" size="sm" onClick={() => handleOpenCancelPurchase(order)} className="h-8 px-2 text-[11px] text-rose-700 hover:bg-rose-50" title="Cancelar pedido e informar o motivo">
                                    <XCircle className="w-3.5 h-3.5 mr-1" /> Cancelar
                                  </Button>
                                  <Button type="button" variant="ghost" size="sm" onClick={() => setReopenPurchaseTarget(order)} className="h-8 px-2 text-[11px] text-blue-700 hover:bg-blue-50">
                                    <RotateCcw className="w-3.5 h-3.5 mr-1" /> Reabrir
                                  </Button>
                                  <Button type="button" variant="ghost" size="sm" onClick={() => setDeletePurchaseTarget(order)} className="h-8 px-2 text-[11px] text-rose-700 hover:bg-rose-50">
                                    <Trash2 className="w-3.5 h-3.5 mr-1" /> Excluir
                                  </Button>
                                </>}
                              </div>
                            </div>
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                              {order.items.map((item) => (
                                <div key={`${order.id}_${item.productId}`} className="rounded-md bg-slate-50 px-2.5 py-2 text-[11px]">
                                  <div className="flex items-start justify-between gap-2">
                                    <span className="font-semibold text-slate-800">{item.productName}</span>
                                    <span className="whitespace-nowrap font-bold text-slate-700">
                                      {item.quantityBought} {item.unit} × {item.pricePaid !== undefined ? `R$ ${item.pricePaid.toFixed(2)}` : 'sem preço'}
                                    </span>
                                  </div>
                                  <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-slate-500">
                                    <span>Requisitante: {item.requesterName || item.requesterId || 'não informado'}</span>
                                    <span>Comprador: {item.buyerName || buyerOptions.find((buyer) => buyer.id === item.buyerId)?.name || item.buyerId || 'não informado'}</span>
                                    {item.quantityRequested !== undefined && item.quantityRequested !== item.quantityBought && (
                                      <span>Solicitada: {item.quantityRequested} {item.unit}</span>
                                    )}
                                  </div>
                                </div>
                              ))}
                            </div>
                          </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </CardContent>
              </Card>
            )}

            {historyView === 'orders' && filteredPurchaseOrderCount === 0 && (
              <Card className="p-10 text-center border-dashed border-emerald-300 bg-emerald-50/40">
                <Building2 className="w-8 h-8 mx-auto text-emerald-600 mb-3" />
                <p className="text-sm font-semibold text-slate-800">{db.purchaseOrders.length > 0 ? 'Nenhum pedido corresponde aos filtros.' : 'Nenhum pedido finalizado ainda.'}</p>
                <p className="text-xs text-slate-600 max-w-lg mx-auto mt-1">{db.purchaseOrders.length > 0 ? 'Ajuste ou limpe os filtros de requisitante e comprador.' : 'Quando uma compra for fechada, ela aparecerá aqui agrupada pelo fornecedor.'}</p>
              </Card>
            )}

            {historyView === 'prices' && <div className="space-y-4">
              {db.products.map((prod) => {
                if (!prod.history || prod.history.length === 0) return null;
                const matchesIdentity = (filter: string, id?: string, name?: string) =>
                  !filter || filter === id || filter === name;
                const orderedHistory = sortPurchaseHistory(prod.history).filter((entry) =>
                  matchesIdentity(historyRequesterFilter, entry.requesterId, entry.requesterName) &&
                  matchesIdentity(historyBuyerFilter, entry.buyerId, entry.buyerName)
                );
                if (orderedHistory.length === 0) return null;
                const last = orderedHistory[0];
                const prev = orderedHistory[1];
                const change = calculatePriceChange(last?.pricePaid, prev?.pricePaid);

                return (
                  <Card key={prod.id} className="border-slate-200 bg-white shadow-xs">
                    <CardHeader className="py-3 px-4 bg-slate-50/70 border-b border-slate-100 flex flex-row items-center justify-between">
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-slate-900 text-sm">{prod.name}</span>
                        <Badge variant="outline" className="text-[10px] bg-white text-slate-600">
                          {prod.category}
                        </Badge>
                        <span className="text-xs text-slate-500 font-medium">({prod.unit})</span>
                      </div>

                      <div className="flex items-center gap-3">
                        {change.trend === 'up' && (
                          <Badge className="bg-rose-100 text-rose-700 border-none text-xs font-semibold gap-1">
                            <TrendingUp className="w-3.5 h-3.5" /> Última variação: +{change.percentage.toFixed(1)}%
                          </Badge>
                        )}
                        {change.trend === 'down' && (
                          <Badge className="bg-emerald-100 text-emerald-700 border-none text-xs font-semibold gap-1">
                            <TrendingDown className="w-3.5 h-3.5" /> Última variação: {change.percentage.toFixed(1)}%
                          </Badge>
                        )}
                        <span className="text-xs text-slate-500">
                          Último preço: <strong>R$ {last?.pricePaid?.toFixed(2) || '0.00'}</strong>
                        </span>
                      </div>
                    </CardHeader>

                    <CardContent className="p-0">
                      <table className="w-full text-xs text-left">
                        <thead className="bg-white text-slate-500 border-b border-slate-100 text-[10px] uppercase">
                          <tr>
                            <th className="px-4 py-2">Semana / Data</th>
                            <th className="px-4 py-2 text-center">Quantidade Final</th>
                            <th className="px-4 py-2 text-center">Preço Unitário Pago</th>
                            <th className="px-4 py-2">Fornecedor</th>
                            <th className="px-4 py-2">Requisitante / Comprador</th>
                            <th className="px-4 py-2 text-right">Total da Linha</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {orderedHistory.map((h) => {
                            const lineTotal = (h.quantityBought || 0) * (h.pricePaid || 0);
                            return (
                              <tr key={h.id} className="hover:bg-slate-50">
                                <td className="px-4 py-2 font-medium text-slate-800">
                                  {h.weekLabel} <span className="text-slate-400 text-[11px]">({h.date})</span>
                                </td>
                                <td className="px-4 py-2 text-center text-slate-700">
                                  {h.quantityBought !== undefined ? (
                                    <div>
                                      <div>{h.quantityBought} {prod.unit}</div>
                                      {h.quantityRequested !== undefined && h.quantityRequested !== h.quantityBought && (
                                        <div className="text-[10px] text-slate-400">solicitada: {h.quantityRequested} {prod.unit}</div>
                                      )}
                                    </div>
                                  ) : '-'}
                                </td>
                                <td className="px-4 py-2 text-center font-bold text-slate-900">
                                  {h.pricePaid !== undefined ? `R$ ${h.pricePaid.toFixed(2)}` : '-'}
                                </td>
                                <td className="px-4 py-2 text-slate-600">
                                  {h.supplierId ? (supplierMap.get(h.supplierId)?.name || h.supplierId) : '-'}
                                </td>
                                <td className="px-4 py-2 text-slate-600">
                                  <div>Req.: {h.requesterName || h.requesterId || 'não informado'}</div>
                                  <div>Comp.: {h.buyerName || buyerOptions.find((buyer) => buyer.id === h.buyerId)?.name || h.buyerId || 'não informado'}</div>
                                </td>
                                <td className="px-4 py-2 text-right text-slate-700 font-semibold">
                                  {lineTotal > 0 ? `R$ ${lineTotal.toFixed(2)}` : '-'}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </CardContent>
                  </Card>
                );
              })}
              {db.products.every((product) => !product.history?.length) && (
                <Card className="p-10 text-center border-dashed border-blue-300 bg-blue-50/40">
                  <History className="w-8 h-8 mx-auto text-blue-600 mb-3" />
                  <p className="text-sm font-semibold text-slate-800">Nenhum preço pago registrado ainda.</p>
                  <p className="text-xs text-slate-600 max-w-lg mx-auto mt-1">Os preços aparecerão por produto depois que uma compra for finalizada.</p>
                </Card>
              )}
            </div>}
          </div>
        )}

        {/* ======================================================== */}
        {/* ABA 6: INTEGRAÇÃO TAKEAT / NF-E RECEBIDAS                */}
        {/* ======================================================== */}
        {activeTab === 'takeat' && (
          <TakeatIntegrationSection
            db={db}
            onUpdateDb={(newDb) => {
              setDb(newDb);
            }}
            currentUserId={user?.id}
            currentUserName={user?.name || user?.email}
          />
        )}

        {activeTab === 'lancamentos' && (
          <NfeLaunchSection
            db={db}
            onUpdateDb={(newDb) => setDb(newDb)}
            currentUserId={user?.id}
            currentUserName={user?.name || user?.email}
          />
        )}

      </main>

      {/* MODAL: CONFIRMAÇÃO DE RECEBIMENTO */}
      <Dialog open={isReceiptModalOpen} onOpenChange={(open) => { setIsReceiptModalOpen(open); if (!open) setReceiptTarget(null); }}>
        <DialogContent className="sm:max-w-[1120px] max-h-[92vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base text-amber-950"><ClipboardCheck className="w-5 h-5 text-amber-600" /> Confirmar recebimento</DialogTitle>
            <p className="text-xs text-slate-500">Ajuste quantidades e valores conferidos. Somente ao confirmar os itens recebidos serão lançados no estoque.</p>
          </DialogHeader>
          {receiptTarget && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs">
                <div><span className="text-slate-500">Fornecedor</span><p className="font-bold text-amber-950">{supplierMap.get(receiptTarget.supplierId || receiptTarget.items[0]?.supplierId)?.name || 'Não informado'}</p></div>
                <div><label className="text-slate-500 block mb-1">Data do recebimento</label><Input type="date" value={receiptDate} onChange={(event) => setReceiptDate(event.target.value)} className="h-8 text-xs bg-white" /></div>
              </div>
              <div className="space-y-3">
                {receiptItems.map((item) => {
                  const key = receiptLineKey(item);
                  const orderItem = getOrderLineForReceiptItem(item);
                  const alreadyReceived = getPurchaseOrderLineReceivedQuantities(db, receiptTarget).get(key) || 0;
                  const remaining = Math.max(0, (orderItem?.quantityBought || item.quantityOrdered) - alreadyReceived);
                  const quantityText = receiptQuantityDrafts[key] ?? String(item.quantityReceived).replace('.', ',');
                  const quantity = parseBrazilianNumber(quantityText) ?? 0;
                  const orderFactor = parseConversionFactor(receiptOrderFactorDrafts[key], item.orderConversionFactor);
                  const stockFactor = parseConversionFactor(receiptStockFactorDrafts[key], item.stockConversionFactor);
                  const totalDraft = receiptLineTotalDrafts[key] || '';
                  const explicitTotal = parseBrazilianNumber(totalDraft);
                  const unitPrice = parseBrazilianNumber(receiptPriceDrafts[key] || '') ?? item.receivedUnitPrice;
                  const computedTotal = explicitTotal ?? (unitPrice === undefined ? undefined : quantity * unitPrice);
                  const orderName = orderItem?.productName || item.productName;
                  const productQuery = (receiptProductSearchDrafts[key] || '').trim().toLocaleLowerCase('pt-BR');
                  const matchingProducts = db.products
                    .filter((product) => product.id === item.productId || !productQuery || product.name.toLocaleLowerCase('pt-BR').includes(productQuery))
                    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR', { sensitivity: 'base' }));
                  return <div key={key} className="rounded-xl border border-slate-200 bg-white p-3 sm:p-4 shadow-sm">
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-bold uppercase tracking-wide text-slate-700">Linha do pedido</span>
                        <Badge variant="outline" className={`px-1.5 py-0 text-[10px] ${receiptItemStatusClass(alreadyReceived, orderItem?.quantityBought || item.quantityOrdered)}`}>{receiptItemStatusLabel(alreadyReceived, orderItem?.quantityBought || item.quantityOrdered)}</Badge>
                      </div>
                      <p className="text-[11px] text-slate-500">Pedido: <strong>{orderItem?.quantityBought || item.quantityOrdered} {orderItem?.unit || item.unit}</strong> · Já recebido: <strong className="text-blue-700">{alreadyReceived} {orderItem?.unit || item.unit}</strong> · Restante: <strong>{remaining} {orderItem?.unit || item.unit}</strong></p>
                    </div>

                    <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(250px,1.1fr)_minmax(200px,1fr)_110px_115px]">
                      <div className="space-y-1.5">
                        <label className="block text-[10px] font-semibold uppercase tracking-wide text-slate-500">Produto efetivamente recebido / lançado no estoque</label>
                        <Input type="search" value={receiptProductSearchDrafts[key] ?? ''} onChange={(event) => setReceiptProductSearchDrafts((drafts) => ({ ...drafts, [key]: event.target.value }))} placeholder="Pesquisar produto no catálogo..." className="h-8 text-xs" aria-label={`Pesquisar produto recebido na linha de ${orderName}`} />
                        <select value={item.productId} onChange={(event) => handleReceiptProductChange(item, event.target.value)} className="h-9 w-full rounded-md border border-slate-200 bg-white px-2 text-xs" aria-label={`Produto recebido para ${orderName}`}>
                          {matchingProducts.map((product) => <option key={product.id} value={product.id}>{product.name} · unidade-base {product.unit}</option>)}
                        </select>
                        <p className="text-[10px] leading-snug text-slate-500">O item esperado no pedido é <strong>{orderName}</strong> ({orderItem?.unit || item.unit}). A substituição será registrada e a pendência continuará vinculada a essa linha do pedido.</p>
                      </div>

                      <div className="space-y-1.5">
                        <label className="block text-[10px] font-semibold uppercase tracking-wide text-slate-500">Unidade informada na conferência</label>
                        <select value={item.unit} onChange={(event) => handleReceiptUnitChange(item, event.target.value as UnitOfMeasure)} className="h-9 w-full rounded-md border border-slate-200 bg-white px-2 text-xs" aria-label={`Unidade recebida de ${orderName}`}>
                          {PRODUCT_UNIT_OPTIONS.map((unit) => <option key={unit} value={unit}>{unit}</option>)}
                        </select>
                        <div className="grid grid-cols-2 gap-2">
                          <div><label className="mb-1 block text-[10px] text-slate-500">Para unidade do pedido ({orderItem?.unit || item.unit})</label><Input type="text" inputMode="decimal" value={receiptOrderFactorDrafts[key] ?? (item.orderConversionFactor === undefined ? '' : String(item.orderConversionFactor))} onChange={(event) => handleReceiptFactorChange(item, 'order', event.target.value)} placeholder="fator" className="h-8 text-xs text-right" aria-label={`Fator para unidade do pedido de ${orderName}`} /></div>
                          <div><label className="mb-1 block text-[10px] text-slate-500">Para estoque ({db.products.find((product) => product.id === item.productId)?.unit || item.unit})</label><Input type="text" inputMode="decimal" value={receiptStockFactorDrafts[key] ?? (item.stockConversionFactor === undefined ? '' : String(item.stockConversionFactor))} onChange={(event) => handleReceiptFactorChange(item, 'stock', event.target.value)} placeholder="fator" className="h-8 text-xs text-right" aria-label={`Fator para unidade de estoque de ${orderName}`} /></div>
                        </div>
                        <p className="text-[10px] text-slate-500">Fatores: quanto 1 {item.unit} representa na unidade do pedido e na unidade-base do produto.</p>
                      </div>

                      <div className="space-y-1.5">
                        <label className="block text-[10px] font-semibold uppercase tracking-wide text-slate-500">Receber agora</label>
                        <Input type="text" inputMode="decimal" value={quantityText} onChange={(event) => handleReceiptQuantityChange(item, event.target.value)} onBlur={() => handleReceiptQuantityChange(item, quantityText, true)} className="h-9 text-right text-xs" aria-label={`Quantidade recebida agora de ${orderName}`} />
                        <p className="text-[10px] text-slate-500">Pedido: {quantity * (orderFactor ?? 0)} {orderItem?.unit || item.unit}</p>
                        <p className="text-[10px] text-slate-500">Estoque: {quantity * (stockFactor ?? 0)} {db.products.find((product) => product.id === item.productId)?.unit || item.unit}</p>
                      </div>

                      <div className="space-y-1.5">
                        <label className="block text-[10px] font-semibold uppercase tracking-wide text-slate-500">Preço recebido / {item.unit}</label>
                        <Input type="text" inputMode="decimal" value={receiptPriceDrafts[key] ?? ''} placeholder="sem preço" onChange={(event) => handleReceiptPriceChange(item, event.target.value)} className="h-9 text-right text-xs" aria-label={`Preço recebido de ${orderName}`} />
                        <label className="block text-[10px] text-slate-500">Total da linha fiscal (opcional)</label>
                        <Input type="text" inputMode="decimal" value={totalDraft} placeholder={computedTotal === undefined ? 'informe o total' : computedTotal.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 4 })} onChange={(event) => handleReceiptTotalChange(item, event.target.value)} className="h-8 text-right text-xs" aria-label={`Total fiscal recebido de ${orderName}`} />
                        <p className="text-[10px] font-medium text-slate-600">Preço calculado: {computedTotal === undefined || quantity <= 0 ? '—' : (computedTotal / quantity).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })} / {item.unit}</p>
                      </div>
                    </div>
                  </div>;
                })}
              </div>
              <p className="text-[11px] text-slate-500">Informe zero nos itens que não chegaram. Quando a unidade recebida diferir da unidade do pedido ou do produto, confira/insira os fatores de conversão. Se informar o total fiscal da linha, o preço unitário é recalculado como total ÷ quantidade; sem total fiscal, o preço digitado é mantido.</p>
              <Textarea value={receiptNotes} onChange={(event) => setReceiptNotes(event.target.value)} placeholder="Observação geral do recebimento (avarias, faltas, substituições...)" className="text-xs min-h-20" />
            </div>
          )}
          <DialogFooter><Button type="button" variant="outline" size="sm" onClick={() => setIsReceiptModalOpen(false)} className="text-xs h-9">Cancelar</Button><Button type="button" size="sm" onClick={handleConfirmReceipt} className="bg-amber-600 hover:bg-amber-700 text-white text-xs h-9 gap-1.5"><ClipboardCheck className="w-4 h-4" /> Confirmar e abastecer estoque</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      {/* MODAL: BAIXA MANUAL */}
      <Dialog open={isIssueModalOpen} onOpenChange={setIsIssueModalOpen}>
        <DialogContent className="sm:max-w-[520px]">
          <DialogHeader><DialogTitle className="flex items-center gap-2 text-base text-rose-950"><MinusCircle className="w-5 h-5 text-rose-600" /> Registrar baixa manual</DialogTitle><p className="text-xs text-slate-500">Use para consumo, perda, descarte ou qualquer saída que não veio de um pedido recebido.</p></DialogHeader>
          <div className="space-y-3">
            <div><label className="text-xs font-semibold text-slate-700 block mb-1">Produto</label><select value={issueProductId} onChange={(event) => setIssueProductId(event.target.value)} className="w-full h-9 rounded-md border border-slate-200 bg-white px-2 text-xs"><option value="">Selecione o produto</option>{db.products.slice().sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')).map((product) => <option key={product.id} value={product.id}>{product.name} • saldo {inventoryBalances.get(product.id) || 0} {product.unit}</option>)}</select></div>
            <div className="grid grid-cols-2 gap-3"><div><label className="text-xs font-semibold text-slate-700 block mb-1">Quantidade</label><Input type="number" min="0.01" step="any" value={issueQuantity} onChange={(event) => setIssueQuantity(event.target.value)} className="h-9 text-xs" /></div><div><label className="text-xs font-semibold text-slate-700 block mb-1">Data da baixa</label><Input type="date" value={issueDate} onChange={(event) => setIssueDate(event.target.value)} className="h-9 text-xs" /></div></div>
            <div><label className="text-xs font-semibold text-slate-700 block mb-1">Destino / uso *</label><Input value={issueDestination} onChange={(event) => setIssueDestination(event.target.value)} placeholder="Ex.: produção de croissant" className="h-9 text-xs" /></div>
            <div><label className="text-xs font-semibold text-slate-700 block mb-1">Justificativa *</label><Input value={issueReason} onChange={(event) => setIssueReason(event.target.value)} placeholder="Ex.: requisição da produção, perda, vencimento..." className="h-9 text-xs" /></div>
            <Textarea value={issueNotes} onChange={(event) => setIssueNotes(event.target.value)} placeholder="Observação opcional" className="text-xs min-h-20" />
          </div>
          <DialogFooter><Button type="button" variant="outline" size="sm" onClick={() => setIsIssueModalOpen(false)} className="text-xs h-9">Cancelar</Button><Button type="button" size="sm" onClick={handleManualIssue} className="bg-rose-700 hover:bg-rose-800 text-white text-xs h-9 gap-1.5"><MinusCircle className="w-4 h-4" /> Registrar saída</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      {/* MODAL: INVENTÁRIO PERIÓDICO */}
      <Dialog open={isCountModalOpen} onOpenChange={setIsCountModalOpen}>
        <DialogContent className="sm:max-w-[520px]">
          <DialogHeader><DialogTitle className="flex items-center gap-2 text-base text-emerald-950"><ClipboardCheck className="w-5 h-5 text-emerald-600" /> Registrar inventário periódico</DialogTitle><p className="text-xs text-slate-500">Informe a quantidade encontrada. A diferença será registrada como ajuste auditável.</p></DialogHeader>
          <div className="space-y-3">
            <div><label className="text-xs font-semibold text-slate-700 block mb-1">Produto</label><select value={countProductId} onChange={(event) => setCountProductId(event.target.value)} className="w-full h-9 rounded-md border border-slate-200 bg-white px-2 text-xs"><option value="">Selecione o produto</option>{db.products.slice().sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')).map((product) => <option key={product.id} value={product.id}>{product.name} • saldo sistema {inventoryBalances.get(product.id) || 0} {product.unit}</option>)}</select></div>
            <div className="grid grid-cols-2 gap-3"><div><label className="text-xs font-semibold text-slate-700 block mb-1">Quantidade encontrada</label><Input type="number" min="0" step="any" value={countQuantity} onChange={(event) => setCountQuantity(event.target.value)} className="h-9 text-xs" /></div><div><label className="text-xs font-semibold text-slate-700 block mb-1">Data da contagem</label><Input type="date" value={countDate} onChange={(event) => setCountDate(event.target.value)} className="h-9 text-xs" /></div></div>
            {countProductId && <div className="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-900">Saldo atual do sistema: <strong>{inventoryBalances.get(countProductId) || 0} {productMap.get(countProductId)?.unit}</strong></div>}
            <Textarea value={countNotes} onChange={(event) => setCountNotes(event.target.value)} placeholder="Observação opcional" className="text-xs min-h-20" />
          </div>
          <DialogFooter><Button type="button" variant="outline" size="sm" onClick={() => setIsCountModalOpen(false)} className="text-xs h-9">Cancelar</Button><Button type="button" size="sm" onClick={handleInventoryCount} className="bg-emerald-700 hover:bg-emerald-800 text-white text-xs h-9 gap-1.5"><ClipboardCheck className="w-4 h-4" /> Salvar inventário</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      {/* MODAL: INCLUIR ITEM NA COMPRA DA SEMANA */}
      <Dialog open={isWeeklyItemModalOpen} onOpenChange={setIsWeeklyItemModalOpen}>
        <DialogContent className="sm:max-w-[520px] max-h-[88vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base text-slate-900">
              <Plus className="w-5 h-5 text-emerald-700" />
              Adicionar item à lista dinâmica
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3 pt-1">
            <div>
              <label className="text-xs font-semibold text-slate-700 block mb-1">Fornecedor da compra</label>
              <select
                value={weeklyItemSupplierId}
                onChange={(event) => setWeeklyItemSupplierId(event.target.value)}
                className="w-full h-9 rounded-md border border-slate-200 bg-white px-2 text-xs text-slate-800"
              >
                <option value="">Selecione o fornecedor</option>
                {db.suppliers.map((supplier) => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}
              </select>
            </div>
            <div>
              <label className="text-xs font-semibold text-slate-700 block mb-1">Buscar produto</label>
              <Input value={weeklyItemProductSearch} onChange={(event) => setWeeklyItemProductSearch(event.target.value)} placeholder="Digite nome ou categoria..." className="h-9 text-xs" />
            </div>
            <div>
              <label className="text-xs font-semibold text-slate-700 block mb-1">Produto</label>
              <select
                value={weeklyItemProductId}
                onChange={(event) => setWeeklyItemProductId(event.target.value)}
                className="w-full h-9 rounded-md border border-slate-200 bg-white px-2 text-xs text-slate-800"
              >
                <option value="">Selecione o produto</option>
                {weeklyItemProductOptions.map((product) => <option key={product.id} value={product.id}>{product.name} • {product.category}</option>)}
              </select>
              <p className="text-[10px] text-slate-500 mt-1">A lista mostra até 80 resultados; use a busca para localizar rapidamente um item.</p>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">Quantidade</label>
                <Input type="number" min="0.01" step="any" value={weeklyItemQuantity} onChange={(event) => setWeeklyItemQuantity(event.target.value)} className="h-9 text-xs" />
              </div>
              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">Preço negociado (opcional)</label>
                <Input inputMode="decimal" value={weeklyItemPrice} onChange={(event) => setWeeklyItemPrice(event.target.value)} placeholder="0,00" className="h-9 text-xs" />
              </div>
            </div>
            <div>
              <label className="text-xs font-semibold text-slate-700 block mb-1">Observação (opcional)</label>
              <Input value={weeklyItemNotes} onChange={(event) => setWeeklyItemNotes(event.target.value)} placeholder="Ex.: substituir item anterior" className="h-9 text-xs" />
            </div>
          </div>
          <DialogFooter className="pt-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setIsWeeklyItemModalOpen(false)} className="text-xs h-9">Cancelar</Button>
            <Button type="button" size="sm" onClick={addItemToWeeklyOrder} className="bg-emerald-700 hover:bg-emerald-800 text-white text-xs h-9 gap-1.5">
              <Plus className="w-4 h-4" /> Adicionar à semana
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* MODAL: NOVA COMPRA MANUAL */}
      <Dialog open={isManualPurchaseModalOpen} onOpenChange={setIsManualPurchaseModalOpen}>
        <DialogContent className="sm:max-w-[720px] max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base text-slate-900">
              <CalendarPlus className="w-5 h-5 text-slate-800" />
              Abrir compra manual
            </DialogTitle>
            <p className="text-xs text-slate-500">Use para qualquer compra fora da demanda da gerente. Você pode abrir quantas compras quiser na mesma semana.</p>
          </DialogHeader>
          <div className="space-y-4 pt-1">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">Fornecedor</label>
                <select
                  value={manualPurchaseSupplierId}
                  onChange={(event) => {
                    const supplierId = event.target.value;
                    setManualPurchaseSupplierId(supplierId);
                    setManualPurchaseItems((items) => items.map((item) => ({ ...item, supplierId })));
                  }}
                  className="w-full h-9 rounded-md border border-slate-200 bg-white px-2 text-xs text-slate-800"
                >
                  <option value="">Selecione o fornecedor</option>
                  {db.suppliers.map((supplier) => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}
                </select>
              </div>
              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">Data da compra</label>
                <Input type="date" value={manualPurchaseDate} onChange={(event) => setManualPurchaseDate(event.target.value)} className="h-9 text-xs" />
              </div>
            </div>

            <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 space-y-3">
              <div className="text-xs font-semibold text-slate-800">Adicionar item</div>
              <Input value={manualPurchaseProductSearch} onChange={(event) => setManualPurchaseProductSearch(event.target.value)} placeholder="Buscar produto por nome ou categoria..." className="h-9 text-xs bg-white" />
              <select
                value={manualPurchaseProductId}
                onChange={(event) => setManualPurchaseProductId(event.target.value)}
                className="w-full h-9 rounded-md border border-slate-200 bg-white px-2 text-xs text-slate-800"
              >
                <option value="">Selecione o produto</option>
                {manualPurchaseProductOptions.map((product) => <option key={product.id} value={product.id}>{product.name} • {product.category}</option>)}
              </select>
              <div className="grid grid-cols-1 sm:grid-cols-[1fr_1fr_2fr_auto] gap-2 items-end">
                <div>
                  <label className="text-[11px] text-slate-600 block mb-1">Quantidade</label>
                  <Input type="number" min="0.01" step="any" value={manualPurchaseQuantity} onChange={(event) => setManualPurchaseQuantity(event.target.value)} className="h-8 text-xs bg-white" />
                </div>
                <div>
                  <label className="text-[11px] text-slate-600 block mb-1">Preço (opcional)</label>
                  <Input inputMode="decimal" value={manualPurchasePrice} onChange={(event) => setManualPurchasePrice(event.target.value)} placeholder="0,00" className="h-8 text-xs bg-white" />
                </div>
                <div>
                  <label className="text-[11px] text-slate-600 block mb-1">Observação</label>
                  <Input value={manualPurchaseNotes} onChange={(event) => setManualPurchaseNotes(event.target.value)} placeholder="Opcional" className="h-8 text-xs bg-white" />
                </div>
                <Button type="button" size="sm" onClick={addItemToManualPurchase} className="h-8 text-xs bg-slate-900 hover:bg-slate-800 text-white">Adicionar</Button>
              </div>
            </div>

            <div className="rounded-lg border border-slate-200 overflow-hidden">
              <div className="bg-white px-3 py-2 border-b border-slate-100 flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-800">Itens desta compra ({manualPurchaseItems.length})</span>
                <span className="text-[11px] text-slate-500">Fornecedor: {supplierMap.get(manualPurchaseSupplierId)?.name || 'não selecionado'}</span>
              </div>
              {manualPurchaseItems.length === 0 ? (
                <div className="px-3 py-7 text-center text-xs text-slate-500">Adicione um ou mais itens acima.</div>
              ) : (
                <div className="divide-y divide-slate-100">
                  {manualPurchaseItems.map((item) => (
                    <div key={item.productId} className="grid grid-cols-[1fr_auto_auto_minmax(145px,auto)_auto] gap-2 items-center px-3 py-2">
                      <div className="min-w-0"><div className="text-xs font-semibold text-slate-800 truncate">{item.productName}</div><div className="text-[10px] text-slate-500">{item.unit} • {item.category}</div></div>
                      <Input type="number" min="0.01" step="any" value={item.desiredQuantity ?? ''} onChange={(event) => setManualPurchaseItems((items) => items.map((current) => current.productId === item.productId ? { ...current, desiredQuantity: parseFloat(event.target.value) || undefined } : current))} className="h-8 w-20 text-xs text-center" />
                      <Input inputMode="decimal" value={item.currentPrice ?? ''} onChange={(event) => setManualPurchaseItems((items) => items.map((current) => current.productId === item.productId ? { ...current, currentPrice: event.target.value ? parseBrazilianNumber(event.target.value) : undefined } : current))} placeholder="sem preço" className="h-8 w-24 text-xs text-right" />
                      <span className="h-8 min-w-[145px] rounded-md border border-blue-100 bg-blue-50 px-2 py-2 text-[11px] text-blue-800 truncate" title={item.requesterName || currentRequesterName}>
                        Req.: {item.requesterName || currentRequesterName}
                      </span>
                      <Button type="button" variant="ghost" size="sm" onClick={() => setManualPurchaseItems((items) => items.filter((current) => current.productId !== item.productId))} className="h-7 w-7 p-0 text-slate-400 hover:bg-rose-50 hover:text-rose-600"><Trash2 className="w-3.5 h-3.5" /></Button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
          <DialogFooter className="pt-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setIsManualPurchaseModalOpen(false)} className="text-xs h-9">Cancelar</Button>
            <Button
              type="button"
              size="sm"
              disabled={!manualPurchaseSupplierId || manualPurchaseItems.length === 0}
              onClick={() => {
                setIsManualPurchaseModalOpen(false);
                requestPurchaseConfirmation(manualPurchaseSupplierId, manualPurchaseItems, manualPurchaseDate, 'manual');
              }}
              className="bg-slate-900 hover:bg-slate-800 text-white text-xs h-9 gap-1.5"
            >
              <CheckCircle className="w-4 h-4" /> Revisar e registrar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* MODAL: CONFIRMAÇÃO DO FECHAMENTO */}
      <Dialog open={Boolean(purchaseConfirmation)} onOpenChange={(open) => !open && handleCancelPurchaseConfirmation()}>
        <DialogContent className="sm:max-w-[520px] max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base text-slate-900">
              <CheckCircle className="w-5 h-5 text-emerald-700" />
              Confirmar registro da compra
            </DialogTitle>
          </DialogHeader>
          {purchaseConfirmation && (
            <div className="space-y-3 text-xs">
              <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2.5">
                <div className="font-bold text-emerald-950">{supplierMap.get(purchaseConfirmation.supplierId)?.name || 'Fornecedor'}</div>
                <div className="text-emerald-900/75">{purchaseConfirmation.source === 'manual' ? 'Compra manual' : purchaseConfirmation.source === 'operational' ? 'Compra da lista dinâmica' : 'Compra antiga da semana'} • {purchaseConfirmation.date} • {purchaseConfirmation.items.length} item(s)</div>
              </div>
              <p className="text-slate-600">Esta ação abastece os históricos, marca a cotação como pedido emitido e abre uma confirmação com as quantidades e valores negociados no WhatsApp do fornecedor.</p>
              <div className="rounded-md border border-slate-200 divide-y divide-slate-100">
                {purchaseConfirmation.items.map((item) => (
                  <div key={item.productId} className="flex items-center justify-between gap-2 px-3 py-2">
                    <span className="font-semibold text-slate-800">{item.productName}</span>
                    <span className="whitespace-nowrap text-right text-slate-600">
                      <span className="block">{item.desiredQuantity} {item.unit} • {item.currentPrice !== undefined ? `R$ ${item.currentPrice.toFixed(2)}` : 'sem preço'}</span>
                      <span className="block text-[10px] text-blue-700">Requisitante: {item.requesterName || item.requesterId || 'não informado'}</span>
                    </span>
                  </div>
                ))}
              </div>
              {purchaseConfirmation.items.some((item) => item.currentPrice === undefined) && (
                <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900">Há item(ns) sem preço. Eles serão registrados como “sem preço” e poderão ser corrigidos em um novo lançamento.</div>
              )}
            </div>
          )}
          <DialogFooter className="pt-2">
            <Button type="button" variant="outline" size="sm" onClick={handleCancelPurchaseConfirmation} className="text-xs h-9">Voltar e ajustar</Button>
            <Button type="button" size="sm" onClick={handleConfirmPurchase} disabled={isSavingPurchase} className="bg-emerald-700 hover:bg-emerald-800 text-white text-xs h-9 gap-1.5"><CheckCircle className="w-4 h-4" /> {isSavingPurchase ? 'Gravando pedido...' : 'Confirmar, registrar e abrir WhatsApp'}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* MODAL: EDIÇÃO DE PEDIDO FECHADO */}
      <Dialog open={Boolean(editPurchaseTarget)} onOpenChange={(open) => { if (!open && !isSavingPurchaseEdit) { setEditPurchaseTarget(null); setEditPurchaseItems([]); } }}>
        <DialogContent className="sm:max-w-[760px] max-h-[88vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base text-indigo-950">
              <Pencil className="w-5 h-5 text-indigo-700" /> Editar pedido fechado
            </DialogTitle>
          </DialogHeader>
          {editPurchaseTarget && (
            <div className="space-y-4 text-xs">
              <div className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2.5 text-indigo-950">
                <div className="font-bold">{supplierMap.get(editPurchaseTarget.supplierId || editPurchaseTarget.items[0]?.supplierId)?.name || 'Fornecedor não informado'}</div>
                <div className="mt-0.5 text-indigo-900/75">{editPurchaseTarget.weekLabel} • {editPurchaseTarget.orderDate} • ajuste permitido mesmo após o fechamento</div>
              </div>
              <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2.5 text-amber-950">
                Você pode alterar apenas <strong>unidade</strong> e <strong>quantidade</strong>. Os produtos e os preços negociados permanecem os mesmos. A quantidade não pode ficar abaixo do que já foi recebido. Em itens já recebidos, a unidade fica bloqueada para preservar o saldo do estoque.
              </div>
              <div className="overflow-x-auto rounded-lg border border-slate-200">
                <table className="w-full min-w-[650px] text-xs text-left">
                  <thead className="bg-slate-50 text-[10px] uppercase tracking-wide text-slate-500">
                    <tr>
                      <th className="px-3 py-2">Produto</th>
                      <th className="px-3 py-2 text-right">Já recebido</th>
                      <th className="px-3 py-2">Unidade</th>
                      <th className="px-3 py-2">Quantidade do pedido</th>
                      <th className="px-3 py-2 text-right">Preço unitário</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {editPurchaseItems.map((item) => {
                      const original = editPurchaseTarget.items.find((orderItem) => orderItem.lineId === item.lineId);
                      return (
                        <tr key={item.lineId} className="align-middle">
                          <td className="px-3 py-2 font-semibold text-slate-800">{item.productName}</td>
                          <td className="px-3 py-2 text-right text-slate-600 whitespace-nowrap">{item.receivedQuantity > 0 ? `${item.receivedQuantity} ${item.unit}` : 'Nenhum'}</td>
                          <td className="px-3 py-2">
                            <select
                              value={item.unit}
                              disabled={item.receivedQuantity > 0 || isSavingPurchaseEdit}
                              onChange={(event) => setEditPurchaseItems((current) => current.map((candidate) => candidate.lineId === item.lineId ? { ...candidate, unit: event.target.value as UnitOfMeasure } : candidate))}
                              className="h-8 w-24 rounded-md border border-slate-200 bg-white px-2 text-xs disabled:bg-slate-100 disabled:text-slate-500"
                              title={item.receivedQuantity > 0 ? 'Unidade bloqueada após recebimento' : 'Alterar unidade'}
                            >
                              {PRODUCT_UNIT_OPTIONS.map((unit) => <option key={unit} value={unit}>{unit}</option>)}
                            </select>
                          </td>
                          <td className="px-3 py-2">
                            <Input
                              type="number"
                              min={Math.max(item.receivedQuantity, 0.001)}
                              step="any"
                              value={item.quantityBought}
                              disabled={isSavingPurchaseEdit}
                              onChange={(event) => setEditPurchaseItems((current) => current.map((candidate) => candidate.lineId === item.lineId ? { ...candidate, quantityBought: event.target.value === '' ? 0 : Number(event.target.value) } : candidate))}
                              className="h-8 w-32 text-xs text-right"
                            />
                          </td>
                          <td className="px-3 py-2 text-right text-slate-600 whitespace-nowrap">{original?.pricePaid !== undefined ? formatCurrency(original.pricePaid) : 'Sem preço'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-emerald-950">
                <span>O total será recalculado pela quantidade × preço unitário.</span>
                <strong className="text-sm">Novo total: {formatCurrency(editPurchaseItems.reduce((total, item) => {
                  const original = editPurchaseTarget.items.find((orderItem) => orderItem.lineId === item.lineId);
                  return total + item.quantityBought * (original?.pricePaid || 0);
                }, 0))}</strong>
              </div>
            </div>
          )}
          <DialogFooter className="pt-2">
            <Button type="button" variant="outline" size="sm" disabled={isSavingPurchaseEdit} onClick={() => { setEditPurchaseTarget(null); setEditPurchaseItems([]); }} className="text-xs h-9">Cancelar</Button>
            <Button type="button" size="sm" disabled={isSavingPurchaseEdit || editPurchaseItems.length === 0} onClick={() => void handleSavePurchaseEdit()} className="bg-indigo-700 hover:bg-indigo-800 text-white text-xs h-9 gap-1.5">
              <Save className="w-4 h-4" /> {isSavingPurchaseEdit ? 'Salvando...' : 'Salvar alterações'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* MODAL: REABERTURA DE COMPRA */}
      <Dialog open={Boolean(reopenPurchaseTarget)} onOpenChange={(open) => !open && setReopenPurchaseTarget(null)}>
        <DialogContent className="sm:max-w-[520px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base text-blue-900">
              <RotateCcw className="w-5 h-5 text-blue-600" /> Reabrir pedido para corrigir
            </DialogTitle>
          </DialogHeader>
          {reopenPurchaseTarget && (
            <div className="space-y-3 text-xs text-slate-600">
              <p>
                Você está reabrindo <strong>{reopenPurchaseTarget.items.length} item(s)</strong> de <strong>{supplierMap.get(reopenPurchaseTarget.supplierId || reopenPurchaseTarget.items[0]?.supplierId)?.name || 'fornecedor'}</strong>, registrado(s) em {reopenPurchaseTarget.orderDate}.
              </p>
              <div className="rounded-md border border-blue-200 bg-blue-50 px-3 py-2.5 text-blue-900">
                O registro atual será retirado dos históricos e os itens voltarão para edição. Depois dos ajustes, você poderá fechar o pedido novamente sem duplicar os históricos.
              </div>
              <p className="text-slate-500">A confirmação não será enviada automaticamente nesta etapa; ela só será gerada quando você fechar o pedido novamente.</p>
            </div>
          )}
          <DialogFooter className="pt-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setReopenPurchaseTarget(null)} className="text-xs h-9">Cancelar</Button>
            <Button type="button" size="sm" onClick={handleReopenPurchase} className="bg-blue-700 hover:bg-blue-800 text-white text-xs h-9 gap-1.5"><RotateCcw className="w-4 h-4" /> Reabrir pedido</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* MODAL: CANCELAMENTO DE PEDIDO */}
      <Dialog open={Boolean(cancelPurchaseTarget)} onOpenChange={(open) => { if (!open && !isCancellingPurchase) { setCancelPurchaseTarget(null); setCancellationReason(''); } }}>
        <DialogContent className="sm:max-w-[560px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base text-rose-900"><XCircle className="w-5 h-5 text-rose-600" /> Cancelar pedido de compras</DialogTitle>
          </DialogHeader>
          {cancelPurchaseTarget && (
            <div className="space-y-3 text-xs text-slate-600">
              <p>Você está cancelando <strong>{cancelPurchaseTarget.items.length} item(s)</strong> de <strong>{supplierMap.get(cancelPurchaseTarget.supplierId || cancelPurchaseTarget.items[0]?.supplierId)?.name || 'fornecedor'}</strong>, registrado(s) em {cancelPurchaseTarget.orderDate}.</p>
              <div className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2.5 text-rose-900">
                O pedido não será apagado. Ele permanecerá no histórico com o status <strong>Cancelado</strong>, data, usuário e motivo. Como ainda não houve recebimento, os itens voltarão para a lista de pendências.
              </div>
              <div>
                <label htmlFor="purchase-cancellation-reason" className="mb-1 block text-xs font-semibold text-slate-700">Motivo do cancelamento <span className="text-rose-600">*</span></label>
                <Textarea
                  id="purchase-cancellation-reason"
                  value={cancellationReason}
                  onChange={(event) => setCancellationReason(event.target.value)}
                  placeholder="Ex.: fornecedor não confirmou o prazo; pedido digitado incorretamente; negociação cancelada..."
                  rows={4}
                  required
                  disabled={isCancellingPurchase}
                  className="text-xs resize-y"
                />
                <p className="mt-1 text-[11px] text-slate-500">Este campo é obrigatório e será preservado para auditoria.</p>
              </div>
            </div>
          )}
          <DialogFooter className="pt-2">
            <Button type="button" variant="outline" size="sm" disabled={isCancellingPurchase} onClick={() => { setCancelPurchaseTarget(null); setCancellationReason(''); }} className="text-xs h-9">Voltar</Button>
            <Button type="button" size="sm" disabled={isCancellingPurchase || !cancellationReason.trim()} onClick={() => void handleCancelPurchase()} className="bg-rose-700 hover:bg-rose-800 text-white text-xs h-9 gap-1.5">
              <XCircle className="w-4 h-4" /> {isCancellingPurchase ? 'Cancelando...' : 'Confirmar cancelamento'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* MODAL: EXCLUSÃO DE COMPRA */}
      <Dialog open={Boolean(deletePurchaseTarget)} onOpenChange={(open) => !open && setDeletePurchaseTarget(null)}>
        <DialogContent className="sm:max-w-[500px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base text-rose-900"><Trash2 className="w-5 h-5 text-rose-600" /> Excluir ordem de compra?</DialogTitle>
          </DialogHeader>
          {deletePurchaseTarget && (
            <div className="space-y-3 text-xs text-slate-600">
              <p>Você está prestes a excluir <strong>{deletePurchaseTarget.items.length} item(s)</strong> de <strong>{supplierMap.get(deletePurchaseTarget.supplierId || deletePurchaseTarget.items[0]?.supplierId)?.name || 'fornecedor'}</strong>, registrado(s) em {deletePurchaseTarget.orderDate}.</p>
              <div className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-rose-900">
                {deletePurchaseTarget.source === 'regularization'
                  ? 'O pedido e seus históricos serão removidos; a NF-e continuará preservada e voltará para Aguardando Conciliação.'
                  : 'Os históricos de preço e quantidade criados por este registro também serão removidos. Outros registros permanecerão intactos.'}
              </div>
              {!hasPurchaseOrderReceiptActivity(db, deletePurchaseTarget) && (db.purchaseReceipts || []).some((receipt) => receipt.purchaseOrderId === deletePurchaseTarget.id) && (
                <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-amber-950">
                  Há registro(s) de conferência, mas nenhuma quantidade foi recebida. Eles serão removidos junto com o pedido; não há entrada de estoque a reverter.
                </p>
              )}
            </div>
          )}
          <DialogFooter className="pt-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setDeletePurchaseTarget(null)} className="text-xs h-9">Cancelar</Button>
            <Button type="button" size="sm" onClick={handleDeletePurchase} className="bg-rose-700 hover:bg-rose-800 text-white text-xs h-9 gap-1.5"><Trash2 className="w-4 h-4" /> Excluir e reverter histórico</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* MODAL: EXCLUSÃO DE FORNECEDOR */}
      <Dialog open={Boolean(deleteSupplierTarget)} onOpenChange={(open) => !open && setDeleteSupplierTarget(null)}>
        <DialogContent className="sm:max-w-[540px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base text-rose-900">
              <Trash2 className="w-5 h-5 text-rose-600" /> Remover fornecedor do cadastro?
            </DialogTitle>
          </DialogHeader>
          {deleteSupplierTarget && (
            <div className="space-y-3 text-xs text-slate-600">
              <p>
                Você está removendo <strong>{deleteSupplierTarget.name}</strong> da lista de fornecedores ativos.
              </p>
              <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2.5 text-amber-950">
                O cadastro e os vínculos atuais serão removidos das opções de uso. Compras, cotações e históricos antigos serão preservados e continuarão identificados pelo nome do fornecedor.
              </div>
              <div className="grid grid-cols-2 gap-2 rounded-md border border-slate-200 bg-slate-50 p-3 text-[11px]">
                <span>Produtos vinculados: <strong>{db.products.filter((product) => product.supplierIds.includes(deleteSupplierTarget.id)).length}</strong></span>
                <span>Compras registradas: <strong>{db.purchaseOrders.filter((order) => order.supplierId === deleteSupplierTarget.id || order.items.some((item) => item.supplierId === deleteSupplierTarget.id)).length}</strong></span>
                <span>Cotações históricas: <strong>{db.quoteHistory.filter((quote) => quote.supplierId === deleteSupplierTarget.id).length}</strong></span>
                <span>Solicitações de cotação: <strong>{db.quoteRequests.filter((request) => request.supplierId === deleteSupplierTarget.id).length}</strong></span>
              </div>
              <p className="text-slate-500">Se for um duplicado, remova o cadastro que não deve mais aparecer nas novas listas. A operação não mescla automaticamente os dados entre fornecedores.</p>
            </div>
          )}
          <DialogFooter className="pt-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setDeleteSupplierTarget(null)} className="text-xs h-9">Cancelar</Button>
            <Button type="button" size="sm" onClick={handleConfirmDeleteSupplier} className="bg-rose-700 hover:bg-rose-800 text-white text-xs h-9 gap-1.5">
              <Trash2 className="w-4 h-4" /> Remover do cadastro
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* MODAL: RETORNO DE COTAÇÃO - TEXTO, ARQUIVO OU OCR */}
      <Dialog open={isQuoteResponseModalOpen} onOpenChange={setIsQuoteResponseModalOpen}>
        <DialogContent className="sm:max-w-[980px] max-h-[92vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base text-slate-900">
              <ScanText className="w-5 h-5 text-blue-600" />
              Conferir retorno da cotação
            </DialogTitle>
          </DialogHeader>

          {activeQuoteRequestId && (() => {
            const request = db.quoteRequests.find((quote) => quote.id === activeQuoteRequestId);
            const supplier = request ? supplierMap.get(request.supplierId) : undefined;
            if (!request) return null;

            return (
              <div className="space-y-4 pt-1">
                <div className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-blue-100 bg-blue-50/70 px-3 py-2.5">
                  <div>
                    <div className="text-sm font-bold text-blue-950">{supplier?.name || 'Fornecedor'}</div>
                    <div className="text-xs text-blue-800/80">Cotação de {request.orderDate} • {request.items.length} item(s) solicitados</div>
                  </div>
                  <div className="text-right text-[11px] text-blue-700">
                    <div>Fonte: {quoteSource === 'image-ocr' ? 'print / OCR' : quoteSource.toUpperCase()}</div>
                    {quoteResponseFileName && <div className="max-w-[220px] truncate">{quoteResponseFileName}</div>}
                  </div>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-[1fr_260px] gap-3">
                  <div className="space-y-2">
                    <label className="text-xs font-semibold text-slate-700">Cole ou digite a resposta do fornecedor</label>
                    <Textarea
                      value={quoteRawText}
                      onChange={(event) => setQuoteRawText(event.target.value)}
                      rows={7}
                      placeholder={'Exemplo:\nAçúcar cristal 30 kg - R$ 6,80/kg\nChocolate meio amargo 5 kg - 28,50\nEntrega: toda terça\nPagamento: boleto 28 ddl'}
                      className="font-mono text-xs bg-slate-50 border-slate-300 resize-y"
                    />
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        ref={quoteResponseFileInputRef}
                        type="file"
                        accept=".txt,.csv,.json,.xlsx,.xls,.pdf,.png,.jpg,.jpeg,.webp,.heic,.bmp,text/plain,text/csv,application/json,application/pdf,image/*"
                        className="hidden"
                        onChange={handleQuoteResponseFile}
                      />
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={isRecognizingQuote}
                        onClick={() => quoteResponseFileInputRef.current?.click()}
                        className="h-8 text-xs gap-1.5 border-slate-300"
                      >
                        {isRecognizingQuote ? <ScanText className="w-3.5 h-3.5 animate-pulse" /> : <Upload className="w-3.5 h-3.5" />}
                        {isRecognizingQuote ? 'Lendo retorno...' : 'Carregar arquivo ou print'}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        onClick={handleRecognizeQuoteText}
                        className="h-8 text-xs gap-1.5 bg-blue-600 hover:bg-blue-700 text-white"
                      >
                        <ScanText className="w-3.5 h-3.5" />
                        Reconhecer texto
                      </Button>
                    </div>
                    <p className="text-[11px] text-slate-500">
                      Aceita WhatsApp, texto livre, CSV, Excel, JSON, PDF e prints. O OCR é apenas uma sugestão: confira tudo antes de salvar.
                    </p>
                  </div>

                  <div className="space-y-2 rounded-lg border border-slate-200 bg-white p-3">
                    <div className="text-xs font-semibold text-slate-700">Condições informadas</div>
                    <Input value={quotePaymentCondition} onChange={(event) => setQuotePaymentCondition(event.target.value)} placeholder="Condição: 28 DDL" className="h-8 text-xs" />
                    <Input value={quotePaymentMethod} onChange={(event) => setQuotePaymentMethod(event.target.value)} placeholder="Forma: boleto / PIX" className="h-8 text-xs" />
                    <Input value={quoteDeliveryDeadline} onChange={(event) => setQuoteDeliveryDeadline(event.target.value)} placeholder="Entrega: toda terça" className="h-8 text-xs" />
                    <Textarea value={quoteResponseNotes} onChange={(event) => setQuoteResponseNotes(event.target.value)} placeholder="Observações da negociação" rows={3} className="text-xs resize-y" />
                  </div>
                </div>

                <div className="rounded-lg border border-slate-200 overflow-hidden">
                  <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 px-3 py-2 border-b border-slate-200">
                    <div>
                      <div className="text-xs font-bold text-slate-800">Itens reconhecidos e conferência</div>
                      <div className="text-[11px] text-slate-500">Itens sem preço permanecem no pedido e podem ser completados depois.</div>
                    </div>
                    <div className="text-[11px] font-semibold text-slate-600">
                      {quoteDraftLines.filter((line) => line.unitPrice !== undefined).length}/{quoteDraftLines.length} com preço
                    </div>
                  </div>
                  <div className="overflow-x-auto max-h-[36vh] overflow-y-auto">
                    <table className="w-full min-w-[850px] text-xs text-left">
                      <thead className="sticky top-0 z-10 bg-white text-[10px] uppercase tracking-wide text-slate-500 border-b border-slate-200">
                        <tr>
                          <th className="px-3 py-2 min-w-[210px]">Produto reconhecido</th>
                          <th className="px-2 py-2 text-center">Solicitado</th>
                          <th className="px-2 py-2 text-center">Qtd. cotada</th>
                          <th className="px-2 py-2 text-center">Preço unitário</th>
                          <th className="px-2 py-2 text-center">Total</th>
                          <th className="px-2 py-2">Situação</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {quoteDraftLines.map((line) => {
                          const confidenceLabel = line.matchStatus === 'matched' ? 'Reconhecido' : line.matchStatus === 'ambiguous' ? 'Conferir produto' : 'Não encontrado';
                          const confidenceClass = line.matchStatus === 'matched' ? 'text-emerald-700 bg-emerald-50 border-emerald-200' : line.matchStatus === 'ambiguous' ? 'text-amber-700 bg-amber-50 border-amber-200' : 'text-rose-700 bg-rose-50 border-rose-200';
                          return (
                            <tr key={line.id} className="align-top hover:bg-slate-50/70">
                              <td className="px-3 py-2">
                                <Input
                                  value={line.productName}
                                  onChange={(event) => updateQuoteDraftLine(line.id, { productName: event.target.value, matchStatus: 'unmatched', productId: undefined, confidence: 0 })}
                                  className="h-8 text-xs font-medium"
                                />
                                <select
                                  value={line.productId || ''}
                                  onChange={(event) => {
                                    const product = productMap.get(event.target.value);
                                    updateQuoteDraftLine(line.id, product
                                      ? { productId: product.id, productName: product.name, unit: product.unit, matchStatus: 'matched', confidence: 1 }
                                      : { productId: undefined, matchStatus: 'unmatched', confidence: 0 });
                                  }}
                                  className="mt-1 w-full h-7 text-[11px] rounded border border-slate-200 bg-white px-1.5 text-slate-600"
                                >
                                  <option value="">Vincular manualmente...</option>
                                  {db.products.map((product) => <option key={product.id} value={product.id}>{product.name}</option>)}
                                </select>
                              </td>
                              <td className="px-2 py-2 text-center text-slate-600 whitespace-nowrap">
                                {line.requestedQuantity !== undefined ? `${line.requestedQuantity} ${line.unit}` : '—'}
                              </td>
                              <td className="px-2 py-2">
                                <Input
                                  type="number"
                                  min="0"
                                  step="any"
                                  value={line.quotedQuantity ?? ''}
                                  onChange={(event) => updateQuoteDraftLine(line.id, { quotedQuantity: event.target.value === '' ? undefined : parseBrazilianNumber(event.target.value), quoted: true })}
                                  className="h-8 w-24 text-xs text-center mx-auto"
                                  placeholder="—"
                                />
                              </td>
                              <td className="px-2 py-2">
                                <div className="flex items-center gap-1">
                                  <span className="text-slate-400">R$</span>
                                  <Input
                                    type="text"
                                    inputMode="decimal"
                                    value={line.unitPrice ?? ''}
                                    onChange={(event) => updateQuoteDraftLine(line.id, { unitPrice: event.target.value === '' ? undefined : parseBrazilianNumber(event.target.value), quoted: event.target.value !== '' })}
                                    className="h-8 w-24 text-xs text-right font-semibold"
                                    placeholder="sem preço"
                                  />
                                </div>
                              </td>
                              <td className="px-2 py-2">
                                <div className="flex items-center gap-1">
                                  <span className="text-slate-400">R$</span>
                                  <Input
                                    type="text"
                                    inputMode="decimal"
                                    value={line.totalPrice ?? ''}
                                    onChange={(event) => updateQuoteDraftLine(line.id, { totalPrice: event.target.value === '' ? undefined : parseBrazilianNumber(event.target.value) })}
                                    className="h-8 w-24 text-xs text-right"
                                    placeholder="—"
                                  />
                                </div>
                              </td>
                              <td className="px-2 py-2">
                                <Badge variant="outline" className={`text-[10px] whitespace-nowrap ${confidenceClass}`}>
                                  {line.matchStatus === 'matched' ? <CheckCircle2 className="w-3 h-3 mr-1" /> : line.matchStatus === 'ambiguous' ? <AlertTriangle className="w-3 h-3 mr-1" /> : <XCircle className="w-3 h-3 mr-1" />}
                                  {confidenceLabel}
                                </Badge>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>

                <DialogFooter className="pt-2 sticky bottom-0 bg-background">
                  <Button type="button" variant="outline" size="sm" onClick={() => setIsQuoteResponseModalOpen(false)} className="text-xs h-9">Cancelar</Button>
                  <Button type="button" size="sm" onClick={saveQuoteResponseDraft} className="bg-blue-600 hover:bg-blue-700 text-white text-xs h-9 gap-1.5">
                    <CheckCircle className="w-4 h-4" />
                    Salvar retorno para conferência
                  </Button>
                </DialogFooter>
              </div>
            );
          })()}
        </DialogContent>
      </Dialog>

      {/* MODAL: REVISÃO E APROVAÇÃO DE SUGESTÃO */}
      <Dialog open={Boolean(reviewSuggestion)} onOpenChange={(open) => !open && setReviewSuggestion(null)}>
        <DialogContent className="sm:max-w-[500px] max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Revisar produto antes de aprovar</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleApproveSuggestion} className="space-y-3 pt-2">
            <div>
              <label className="text-xs font-semibold text-slate-700 block mb-1">Nome confirmado</label>
              <Input value={reviewName} onChange={(e) => setReviewName(e.target.value)} required className="h-9 text-xs" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">Categoria</label>
                <select value={reviewCategory} onChange={(e) => setReviewCategory(e.target.value)} className="w-full text-xs bg-white border border-slate-200 rounded-md py-2 px-2">
                  {DEFAULT_CATEGORIES.map((category) => <option key={category} value={category}>{category}</option>)}
                </select>
              </div>
              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">Unidade</label>
                <select value={reviewUnit} onChange={(e) => setReviewUnit(e.target.value as UnitOfMeasure)} className="w-full text-xs bg-white border border-slate-200 rounded-md py-2 px-2">
                  {(['UN', 'CX', 'KG', 'PCT', 'LT', 'L', 'ML', 'FD', 'LATA', 'MÇ'] as UnitOfMeasure[]).map((unit) => <option key={unit} value={unit}>{unit}</option>)}
                </select>
              </div>
            </div>
            <div>
              <div className="flex items-center justify-between gap-2 mb-1">
                <label className="text-xs font-semibold text-slate-700">Fornecedores que poderão cotar *</label>
                <span className="text-[10px] text-slate-500">{reviewSupplierIds.length} selecionado(s)</span>
              </div>
              <div className="relative mb-2">
                <Search className="w-3.5 h-3.5 absolute left-2.5 top-2.5 text-slate-400" />
                <Input
                  value={reviewSupplierSearch}
                  onChange={(event) => setReviewSupplierSearch(event.target.value)}
                  placeholder="Pesquisar fornecedor por nome, contato ou telefone..."
                  className="h-8 pl-8 text-xs bg-white"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-[min(38vh,280px)] overflow-y-auto overscroll-contain rounded-md border border-slate-200 bg-white p-2">
                {reviewSupplierOptions.map((supplier) => {
                  const indicatedByRequester = reviewSuggestion?.supplierIds.includes(supplier.id);
                  return (
                  <label key={supplier.id} className="flex items-center gap-2 rounded px-2 py-1.5 text-xs text-slate-700 hover:bg-slate-50 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={reviewSupplierIds.includes(supplier.id)}
                      onChange={(e) => setReviewSupplierIds((current) => e.target.checked ? [...current, supplier.id] : current.filter((id) => id !== supplier.id))}
                      className="h-4 w-4 accent-emerald-700"
                    />
                    <span className="min-w-0 flex-1 truncate">{supplier.name}</span>
                    {indicatedByRequester && (
                      <span className="shrink-0 rounded-full bg-amber-100 px-1.5 py-0.5 text-[9px] font-semibold text-amber-800">Indicado</span>
                    )}
                  </label>
                  );
                })}
                {reviewSupplierOptions.length === 0 && (
                  <p className="col-span-full px-2 py-3 text-xs text-slate-500">Nenhum fornecedor encontrado.</p>
                )}
              </div>
              <p className="text-[11px] text-slate-500 mt-1">O produto só ficará disponível depois que houver fornecedor vinculado.</p>
            </div>
            <DialogFooter className="pt-2">
              <Button type="button" variant="outline" size="sm" onClick={() => setReviewSuggestion(null)} className="text-xs h-9">Cancelar</Button>
              <Button type="submit" size="sm" className="bg-emerald-700 hover:bg-emerald-800 text-white text-xs h-9">Aprovar no Catálogo</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* MODAL: NOVO PRODUTO */}
      <Dialog open={isProductModalOpen} onOpenChange={setIsProductModalOpen}>
        <DialogContent className="sm:max-w-[640px] max-h-[calc(100vh-1rem)] overflow-hidden flex flex-col p-4 sm:p-6">
          <DialogHeader>
            <DialogTitle>Sugerir Novo Produto</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleCreateProduct} className="flex min-h-0 flex-1 flex-col pt-2">
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pr-1 space-y-3.5">
            <div>
              <label className="text-xs font-semibold text-slate-700 block mb-1">Nome do Produto</label>
              <Input
                type="text"
                required
                placeholder="Ex: Arroz 5kg, Alface Crespa, Detergente 5L"
                value={newProductName}
                onChange={(e) => setNewProductName(e.target.value)}
                className="h-9 text-xs"
              />
              <ProductReferenceMatches
                candidates={newProductMatches}
                onSelect={(name) => setNewProductName(name)}
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">Setor / Categoria</label>
                <select
                  value={newProductCategory}
                  onChange={(e) => setNewProductCategory(e.target.value)}
                  className="w-full text-xs bg-white border border-slate-200 rounded-md py-2 px-2 text-slate-800"
                >
                  {DEFAULT_CATEGORIES.map((c) => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">Unidade de Medida</label>
                <select
                  value={newProductUnit}
                  onChange={(e) => setNewProductUnit(e.target.value as UnitOfMeasure)}
                  className="w-full text-xs bg-white border border-slate-200 rounded-md py-2 px-2 text-slate-800"
                >
                  {PRODUCT_UNIT_OPTIONS.map((unit) => <option key={unit} value={unit}>{unit}</option>)}
                </select>
              </div>
            </div>

            <div>
              <label className="text-xs font-semibold text-slate-700 block mb-1">Fornecedores para cotação *</label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 rounded-md border border-slate-200 bg-white p-2 max-h-[min(38vh,280px)] overflow-y-auto overscroll-contain">
                {db.suppliers.map((s) => (
                  <label key={s.id} className="flex items-center gap-2 rounded px-2 py-1.5 text-xs text-slate-700 hover:bg-slate-50 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={newProductSupplierIds.includes(s.id)}
                      onChange={(e) => setNewProductSupplierIds((current) => e.target.checked ? [...current, s.id] : current.filter((id) => id !== s.id))}
                      className="h-4 w-4 accent-emerald-700"
                    />
                    <span>{s.name}</span>
                  </label>
                ))}
              </div>
              <p className="text-[11px] text-slate-500 mt-1">Selecione um ou mais fornecedores.</p>
            </div>

            </div>
            <DialogFooter className="shrink-0 border-t border-slate-100 bg-background pt-3 mt-3">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setIsProductModalOpen(false)}
                className="text-xs h-9"
              >
                Cancelar
              </Button>
              <Button type="submit" size="sm" className="bg-blue-600 text-white text-xs h-9">
                Enviar para Aprovação
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* MODAL: NOVO FORNECEDOR */}
      <Dialog open={isSupplierModalOpen} onOpenChange={setIsSupplierModalOpen}>
        <DialogContent className="sm:max-w-[460px] max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editingSupplierId ? 'Editar Fornecedor' : 'Cadastrar Fornecedor'}</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleCreateSupplier} className="space-y-3 pt-2">
            <div>
              <label className="text-xs font-semibold text-slate-700 block mb-1">Nome da Empresa / Fornecedor</label>
              <Input
                type="text"
                required
                placeholder="Ex: Distribuidora Sol Nascente"
                value={newSupplierName}
                onChange={(e) => setNewSupplierName(e.target.value)}
                className="h-9 text-xs"
              />
            </div>

            <div>
              <label className="text-xs font-semibold text-slate-700 block mb-1">CNPJ / CPF</label>
              <Input
                type="text"
                inputMode="numeric"
                placeholder="Documento fiscal usado para identificar o fornecedor nas NF-e"
                value={newSupplierTaxDocument}
                onChange={(e) => setNewSupplierTaxDocument(e.target.value)}
                className="h-9 text-xs"
              />
            </div>

            <div>
              <label className="text-xs font-semibold text-slate-700 block mb-1">Nome do Vendedor / Contato</label>
              <Input
                type="text"
                placeholder="Ex: Roberto Vendas"
                value={newSupplierContact}
                onChange={(e) => setNewSupplierContact(e.target.value)}
                className="h-9 text-xs"
              />
            </div>

            <div>
              <label className="text-xs font-semibold text-slate-700 block mb-1">WhatsApp / Telefone</label>
              <Input
                type="text"
                placeholder="Ex: 11999998888"
                value={newSupplierPhone}
                onChange={(e) => setNewSupplierPhone(e.target.value)}
                className="h-9 text-xs"
              />
            </div>

            <div>
              <label className="text-xs font-semibold text-slate-700 block mb-1">E-mail</label>
              <Input
                type="email"
                placeholder="Ex: vendas@fornecedor.com.br"
                value={newSupplierEmail}
                onChange={(e) => setNewSupplierEmail(e.target.value)}
                className="h-9 text-xs"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">Condição de pagamento</label>
                <Input
                  type="text"
                  placeholder="Ex: à vista, 28 DDL, 30/60 dias"
                  value={newSupplierPaymentCondition}
                  onChange={(e) => setNewSupplierPaymentCondition(e.target.value)}
                  className="h-9 text-xs"
                />
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">Forma de pagamento</label>
                <Input
                  type="text"
                  placeholder="Ex: boleto, PIX, cartão de crédito"
                  value={newSupplierPaymentMethod}
                  onChange={(e) => setNewSupplierPaymentMethod(e.target.value)}
                  className="h-9 text-xs"
                />
              </div>
            </div>

            <div>
              <label className="text-xs font-semibold text-slate-700 block mb-1">Prazo de entrega</label>
              <Input
                type="text"
                placeholder="Ex: toda terça, 3 dias úteis, entrega imediata"
                value={newSupplierDeliveryDeadline}
                onChange={(e) => setNewSupplierDeliveryDeadline(e.target.value)}
                className="h-9 text-xs"
              />
            </div>

            <DialogFooter className="pt-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setIsSupplierModalOpen(false)}
                className="text-xs h-9"
              >
                Cancelar
              </Button>
              <Button type="submit" size="sm" className="bg-blue-600 text-white text-xs h-9">
                {editingSupplierId ? 'Salvar Alterações' : 'Salvar Fornecedor'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
