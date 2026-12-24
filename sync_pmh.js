const { chromium } = require('playwright');

const PMH_SOURCE_URL = 'https://script.google.com/macros/s/AKfycbx7K15y85oWcG0wCz7Sndp8io3oeQ-JrXiZ1CN51fILl1R5cyHxbysjaw-q5YFT9WHS/exec';
const GAS_SYNC_URL = process.env.GAS_SYNC_URL;
const PMH_SYNC_SECRET = process.env.PMH_SYNC_SECRET || 'PMH_SYNC_3797_SECRET';

function toInt(str) {
  const digits = String(str || '0').replace(/[^\d]/g, '');
  return digits ? parseInt(digits, 10) : 0;
}

function cleanText(str) {
  return String(str || '').replace(/\s+/g, ' ').trim();
}

async function extractPmhFromFrame(frame) {
  return frame.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('table tr'));
    const out = [];
    for (const tr of rows) {
      const tds = Array.from(tr.querySelectorAll('td')).map(td => (td.innerText || '').trim());
      if (tds.length < 3) continue;
      const ratioIdx = tds.findIndex(c => /\d[\d.,]*\s*\/\s*\d[\d.,]*/.test(c));
      if (ratioIdx === -1) continue;
      out.push({ tds, ratioIdx });
    }
    return out;
  }).catch(() => []);
}

(async () => {
  if (!GAS_SYNC_URL) throw new Error('Thiếu biến môi trường GAS_SYNC_URL');

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

  console.log('Đang mở Web App PMH...');
  await page.goto(PMH_SOURCE_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });

  let matchedRows = [];
  let clickedStatsTab = false;

  // Đợi tối đa 45 giây cho đến khi bảng có dòng dữ liệu thật dạng "số / số"
  for (let attempt = 1; attempt <= 30; attempt++) {
    for (const f of page.frames()) {
      const found = await extractPmhFromFrame(f);
      if (found.length > 0) {
        matchedRows = found;
        break;
      }

      // Sau 4 lần thử (~6s) nếu chưa thấy bảng, tự bấm thử nút/tab "Thống kê" nếu có
      if (attempt === 4 && !clickedStatsTab) {
        const statsBtn = f.locator('button, a, [role="tab"]').filter({ hasText: /thống\s*kê/i }).first();
        if (await statsBtn.count().catch(() => 0)) {
          console.log('Phát hiện nút/tab Thống kê -> tự động bấm...');
          await statsBtn.click().catch(() => {});
          clickedStatsTab = true;
        }
      }
    }
    if (matchedRows.length > 0) break;
    await page.waitForTimeout(1500);
  }

  if (matchedRows.length === 0) {
    console.log('--- THÔNG TIN CHẨN ĐOÁN (KHÔNG THẤY BẢNG PMH) ---');
    for (const f of page.frames()) {
      const txt = await f.evaluate(() => (document.body ? document.body.innerText : '').trim().slice(0, 500)).catch(() => '');
      if (txt) {
        console.log('Frame URL:', f.url());
        console.log('Nội dung hiển thị:', txt.replace(/\n+/g, ' | '));
      }
    }
    await browser.close();
    throw new Error('Không đọc được dòng dữ liệu PMH nào sau 45 giây. Xem mục THÔNG TIN CHẨN ĐOÁN ở trên.');
  }

  await browser.close();

  const items = [];
  for (const row of matchedRows) {
    const cols = row.tds.map(cleanText);
    const ratioIdx = row.ratioIdx;
    const m = cols[ratioIdx].match(/([\d.,]+)\s*\/\s*([\d.,]+)/);
    if (!m) continue;

    const nhom = cols[0] || '';
    const tenPmh = ratioIdx >= 2 ? cols[1] : (cols[0] || '');
    const daDung = toInt(m[1]);
    const tong = toInt(m[2]);

    // Tìm cột "Còn lại" (số nguyên sau cột ratio) và cột "Trạng thái"
    let conLai = Math.max(0, tong - daDung);
    let trangThai = conLai <= 0 ? 'Hết phiếu' : 'Còn phiếu';
    for (let j = ratioIdx + 1; j < cols.length; j++) {
      if (/^\d[\d.,]*$/.test(cols[j])) conLai = toInt(cols[j]);
      else if (/phiếu/i.test(cols[j])) trangThai = cols[j];
    }

    items.push({ nhom, tenPmh, daDung, tong, conLai, trangThai });
  }

  console.log(`Đã đọc được ${items.length} dòng PMH. Đang đẩy về Google Sheet...`);
  if (items.length === 0) throw new Error('Danh sách PMH sau khi lọc bị rỗng.');

  const resp = await fetch(GAS_SYNC_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'SYNC_PMH', secret: PMH_SYNC_SECRET, items })
  });
  const result = await resp.text();
  console.log('Phản hồi GAS:', result);
})();
