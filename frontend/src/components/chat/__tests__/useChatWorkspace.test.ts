import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PROVIDER_CATALOG } from '../chatDefaults';
import { useChatWorkspace } from '../useChatWorkspace';

const apiMocks = vi.hoisted(() => ({
  deleteChatCredential: vi.fn(),
  getAiPreferences: vi.fn(),
  getChatCredentials: vi.fn(),
  getChatModels: vi.fn(),
  getChatProviders: vi.fn(),
  saveAiPreferences: vi.fn(),
  saveChatCredential: vi.fn(),
  sendChatMessage: vi.fn(),
  sendQuickSearch: vi.fn(),
  testChatCredential: vi.fn(),
}));

const browserGemmaMocks = vi.hoisted(() => ({
  generateBrowserGemmaResponse: vi.fn(),
  getBrowserGemmaStatus: vi.fn(),
}));

const inventoryContextMocks = vi.hoisted(() => ({
  buildInventoryChatContext: vi.fn(),
}));

vi.mock('../../../api/chat', () => ({
  deleteChatCredential: apiMocks.deleteChatCredential,
  getAiPreferences: apiMocks.getAiPreferences,
  getChatCredentials: apiMocks.getChatCredentials,
  getChatModels: apiMocks.getChatModels,
  getChatProviders: apiMocks.getChatProviders,
  saveAiPreferences: apiMocks.saveAiPreferences,
  saveChatCredential: apiMocks.saveChatCredential,
  sendChatMessage: apiMocks.sendChatMessage,
  sendQuickSearch: apiMocks.sendQuickSearch,
  testChatCredential: apiMocks.testChatCredential,
}));

vi.mock('../browserGemma', () => ({
  generateBrowserGemmaResponse: browserGemmaMocks.generateBrowserGemmaResponse,
  getBrowserGemmaStatus: browserGemmaMocks.getBrowserGemmaStatus,
}));

vi.mock('../inventoryContext', () => ({
  buildInventoryChatContext: inventoryContextMocks.buildInventoryChatContext,
}));

describe('useChatWorkspace', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    apiMocks.getChatProviders.mockResolvedValue([]);
    apiMocks.getChatModels.mockResolvedValue([]);
    apiMocks.getChatCredentials.mockResolvedValue([]);
    apiMocks.getAiPreferences.mockResolvedValue(null);
    apiMocks.saveAiPreferences.mockImplementation(async (payload) => ({
      provider: payload.provider,
      model: payload.model,
      chatPanelEnabled: payload.chatPanelEnabled ?? true,
    }));
    apiMocks.saveChatCredential.mockImplementation(async (provider, payload) => ({
      provider,
      hasKey: Boolean(payload.apiKey),
      maskedKey: 'sk-...',
      status: 'verified',
      validationStatus: 'success',
      validationMessage: '연결됨',
      validatedAt: '2026-03-22T10:00:00.000Z',
    }));
    apiMocks.testChatCredential.mockResolvedValue({
      success: true,
      provider: 'openai',
      model: 'gpt-5-mini',
      message: '연결 확인 완료',
      checkedAt: '2026-03-22T10:00:00.000Z',
    });
    apiMocks.deleteChatCredential.mockResolvedValue(undefined);
    apiMocks.sendChatMessage.mockResolvedValue({
      assistantMessage: {
        id: 'backend-assistant',
        sessionId: '11111111-1111-4111-8111-111111111111',
        role: 'assistant',
        content: '백엔드 AI 응답',
        createdAt: '2026-03-22T10:00:00.000Z',
      },
      sessionId: '11111111-1111-4111-8111-111111111111',
      messageId: 'backend-assistant',
      provider: 'openai',
      model: 'gpt-5-mini',
    });
    apiMocks.sendQuickSearch.mockResolvedValue({
      query: 'bolt',
      materials: [],
      recentTransactions: [],
      currentClosing: null,
    });
    browserGemmaMocks.generateBrowserGemmaResponse.mockResolvedValue('브라우저 Gemma 응답');
    browserGemmaMocks.getBrowserGemmaStatus.mockReturnValue(true);
    inventoryContextMocks.buildInventoryChatContext.mockResolvedValue({
      promptContext: null,
      toolTrace: [],
    });
  });

  it('starts every user on the higher-quality OpenRouter free model with chat enabled', async () => {
    const { result } = renderHook(() => useChatWorkspace());

    await waitFor(() => {
      expect(result.current.requestState.bootstrapping).toBe(false);
    });

    expect(result.current.providers).toEqual(DEFAULT_PROVIDER_CATALOG);
    expect(result.current.preferences).toEqual({
      provider: 'openrouter',
      model: 'openai/gpt-oss-20b:free',
      chatPanelEnabled: true,
    });
    expect(result.current.draft).toEqual({ provider: 'openrouter', model: 'openai/gpt-oss-20b:free' });
    expect(result.current.credentials.gemma?.hasKey).toBe(true);
  });

  it('does not silently fall back to browser Gemma when the selected backend provider has no key', async () => {
    const { result } = renderHook(() => useChatWorkspace());

    await waitFor(() => {
      expect(result.current.requestState.bootstrapping).toBe(false);
    });

    act(() => {
      result.current.setComposerValue('Gemma로 답해줘');
    });
    await act(async () => {
      await result.current.sendMessage();
    });

    expect(inventoryContextMocks.buildInventoryChatContext).not.toHaveBeenCalled();
    expect(browserGemmaMocks.generateBrowserGemmaResponse).not.toHaveBeenCalled();
    expect(result.current.messages.at(-1)?.content).toBe('OpenRouter API 키를 저장하면 이 모델로 답변할 수 있습니다.');
    expect(result.current.messages.at(-1)?.status).toBe('error');
  });

  it('sends deterministic inventory questions to the backend even when the selected provider has no key', async () => {
    apiMocks.sendChatMessage.mockResolvedValueOnce({
      assistantMessage: {
        id: 'direct-backend-assistant',
        sessionId: '11111111-1111-4111-8111-111111111111',
        role: 'assistant',
        content: '이번달 마진은 ₩-3,328,250입니다.',
        createdAt: '2026-03-22T10:00:00.000Z',
      },
      sessionId: '11111111-1111-4111-8111-111111111111',
      messageId: 'direct-backend-assistant',
      provider: 'openrouter',
      model: 'openai/gpt-oss-20b:free',
    });
    const { result } = renderHook(() => useChatWorkspace());

    await waitFor(() => {
      expect(result.current.requestState.bootstrapping).toBe(false);
    });

    act(() => {
      result.current.setComposerValue('이번달 마진이 얼마야?');
    });
    await act(async () => {
      await result.current.sendMessage();
    });

    expect(apiMocks.sendChatMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        message: '이번달 마진이 얼마야?',
        provider: 'openrouter',
      }),
      expect.any(AbortSignal),
    );
    expect(browserGemmaMocks.generateBrowserGemmaResponse).not.toHaveBeenCalled();
    expect(result.current.messages.at(-1)?.content).toBe('이번달 마진은 ₩-3,328,250입니다.');
  });

  it('runs messages in the browser when Gemma is selected explicitly', async () => {
    apiMocks.getAiPreferences.mockResolvedValueOnce({
      provider: 'gemma',
      model: 'gemma4',
      chatPanelEnabled: true,
    });
    const { result } = renderHook(() => useChatWorkspace());

    await waitFor(() => {
      expect(result.current.draft.provider).toBe('gemma');
    });

    act(() => {
      result.current.setComposerValue('Gemma로 답해줘');
    });
    await act(async () => {
      await result.current.sendMessage();
    });

    expect(browserGemmaMocks.generateBrowserGemmaResponse).toHaveBeenCalledWith('Gemma로 답해줘', null);
    expect(result.current.messages.at(-1)?.content).toBe('브라우저 Gemma 응답');
  });

  it('passes DB-backed inventory context to browser Gemma instead of returning fixed answers', async () => {
    apiMocks.getAiPreferences.mockResolvedValueOnce({
      provider: 'gemma',
      model: 'gemma4',
      chatPanelEnabled: true,
    });
    inventoryContextMocks.buildInventoryChatContext.mockResolvedValueOnce({
      promptContext: '[DB_CONTEXT]\n계산 결과: 어제(2026-05-11) 들어온 재고 0개\n[/DB_CONTEXT]',
      toolTrace: [
        {
          kind: 'inventory',
          title: '어제 입고 조회',
          summary: '2026-05-11~2026-05-11 입고 0개, 거래 0건',
          sourceViews: ['GET /inventory/ledger?type=IN&from=2026-05-11&to=2026-05-11&size=100'],
          rowCount: 0,
          durationMs: 12,
        },
      ],
    });
    browserGemmaMocks.generateBrowserGemmaResponse.mockResolvedValueOnce('Gemma가 어제 입고 근거를 보고 답변했습니다.');
    const { result } = renderHook(() => useChatWorkspace());

    await waitFor(() => {
      expect(result.current.requestState.bootstrapping).toBe(false);
    });

    act(() => {
      result.current.setComposerValue('어제 들어온 재고가 몇 개야?');
    });
    await act(async () => {
      await result.current.sendMessage();
    });

    expect(browserGemmaMocks.generateBrowserGemmaResponse).toHaveBeenCalledWith(
      '어제 들어온 재고가 몇 개야?',
      '[DB_CONTEXT]\n계산 결과: 어제(2026-05-11) 들어온 재고 0개\n[/DB_CONTEXT]',
    );
    expect(apiMocks.sendChatMessage).not.toHaveBeenCalled();
    expect(result.current.messages.at(-1)?.content).toBe('Gemma가 어제 입고 근거를 보고 답변했습니다.');
    expect(result.current.messages.at(-1)?.toolTrace?.[0]?.title).toBe('어제 입고 조회');
  });

  it('resolves low-stock follow-up questions before building local DB context', async () => {
    apiMocks.getAiPreferences.mockResolvedValueOnce({
      provider: 'gemma',
      model: 'gemma4',
      chatPanelEnabled: true,
    });
    inventoryContextMocks.buildInventoryChatContext
      .mockResolvedValueOnce({
        promptContext: '[DB_CONTEXT]\n안전재고 이하 품목 수: 2개\n[/DB_CONTEXT]',
        toolTrace: [
          {
            kind: 'inventory',
            title: '안전재고 조회',
            summary: '안전재고 이하 2개 / 전체 10개',
            sourceViews: ['GET /materials'],
            rowCount: 10,
            durationMs: 12,
          },
        ],
      })
      .mockResolvedValueOnce({
        promptContext:
          '[DB_CONTEXT]\n안전재고 이하 품목 수: 2개\n안전재고 이하 품목 예시:\n- MAT-001 Bolt: 현재 1개 / 안전 5개\n[/DB_CONTEXT]',
        toolTrace: [
          {
            kind: 'inventory',
            title: '안전재고 조회',
            summary: '안전재고 이하 2개 / 전체 10개',
            sourceViews: ['GET /materials'],
            rowCount: 10,
            durationMs: 12,
          },
        ],
      });
    browserGemmaMocks.generateBrowserGemmaResponse
      .mockResolvedValueOnce('Gemma가 안전재고 요약을 답변했습니다.')
      .mockResolvedValueOnce('Gemma가 MAT-001 Bolt를 포함해 답변했습니다.');
    const { result } = renderHook(() => useChatWorkspace());

    await waitFor(() => {
      expect(result.current.requestState.bootstrapping).toBe(false);
    });

    act(() => {
      result.current.setComposerValue('안전재고 이하인건 뭐가있어?');
    });
    await act(async () => {
      await result.current.sendMessage();
    });

    act(() => {
      result.current.setComposerValue('어떤 항목이?');
    });
    await act(async () => {
      await result.current.sendMessage();
    });

    expect(inventoryContextMocks.buildInventoryChatContext).toHaveBeenLastCalledWith(
      '어떤 항목이? 안전재고 이하 항목 목록',
      expect.any(AbortSignal),
    );
    expect(browserGemmaMocks.generateBrowserGemmaResponse).toHaveBeenCalledTimes(2);
    expect(result.current.messages.at(-1)?.content).toContain('MAT-001 Bolt');
  });

  it('passes DB context without a direct answer to Gemma instead of summarizing locally', async () => {
    apiMocks.getAiPreferences.mockResolvedValueOnce({
      provider: 'gemma',
      model: 'gemma4',
      chatPanelEnabled: true,
    });
    inventoryContextMocks.buildInventoryChatContext.mockResolvedValueOnce({
      promptContext:
        '[DB_CONTEXT]\n안전재고 이하 품목 수: 2개\n전체 품목 수: 10개\n안전재고 이하 품목 예시:\n- MAT-001 Bolt: 현재 1개 / 안전 5개\n[/DB_CONTEXT]',
      toolTrace: [
        {
          kind: 'inventory',
          title: '안전재고 조회',
          summary: '안전재고 이하 2개 / 전체 10개',
          sourceViews: ['GET /materials'],
          rowCount: 10,
          durationMs: 12,
        },
      ],
    });
    browserGemmaMocks.generateBrowserGemmaResponse.mockResolvedValueOnce('Gemma가 안전재고 근거로 답변했습니다.');
    const { result } = renderHook(() => useChatWorkspace());

    await waitFor(() => {
      expect(result.current.requestState.bootstrapping).toBe(false);
    });

    act(() => {
      result.current.setComposerValue('부족 재고 알려줘');
    });
    await act(async () => {
      await result.current.sendMessage();
    });

    expect(browserGemmaMocks.generateBrowserGemmaResponse).toHaveBeenCalledWith(
      '부족 재고 알려줘',
      '[DB_CONTEXT]\n안전재고 이하 품목 수: 2개\n전체 품목 수: 10개\n안전재고 이하 품목 예시:\n- MAT-001 Bolt: 현재 1개 / 안전 5개\n[/DB_CONTEXT]',
    );
    expect(result.current.messages.at(-1)?.content).toBe('Gemma가 안전재고 근거로 답변했습니다.');
    expect(result.current.messages.at(-1)?.status).toBe('sent');
    expect(result.current.messages.at(-1)?.toolTrace?.[0]?.title).toBe('안전재고 조회');
    expect(result.current.requestState.error).toBeNull();
  });

  it('uses backend AI when a real provider key is configured', async () => {
    apiMocks.getChatProviders.mockResolvedValueOnce([
      {
        provider: 'openai',
        label: 'ChatGPT / OpenAI',
        description: 'OpenAI responses API',
        models: [],
      },
    ]);
    apiMocks.getChatModels.mockResolvedValueOnce([{ id: 'gpt-5-mini', name: 'GPT-5 Mini', provider: 'openai' }]);
    apiMocks.getChatCredentials.mockResolvedValueOnce([
      {
        provider: 'openai',
        hasKey: true,
        maskedKey: 'sk-...',
        status: 'verified',
        validationStatus: 'success',
        validationMessage: '연결됨',
        validatedAt: '2026-03-22T10:00:00.000Z',
      },
    ]);
    apiMocks.getAiPreferences.mockResolvedValueOnce({
      provider: 'openai',
      model: 'gpt-5-mini',
      chatPanelEnabled: true,
    });
    const { result } = renderHook(() => useChatWorkspace());

    await waitFor(() => {
      expect(result.current.draft.provider).toBe('openai');
    });
    expect(result.current.providers.find((provider) => provider.provider === 'openai')?.models).toEqual([
      { id: 'gpt-5-mini', name: 'GPT-5 Mini', provider: 'openai' },
    ]);

    act(() => {
      result.current.setComposerValue('일반 질문');
    });
    await act(async () => {
      await result.current.sendMessage();
    });

    expect(apiMocks.sendChatMessage).toHaveBeenCalledWith(
      {
        sessionId: null,
        provider: 'openai',
        model: 'gpt-5-mini',
        message: '일반 질문',
        contextMode: 'inventory',
      },
      expect.any(AbortSignal),
    );
    expect(browserGemmaMocks.generateBrowserGemmaResponse).not.toHaveBeenCalled();
    expect(result.current.messages.at(-1)?.content).toBe('백엔드 AI 응답');
  });

  it('keeps the local runtime session until conversation reset', async () => {
    apiMocks.getAiPreferences.mockResolvedValueOnce({
      provider: 'gemma',
      model: 'gemma4',
      chatPanelEnabled: true,
    });
    const { result } = renderHook(() => useChatWorkspace());

    await waitFor(() => {
      expect(result.current.requestState.bootstrapping).toBe(false);
    });

    act(() => {
      result.current.setComposerValue('첫 질문');
    });
    await act(async () => {
      await result.current.sendMessage();
    });
    const firstSessionId = result.current.runtimeSessionId;

    act(() => {
      result.current.setComposerValue('둘째 질문');
    });
    await act(async () => {
      await result.current.sendMessage();
    });

    expect(result.current.runtimeSessionId).toBe(firstSessionId);

    act(() => {
      result.current.resetConversation();
      result.current.setComposerValue('셋째 질문');
    });
    await act(async () => {
      await result.current.sendMessage();
    });

    expect(result.current.runtimeSessionId).not.toBe(firstSessionId);
    expect(browserGemmaMocks.generateBrowserGemmaResponse).toHaveBeenNthCalledWith(1, '첫 질문', null);
    expect(browserGemmaMocks.generateBrowserGemmaResponse).toHaveBeenNthCalledWith(2, '둘째 질문', null);
    expect(browserGemmaMocks.generateBrowserGemmaResponse).toHaveBeenNthCalledWith(3, '셋째 질문', null);
  });

  it('passes backend session ids back to backend AI only when they are UUIDs', async () => {
    apiMocks.getChatProviders.mockResolvedValue([
      {
        provider: 'openai',
        label: 'ChatGPT / OpenAI',
        models: [{ id: 'gpt-5-mini', name: 'GPT-5 Mini', provider: 'openai' }],
      },
    ]);
    apiMocks.getChatCredentials.mockResolvedValue([
      {
        provider: 'openai',
        hasKey: true,
        maskedKey: 'sk-...',
        status: 'verified',
        validationStatus: 'success',
        validationMessage: '연결됨',
        validatedAt: '2026-03-22T10:00:00.000Z',
      },
    ]);
    apiMocks.getAiPreferences.mockResolvedValue({
      provider: 'openai',
      model: 'gpt-5-mini',
      chatPanelEnabled: true,
    });
    const { result } = renderHook(() => useChatWorkspace());

    await waitFor(() => {
      expect(result.current.draft.provider).toBe('openai');
    });

    act(() => {
      result.current.setComposerValue('첫 질문');
    });
    await act(async () => {
      await result.current.sendMessage();
    });

    act(() => {
      result.current.setComposerValue('둘째 질문');
    });
    await act(async () => {
      await result.current.sendMessage();
    });

    expect(apiMocks.sendChatMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        sessionId: '11111111-1111-4111-8111-111111111111',
      }),
      expect.any(AbortSignal),
    );
  });

  it('applies Gemma settings without saving API credentials', async () => {
    const { result } = renderHook(() => useChatWorkspace());

    await waitFor(() => {
      expect(result.current.requestState.bootstrapping).toBe(false);
    });

    await act(async () => {
      const saved = await result.current.applySettings({
        provider: 'gemma',
        model: 'gemma4',
      });
      expect(saved).toEqual({ provider: 'gemma', model: 'gemma4', chatPanelEnabled: true });
    });

    expect(result.current.preferences?.provider).toBe('gemma');
    expect(result.current.preferences?.chatPanelEnabled).toBe(true);
    expect(apiMocks.saveChatCredential).not.toHaveBeenCalled();
  });

  it('saves API credentials before applying backend provider settings', async () => {
    apiMocks.getChatProviders.mockResolvedValueOnce([
      {
        provider: 'openai',
        label: 'ChatGPT / OpenAI',
        description: 'OpenAI responses API',
        models: [{ id: 'gpt-5-mini', name: 'GPT-5 Mini', provider: 'openai' }],
      },
    ]);
    const { result } = renderHook(() => useChatWorkspace());

    await waitFor(() => {
      expect(result.current.providers.some((provider) => provider.provider === 'openai')).toBe(true);
    });

    await act(async () => {
      const saved = await result.current.applySettings({
        provider: 'openai',
        model: 'gpt-5-mini',
        apiKey: 'sk-test',
      });
      expect(saved).toEqual({ provider: 'openai', model: 'gpt-5-mini', chatPanelEnabled: true });
    });

    expect(apiMocks.saveChatCredential).toHaveBeenCalledWith('openai', {
      apiKey: 'sk-test',
      model: 'gpt-5-mini',
    });
    expect(apiMocks.saveAiPreferences).toHaveBeenCalledWith({
      provider: 'openai',
      model: 'gpt-5-mini',
      chatPanelEnabled: true,
    });
  });

  it('checks browser Gemma support without an API key', async () => {
    const { result } = renderHook(() => useChatWorkspace());

    await waitFor(() => {
      expect(result.current.requestState.bootstrapping).toBe(false);
    });

    await act(async () => {
      await result.current.testCredential({
        provider: 'gemma',
        model: 'gemma4',
      });
    });

    expect(browserGemmaMocks.getBrowserGemmaStatus).toHaveBeenCalled();
    expect(result.current.requestState.info).toBe('API 키 없이 브라우저에서 Gemma 4를 실행할 수 있습니다.');
  });

  it('tests backend provider credentials with the entered API key', async () => {
    apiMocks.getChatProviders.mockResolvedValueOnce([
      {
        provider: 'openai',
        label: 'ChatGPT / OpenAI',
        models: [{ id: 'gpt-5-mini', name: 'GPT-5 Mini', provider: 'openai' }],
      },
    ]);
    const { result } = renderHook(() => useChatWorkspace());

    await waitFor(() => {
      expect(result.current.providers.some((provider) => provider.provider === 'openai')).toBe(true);
    });

    await act(async () => {
      await result.current.testCredential({
        provider: 'openai',
        model: 'gpt-5-mini',
        apiKey: 'sk-test',
      });
    });

    expect(apiMocks.testChatCredential).toHaveBeenCalledWith('openai', {
      apiKey: 'sk-test',
      model: 'gpt-5-mini',
    });
  });

  it('skips quick search API calls for blank queries', async () => {
    const { result } = renderHook(() => useChatWorkspace());

    await waitFor(() => {
      expect(result.current.requestState.bootstrapping).toBe(false);
    });

    await act(async () => {
      await result.current.executeQuickSearch('   ');
    });

    expect(apiMocks.sendQuickSearch).not.toHaveBeenCalled();
    expect(result.current.quickSearchLoading).toBe(false);
  });

  it('syncs explicit quick search queries into state and stores results', async () => {
    apiMocks.sendQuickSearch.mockResolvedValueOnce({
      query: 'bolt',
      materials: [
        {
          materialCode: 'MAT-001',
          materialName: 'Bolt',
          description: null,
          location: null,
          safeStockQty: 3,
          currentStockQty: 10,
        },
      ],
      recentTransactions: [],
      currentClosing: null,
    });
    const { result } = renderHook(() => useChatWorkspace());

    await waitFor(() => {
      expect(result.current.requestState.bootstrapping).toBe(false);
    });

    await act(async () => {
      await result.current.executeQuickSearch('  bolt  ');
    });

    expect(apiMocks.sendQuickSearch).toHaveBeenCalledWith('bolt', expect.any(AbortSignal));
    expect(result.current.quickSearchQuery).toBe('bolt');
    expect(result.current.quickSearchResults?.materials[0]?.materialCode).toBe('MAT-001');
    expect(result.current.quickSearchLoading).toBe(false);
  });

  it('keeps stale quick search completions from overwriting the active search', async () => {
    let resolveFirst: ((value: Awaited<ReturnType<typeof apiMocks.sendQuickSearch>>) => void) | undefined;
    apiMocks.sendQuickSearch
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveFirst = resolve;
        }),
      )
      .mockResolvedValueOnce({
        query: 'second',
        materials: [
          {
            materialCode: 'MAT-002',
            materialName: 'Second Bolt',
            description: null,
            location: null,
            safeStockQty: 1,
            currentStockQty: 5,
          },
        ],
        recentTransactions: [],
        currentClosing: null,
      });
    const { result } = renderHook(() => useChatWorkspace());

    await waitFor(() => {
      expect(result.current.requestState.bootstrapping).toBe(false);
    });

    const firstSearch = act(async () => {
      await result.current.executeQuickSearch('first');
    });

    await act(async () => {
      await result.current.executeQuickSearch('second');
    });

    resolveFirst?.({
      query: 'first',
      materials: [
        {
          materialCode: 'MAT-001',
          materialName: 'First Bolt',
          description: null,
          location: null,
          safeStockQty: 3,
          currentStockQty: 10,
        },
      ],
      recentTransactions: [],
      currentClosing: null,
    });
    await firstSearch;

    expect(result.current.quickSearchResults?.query).toBe('second');
    expect(result.current.quickSearchResults?.materials[0]?.materialCode).toBe('MAT-002');
  });
});
