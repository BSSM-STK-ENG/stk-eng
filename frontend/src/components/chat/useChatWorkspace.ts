import { useCallback, useEffect, useRef, useState } from 'react';
import {
  deleteChatCredential,
  getAiPreferences,
  getChatCredentials,
  getChatModels,
  getChatProviders,
  saveAiPreferences,
  saveChatCredential,
  sendChatMessage,
  sendQuickSearch,
  testChatCredential,
} from '../../api/chat';
import type {
  AiPreferences,
  ChatMessage,
  CredentialConnectionTestResponse,
  ProviderCredential,
  ProviderDescriptor,
  ProviderType,
  QuickSearchResult,
} from '../../types/chat';
import { generateBrowserGemmaResponse, getBrowserGemmaStatus } from './browserGemma';
import { DEFAULT_PROVIDER_CATALOG } from './chatDefaults';
import { buildInventoryChatContext } from './inventoryContext';

type ChatDraft = {
  provider: ProviderType;
  model: string;
};

type SettingsPayload = {
  provider: ProviderType;
  model: string;
  apiKey?: string;
};

type RequestState = {
  bootstrapping: boolean;
  sendingMessage: boolean;
  testingCredential: boolean;
  savingSettings: boolean;
  deletingCredential: boolean;
  error: string | null;
  info: string | null;
};

const GEMMA_PROVIDER: ProviderDescriptor = DEFAULT_PROVIDER_CATALOG.find(
  (provider) => provider.provider === 'gemma',
) ?? {
  provider: 'gemma',
  label: 'Gemma 4',
  description: 'API 키 없이 브라우저에서 내장 Gemma 4를 실행합니다.',
  models: [
    {
      id: 'gemma4',
      name: 'Gemma 4',
      provider: 'gemma',
      recommended: true,
      description: 'API 키 없이 브라우저에서 실행되는 기본 모델',
    },
  ],
};
const GEMMA_MODEL = GEMMA_PROVIDER.models[0]?.id ?? 'gemma4';
const GEMMA_CATALOG = [GEMMA_PROVIDER];
const GEMMA_PREFERENCES: AiPreferences = {
  provider: GEMMA_PROVIDER.provider,
  model: GEMMA_MODEL,
  chatPanelEnabled: true,
};
const GEMMA_DRAFT: ChatDraft = {
  provider: GEMMA_PREFERENCES.provider,
  model: GEMMA_PREFERENCES.model,
};
const LOCAL_EVIDENCE_PROVIDER = 'inventory-db';

function nowIso() {
  return new Date().toISOString();
}

function toErrorMessage(error: unknown, fallback: string) {
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return fallback;
}

function createTempId(prefix: string) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function getGemmaModel(model: string) {
  return GEMMA_PROVIDER.models.some((candidate) => candidate.id === model) ? model : GEMMA_MODEL;
}

function mergeProviderCatalog(remoteProviders: ProviderDescriptor[]) {
  const catalog = remoteProviders.length > 0 ? remoteProviders : [];
  if (catalog.some((provider) => provider.provider === GEMMA_PROVIDER.provider)) {
    return catalog;
  }
  return [...catalog, GEMMA_PROVIDER];
}

function credentialsToRecord(items: ProviderCredential[]) {
  const record = items.reduce<Record<string, ProviderCredential>>((acc, credential) => {
    acc[credential.provider] = credential;
    return acc;
  }, {});
  record[GEMMA_PROVIDER.provider] = createGemmaCredential();
  return record;
}

function getModelForProvider(provider: ProviderType, model: string, catalog: ProviderDescriptor[]) {
  if (provider === GEMMA_PROVIDER.provider) {
    return getGemmaModel(model);
  }
  const providerCatalog = catalog.find((candidate) => candidate.provider === provider);
  if (!providerCatalog || providerCatalog.models.length === 0) {
    return model;
  }
  return providerCatalog.models.some((candidate) => candidate.id === model)
    ? model
    : (providerCatalog.models[0]?.id ?? model);
}

function resolvePreferences(backendPreferences: AiPreferences | null, catalog: ProviderDescriptor[]): AiPreferences {
  if (!backendPreferences) {
    return GEMMA_PREFERENCES;
  }

  const provider = catalog.some((candidate) => candidate.provider === backendPreferences.provider)
    ? backendPreferences.provider
    : GEMMA_PROVIDER.provider;

  return {
    provider,
    model: getModelForProvider(provider, backendPreferences.model, catalog),
    chatPanelEnabled: backendPreferences.chatPanelEnabled,
  };
}

function createGemmaCredential(): ProviderCredential {
  return {
    provider: GEMMA_PROVIDER.provider,
    hasKey: true,
    maskedKey: '브라우저 내장',
    status: 'verified',
    validationStatus: 'success',
    validationMessage: 'API 키 없이 브라우저에서 Gemma 4를 실행합니다.',
    validatedAt: null,
  };
}

function isBackendSessionId(value: string | null) {
  return Boolean(value && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value));
}

function isBackendProvider(provider: ProviderType) {
  return provider !== GEMMA_PROVIDER.provider;
}

function compactContextLines(promptContext: string) {
  return promptContext
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => {
      if (!line || line === '[DB_CONTEXT]' || line === '[/DB_CONTEXT]') {
        return false;
      }
      return !/^(아래 값은|조회 기준 시간대|조회 기준일|질문:|응답 규칙:)/.test(line);
    });
}

function buildEvidenceFirstAnswer(inventoryContext: Awaited<ReturnType<typeof buildInventoryChatContext>>) {
  if (inventoryContext.directAnswer) {
    return inventoryContext.directAnswer;
  }
  if (!inventoryContext.promptContext || inventoryContext.toolTrace.length === 0) {
    return null;
  }

  const lines = compactContextLines(inventoryContext.promptContext);
  const metricLines = lines.filter((line) =>
    /^(현재 총 재고 수량|전체 품목 수|안정 품목|부족 품목|0개 품목|오늘 입고|오늘 출고|이번 달 입고|이번 달 출고|안전재고 이하 품목 수|조회 범위|조회 유형|거래 건수):/.test(
      line,
    ),
  );
  const exampleIndex = lines.findIndex((line) => line.startsWith('안전재고 이하 품목 예시:'));
  const exampleLines =
    exampleIndex >= 0
      ? lines
          .slice(exampleIndex + 1)
          .filter((line) => line.startsWith('- '))
          .slice(0, 5)
      : [];

  if (metricLines.length === 0 && exampleLines.length === 0) {
    return inventoryContext.toolTrace.map((trace) => trace.summary).join('\n');
  }

  const answerLines = ['DB 기준 요약입니다.', ...metricLines.slice(0, 8).map((line) => `- ${line}`)];
  if (exampleLines.length > 0) {
    answerLines.push('안전재고 이하 주요 품목:', ...exampleLines);
  }
  return answerLines.join('\n');
}

function getCredentialMessage(credential: ProviderCredential | undefined) {
  if (!credential) {
    return null;
  }
  if (credential.validationMessage) {
    return credential.validationMessage;
  }
  if (credential.maskedKey) {
    return `${credential.maskedKey} 저장됨`;
  }
  return credential.hasKey ? 'API 키가 저장되어 있습니다.' : null;
}

function createMissingCredential(provider: ProviderType): ProviderCredential {
  return {
    provider,
    hasKey: false,
    maskedKey: null,
    status: 'missing',
    validationStatus: 'unknown',
    validationMessage: null,
    validatedAt: null,
  };
}

function resolveBackendSessionId(runtimeSessionId: string | null) {
  return isBackendSessionId(runtimeSessionId) ? runtimeSessionId : null;
}

async function generateLocalFallbackAnswer(
  message: string,
  inventoryContext: Awaited<ReturnType<typeof buildInventoryChatContext>>,
) {
  return generateBrowserGemmaResponse(message, inventoryContext.promptContext);
}

function toSentAssistantMessage(message: ChatMessage, toolTrace: ChatMessage['toolTrace']): ChatMessage {
  return {
    ...message,
    status: 'sent',
    toolTrace: toolTrace && toolTrace.length > 0 ? toolTrace : message.toolTrace,
  };
}

function shouldUseBackend(provider: ProviderType, credentials: Record<string, ProviderCredential>) {
  if (!isBackendProvider(provider)) {
    return false;
  }
  return credentials[provider]?.hasKey === true;
}

function toErrorNotice(error: unknown, fallback: string) {
  return toErrorMessage(error, fallback).replace(/^Request failed with status code\s*/i, '요청 실패: ');
}

function isGemmaProvider(provider: ProviderType) {
  return provider === GEMMA_PROVIDER.provider;
}

async function ensureProviderCatalog() {
  try {
    const providerCatalog = mergeProviderCatalog(await getChatProviders());
    return Promise.all(
      providerCatalog.map(async (provider) => {
        if (provider.models.length > 0 || provider.provider === GEMMA_PROVIDER.provider) {
          return provider;
        }
        const models = await getChatModels(provider.provider).catch(() => []);
        return { ...provider, models };
      }),
    );
  } catch {
    return GEMMA_CATALOG;
  }
}

async function loadRemoteMetadata() {
  const [providerCatalog, backendCredentials, backendPreferences] = await Promise.all([
    ensureProviderCatalog(),
    getChatCredentials().catch(() => []),
    getAiPreferences().catch(() => null),
  ]);

  return {
    providerCatalog,
    credentialRecord: credentialsToRecord(backendCredentials),
    resolvedPreferences: resolvePreferences(backendPreferences, providerCatalog),
  };
}

function withUpdatedCredential(
  current: Record<string, ProviderCredential>,
  provider: ProviderType,
  credential: ProviderCredential | null,
) {
  return {
    ...current,
    [provider]: credential ?? createMissingCredential(provider),
    [GEMMA_PROVIDER.provider]: createGemmaCredential(),
  };
}

function validateApiKeyPayload(provider: ProviderType, apiKey?: string) {
  if (isGemmaProvider(provider)) {
    return null;
  }
  const trimmed = apiKey?.trim() ?? '';
  return trimmed || null;
}

function getProviderForDraft(provider: ProviderType, catalog: ProviderDescriptor[]) {
  return catalog.some((candidate) => candidate.provider === provider) ? provider : GEMMA_PROVIDER.provider;
}

function createLocalAssistantResponse(
  optimisticAssistantMessage: ChatMessage,
  optimisticUserMessage: ChatMessage,
  runtimeSessionId: string | null,
  content: string,
  toolTrace: ChatMessage['toolTrace'],
) {
  const nextSessionId = runtimeSessionId ?? createTempId('evidence-session');
  const assistantMessage: ChatMessage = {
    ...optimisticAssistantMessage,
    sessionId: nextSessionId,
    content,
    status: 'sent',
    toolTrace: toolTrace && toolTrace.length > 0 ? toolTrace : undefined,
  };
  const userMessage: ChatMessage = {
    ...optimisticUserMessage,
    sessionId: nextSessionId,
  };

  return { nextSessionId, assistantMessage, userMessage };
}

function commitAssistantMessages(
  current: ChatMessage[],
  optimisticUserMessage: ChatMessage,
  optimisticAssistantMessage: ChatMessage,
  nextUserMessage: ChatMessage,
  nextAssistantMessage: ChatMessage,
) {
  return current.map((item) => {
    if (item.id === optimisticAssistantMessage.id) {
      return nextAssistantMessage;
    }
    if (item.id === optimisticUserMessage.id) {
      return nextUserMessage;
    }
    return item;
  });
}

export type ChatWorkspaceState = {
  providers: ProviderDescriptor[];
  credentials: Record<string, ProviderCredential>;
  preferences: AiPreferences | null;
  draft: ChatDraft;
  messages: ChatMessage[];
  runtimeSessionId: string | null;
  composerValue: string;
  requestState: RequestState;
  credentialTestResult: CredentialConnectionTestResponse | null;
  quickSearchQuery: string;
  quickSearchResults: QuickSearchResult | null;
  quickSearchLoading: boolean;
  quickSearchError: string | null;
  setComposerValue: (value: string) => void;
  setQuickSearchQuery: (value: string) => void;
  refreshMetadata: () => Promise<void>;
  testCredential: (
    payload: SettingsPayload,
  ) => Promise<
    | CredentialConnectionTestResponse
    | { success: false; provider: ProviderType; model: string; message: string; checkedAt: string }
  >;
  sendMessage: (overrideText?: string) => Promise<unknown>;
  stopResponse: () => void;
  resetConversation: (infoMessage?: string) => void;
  applySettings: (payload: SettingsPayload) => Promise<AiPreferences | null>;
  removeCredential: (provider: ProviderType) => Promise<void>;
  clearNotices: () => void;
  executeQuickSearch: (query?: string) => Promise<void>;
  clearQuickSearch: () => void;
};

export function useChatWorkspace(): ChatWorkspaceState {
  const abortRef = useRef<AbortController | null>(null);
  const quickSearchAbortRef = useRef<AbortController | null>(null);
  const [providers, setProviders] = useState<ProviderDescriptor[]>(GEMMA_CATALOG);
  const [credentials, setCredentials] = useState<Record<string, ProviderCredential>>({
    [GEMMA_PROVIDER.provider]: createGemmaCredential(),
  });
  const [preferences, setPreferences] = useState<AiPreferences | null>(GEMMA_PREFERENCES);
  const [draft, setDraft] = useState<ChatDraft>(GEMMA_DRAFT);
  const [runtimeSessionId, setRuntimeSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [composerValue, setComposerValue] = useState('');
  const [credentialTestResult, setCredentialTestResult] = useState<CredentialConnectionTestResponse | null>(null);
  const [quickSearchQuery, setQuickSearchQuery] = useState('');
  const [quickSearchResults, setQuickSearchResults] = useState<QuickSearchResult | null>(null);
  const [quickSearchLoading, setQuickSearchLoading] = useState(false);
  const [quickSearchError, setQuickSearchError] = useState<string | null>(null);
  const [requestState, setRequestState] = useState<RequestState>({
    bootstrapping: true,
    sendingMessage: false,
    testingCredential: false,
    savingSettings: false,
    deletingCredential: false,
    error: null,
    info: null,
  });

  const refreshMetadata = useCallback(async () => {
    setRequestState((current) => ({ ...current, bootstrapping: true, error: null }));
    try {
      const { providerCatalog, credentialRecord, resolvedPreferences } = await loadRemoteMetadata();
      const provider = getProviderForDraft(resolvedPreferences.provider, providerCatalog);
      const model = getModelForProvider(provider, resolvedPreferences.model, providerCatalog);
      const nextPreferences = {
        ...resolvedPreferences,
        provider,
        model,
      };

      setProviders(providerCatalog);
      setCredentials(credentialRecord);
      setPreferences(nextPreferences);
      setDraft({ provider, model });
      setCredentialTestResult(null);
      setRequestState((current) => ({ ...current, bootstrapping: false, error: null }));
    } catch (error) {
      setProviders(GEMMA_CATALOG);
      setCredentials({ [GEMMA_PROVIDER.provider]: createGemmaCredential() });
      setPreferences(GEMMA_PREFERENCES);
      setDraft(GEMMA_DRAFT);
      setCredentialTestResult(null);
      setRequestState((current) => ({
        ...current,
        bootstrapping: false,
        error: toErrorNotice(error, 'AI 설정을 불러오지 못했습니다.'),
      }));
    }
  }, []);

  const testCredential = useCallback(
    async (payload: SettingsPayload) => {
      const selectedProvider = getProviderForDraft(payload.provider, providers);
      const selectedModel = getModelForProvider(selectedProvider, payload.model, providers);
      setRequestState((current) => ({ ...current, testingCredential: true, error: null, info: null }));
      try {
        if (isGemmaProvider(selectedProvider)) {
          if (!(await getBrowserGemmaStatus())) {
            throw new Error('Gemma 4 브라우저 실행은 WebGPU를 지원하는 Chrome/Edge 데스크톱 브라우저가 필요합니다.');
          }
          const result = {
            success: true,
            provider: GEMMA_PROVIDER.provider,
            model: selectedModel,
            message: 'API 키 없이 브라우저에서 Gemma 4를 실행할 수 있습니다.',
            checkedAt: nowIso(),
          } as const;
          setCredentialTestResult(result);
          setRequestState((current) => ({ ...current, info: result.message }));
          return result;
        }

        const apiKey = validateApiKeyPayload(selectedProvider, payload.apiKey);
        if (!apiKey) {
          throw new Error('연결 확인에는 API 키가 필요합니다.');
        }

        const result = (await testChatCredential(selectedProvider, {
          apiKey,
          model: selectedModel,
        })) ?? {
          success: false,
          provider: selectedProvider,
          model: selectedModel,
          message: '연결 확인 응답을 받지 못했습니다.',
          checkedAt: nowIso(),
        };
        setCredentialTestResult(result);
        setRequestState((current) => ({
          ...current,
          info: result.success ? result.message : null,
          error: result.success ? null : result.message,
        }));
        return result;
      } catch (error) {
        const message = toErrorNotice(error, 'AI 연결 확인에 실패했습니다.');
        const failedResult = {
          success: false,
          provider: selectedProvider,
          model: selectedModel,
          message,
          checkedAt: nowIso(),
        } as const;
        setCredentialTestResult(failedResult);
        setRequestState((current) => ({ ...current, error: message }));
        return failedResult;
      } finally {
        setRequestState((current) => ({ ...current, testingCredential: false }));
      }
    },
    [providers],
  );

  const applySettings = useCallback(
    async (payload: SettingsPayload) => {
      const selectedProvider = getProviderForDraft(payload.provider, providers);
      const selectedModel = getModelForProvider(selectedProvider, payload.model, providers);
      const nextPreferences: AiPreferences = {
        provider: selectedProvider,
        model: selectedModel,
        chatPanelEnabled: true,
      };

      setRequestState((current) => ({ ...current, savingSettings: true, error: null, info: null }));
      try {
        if (isGemmaProvider(selectedProvider)) {
          setCredentials((current) => withUpdatedCredential(current, GEMMA_PROVIDER.provider, createGemmaCredential()));
          setPreferences(nextPreferences);
          setDraft({ provider: nextPreferences.provider, model: nextPreferences.model });
          setRequestState((current) => ({ ...current, info: '브라우저 내장 Gemma 설정을 적용했습니다.' }));
          return nextPreferences;
        }

        const apiKey = validateApiKeyPayload(selectedProvider, payload.apiKey);
        const existingCredential = credentials[selectedProvider];
        if (!apiKey && !existingCredential?.hasKey) {
          throw new Error('API 키를 입력하거나 저장된 키가 있어야 합니다.');
        }

        if (apiKey) {
          const savedCredential = await saveChatCredential(selectedProvider, {
            apiKey,
            model: selectedModel,
          });
          setCredentials((current) => withUpdatedCredential(current, selectedProvider, savedCredential));
        }

        const savedPreferences = await saveAiPreferences({
          provider: selectedProvider,
          model: selectedModel,
          chatPanelEnabled: true,
        });
        const resolved = savedPreferences ?? nextPreferences;
        setPreferences(resolved);
        setDraft({ provider: resolved.provider, model: resolved.model });
        setRequestState((current) => ({
          ...current,
          info: getCredentialMessage(credentials[selectedProvider]) ?? 'AI 설정을 저장했습니다.',
        }));
        return resolved;
      } catch (error) {
        setRequestState((current) => ({
          ...current,
          error: toErrorNotice(error, 'AI 설정 저장에 실패했습니다.'),
        }));
        return null;
      } finally {
        setRequestState((current) => ({ ...current, savingSettings: false }));
      }
    },
    [credentials, providers],
  );

  const removeCredential = useCallback(async (provider: ProviderType) => {
    setRequestState((current) => ({ ...current, deletingCredential: true, error: null, info: null }));
    try {
      if (!isGemmaProvider(provider)) {
        await deleteChatCredential(provider);
        setCredentials((current) => withUpdatedCredential(current, provider, createMissingCredential(provider)));
      }
      setRequestState((current) => ({
        ...current,
        info: isGemmaProvider(provider) ? 'Gemma는 삭제할 API 키가 없습니다.' : 'API 키를 삭제했습니다.',
      }));
    } catch (error) {
      setRequestState((current) => ({
        ...current,
        error: toErrorNotice(error, 'API 키 삭제에 실패했습니다.'),
      }));
    } finally {
      setRequestState((current) => ({ ...current, deletingCredential: false }));
    }
  }, []);

  const clearNotices = useCallback(() => {
    setRequestState((current) => ({
      ...current,
      error: null,
      info: null,
    }));
  }, []);

  const executeQuickSearch = useCallback(
    async (query?: string) => {
      const searchTerm = (query ?? quickSearchQuery).trim();
      if (!searchTerm) {
        return;
      }
      if (query !== undefined) {
        setQuickSearchQuery(searchTerm);
      }

      quickSearchAbortRef.current?.abort();
      const controller = new AbortController();
      quickSearchAbortRef.current = controller;

      setQuickSearchLoading(true);
      setQuickSearchError(null);
      setQuickSearchResults(null);

      try {
        const result = await sendQuickSearch(searchTerm, controller.signal);
        if (quickSearchAbortRef.current !== controller) {
          return;
        }
        if (!result) {
          throw new Error('검색 결과를 불러오지 못했습니다.');
        }
        setQuickSearchResults(result);
      } catch (error) {
        if (controller.signal.aborted || quickSearchAbortRef.current !== controller) {
          return;
        }
        setQuickSearchError(error instanceof Error ? error.message : '검색에 실패했습니다.');
      } finally {
        if (quickSearchAbortRef.current === controller) {
          setQuickSearchLoading(false);
          quickSearchAbortRef.current = null;
        }
      }
    },
    [quickSearchQuery],
  );

  const clearQuickSearch = useCallback(() => {
    quickSearchAbortRef.current?.abort();
    quickSearchAbortRef.current = null;
    setQuickSearchQuery('');
    setQuickSearchResults(null);
    setQuickSearchError(null);
    setQuickSearchLoading(false);
  }, []);

  const resetConversation = useCallback((infoMessage = '대화를 초기화했습니다.') => {
    abortRef.current?.abort();
    abortRef.current = null;
    setRuntimeSessionId(null);
    setMessages([]);
    setComposerValue('');
    setRequestState((current) => ({
      ...current,
      sendingMessage: false,
      error: null,
      info: infoMessage,
    }));
  }, []);

  const stopResponse = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setRequestState((current) => ({
      ...current,
      sendingMessage: false,
      info: '응답 생성을 중단했습니다.',
    }));
  }, []);

  const sendMessage = useCallback(
    async (overrideText?: string) => {
      const messageText = (overrideText ?? composerValue).trim();
      if (!messageText || requestState.sendingMessage) {
        return null;
      }

      const activeProvider = getProviderForDraft(draft.provider, providers);
      const activeModel = getModelForProvider(activeProvider, draft.model, providers);
      const optimisticUserMessage: ChatMessage = {
        id: createTempId('user'),
        sessionId: runtimeSessionId ?? 'runtime',
        role: 'user',
        content: messageText,
        createdAt: nowIso(),
        status: 'sent',
      };
      const optimisticAssistantMessage: ChatMessage = {
        id: createTempId('assistant'),
        sessionId: runtimeSessionId ?? 'runtime',
        role: 'assistant',
        content: '답변을 정리하고 있습니다.',
        createdAt: nowIso(),
        status: 'pending',
      };

      setRequestState((current) => ({ ...current, sendingMessage: true, error: null, info: null }));
      setMessages((current) => [...current, optimisticUserMessage, optimisticAssistantMessage]);
      setComposerValue('');

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      try {
        const inventoryContext = await buildInventoryChatContext(messageText, controller.signal);
        if (controller.signal.aborted) {
          setMessages((current) => current.filter((item) => item.id !== optimisticAssistantMessage.id));
          setRequestState((current) => ({ ...current, sendingMessage: false }));
          return null;
        }

        const evidenceAnswer = buildEvidenceFirstAnswer(inventoryContext);
        if (evidenceAnswer) {
          const { nextSessionId, assistantMessage, userMessage } = createLocalAssistantResponse(
            optimisticAssistantMessage,
            optimisticUserMessage,
            runtimeSessionId,
            evidenceAnswer,
            inventoryContext.toolTrace,
          );
          setRuntimeSessionId(nextSessionId);
          setMessages((current) =>
            commitAssistantMessages(
              current,
              optimisticUserMessage,
              optimisticAssistantMessage,
              userMessage,
              assistantMessage,
            ),
          );
          setRequestState((current) => ({ ...current, sendingMessage: false }));
          return {
            assistantMessage,
            sessionId: nextSessionId,
            messageId: assistantMessage.id,
            provider: LOCAL_EVIDENCE_PROVIDER,
            model: 'direct-db-context',
          };
        }

        if (shouldUseBackend(activeProvider, credentials)) {
          const response = await sendChatMessage(
            {
              sessionId: resolveBackendSessionId(runtimeSessionId),
              provider: activeProvider,
              model: activeModel,
              message: messageText,
              contextMode: 'inventory',
            },
            controller.signal,
          );
          if (!response?.assistantMessage) {
            throw new Error('AI 응답을 받지 못했습니다.');
          }
          if (controller.signal.aborted) {
            setMessages((current) => current.filter((item) => item.id !== optimisticAssistantMessage.id));
            setRequestState((current) => ({ ...current, sendingMessage: false }));
            return null;
          }

          const assistantMessage = toSentAssistantMessage(
            response.assistantMessage,
            response.toolTrace ?? response.assistantMessage.toolTrace,
          );
          const nextSessionId = response.sessionId;
          const userMessage: ChatMessage = { ...optimisticUserMessage, sessionId: nextSessionId };

          setRuntimeSessionId(nextSessionId);
          setMessages((current) =>
            commitAssistantMessages(
              current,
              optimisticUserMessage,
              optimisticAssistantMessage,
              userMessage,
              assistantMessage,
            ),
          );
          setRequestState((current) => ({ ...current, sendingMessage: false }));
          return response;
        }

        const browserAnswer = await generateLocalFallbackAnswer(messageText, inventoryContext);
        if (controller.signal.aborted) {
          setMessages((current) => current.filter((item) => item.id !== optimisticAssistantMessage.id));
          setRequestState((current) => ({ ...current, sendingMessage: false }));
          return null;
        }

        const { nextSessionId, assistantMessage, userMessage } = createLocalAssistantResponse(
          optimisticAssistantMessage,
          optimisticUserMessage,
          runtimeSessionId,
          browserAnswer,
          inventoryContext.toolTrace,
        );

        setRuntimeSessionId(nextSessionId);
        setMessages((current) =>
          commitAssistantMessages(
            current,
            optimisticUserMessage,
            optimisticAssistantMessage,
            userMessage,
            assistantMessage,
          ),
        );
        setRequestState((current) => ({ ...current, sendingMessage: false }));
        return {
          assistantMessage,
          sessionId: nextSessionId,
          messageId: assistantMessage.id,
          provider: GEMMA_PROVIDER.provider,
          model: GEMMA_MODEL,
        };
      } catch (error) {
        if (controller.signal.aborted) {
          setMessages((current) => current.filter((item) => item.id !== optimisticAssistantMessage.id));
          setRequestState((current) => ({ ...current, sendingMessage: false }));
          return null;
        }

        setMessages((current) =>
          current.map((item) =>
            item.id === optimisticAssistantMessage.id
              ? { ...item, content: 'AI 응답 생성 실패', status: 'error' }
              : item,
          ),
        );
        setRequestState((current) => ({
          ...current,
          sendingMessage: false,
          error: toErrorNotice(error, '메시지를 전송하지 못했습니다.'),
        }));
        return null;
      } finally {
        abortRef.current = null;
      }
    },
    [composerValue, credentials, draft.model, draft.provider, providers, requestState.sendingMessage, runtimeSessionId],
  );

  useEffect(() => {
    void refreshMetadata();
  }, [refreshMetadata]);

  return {
    providers,
    credentials,
    preferences,
    draft,
    messages,
    runtimeSessionId,
    composerValue,
    requestState,
    credentialTestResult,
    quickSearchQuery,
    quickSearchResults,
    quickSearchLoading,
    quickSearchError,
    setComposerValue,
    setQuickSearchQuery,
    refreshMetadata,
    testCredential,
    sendMessage,
    stopResponse,
    resetConversation,
    applySettings,
    removeCredential,
    clearNotices,
    executeQuickSearch,
    clearQuickSearch,
  };
}
