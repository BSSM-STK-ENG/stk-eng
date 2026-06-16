import { useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  ArrowDownRight,
  ArrowUpRight,
  Boxes,
  Clock3,
  DollarSign,
  Loader2,
  PackageX,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  TrendingDown,
  TrendingUp,
  TriangleAlert,
  Warehouse,
} from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { queryKeys, useDashboardSummary } from '../api/queries';
import InfoTooltip from '../components/common/InfoTooltip';
import { getStoredRole } from '../utils/auth-session';
import { formatAppDateTime } from '../utils/date-format';
import { formatBusinessUnit, formatTransactionTypeLabel, isInboundType } from '../utils/inventory-display';

type DayMetric = {
  key: string;
  label: string;
  inboundQty: number;
  outboundQty: number;
  count: number;
};

function formatCompactDateLabel(dayKey: string) {
  const date = new Date(`${dayKey}T00:00:00`);
  return `${date.getMonth() + 1}/${date.getDate()}`;
}

function formatQty(value: number) {
  return `${value.toLocaleString()} EA`;
}

function formatWon(value?: number | null) {
  if (value == null) {
    return '-';
  }
  return `₩${Math.round(value).toLocaleString()}`;
}

function formatSignedQty(value: number) {
  if (value === 0) {
    return '0 EA';
  }
  return `${value > 0 ? '+' : '-'}${Math.abs(value).toLocaleString()} EA`;
}

function getMetricToneClasses(tone: 'slate' | 'blue' | 'amber') {
  switch (tone) {
    case 'blue':
      return {
        card: 'border-slate-200 bg-white',
        icon: 'bg-blue-50 text-blue-600',
        value: 'text-slate-900',
      };
    case 'amber':
      return {
        card: 'border-slate-200 bg-white',
        icon: 'bg-amber-50 text-amber-600',
        value: 'text-slate-900',
      };
    default:
      return {
        card: 'border-slate-200 bg-white',
        icon: 'bg-slate-100 text-slate-700',
        value: 'text-slate-900',
      };
  }
}

function MetricCard({
  icon,
  label,
  value,
  helpText,
  tone,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  helpText?: string;
  tone: 'slate' | 'blue' | 'amber';
  onClick?: () => void;
}) {
  const toneClasses = getMetricToneClasses(tone);

  const content = (
    <>
      <div className={`inline-flex h-9 w-9 items-center justify-center rounded-xl ${toneClasses.icon}`}>{icon}</div>
      <div className="mt-3 flex items-center gap-1.5">
        <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-500">{label}</p>
        {helpText ? <InfoTooltip label={helpText} interactive={!onClick} /> : null}
      </div>
      <p className={`mt-1 text-2xl font-bold tracking-tight ${toneClasses.value}`}>{value}</p>
    </>
  );

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        className={`chat-focus-ring rounded-2xl border p-4 text-left shadow-sm transition hover:border-slate-300 hover:bg-slate-50/80 ${toneClasses.card}`}
      >
        {content}
      </button>
    );
  }

  return <article className={`rounded-2xl border p-4 shadow-sm ${toneClasses.card}`}>{content}</article>;
}

type ChartBounds = {
  left: number;
  right: number;
  top: number;
  bottom: number;
};

function buildLinePoints(values: number[], bounds: ChartBounds) {
  const maxValue = Math.max(1, ...values);
  const drawableWidth = bounds.right - bounds.left;
  const drawableHeight = bounds.bottom - bounds.top;
  const stepX = values.length > 1 ? drawableWidth / (values.length - 1) : drawableWidth;

  return values.map((value, index) => {
    const x = bounds.left + stepX * index;
    const y = bounds.top + drawableHeight - (value / maxValue) * drawableHeight;
    return {
      x,
      y: Number.isFinite(y) ? y : bounds.bottom,
    };
  });
}

function toPointString(points: Array<{ x: number; y: number }>) {
  return points
    .map((value, index) => {
      const point = typeof value === 'number' ? { x: index, y: value } : value;
      return `${point.x},${point.y}`;
    })
    .join(' ');
}

function toAreaString(points: Array<{ x: number; y: number }>, baseline: number) {
  if (points.length === 0) {
    return '';
  }

  return `${points[0]!.x},${baseline} ${toPointString(points)} ${points[points.length - 1]!.x},${baseline}`;
}

function TrendLineChart({
  days,
  inboundTotal,
  outboundTotal,
}: {
  days: DayMetric[];
  inboundTotal: number;
  outboundTotal: number;
}) {
  const chartWidth = 720;
  const chartHeight = 270;
  const chartBounds: ChartBounds = {
    left: 48,
    right: chartWidth - 20,
    top: 22,
    bottom: chartHeight - 46,
  };
  const values = days.flatMap((day) => [day.inboundQty, day.outboundQty]);
  const maxValue = Math.max(1, ...values);
  const inboundPoints = buildLinePoints(
    days.map((day) => day.inboundQty),
    chartBounds,
  );
  const outboundPoints = buildLinePoints(
    days.map((day) => day.outboundQty),
    chartBounds,
  );
  const activeDays = days.filter((day) => day.count > 0).length;
  const guideValues = [0, 0.33, 0.66, 1];
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const activeIndex = hoveredIndex;
  const activeDay = activeIndex !== null ? (days[activeIndex] ?? null) : null;
  const activeInboundPoint = activeIndex !== null ? (inboundPoints[activeIndex] ?? null) : null;
  const activeOutboundPoint = activeIndex !== null ? (outboundPoints[activeIndex] ?? null) : null;
  const hoverStepWidth =
    days.length > 1 ? inboundPoints[1]!.x - inboundPoints[0]!.x : chartBounds.right - chartBounds.left;
  const tooltipWidth = 176;
  const tooltipX =
    activeInboundPoint !== null
      ? Math.min(Math.max(activeInboundPoint.x - tooltipWidth / 2, chartBounds.left), chartWidth - tooltipWidth - 20)
      : chartBounds.left;
  const tooltipY = 24;

  return (
    <div className="rounded-2xl border border-slate-200 bg-white shadow-sm">
      <div className="flex flex-col gap-3 border-b border-slate-200 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="shrink-0">
          <p className="whitespace-nowrap text-sm font-semibold text-slate-900">최근 7일 입출고 흐름</p>
        </div>
        <div className="flex flex-wrap items-center justify-start gap-2 text-xs sm:justify-end">
          <span className="rounded-full border border-blue-100 bg-blue-50 px-2.5 py-1 font-semibold text-blue-700">
            7일 입고 {formatQty(inboundTotal)}
          </span>
          <span className="rounded-full border border-amber-100 bg-amber-50 px-2.5 py-1 font-semibold text-amber-700">
            7일 출고 {formatQty(outboundTotal)}
          </span>
          <span className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 font-semibold text-slate-600">
            거래 발생 {activeDays}일
          </span>
        </div>
      </div>

      <div className="p-4 sm:p-5">
        <div className="h-[260px] w-full overflow-hidden sm:h-[300px]">
          <svg
            viewBox={`0 0 ${chartWidth} ${chartHeight}`}
            className="block h-full w-full"
            role="img"
            aria-label="최근 7일 입출고 흐름 그래프"
            onMouseLeave={() => setHoveredIndex(null)}
            preserveAspectRatio="xMidYMid meet"
          >
            <rect
              x={chartBounds.left}
              y={chartBounds.top}
              width={chartBounds.right - chartBounds.left}
              height={chartBounds.bottom - chartBounds.top}
              rx="14"
              fill="#f8fafc"
            />

            {guideValues.map((ratio) => {
              const y = chartBounds.top + (chartBounds.bottom - chartBounds.top) * (1 - ratio);
              return (
                <g key={ratio}>
                  <line
                    x1={chartBounds.left}
                    y1={y}
                    x2={chartBounds.right}
                    y2={y}
                    stroke="#e2e8f0"
                    strokeDasharray="4 4"
                  />
                  <text x={chartBounds.left - 8} y={y + 4} textAnchor="end" fill="#94a3b8" fontSize="11">
                    {Math.round(maxValue * ratio).toLocaleString()}
                  </text>
                </g>
              );
            })}

            <line
              x1={chartBounds.left}
              y1={chartBounds.bottom}
              x2={chartBounds.right}
              y2={chartBounds.bottom}
              stroke="#cbd5e1"
            />

            <polygon fill="#3b82f6" fillOpacity="0.08" points={toAreaString(inboundPoints, chartBounds.bottom)} />
            <polygon fill="#f59e0b" fillOpacity="0.08" points={toAreaString(outboundPoints, chartBounds.bottom)} />

            <polyline
              fill="none"
              stroke="#3b82f6"
              strokeWidth="3"
              strokeLinecap="round"
              strokeLinejoin="round"
              points={toPointString(inboundPoints)}
            />
            <polyline
              fill="none"
              stroke="#f59e0b"
              strokeWidth="3"
              strokeLinecap="round"
              strokeLinejoin="round"
              points={toPointString(outboundPoints)}
            />

            {activeDay && activeInboundPoint && activeOutboundPoint ? (
              <g>
                <line
                  x1={activeInboundPoint.x}
                  y1={chartBounds.top}
                  x2={activeInboundPoint.x}
                  y2={chartBounds.bottom}
                  stroke="#cbd5e1"
                  strokeDasharray="4 4"
                />
                <rect
                  x={tooltipX}
                  y={tooltipY}
                  width={tooltipWidth}
                  height="74"
                  rx="16"
                  fill="#ffffff"
                  stroke="#cbd5e1"
                  strokeWidth="1"
                />
                <text x={tooltipX + 16} y={tooltipY + 22} fill="#0f172a" fontSize="12" fontWeight="700">
                  {activeDay.label}
                </text>
                <text x={tooltipX + 16} y={tooltipY + 42} fill="#2563eb" fontSize="12" fontWeight="600">
                  입고 {activeDay.inboundQty.toLocaleString()} EA
                </text>
                <text x={tooltipX + 16} y={tooltipY + 60} fill="#d97706" fontSize="12" fontWeight="600">
                  출고 {activeDay.outboundQty.toLocaleString()} EA
                </text>
              </g>
            ) : null}

            {days.map((day, index) => {
              const inboundPoint = inboundPoints[index]!;
              const outboundPoint = outboundPoints[index]!;
              const segmentStart =
                index === 0 ? chartBounds.left : Math.max(chartBounds.left, inboundPoint.x - hoverStepWidth / 2);
              const segmentEnd =
                index === days.length - 1
                  ? chartBounds.right
                  : Math.min(chartBounds.right, inboundPoint.x + hoverStepWidth / 2);

              return (
                <g key={day.key}>
                  {/* biome-ignore lint/a11y/noStaticElementInteractions: SVG chart hit area needs pointer and focus events for tooltip discovery. */}
                  <rect
                    x={segmentStart}
                    y={chartBounds.top}
                    width={segmentEnd - segmentStart}
                    height={chartBounds.bottom - chartBounds.top}
                    fill="transparent"
                    tabIndex={0}
                    aria-label={`${day.label} 입고 ${day.inboundQty.toLocaleString()}개, 출고 ${day.outboundQty.toLocaleString()}개`}
                    onMouseEnter={() => setHoveredIndex(index)}
                    onFocus={() => setHoveredIndex(index)}
                    onBlur={() => setHoveredIndex((current) => (current === index ? null : current))}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        setHoveredIndex(index);
                      }
                    }}
                  />
                  <circle
                    cx={inboundPoint.x}
                    cy={inboundPoint.y}
                    r={activeIndex === index ? '6' : '4.5'}
                    fill="#3b82f6"
                    stroke="#ffffff"
                    strokeWidth="2"
                  />
                  <circle
                    cx={outboundPoint.x}
                    cy={outboundPoint.y}
                    r={activeIndex === index ? '6' : '4.5'}
                    fill="#f59e0b"
                    stroke="#ffffff"
                    strokeWidth="2"
                  />
                  <text
                    x={inboundPoint.x}
                    y={chartHeight - 18}
                    textAnchor="middle"
                    fill="#64748b"
                    fontSize="11"
                    fontWeight="600"
                  >
                    {day.label}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      </div>
    </div>
  );
}

const Dashboard = () => {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { data: summary, isLoading: loading, error: queryError, dataUpdatedAt } = useDashboardSummary();
  const userRole = getStoredRole();
  const isAdmin = userRole === 'SUPER_ADMIN' || userRole === 'ADMIN';
  const error = queryError ? '대시보드 데이터를 불러오지 못했습니다. 잠시 후 다시 시도해주세요.' : null;
  const lastUpdatedAt = dataUpdatedAt ? new Date(dataUpdatedAt).toISOString() : '';

  const handleRefresh = () => {
    queryClient.invalidateQueries({ queryKey: queryKeys.dashboardSummary });
  };

  const recentWeekDays: DayMetric[] = (summary?.recentWeek ?? []).map((day) => ({
    key: day.date,
    label: formatCompactDateLabel(day.date),
    inboundQty: day.inboundQty,
    outboundQty: day.outboundQty,
    count: day.count,
  }));

  const weekInboundQty = recentWeekDays.reduce((sum, day) => sum + day.inboundQty, 0);
  const weekOutboundQty = recentWeekDays.reduce((sum, day) => sum + day.outboundQty, 0);
  const todayInboundQty = summary?.todayInboundQty ?? 0;
  const todayOutboundQty = summary?.todayOutboundQty ?? 0;
  const todayNetQty = todayInboundQty - todayOutboundQty;
  const recentTransactions = summary?.recentTransactions ?? [];

  const moveToCurrentStock = (scope: 'ALL' | 'LOW' | 'ZERO' | 'AVAILABLE') => {
    const params = new URLSearchParams();
    if (scope !== 'ALL') {
      params.set('scope', scope);
    }
    navigate(`/stock/current${params.toString() ? `?${params.toString()}` : ''}`);
  };

  return (
    <div className="admin-page">
      <section className="admin-header">
        <div className="admin-header-row">
          <div className="min-w-0">
            <p className="admin-kicker">대시보드</p>
            <h2 className="admin-page-title">재고 현황</h2>
          </div>

          <div className="admin-toolbar">
            <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-600">
              마지막 갱신 {lastUpdatedAt ? formatAppDateTime(lastUpdatedAt) : '-'}
            </div>
            <button type="button" onClick={handleRefresh} className="admin-btn chat-focus-ring">
              {loading ? <Loader2 size={16} className="animate-spin" /> : <RefreshCw size={16} />}
              새로고침
            </button>
          </div>
        </div>
      </section>

      {error && (
        <div className="flex items-start gap-3 rounded-2xl border border-rose-100 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-700">
          <TriangleAlert size={18} className="mt-0.5 shrink-0" />
          {error}
        </div>
      )}

      <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-6">
        <MetricCard
          icon={<Warehouse size={18} />}
          label="현재 총 재고"
          value={formatQty(summary?.totalStockQty ?? 0)}
          tone="slate"
          helpText="등록된 모든 자재의 현재 재고 수량 합계입니다."
          onClick={() => moveToCurrentStock('ALL')}
        />
        <MetricCard
          icon={<Boxes size={18} />}
          label="관리 중인 자재"
          value={`${(summary?.totalMaterials ?? 0).toLocaleString()}개`}
          tone="slate"
          helpText="현재 시스템에 등록되어 관리 중인 자재 개수입니다."
          onClick={() => moveToCurrentStock('ALL')}
        />
        <MetricCard
          icon={<ArrowUpRight size={18} />}
          label="오늘 입고"
          value={formatQty(todayInboundQty)}
          tone="blue"
        />
        <MetricCard
          icon={<ArrowDownRight size={18} />}
          label="오늘 출고"
          value={formatQty(todayOutboundQty)}
          tone="amber"
        />
        <MetricCard
          icon={<ShieldAlert size={18} />}
          label="안전재고 이하"
          value={`${(summary?.lowCount ?? 0).toLocaleString()}개`}
          tone="slate"
          helpText="현재 재고가 설정한 안전재고 이하로 내려간 자재 수입니다."
          onClick={() => moveToCurrentStock('LOW')}
        />
        <MetricCard
          icon={<PackageX size={18} />}
          label="재고 없음"
          value={`${(summary?.zeroCount ?? 0).toLocaleString()}개`}
          tone="slate"
          helpText="현재 재고 수량이 0개인 자재 수입니다."
          onClick={() => moveToCurrentStock('ZERO')}
        />
      </section>

      {isAdmin && (
        <section className="grid gap-3 sm:grid-cols-3">
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-violet-50 text-violet-600">
              <TrendingUp size={18} />
            </div>
            <p className="mt-3 text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-500">이번달 매출</p>
            <p className="mt-1 text-2xl font-bold text-slate-900">
              ₩{(summary?.currentMonthRevenue ?? 0).toLocaleString()}
            </p>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-orange-50 text-orange-600">
              <TrendingDown size={18} />
            </div>
            <p className="mt-3 text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-500">이번달 매입</p>
            <p className="mt-1 text-2xl font-bold text-slate-900">
              ₩{(summary?.currentMonthPurchase ?? 0).toLocaleString()}
            </p>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <div
              className={`inline-flex h-9 w-9 items-center justify-center rounded-xl ${(summary?.currentMonthMargin ?? 0) >= 0 ? 'bg-emerald-50 text-emerald-600' : 'bg-rose-50 text-rose-600'}`}
            >
              <DollarSign size={18} />
            </div>
            <p className="mt-3 text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-500">이번달 마진</p>
            <p
              className={`mt-1 text-2xl font-bold ${(summary?.currentMonthMargin ?? 0) >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}
            >
              ₩{(summary?.currentMonthMargin ?? 0).toLocaleString()}
            </p>
          </div>
        </section>
      )}

      {isAdmin && (summary?.recentClosings?.length ?? 0) > 0 && (
        <section className="rounded-2xl border border-slate-200 bg-white shadow-sm">
          <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
            <div>
              <p className="text-sm font-semibold text-slate-900">월별 정산 금액</p>
            </div>
            <span className="text-xs text-slate-500">
              최근 {(summary?.recentClosings?.length ?? 0).toLocaleString()}개월
            </span>
          </div>
          <div className="grid gap-3 p-5 md:grid-cols-2 xl:grid-cols-3">
            {summary?.recentClosings?.map((closing) => (
              <article key={closing.closingMonth} className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="text-sm font-bold text-slate-900">{closing.closingMonth}</p>
                    <p className="mt-1 text-xs text-slate-500">
                      보유재고 {closing.totalStockQty == null ? '-' : `${closing.totalStockQty.toLocaleString()}개`} ·
                      판매{' '}
                      {closing.monthlySoldCount == null && closing.monthlyOutboundCount == null
                        ? '-'
                        : `${(closing.monthlySoldCount ?? closing.monthlyOutboundCount ?? 0).toLocaleString()}건`}
                    </p>
                  </div>
                  <span
                    className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ${closing.status === 'CLOSED' ? 'bg-slate-900 text-white' : 'bg-slate-200 text-slate-700'}`}
                  >
                    {closing.status === 'CLOSED' ? '마감완료' : '미마감'}
                  </span>
                </div>
                <div className="mt-4 grid grid-cols-3 gap-2 text-center text-xs">
                  <div className="rounded-xl bg-white px-2 py-3">
                    <p className="font-semibold text-slate-400">매출</p>
                    <p className="mt-1 font-bold text-violet-700">{formatWon(closing.totalRevenueAmount)}</p>
                  </div>
                  <div className="rounded-xl bg-white px-2 py-3">
                    <p className="font-semibold text-slate-400">매입</p>
                    <p className="mt-1 font-bold text-orange-700">{formatWon(closing.totalPurchaseAmount)}</p>
                  </div>
                  <div className="rounded-xl bg-white px-2 py-3">
                    <p className="font-semibold text-slate-400">마진</p>
                    <p
                      className={`mt-1 font-bold ${(closing.margin ?? 0) >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}
                    >
                      {formatWon(closing.margin)}
                    </p>
                  </div>
                </div>
              </article>
            ))}
          </div>
        </section>
      )}

      <section className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
        <TrendLineChart days={recentWeekDays} inboundTotal={weekInboundQty} outboundTotal={weekOutboundQty} />

        <div className="rounded-2xl border border-slate-200 bg-white shadow-sm">
          <div className="border-b border-slate-200 px-5 py-4">
            <p className="text-sm font-semibold text-slate-900">요약</p>
          </div>
          <div className="divide-y divide-slate-100">
            <div className="flex items-center justify-between px-5 py-4 text-sm">
              <span className="inline-flex items-center gap-2 text-slate-600">
                <ArrowUpRight size={16} className="text-blue-600" />
                오늘 입고
              </span>
              <span className="font-semibold text-slate-900">{formatQty(todayInboundQty)}</span>
            </div>
            <div className="flex items-center justify-between px-5 py-4 text-sm">
              <span className="inline-flex items-center gap-2 text-slate-600">
                <ArrowDownRight size={16} className="text-amber-600" />
                오늘 출고
              </span>
              <span className="font-semibold text-slate-900">{formatQty(todayOutboundQty)}</span>
            </div>
            <div className="flex items-center justify-between px-5 py-4 text-sm">
              <span className="inline-flex items-center gap-2 text-slate-600">
                <Activity size={16} className="text-slate-500" />
                오늘 순변화
              </span>
              <span className={`font-semibold ${todayNetQty >= 0 ? 'text-blue-700' : 'text-amber-700'}`}>
                {formatSignedQty(todayNetQty)}
              </span>
            </div>
            <div className="flex items-center justify-between px-5 py-4 text-sm">
              <span className="inline-flex items-center gap-2 text-slate-600">
                <ShieldCheck size={16} className="text-slate-500" />
                정상 재고
              </span>
              <span className="font-semibold text-slate-900">{(summary?.stableCount ?? 0).toLocaleString()}개</span>
            </div>
            <div className="flex items-center justify-between px-5 py-4 text-sm">
              <span className="inline-flex items-center gap-2 text-slate-600">
                <ShieldAlert size={16} className="text-slate-500" />
                안전재고 이하
              </span>
              <span className="font-semibold text-slate-900">{(summary?.lowCount ?? 0).toLocaleString()}개</span>
            </div>
            <div className="flex items-center justify-between px-5 py-4 text-sm">
              <span className="inline-flex items-center gap-2 text-slate-600">
                <PackageX size={16} className="text-slate-500" />
                재고 없음
              </span>
              <span className="font-semibold text-slate-900">{(summary?.zeroCount ?? 0).toLocaleString()}개</span>
            </div>
            <div className="flex items-center justify-between px-5 py-4 text-sm">
              <span className="inline-flex items-center gap-2 text-slate-600">
                <ArrowUpRight size={16} className="text-blue-600" />
                최근 7일 입고
              </span>
              <span className="font-semibold text-slate-900">{formatQty(weekInboundQty)}</span>
            </div>
            <div className="flex items-center justify-between px-5 py-4 text-sm">
              <span className="inline-flex items-center gap-2 text-slate-600">
                <ArrowDownRight size={16} className="text-amber-600" />
                최근 7일 출고
              </span>
              <span className="font-semibold text-slate-900">{formatQty(weekOutboundQty)}</span>
            </div>
          </div>
        </div>
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <div className="inline-flex items-center gap-2">
            <Clock3 size={16} className="text-slate-500" />
            <p className="text-sm font-semibold text-slate-900">최근 거래</p>
          </div>
          <span className="text-xs text-slate-500">{recentTransactions.length}건</span>
        </div>
        <div className="divide-y divide-slate-100">
          {recentTransactions.length > 0 ? (
            recentTransactions.map((transaction) => {
              const inbound = isInboundType(transaction.transactionType);
              const quantityLabel = formatQty(transaction.quantity);

              return (
                <div key={transaction.id} className="px-5 py-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-slate-900">{transaction.materialCode}</p>
                      <p className="mt-1 text-xs text-slate-500">
                        {transaction.businessUnit ? formatBusinessUnit(transaction.businessUnit) : ''}
                      </p>
                    </div>
                    <span
                      className={`rounded-full px-2.5 py-1 text-[11px] font-medium ${
                        inbound ? 'bg-blue-50 text-blue-700' : 'bg-amber-50 text-amber-700'
                      }`}
                    >
                      {formatTransactionTypeLabel(transaction.transactionType)}
                    </span>
                  </div>
                  <div className="mt-3 flex items-center justify-between gap-3">
                    <p className={`text-sm font-semibold ${inbound ? 'text-blue-700' : 'text-amber-700'}`}>
                      {inbound ? '+' : '-'}
                      {quantityLabel}
                    </p>
                    <p className="text-xs text-slate-400">{formatAppDateTime(transaction.transactionDate)}</p>
                  </div>
                </div>
              );
            })
          ) : (
            <div className="px-5 py-10 text-center text-sm text-slate-500">아직 등록된 거래가 없습니다.</div>
          )}
        </div>
      </section>
    </div>
  );
};

export default Dashboard;
