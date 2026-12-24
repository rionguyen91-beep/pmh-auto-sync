const { chromium } = require('playwright');

const PMH_SOURCE_URL = 'https://script.google.com/macros/s/AKfycbx7K15y85oWcG0wCz7Sndp8io3oeQ-JrXiZ1CN51fILl1R5cyHxbysjaw-q5YFT9WHS/exec';
const GAS_SYNC_URL = process.env.GAS_SYNC_URL;
const PMH_SYNC_SECRET = process.env.PMH_SYNC_SECRET || 'PMH_SYNC_3797_SECRET';

function toInt(str) {
  const digits = String(str || '0').replace(/[^\d]/g, '');
  return digits ? parseInt(digits, 10) : 0;
}

(async () => {
  if (!GAS_SYNC_URL) throw new Error('Thiếu biến môi trường GAS_SYNC_URL');

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

  console.log('Đang mở Web App PMH...');
  await page.goto(PMH_SOURCE_URL, { waitUntil: 'networkidle', timeout: 60000 });

  // Chờ iframe sandbox của Google Apps Script render bảng thống kê
  let targetFrame = null;
  for (let attempt = 0; attempt < 25; attempt++) {
    for (const f of page.frames()) {
      const count = await f.locator('table tbody tr').count().catch(() => 0);
      if (count > 0) {
        targetFrame = f;
        break;
      }
    }
    if (targetFrame) break;
    await page.waitForTimeout(1500);
  }

  if (!targetFrame) {
    await browser.close();
    throw new Error('Không tìm thấy bảng Thống kê PMH trong iframe (có thể trang tải chậm hoặc đổi giao diện).');
  }

  const rawRows = await targetFrame.evaluate(() => {
    const tables = Array.from(document.querySelectorAll('table'));
    const bestTable = tables.sort((a, b) => b.querySelectorAll('tbody tr').length - a.querySelectorAll('tbody tr').length)[0];
    if (!bestTable) return [];
    return Array.from(bestTable.querySelectorAll('tbody tr')).map(tr =>
      Array.from(tr.querySelectorAll('td')).map(td => td.innerText.trim())
    );
  });

  await browser.close();

  const items = [];
  for (const cols of rawRows) {
    if (cols.length < 3) continue;
    const nhom = cols[0] || '';
    const tenPmh = cols[1] || '';
    const ratioMatch = (cols[2] || '').match(/([\d.,]+)\s*\/\s*([\d.,]+)/);
    if (!ratioMatch) continue;
    const daDung = toInt(ratioMatch[1]);
    const tong = toInt(ratioMatch[2]);
    const conLai = cols[4] ? toInt(cols[4]) : Math.max(0, tong - daDung);
    const trangThai = cols[5] || (conLai <= 0 ? 'Hết phiếu' : 'Còn phiếu');
    items.push({ nhom, tenPmh, daDung, tong, conLai, trangThai });
  }

  console.log(`Đã đọc được ${items.length} dòng PMH. Đang đẩy về Google Sheet...`);
  if (items.length === 0) throw new Error('Danh sách PMH đọc được bị rỗng.');

  const resp = await fetch(GAS_SYNC_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'SYNC_PMH', secret: PMH_SYNC_SECRET, items })
  });
  const result = await resp.text();
  console.log('Phản hồi GAS:', result);
})();
