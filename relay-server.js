// 考试系统 - 本地中继服务器
// 接收考试提交结果并写入飞书多维表格
// 使用方式: node relay-server.js
// 所有配置从 config.json 读取，无需手动修改本文件

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile, spawn } = require('child_process');

// ====== 从 config.json 读取配置 ======
const CONFIG_PATH = path.join(__dirname, 'config.json');
let config;
try {
  config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));
} catch (e) {
  console.error('无法读取 config.json，请确保文件存在且格式正确！');
  process.exit(1);
}

const PORT = config.port || 3001;
const BASE_TOKEN = config.baseToken;
const TABLE_ID = config.tableId;
const DOC_URL = config.docUrl || '';
const PASS_SCORE = config.passScore || 80;
const LARK_CLI_PATH = config.larkCliPath || 'lark-cli';
// 定时任务写入的最新访问令牌缓存；每次调用读它，覆盖环境变量，实现零停机自动续期
const TOKEN_CACHE_PATH = path.join(__dirname, 'token-cache.json');

// ====== 应用自铸 token：配置了 appId+appSecret 时，系统自行铸造永不过期的应用 token，彻底摆脱用户 token 2小时过期问题 ======
const APP_ID = config.appId || '';
const APP_SECRET = config.appSecret || '';
const USE_APP_TOKEN = config.useAppToken && !!(APP_ID && APP_SECRET);
let tenantTokenCache = { token: '', expiresAt: 0 };

// 铸造 tenant_access_token（应用身份，永不过期——过期可随时用 appSecret 重新铸造）
async function mintTenantToken() {
  const data = JSON.stringify({ app_id: APP_ID, app_secret: APP_SECRET });
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: 'open.feishu.cn',
      path: '/open-apis/auth/v3/tenant_access_token/internal',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(data),
      },
    }, (res) => {
      let respData = '';
      res.on('data', chunk => respData += chunk);
      res.on('end', () => {
        try {
          const parsed = JSON.parse(respData);
          if (parsed.code === 0 && parsed.tenant_access_token) {
            resolve({
              ok: true,
              token: parsed.tenant_access_token,
              expire: parseInt(parsed.expire, 10) * 1000,
            });
          } else {
            reject(new Error(`铸造应用 token 失败 code=${parsed.code} msg=${parsed.msg || ''}`));
          }
        } catch (e) {
          reject(new Error(`解析应用 token 响应失败: ${e.message}`));
        }
      });
    });
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

// 获取当前有效 token：有应用凭据则优先用自铸应用 token（永不过期），否则回落用户 token 缓存
let tenantTokenPromise = null;
async function getBearerToken() {
  if (!USE_APP_TOKEN) {
    return loadFreshToken() || USER_ACCESS_TOKEN;
  }
  const now = Date.now();
  if (tenantTokenCache.token && tenantTokenCache.expiresAt - now > 5 * 60 * 1000) {
    return tenantTokenCache.token;
  }
  if (tenantTokenPromise) {
    return tenantTokenPromise;
  }
  tenantTokenPromise = mintTenantToken()
    .then((t) => {
      tenantTokenCache = { token: t.token, expiresAt: now + t.expire };
      return t.token;
    })
    .finally(() => { tenantTokenPromise = null; });
  return tenantTokenPromise;
}

if (!BASE_TOKEN || !TABLE_ID) {
  logError('config.json 中缺少 baseToken 或 tableId！');
  process.exit(1);
}

// ====== 日志文件（自动创建 logs/ 目录，按天分割）======
const LOG_DIR = path.join(__dirname, 'logs');
if (!fs.existsSync(LOG_DIR)) {
  fs.mkdirSync(LOG_DIR, { recursive: true });
}
const LOG_DATE = new Date().toISOString().slice(0, 10).replace(/-/g, '');
const LOG_FILE = path.join(LOG_DIR, `server_${LOG_DATE}.log`);

function log(...args) {
  const ts = new Date().toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' });
  const msg = `[${ts}] ${args.join(' ')}`;
  console.log(msg);
  try { fs.appendFileSync(LOG_FILE, msg + '\n', 'utf-8'); } catch (e) {}
}

function logError(...args) {
  const ts = new Date().toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' });
  const msg = `[${ts}] ${args.join(' ')}`;
  console.error(msg);
  try { fs.appendFileSync(LOG_FILE, msg + '\n', 'utf-8'); } catch (e) {}
}

// ====== 提交防丢：全量落盘 + 后台自动补写 ======
// 每个提交先把完整数据(含答题明细/题库)写入 pending-submissions.jsonl,
// 写入成绩表成功后移除；失败则保留并在后台自动重试,服务器重启后也会重放,确保不丢分。
const PENDING_FILE = path.join(__dirname, 'pending-submissions.jsonl');
const retryQueue = [];
let flushTimer = null;

function getUid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}

function journalAppend(payload) {
  try {
    const line = JSON.stringify({ id: payload._id, ts: new Date().toISOString(), payload });
    fs.appendFileSync(PENDING_FILE, line + '\n', 'utf-8');
  } catch (e) { logError('[队列] 写待重放日志失败:', e.message); }
}

function journalRemoveById(id) {
  try {
    if (!fs.existsSync(PENDING_FILE)) return;
    const lines = fs.readFileSync(PENDING_FILE, 'utf-8').split('\n').filter(Boolean);
    const kept = lines.filter(l => { try { return JSON.parse(l).id !== id; } catch (e) { return false; } });
    fs.writeFileSync(PENDING_FILE, kept.join('\n') + (kept.length ? '\n' : ''), 'utf-8');
  } catch (e) { logError('[队列] 移除待重放记录失败:', e.message); }
}

function loadPending() {
  try {
    if (!fs.existsSync(PENDING_FILE)) return [];
    return fs.readFileSync(PENDING_FILE, 'utf-8').split('\n').filter(Boolean)
      .map(l => { try { return JSON.parse(l).payload; } catch (e) { return null; } })
      .filter(Boolean);
  } catch (e) { return []; }
}

function enqueueRetry(payload) {
  if (!retryQueue.find(x => x._id === payload._id)) retryQueue.push(payload);
  ensureFlushLoop();
}

function ensureFlushLoop() {
  if (flushTimer) return;
  flushTimer = setInterval(async () => {
    for (let i = retryQueue.length - 1; i >= 0; i--) {
      const p = retryQueue[i];
      try {
        const out = await processAndFinishSubmission(p);
        journalRemoveById(p._id);
        retryQueue.splice(i, 1);
        log(`[队列] ✓ 补写成功: ${p.name}(${p.employeeId}) record=${out.recordId}`);
      } catch (e) {
        logError(`[队列] 补写仍失败(待下次重试): ${p.name} - ${e.message}`);
      }
    }
    if (retryQueue.length === 0 && flushTimer) { clearInterval(flushTimer); flushTimer = null; }
  }, 20000);
}

// 处理一份提交：清洗答题详情 → LLM 评分 → 写成绩表 → 更新排名 → 生成成绩单。
// 写表失败会 throw，由调用方(实时路径重试队列)负责；重放/补写复用同一函数。
async function processAndFinishSubmission(payload) {
  const data = Object.assign({}, payload);
  const { bank: bankPayload, cleanDetail } = extractBankDetail(data.detail);
  data.detail = cleanDetail;
  if (bankPayload && bankPayload.length) {
    log(`[题库] 已抽出 ${bankPayload.length} 道题的题库信息（不写入答题详情字段）`);
  }

  // ====== LLM 语义评分（如有简答题且配置了 LLM）======
  if (data.essayScore > 0 && data.detail && LLM_CONFIG.enabled) {
    log(`[LLM] 开始语义评分: ${data.name} ${data.testType}`);
    try {
      const llmResult = await scoreAllEssays(data.detail, data.testType);
      if (llmResult && llmResult.ok) {
        const oldScore = data.essayScore;
        data.essayScore = llmResult.essayScore;
        const oldTotal = data.totalScore;
        data.totalScore = (data.singleScore || 0) + (data.multiScore || 0) + (data.judgeScore || 0) + data.essayScore;
        data.detail = llmResult.newDetail;
        log(`[LLM] ✓ 评分完成: ${oldScore} → ${data.essayScore}分 (总分 ${oldTotal} → ${data.totalScore})`);
        if (llmResult.llmComments) { log(`[LLM] 评价: ${llmResult.llmComments}`); }
      }
    } catch (llmErr) {
      logError(`[LLM] ✗ 评分失败（保留关键词分数）: ${llmErr.message}`);
    }
  }

  const result = await writeRecord(data);
  if (!result.ok) {
    throw new Error((result.error && result.error.message) || '写入失败');
  }
  const recordId = result.data && result.data.record ? result.data.record.record_id : null;

  const submitExamName = data.examName || cachedExamName;
  setTimeout(() => updateRanking(submitExamName), 1000);

  // 异步生成PDF成绩单（所有试卷都生成）
  if (recordId) {
    setTimeout(() => {
      log(`[成绩单] 开始自动生成成绩单: ${recordId} (${data.name})`);
      const args = [
        path.join(__dirname, 'generate-transcripts.js'),
        `--record-id=${recordId}`
      ];
      let bankFile = null;
      if (bankPayload && bankPayload.length) {
        bankFile = path.join(os.tmpdir(), `exam_bank_${recordId}.json`);
        try {
          fs.writeFileSync(bankFile, JSON.stringify(bankPayload), 'utf-8');
          args.push(`--bank-file=${bankFile}`);
        } catch (e) {
          logError(`[成绩单] 题库临时文件写入失败: ${e.message}`);
          bankFile = null;
        }
      }
      const child = spawn(process.execPath, args, {
        cwd: __dirname,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true
      });
      let output = '';
      child.stdout.on('data', chunk => output += chunk.toString());
      child.stderr.on('data', chunk => output += chunk.toString());
      child.on('close', code => {
        if (bankFile) { try { fs.unlinkSync(bankFile); } catch (e) {} }
        if (code === 0) {
          log(`[成绩单] ✓ 成绩单已生成: ${recordId}`);
        } else {
          logError(`[成绩单] ✗ 生成失败 (${code}): ${output.substring(0, 300)}`);
        }
      });
      child.on('error', err => {
        logError(`[成绩单] ✗ 启动失败: ${err.message}`);
      });
    }, 2000); // 等2秒确保记录已写入完成
  }

  return { recordId };
}

// ====== 题库信息块处理：答题详情字段只存可读文本，题库（题干/选项/答案）单独取出供成绩单使用 ======
function extractBankDetail(detailStr) {
  if (!detailStr) return { bank: null, cleanDetail: '' };
  const m = detailStr.match(/<题库>([\s\S]*?)<\/题库>/);
  let bank = null;
  if (m) {
    try {
      const arr = JSON.parse(decodeURIComponent(m[1]));
      if (Array.isArray(arr)) bank = arr;
    } catch (e) {
      bank = null;
    }
  }
  return {
    bank: bank,
    cleanDetail: detailStr.replace(/<题库>[\s\S]*?<\/题库>/g, '').trim()
  };
}

// ====== LLM 语义评分（替代关键词匹配）======
const LLM_CONFIG = config.llm || {};
LLM_CONFIG.enabled = LLM_CONFIG.enabled && !!LLM_CONFIG.apiKey;

// 构建评分 prompt — 不需要预设标准答案，LLM 根据场景描述自行判断
function buildEssayScoringPrompt(scenario, maxScore, userAnswer, standardAnswer) {
  let refSection = '';
  if (standardAnswer) {
    refSection = `
## 参考答案（供参考，考生答案与参考答案接近即可给满分）
${standardAnswer}`;
  }

  return `你是一位专业的客服培训评分员。请根据题目场景和参考答案，对考生的简答题答案进行评分。

## 题目场景
${scenario}

## 满分
${maxScore} 分
${refSection}
## 评分规则
1. 将考生答案与参考答案进行对比，**核心要点一致即可给满分**
2. 考生答案与参考答案接近、要点齐全 → 给满分或接近满分
3. 考生答案只比参考答案少一两个次要要点 → 扣少量分（扣1-2分）
4. 考生答案只覆盖参考答案一半左右的要点 → 给一半分数
5. 考生答案与参考答案偏差较大或答非所问 → 给少量分或0分
6. 允许考生用不同表述方式表达相同意思，不要求逐字逐句一致
7. 评分结果取整数，不需要小数

## 考生答案
${userAnswer}

## 输出格式
请严格按以下 JSON 格式输出，不要包含其他文字：
{
  "totalScore": 8,
  "comment": "一句话说明得分理由"
}`;
}

// 调用 LLM API（OpenAI 兼容接口）
async function callLLM(messages, options = {}) {
  if (!LLM_CONFIG.enabled) {
    throw new Error('LLM 评分未启用（config.json 中 llm.enabled 为 false 或未配置 apiKey）');
  }

  const baseUrl = (LLM_CONFIG.baseUrl || 'https://api.deepseek.com').replace(/\/+$/, '');
  const url = new URL('/chat/completions', baseUrl);
  const isHTTPS = url.protocol === 'https:';

  const body = JSON.stringify({
    model: LLM_CONFIG.model || 'deepseek-chat',
    messages: messages,
    temperature: 0.3,
    max_tokens: options.maxTokens || 2000,
    response_format: { type: 'json_object' },
  });

  return new Promise((resolve, reject) => {
    const timeoutMs = options.timeout || LLM_CONFIG.timeout || 60000;
    const timer = setTimeout(() => {
      req.destroy();
      reject(new Error('LLM API 调用超时'));
    }, timeoutMs);

    const httpModule = isHTTPS ? https : http;
    const req = httpModule.request({
      hostname: url.hostname,
      port: url.port || (isHTTPS ? 443 : 80),
      path: url.pathname,
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${LLM_CONFIG.apiKey}`,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
      },
    }, (res) => {
      clearTimeout(timer);
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          const parsed = JSON.parse(data);
          if (parsed.choices && parsed.choices.length > 0) {
            resolve(parsed.choices[0].message.content);
          } else {
            reject(new Error(`LLM API 返回异常: ${data.substring(0, 200)}`));
          }
        } catch (e) {
          reject(new Error(`解析 LLM 响应失败: ${e.message}\n${data.substring(0, 200)}`));
        }
      });
    });
    req.on('error', (e) => {
      clearTimeout(timer);
      reject(new Error(`LLM API 请求失败: ${e.message}`));
    });
    req.write(body);
    req.end();
  });
}

// 对一道简答题进行语义评分（传入参考答案作为评分依据）
async function scoreEssayWithLLM(scenario, maxScore, userAnswer, standardAnswer) {
  if (!userAnswer || !userAnswer.trim()) {
    return { totalScore: 0, comment: '未作答' };
  }

  const prompt = buildEssayScoringPrompt(scenario, maxScore, userAnswer, standardAnswer);

  log(`[LLM] 正在评分: ${scenario}`);

  const response = await callLLM([
    { role: 'system', content: '你是一个专业的客服培训评分员，严格按照评分标准对考生答案进行语义理解评分。' },
    { role: 'user', content: prompt },
  ]);

  // 解析 LLM 返回的 JSON
  try {
    const result = JSON.parse(response);
    const llmScore = typeof result.totalScore === 'number' ? result.totalScore : 0;
    const comment = result.comment || '';
    // 确保分数不超过满分，整数
    const finalScore = Math.min(Math.max(Math.round(llmScore), 0), maxScore);
    return { totalScore: finalScore, comment };
  } catch (e) {
    const m = response.match(/```(?:json)?\s*([\s\S]*?)```/);
    if (m) {
      const result = JSON.parse(m[1]);
      const finalScore = Math.min(Math.max(Math.round(result.totalScore), 0), maxScore);
      return { totalScore: finalScore, comment: result.comment || '' };
    }
    throw new Error(`解析 LLM 评分结果失败: ${e.message}`);
  }
}

// ====== 标准答案数据（用于在答题详情中附加参考答案）======
const EXAM_DATA = {
  '售前1.1': { standardAnswer: '1. 询问宝宝身高体重，获取精准数据\n2. 给出具体数值，不使用模糊词\n3. 发送实拍参照图，标注尺寸刻度\n4. 确认尺寸合适，解答疑虑\n5. 引导下单，说明库存情况', question: '请写出处理"尺寸/规格查询"场景的话术规范步骤。' },
  '售前1.2': { standardAnswer: '1. 说明产品使用材质名称及等级\n2. 出示3C认证证书及相关检测报告\n3. 对比普通材质，突出安全优势\n4. 强调食品级安全，无毒无味无BPA\n5. 引导下单，发送检测报告链接', question: '请写出处理"材质/安全性咨询"场景的话术规范步骤。' },
  '售前1.3': { standardAnswer: '1. 询问宝宝月龄，匹配发育阶段\n2. 介绍对应月龄的适用功能\n3. 发送功能演示视频\n4. 说明玩法亮点和教育价值\n5. 引导下单，强调功能适用性', question: '请写出处理"功能/玩法咨询"场景的话术规范步骤。' },
  '售前1.4': { standardAnswer: '1. 确认宝宝月龄和身高数据\n2. 给出明确适用范围，标明上下限\n3. 说明可调节设计，延长使用周期\n4. 发送同龄宝宝使用参照图\n5. 引导下单，强调性价比', question: '请写出处理"适用年龄/身高咨询"场景的话术规范步骤。' },
  '售前2.1': { standardAnswer: '1. 确认客户购买意向和数量\n2. 守住基础价格，不急于让步\n3. 分步释放优惠，制造让利感\n4. 用赠品补位，弥补价格差距\n5. 促单收口，强调优惠限时', question: '请写出处理"直接议价"场景的话术规范步骤。' },
  '售前2.2': { standardAnswer: '1. 确认订单金额和已享受优惠\n2. 评估赠品成本，设定释放上限\n3. 分步释放赠品，不一次给满\n4. 强调赠品价值和稀缺性\n5. 促单收口，限定赠品时效', question: '请写出处理"赠品索取"场景的话术规范步骤。' },
  '售前2.3': { standardAnswer: '1. 确认客户对比来源和具体链接\n2. 解释价格差异的具体原因\n3. 强调品质和材质差异\n4. 出示3C认证和检测报告\n5. 促单收口，突出安全价值', question: '请写出处理"价格差异质疑"场景的话术规范步骤。' },
  '售前2.4': { standardAnswer: '1. 确认客户购买数量和需求\n2. 计算多件优惠金额\n3. 说明满减规则和适用条件\n4. 追加赠品提升吸引力\n5. 促单收口，提供分开发货方案', question: '请写出处理"多件优惠"场景的话术规范步骤。' },
  '售前3.1': { standardAnswer: '1. 确认客户对比的两款产品\n2. 分析两款核心差异点\n3. 给出明确推荐，不模棱两可\n4. 说明推荐理由和使用场景\n5. 促单收口，突出推荐款优势', question: '请写出处理"同店对比"场景的话术规范步骤。' },
  '售前3.2': { standardAnswer: '1. 询问客户主要使用场景\n2. 根据场景推荐适配款式\n3. 说明推荐理由和场景痛点解决\n4. 发送场景实拍使用图\n5. 促单收口，强调场景匹配度', question: '请写出处理"场景化推荐"场景的话术规范步骤。' },
  '售前4.1': { standardAnswer: '1. 确认客户下单时间和付款状态\n2. 告知明确发货时效和截止时间\n3. 说明加急方案和优先备注\n4. 跟进发货进度，主动反馈\n5. 发货后通知快递单号', question: '请写出处理"发货时效"场景的话术规范步骤。' },
  '售前4.2': { standardAnswer: '1. 确认收货地址和偏远地区情况\n2. 说明默认快递公司和时效\n3. 告知包邮政策及偏远地区补邮规则\n4. 提供快递升级方案（顺丰加急）\n5. 促单收口，确认快递选择', question: '请写出处理"快递方式咨询"场景的话术规范步骤。' },
  '售前5.1': { standardAnswer: '1. 确认新地址：请客户提供完整的新收货地址\n2. 核实未发货：在系统中查询订单状态\n3. 执行修改：在订单管理系统中更新地址信息\n4. 确认结果：向客户复述修改后的完整地址\n5. 告知发货安排：说明预计发货和到货时间', question: '请写出处理"地址修改"场景的话术规范步骤。' },
  '售前5.2': { standardAnswer: '1. 确认新规格：请客户说明目标规格\n2. 核实库存：查询目标规格库存情况\n3. 执行修改：更新规格信息，处理差价\n4. 确认结果：复述修改后的规格及价格\n5. 告知发货安排：说明新规格发货时间', question: '请写出处理"规格修改"场景的话术规范步骤。' },
  '售前6.1': { standardAnswer: '1. 等待10分钟，给客户自行决策的空间\n2. 关怀式询问，了解客户是否有疑虑\n3. 解答疑虑：针对客户疑问耐心解答\n4. 制造紧迫感，激发购买动力\n5. 引导付款，可搭配限时福利', question: '请写出处理"拍下未付"场景的话术规范步骤。' },
  '售前6.2': { standardAnswer: '1. 识别犹豫：通过客户行为识别犹豫信号\n2. 主动询问原因：引导客户表达真实想法\n3. 针对性解答：根据客户顾虑给出精准解答\n4. 给限时优惠：降低决策门槛\n5. 挽留：强调产品价值和服务保障', question: '请写出处理"犹豫离开"场景的话术规范步骤。' },
  '售前7.1': { standardAnswer: '1. 核实库存：在系统中查询实时库存情况\n2. 有货促单：告知现货可发，引导下单\n3. 缺货给替代：主动推荐同类型替代产品\n4. 约定补货通知：补货后第一时间通知客户\n5. 跟进：到货后主动联系客户提醒下单', question: '请写出处理"库存查询与补货通知"场景的话术规范步骤。' },
  '售前7.2': { standardAnswer: '1. 确认活动类型：明确客户咨询的具体活动类型\n2. 解释规则：用简洁清晰的语言说明参与条件\n3. 计算优惠：帮客户计算实际到手价格\n4. 说明时效：告知活动起止时间\n5. 促单：突出性价比引导客户下单', question: '请写出处理"大促活动规则咨询"场景的话术规范步骤。' },
  '售前8.1': { standardAnswer: '1. 告知7天无理由退换货政策\n2. 说明退换条件（不影响二次销售等）\n3. 强调质量问题来回运费由商家承担\n4. 消除顾虑：针对客户具体顾虑逐一解答\n5. 促单：引导客户放心下单', question: '请写出处理"退换货政策咨询"场景的话术规范步骤。' },
  '售前8.2': { standardAnswer: '1. 告知质保期限：明确告知产品质保期限\n2. 说明保修范围：详细说明质保覆盖范围\n3. 强调终身维修：质保期满后仍提供有偿维修\n4. 出示认证：提及3C认证等安全认证\n5. 促单：引导客户放心下单', question: '请写出处理"质保期限咨询"场景的话术规范步骤。' },
  '售后1.1': { standardAnswer: '1. 安抚情绪：表达歉意和理解，让客户感到被重视\n2. 请提供视频：请客户拍摄功能失效的短视频\n3. 确认问题：分析故障原因，确认是产品问题还是操作问题\n4. 给补发/换货方案：确认产品问题后给出方案\n5. 跟进签收：跟进物流，确认问题解决', question: '请写出处理"功能失效"售后场景的话术规范步骤。' },
  '售后1.2': { standardAnswer: '1. 安抚情绪：表达歉意和理解，展现负责态度\n2. 请提供照片：请客户拍摄配件损坏部位清晰照片\n3. 确认损坏部位：确认配件名称、型号和损坏程度\n4. 给补发方案：立即安排补发对应配件\n5. 跟进签收：跟进物流，确认安装使用正常', question: '请写出处理"配件损坏/断裂"售后场景的话术规范步骤。' },
  '售后1.3': { standardAnswer: '1. 安抚情绪：表达歉意，让客户感到商家重视外观品质\n2. 请提供照片：请客户拍摄瑕疵部位的清晰照片\n3. 确认瑕疵程度：判断瑕疵类型和严重程度\n4. 给补偿/换货方案：轻微瑕疵补偿，明显瑕疵换货\n5. 跟进：无论补偿还是换货，均跟进处理结果确保满意', question: '请写出处理"外观瑕疵"售后场景的话术规范步骤。' },
  '售后1.4': { standardAnswer: '1. 主管介入：多重质量问题需升级至主管级别处理\n2. 全面收集问题：详细记录所有问题，逐一拍照或视频留证\n3. 给换新+补偿方案：整台换新并附加补偿\n4. 跟进处理：全程跟进换新流程，及时反馈进度\n5. 满意度回访：问题解决后回访，修复客户关系', question: '请写出处理"多重质量问题"售后场景的话术规范步骤。' },
  '售后2.1': { standardAnswer: '1. 确认破损程度：请客户描述或拍照确认破损情况\n2. 表达歉意：真诚道歉，不推卸责任\n3. 补发或换货：根据破损程度给出方案\n4. 升级包装：告知已反馈仓库升级包装防护\n5. 跟进签收：跟进物流，确认签收时产品完好', question: '请写出处理"首次破损"售后场景的话术规范步骤。' },
  '售后2.2': { standardAnswer: '1. 主管介入：补发后仍破损属严重售后问题\n2. 升级顺丰：将补发快递升级为顺丰等高品质快递\n3. 加固双层包装：增加双层防护确保运输安全\n4. 额外补偿：给予额外补偿弥补客户多次等待\n5. 跟进签收：全程跟踪物流，确认签收时完好无损', question: '请写出处理"补发仍破损"售后场景的话术规范步骤。' },
  '售后3.1': { standardAnswer: '1. 核实物流：查询快递单号物流轨迹\n2. 联系快递：主动联系快递公司排查\n3. 先行补发/退款：不等理赔结果先行处理\n4. 跟进理赔：后续跟进快递理赔流程\n5. 通知客户：补发或退款后第一时间通知', question: '请写出处理"快递丢件"售后场景的话术规范步骤。' },
  '售后3.2': { standardAnswer: '1. 确认漏发内容：请客户说明收到的商品与订单的差异\n2. 核实发货记录：在仓库系统中核实实际发货记录\n3. 补发正确商品：确认后立即补发正确商品\n4. 跟进签收：补发后跟进物流，确认收到正确商品\n5. 反馈仓库：将漏发/错发情况反馈给仓库改进', question: '请写出处理"包裹漏发/错发"售后场景的话术规范步骤。' },
  '售后4.1': { standardAnswer: '1. 请客户描述卡在哪个安装步骤\n2. 发送对应型号的安装教学视频\n3. 视频指导后仍无法安装，安排一对一视频通话\n4. 一对一指导3次仍未解决，直接安排换货\n5. 将安装困难问题反馈至品质部门', question: '请写出处理"安装不上"售后场景的话术规范步骤。' },
  '售后4.2': { standardAnswer: '1. 请客户描述具体卡在哪个拆卸位置\n2. 发送对应型号的拆卸教学视频，标注卡扣按压点\n3. 电话或视频指导拆卸技巧\n4. 指导后仍无法拆卸，安排换货并简化退货流程\n5. 将拆卸困难问题反馈至品质部门，优化卡扣设计', question: '请写出处理"拆卸困难"售后场景的话术规范步骤。' },
  '售后5.1': { standardAnswer: '1. 核实缺失的具体配件名称和数量，核对发货清单\n2. 确认产品型号，匹配对应配件规格\n3. 立即安排补发缺失配件，当天发出无需客户承担费用\n4. 告知预计到达时效，提供快递单号\n5. 跟进配件签收情况，确认正常使用', question: '请写出处理"少发配件"售后场景的话术规范步骤。' },
  '售后5.2': { standardAnswer: '1. 根据订单日期确认产品是否在质保期内\n2. 核实所需补发配件的具体型号和规格\n3. 质保期内免费补发配件，无需客户承担费用\n4. 告知预计到达时效，提供快递单号\n5. 跟进配件签收情况，确认正常使用', question: '请写出处理"质保期内补发"售后场景的话术规范步骤。' },
  '售后6.1': { standardAnswer: '1. 确认产品质量问题，请客户提供照片或视频佐证\n2. 质量问题由商家承担来回运费，客户无需支付\n3. 引导客户走退货流程，安排上门取件\n4. 跟进退款进度，确保退款当天到账\n5. 将质量问题反馈至品质部门，追踪改进', question: '请写出处理"质量问题退货"售后场景的话术规范步骤。' },
  '售后6.2': { standardAnswer: '1. 确认客户退货原因，了解是不喜欢还是不合适\n2. 说明七天无理由退换条件，不影响二次销售即可退\n3. 引导客户走退货流程，安排上门取件\n4. 跟进退款进度，确保退款及时到账并通知客户\n5. 记录退货原因反馈至相关部门，优化产品和描述', question: '请写出处理"七天无理由退货"售后场景的话术规范步骤。' },
  '售后7.1': { standardAnswer: '1. 核实购买价格与当前降价后的价格差额\n2. 确认购买时间是否在价保期内\n3. 符合价保条件立即退差价，当天处理到账\n4. 确认差价已退至客户账户，通知查收\n5. 安抚客户情绪，消除因降价产生的不满', question: '请写出处理"店铺降价差价"售后场景的话术规范步骤。' },
  '售后7.2': { standardAnswer: '1. 耐心向客户解释价保规则，说明适用范围和条件\n2. 区分店铺直接降价和平台优惠券两种情况\n3. 店铺降价在价保期内可退差价，平台券按规则处理\n4. 不符合价保条件的情况给予补偿安抚\n5. 跟进客户对处理结果的满意度，确保情绪平复', question: '请写出处理"价保规则争议"售后场景的话术规范步骤。' },
  '售后8.1': { standardAnswer: '1. 客服主管第一时间介入，亲自接手处理\n2. 承诺2小时内给出明确解决方案\n3. 提供超出客户预期的补偿方案\n4. 跟进客户对方案的满意度，确认彻底解决\n5. 防止客户向平台投诉，将矛盾在店铺内化解', question: '请写出处理"投诉平台威胁"售后场景的话术规范步骤。' },
  '售后8.2': { standardAnswer: '1. 第一时间询问宝宝安危，关心孩子伤情优先于一切\n2. 不推卸责任，诚恳致歉，不找借口不辩解\n3. 请客户先带宝宝就医检查，确保孩子安全第一\n4. 全额承担就医费用及产品退换费用，不设上限\n5. 上报品控部门排查同批次产品，防止类似事件再发', question: '请写出处理"孩子受伤"售后场景的话术规范步骤。' },
  '售后8.3': { standardAnswer: '1. 客服主管介入处理，展现对反复问题的重视\n2. 梳理客户所有历史问题，列出完整问题清单\n3. 一次性给出综合解决方案，避免逐个问题拖延\n4. 提供超额补偿，弥补客户多次沟通的损失\n5. 主管全程跟进到底，确保所有问题彻底解决', question: '请写出处理"反复问题累积"售后场景的话术规范步骤。' },
  '售后10.1': { standardAnswer: '1. 先问宝宝安危：表达真诚关切，确认伤情\n2. 不推卸责任："这是我们的问题，非常抱歉"\n3. 提供安全建议：建议佩戴护具、选择平稳地面\n4. 主动补偿：赠送护具套装或心意金\n5. 跟进回访：确认宝宝情况，确保客户满意', question: '请写出处理"轻微擦伤与磕碰"售后场景的话术规范步骤。' }
};

// 从场景描述中提取场景ID（如"售前1.1 尺寸/规格查询" → "售前1.1"）
function getScenarioId(scenario) {
  const codeMatch = scenario.match(/(售前|售后)(\d+\.\d+)/);
  if (codeMatch) return codeMatch[1] + codeMatch[2];
  return scenario;
}

// 对整场考试的简答题进行语义评分（从答题详情字符串解析）
// 返回: { ok, essayScore, newDetail, llmComments }
async function scoreAllEssays(detailStr, testType) {
  if (!LLM_CONFIG.enabled || !detailStr) return null;

  // 解析答题详情，提取每道题的信息
  // 格式: 第N题（场景描述）【得分原分/满分】答题：内容；要点：...
  const regex = /第(\d+)题（(.+?)）【得分(\d+)\/(\d+)】答题：([\s\S]*?)(?=；要点：)/g;
  const questions = [];
  let match;
  while ((match = regex.exec(detailStr)) !== null) {
    const num = parseInt(match[1]);
    const scenario = match[2];
    const maxScore = parseInt(match[4]); // 满分已经在答题详情里
    const userAnswer = match[5].trim();
    questions.push({ num, scenario, maxScore, userAnswer });
  }

  if (questions.length === 0) return null;

  let totalLLMScore = 0;
  const newDetails = [];
  const llmComments = [];

  for (const q of questions) {
    try {
      // 查找标准答案，传入 LLM 评分
      const scenarioId = getScenarioId(q.scenario);
      const refData = EXAM_DATA[scenarioId];
      const standardAnswer = refData ? refData.standardAnswer : '';

      const result = await scoreEssayWithLLM(q.scenario, q.maxScore, q.userAnswer, standardAnswer);
      totalLLMScore += result.totalScore;

      let extra = '';
      if (standardAnswer) {
        extra = `；参考答案：${standardAnswer.trim().replace(/\n/g, ' ')}`;
      }

      // 构建新的答题详情（替换分数 + 添加参考答案）
      newDetails.push(`第${q.num}题（${q.scenario}）【得分${result.totalScore}/${q.maxScore}】答题：${q.userAnswer}${extra}`);

      llmComments.push(`第${q.num}题：${result.comment || ''}`);
      log(`[LLM] ✓ 第${q.num}题 ${q.scenario}: ${result.totalScore}/${q.maxScore}分`);
    } catch (e) {
      logError(`[LLM] ✗ 第${q.num}题评分失败: ${e.message}`);
      // 保留原分数
      newDetails.push(`第${q.num}题（${q.scenario}）【保留原始分】答题：${q.userAnswer}`);
    }
  }

  if (newDetails.length === 0) return null;

  return {
    ok: true,
    essayScore: totalLLMScore,
    newDetail: newDetails.join('；'),
    llmComments: llmComments.join('；'),
  };
}

// ====== Token 管理：优先使用缓存 token，其次 lark-cli ======
let userAccessToken = config.userAccessToken || '';
let tokenSource = 'config';

// 如果 config.json 中没有 token，尝试从 token-cache.json 读取
if (!userAccessToken) {
  try {
    if (fs.existsSync(TOKEN_CACHE_PATH)) {
      const tokenCache = JSON.parse(fs.readFileSync(TOKEN_CACHE_PATH, 'utf-8'));
      if (tokenCache.accessToken) {
        // 检查 token 是否过期（提前 10 分钟过期）
        let isExpired = false;
        if (tokenCache.expiresAt) {
          const expireTime = new Date(tokenCache.expiresAt).getTime();
          const now = Date.now();
          if (expireTime - now < 10 * 60 * 1000) {
            isExpired = true;
          }
        }
        if (!isExpired) {
          userAccessToken = tokenCache.accessToken;
          tokenSource = 'token-cache';
        } else {
          log('[Token] token-cache.json 中的 token 已过期，将尝试使用 lark-cli');
        }
      }
    }
  } catch (e) {
    log('[Token] 读取 token-cache.json 失败:', e.message);
  }
}

const USE_LARK_CLI = !USE_APP_TOKEN && !userAccessToken;
const USER_ACCESS_TOKEN = userAccessToken;

if (USE_APP_TOKEN) {
  log('[模式] 使用应用自铸 token（tenant_access_token，自动续期，直接 HTTP 调用）');
} else if (USE_LARK_CLI) {
  log('[模式] 使用 lark-cli 调用飞书 API（自动管理 token）');
} else {
  log(`[模式] 使用直接 HTTP 调用飞书 API（来源: ${tokenSource}）`);
}

// 每次调用前读取 token-cache.json 的最新有效令牌（定时任务负责刷新），用于覆盖环境变量或启动时缓存的旧令牌
function loadFreshToken() {
  try {
    if (!fs.existsSync(TOKEN_CACHE_PATH)) return null;
    const cache = JSON.parse(fs.readFileSync(TOKEN_CACHE_PATH, 'utf-8'));
    if (!cache.accessToken) return null;
    if (cache.expiresAt) {
      const expireTime = new Date(cache.expiresAt).getTime();
      if (expireTime - Date.now() < 10 * 60 * 1000) return null; // 提前10分钟视为过期
    }
    return cache.accessToken;
  } catch (e) {
    return null;
  }
}

// 缓存的考试名称（启动时自动获取）
let cachedExamName = null;

// 字段名映射
const FIELD_NAMES = {
  name: '姓名',
  employeeId: '手机号',
  submitTime: '提交时间',
  testType: '试卷类型',
  examName: '考试名称',
  totalScore: '总分',
  passStatus: '是否及格',
  singleScore: '单选题得分',
  multiScore: '多选题得分',
  judgeScore: '判断题得分',
  essayScore: '简答题得分',
  detail: '答题详情',
  rank: '排名',
};

// ====== 飞书 API 调用 ======
function feishuApi(method, apiPath, body) {
  if (USE_LARK_CLI) {
    return feishuApiViaLarkCli(method, apiPath, body);
  }
  return feishuApiDirect(method, apiPath, body);
}

// 通过 lark-cli 调用飞书 API（自动管理 token）
function feishuApiViaLarkCli(method, apiPath, body) {
  return new Promise((resolve, reject) => {
    const args = ['api', method, apiPath, '--as', 'user', '--json'];
    if (body) {
      args.push('--data', JSON.stringify(body));
    }

    const env = { ...process.env };
    env.LARKSUITE_CLI_NO_UPDATE_NOTIFIER = '1';
    env.LARKSUITE_CLI_NO_SKILLS_NOTIFIER = '1';

    execFile(LARK_CLI_PATH, args, { env, maxBuffer: 10 * 1024 * 1024, encoding: 'utf8' }, (error, stdout, stderr) => {
      const output = (stdout && stdout.trim()) ? stdout : stderr;
      
      try {
        // Find the first { in the output
        const jsonStart = output.indexOf('{');
        if (jsonStart === -1) {
          reject(new Error(`lark-cli output is not JSON: ${output.substring(0, 200)}`));
          return;
        }
        
        const result = JSON.parse(output.substring(jsonStart));
        
        if (result.ok) {
          // Convert lark-cli format to original API format
          resolve({
            status: 200,
            data: {
              code: 0,
              msg: 'success',
              data: result.data,
            },
          });
        } else {
          resolve({
            status: error && error.code ? 500 : 200,
            data: {
              code: result.error && result.error.code ? result.error.code : -1,
              msg: result.error && result.error.message ? result.error.message : (error ? error.message : 'Unknown error'),
              error: result.error,
            },
          });
        }
      } catch (e) {
        reject(new Error(`Failed to parse lark-cli output: ${e.message}\nOutput: ${(stdout || stderr || '').substring(0, 500)}`));
      }
    });
  });
}

// 直接 HTTP 调用飞书 API（应用自铸 token 或用户 token）
async function feishuApiDirect(method, apiPath, body) {
  const data = body ? JSON.stringify(body) : null;
  // 应用模式：每次都用自铸的应用 token（永不过期，自动续期）；否则回落 token 缓存/启动缓存
  const bearerToken = await getBearerToken();
  const options = {
    hostname: 'open.feishu.cn',
    path: apiPath,
    method: method,
    headers: {
      'Authorization': `Bearer ${bearerToken}`,
      'Content-Type': 'application/json',
    },
  };
  if (data) options.headers['Content-Length'] = Buffer.byteLength(data);

  return new Promise((resolve, reject) => {
    const req = https.request(options, (res) => {
      let respData = '';
      res.on('data', chunk => respData += chunk);
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, data: JSON.parse(respData) });
        } catch (e) {
          resolve({ status: res.statusCode, data: respData });
        }
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

// 从 Wiki URL 中提取 token
function extractWikiToken(url) {
  if (!url) return null;
  const match = url.match(/\/wiki\/([a-zA-Z0-9]+)/);
  if (match) return match[1];
  if (/^[a-zA-Z0-9]+$/.test(url)) return url;
  return null;
}

// ====== lark-cli 调用辅助 ======
const LARK_CLI_RETRY_TIMES = 3;
const LARK_CLI_RETRY_DELAY = 5000; // 5秒

function runLarkCli(args, retryCount = 0) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env };
    env.LARKSUITE_CLI_NO_UPDATE_NOTIFIER = '1';
    env.LARKSUITE_CLI_NO_SKILLS_NOTIFIER = '1';

    // 让 lark-cli 使用自身存储的授权身份（俞洲用户 token，含 offline_access，每次调用自动续期）。
    // 必须清除连接器注入的 app/token 环境变量，避免覆盖成错误身份；不再用 token-cache 覆盖。
    for (const k of ['LARKSUITE_CLI_APP_ID', 'LARKSUITE_CLI_USER_ACCESS_TOKEN', 'LARKSUITE_CLI_APP_SECRET']) {
      delete env[k];
    }

    // Use execFile with args array to avoid shell quoting issues
    execFile(LARK_CLI_PATH, args, { env, maxBuffer: 10 * 1024 * 1024, encoding: 'utf8' }, (error, stdout, stderr) => {
      // lark-cli outputs JSON to stdout on success, stderr on error
      // But sometimes it outputs to stderr even on success, so check both
      const output = (stdout && stdout.trim()) ? stdout : stderr;
      
      if (!output || !output.trim()) {
        reject(new Error('lark-cli produced no output'));
        return;
      }
      
      try {
        // Find the first { in the output (skip any non-JSON prefix)
        const jsonStart = output.indexOf('{');
        if (jsonStart === -1) {
          reject(new Error(`lark-cli output is not JSON: ${output.substring(0, 200)}`));
          return;
        }
        
        const jsonStr = output.substring(jsonStart);
        const result = JSON.parse(jsonStr);
        
        if (result.ok) {
          resolve(result.data);
        } else {
          const errMsg = result.error && result.error.message ? result.error.message : 'lark-cli command failed';
          // 检测 token 过期 → 自动重试（重试期间可能已重新授权获得新 token）
          if (/token.?expire|expired/i.test(errMsg)) {
            if (retryCount < LARK_CLI_RETRY_TIMES) {
              logError(`[Token] 检测到 token 过期，${LARK_CLI_RETRY_DELAY/1000}秒后重试(${retryCount+1}/${LARK_CLI_RETRY_TIMES})...`);
            setTimeout(() => {
              resolve(runLarkCli(args, retryCount + 1));
            }, LARK_CLI_RETRY_DELAY);
            return;
          }
          // 不再 exit(42) 自杀：提交数据由队列保留并后台自动补写，服务器保持运行继续接新提交
          logError('[Token] 重试耗尽，本次请求由提交队列保留并稍后自动补写（服务器不退出）');
          reject(new Error(errMsg));
          }
          reject(new Error(errMsg));
        }
      } catch (e) {
        reject(new Error(`Failed to parse lark-cli output: ${e.message}\nOutput: ${output.substring(0, 300)}`));
      }
    });
  });
}

// ====== 自动获取考试名称（从飞书文档标题）======
async function fetchExamName() {
  const token = extractWikiToken(DOC_URL);
  if (!token) {
    log('[考试名称] 无法从 config.json 的 docUrl 提取 wiki token，使用默认名称');
    cachedExamName = '考试';
    return;
  }

  try {
    if (USE_LARK_CLI) {
      const data = await runLarkCli([
        'wiki', '+node-get',
        '--node-token', DOC_URL,
        '--json'
      ]);
      if (data && data.title) {
        cachedExamName = data.title;
        log(`[考试名称] 已从文档获取: "${cachedExamName}"`);
        return;
      }
      log('[考试名称] 获取文档标题失败: 返回数据格式异常');
    } else {
      const result = await feishuApi('GET', `/open-apis/wiki/v2/spaces/get_node?token=${token}`);
      if (result.status === 200 && result.data.code === 0 && result.data.data && result.data.data.node) {
        cachedExamName = result.data.data.node.title;
        log(`[考试名称] 已从文档获取: "${cachedExamName}"`);
        return;
      }
      log(`[考试名称] 获取文档标题失败: HTTP ${result.status}, code=${result.data.code}, msg=${result.data.msg || ''}`);
    }
  } catch (e) {
    log(`[考试名称] 获取文档标题异常: ${e.message}`);
  }
  cachedExamName = '考试';
}

// ====== 写入考试记录 ======
async function writeRecord(data) {
  const now = new Date();
  const submitTime = now.getTime(); // 飞书多维表格的日期字段接受时间戳（毫秒）

  const passStatus = data.totalScore >= PASS_SCORE ? '及格' : '不及格';
  const testType = data.testType || 'A卷';
  const examName = data.examName || cachedExamName || '考试';

  const fields = {
    [FIELD_NAMES.name]: data.name || '',
    [FIELD_NAMES.employeeId]: data.employeeId || '',
    [FIELD_NAMES.submitTime]: submitTime,
    [FIELD_NAMES.testType]: testType,
    [FIELD_NAMES.examName]: examName,
    [FIELD_NAMES.totalScore]: data.totalScore || 0,
    [FIELD_NAMES.passStatus]: passStatus,
    [FIELD_NAMES.singleScore]: data.singleScore || 0,
    [FIELD_NAMES.multiScore]: data.multiScore || 0,
    [FIELD_NAMES.judgeScore]: data.judgeScore || 0,
    [FIELD_NAMES.essayScore]: data.essayScore || 0,
    [FIELD_NAMES.detail]: data.detail || '',
  };

  if (USE_LARK_CLI) {
    try {
      // lark-cli 日期字段使用字符串格式
      const larkFields = { ...fields };
      const nowStr = now.getFullYear() + '-' + 
        String(now.getMonth() + 1).padStart(2, '0') + '-' + 
        String(now.getDate()).padStart(2, '0') + ' ' +
        String(now.getHours()).padStart(2, '0') + ':' +
        String(now.getMinutes()).padStart(2, '0') + ':' +
        String(now.getSeconds()).padStart(2, '0');
      larkFields[FIELD_NAMES.submitTime] = nowStr;
      
      const fieldsJson = JSON.stringify(larkFields);
      const result = await runLarkCli([
        'base', '+record-upsert',
        '--base-token', BASE_TOKEN,
        '--table-id', TABLE_ID,
        '--json', fieldsJson,
        '--as', 'user'
      ]);
      
      if (result && result.record) {
        // 处理标准格式：result.record 包含 record_id
        if (result.record.record_id) {
          return { ok: true, data: { record: { record_id: result.record.record_id, fields: larkFields } } };
        }
        // 处理 +record-upsert 格式：result.record 包含 record_id_list
        if (result.record.record_id_list && result.record.record_id_list.length > 0) {
          const record_id = result.record.record_id_list[0];
          return { ok: true, data: { record: { record_id, fields: larkFields } } };
        }
        return { ok: true, data: { record: result.record } };
      }
      // 尝试不同的返回格式
      if (result && result.record_id) {
        return { ok: true, data: { record: { record_id: result.record_id, fields: larkFields } } };
      }
      // 处理直接返回 record_id_list 的情况
      if (result && result.record_id_list && result.record_id_list.length > 0) {
        const record_id = result.record_id_list[0];
        return { ok: true, data: { record: { record_id, fields: larkFields } } };
      }
      logError('[writeRecord] lark-cli 返回格式异常:', JSON.stringify(result).substring(0, 200));
      return { ok: false, error: { message: '写入失败：返回格式异常' } };
    } catch (e) {
      logError('[writeRecord] 错误:', e.message);
      return { ok: false, error: { message: e.message || '写入失败' } };
    }
  }

  const result = await feishuApi('POST', `/open-apis/bitable/v1/apps/${BASE_TOKEN}/tables/${TABLE_ID}/records`, { fields });

  if (result.status === 200 && result.data.code === 0) {
    return { ok: true, data: { record: result.data.data.record } };
  }

  logError('[writeRecord] 错误:', JSON.stringify(result.data).substring(0, 300));
  return { ok: false, error: { message: result.data.msg || '写入失败' } };
}

// ====== 获取排行榜（按考试名称和试卷类型筛选，支持多考试）======
async function getRanking(examName, testType) {
  const targetExamName = examName || cachedExamName;
  const targetTestType = testType || '';

  if (USE_LARK_CLI) {
    try {
      const data = await runLarkCli([
        'base', '+record-list',
        '--base-token', BASE_TOKEN,
        '--table-id', TABLE_ID,
        '--limit', '200',
        '--json',
        '--as', 'user'
      ]);
      
      // lark-cli 返回格式：data(二维数组), fields(字段名数组), record_id_list(记录ID数组)
      const fieldNames = data.fields || [];
      const recordsData = data.data || [];
      const recordIds = data.record_id_list || [];
      
      // 转换为标准格式
      const allItems = recordsData.map((row, idx) => {
        const fields = {};
        fieldNames.forEach((name, fIdx) => {
          fields[name] = row[fIdx];
        });
        return {
          record_id: recordIds[idx],
          fields: fields
        };
      });
      
      // 只保留指定考试的记录
      let items = allItems.filter(item => {
        const recordExamName = item.fields[FIELD_NAMES.examName];
        // 单选/多选字段可能返回数组
        const examNameVal = Array.isArray(recordExamName) ? recordExamName[0] : recordExamName;
        return examNameVal && examNameVal === targetExamName;
      });

      // 按试卷类型筛选
      if (targetTestType) {
        items = items.filter(item => {
          const recordTestType = item.fields[FIELD_NAMES.testType];
          const testTypeVal = Array.isArray(recordTestType) ? recordTestType[0] : recordTestType;
          return testTypeVal && testTypeVal === targetTestType;
        });
      }
      
      // 按总分降序排序
      items.sort((a, b) => {
        const sa = Number(a.fields[FIELD_NAMES.totalScore]) || 0;
        const sb = Number(b.fields[FIELD_NAMES.totalScore]) || 0;
        return sb - sa;
      });
      
      const records = items.map((item, i) => ({
        recordId: item.record_id,
        name: item.fields[FIELD_NAMES.name] || '',
        employeeId: item.fields[FIELD_NAMES.employeeId] || '',
        totalScore: item.fields[FIELD_NAMES.totalScore] || 0,
        testType: (Array.isArray(item.fields[FIELD_NAMES.testType]) ? item.fields[FIELD_NAMES.testType][0] : item.fields[FIELD_NAMES.testType]) || '',
        passStatus: (Array.isArray(item.fields[FIELD_NAMES.passStatus]) ? item.fields[FIELD_NAMES.passStatus][0] : item.fields[FIELD_NAMES.passStatus]) || '',
        submitTime: item.fields[FIELD_NAMES.submitTime] || '',
        rank: i + 1,
      }));
      
      return { ok: true, data: { records, examName: targetExamName, testType: targetTestType } };
    } catch (e) {
      logError('[getRanking] 错误:', e.message);
      return { ok: false, error: { message: e.message || '获取排行榜失败' } };
    }
  }

  const result = await feishuApi('GET', `/open-apis/bitable/v1/apps/${BASE_TOKEN}/tables/${TABLE_ID}/records?page_size=500`);

  if (result.status === 200 && result.data.code === 0) {
    const allItems = result.data.data.items || [];
    // 只保留指定考试的记录
    let items = allItems.filter(item => {
      const recordExamName = item.fields[FIELD_NAMES.examName];
      return recordExamName && recordExamName === targetExamName;
    });
    // 按试卷类型筛选
    if (targetTestType) {
      items = items.filter(item => {
        const recordTestType = item.fields[FIELD_NAMES.testType];
        const testTypeVal = Array.isArray(recordTestType) ? recordTestType[0] : recordTestType;
        return testTypeVal && testTypeVal === targetTestType;
      });
    }
    // 客户端按总分降序排序
    items.sort((a, b) => {
      const sa = Number(a.fields[FIELD_NAMES.totalScore]) || 0;
      const sb = Number(b.fields[FIELD_NAMES.totalScore]) || 0;
      return sb - sa;
    });
    const records = items.map((item, i) => ({
      recordId: item.record_id,
      name: (item.fields[FIELD_NAMES.name]) || '',
      employeeId: (item.fields[FIELD_NAMES.employeeId]) || '',
      totalScore: (item.fields[FIELD_NAMES.totalScore]) || 0,
      testType: (item.fields[FIELD_NAMES.testType]) || '',
      passStatus: (item.fields[FIELD_NAMES.passStatus]) || '',
      submitTime: (item.fields[FIELD_NAMES.submitTime]) || '',
      rank: i + 1,
    }));

    return { ok: true, data: { records, examName: targetExamName, testType: targetTestType } };
  }

  logError('[getRanking] 错误:', JSON.stringify(result.data).substring(0, 300));
  return { ok: false, error: { message: result.data.msg || '获取排行榜失败' } };
}

// ====== 更新排名（按考试名称和试卷类型分别更新）======
async function updateRanking(examName) {
  const targetExamName = examName || cachedExamName;

  // 分别更新 A卷 和 B卷 的排名
  for (const type of ['A卷', 'B卷']) {
    const ranking = await getRanking(targetExamName, type);
    if (!ranking.ok || !ranking.data || !ranking.data.records) continue;

    if (USE_LARK_CLI) {
      try {
        // 逐条更新排名
        for (const record of ranking.data.records) {
          const fieldsJson = JSON.stringify({ [FIELD_NAMES.rank]: record.rank });
          await runLarkCli([
            'base', '+record-upsert',
            '--base-token', BASE_TOKEN,
            '--table-id', TABLE_ID,
            '--record-id', record.recordId,
            '--json', fieldsJson,
            '--as', 'user'
          ]);
        }
        log(`[排名] 已更新「${targetExamName} - ${type}」${ranking.data.records.length} 条记录的排名`);
      } catch (e) {
        logError('[排名] 更新失败:', e.message);
      }
      continue;
    }

    for (const record of ranking.data.records) {
      await feishuApi('PUT', `/open-apis/bitable/v1/apps/${BASE_TOKEN}/tables/${TABLE_ID}/records/${record.recordId}`, {
        fields: { [FIELD_NAMES.rank]: record.rank },
      });
    }
    log(`[排名] 已更新「${targetExamName} - ${type}」${ranking.data.records.length} 条记录的排名`);
  }
}

// ====== HTTP 服务器 ======
const server = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.writeHead(200);
    res.end();
    return;
  }

  const parsedUrl = new URL(req.url, `http://localhost:${PORT}`);

  // API: 提交考试结果
  if (req.method === 'POST' && parsedUrl.pathname === '/submit') {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', async () => {
      try {
        const data = JSON.parse(body);
        // 日志记录完整答题详情与分值（剥掉题库冗余块），便于事后从日志还原整场作答
        const _logD = extractBankDetail(data.detail || '').cleanDetail;
        log(`[提交] ${data.name}(${data.employeeId}) - ${data.testType} - 总分${data.totalScore} 简答${data.essayScore || 0}分 | 详情: ${_logD || '(无)'}`);

        // 先全量落盘（含答题明细/题库），写表成功后再移除，失败保留并在后台补写，确保不丢
        data._id = getUid();
        journalAppend(data);

        try {
          const out = await processAndFinishSubmission(data);
          journalRemoveById(data._id);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            ok: true,
            message: '提交成功！',
            recordId: out.recordId,
          }));
        } catch (e) {
          logError(`[提交] 写入失败，已入队稍后自动补写: ${e.message}`);
          enqueueRetry(data);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            ok: true,
            queued: true,
            message: '已接收，正在自动重试写入',
            error: e.message,
          }));
        }
      } catch (e) {
        logError('[错误] 解析请求失败:', e.message);
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Invalid request body' }));
      }
    });
    return;
  }

  // API: 获取考试名称
  if (req.method === 'GET' && parsedUrl.pathname === '/exam-name') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      ok: true,
      examName: cachedExamName || '考试',
      source: cachedExamName ? 'document' : 'default',
    }));
    return;
  }

  // API: 获取排行榜（支持按考试名称和试卷类型筛选）
  if (req.method === 'GET' && parsedUrl.pathname === '/ranking') {
    const queryExamName = parsedUrl.searchParams.get('examName');
    const queryTestType = parsedUrl.searchParams.get('testType');
    getRanking(queryExamName, queryTestType).then(result => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result));
    }).catch(e => {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: e.message }));
    });
    return;
  }

  // 静态文件服务
  let filePath = parsedUrl.pathname;
  if (filePath === '/' || filePath === '') {
    filePath = '/index.html';
  }

  const safePath = path.normalize(filePath).replace(/^\/+/, '');
  if (!safePath.endsWith('.html') || safePath.includes('..')) {
    res.writeHead(404);
    res.end('Not Found');
    return;
  }

  const fullPath = path.join(__dirname, safePath);
  try {
    const content = fs.readFileSync(fullPath, 'utf-8');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(content);
  } catch (e) {
    res.writeHead(404);
    res.end('Not Found');
  }
});

server.listen(PORT, '0.0.0.0', () => {
  log('==========================================');
  log('  考试系统 - 本地中继服务器');
  log('==========================================');
  log(`  本地地址: http://localhost:${PORT}`);
  log('==========================================');
  log(`  POST /submit    - 提交考试结果`);
  log(`  GET  /ranking   - 获取排行榜`);
  log(`  GET  /exam-name - 获取考试名称`);
  log(`  成绩单自动生成: 已启用 (所有试卷)`);
  if (LLM_CONFIG.enabled) {
    log(`  语义评分: 已启用 (${LLM_CONFIG.model})`);
  }
  log('==========================================');
  log(`  成绩表: ${TABLE_ID}`);
  log(`  文档: ${DOC_URL || '(未配置)'}`);
  log('==========================================');

  fetchExamName().then(() => {
    log('  启动成功！请保持此窗口运行');
    log('  关闭此窗口 = 停止服务');
    log('==========================================');
  });

  // 启动后重放可能残留的待补写提交（上次运行写表失败但未及重试的情况）
  setImmediate(() => {
    const pending = loadPending();
    if (pending.length) {
      log(`[队列] 启动时发现 ${pending.length} 条待补写提交，开始后台重放...`);
      pending.forEach(enqueueRetry);
    }
  });
});