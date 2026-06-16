import {
  ArrowRight,
  Bot,
  ChevronRight,
  Database,
  KeyRound,
  LoaderCircle,
  MessageCircle,
  MoreHorizontal,
  Search,
  Send,
  Settings,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import type {
  AiPreferences,
  ChatMessage,
  CredentialConnectionTestResponse,
  ProviderCredential,
  ProviderDescriptor,
  ProviderType,
  QuickSearchMaterial,
  QuickSearchResult,
  ToolTrace,
} from '../../types/chat';
import { DEFAULT_PROVIDER_CATALOG } from './chatDefaults';
import type { ChatWorkspaceState } from './useChatWorkspace';
import { useChatWorkspace } from './useChatWorkspace';

interface ChatPanelProps {
  mobileOpen: boolean;
  onCloseMobile: () => void;
  collapsed: boolean;
  onToggleCollapse: () => void;
  width: number;
  onPreferencesChange?: (next: AiPreferences) => void;
  workspace?: ChatWorkspaceState;
}

type ChatPanelViewProps = ChatPanelProps & {
  workspace: ChatWorkspaceState;
};

interface SettingsState {
  provider: ProviderType;
  model: string;
  apiKey: string;
}

const PROVIDER_ICONS: Record<string, string> = {
  openrouter: 'OR',
  gemma: 'G',
  openai: 'O',
  anthropic: 'C',
  google: 'G',
};

type TraceTarget = {
  label: string;
  path: string;
  detail: string;
};

const SLASH_COMMANDS = [
  { command: '/search', description: '빠른 검색 — 자재/거래/마감 검색', prefix: '/search ' },
  { command: '/stock', description: '재고 현황 페이지로 이동', prefix: '/stock' },
  { command: '/inbound', description: '입고 현황 페이지로 이동', prefix: '/inbound' },
  { command: '/outbound', description: '출고 현황 페이지로 이동', prefix: '/outbound' },
  { command: '/close', description: '월마감 확인 페이지로 이동', prefix: '/close' },
  { command: '/help', description: '사용 가능한 명령어 보기', prefix: '/help' },
] as const;

function formatTimestamp(value?: string) {
  if (!value) {
    return '';
  }
  return new Intl.DateTimeFormat('ko-KR', {
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(value));
}

function formatDateTime(value?: string | null) {
  if (!value) {
    return '아직 없음';
  }
  return new Intl.DateTimeFormat('ko-KR', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(value));
}

function getProviderLabel(provider: ProviderType, providers: ProviderDescriptor[]) {
  return providers.find((item) => item.provider === provider)?.label ?? provider;
}

function getProviderModels(provider: ProviderType, providers: ProviderDescriptor[]) {
  return providers.find((item) => item.provider === provider)?.models ?? [];
}

function getProviderFallback(provider: ProviderType) {
  return (
    DEFAULT_PROVIDER_CATALOG.find((item) => item.provider === provider) ?? {
      provider,
      label: String(provider),
      description: '기본 모델 카탈로그',
      models: [],
    }
  );
}

function toolLabel(tool: ToolTrace) {
  if (tool.kind === 'sql') {
    return 'SQL';
  }
  if (tool.kind === 'inventory') {
    return '재고 근거';
  }
  return tool.title;
}

function transactionTypeLabel(type: string | null) {
  if (type === 'IN') {
    return '입고';
  }
  if (type === 'OUT') {
    return '출고';
  }
  if (type === 'RETURN') {
    return '반입';
  }
  if (type === 'EXCHANGE') {
    return '교환';
  }
  return '수불';
}

function buildTraceTarget(trace: ToolTrace, sourceView: string): TraceTarget | null {
  const rawSource = sourceView.replace(/^GET\s+/i, '').trim();
  try {
    const sourceUrl = new URL(rawSource, window.location.origin);
    const sourceParams = sourceUrl.searchParams;

    if (sourceUrl.pathname === '/inventory/ledger') {
      const targetParams = new URLSearchParams();
      const type = sourceParams.get('type');
      const from = sourceParams.get('from');
      const to = sourceParams.get('to') ?? from;
      const unit = sourceParams.get('unit');

      if (type) targetParams.set('type', type);
      if (from) targetParams.set('from', from);
      if (to) targetParams.set('to', to);
      if (unit) targetParams.set('unit', unit);

      const dateLabel = from && to ? (from === to ? from : `${from}~${to}`) : '전체 기간';
      const typeLabel = transactionTypeLabel(type);
      return {
        label: `${typeLabel} 원장 열기`,
        path: `/stock/ledger?${targetParams.toString()}`,
        detail: dateLabel,
      };
    }

    if (sourceUrl.pathname === '/materials') {
      const isZeroStock =
        sourceParams.get('scope') === 'ZERO' || /재고\s*없|0개|zero/i.test(`${trace.title} ${trace.summary}`);
      const isLowStock =
        sourceParams.get('scope') === 'LOW' || /안전재고|부족|low/i.test(`${trace.title} ${trace.summary}`);
      return {
        label: isZeroStock ? '재고 없음 열기' : isLowStock ? '부족 재고 열기' : '현재 재고 열기',
        path: isZeroStock ? '/stock/current?scope=ZERO' : isLowStock ? '/stock/current?scope=LOW' : '/stock/current',
        detail: isZeroStock ? '재고 없음' : isLowStock ? '안전재고 이하' : '자재 목록',
      };
    }

    if (sourceUrl.pathname === '/dashboard/summary') {
      return {
        label: '대시보드 열기',
        path: '/dashboard',
        detail: '요약 지표',
      };
    }

    if (sourceUrl.pathname === '/closing') {
      return {
        label: '월마감 열기',
        path: '/closing',
        detail: '마감 상태',
      };
    }
  } catch {
    return null;
  }

  return null;
}

function buildTraceTargets(trace: ToolTrace) {
  const targets = (trace.sourceViews ?? [])
    .map((sourceView) => buildTraceTarget(trace, sourceView))
    .filter((target): target is TraceTarget => Boolean(target));
  return targets.filter((target, index, list) => list.findIndex((item) => item.path === target.path) === index);
}

function getProviderCredentialPresentation(provider: ProviderType, credential?: ProviderCredential) {
  if (provider !== 'gemma') {
    if (credential?.hasKey) {
      return {
        label: 'API 연결됨',
        tone: 'bg-emerald-50 text-emerald-700',
        detail: credential.maskedKey ? `${credential.maskedKey} 저장됨` : '저장된 API 키를 사용합니다.',
      };
    }
    return {
      label: 'API 키 필요',
      tone: 'bg-amber-50 text-amber-700',
      detail: '이 모델로 답하려면 API 키를 저장해야 합니다.',
    };
  }

  return {
    label: '내장 모델',
    tone: 'bg-emerald-50 text-emerald-700',
    detail: '별도 키 없이 브라우저에서 Gemma 4를 실행합니다.',
  };
}

function ProviderBadge({ provider, label, active }: { provider: ProviderType; label: string; active?: boolean }) {
  return (
    <div
      className={`flex h-9 w-9 items-center justify-center rounded-xl text-[10px] font-black ${
        active ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-700'
      }`}
      aria-hidden="true"
    >
      {PROVIDER_ICONS[provider] ?? provider.slice(0, 1).toUpperCase() ?? label.slice(0, 1).toUpperCase()}
    </div>
  );
}

function TraceDisclosure({ trace }: { trace: ToolTrace }) {
  const navigate = useNavigate();
  const traceTargets = buildTraceTargets(trace);
  const primaryTarget = traceTargets[0] ?? null;

  return (
    <details className="group rounded-lg border border-slate-200 bg-slate-50">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-[12px] font-semibold text-slate-600">
        <Database size={13} className="shrink-0" />
        <span className="min-w-0 flex-1 truncate">근거: {trace.summary}</span>
        {typeof trace.rowCount === 'number' && (
          <span className="hidden rounded-full bg-white px-2 py-0.5 text-[10px] font-bold text-slate-400 sm:inline-flex">
            {trace.rowCount.toLocaleString()}건
          </span>
        )}
        {primaryTarget && (
          <button
            type="button"
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              navigate(primaryTarget.path);
            }}
            className="chat-focus-ring ml-auto inline-flex min-h-7 shrink-0 items-center gap-1 rounded-md bg-slate-900 px-2 text-[11px] font-bold text-white transition hover:bg-slate-800"
          >
            {primaryTarget.label}
            <ArrowRight size={13} />
          </button>
        )}
        <span className="text-[11px] text-slate-400 transition group-open:rotate-90">
          <ChevronRight size={14} />
        </span>
      </summary>
      <div className="space-y-2 border-t border-slate-200/80 px-3 py-2.5 text-sm text-slate-600">
        {traceTargets.length > 0 && (
          <div className="grid gap-2">
            {traceTargets.map((target) => (
              <button
                key={target.path}
                type="button"
                onClick={() => navigate(target.path)}
                className="chat-focus-ring flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-3 py-2 text-left transition hover:border-slate-300 hover:bg-slate-50"
              >
                <span className="min-w-0">
                  <span className="block text-sm font-bold text-slate-800">{target.label}</span>
                  <span className="mt-0.5 block text-xs font-medium text-slate-500">{target.detail}</span>
                </span>
                <ArrowRight size={15} className="shrink-0 text-slate-500" />
              </button>
            ))}
          </div>
        )}
        {trace.sourceViews && trace.sourceViews.length > 0 && (
          <details className="rounded-lg border border-slate-200 bg-white">
            <summary className="flex list-none items-center gap-2 px-3 py-2 text-xs font-bold text-slate-500">
              기술 세부
              <span className="ml-auto transition group-open:rotate-90">
                <ChevronRight size={13} />
              </span>
            </summary>
            <div className="space-y-2 border-t border-slate-100 px-3 py-2">
              <span className="inline-flex rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-500">
                {toolLabel(trace)}
              </span>
              <div className="flex flex-wrap gap-2">
                {trace.sourceViews.map((view) => (
                  <span
                    key={view}
                    className="rounded-full bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-500"
                  >
                    {view}
                  </span>
                ))}
              </div>
            </div>
          </details>
        )}
        {trace.sql && (
          <details className="rounded-lg border border-slate-200 bg-white">
            <summary className="px-3 py-2 text-xs font-bold text-slate-500">SQL</summary>
            <pre className="chat-scrollbar max-h-44 overflow-auto rounded-b-lg bg-slate-950 px-3 py-2 text-[11px] leading-5 text-slate-50">
              {trace.sql}
            </pre>
          </details>
        )}
      </div>
    </details>
  );
}

function QuickSearchResultsPanel({
  onClear,
  loading,
  results,
  error,
  onMaterialClick,
}: {
  onClear: () => void;
  loading: boolean;
  results: QuickSearchResult | null;
  error: string | null;
  onMaterialClick: (material: QuickSearchMaterial) => void;
}) {
  if (!loading && !error && !results) {
    return null;
  }

  return (
    <div className="mb-3 rounded-[18px] border border-slate-200 bg-slate-50 p-2.5">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-600">
          <Search size={13} />
          자재 검색 결과
        </span>
        {(results || error) && (
          <button
            type="button"
            onClick={onClear}
            className="chat-focus-ring inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 hover:bg-slate-50"
            aria-label="자재 검색 결과 닫기"
          >
            <X size={14} />
          </button>
        )}
      </div>

      {loading && (
        <div className="flex items-center gap-2 rounded-[12px] border border-blue-100 bg-blue-50/80 px-3 py-2 text-sm font-medium text-blue-700">
          <LoaderCircle size={14} className="animate-spin" />
          검색 중...
        </div>
      )}

      {error && (
        <div className="rounded-[12px] border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-medium text-rose-700">
          {error}
        </div>
      )}

      {results && !loading && (
        <div className="space-y-2">
          {results.materials.length > 0 && (
            <div className="space-y-1.5">
              <p className="px-1 text-[11px] font-black uppercase tracking-[0.16em] text-slate-400">
                자재 ({results.materials.length})
              </p>
              {results.materials.slice(0, 5).map((material) => (
                <button
                  key={material.materialCode}
                  type="button"
                  onClick={() => onMaterialClick(material)}
                  className="chat-focus-ring w-full rounded-[12px] border border-slate-200 bg-white px-3 py-2 text-left transition hover:border-slate-300 hover:bg-slate-50"
                >
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-sm font-bold text-slate-800">{material.materialName}</p>
                    <span className="shrink-0 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-500">
                      {material.materialCode}
                    </span>
                  </div>
                  <div className="mt-1 flex items-center gap-3 text-[11px] font-medium text-slate-500">
                    {material.location && <span>{material.location}</span>}
                    {material.currentStockQty !== null && <span>현재 {material.currentStockQty.toLocaleString()}</span>}
                    {material.safeStockQty !== null && (
                      <span
                        className={
                          material.currentStockQty !== null &&
                          material.safeStockQty !== null &&
                          material.currentStockQty < material.safeStockQty
                            ? 'text-rose-600'
                            : ''
                        }
                      >
                        안전 {material.safeStockQty.toLocaleString()}
                      </span>
                    )}
                  </div>
                </button>
              ))}
            </div>
          )}

          {results.recentTransactions.length > 0 && (
            <div className="space-y-1.5">
              <p className="px-1 text-[11px] font-black uppercase tracking-[0.16em] text-slate-400">
                최근 거래 ({results.recentTransactions.length})
              </p>
              {results.recentTransactions.slice(0, 3).map((tx) => (
                <div key={tx.id} className="rounded-[12px] border border-slate-200 bg-white px-3 py-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-bold text-slate-800">{tx.materialCode}</span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${tx.transactionType === 'IN' ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`}
                    >
                      {tx.transactionType === 'IN'
                        ? '입고'
                        : tx.transactionType === 'OUT'
                          ? '출고'
                          : tx.transactionType}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] font-medium text-slate-500">
                    {tx.quantity.toLocaleString()} · {tx.transactionDate}
                  </p>
                </div>
              ))}
            </div>
          )}

          {results.currentClosing && (
            <div className="rounded-[12px] border border-slate-200 bg-white px-3 py-2">
              <p className="text-[11px] font-black uppercase tracking-[0.16em] text-slate-400">월마감 상태</p>
              <div className="mt-1 flex items-center justify-between">
                <span className="text-sm font-bold text-slate-800">{results.currentClosing.closingMonth}</span>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${results.currentClosing.status === 'CLOSED' ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}
                >
                  {results.currentClosing.status === 'CLOSED' ? '마감 완료' : '미마감'}
                </span>
              </div>
            </div>
          )}

          {results.materials.length === 0 && results.recentTransactions.length === 0 && !results.currentClosing && (
            <div className="rounded-[12px] border border-slate-200 bg-white px-3 py-2 text-center text-sm text-slate-500">
              검색 결과가 없습니다.
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function ChatMessageBubble({ message }: { message: ChatMessage }) {
  const isUser = message.role === 'user';
  const bubbleTone = isUser
    ? 'bg-blue-600 text-white'
    : message.status === 'error'
      ? 'border border-rose-200 bg-rose-50 text-rose-700'
      : 'border border-slate-200 bg-white text-slate-700';

  return (
    <article
      data-testid={`message-${message.role}-${message.id}`}
      data-message-role={message.role}
      className={`flex flex-col gap-2 ${isUser ? 'items-end' : 'items-start'}`}
    >
      <div className={`max-w-[92%] rounded-xl px-3 py-2.5 shadow-sm ${bubbleTone}`}>
        <div
          className={`mb-1.5 flex items-center gap-2 text-[11px] font-bold ${isUser ? 'justify-end text-blue-100' : 'text-slate-400'}`}
        >
          {!isUser && <Bot size={12} />}
          <span>{isUser ? '내 질문' : 'AI'}</span>
          {isUser && <MessageCircle size={12} />}
          {message.status === 'pending' && <LoaderCircle size={12} className="animate-spin" />}
        </div>
        <p className="whitespace-pre-wrap text-sm leading-5">{message.content}</p>
      </div>

      {!isUser && message.toolTrace && message.toolTrace.length > 0 && (
        <div className="w-full max-w-[92%] space-y-2">
          {message.toolTrace.map((trace) => (
            <TraceDisclosure key={`${message.id}-${trace.kind}-${trace.title}-${trace.summary}`} trace={trace} />
          ))}
        </div>
      )}

      <span className={`px-1 text-[11px] font-medium text-slate-400 ${isUser ? 'text-right' : 'text-left'}`}>
        {formatTimestamp(message.createdAt)}
      </span>
    </article>
  );
}

function SettingsModal({
  open,
  onClose,
  providers,
  credentials,
  settings,
  setSettings,
  testResult,
  onSave,
  onTest,
  error,
  info,
  testing,
  saving,
}: {
  open: boolean;
  onClose: () => void;
  providers: ProviderDescriptor[];
  credentials: Record<string, ProviderCredential>;
  settings: SettingsState;
  setSettings: (next: SettingsState) => void;
  testResult: CredentialConnectionTestResponse | null;
  onSave: () => void;
  onTest: () => void;
  error: string | null;
  info: string | null;
  testing: boolean;
  saving: boolean;
}) {
  const activeProvider =
    providers.find((item) => item.provider === settings.provider) ?? getProviderFallback(settings.provider);
  const activeModels =
    activeProvider.models.length > 0 ? activeProvider.models : getProviderFallback(activeProvider.provider).models;
  const activeCredential = credentials[settings.provider];
  const credentialMeta = getProviderCredentialPresentation(settings.provider, activeCredential);
  const isCurrentTestResult = testResult?.provider === settings.provider && testResult?.model === settings.model;
  const requiresApiKey = settings.provider !== 'gemma';
  const canSave =
    !saving && !testing && (!requiresApiKey || Boolean(settings.apiKey.trim() || activeCredential?.hasKey));
  const canTest = !testing && (!requiresApiKey || Boolean(settings.apiKey.trim()));

  useEffect(() => {
    if (!open) {
      return;
    }
    if (!activeModels.some((model) => model.id === settings.model)) {
      setSettings({
        ...settings,
        model: activeModels[0]?.id ?? settings.model,
      });
    }
  }, [activeModels, open, setSettings, settings]);

  if (!open || typeof document === 'undefined') {
    return null;
  }

  return createPortal(
    <div className="fixed inset-0 z-[9999] flex items-end justify-center bg-slate-950/50 p-4 backdrop-blur-sm md:items-center">
      <button type="button" className="absolute inset-0" aria-label="설정 닫기" onClick={onClose} />
      <section
        role="dialog"
        aria-modal="true"
        aria-label="AI 설정"
        className="relative z-[10000] w-full max-w-3xl overflow-hidden rounded-[20px] border border-slate-200 bg-white shadow-[0_28px_80px_rgba(15,23,42,0.18)]"
      >
        <header className="flex items-start justify-between border-b border-slate-200/80 bg-slate-50/80 px-5 py-4">
          <div>
            <p className="text-[11px] font-black text-slate-500">AI 설정</p>
            <h3 className="mt-1 text-xl font-black text-slate-900">모델 연결</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="chat-focus-ring rounded-2xl border border-slate-200 bg-white p-2 text-slate-500 transition hover:bg-slate-50"
            aria-label="설정 닫기"
          >
            <X size={18} />
          </button>
        </header>

        <div className="grid gap-0 lg:grid-cols-[250px_minmax(0,1fr)]">
          <aside className="border-b border-slate-200 bg-slate-50 p-4 lg:border-b-0 lg:border-r">
            <div className="space-y-2">
              {providers.map((provider) => {
                const active = provider.provider === settings.provider;
                return (
                  <button
                    key={provider.provider}
                    type="button"
                    onClick={() =>
                      setSettings({
                        ...settings,
                        provider: provider.provider,
                        model: provider.models[0]?.id ?? settings.model,
                        apiKey: '',
                      })
                    }
                    className={`chat-focus-ring w-full rounded-[20px] border px-3 py-3 text-left transition ${
                      active
                        ? 'border-blue-200 bg-white shadow-sm'
                        : 'border-transparent bg-transparent hover:bg-white/80'
                    }`}
                  >
                    <div className="flex items-center gap-3">
                      <ProviderBadge provider={provider.provider} label={provider.label} active={active} />
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-black text-slate-900">{provider.label}</p>
                        <p className="truncate text-xs text-slate-500">{provider.description ?? '모델 카탈로그'}</p>
                      </div>
                    </div>
                    <div className="mt-3 flex items-center justify-between gap-2 text-[11px] font-semibold text-slate-400">
                      <span className="truncate">
                        {getProviderCredentialPresentation(provider.provider, credentials[provider.provider]).label}
                      </span>
                      <span>{provider.models.length} models</span>
                    </div>
                  </button>
                );
              })}
            </div>
          </aside>

          <div className="grid gap-5 p-5">
            <div className="grid gap-4 md:grid-cols-2">
              <label className="grid gap-2">
                <span className="text-xs font-black uppercase tracking-[0.16em] text-slate-400">Provider</span>
                <select
                  value={settings.provider}
                  onChange={(event) => {
                    const provider = event.target.value;
                    const nextModels = getProviderModels(provider, providers);
                    setSettings({
                      ...settings,
                      provider,
                      model: nextModels[0]?.id ?? settings.model,
                      apiKey: '',
                    });
                  }}
                  className="chat-focus-ring rounded-[18px] border border-slate-200 bg-white px-4 py-3 text-sm font-semibold text-slate-700"
                >
                  {providers.map((provider) => (
                    <option key={provider.provider} value={provider.provider}>
                      {provider.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="grid gap-2">
                <span className="text-xs font-black uppercase tracking-[0.16em] text-slate-400">Model</span>
                <select
                  value={settings.model}
                  onChange={(event) => setSettings({ ...settings, model: event.target.value })}
                  className="chat-focus-ring rounded-[18px] border border-slate-200 bg-white px-4 py-3 text-sm font-semibold text-slate-700"
                >
                  {activeModels.map((model) => (
                    <option key={model.id} value={model.id}>
                      {model.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="grid gap-3 md:grid-cols-2">
              <div className="rounded-[20px] border border-slate-200 bg-slate-50 px-4 py-3">
                <p className="text-[11px] font-black uppercase tracking-[0.16em] text-slate-400">실행 방식</p>
                <p className="mt-1 text-sm font-bold text-slate-700">{requiresApiKey ? '서버 API' : '브라우저 내장'}</p>
                <p className="mt-2 text-xs leading-5 text-slate-500">{credentialMeta.detail}</p>
              </div>
              <div className="rounded-[20px] border border-slate-200 bg-slate-50 px-4 py-3">
                <p className="text-[11px] font-black uppercase tracking-[0.16em] text-slate-400">연결 상태</p>
                <p className="mt-1 text-sm font-bold text-slate-700">
                  {isCurrentTestResult
                    ? testResult?.success
                      ? '방금 실행 확인 완료'
                      : '실행 확인 실패'
                    : credentialMeta.label}
                </p>
                <p className="mt-2 text-xs leading-5 text-slate-500">
                  {isCurrentTestResult
                    ? `${testResult?.message} · ${formatDateTime(testResult?.checkedAt)}`
                    : credentialMeta.detail}
                </p>
              </div>
            </div>

            <div className="grid gap-3 md:grid-cols-2">
              <div className="rounded-[20px] border border-slate-200 bg-white px-4 py-3">
                <p className="text-[11px] font-black uppercase tracking-[0.16em] text-slate-400">API 키</p>
                {requiresApiKey ? (
                  <div className="mt-2">
                    <div className="relative">
                      <KeyRound
                        size={15}
                        className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
                      />
                      <input
                        type="password"
                        value={settings.apiKey}
                        onChange={(event) => setSettings({ ...settings, apiKey: event.target.value })}
                        placeholder={activeCredential?.hasKey ? '저장된 키 유지' : 'API 키 입력'}
                        className="chat-focus-ring w-full rounded-[14px] border border-slate-200 bg-white py-2.5 pl-9 pr-3 text-sm font-medium text-slate-700 placeholder:text-slate-300"
                      />
                    </div>
                  </div>
                ) : (
                  <p className="mt-2 text-sm font-bold text-slate-700">키 입력 없음</p>
                )}
                <p className="mt-2 text-xs leading-5 text-slate-500">
                  {requiresApiKey
                    ? activeCredential?.hasKey
                      ? '비워두면 저장된 키를 그대로 씁니다.'
                      : '키를 저장해야 백엔드 AI가 응답합니다.'
                    : '로컬 브라우저 모델을 사용합니다.'}
                </p>
              </div>
              <div className="rounded-[20px] border border-slate-200 bg-white px-4 py-3">
                <p className="text-[11px] font-black uppercase tracking-[0.16em] text-slate-400">선택된 모델</p>
                <p className="mt-1 text-sm font-bold text-slate-700">
                  {activeModels.find((model) => model.id === settings.model)?.name ?? settings.model}
                </p>
                <p className="mt-2 text-xs leading-5 text-slate-500">
                  {activeProvider.description ?? credentialMeta.detail}
                </p>
              </div>
            </div>

            {(error || info || isCurrentTestResult) && (
              <div className="space-y-2">
                {error && (
                  <div className="rounded-[18px] border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-700">
                    {error}
                  </div>
                )}
                {!error && isCurrentTestResult && (
                  <div
                    className={`rounded-[18px] border px-4 py-3 text-sm font-medium ${testResult?.success ? 'border-emerald-200 bg-emerald-50 text-emerald-700' : 'border-rose-200 bg-rose-50 text-rose-700'}`}
                  >
                    {testResult?.message}
                  </div>
                )}
                {!error && info && (
                  <div className="rounded-[18px] border border-blue-100 bg-blue-50 px-4 py-3 text-sm font-medium text-blue-700">
                    {info}
                  </div>
                )}
              </div>
            )}

            <footer className="flex justify-end gap-3 border-t border-slate-200 pt-4">
              <div className="flex justify-end gap-3">
                <button
                  type="button"
                  onClick={onTest}
                  disabled={!canTest}
                  className="chat-focus-ring inline-flex items-center justify-center gap-2 rounded-[18px] border border-slate-200 px-4 py-3 text-sm font-bold text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {testing && <LoaderCircle size={15} className="animate-spin" />}
                  실행 확인
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="chat-focus-ring rounded-[18px] border border-slate-200 px-4 py-3 text-sm font-bold text-slate-500 transition hover:bg-slate-50"
                >
                  취소
                </button>
                <button
                  type="button"
                  onClick={onSave}
                  disabled={!canSave}
                  className="chat-focus-ring inline-flex items-center justify-center gap-2 rounded-[18px] bg-blue-600 px-4 py-3 text-sm font-bold text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-blue-300"
                >
                  {saving && <LoaderCircle size={15} className="animate-spin" />}
                  저장
                </button>
              </div>
            </footer>
          </div>
        </div>
      </section>
    </div>,
    document.body,
  );
}

function EmptyPromptState({ message = '질문을 입력하세요' }: { message?: string }) {
  return (
    <div className="flex h-full items-center justify-center px-4 text-center">
      <p className="text-sm font-semibold text-slate-400">{message}</p>
    </div>
  );
}

function ConversationSearchBar({
  value,
  onChange,
  matchCount,
}: {
  value: string;
  onChange: (next: string) => void;
  matchCount: number;
}) {
  return (
    <div className="mb-3">
      <div className="relative">
        <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
        <input
          type="text"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder="대화 내용 검색"
          className="chat-focus-ring w-full rounded-[14px] border border-slate-200 bg-white py-2.5 pl-9 pr-20 text-sm font-medium text-slate-700 placeholder:text-slate-300"
        />
        <div className="absolute right-2 top-1/2 flex -translate-y-1/2 items-center gap-1">
          {value.trim() && (
            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-500">
              {matchCount}건
            </span>
          )}
          {value && (
            <button
              type="button"
              onClick={() => onChange('')}
              className="chat-focus-ring inline-flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-600"
              aria-label="대화 검색 초기화"
            >
              <X size={13} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function Composer({
  value,
  onChange,
  onSend,
  onStop,
  disabled,
  loading,
  onCommand,
}: {
  value: string;
  onChange: (next: string) => void;
  onSend: () => void;
  onStop: () => void;
  disabled: boolean;
  loading: boolean;
  onCommand: (command: string) => void;
}) {
  const [showCommands, setShowCommands] = useState(false);
  const [commandFilter, setCommandFilter] = useState('');
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const filteredCommands = useMemo(() => {
    if (!commandFilter) return SLASH_COMMANDS;
    return SLASH_COMMANDS.filter(
      (cmd) => cmd.command.startsWith(commandFilter) || cmd.description.includes(commandFilter),
    );
  }, [commandFilter]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      if (value.startsWith('/')) {
        const trimmed = value.trim();
        if (
          trimmed === '/help' ||
          trimmed === '/stock' ||
          trimmed === '/inbound' ||
          trimmed === '/outbound' ||
          trimmed === '/close'
        ) {
          onCommand(trimmed);
          onChange('');
          setShowCommands(false);
          setCommandFilter('');
          return;
        }
        if (trimmed === '/search') {
          onCommand(trimmed);
          setShowCommands(false);
          setCommandFilter('');
          return;
        }
        if (trimmed.startsWith('/search ')) {
          onCommand(trimmed);
          onChange('');
          setShowCommands(false);
          setCommandFilter('');
          return;
        }
      }
      onSend();
    }
  };

  const handleChange = (nextValue: string) => {
    onChange(nextValue);
    if (nextValue.startsWith('/')) {
      setShowCommands(true);
      setCommandFilter(nextValue.split(' ')[0] ?? '');
    } else {
      setShowCommands(false);
      setCommandFilter('');
    }
  };

  const handleCommandSelect = (cmd: (typeof SLASH_COMMANDS)[number]) => {
    if (cmd.command === '/search') {
      onChange('/search ');
      setShowCommands(false);
      setCommandFilter('');
      textareaRef.current?.focus();
    } else {
      onCommand(cmd.command);
      onChange('');
      setShowCommands(false);
      setCommandFilter('');
    }
  };

  return (
    <div className="relative">
      {showCommands && filteredCommands.length > 0 && (
        <div className="absolute bottom-full left-0 right-0 z-20 mb-2 overflow-hidden rounded-[14px] border border-slate-200 bg-white shadow-[0_14px_40px_rgba(15,23,42,0.12)]">
          {filteredCommands.map((cmd) => (
            <button
              key={cmd.command}
              type="button"
              onClick={() => handleCommandSelect(cmd)}
              className="flex w-full items-center gap-3 px-4 py-2.5 text-left transition hover:bg-blue-50"
            >
              <span className="text-sm font-bold text-blue-600">{cmd.command}</span>
              <span className="text-xs text-slate-500">{cmd.description}</span>
            </button>
          ))}
        </div>
      )}
      <div className="rounded-lg border border-slate-200 bg-slate-50 p-2">
        <div className="flex gap-2">
          <textarea
            ref={textareaRef}
            value={value}
            onChange={(event) => handleChange(event.target.value)}
            onKeyDown={handleKeyDown}
            rows={2}
            placeholder="재고 내용을 질문하세요 ( / 명령어 사용 가능)"
            className="chat-focus-ring chat-scrollbar min-h-[58px] flex-1 resize-none rounded-md border border-transparent bg-white px-3 py-2 text-sm leading-5 text-slate-700 shadow-sm placeholder:text-slate-300"
          />
          <div className="flex flex-col justify-end gap-2">
            {loading ? (
              <button
                type="button"
                onClick={onStop}
                className="chat-focus-ring inline-flex h-10 w-10 items-center justify-center rounded-full bg-slate-900 text-white transition hover:bg-slate-800"
                aria-label="응답 중단"
              >
                <Square size={16} fill="currentColor" />
              </button>
            ) : (
              <button
                type="button"
                onClick={onSend}
                disabled={disabled}
                className="chat-focus-ring inline-flex h-10 w-10 items-center justify-center rounded-full bg-blue-600 text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-slate-300"
                aria-label="메시지 전송"
              >
                <Send size={16} />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function ChatPanelView({
  mobileOpen,
  onCloseMobile,
  collapsed,
  onToggleCollapse,
  width,
  onPreferencesChange,
  workspace,
}: ChatPanelViewProps) {
  const navigate = useNavigate();
  const listRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [conversationSearch, setConversationSearch] = useState('');
  const [settings, setSettings] = useState<SettingsState>({
    provider: workspace.draft.provider,
    model: workspace.draft.model,
    apiKey: '',
  });

  const activeProviderLabel = useMemo(
    () => getProviderLabel(workspace.draft.provider, workspace.providers),
    [workspace.draft.provider, workspace.providers],
  );
  const activeCredentialMeta = getProviderCredentialPresentation(
    workspace.draft.provider,
    workspace.credentials[workspace.draft.provider],
  );
  const hasActiveKey = workspace.draft.provider === 'gemma' || workspace.credentials[workspace.draft.provider]?.hasKey;
  const messageCount = workspace.messages.length;
  const normalizedConversationSearch = conversationSearch.trim().toLowerCase();
  const visibleMessages = useMemo(() => {
    if (!normalizedConversationSearch) {
      return workspace.messages;
    }
    return workspace.messages.filter((message) => message.content.toLowerCase().includes(normalizedConversationSearch));
  }, [normalizedConversationSearch, workspace.messages]);

  const updateSettings = (next: SettingsState) => {
    workspace.clearNotices();
    setSettings(next);
  };

  useEffect(() => {
    if (messageCount === 0) {
      return;
    }
    const listElement = listRef.current;
    if (!listElement) {
      return;
    }
    if (typeof listElement.scrollTo === 'function') {
      listElement.scrollTo({
        top: listElement.scrollHeight,
        behavior: 'smooth',
      });
      return;
    }
    listElement.scrollTop = listElement.scrollHeight;
  }, [messageCount]);

  useEffect(() => {
    if (!menuOpen) {
      return;
    }

    const handlePointerDown = (event: MouseEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    };

    window.addEventListener('mousedown', handlePointerDown);
    return () => window.removeEventListener('mousedown', handlePointerDown);
  }, [menuOpen]);

  const syncSettingsState = () => {
    updateSettings({
      provider: workspace.draft.provider,
      model: workspace.draft.model,
      apiKey: '',
    });
  };

  const handleOpenSettings = () => {
    workspace.clearNotices();
    syncSettingsState();
    setMenuOpen(false);
    setSettingsOpen(true);
  };

  const handleTestCredential = async () => {
    await workspace.testCredential(settings);
  };

  const handleSaveSettings = async () => {
    const saved = await workspace.applySettings(settings);
    if (!saved) {
      return;
    }
    onPreferencesChange?.(saved);
    updateSettings(settings);
    setSettingsOpen(false);
  };

  const handleSend = async (prompt?: string) => {
    await workspace.sendMessage(prompt);
  };

  const handleResetConversation = () => {
    workspace.resetConversation();
    setMenuOpen(false);
  };

  const handleCommand = useCallback(
    (command: string) => {
      if (command === '/stock') {
        navigate('/stock/current');
      } else if (command === '/inbound') {
        navigate('/inbound');
      } else if (command === '/outbound') {
        navigate('/outbound');
      } else if (command === '/close') {
        navigate('/closing');
      } else if (command === '/help') {
        workspace.setComposerValue(
          '/help — 사용 가능한 명령어:\n/search <검색어> — 빠른 검색\n/stock — 재고 현황\n/inbound — 입고 현황\n/outbound — 출고 현황\n/close — 월마감 확인',
        );
      } else if (command === '/search') {
        workspace.setComposerValue('/search ');
      } else if (command.startsWith('/search ')) {
        const query = command.replace('/search ', '').trim();
        if (query) {
          workspace.setQuickSearchQuery(query);
          void workspace.executeQuickSearch(query);
        }
      }
    },
    [navigate, workspace],
  );

  const handleMaterialClick = useCallback(
    (material: QuickSearchMaterial) => {
      navigate(`/stock/current?q=${encodeURIComponent(material.materialCode)}`);
    },
    [navigate],
  );

  const handlePanelAction = () => {
    setMenuOpen(false);
    if (mobileOpen) {
      onCloseMobile();
      return;
    }
    onToggleCollapse();
  };

  const renderExpandedPanel = (mode: 'desktop' | 'mobile') => (
    <div className="flex h-full min-h-0 flex-col bg-white">
      <header className="border-b border-slate-200/80 px-3 py-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-3">
              <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-blue-600 text-white">
                <Bot size={18} />
              </div>
              <div className="min-w-0">
                <p className="text-[11px] font-black text-blue-600">AI 질의</p>
                <h2 className="truncate text-base font-black text-slate-900">재고 질의</h2>
              </div>
            </div>

            <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px] font-semibold">
              <span className={`rounded-md px-2 py-0.5 ${activeCredentialMeta.tone}`}>
                {activeCredentialMeta.label}
              </span>
              <span className="rounded-md bg-blue-50 px-2 py-0.5 text-blue-700">{activeProviderLabel}</span>
              <span className="rounded-md bg-slate-100 px-2 py-0.5 text-slate-500">{workspace.draft.model}</span>
            </div>
          </div>

          <div className="relative shrink-0" ref={menuRef}>
            <button
              type="button"
              onClick={() => setMenuOpen((current) => !current)}
              className="chat-focus-ring inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 transition hover:bg-slate-50"
              aria-label="채팅 메뉴"
            >
              <MoreHorizontal size={18} />
            </button>

            {menuOpen && (
              <div className="absolute right-0 top-[calc(100%+8px)] z-30 min-w-[190px] overflow-hidden rounded-[20px] border border-slate-200 bg-white p-1.5 shadow-[0_18px_48px_rgba(15,23,42,0.14)]">
                <button
                  type="button"
                  onClick={handleOpenSettings}
                  className="chat-focus-ring flex w-full items-center gap-3 rounded-2xl px-3 py-2.5 text-left text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
                >
                  <Settings size={16} />
                  설정
                </button>
                <button
                  type="button"
                  onClick={handleResetConversation}
                  className="chat-focus-ring flex w-full items-center gap-3 rounded-2xl px-3 py-2.5 text-left text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
                >
                  <Trash2 size={16} />
                  대화 초기화
                </button>
                <button
                  type="button"
                  onClick={handlePanelAction}
                  className="chat-focus-ring flex w-full items-center gap-3 rounded-2xl px-3 py-2.5 text-left text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
                >
                  {mode === 'mobile' ? <X size={16} /> : <ChevronRight size={16} />}
                  {mode === 'mobile' ? '패널 닫기' : '패널 접기'}
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col px-3 py-3">
        <ConversationSearchBar
          value={conversationSearch}
          onChange={setConversationSearch}
          matchCount={visibleMessages.length}
        />

        <QuickSearchResultsPanel
          onClear={workspace.clearQuickSearch}
          loading={workspace.quickSearchLoading}
          results={workspace.quickSearchResults}
          error={workspace.quickSearchError}
          onMaterialClick={handleMaterialClick}
        />

        <section className="flex min-h-0 flex-1 flex-col rounded-lg border border-slate-200 bg-white">
          <div
            ref={listRef}
            className="chat-scrollbar flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto rounded-t-lg px-3 py-3"
          >
            {workspace.requestState.bootstrapping ? (
              <div className="flex flex-1 items-center justify-center">
                <div className="flex items-center gap-2 rounded-full bg-blue-50 px-4 py-2 text-sm font-semibold text-blue-700">
                  <LoaderCircle size={16} className="animate-spin" />
                  설정을 불러오는 중입니다
                </div>
              </div>
            ) : visibleMessages.length > 0 ? (
              visibleMessages.map((message) => <ChatMessageBubble key={message.id} message={message} />)
            ) : (
              <EmptyPromptState
                message={normalizedConversationSearch ? '대화 검색 결과가 없습니다' : '질문을 입력하세요'}
              />
            )}
          </div>

          <div className="shrink-0 space-y-2 border-t border-slate-100 bg-white p-3 pb-4">
            {workspace.requestState.error && (
              <div className="rounded-[12px] border border-rose-200 bg-rose-50 px-3 py-2.5 text-sm font-medium text-rose-700">
                {workspace.requestState.error}
              </div>
            )}
            {workspace.requestState.info && (
              <div className="rounded-[12px] border border-blue-100 bg-blue-50 px-3 py-2.5 text-sm font-medium text-blue-700">
                {workspace.requestState.info}
              </div>
            )}
            <Composer
              value={workspace.composerValue}
              onChange={workspace.setComposerValue}
              onSend={() => void handleSend()}
              onStop={workspace.stopResponse}
              disabled={!workspace.composerValue.trim() || workspace.requestState.sendingMessage}
              loading={workspace.requestState.sendingMessage}
              onCommand={handleCommand}
            />
          </div>
        </section>
      </div>

      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        providers={workspace.providers}
        credentials={workspace.credentials}
        settings={settings}
        setSettings={updateSettings}
        testResult={workspace.credentialTestResult}
        onSave={() => void handleSaveSettings()}
        onTest={() => void handleTestCredential()}
        error={workspace.requestState.error}
        info={workspace.requestState.info}
        testing={workspace.requestState.testingCredential}
        saving={workspace.requestState.savingSettings}
      />
    </div>
  );

  const renderCollapsedRail = () => (
    <div className="flex h-full items-start justify-center px-1.5 py-4">
      <div className="flex flex-col items-center gap-3 rounded-[24px] border border-blue-100/80 bg-white/88 px-2 py-2.5 shadow-[0_16px_36px_rgba(15,23,42,0.08)] backdrop-blur">
        <button
          type="button"
          onClick={onToggleCollapse}
          className="chat-focus-ring flex h-10 w-10 items-center justify-center rounded-[16px] bg-blue-600 text-white shadow-[0_14px_34px_rgba(37,99,235,0.24)]"
          aria-label="채팅 패널 펼치기"
        >
          <MessageCircle size={16} />
        </button>

        <div className="flex flex-col items-center gap-1">
          <span className={`h-2.5 w-2.5 rounded-full ${hasActiveKey ? 'bg-emerald-500' : 'bg-amber-500'}`} />
          <span className="text-[10px] font-black tracking-[0.08em] text-slate-500">AI</span>
          <span className="text-[10px] font-semibold text-slate-400">열기</span>
        </div>
      </div>
    </div>
  );

  return (
    <>
      <aside
        className={`hidden min-h-0 flex-col transition-[width] duration-200 ease-out lg:flex ${
          collapsed
            ? 'bg-transparent shadow-none'
            : 'border-l border-slate-200/80 bg-white/96 shadow-[0_24px_60px_rgba(15,23,42,0.08)]'
        }`}
        style={{ width }}
        aria-label="채팅 패널"
      >
        {collapsed ? renderCollapsedRail() : renderExpandedPanel('desktop')}
      </aside>

      <div
        className={`fixed inset-0 z-[60] lg:hidden ${mobileOpen ? 'pointer-events-auto' : 'pointer-events-none'}`}
        aria-hidden={!mobileOpen}
      >
        <button
          type="button"
          className={`absolute inset-0 bg-slate-950/40 backdrop-blur-sm transition-opacity duration-300 ${mobileOpen ? 'opacity-100' : 'opacity-0'}`}
          aria-label="채팅 패널 닫기"
          onClick={onCloseMobile}
        />
        <div
          className={`absolute right-0 top-0 h-full w-full max-w-[430px] border-l border-slate-200 bg-white shadow-[0_28px_90px_rgba(15,23,42,0.24)] transition-transform duration-300 ${
            mobileOpen ? 'translate-x-0' : 'translate-x-full'
          }`}
        >
          {mobileOpen ? renderExpandedPanel('mobile') : null}
        </div>
      </div>
    </>
  );
}

function ChatPanelWithWorkspace(props: ChatPanelProps) {
  const workspace = useChatWorkspace();
  return <ChatPanelView {...props} workspace={workspace} />;
}

export default function ChatPanel(props: ChatPanelProps) {
  if (props.workspace) {
    return <ChatPanelView {...props} workspace={props.workspace} />;
  }

  return <ChatPanelWithWorkspace {...props} />;
}
