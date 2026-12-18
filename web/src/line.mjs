// LINE 官方帳號對話查詢（webhook：/api/line/webhook）
//   條件參考 591／永慶／信義的篩選標籤：區域（含屯區、海線等群組）、類型、總價、單價、坪數（權狀／主建物）、
//   格局、屋齡、樓層、車位、特色（近捷運、邊間…）、排序；認不得的字當關鍵字比對標題／社區／路名
//   例：「太平可開發優質大樓」「東區優質透天」「20年內透天」「南屯 1500萬以下 3房 有車位」「崇德路 最便宜」「更多」
//   查不到時會試著拿掉單一條件，告訴你「拿掉 X 有 N 件」
//   資料：tools/line-index.js 在 Actions 上傳的 KV line-meta／line-<n>（每區一小份，Worker 不解析大檔）
//   回覆（reply）不算 LINE 每月推播額度
// 秘密值：LINE_SECRET（驗簽）、LINE_TOKEN（回覆）、LINE_ALLOW（可以查的 LINE userId，逗號分隔）
import { findPlace, km } from './geo.mjs';
import { store } from './store.mjs';
import { pickAlive, deadNote, caseToken, CASE_TTL } from './linkcheck.mjs';
import { rulesFor, RULE_BTNS, ensureMenus, answerQuestion, SHORT_HELP, KNOW } from './rules.mjs';
import { aiAssist } from './ai.mjs';
// 對話選單（朋友＝使用規則；管理者＝管理＋使用規則合併），名字沿用 worker.js 的 import
export const ensureFriendMenu = (env, S) => ensureMenus(env, S, envIds(env)[0]);

const PAGE = 8;
const MAP_MAX = 150;   // 地圖最多標幾件
const GOOD = 60;   // 「優質」＝分數 ≥60，跟推播門檻一樣（tools/notify.js NOTIFY_SCORE）
const SITE = 'https://case-radar.yusheng1386.workers.dev';

const HELP = `🏠 案件雷達查詢
直接打字，條件可以混著用：
・區域：太平、東區、南屯大里、屯區、海線、山城、舊市區、三屯、全台中（不打＝主力區：南屯、南區、西區、東區、大里、太平、北屯、西屯；打路名或社區名＝全台中）
・類型：大樓、華廈、公寓、透天、別墅、套房
・總價：1500萬以下、1000-2000萬、1500萬左右、一千五百萬內、2000以下
・單價：單價30萬以下
・坪數：30坪以上、25-35坪、主建物20坪以上
・格局：3房、2-3房、4房以上、4房+、大於四房
・屋齡：10年內、少於10年、10-20年、20年左右、30年以上、新成屋、老屋
・樓層：1樓、5樓以上、高樓層、低樓層、頂樓、不要頂樓、不要1樓
・車位：有車位、平面車位、機械車位、坡道平面、雙車位、不要機械車位、不要車位
・優質（分數≥${GOOD}）、分數80以上
・屋主在賣、只有屋主（沒有仲介）
・新上架（24小時）、這週、這個月
・降價、急售、賠售、低於行情
・附近：東平國小附近、靠近東平路、離太平運動場近一點、科博館 開車5分鐘、北屯好事多 2公里內、走路10分鐘（只說附近＝開車約5分鐘）
・特色／地點：近捷運、學區、公園、景觀、邊間、採光、陽台、制震、品牌建商、車庫、店面、路名、社區名
・排序：最便宜、單價最低、最新、坪數最大（不打＝分數高的先）
・同體系：開發預設不列；打「含同體系」一起列（標🔒），「只看同體系」只列
・配對：前面加「配對」或「客戶」＝所有在架物件，只要符合就列（不看分數），預設含同體系（「不要同體系」排除）
例（配對）：「配對 南屯 3房 1500萬以下 平面車位」
例：「東區優質透天」「屯區 20年內 透天 有車位」「崇德路 3房 最便宜」
回「更多」看下一頁；每次查詢都附地圖連結；打「範例」看常用問法
打「規則」看作業方式（開發、配對、同公司怎麼分、推播什麼時候推）`;

// 加好友的第一則（看完就會用；完整條件打「說明」）
const WELCOME = `👋 歡迎使用案件雷達
直接打字問，像跟同事講話一樣，條件可以混著打：

🔎 找開發案（預設，有競爭力的才列）
「東區優質透天」
「太平 30年內 透天 4房以上」
「南屯 1500萬以下 3房 有車位」

📍 找某個地方附近
「太平運動場附近 透天」
「科博館 開車5分鐘 大樓」
「靠近東平路 公寓」

🤝 幫客人配對（所有在架物件）
前面加「配對」：「配對 大里 2000萬內 透天」

・回「更多」看下一頁，每次都附地圖
・打「規則」看作業方式（開發、配對、同公司物件、推播）
・打「說明」看全部條件（價格、坪數、樓層、車位、屋主自售、降價…）
・對話下面的選單＝使用規則＋「今天的案件」（點了不花推播額度）
・不用打完整，「少於30年」「大於四房」「2000以下」都看得懂
・查不到想要的、結果怪怪的 → 打「回報 ＋你想說的」，會照著改

下面的按鈕點了就能試 👇`;
// 範例按鈕（LINE quick reply，最多 13 個，標籤 20 字內）
const QUICK = ['東區優質透天', '太平 30年內 透天 4房以上', '南屯 1500萬以下 3房 有車位', '太平運動場附近 透天', '配對 大里 2000萬內 透天', '屋主自售 這週', '說明']
  .map(t => ({ type: 'action', action: { type: 'message', label: t.slice(0, 20), text: t } }));

// 群組區域
const GROUPS = {
  屯區: ['太平區', '大里區', '霧峰區', '烏日區'],
  海線: ['清水區', '梧棲區', '沙鹿區', '大甲區', '龍井區', '大肚區', '外埔區', '大安區'],
  山城: ['豐原區', '潭子區', '神岡區', '大雅區', '后里區', '石岡區', '東勢區', '新社區', '和平區'],
  山線: ['豐原區', '潭子區', '神岡區', '大雅區', '后里區', '石岡區', '東勢區', '新社區', '和平區'],
  舊市區: ['中區', '東區', '南區', '西區', '北區'],
  三屯: ['北屯區', '西屯區', '南屯區']
};
// 特色 → 標題／社區／地址要出現的字
const FEATURES = [
  [/近?捷運|MRT/i, '近捷運', '捷運|MRT'], [/學區|近學校|明星學區/, '學區', '學區|國小|國中|學校|明星'],
  [/近?公園|綠地/, '近公園', '公園|綠地'], [/景觀|視野|view/i, '景觀', '景觀|視野|view|[山湖河海夜市園溪]景|景色|棟距|樹海|樹梢|無遮蔽|遠眺|俯瞰'],
  [/邊間/, '邊間', '邊間|三面採光'], [/採光/, '採光', '採光|明亮|邊間'], [/陽台/, '陽台', '陽台'],
  [/車庫/, '車庫', '車庫'], [/店面|店住|金店/, '店面', '店面|店住|金店|商用'], [/大面寬|面寬|臨路|角地/, '面寬臨路', '面寬|臨路|角地|三角窗'],
  [/重劃區/, '重劃區', '重劃'], [/近?市場|生活機能/, '生活機能', '市場|機能|商圈'], [/近?醫院/, '近醫院', '醫院|醫學'],
  [/近?(?:交流道|高鐵)/, '近交流道', '交流道|高鐵|國道|快速道路'], [/裝潢|全新裝潢|裝修/, '有裝潢', '裝潢|裝修|翻新'],
  [/孝親房/, '孝親房', '孝親'], [/雙衛|雙套/, '雙衛', '雙衛|雙套|2衛|兩衛'],
  [/制震|防震|隔震/, '制震宅', '制震|防震|隔震'], [/品牌建商|知名建商|大建商/, '品牌建商', '品牌建商|知名建商'], [/有?陽台/, '有陽台', '陽台']
];
// 認不得但沒意義的字（不當關鍵字）
const STOP = ['可開發', '開發', '案件', '案子', '物件', '房子', '房屋', '我要', '我想', '幫我', '請', '想找', '想要', '想看', '想買', '要找', '找', '列出', '列表', '全部', '所有',
  '有沒有', '有哪些', '有什麼', '推薦', '看看', '一下', '給我', '查詢', '區域', '台中市', '台中', '還有', '在賣', '出售', '的話', '一點', '比較', '以及',
  '不要', '以外', '的', '嗎', '呢', '吧', '喔', '啊', '和', '跟', '最好有', '最好', '希望', '盡量', '儘量', '優先', '偏好'];
// 「最好有視野」「希望高樓層」「邊間優先」→ 加分條件：不篩掉，有符合的排前面（只篩的話一個沒寫到的特色就全部查不到）
const PREF = '最好|希望|盡量|儘量|偏好|可以的話|如果可以|如果有|能的話|加分';
// 重劃區期別：「十期」「14期」「第七期重劃區」→ 標題／社區／地址寫中文或數字都算
//   多數案件標題不會寫期別 → 當加分條件（區域照區名篩），有寫的排前面
const CN = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
const cn2 = n => n < 10 ? CN[n] : (n >= 20 ? CN[Math.floor(n / 10)] : '') + '十' + CN[n % 10];
const n2 = m => /\d/.test(m) ? +m : m.includes('十') ? (m.split('十')[0] ? CN.indexOf(m.split('十')[0]) : 1) * 10 + (CN.indexOf(m.split('十')[1]) || 0) : CN.indexOf(m);

// 中文數字（二十年、三房、五樓）→ 阿拉伯數字；只換後面接單位的，避免「七期」「三民路」被改掉
function cnum(s) {
  const D = { 零: 0, 一: 1, 二: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  const v = m => {
    if (!m.includes('十')) return D[m];
    const [a, b] = m.split('十');
    return (a ? D[a] : 1) * 10 + (b ? D[b] : 0);
  };
  // 「一千五百萬」「兩千萬」「一千二百萬」（有千／百的大數字）
  const big = m => {
    let n = 0, cur = 0;
    for (const ch of m) {
      if (ch in D) cur = D[ch];
      else { const u = { 十: 10, 百: 100, 千: 1000 }[ch]; n += (cur || 1) * u; cur = 0; }
    }
    return n + cur;
  };
  return s.replace(/[一二兩三四五六七八九][一二兩三四五六七八九十百千零]*[百千][一二兩三四五六七八九十百千零]*(?=\s*萬)/g, m => String(big(m)))
    .replace(/([一二兩三四五六七八九]?十[一二三四五六七八九]?|[一二兩三四五六七八九])(?=\s*(?:年|房|樓|坪|萬|千萬|億|天|週|個月|廳|衛))/g, m => String(v(m)));
}

const U = '(年|萬|坪|房|樓)';
function normalize(text) {
  return cnum(String(text).normalize('NFKC').replace(/臺/g, '台').replace(/\s+/g, ' ').trim())
    .replace(/[，,、;；]/g, ' ')
    .replace(/(\d)\s*[wW](?![a-z])/g, '$1萬')
    .replace(/(\d+(?:\.\d+)?)\s*億/g, (_, n) => `${+n * 10000}萬`)
    .replace(/(\d+(?:\.\d+)?)\s*千萬/g, (_, n) => `${+n * 1000}萬`)
    // 11/07 朋友問「這一周 超過80分公司沒簽的案子」查不到 → 下面三組口語先統一
    //   週：周／這一週／這星期／這個禮拜 →「這週」
    .replace(/(這|本|上|每|一)周/g, '$1週').replace(/這一週|這個(?:禮拜|星期)|這星期|本星期|一週內|1週內/g, '這週')
    //   分數：「超過80分」「80分以上」「80分起」「大於等於80分」→「分數80以上」（「分鐘」不算）
    .replace(/(?:分數|評分)?\s*(?:大於等於|大於|超過|高於|至少|最少|>=?)\s*(\d{2,3})\s*分(?!鐘)(?:\s*以上)?/g, '分數$1以上')
    .replace(/(?:分數|評分)?\s*(?<![\d.])(\d{2,3})\s*分(?!鐘)\s*(?:以上|起|\+|up|或以上|\(含\)以上)/gi, '分數$1以上')
    //   同公司＝同體系；「公司沒簽／還沒簽／同公司以外」＝不含同體系（開發本來就不列，吃掉免得變成看不懂的字）
    .replace(/同公司|自己公司|我們公司|本公司|我們家|自家/g, '同體系')
    .replace(/(?:同體系|公司)?\s*(?:還)?(?:沒有?簽|未簽|沒在賣|沒有在賣)(?:到|走)?(?:的)?|同體系以外(?:的)?|不是同體系(?:的)?|非同體系(?:的)?/g, ' 不含同體系 ')
    // 「1500萬到2000萬」「20~30年」→「1500-2000萬」（左邊的單位拿掉，右邊保留）
    .replace(new RegExp(`(\\d)\\s*${U}?\\s*[~～到至]\\s*(\\d)`, 'g'), '$1-$3')
    // 「少於10年」「超過30坪」「不到1500萬」→「10年以下」「30坪以上」
    .replace(new RegExp(`(?:少於|小於|低於|不到|未滿|不超過|不超出|最多|<)\\s*(\\d+(?:\\.\\d+)?)\\s*${U}?`, 'g'), (_, n, u) => `${n}${u || ''}以下`)
    .replace(new RegExp(`(?:大於|超過|高於|多於|至少|最少|>)\\s*(\\d+(?:\\.\\d+)?)\\s*${U}?`, 'g'), (_, n, u) => `${n}${u || ''}以上`)
    // 「4房+」「4房起」「4房(含)以上」「四房或以上」「30年(含)以內」
    .replace(new RegExp(`(\\d)\\s*${U}\\s*(?:\\+|起|up|(?:\\(含\\)|含|或)\\s*以上|以上\\s*\\(含\\))`, 'gi'), '$1$2以上')
    .replace(new RegExp(`(\\d)\\s*${U}\\s*(?:(?:\\(含\\)|含|或)\\s*(?:以下|以內|之內)|(?:以下|以內)\\s*\\(含\\))`, 'g'), '$1$2以下')
    .replace(/(\d|年|萬|坪|房|樓)\s*(?:以內|之內|內)/g, '$1以下')
    // 沒寫單位的價格：「2000以下」「1500-2000」「預算2000」→ 萬（三位數以上才算，免得「30以下」被當價格）
    .replace(/(?<![\d.])(\d{3,5})\s*(?=以下|以上|左右|上下)/g, '$1萬')
    .replace(/(?<![\d.])(\d{3,5})\s*-\s*(\d{3,5})(?![\d.]|\s*(?:萬|坪|年|樓|房|公尺|米|分|km|公里))/gi, '$1-$2萬')
    .replace(/平車/g, '平面車位');
}

// 附近的中心點後面黏著別的條件時從這裡切開（「靠近太平運動場透天4房」→ 太平運動場＋透天4房）
const CUT = /\d|透天|電梯|大樓|公寓|華廈|別墅|套房|車位|屋齡|優質|屋主|自售|急售|降價|賠售|新上架|最便宜|可開發|的/;

const NUM = String.raw`(\d+(?:\.\d+)?)`;
const range = (a, b, u) => a != null && b != null ? `${a}–${b}${u}` : a != null ? `≥${a}${u}` : `≤${b}${u}`;

export function parse(text, districts, main, where = {}, soft = false) {
  let s = normalize(text);
  const conds = [];
  const q = { ds: [], conds, sort: null, scope: '', mode: 'dev' };
  // ---- 加分條件（最好有視野、邊間優先）：先切出來，最後各自解析成條件再標 soft ----
  const prefs = [];
  if (!soft) {
    s = s.replace(new RegExp(`(?:${PREF})(?:是|有|要|能|可以|在)?\\s?([^\\s]+)`, 'g'), (_, w) => { prefs.push(w); return ' '; })
      .replace(/(?<=^|\s)([^\s]+?)(?:優先|加分)(?=\s|$)/g, (_, w) => { prefs.push(w); return ' '; });
  }
  // ---- 開發／配對 ----
  //   開發（預設）：有競爭力、分數夠的案件；配對：案件池裡所有在架物件，只要符合條件都列（幫客人找房）
  if (/配對|買方|客戶|客人|買家|幫客|所有物件|全部物件|不限分數|一般物件/.test(s)) {
    q.mode = 'match';
    s = s.replace(/配對|買方|客戶|客人|買家|幫客|所有物件|全部物件|不限分數|一般物件/g, ' ');
  }
  // 預設：開發不列同體系、配對照網站客戶配對的規則一起列（標🔒）
  if (q.mode === 'match') q.sm = 'inc';
  take0(/(?:不要|排除|不含|去掉|不看)(?:同)?體系(?:內的|內|的)?(?:案件|物件|案子)?/, () => { q.sm = null; });
  function take0(re, fn) { if (re.test(s)) { fn(); s = s.replace(new RegExp(re.source, 'g'), ' '); } }
  // 吃掉符合的字串，回傳有沒有吃到
  const take = (re, fn) => {
    let hit = false;
    s = s.replace(new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g'), (...a) => { hit = true; fn(...a); return ' '; });
    return hit;
  };
  const add = (k, l, a = null, b = null) => conds.push({ k, l, a, b });

  // ---- 同體系：預設不列（不能開發）；「含同體系」一起列、「只看同體系」只列 ----
  take(/只(?:看|要|列)(?:同)?體系(?:內的|內|的)?(?:案件|物件)?/, () => { q.sm = 'only'; })
    || take(/(?:包含|含|加上|也要|連)(?:同)?體系(?:內的|內|的)?(?:案件|物件)?(?:也要|一起)?|(?:同)?體系(?:內的|內|的)?(?:也要|一起)/, () => { q.sm = 'inc'; });

  // ---- 排序 ----
  take(/最便宜|便宜的先|總價(?:最)?低|價格低到高|由低到高/, () => { q.sort = 'p'; });
  take(/單價(?:最)?低/, () => { q.sort = 'up'; });
  take(/最新(?:上架)?|新到舊/, () => { q.sort = 'f'; });
  take(/坪數最大|最大坪|坪數大的?先/, () => { q.sort = 'ar'; });
  take(/分數最高|高分的?先/, () => { q.sort = null; });

  // ---- 附近／車程（地標、路名、社區）----
  //   「東平國小附近」「科博館 開車5分鐘」「靠近東平路」「北屯好事多 2公里內」→ 以那個點／那條路為中心算直線距離
  //   市區開車 1 分鐘約直線 400 公尺、走路 1 分鐘約 80 公尺；只說「附近」＝開車 5 分鐘
  const ds = new Set();
  let dist = null, kmL = '';
  take(new RegExp(`(?:走路|步行)\\s*${NUM}\\s*分鐘?(?:以下|內)?`), (_, n) => { dist = n * 0.08; kmL = `走路${n}分鐘`; })
    || take(new RegExp(`(?:開車|車程|騎車|機車)?\\s*${NUM}\\s*分鐘(?:車程)?(?:以下|內)?`), (_, n) => { dist = n * 0.4; kmL = `開車${n}分鐘`; });
  take(new RegExp(`${NUM}\\s*(?:公里|km)(?:以下|內)?`, 'i'), (_, n) => { dist = +n; kmL = `${n}公里內`; })
    || take(new RegExp(`${NUM}\\s*(?:公尺|米)(?:以下|內)?`), (_, n) => { dist = n / 1000; kmL = `${n}公尺內`; });
  // 「靠近／鄰近／接近X」「近X」（近捷運、近公園這種是特色，不算）、「離X近一點」「在X附近」、「X附近的」「X旁」
  //   中心點後面黏著別的條件（「靠近太平運動場透天4房」）→ 切開，剩下的放回去繼續解析
  let target = null, back = '';   // back：切下來要放回去的字（take 正在改 s，不能在 callback 裡直接改）
  const SUF = '附近|周邊|周圍|周遭|旁邊|一帶|旁';
  const FEAT = '捷運|公園|學校|學區|市場|醫院|交流道|高鐵|綠地';
  const head = w => { const i = w.search(CUT); if (i > 0) { back += ' ' + w.slice(i); return w.slice(0, i); } return w; };
  const tail = w => {
    // 「4房透天太平運動場」→ 最後一段是中心點，前面放回去
    const parts = w.split(new RegExp(`(${CUT.source})`));
    let i = parts.length - 1;
    while (i > 0 && !parts[i]) i--;
    if (i > 0) back += ' ' + parts.slice(0, i).join('');
    return parts[i];
  };
  take(new RegExp(`(?:靠近|鄰近|接近|距離|離|(?<![靠鄰接附最將])近(?!${FEAT}))\\s*(\\S+?)\\s*(?:${SUF}|近一點|比較近|很近|不遠|近)?(?=的|\\s|$)`), (_, w) => { target = head(w); })
    || take(new RegExp(`(?:在|位於)\\s*(\\S+?)\\s*(?:${SUF})`), (_, w) => { target = head(w); })
    || take(new RegExp(`(?<=^|\\s)(\\S+?)\\s*(?:${SUF})`), (_, w) => { target = tail(w); });
  s += back; back = '';
  if (target && target.length < 2) { s += ' ' + target; target = null; }
  // 有說距離、沒說附近（「太平運動場 開車5分鐘」）→ 區名開頭又比區名長的那個字就是中心點（不然區名會先被拆掉、只剩「運動場」）
  if (!target && dist != null) {
    const shorts = districts.flatMap(d => d.length >= 3 ? [d, d.replace(/區$/, '')] : [d]);
    const w = s.split(/\s+/).find(w => shorts.some(n => w.startsWith(n) && w.length >= n.length + 2 && w.slice(n.length).search(CUT) !== 0));
    if (w) { s = s.replace(w, ' '); target = head(w); s += back; }
  }
  const setNear = w => {
    // 黏在前面的區名／類型拆掉（「太平透天東平國小」）；區公所、區運動中心這種保留區名
    //   定位時用原本的全名（「太平運動場」比只查「運動場」準），名稱不同才另存 g
    let t = w, pre = '';
    for (let again = true; again;) {
      again = false;
      for (const d of [...districts].sort((a, b) => b.length - a.length)) for (const n of [d, d.length >= 3 ? d.replace(/區$/, '') : null]) {
        if (n && t.startsWith(n) && t.length > n.length + 1 && !/^區?(?:公所|運動中心|圖書館|戶政|衛生所|農會|區民)/.test(t.slice(n.length))) { ds.add(d); pre += n; t = t.slice(n.length); again = true; }
      }
      const m = t.match(/^(電梯大樓|大樓|透天厝|透天|公寓|華廈|別墅|可開發)/);
      if (m && t.length > m[1].length + 1) { s += ' ' + m[1]; t = t.slice(m[1].length); again = true; }
    }
    const k = dist ?? 2;
    const g = pre ? pre + t : t;
    add('near', `${g} ${kmL || '附近'}（直線約${Math.round(k * 10) / 10}公里）`, t, k);
    if (g !== t) conds.at(-1).g = g;
  };
  if (target) setNear(target);

  // ---- 區域 ----
  take(/全台中|全市|全部區域|所有區域/, () => districts.forEach(d => ds.add(d)));
  take(/主力[五六]?區|[五六]區/, () => main.forEach(d => ds.add(d)));
  for (const [g, list] of Object.entries(GROUPS)) take(new RegExp(g), () => list.forEach(d => ds.add(d)));
  // 完整區名優先；三字區名可省略「區」（太平、南屯）；東區／南區這種二字的要打「區」
  for (const d of [...districts].sort((a, b) => b.length - a.length)) {
    if (!take(new RegExp(d), () => ds.add(d)) && d.length >= 3) take(new RegExp(d.replace(/區$/, '')), () => ds.add(d));
  }
  q.ds = [...ds].filter(d => districts.includes(d));
  if (!q.ds.length && conds.some(c => c.k === 'near')) { q.ds = [...districts]; q.scope = ''; q.nearAuto = true; }   // 範圍內的區 Worker 再算
  else if (!q.ds.length) { q.ds = main.filter(d => districts.includes(d)); q.scope = '主力區'; }
  else q.scope = q.ds.length > 4 ? `${q.ds.length}區` : q.ds.join('、');

  // ---- 單價（先處理，免得被當總價）----
  take(new RegExp(`單價\\s*${NUM}\\s*-\\s*${NUM}\\s*萬?`), (_, a, b) => add('up', `單價${a}–${b}萬`, +a, +b))
    || take(new RegExp(`單價\\s*${NUM}\\s*萬?\\s*以下`), (_, b) => add('up', `單價≤${b}萬`, null, +b))
    || take(new RegExp(`單價\\s*${NUM}\\s*萬?\\s*以上`), (_, a) => add('up', `單價≥${a}萬`, +a, null));

  // ---- 總價 ----
  take(new RegExp(`${NUM}\\s*萬?\\s*-\\s*${NUM}\\s*萬`), (_, a, b) => add('p', `總價${a}–${b}萬`, +a, +b))
    || take(new RegExp(`${NUM}\\s*萬\\s*(?:左右|上下|附近)`), (_, n) => add('p', `總價${n}萬左右`, Math.round(n * 0.9), Math.round(n * 1.1)))
    || take(new RegExp(`(?:預算|總價)?\\s*${NUM}\\s*萬\\s*以下|預算\\s*${NUM}\\s*萬?`), (_, b, b2) => add('p', `總價≤${b || b2}萬`, null, +(b || b2)));
  take(new RegExp(`${NUM}\\s*萬\\s*以上`), (_, a) => add('p', `總價≥${a}萬`, +a, null));

  // ---- 坪數（主建物／室內 → 主建物坪；其他 → 權狀坪）----
  for (const [pre, k, nm] of [['(?:主建物|主建|室內|實坪)\\s*', 'ma', '主建物'], ['(?:權狀|建坪|總坪)?\\s*', 'ar', '']]) {
    take(new RegExp(`${pre}${NUM}\\s*坪?\\s*-\\s*${NUM}\\s*坪`), (_, a, b) => add(k, `${nm}${a}–${b}坪`, +a, +b))
      || take(new RegExp(`${pre}${NUM}\\s*坪\\s*(?:左右|上下)`), (_, n) => add(k, `${nm}${n}坪左右`, n * 0.85, n * 1.15))
      || take(new RegExp(`${pre}${NUM}\\s*坪\\s*以下`), (_, b) => add(k, `${nm}≤${b}坪`, null, +b));
    take(new RegExp(`${pre}${NUM}\\s*坪\\s*以上`), (_, a) => add(k, `${nm}≥${a}坪`, +a, null));
  }

  // ---- 屋齡 ----
  take(new RegExp(`(?:屋齡)?\\s*${NUM}\\s*年\\s*(?:左右|上下)`), (_, n) => add('age', `屋齡${Math.max(0, n - 5)}–${+n + 5}年`, Math.max(0, n - 5), +n + 5))
    || take(new RegExp(`(?:屋齡)?\\s*${NUM}\\s*年?\\s*-\\s*${NUM}\\s*年`), (_, a, b) => add('age', `屋齡${a}–${b}年`, +a, +b))
    || take(new RegExp(`屋齡\\s*${NUM}\\s*-\\s*${NUM}`), (_, a, b) => add('age', `屋齡${a}–${b}年`, +a, +b))
    || take(new RegExp(`(?:屋齡)?\\s*${NUM}\\s*年\\s*以下|屋齡\\s*${NUM}\\s*以下`), (_, b, b2) => add('age', `屋齡≤${b || b2}年`, null, +(b || b2)))
    || take(/新成屋|新古屋|新建案|新屋/, () => add('age', '屋齡≤5年', null, 5));
  take(new RegExp(`(?:屋齡)?\\s*${NUM}\\s*年\\s*以上|屋齡\\s*${NUM}\\s*以上`), (_, a, a2) => add('age', `屋齡≥${a || a2}年`, +(a || a2), null))
    || take(/老屋|老房子?|老(?=透天|公寓|大樓|華廈)/, () => add('age', '屋齡≥30年', 30, null));

  // ---- 樓層 ----
  take(/(?:不要|不含|排除|非)\s*頂樓(?:加蓋)?/, () => add('flpn', '不要頂樓', 'top'));
  take(new RegExp(`(?:不要|不含|排除|非)\\s*(?:${NUM}\\s*樓|一樓)`), (_, n) => add('fln', `不要${n || 1}樓`, +(n || 1)));
  take(/高樓層|高樓/, () => add('flp', '高樓層', 'high'))
    || take(/低樓層|低樓/, () => add('flp', '低樓層', 'low'))
    || take(/中樓層/, () => add('flp', '中樓層', 'mid'))
    || take(/頂樓(?!加蓋)/, () => add('flp', '頂樓', 'top'));
  take(new RegExp(`${NUM}\\s*樓?\\s*-\\s*${NUM}\\s*樓`), (_, a, b) => add('fl', `${a}–${b}樓`, +a, +b))
    || take(new RegExp(`${NUM}\\s*樓\\s*以上`), (_, a) => add('fl', `${a}樓以上`, +a, null))
    || take(new RegExp(`${NUM}\\s*樓\\s*以下`), (_, b) => add('fl', `${b}樓以下`, null, +b))
    || take(new RegExp(`(?<![\\d.])${NUM}\\s*樓(?!中樓)`), (_, n) => add('fl', `${n}樓`, +n, +n));

  // ---- 格局 ----
  take(new RegExp(`${NUM}\\s*房?\\s*-\\s*${NUM}\\s*房`), (_, a, b) => add('r', `${a}–${b}房`, +a, +b))
    || take(new RegExp(`${NUM}\\s*房\\s*以上`), (_, a) => add('r', `${a}房以上`, +a, null))
    || take(new RegExp(`${NUM}\\s*房\\s*以下`), (_, b) => add('r', `${b}房以下`, null, +b))
    || take(new RegExp(`${NUM}\\s*房(?:\\s*\\d+\\s*廳)?(?:\\s*\\d+\\s*衛)?`), (_, n) => add('r', `${n}房`, +n, +n));

  // ---- 車位 ----
  //   型式：591 欄位 cartmodel（平面式／機械式…）；其他平台看標題有沒有寫
  take(/雙車位|2車位|兩個車位|2個車位/, () => add('kw', '雙車位', '雙車位|2車位|兩車位|2個車位|雙平車'));
  take(/(?:不要|不含|排除|非)\s*(機械|平面)\s*式?\s*(?:車位)?|(機械|平面)\s*式?\s*(?:車位)?\s*(?:以外|除外|不要)/, (_, t, t2) => add('pkn', `有車位但不要${t || t2}`, t || t2));
  take(/(?:不要|不用|沒有|無|不含)\s*車位/, () => add('pk', '不要車位', 0))
    || take(/(?:有|含|附|要|帶)?\s*(坡道平面|坡道機械|平面|機械|坡道|升降|塔式)\s*式?\s*(?:車位)?/, (_, t) => add('pkt', `${t}車位`, t))
    || take(/(?:有|含|附|要|帶)?\s*車位/, () => add('pk', '有車位', 1));

  // ---- 類型 ----
  const hasTown = /透天|別墅/.test(s);
  // 透天跟別墅一起寫（「透天別墅」「透天,別墅」「透天或別墅」）＝透天（透天本來就含別墅，line-index typeOf）
  //   11/07 雅鈞「北屯 中國醫旁 透天別墅15年內」：別墅被當必須、透天變關鍵字 → 0 件
  if (/透天/.test(s) && /別墅/.test(s)) take(/透天厝?\s*[,，、/／或跟和及]?\s*別墅|別墅\s*[,，、/／或跟和及]?\s*透天厝?/, () => add('ty', '透天', '透天'));
  take(/電梯大樓|大樓/, () => add('ty', '大樓', '大樓'))
    || take(/華廈/, () => add('rt', '華廈', '華廈'))
    || take(/公寓/, () => add('ty', '公寓', '公寓'))
    || take(/別墅/, () => add('rt', '別墅', '別墅'))
    || take(/透天厝|透天/, () => add('ty', '透天', '透天'))
    || take(/套房/, () => add('r', '套房／1房', null, 1));
  if (hasTown) take(/電梯/, () => add('kw', '電梯', '電梯'));
  else take(/電梯/, () => add('ty', '有電梯（大樓／華廈）', '大樓'));

  // ---- 分數／屋主／新上架／標籤 ----
  take(new RegExp(`分數\\s*${NUM}\\s*(?:分)?\\s*以上`), (_, a) => add('sc', `分數≥${a}`, +a))
    || take(/優質|精選|好案|高分|超值好案/, () => add('sc', `優質（分數≥${GOOD}）`, GOOD));
  take(/只有屋主|純屋主|沒有仲介|無仲介|屋主獨賣/, () => add('own', '只有屋主在賣', 2))
    || take(/屋主自售|屋主|自售|自賣/, () => add('own', '有屋主在賣', 1));
  take(/這個月|本月|30天|1個月/, () => add('since', '30天內新上架', 30))
    || take(/這週|本週|這禮拜|7天|1週/, () => add('since', '7天內新上架', 7))
    || take(/新上架|新案|新的|今天|24小時|剛上架/, () => add('since', '24小時內新上架', 1));
  for (const [re, t, l] of [[/降價|有降|砍價/, '降價', '降價'], [/急售|急賣|秒殺/, '急售', '急售'], [/賠售|認賠|賠錢/, '賠售', '賠售'],
    [/低於實登|低於行情|比行情低|低於市價|便宜/, '低於實登', '低於行情']]) take(re, () => add('tag', l, t));

  // ---- 特色 ----
  take(/第?([一二三四五六七八九十]{1,3}|\d{1,2})期(?:重劃區?)?/, (_, m) => {
    const n = n2(m);
    if (n > 0 && n < 100) { add('kw', `${cn2(n)}期重劃區`, `${cn2(n)}期|(?<!\\d)${n}期`); conds.at(-1).soft = 1; }
  });
  for (const [re, l, kw] of FEATURES) take(re, () => add('kw', l, kw));

  // ---- 剩下的字 → 關鍵字（路名、社區名、特色）----
  for (const w of [...STOP].sort((a, b) => b.length - a.length)) s = s.split(w).join(' ');
  const free = [];
  for (let w of s.split(/\s+/)) {
    // 「靠近東平路」「東平路附近」「在崇德路上」→ 東平路
    w = w.replace(/^(?:靠近|鄰近|接近|附近的?|周邊的?|位於|在|近|沿著?)/, '').replace(/(?:附近|周邊|旁邊|一帶|沿線|上|旁|邊)$/, '');
    if (w.length < 2 || /^\d+$/.test(w)) continue;
    // 有說距離（開車5分鐘、2公里）但沒說「附近」→ 第一個認不得的字就是中心點（「科博館 開車5分鐘」）
    if (dist != null && !conds.some(c => c.k === 'near')) {
      setNear(w);
      if (q.scope === '主力區') { q.ds = [...districts]; q.scope = ''; q.nearAuto = true; }
      continue;
    }
    free.push(w); add('kw', `「${w}」`, w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  }
  // 沒打區域但打了路名／社區名 → 用地名表找在哪幾區（崇德路在北屯，不在主力五區）；表裡沒有就找全台中
  if (free.length && q.scope === '主力區') {
    q.needWhere = true;   // 地名表另存 line-where，Worker 看到這個才讀、再解析一次
    const hit = new Set();
    for (const w of free) for (const [k, ix] of Object.entries(where)) if (k.includes(w) || (w.length >= 3 && w.includes(k))) ix.forEach(i => hit.add(districts[i]));
    q.ds = hit.size ? [...hit].filter(Boolean) : [...districts];
    q.scope = hit.size && hit.size <= 4 ? q.ds.join('、') : '全台中';
  }
  // 加分條件：用同一套規則解析（附近／區域不算），標 soft
  for (const w of prefs) for (const c of parse(w, districts, main, where, true).conds) if (c.k !== 'near') { c.soft = 1; conds.push(c); }
  for (const c of conds) if (c.soft && !c.l.includes('加分')) c.l += '（加分）';
  // 什麼都沒打（例如「你好」只會剩關鍵字「你好」）→ 回說明
  q.none =q.scope === '主力區' && !conds.length && !q.sort && (q.mode === 'match' || (!q.sm && !/可開發|案件|全部|列出|有哪些/.test(String(text))));
  // 配對只打「配對」沒有任何條件 → 主力區幾千件沒意義，回說明
  return q;
}

// 一組點到中心點（們）的最短直線距離
function nearKm(c, pts) {
  let best = Infinity;
  for (const a of pts) for (const b of c.pts) { const d = km(a, b); if (d < best) best = d; }
  return best;
}
// 案件在地圖上的位置：社區座標；只有路名的取那條路離中心最近的一段（沒有中心就取第一段）
export function posOf(x, road, center) {
  if (x.lc) return { ll: x.lc, approx: 0 };
  if (x.rk == null) return null;
  const pts = road(x.rk) || [];
  if (!pts.length) return null;
  let best = pts[0], bd = Infinity;
  if (center) for (const a of pts) for (const b of center) { const d = km(a, b); if (d < bd) { bd = d; best = a; } }
  return { ll: best, approx: 1 };
}

function test(c, x) {
  const inR = v => v != null && (c.a == null || v >= c.a) && (c.b == null || v <= c.b);
  switch (c.k) {
    case 'ty': return x.ty === c.a;
    case 'rt': return (x.rt || '').includes(c.a);
    case 'sc': return x.sc >= c.a;
    case 'age': return inR(typeof x.ag === 'string' ? parseFloat(x.ag) : x.ag);   // 舊索引屋齡是文字「6.9年」
    case 'p': return inR(x.p);
    case 'up': return inR(x.up);
    case 'ar': return inR(x.ar);
    case 'ma': return inR(x.ma);
    case 'r': return inR(x.r);
    case 'pk': return x.pk === c.a;
    case 'pkt': return (x.pt || '').includes(c.a) || (!x.pt && new RegExp(`${c.a}.{0,2}車位`).test(x.t || ''));
    case 'pkn': return x.pk === 1 && !(x.pt || '').includes(c.a) && !new RegExp(`${c.a}.{0,2}車位`).test(x.t || '');
    case 'own': return x.own >= c.a;
    case 'since': return x.g == null && Date.now() - x.f <= c.a * 864e5;
    case 'tag': return c.a === '降價' ? x.dr > 0 || x.tg.includes('降價')
      : c.a === '急售' ? x.tg.includes('急售') || x.tg.includes('秒殺')
      : c.a === '低於實登' ? ['低於實登', '標低於行情', '同等級仍低'].some(t => x.tg.includes(t)) : x.tg.includes(c.a);
    case 'near': {
      // c.pts：中心點（地標一點、路名多點）；案件位置＝社區座標，沒有就用它那條路（c.road(rk) 回傳那條路的各段）
      if (!c.pts) return true;
      if (x.lc) return nearKm(c, [x.lc]) <= c.b;
      if (x.rk != null) { const m = c.memo || (c.memo = new Map()); if (!m.has(x.rk)) m.set(x.rk, nearKm(c, c.road(x.rk))); return m.get(x.rk) <= c.b; }
      return false;
    }
    case 'kw': return (c.re || (c.re = new RegExp(c.a, 'i'))).test(x.t || '');
    case 'fl': {
      if (!x.fl) return false;
      const [lo, hi] = x.fl;
      return c.a === c.b ? lo <= c.a && c.a <= hi : (c.a == null || lo >= c.a) && (c.b == null || lo <= c.b);
    }
    case 'flp': {
      if (!x.fl) return false;
      const [lo, hi, tot] = x.fl;
      if (c.a === 'top') return !!tot && lo === tot && hi === tot;
      if (!tot || tot < 6 || lo !== hi) return false;   // 透天整棟、矮樓不分高低樓層
      return c.a === 'high' ? lo >= tot * 2 / 3 : c.a === 'low' ? lo <= 3 : lo > 3 && lo < tot * 2 / 3;
    }
    case 'flpn': { if (!x.fl) return true; const [lo, hi, tot] = x.fl; return !(tot && lo === tot && hi === tot && tot > 1); }
    case 'fln': { if (!x.fl) return true; const [lo, hi] = x.fl; return !(lo === c.a && hi === c.a); }
  }
  return true;
}

const SORTS = { p: (a, b) => (a.p ?? 1e9) - (b.p ?? 1e9), up: (a, b) => (a.up ?? 1e9) - (b.up ?? 1e9), f: (a, b) => b.f - a.f, ar: (a, b) => (b.ar ?? 0) - (a.ar ?? 0) };
const SORT_L = { p: '總價低的先', up: '單價低的先', f: '最新上架的先', ar: '坪數大的先' };

export function filter(items, q, conds = q.conds) {
  const smOk = x => q.sm === 'inc' || (q.sm === 'only' ? x.sm : !x.sm);
  const hard = conds.filter(c => !c.soft), soft = conds.filter(c => c.soft);
  const res = items.filter(x => smOk(x) && hard.every(c => test(c, x)));
  // 加分條件：符合越多的排越前面，同分再照原本的排序
  if (soft.length) for (const x of res) x._sf = soft.reduce((n, c) => n + (test(c, x) ? 1 : 0), 0);
  return res.sort((a, b) => (soft.length ? b._sf - a._sf : 0) || (q.sort ? SORTS[q.sort](a, b) : q.mode === 'match' ? SORTS.p(a, b) : 0) || b.sc - a.sc);
}

// 查不到 → 每次拿掉一個條件，看各有幾件
export function relax(items, q) {
  return q.conds.map((c, i) => c.soft ? null : [c.l, filter(items, q, q.conds.filter((_, j) => j !== i)).length]).filter(x => x && x[1]).sort((a, b) => b[1] - a[1]).slice(0, 3);
}

export function page(res, q, off, at, items) {
  const t = new Date(Date.parse(at) + 8 * 3600e3);
  const when = `${t.getUTCMonth() + 1}/${t.getUTCDate()} ${String(t.getUTCHours()).padStart(2, '0')}:${String(t.getUTCMinutes()).padStart(2, '0')}`;
  const head = [q.mode === 'match' ? '【配對】' + q.scope : '【開發】' + q.scope, ...q.conds.map(c => c.l), ...(q.sm ? [q.sm === 'only' ? '只看同體系' : '含同體系'] : [])].join('・');
  if (!res.length) {
    const rx = items ? relax(items, q) : [];
    return `${head}\n${q.mode === 'match' ? '目前沒有符合的物件' : '目前沒有符合的可開發案件'}（資料 ${when}）` +
      (rx.length ? '\n\n放寬看看：\n' + rx.map(([l, n]) => `・拿掉「${l.replace(/[「」]/g, '')}」有 ${n} 件`).join('\n') : '') +
      (q.mode === 'match' ? '' : '\n\n幫客人找房（所有在架物件、不限分數）→ 前面加「配對」') +
      '\n\n打「說明」看可以用的條件';
  }
  const sl = res.slice(off, off + PAGE);
  const un = l => l.replace(/[「」]/g, '');
  const rl = q.relaxed ? `⚠️ 沒有完全符合的，先拿掉「${un(q.relaxed.l)}」列給你看${q.relaxed.alt.length ? `（也可以改拿掉 ${q.relaxed.alt.map(([l, n]) => `「${un(l)}」${n} 件`).join('、')}）` : ''}\n` : '';
  let msg = `${head}\n${rl}共 ${res.length} 件，第 ${off + 1}–${off + sl.length} 件（${SORT_L[q.sort] || (q.mode === 'match' ? '總價低的先' : '分數高的先')}；資料 ${when}）\n\n` + sl.map(x => x.x).join('\n');
  msg += off + PAGE < res.length ? `\n\n回「更多」看下 ${Math.min(PAGE, res.length - off - PAGE)} 件` : '\n\n（已經是最後一頁）';
  return msg.slice(0, 4900);
}

// ---------- webhook ----------
async function verify(raw, sig, secret) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, raw));
  const b64 = btoa(String.fromCharCode(...mac));
  if (!sig || sig.length !== b64.length) return false;
  let r = 0;
  for (let i = 0; i < b64.length; i++) r |= b64.charCodeAt(i) ^ sig.charCodeAt(i);
  return r === 0;
}

// texts：一則或多則（一次最多 5 則）；quick：最後一則下面附範例按鈕
async function reply(env, token, texts, quick = false) {
  const list = [].concat(texts);
  const messages = list.map((t, i) => ({
    // 半個 emoji（索引切字切壞）會讓 LINE 整則拒收 → 先修成合法字串、超過 5000 字截掉
    type: 'text', text: Array.from(t.toWellFormed()).slice(0, 4900).join(''),
    // quick：true＝範例按鈕；陣列＝自訂按鈕文字（管理者模式）
    ...(quick && i === list.length - 1 ? { quickReply: { items: Array.isArray(quick) ? quick.map(qb) : QUICK } } : {})
  }));
  const text = list.join('\n');
  const r = await fetch('https://api.line.me/v2/bot/message/reply', {
    method: 'POST', headers: { Authorization: `Bearer ${env.LINE_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ replyToken: token, messages })
  });
  // 失敗原因（token 錯、reply token 過期、字太長…）印在 wrangler tail（bash web/tail-line.sh）
  if (!r.ok) console.log(`LINE reply 失敗 ${r.status} ${(await r.text()).slice(0, 300)}（${text.length} 字）`);
}

// 案件池陣列 → 物件（欄位順序 meta.pkeys，tools/line-index.js PKEYS）
//   不逐欄複製（6000 件 × 18 欄太耗 CPU），改成包一層、欄位用 getter 直接讀陣列
const NONE = [];
let Pool = null, PoolKeys = '', PoolRef = null;
export function poolItem(a, keys, d, j) {
  // 同一次查詢 keys 是同一個陣列 → 先比參考，不要每件都 join（4800 件 × join 約 2 ms）
  if (keys !== PoolRef && PoolKeys !== keys.join()) {
    Pool = function (a, d, j) { this.a = a; this._d = d; this._j = j; this.t = ''; };
    keys.forEach((k, i) => Object.defineProperty(Pool.prototype, k, {
      get: k === 'f' ? function () { return this.a[i] * 1000; } : k === 'tg' ? function () { return this.a[i] || NONE; } : function () { return this.a[i]; }
    }));
    Object.defineProperty(Pool.prototype, 'dr', { get: () => 0 });
    PoolKeys = keys.join();
  }
  PoolRef = keys;
  return new Pool(a, d, j);
}

// 顯示文字 line-x／line-px：新格式第一行 {d, v:2}、之後一件一行 [id, 內容]（順序同 items，x._j）→ 只 parse 要顯示的行
//   整份 JSON.parse 北屯就約 2 ms，加上案件池超過免費方案 10 ms CPU，回覆送不出去（10/30「北屯 十期…有視野」沒回）
//   舊格式（{d, x:{id: 內容}}，一整行）照樣讀，索引還沒重建前不會壞
export function rowsOf(raw) {
  if (!raw) return null;
  const nl = raw.indexOf('\n');
  if (nl < 0) { const o = JSON.parse(raw); return { d: o.d, get: x => o.x?.[x.id] }; }
  const head = JSON.parse(raw.slice(0, nl)), lines = raw.slice(nl + 1).split('\n');
  return { d: head.d, get: x => { const r = x._j != null && lines[x._j] ? JSON.parse(lines[x._j]) : null; return r && r[0] === x.id ? r[1] : undefined; } };
}

// 配對模式每件一行（案件池沒有預先排好的文字）：總價先，客人最在意
// 索引裡 591 網址壓成「591:」開頭（tools/line-index.js）
const url591 = u => String(u || '').replace(/^591:/, 'https://sale.591.com.tw/home/house/detail/2/');
export function matchLine(x) {
  const url = url591(x.u);
  const bits = [x.ar != null ? `${x.ar}坪` : '', x.fs, x.ly, x.ag != null ? `屋齡${x.ag}年` : '', x.pt ? `🚗${x.pt.replace(/式$/, '')}車位` : x.pk ? '🚗含車位' : ''].filter(Boolean);
  return `${x.sm ? '🔒同體系 ' : ''}・${x.p ?? '—'}萬｜${x._d} ${x.n || ''}\n  ${bits.join(' ')}${x.own === 2 ? '・只有屋主在賣' : x.own ? '・有屋主在賣' : ''}\n  ${url}`;
}

// ---------- 朋友自助開通＋使用紀錄（11/07：開兩位朋友直接用，看他們怎麼問來優化） ----------
//   名單＝秘密值 LINE_ALLOW（管理者＝第一個）＋ D1 blobs `lm-members`（管理者核准的，[{id,name,at,push}]）
//   核准制（用戶 11/07：比邀請碼安全）：名單外的人加好友／傳訊息 → 進待核准 `lm-pending`（LINE 名稱＋第一句話）
//   → 管理者在 LINE 打「待核准」看清單、「核准 1」開通（也可「核准 U…」直接貼 userId）；不用再改秘密值、不花推播額度
//   每次查詢記一筆 `lg-<時間>-<亂碼>`（90 天）：誰、問什麼、幾件／看不懂／找不到地點；「回報 …」記成意見
//   看紀錄：bash tools/line-usage.sh [天數]
const MEM = 'lm-members', PEND = 'lm-pending', LOG_DAYS = 90;
export const envIds = env => String(env.LINE_ALLOW || '').split(',').map(s => s.trim()).filter(Boolean);
export const getMembers = async S => (await S.get(MEM, 'json')) || [];
// 推播對象：LINE_TO（沒設＝LINE_ALLOW＝佑昇、玟靜）
//   11/07 晚用戶：朋友不收推播（額度留給玟靜），要開發自己查；lm-members 的 push 不再看
export async function pushIds(env) {
  return [...new Set(String(env.LINE_TO || env.LINE_ALLOW || '').split(',').map(s => s.trim()).filter(Boolean))];
}
// 朋友（核准名單、不在 LINE_ALLOW）查開發時的保護（11/07 晚用戶：工具不要變成幫別人搶案）
//   ・開發進度有人在跟（dev_status 不是「放棄」）的案子不列
//   ・剛出現的屋主自售件 2 天、85 分以上特急件 1 天內不列（推播先給佑昇、玟靜）
//   配對（幫客人找房）不擋
export const GUARD = { own: 2, urgent: 1, score: 85 };
export async function friendGuard(env, uid) {
  if (envIds(env).includes(uid)) return null;
  let hide = new Set();
  try { hide = new Set((await env.DB.prepare(`SELECT item_id FROM dev_status WHERE status != '放棄'`).all()).results.map(r => r.item_id)); }
  catch (e) { console.log(`讀開發進度失敗：${e.message}`); }
  return { hide, now: Date.now() };
}
export function guardOk(g, x) {
  if (!g) return true;
  if (g.hide.has(x.id)) return false;
  const age = g.now - (x.f || 0);
  if (x.own >= 1 && age < GUARD.own * 864e5) return false;
  if (x.sc >= GUARD.score && age < GUARD.urgent * 864e5) return false;
  return true;
}
async function profileName(env, uid) {
  try {
    const r = await fetch(`https://api.line.me/v2/bot/profile/${uid}`, { headers: { Authorization: `Bearer ${env.LINE_TOKEN}` } });
    return r.ok ? (await r.json()).displayName || '' : '';
  } catch { return ''; }
}
async function logUse(S, rec) {
  const k = `lg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  try { await S.put(k, JSON.stringify({ at: new Date().toISOString(), ...rec }), { expirationTtl: LOG_DAYS * 86400 }); }
  catch (e) { console.log(`使用紀錄寫入失敗：${e.message}`); }
}
// 回覆內容 → 結果分類（不改 answerFor，從字面判斷）
export function outcome(out) {
  let m;
  if (out === HELP) return 'help';
  if (out === WELCOME) return 'welcome';
  if (out.startsWith('看不懂')) return 'x';
  if (out.startsWith('找不到「')) return 'geo';
  if ((m = out.match(/\n共 (\d+) 件/))) return Number(m[1]);
  if (/目前沒有符合/.test(out)) return 0;
  return 'other';
}
const twNow = () => new Date(Date.now() + 8 * 3600e3).toISOString();
const PEND_MAX = 30;   // 待核准最多留 30 人（陌生人亂加不會無限長）

// 名單外的人傳訊息／加好友 → 記進待核准（同一人只記一次，更新最後一句）
async function addPending(env, S, uid, text) {
  const ps = (await S.get(PEND, 'json')) || [];
  const p = ps.find(x => x.id === uid);
  if (p) { if (text) p.t = text.slice(0, 60); p.last = twNow(); }
  else ps.push({ id: uid, name: await profileName(env, uid), t: (text || '（加好友）').slice(0, 60), at: twNow() });
  await S.put(PEND, JSON.stringify(ps.slice(-PEND_MAX)), { expirationTtl: 30 * 86400 });
  return !p;
}

async function pushAdmin(env, to, text, btns = []) {
  try {
    const r = await fetch('https://api.line.me/v2/bot/message/push', {
      method: 'POST', headers: { Authorization: `Bearer ${env.LINE_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ to, messages: [{ type: 'text', text: text.toWellFormed(), ...(btns.length ? { quickReply: { items: btns.map(qb) } } : {}) }] })
    });
    if (!r.ok) console.log(`通知管理者失敗 ${r.status} ${(await r.text()).slice(0, 200)}`);
  } catch (e) { console.log(`通知管理者失敗 ${e.message}`); }
}
const qb = t => ({ type: 'action', action: { type: 'message', label: t.slice(0, 20), text: t } });
const ADMIN_BTNS = ['待核准', '成員', '問題', '使用量', '說明'];

// 朋友用起來的問題（看不懂、找不到地點、0 件、回報），最近 N 天；配對模式 0 件另外算（配對本來就常 0 件）
async function problems(env, S, days = 7) {
  const { logs } = await usage(env, days);
  const ids = envIds(env);
  const fr = logs.filter(x => x.u !== '管理者');
  const bad = fr.filter(x => x.r === 'fb' || x.r === 'x' || x.r === 'geo' || x.r === 'other' || x.r === 'ai-x' || (x.r === 0 && !/^(配對|客戶|買方)/.test(x.t)));
  const L = { fb: '📝回報', x: '❓看不懂', geo: '📍找不到地點', other: '⚠️其他', 'ai-x': '🤖AI答不了', 0: '🈳0件' };
  if (!fr.length) return `最近 ${days} 天朋友還沒有查詢`;
  const m0 = fr.filter(x => x.r === 0 && /^(配對|客戶|買方)/.test(x.t)).length;
  return `最近 ${days} 天朋友查了 ${fr.filter(x => typeof x.r === 'number').length} 次，有問題 ${bad.length} 次${m0 ? `（配對 0 件另有 ${m0} 次）` : ''}\n\n`
    + (bad.slice(-15).map(x => `${x.at.slice(5, 10)} ${x.u}｜${L[x.r] || x.r}｜「${x.t.slice(0, 40)}」${x.why ? `（${x.why.slice(0, 30)}）` : ''}${x.last ? `（前一句：${x.last.slice(0, 20)}）` : ''}`).join('\n') || '沒有問題 👍')
    + '\n\n完整紀錄：bash tools/line-usage.sh';
}

const ADMIN_HELP = `🛠 管理者模式（只有你的對話有）：
・待核准：看誰申請（LINE 名稱＋他傳的第一句話）；有人申請會主動推給你，點按鈕就核准
・核准 1／核准 1 2／核准 全部（也可以「核准 U…」直接貼 userId）
・拒絕 1：從待核准拿掉
・成員：看核准過的朋友、誰收推播
・移除 1：取消某位朋友的權限
・問題：朋友最近 7 天查不到／看不懂／找不到地點／回報的句子（「問題 30」看 30 天）；朋友打「回報」會主動推給你
・使用量：每個人最近 7 天查幾次
・學到的：AI 學會的說法（之後同一句直接照著查）；改錯的「忘記 3」
・朋友問到系統答不了的，會回他「已回報 佑昇處理」；不另外推播（省額度），你下次查詢時回覆最後會提醒「有 N 個答不了」，打「問題」看`;

// 管理者指令（只有 LINE_ALLOW 第一位）
async function adminCmd(env, S, t) {
  let m;
  if (/^(管理|管理指令|管理者|管理員|admin)$/i.test(t)) return { t: ADMIN_HELP, b: ADMIN_BTNS };
  if ((m = t.match(/^(?:問題|狀況|回報清單)\s*(\d{1,2})?$/))) { await S.put(UNSEEN, '0'); return { t: await problems(env, S, Number(m[1] || 7)), b: ADMIN_BTNS }; }
  if (/^(使用量|用量|統計)$/.test(t)) {
    const { logs } = await usage(env, 7);
    const by = {};
    for (const x of logs) if (typeof x.r === 'number') by[x.u] = (by[x.u] || 0) + 1;
    return { t: '最近 7 天查詢次數：\n' + (Object.entries(by).sort((a, b) => b[1] - a[1]).map(([u, n]) => `・${u}：${n} 次`).join('\n') || '（還沒有）'), b: ADMIN_BTNS };
  }
  if (/^(待核准|申請|待審|待開通)$/.test(t)) {
    const ps = (await S.get(PEND, 'json')) || [];
    if (!ps.length) return '目前沒有人申請\n（朋友加好友後傳任何一句話，就會出現在這裡）';
    return '待核准：\n' + ps.map((x, i) => `${i + 1}. ${x.name || '（查不到名稱）'}　${x.at.slice(5, 16).replace('T', ' ')}\n　說：「${x.t}」　ID …${x.id.slice(-6)}`).join('\n')
      + '\n\n「核准 1」開通，「拒絕 1」拿掉';
  }
  if ((m = t.match(/^(核准|同意|開通|拒絕|駁回)\s*(.+)$/))) {
    const ok = /^(核准|同意|開通)$/.test(m[1]);
    const ps = (await S.get(PEND, 'json')) || [], ms = await getMembers(S);
    const arg = m[2].trim();
    let pick;
    if (/^全部$/.test(arg)) pick = ps.slice();
    else if (/^U[0-9a-f]{32}$/i.test(arg)) pick = [ps.find(x => x.id === arg) || { id: arg, name: '' }];
    else {
      const ns = arg.split(/[\s,，、]+/).map(Number);
      if (ns.some(n => !Number.isInteger(n) || !ps[n - 1])) return '號碼不對，先打「待核准」看清單';
      pick = [...new Set(ns)].map(n => ps[n - 1]);
    }
    if (!pick.length) return '目前沒有人申請';
    const rest = ps.filter(x => !pick.some(p => p.id === x.id));
    if (ok) for (const p of pick) {
      if (envIds(env).includes(p.id) || ms.some(x => x.id === p.id)) continue;
      ms.push({ id: p.id, name: p.name || await profileName(env, p.id), at: twNow(), push: false });
    }
    await Promise.all([ok ? S.put(MEM, JSON.stringify(ms)) : null, S.put(PEND, JSON.stringify(rest), { expirationTtl: 30 * 86400 })]);
    const who = pick.map(p => p.name || `…${p.id.slice(-6)}`).join('、');
    if (ok) for (const p of pick) await logUse(S, { u: p.id, n: p.name, t: '（核准開通）', r: 'join' });
    return ok ? `✅ 已開通：${who}\n他下次傳訊息就能直接查（不會主動通知他，可以跟他說一聲）` : `已拒絕：${who}`;
  }
  // AI 學到的說法（web/src/ai.mjs learn）：看清單、改錯的忘掉
  if (/^(學到的|學習|學到什麼)$/.test(t)) {
    const list = (await S.get('learn-list', 'json')) || [];
    if (!list.length) return '還沒學到新說法（AI 改寫成功一次就會記下來）';
    return 'AI 學到的說法（最近 30 組，同一句之後直接照這樣查）：\n' + list.map(([a, b], i) => `${i + 1}. 「${a.slice(0, 30)}」→「${b}」`).join('\n') + '\n\n改錯的打「忘記 3」';
  }
  if ((m = t.match(/^忘記\s*(\d{1,2})$/))) {
    const list = (await S.get('learn-list', 'json')) || [], i = Number(m[1]) - 1;
    if (!list[i]) return '沒有這個號碼，打「學到的」看清單';
    const [[a]] = list.splice(i, 1);
    await Promise.all([S.put('learn-list', JSON.stringify(list), { expirationTtl: 90 * 86400 }), S.put(`learn-${a.slice(0, 80)}`, '{}', { expirationTtl: 60 })]);
    return `已忘記「${a.slice(0, 40)}」`;
  }
  if (/^(成員|名單|使用者)$/.test(t)) {
    const ms = await getMembers(S);
    if (!ms.length) return '還沒有核准過的朋友（打「待核准」看申請）';
    // 腳本直接加進來的沒有名稱 → 補查一次
    if (ms.some(x => !x.name)) { for (const x of ms) if (!x.name) x.name = await profileName(env, x.id); await S.put(MEM, JSON.stringify(ms)); }
    return '核准過的朋友：\n' + ms.map((x, i) => `${i + 1}. ${x.name || '（沒名字）'}　${x.at.slice(5, 10)} 開通${x.push ? '・收推播' : ''}`).join('\n')
      + '\n\n取消權限：「移除 2」（照上面的號碼）';
  }
  if ((m = t.match(/^(?:移除|刪除)\s*(\d{1,2})$/))) {
    const ms = await getMembers(S), i = Number(m[1]) - 1;
    if (!ms[i]) return '沒有這個號碼，打「成員」看名單';
    const [x] = ms.splice(i, 1);
    await S.put(MEM, JSON.stringify(ms));
    return `已移除 ${x.name || x.id.slice(0, 6)}（他之後傳訊息會回到待核准）`;
  }
  return null;
}

// 使用紀錄（bash tools/line-usage.sh）：最近 N 天，名字對照名單
export async function usage(env, days = 7) {
  const since = Math.floor(Date.now() / 1000) + LOG_DAYS * 86400 - days * 86400;
  const rs = (await env.DB.prepare("SELECT v FROM blobs WHERE k LIKE 'lg-%' AND exp >= ? ORDER BY k").bind(since).all()).results;
  const S = store(env), ms = await getMembers(S), ids = envIds(env);
  const names = Object.fromEntries(ms.map(x => [x.id, x.name]));
  // 直接寫在 LINE_ALLOW 的人（不是核准進來的）沒存名字 → 查 LINE 名稱（11/07 用戶：「名單2是玟靜嗎」）
  for (const id of ids.slice(1)) if (!names[id]) names[id] = await profileName(env, id).catch(() => '');
  const who = id => names[id] || (ids.indexOf(id) === 0 ? '管理者' : ids.includes(id) ? `名單${ids.indexOf(id) + 1}` : id.slice(0, 6));
  return { days, members: ms.map(x => ({ name: x.name, at: x.at, push: x.push })), learned: (await S.get('learn-list', 'json')) || [], logs: rs.map(r => { const j = JSON.parse(r.v); return { ...j, u: who(j.u) }; }) };
}

const answer = (env, uid, text) => answerFor(store(env), uid, text);
// S＝get/put 介面（正式是 KV＋D1；tools/line-ask.mjs 本機模擬用）
export async function answerFor(S, uid, text) {
  const t = text.trim();
  if (/^(說明|help|\?|？|怎麼用|指令|用法|全部條件)$/i.test(t)) return HELP;
  if (/^(你好|您好|嗨|hi|hello|哈囉|開始|教學|使用說明|範例|例子)[!！。]?$/i.test(t)) return WELCOME;
  const meta = await S.get('line-meta', 'json');
  if (!meta) return '還沒有資料，等下一次排程更新後再試';
  // 「更多」：重新解析上一次的查詢文字，從下一頁開始（資料更新過也照新的排）
  const stKey = `lq-${uid}`;
  let src = t, off = 0;
  if (/^(更多|下一頁|more|下頁|繼續)$/i.test(t)) {
    const st = await S.get(stKey, 'json');
    if (!st) return '沒有上一次的查詢，直接打條件，例如「東區優質透天」';
    src = st.text; off = st.off + PAGE;
  }
  let q = parse(src, meta.districts, meta.main, meta.where || {});
  if (q.needWhere && !meta.where) { const w = await S.get('line-where', 'json'); if (w) q = parse(src, meta.districts, meta.main, w); }
  // 問用法的問句（不像查詢：沒指定區域、沒有任何條件，只剩看不懂的字）→ 直接回對應的規則（11/07：有問題線上就解決）
  if ((q.scope === '主力區' || q.scope === '全台中') && q.conds.every(c => c.k === 'kw')) {
    const a = answerQuestion(src); if (a) return a;
    // 問句又一個條件都沒認出來（「契稅怎麼算」「可以查台北的嗎」）→ 不讀資料直接回看不懂，交給 AI
    //   11/07 模擬：這種句子會拿看不懂的字比對全台中 29 區，CPU 超過免費方案，連續問幾句 Worker 就被擋（LINE 完全沒回）
    if (q.conds.length && /嗎|呢|如何|怎麼|為什麼|什麼|多少|哪裡|可以|能不能|？|\?/.test(src))
      return `看不懂「${q.conds.map(c => c.l.replace(/[「」]/g, '')).join(' ')}」\n\n` + SHORT_HELP;
  }
  if (q.none) return HELP;
  // 案件只有路名時的位置：路名座標表（tools/roads.js → line-index 的 line-roads），附近查詢或畫地圖時才讀
  let R = null;
  const roadsOf = async () => R || (R = (await S.get('line-roads', 'json')) || { keys: [], pts: [] });
  const near = q.conds.find(c => c.k === 'near');
  if (near) {
    const rd = await roadsOf();
    near.road = i => rd.pts[i];
    // 先用全名（「太平運動場」），找不到再用拆掉區名的（「運動場」，挑離那區最近的）
    near.pts = (near.g && await locate(S, near.g, rd, q.nearAuto ? null : q.ds, meta.districts, meta.box))
      || await locate(S, near.a, rd, q.nearAuto ? null : q.ds, meta.districts, meta.box);
    if (!near.pts) return `找不到「${near.g || near.a}」在哪裡，換個說法試試（例如加上區名、寫全名：「太平東平國小」「北屯好事多」）`;
    if (q.nearAuto) {
      // 只讀範圍碰得到的區（各區案件位置外框，tools/line-index.js meta.box）
      const pad = near.b / 100 + 0.005;
      q.ds = meta.districts.filter((d, i) => { const b = meta.box?.[i];
        return b && near.pts.some(([la, ln]) => la >= b[0] - pad && la <= b[2] + pad && ln >= b[1] - pad && ln <= b[3] + pad); });
      q.scope = q.ds.length <= 4 ? q.ds.join('、') : `${q.ds.length}區`;
    }
  }
  const pre = q.mode === 'match' ? 'line-p' : 'line-';
  const parts = await Promise.all(q.ds.map(d => S.get(`${pre}${meta.districts.indexOf(d)}`, 'json')));
  // 配對模式：關鍵字欄位（路名、社區、特色）另存，條件有用到才讀
  const needT = q.mode === 'match' && q.conds.some(c => c.k === 'kw' || c.k === 'pkt' || c.k === 'pkn');
  const tks = needT ? await Promise.all(q.ds.map(d => S.get(`line-pt${meta.districts.indexOf(d)}`, 'json'))) : [];
  const items = parts.flatMap((p, i) => !p || p.d !== q.ds[i] ? [] : q.mode === 'match'
    ? p.items.map((a, j) => { const o = poolItem(a, meta.pkeys, p.d, j); if (needT) o.t = tks[i]?.t[j] || ''; return o; })
    : p.items.map((x, j) => (x._d = p.d, x._j = j, x)).filter(x => guardOk(S.guard, x)));
  let res = filter(items, q);
  // 查不到 → 自動拿掉擋最多的那個條件，直接列出來並註明（11/07 用戶：有問題能線上解決，不用等回報）
  //   只剩看不懂的字（全部 kw）不放寬，走下面「看不懂」；全台中只剩一個條件也不放寬（會變成列全台中）
  if (!res.length && q.conds.some(c => c.k !== 'kw')) {
    const rx = relax(items, q), drop = rx.length && q.conds.find(c => !c.soft && c.l === rx[0][0]);
    if (drop && (q.conds.length > 1 || q.scope !== '全台中')) {
      q.relaxed = { l: drop.l, alt: rx.slice(1) };
      q.conds = q.conds.filter(c => c !== drop);
      res = filter(items, q);
    }
  }
  // 附近：每件算距離；沒指定排序就近的先
  let noLoc = 0;
  if (near) {
    for (const x of res) x._km = Math.round(nearKm(near, x.lc ? [x.lc] : near.road(x.rk)) * 10) / 10;
    if (!q.sort) res.sort((a, b) => a._km - b._km);
    // 其他條件都符合、但沒有位置資料（地址只有區名）的有幾件
    noLoc = filter(items, q, q.conds.filter(c => c !== near)).filter(x => !x.lc && x.rk == null).length;
  }
  const sl = res.slice(off, off + PAGE);
  // 顯示文字：這一頁＋地圖（最多 MAP_MAX 件）用到的區才讀
  const mapItems = off ? [] : res.slice(0, MAP_MAX);
  const show = [...new Set([...sl, ...mapItems])];
  const need = [...new Set(show.map(x => x._d))];
  const tx = await Promise.all(need.map(d => S.get(`${q.mode === 'match' ? 'line-px' : 'line-x'}${meta.districts.indexOf(d)}`, 'text')));
  const byD = Object.fromEntries(tx.map(rowsOf).filter(Boolean).map(t => [t.d, t]));
  for (const x of show) {
    if (q.mode === 'match') [x.n, x.fs, x.ly, x.u, x.ua] = byD[x._d]?.get(x) || [];
    else x.x = x.x || byD[x._d]?.get(x) || `・${x.sc}分｜${x._d} ${x.p}萬`;
  }
  // 傳出前測連結（這一頁）：同一案多個平台時傳打得開的那個；全部失效照樣列，改附網站案件頁
  await Promise.all(sl.map(async x => {
    const cur = q.mode === 'match' ? url591(x.u) : (String(x.x).match(/https?:\/\/\S+/) || [])[0];
    if (!cur) return;
    const us = [cur, ...(x.ua || []).map(url591)];
    let got = await pickAlive(us);
    if (got === null) {
      // 全部打不開：存一份案件快照，給不用登入的 /c/<token>
      const t = (q.mode === 'match' ? matchLine({ ...x, u: '' }) : x.x).split('\n').filter(l => !/https?:\/\//.test(l)).join('\n').trim();
      const tok = caseToken();
      await S.put(`case-${tok}`, JSON.stringify({ t, us, q: x.n || '', at: meta.at }), { expirationTtl: CASE_TTL });
      got = deadNote(SITE, tok);
    }
    if (q.mode === 'match') x.u = got; else x.x = x.x.replace(cur, got);
  }));
  for (const x of show) {
    if (q.mode === 'match') x.x = matchLine(x);
    if (x._km != null) x.x = x.x.replace('\n', ` 📍${x._km}公里\n`);
  }
  // 地圖：案件標在地圖上（社區座標；只有路名的標在那條路離中心最近的一段）
  let mapUrl = '';
  if (mapItems.length) {
    const rd = mapItems.some(x => !x.lc && x.rk != null) ? await roadsOf() : null;
    const pts = [];
    for (const x of mapItems) {
      const pos = posOf(x, i => rd?.pts[i], near?.pts);
      if (!pos) continue;
      const lines = x.x.split('\n');
      const url = (x.x.match(/https?:\/\/\S+/) || [])[0] || '';
      pts.push([pos.ll[0], pos.ll[1], pos.approx, lines.filter(l => !/^\s*https?:/.test(l)).join('\n').slice(0, 300), x.p ?? null, url,
        x.sm ? 'sm' : x.own === 2 ? 'own' : x.sc >= GOOD ? 'good' : '']);
    }
    if (pts.length) {
      const tok = [...crypto.getRandomValues(new Uint8Array(12))].map(b => b.toString(16).padStart(2, '0')).join('');
      const head = [q.mode === 'match' ? '配對' : '開發', q.scope, ...q.conds.map(c => c.l)].filter(Boolean).join('・');
      await S.put(`map-${tok}`, JSON.stringify({ t: head, at: meta.at, n: res.length, c: near?.pts?.slice(0, 40) || null, r: near?.b || null, items: pts }),
        { expirationTtl: 14 * 86400 });
      mapUrl = `\n🗺 地圖（${pts.length} 件${res.length > pts.length ? `，共 ${res.length} 件` : ''}）：${SITE}/m/${tok}`;
    }
  }
  // 只有認不得的字、又什麼都沒對到（例如「你好」）→ 回說明
  if (!res.length && q.scope === '全台中' && q.conds.every(c => c.k === 'kw'))
    return `看不懂「${q.conds.map(c => c.l.replace(/[「」]/g, '')).join(' ')}」\n\n` + SHORT_HELP;
  if (off && off >= res.length) return '已經是最後一頁了';
  await S.put(stKey, JSON.stringify({ text: src, off }), { expirationTtl: 3600 });
  // 11/07：不再附網站首頁（要登入，朋友點了打不開）；地圖跟物件連結都免登入
  return page(res, q, off, meta.at, items) + (noLoc ? `\n（另有 ${noLoc} 件地址只寫到區，算不出距離）` : '') + mapUrl;
}

// 中心點：①路名座標表裡的路（整條路的各段）②快取 ③即時定位（內政部／OpenStreetMap：學校、賣場、地標）
async function locate(S, w, rd, ds, districts, box) {
  const pts = [];
  rd.keys.forEach((k, i) => {
    const [d, r] = k.split('|');
    const isRoad = w === r || (w.startsWith(r) && /^[一二三四五六七八九十\d]+段$/.test(w.slice(r.length)));
    if (isRoad && (!ds || ds.includes(d))) pts.push(...rd.pts[i]);
  });
  if (pts.length) return pts;
  const ck = `geo-${w.slice(0, 40)}`;
  const hit = await S.get(ck, 'json');
  if (hit) return hit.length ? hit : null;
  // 有指定區（「北屯好事多」）→ 挑離那區最近的那家
  const b = ds && ds.length <= 3 && box ? box[districts.indexOf(ds[0])] : null;
  const g = await findPlace(w, b ? [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2] : null);
  const out = g ? [g] : [];
  await S.put(ck, JSON.stringify(out), { expirationTtl: (out.length ? 30 : 1) * 86400 });
  return out.length ? out : null;
}

// 主動推播使用說明（push 算每月額度：每人 1 則）；n＝推給名單前幾個人（預設只推第一個＝管理者），null＝全部
//   n＝'broadcast'：群發給所有好友（不在查詢名單的也收得到），每個好友算 1 則
export async function pushWelcome(env, n = 1) {
  if (n === 'broadcast') {
    const r = await fetch('https://api.line.me/v2/bot/message/broadcast', {
      method: 'POST', headers: { Authorization: `Bearer ${env.LINE_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ type: 'text', text: WELCOME, quickReply: { items: QUICK } }] })
    });
    return r.ok ? { ok: true, sent: 'broadcast' } : { ok: false, errors: [`${r.status} ${(await r.text()).slice(0, 200)}`] };
  }
  // n＝'friends'：只推核准的朋友（lm-members）
  const mem = (await getMembers(store(env))).map(x => x.id);
  const ids = n === 'friends' ? mem : [...new Set([...envIds(env), ...mem])].slice(0, n ?? undefined);
  if (!ids.length) return { ok: false, error: '查詢名單 LINE_ALLOW 是空的' };
  const out = [];
  for (const to of ids) {
    const r = await fetch('https://api.line.me/v2/bot/message/push', {
      method: 'POST', headers: { Authorization: `Bearer ${env.LINE_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ to, messages: [{ type: 'text', text: WELCOME, quickReply: { items: QUICK } }] })
    });
    out.push(r.ok ? 'ok' : `${r.status} ${(await r.text()).slice(0, 200)}`);
  }
  return { ok: out.every(x => x === 'ok'), sent: out.filter(x => x === 'ok').length, errors: out.filter(x => x !== 'ok') };
}

// 帳號狀態：本月額度／已用、好友數（LINE 統計隔天才更新）、查詢名單上每個人的 LINE 名稱（bash tools/line-status.sh）
//   好友完整名單 LINE 只開放給認證帳號，一般帳號只能查「已知 ID」的名稱
export async function lineStatus(env) {
  const H = { Authorization: `Bearer ${env.LINE_TOKEN}` };
  const get = async u => { const r = await fetch(`https://api.line.me${u}`, { headers: H }); return r.ok ? r.json() : { error: r.status }; };
  const tw = new Date(Date.now() + 8 * 3600e3 - 864e5);   // 昨天（台灣日期）
  const ymd = `${tw.getUTCFullYear()}${String(tw.getUTCMonth() + 1).padStart(2, '0')}${String(tw.getUTCDate()).padStart(2, '0')}`;
  const S = store(env), mem = await getMembers(S);
  const ids = [...new Set([...envIds(env), ...mem.map(x => x.id)])];
  // 推播對象跟 pushq.mjs 一樣
  const pushTo = new Set(await pushIds(env));
  const pend = (await S.get(PEND, 'json')) || [];
  const [quota, used, fol, bot, ...profiles] = await Promise.all([get('/v2/bot/message/quota'), get('/v2/bot/message/quota/consumption'),
    get(`/v2/bot/insight/followers?date=${ymd}`), get('/v2/bot/info'), ...ids.map(id => get(`/v2/bot/profile/${id}`))]);
  return {
    bot: bot.displayName, quota: quota.type === 'limited' ? quota.value : quota.type, used: used.totalUsage,
    followers: fol.status === 'ready' ? { date: ymd, friends: fol.followers, targeted: fol.targetedReaches, blocks: fol.blocks } : fol,
    allow: ids.map((id, i) => ({ id: id.slice(0, 5) + '…' + id.slice(-4), name: profiles[i].displayName || `（查不到：${profiles[i].error}，可能沒加好友）`, push: pushTo.has(id), via: envIds(env).includes(id) ? 'secret' : '核准' })),
    pending: pend.map(x => ({ name: x.name, t: x.t, at: x.at }))
  };
}

// 管理者專屬選單（LINE rich menu 只綁在管理者自己的對話，朋友看不到）：底下一排按鈕 待核准／問題／成員／管理
//   bash tools/admin-menu.sh（本機畫好圖 → POST /api/ingest/admin-menu → 這裡建選單、傳圖、綁給 LINE_ALLOW 第一位）
export async function adminMenu(env, png) {
  const to = envIds(env)[0];
  if (!to) return { ok: false, error: 'LINE_ALLOW 是空的' };
  const H = { Authorization: `Bearer ${env.LINE_TOKEN}` };
  const labels = ['待核准', '問題', '成員', '管理'], W = 2500, Hh = 843, w = W / labels.length;
  const r1 = await fetch('https://api.line.me/v2/bot/richmenu', {
    method: 'POST', headers: { ...H, 'Content-Type': 'application/json' },
    body: JSON.stringify({ size: { width: W, height: Hh }, selected: true, name: '案件雷達管理者', chatBarText: '🛠 管理',
      areas: labels.map((t, i) => ({ bounds: { x: Math.round(i * w), y: 0, width: Math.round(w), height: Hh }, action: { type: 'message', text: t } })) })
  });
  if (!r1.ok) return { ok: false, step: '建選單', error: `${r1.status} ${(await r1.text()).slice(0, 200)}` };
  const { richMenuId } = await r1.json();
  const r2 = await fetch(`https://api-data.line.me/v2/bot/richmenu/${richMenuId}/content`, { method: 'POST', headers: { ...H, 'Content-Type': 'image/png' }, body: png });
  if (!r2.ok) return { ok: false, step: '傳圖', error: `${r2.status} ${(await r2.text()).slice(0, 200)}` };
  const r3 = await fetch(`https://api.line.me/v2/bot/user/${to}/richmenu/${richMenuId}`, { method: 'POST', headers: H });
  if (!r3.ok) return { ok: false, step: '綁定', error: `${r3.status} ${(await r3.text()).slice(0, 200)}` };
  // 舊的管理選單刪掉（同名、不是這次的）
  const list = await fetch('https://api.line.me/v2/bot/richmenu/list', { headers: H }).then(r => r.json()).catch(() => ({ richmenus: [] }));
  for (const m of list.richmenus || []) if (m.name === '案件雷達管理者' && m.richMenuId !== richMenuId)
    await fetch(`https://api.line.me/v2/bot/richmenu/${m.richMenuId}`, { method: 'DELETE', headers: H });
  return { ok: true, richMenuId };
}

export async function webhook(req, env, ctx) {
  const raw = await req.arrayBuffer();
  if (!env.LINE_SECRET || !(await verify(raw, req.headers.get('x-line-signature'), env.LINE_SECRET)))
    return new Response('bad signature', { status: 401 });
  const ev = JSON.parse(new TextDecoder().decode(raw)).events || [];
  // 先回 LINE 200、查詢放背景跑（reply token 有效約 1 分鐘）
  //   10/30：有結果的查詢要測各平台連結，整段約 2 秒，LINE 先斷線 → Worker 被取消（outcome canceled）、回覆送不出去（已讀不回）
  const job = Promise.all([handle(env, ev).catch(e => console.log(`LINE 查詢失敗：${e.stack || e.message}`)),
    // 朋友的對話選單（使用規則）版本變了就自己重裝
    ensureFriendMenu(env, store(env)).then(r => (r.friends?.richMenuId || r.admin?.richMenuId) && console.log('[選單] 已更新', JSON.stringify(r)),e => console.log(`[選單] 失敗 ${e.message}`))]);
  if (ctx?.waitUntil) { ctx.waitUntil(job); return new Response('ok'); }
  await job;
  return new Response('ok');
}

async function handle(env, ev) {
  const S = store(env);
  const ids = envIds(env);
  let mem = null;
  for (const e of ev) {
    if (!e.replyToken) continue;
    const uid = e.source?.userId || '';
    mem = mem || await getMembers(S);
    const me = mem.find(x => x.id === uid);
    if (!ids.includes(uid) && !me) {
      // 還沒開權限：記進待核准，管理者在 LINE 打「待核准」→「核准 1」（也可照舊加進 LINE_ALLOW）
      if (e.type !== 'follow' && e.type !== 'message') continue;
      const text = e.type === 'message' && e.message?.type === 'text' ? e.message.text.trim() : '';
      const first = await addPending(env, S, uid, text);
      // 新申請 → 推給管理者（附「核准／拒絕」按鈕，點了就是在管理者自己的對話打指令；每位申請者只推一次＝1 則額度）
      if (first && ids[0]) {
        const ps = (await S.get(PEND, 'json')) || [], i = ps.findIndex(x => x.id === uid) + 1, p = ps[i - 1];
        await pushAdmin(env, ids[0], `🙋 有人申請用案件雷達\n${p?.name || '（查不到名稱）'}：「${p?.t || ''}」\nID 末 6 碼 ${uid.slice(-6)}`,
          [`核准 ${i}`, `拒絕 ${i}`, '待核准']);
      }
      const id = `🔑 已送出使用申請，管理者核准後就能直接查\n（核准後再傳一次訊息試試；你的 ID 末 6 碼：${uid.slice(-6)}）`;
      if (e.type === 'follow') await reply(env, e.replyToken, [WELCOME.replace(/\n下面的按鈕.*$/, ''), id]);
      else await reply(env, e.replyToken, first ? id : '還在等管理者核准，核准後再傳一次訊息就能用');
      continue;
    }
    if (e.type === 'follow') { await reply(env, e.replyToken, WELCOME, true); continue; }
    if (e.type !== 'message' || e.message?.type !== 'text') continue;
    const t = e.message.text.trim();
    const name = me?.name || (ids.indexOf(uid) === 0 ? '管理者' : '');
    // 管理者：邀請碼／成員／移除
    if (uid === ids[0]) {
      const a = await adminCmd(env, S, t);
      if (a) { a.t ? await reply(env, e.replyToken, a.t, a.b) : await reply(env, e.replyToken, a, ['待核准', '成員', '問題', '管理']); continue; }
    }
    // 意見回報（連同上一次問的句子一起記）
    let m;
    if ((m = t.match(/^(?:回報|建議|意見|反應|bug)[\s:：]*([\s\S]+)$/i))) {
      const last = await S.get(`lq-${uid}`, 'json');
      await logUse(S, { u: uid, n: name, t: m[1].slice(0, 500), r: 'fb', last: last?.text || '' });
      await reply(env, e.replyToken, '收到，謝謝！會照這個調整 🙏');
      // 朋友的回報馬上推給管理者（管理者自己回報不推）
      if (uid !== ids[0] && ids[0]) await pushAdmin(env, ids[0], `📝 ${name || '朋友'} 回報：\n${m[1].slice(0, 300)}${last?.text ? `\n（上一次問：「${last.text}」）` : ''}`, ['問題']);
      continue;
    }
    // 朋友自己開關新案推播（每多一人每次推播多用 1 則額度；額度不夠時網站會自動少推）
    // 11/07 晚：推播只給管理者（額度有限），朋友改成自己查
    if (me && /^(訂閱推播|開推播|推播開|收推播|取消推播|關推播|推播關|不要推播)$/.test(t)) {
      await reply(env, e.replyToken, '官方帳號每月推播則數有限，推播只發給管理者 🙏\n要開發時點選單「今天的案件」或直接打字查（例如「這週 降價」），查詢不限次數');
      continue;
    }
    // 使用規則（11/07）：選單按鈕／打「規則」「開發規則」「配對規則」「同公司」「推播規則」
    const ru = rulesFor(t);
    if (ru) { await reply(env, e.replyToken, ru, RULE_BTNS); await logUse(S, { u: uid, n: name, t: t.slice(0, 200), r: 'rule', ms: 0 }); continue; }
    const t0 = Date.now();
    const { out, r, ai, model, why } = await respond(env, S, uid, t);
    const quick = out === WELCOME || out.endsWith(HELP) || out.startsWith('看不懂');
    await reply(env, e.replyToken, uid === ids[0] ? out + await unseenNote(S) : out, quick);
    await logUse(S, { u: uid, n: name, t: t.slice(0, 200), r, ms: Date.now() - t0, ...(ai ? { ai } : {}), ...(model ? { m: model } : {}), ...(why ? { why } : {}) });
    // 答不了的 → 記一筆「還沒看」，不即時推（11/07 用戶：推播每月 200 則要留給每天 9 點；之前每天最多 5 則推給管理者，最壞一個月 150 則）
    //   管理者下次傳任何訊息，回覆最後提醒「有 N 個答不了」（回覆不花額度）；打「問題」看完歸零
    if (r === 'ai-x' && uid !== ids[0]) await S.put(UNSEEN, String((Number(await S.get(UNSEEN)) || 0) + 1), { expirationTtl: 30 * 86400 });
  }
}
const UNSEEN = 'rep-unseen';
const unseenNote = async S => { const n = Number(await S.get(UNSEEN)) || 0; return n ? `\n\n📝 朋友有 ${n} 個問題系統答不了，打「問題」看` : ''; };
// 還沒辦法處理的一律這樣回（11/07 用戶指定），問題記進 ai-x（管理者「問題」看），之後照著優化
export const UNSOLVED = '已回報 佑昇處理';

// 一句話 → 回覆：規則先查；規則答不好（看不懂／找不到地點／0 件／只回說明或整份規則）→ AI 客服（web/src/ai.mjs）
//   /api/ingest/line-ai 也走這裡（本機 bash tools/line-ai.sh 測正式 AI，不經 LINE）
const CMD = /^(說明|help|\?|？|怎麼用|指令|用法|全部條件|你好|您好|嗨|hi|hello|哈囉|開始|教學|使用說明|範例|例子|更多|下一頁|more|下頁|繼續)[!！。]?$/i;
const RULE_TEXT = new Set(Object.values(KNOW));
// 寒暄／道謝：不查資料、不叫 AI（11/07 模擬：「好的」被回「已回報」、「讚」被回整份說明）
const CHAT = [
  [/^(謝謝|感謝|謝啦|謝了|多謝|thx|thanks|thank you|3q|感恩)/i, '不客氣 🙏 有需要再直接打條件查'],
  [/^(好的?|好喔|好唷|ok|okay|收到|了解|瞭解|知道了|嗯+|喔+|恩+|👌|👍|讚+|棒|太好了|好棒|不錯|可以)[!！。~～]*$/i, '👌 有需要再直接打條件查，例如「東區優質透天」'],
  [/^(早安|午安|晚安|早|安安|辛苦了|辛苦啦|你好棒)[!！。~～]*$/, t => `${/晚安/.test(t) ? '晚安' : /辛苦/.test(t) ? '不會～' : '早安'} ☀️ 要找案件直接打條件，或點選單「今天的案件」`],
  [/^(你是誰|妳是誰|你是什麼|你叫什麼)[?？]*$/, '我是案件雷達的查詢小幫手 🤖 幫你找台中的開發案、幫客人配對，也可以問我系統怎麼用（打「規則」看作業方式）'],
  [/^[\p{Extended_Pictographic}‍️\s]+$/u, '👋 要找案件直接打條件，例如「南屯 1500萬以下 3房」']
];
function chat(t) {
  for (const [re, a] of CHAT) if (re.test(t)) return typeof a === 'function' ? a(t) : a;
  return null;
}
export async function respond(env, S, uid, t) {
  const c = chat(t);
  if (c) return { out: c, r: 'chat' };
  // 要屋主／仲介的聯絡方式：系統沒有（不要當成「屋主在賣」去查）
  if (/(屋主|仲介|業務|房東|賣方|這間|這件).{0,6}(電話|手機|聯絡|line|賴)|(電話|手機|聯絡方式).{0,4}(給我|多少|幾號)/i.test(t))
    return { out: UNSOLVED, r: 'ai-x', why: '要屋主／仲介聯絡方式（系統沒有）' };
  // 貼連結問單一案件：還不支援 → 直接記下來（不拿網址去比對全台中，CPU 會爆）
  if (/https?:\/\//.test(t) && t.replace(/https?:\/\/\S+/g, '').trim().length < 6)
    return { out: UNSOLVED, r: 'ai-x', why: '貼連結查單一案件（還不支援）' };
  // 上一次查詢要先讀（answerFor 查到結果會覆寫 lq-）
  const last0 = env.AI ? await S.get(`lq-${uid}`, 'json') : null;
  S.guard = env.DB ? await friendGuard(env, uid) : null;   // 同一次 webhook 可能有好幾人的訊息，每次重算
  // 選單「今天的案件」＝查「新上架」（回覆不花推播額度）
  const out = await answerFor(S, uid, /^(今天的案件|今天案件|今日案件|今天的開發清單)$/.test(t) ? '新上架' : t);
  const r = outcome(out);
  // 問句被規則拿掉看不懂的字硬查（「今天天氣如何」→ 拿掉「天氣如何」列新上架）也交給 AI
  const dropped = /先拿掉「/.test(out) && /嗎|呢|如何|怎麼|為什麼|什麼|多少|幾|？|\?/.test(t);
  // 接續上一句（「那大里呢」「改成透天」）：規則只看這一句會把前面的條件丟掉 → AI 合併上一次查詢
  const follow = /^(那|改成|換成|改看|如果是|換)/.test(t) && t.length <= 20 && !/^那些/.test(t);
  // 上一次查詢只給接續句用（11/07 模擬：「南屯三防」被 AI 併進上一句的「電梯大樓 不要頂樓」）
  const last = follow ? last0 : null;
  const weak = r === 'x' || r === 'geo' || r === 0 || dropped || follow || ((out === HELP || RULE_TEXT.has(out)) && !CMD.test(t));
  if (weak && t.length >= 2) {
    try {
      const a = await aiAssist(env, S, uid, t, out, r, { answerFor, outcome, help: HELP, last, follow });
      // AI 說答不了、但規則本來就有對應說明 → 回規則說明（不要「已回報」）
      if (a?.r === 'ai-x' && RULE_TEXT.has(out)) return { out, r: 'other' };
      if (a) return a.r === 'ai-x' ? { ...a, out: UNSOLVED, why: a.out.replace(/^🤖\s*/, '') } : a;
    } catch (e) { console.log(`[AI] 失敗：${e.stack || e.message}`); }
  }
  // 規則看不懂、AI 也沒救回來 → 同樣當答不了
  if (r === 'x') return { out: UNSOLVED, r: 'ai-x', why: '規則看不懂、AI 沒改寫出來' };
  return { out, r };
}
