import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildInventoryChatContext } from '../inventoryContext';

const apiMocks = vi.hoisted(() => ({
  get: vi.fn(),
}));

vi.mock('../../../api/axios', () => ({
  default: {
    get: apiMocks.get,
  },
}));

describe('buildInventoryChatContext', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('builds a DB-backed answer context for yesterday inbound inventory questions', async () => {
    apiMocks.get.mockResolvedValueOnce({
      data: {
        content: [],
        page: 0,
        size: 100,
        totalElements: 0,
        totalPages: 0,
      },
    });

    const result = await buildInventoryChatContext(
      '어제 들어온 재고가 몇 개야?',
      undefined,
      new Date('2026-05-11T15:00:00.000Z'),
    );

    expect(apiMocks.get).toHaveBeenCalledWith(
      '/inventory/ledger',
      expect.objectContaining({
        params: expect.objectContaining({
          type: 'IN',
          from: '2026-05-11',
          to: '2026-05-11',
          page: 0,
          size: 100,
        }),
      }),
    );
    expect(result.promptContext).toContain('계산 결과: 어제(2026-05-11) 들어온 재고 0개');
    expect(result.promptContext).toContain('AI가 최종 답변을 작성하세요');
    expect(result.toolTrace[0]?.title).toBe('어제 입고 조회');
    expect(result.toolTrace[0]?.rowCount).toBe(0);
  });

  it('skips DB calls for concept-only inventory questions', async () => {
    const result = await buildInventoryChatContext('안전재고가 뭐야?');

    expect(apiMocks.get).not.toHaveBeenCalled();
    expect(result.promptContext).toBeNull();
    expect(result.toolTrace).toEqual([]);
  });

  it('adds operator guidance to low-stock AI context', async () => {
    apiMocks.get.mockResolvedValueOnce({
      data: [
        {
          materialCode: 'MAT-001',
          materialName: 'Bolt',
          currentStockQty: 1,
          safeStockQty: 5,
        },
        {
          materialCode: 'MAT-002',
          materialName: 'Nut',
          currentStockQty: 10,
          safeStockQty: 5,
        },
      ],
    });

    const result = await buildInventoryChatContext('부족 재고 알려줘');

    expect(apiMocks.get).toHaveBeenCalledWith('/materials', expect.any(Object));
    expect(result.promptContext).toContain('안전재고 이하 품목 수: 1개');
    expect(result.promptContext).toContain('MAT-001 Bolt: 현재 1개 / 안전 5개');
    expect(result.promptContext).toContain(
      '부족 재고 열기를 누르면 현재/안전/부족 수량 기준으로 이 목록을 확인할 수 있습니다.',
    );
    expect(result.toolTrace[0]?.sourceViews).toEqual(['GET /materials?scope=LOW']);
  });

  it('builds zero-stock context separately from low-stock context', async () => {
    apiMocks.get.mockResolvedValueOnce({
      data: [
        {
          materialCode: 'MAT-ZERO',
          materialName: 'Zero part',
          currentStockQty: 0,
          safeStockQty: 5,
        },
        {
          materialCode: 'MAT-LOW',
          materialName: 'Low part',
          currentStockQty: 1,
          safeStockQty: 5,
        },
      ],
    });

    const result = await buildInventoryChatContext('재고 없는건 어떤 항목이야?');

    expect(result.promptContext).toContain('재고 없음 품목 수: 1개');
    expect(result.promptContext).toContain('MAT-ZERO Zero part: 현재 0개 / 안전 5개');
    expect(result.promptContext).not.toContain('MAT-LOW Low part');
    expect(result.toolTrace[0]?.title).toBe('재고 없음 조회');
    expect(result.toolTrace[0]?.sourceViews).toEqual(['GET /materials?scope=ZERO']);
  });
});
