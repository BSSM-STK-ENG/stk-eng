import fs from 'node:fs';
import path from 'node:path';

const rootDir = path.resolve(import.meta.dirname, '..');
const envPath = path.join(rootDir, '.env');

function loadDotEnv(filePath) {
  if (!fs.existsSync(filePath)) return;
  for (const rawLine of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const separator = line.indexOf('=');
    if (separator === -1) continue;
    const key = line.slice(0, separator).trim();
    const value = line.slice(separator + 1).trim();
    if (key && process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

loadDotEnv(envPath);

const apiBaseUrl = process.env.DEMO_API_BASE_URL ?? 'http://127.0.0.1/api';
const email = process.env.DEMO_ADMIN_EMAIL ?? process.env.SUPER_ADMIN_EMAIL;
const password = process.env.DEMO_ADMIN_PASSWORD ?? process.env.SUPER_ADMIN_PASSWORD;

if (!email || !password) {
  throw new Error('Set DEMO_ADMIN_EMAIL/DEMO_ADMIN_PASSWORD or SUPER_ADMIN_EMAIL/SUPER_ADMIN_PASSWORD in .env.');
}

const businessUnits = ['부산공장 A동', '창원물류센터', '수리서비스팀', '품질검사실'];

const materials = [
  {
    materialCode: 'STK-CU-001',
    materialName: '고전류 구리 버스바 120A',
    description: '전장 조립라인 고전류 배전용 버스바. 월말 안전재고 모니터링 대상.',
    location: '부산공장 A동 / RACK-01-03',
    safeStockQty: 40,
  },
  {
    materialCode: 'STK-SNS-014',
    materialName: '근접센서 M12 PNP',
    description: '자동화 설비 위치 감지용 예비 센서. 긴급 출고가 잦은 품목.',
    location: '창원물류센터 / BIN-B2-14',
    safeStockQty: 25,
  },
  {
    materialCode: 'STK-BLT-021',
    materialName: '스테인리스 육각볼트 M6x20',
    description: '현장 유지보수 공용 체결 자재. 대량 출고 후 보충 발주 필요.',
    location: '창원물류센터 / BIN-C1-08',
    safeStockQty: 50,
  },
  {
    materialCode: 'STK-DRV-008',
    materialName: '서보 드라이버 400W',
    description: '포장 설비 라인 예비품. 납기가 길어 안전재고를 높게 관리.',
    location: '부산공장 A동 / LOCKER-2',
    safeStockQty: 20,
  },
  {
    materialCode: 'STK-PKG-050',
    materialName: '완충 포장재 3T',
    description: '출하 포장 공정 소모품. 일별 출고량 변동이 큰 품목.',
    location: '수리서비스팀 / 소모품 선반-05',
    safeStockQty: 100,
  },
  {
    materialCode: 'STK-FAN-033',
    materialName: '제어반 냉각팬 120mm',
    description: '제어반 온도 이슈 대응용 교체 팬. 품질검사실 점검 후 입고.',
    location: '품질검사실 / QC-RACK-07',
    safeStockQty: 18,
  },
];

function seoulDateParts(offsetDays = 0) {
  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const year = Number(parts.find((part) => part.type === 'year')?.value);
  const month = Number(parts.find((part) => part.type === 'month')?.value);
  const day = Number(parts.find((part) => part.type === 'day')?.value);
  const shifted = new Date(Date.UTC(year, month - 1, day + offsetDays, 12, 0, 0));
  const shiftedParts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(shifted);
  return {
    year: shiftedParts.find((part) => part.type === 'year')?.value,
    month: shiftedParts.find((part) => part.type === 'month')?.value,
    day: shiftedParts.find((part) => part.type === 'day')?.value,
  };
}

function localDateTime(offsetDays, time) {
  const { year, month, day } = seoulDateParts(offsetDays);
  return `${year}-${month}-${day}T${time}`;
}

const todayKey = (() => {
  const { year, month, day } = seoulDateParts(0);
  return `${year}${month}${day}`;
})();
const batchPrefix = `DEMO-STK-${todayKey}`;

const transactionPlan = [
  ['inbound', 'STK-CU-001', 120, -6, '09:20:00', '부산공장 A동', 'PO-BUS-24061', '정기 발주 입고', 18400],
  ['outbound', 'STK-CU-001', 35, -4, '14:10:00', '부산공장 A동', 'WO-ASM-24088', '전장 조립 2라인 투입', 24500],
  ['outbound', 'STK-CU-001', 22, -1, '16:35:00', '수리서비스팀', 'SRV-24077', '긴급 수리 자재 출고', 24800],
  ['inbound', 'STK-SNS-014', 80, -5, '10:05:00', '창원물류센터', 'PO-CW-24041', '센서류 보충 입고', 36500],
  ['outbound', 'STK-SNS-014', 48, -2, '11:40:00', '부산공장 A동', 'WO-AUTO-24031', '자동화 설비 PM 출고', 51400],
  ['inbound', 'STK-BLT-021', 300, -6, '13:15:00', '창원물류센터', 'PO-CW-24036', '월간 체결 자재 입고', 220],
  ['outbound', 'STK-BLT-021', 180, -3, '09:50:00', '수리서비스팀', 'SRV-24072', '현장 유지보수 키트 출고', 420],
  ['outbound', 'STK-BLT-021', 95, 0, '10:25:00', '부산공장 A동', 'WO-ASM-24096', '조립라인 추가 투입', 430],
  ['inbound', 'STK-DRV-008', 60, -4, '15:30:00', '품질검사실', 'PO-QC-24018', 'QC 검사 완료 입고', 186000],
  ['outbound', 'STK-DRV-008', 42, -1, '13:25:00', '부산공장 A동', 'WO-PKG-24052', '포장 설비 예비품 출고', 224000],
  ['inbound', 'STK-PKG-050', 500, -3, '08:45:00', '창원물류센터', 'PO-CW-24045', '포장재 대량 입고', 380],
  ['outbound', 'STK-PKG-050', 320, 0, '08:55:00', '수리서비스팀', 'SHIP-24088', '출하 포장 공정 투입', 620],
  ['inbound', 'STK-FAN-033', 45, -2, '15:05:00', '품질검사실', 'PO-QC-24022', '냉각팬 검사 후 입고', 14200],
  ['outbound', 'STK-FAN-033', 12, 0, '15:40:00', '부산공장 A동', 'WO-CTRL-24014', '제어반 온도 개선 작업', 21800],
];

async function request(pathname, options = {}) {
  const response = await fetch(`${apiBaseUrl}${pathname}`, {
    ...options,
    headers: {
      'content-type': 'application/json',
      ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
      ...(options.headers ?? {}),
    },
  });
  const text = await response.text();
  const body = text ? JSON.parse(text) : null;
  if (!response.ok) {
    throw new Error(`${options.method ?? 'GET'} ${pathname} failed with ${response.status}: ${text}`);
  }
  return body;
}

async function login() {
  return request('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  });
}

async function ensureBusinessUnit(token, name) {
  const existing = await request('/master-data/business-units', { token });
  const match = existing.find((item) => item.name === name);
  if (match) return { name, status: 'existing' };
  await request('/master-data/business-units', {
    method: 'POST',
    token,
    body: JSON.stringify({ name }),
  });
  return { name, status: 'created' };
}

async function ensureMaterial(token, material, existingMaterials) {
  const exists = existingMaterials.some((item) => item.materialCode === material.materialCode);
  const payload = { ...material, currentStockQty: 0 };
  if (exists) {
    await request('/materials', {
      method: 'PUT',
      token,
      body: JSON.stringify(payload),
    });
    return { code: material.materialCode, status: 'updated' };
  }
  await request('/materials', {
    method: 'POST',
    token,
    body: JSON.stringify(payload),
  });
  existingMaterials.push(payload);
  return { code: material.materialCode, status: 'created' };
}

async function transactionExists(token, reference) {
  const result = await request(`/inventory/ledger?q=${encodeURIComponent(reference)}&size=1`, { token });
  return (result.content ?? []).some((item) => item.reference === reference);
}

async function createTransaction(token, managerName, index, planItem) {
  const [type, materialCode, quantity, offsetDays, time, businessUnit, referenceBase, note, unitPrice] = planItem;
  const reference = `${batchPrefix}-${String(index + 1).padStart(2, '0')}-${referenceBase}`;
  if (await transactionExists(token, reference)) {
    return { reference, status: 'existing' };
  }

  const payload = {
    materialCode,
    quantity,
    transactionDate: localDateTime(offsetDays, time),
    businessUnit,
    note,
    reference,
    unitPrice,
    ...(type === 'outbound' ? { manager: managerName } : {}),
  };

  await request(`/inventory/${type}`, {
    method: 'POST',
    token,
    body: JSON.stringify(payload),
  });

  return { reference, status: 'created' };
}

const auth = await login();
const token = auth.token;
const managerName = auth.name;
if (!managerName) {
  throw new Error('Could not resolve current user name for outbound manager.');
}

const unitResults = [];
for (const unit of businessUnits) {
  unitResults.push(await ensureBusinessUnit(token, unit));
}

const existingMaterials = await request('/materials', { token });
const materialResults = [];
for (const material of materials) {
  materialResults.push(await ensureMaterial(token, material, existingMaterials));
}

const transactionResults = [];
for (const [index, planItem] of transactionPlan.entries()) {
  transactionResults.push(await createTransaction(token, managerName, index, planItem));
}

const [summary, currentMaterials, ledger] = await Promise.all([
  request('/dashboard/summary', { token }),
  request('/materials', { token }),
  request(`/inventory/ledger?q=${encodeURIComponent(batchPrefix)}&size=50`, { token }),
]);

const demoMaterials = currentMaterials.filter((item) => materials.some((material) => material.materialCode === item.materialCode));

console.log(
  JSON.stringify(
    {
      batchPrefix,
      businessUnits: unitResults,
      materials: materialResults,
      transactions: {
        created: transactionResults.filter((item) => item.status === 'created').length,
        existing: transactionResults.filter((item) => item.status === 'existing').length,
      },
      currentStock: demoMaterials.map((item) => ({
        code: item.materialCode,
        name: item.materialName,
        stock: item.currentStockQty,
        safe: item.safeStockQty,
      })),
      dashboard: {
        totalMaterials: summary.totalMaterials,
        totalStockQty: summary.totalStockQty,
        todayInboundQty: summary.todayInboundQty,
        todayOutboundQty: summary.todayOutboundQty,
        lowCount: summary.lowCount,
        zeroCount: summary.zeroCount,
        currentMonthRevenue: summary.currentMonthRevenue,
        currentMonthPurchase: summary.currentMonthPurchase,
        currentMonthMargin: summary.currentMonthMargin,
      },
      ledgerRowsForBatch: ledger.totalElements,
    },
    null,
    2,
  ),
);
