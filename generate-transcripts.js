const PDFDocument = require('pdfkit');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

// ===== Configuration =====
const CONFIG = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8'));
const LARK_CLI = CONFIG.larkCliPath;
const BASE_TOKEN = CONFIG.baseToken;
const TABLE_ID = CONFIG.tableId;
const FIELD_NAME_成绩单 = '成绩单'; // will be resolved to ID
const FIELD_ID_答题详情 = 'fldU2DIBwp'; // 答题详情 field ID
const FIELD_ID_姓名 = 'fldAxz8XdO'; // 姓名 field ID
const FIELD_ID_总分 = 'fld2wbNQOS'; // 总分 field ID
const FIELD_ID_是否及格 = 'fld5xpQnbn'; // 是否及格 field ID
const FIELD_ID_考试名称 = 'fldPMmBzqk'; // 考试名称 field ID
const FIELD_ID_提交时间 = 'fld7zcMLsG'; // 提交时间 field ID
const FIELD_ID_记录ID = 'record_id'; // special
const FONT_PATH = 'C:\\Windows\\Fonts\\simfang.ttf';
const FONT_BOLD_PATH = 'C:\\Windows\\Fonts\\simhei.ttf';
const OUTPUT_DIR = path.join(__dirname, 'transcripts');

// ===== Exam Question Data (reference) =====
const EXAM_DATA = {
  '售前1.1': {
    standardAnswer: '1. 询问宝宝身高体重，获取精准数据\n2. 给出具体数值，不使用模糊词\n3. 发送实拍参照图，标注尺寸刻度\n4. 确认尺寸合适，解答疑虑\n5. 引导下单，说明库存情况',
    question: '请写出处理"尺寸/规格查询"场景的话术规范步骤。'
  },
  '售前1.2': {
    standardAnswer: '1. 说明产品使用材质名称及等级\n2. 出示3C认证证书及相关检测报告\n3. 对比普通材质，突出安全优势\n4. 强调食品级安全，无毒无味无BPA\n5. 引导下单，发送检测报告链接',
    question: '请写出处理"材质/安全性咨询"场景的话术规范步骤。'
  },
  '售前1.3': {
    standardAnswer: '1. 询问宝宝月龄，匹配发育阶段\n2. 介绍对应月龄的适用功能\n3. 发送功能演示视频\n4. 说明玩法亮点和教育价值\n5. 引导下单，强调功能适用性',
    question: '请写出处理"功能/玩法咨询"场景的话术规范步骤。'
  },
  '售前1.4': {
    standardAnswer: '1. 确认宝宝月龄和身高数据\n2. 给出明确适用范围，标明上下限\n3. 说明可调节设计，延长使用周期\n4. 发送同龄宝宝使用参照图\n5. 引导下单，强调性价比',
    question: '请写出处理"适用年龄/身高咨询"场景的话术规范步骤。'
  },
  '售前2.1': {
    standardAnswer: '1. 确认客户购买意向和数量\n2. 守住基础价格，不急于让步\n3. 分步释放优惠，制造让利感\n4. 用赠品补位，弥补价格差距\n5. 促单收口，强调优惠限时',
    question: '请写出处理"直接议价"场景的话术规范步骤。'
  },
  '售前2.2': {
    standardAnswer: '1. 确认订单金额和已享受优惠\n2. 评估赠品成本，设定释放上限\n3. 分步释放赠品，不一次给满\n4. 强调赠品价值和稀缺性\n5. 促单收口，限定赠品时效',
    question: '请写出处理"赠品索取"场景的话术规范步骤。'
  },
  '售前2.3': {
    standardAnswer: '1. 确认客户对比来源和具体链接\n2. 解释价格差异的具体原因\n3. 强调品质和材质差异\n4. 出示3C认证和检测报告\n5. 促单收口，突出安全价值',
    question: '请写出处理"价格差异质疑"场景的话术规范步骤。'
  },
  '售前2.4': {
    standardAnswer: '1. 确认客户购买数量和需求\n2. 计算多件优惠金额\n3. 说明满减规则和适用条件\n4. 追加赠品提升吸引力\n5. 促单收口，提供分开发货方案',
    question: '请写出处理"多件优惠"场景的话术规范步骤。'
  },
  '售前3.1': {
    standardAnswer: '1. 确认客户对比的两款产品\n2. 分析两款核心差异点\n3. 给出明确推荐，不模棱两可\n4. 说明推荐理由和使用场景\n5. 促单收口，突出推荐款优势',
    question: '请写出处理"同店对比"场景的话术规范步骤。'
  },
  '售前3.2': {
    standardAnswer: '1. 询问客户主要使用场景\n2. 根据场景推荐适配款式\n3. 说明推荐理由和场景痛点解决\n4. 发送场景实拍使用图\n5. 促单收口，强调场景匹配度',
    question: '请写出处理"场景化推荐"场景的话术规范步骤。'
  },
  '售前4.1': {
    standardAnswer: '1. 确认客户下单时间和付款状态\n2. 告知明确发货时效和截止时间\n3. 说明加急方案和优先备注\n4. 跟进发货进度，主动反馈\n5. 发货后通知快递单号',
    question: '请写出处理"发货时效"场景的话术规范步骤。'
  },
  '售前4.2': {
    standardAnswer: '1. 确认收货地址和偏远地区情况\n2. 说明默认快递公司和时效\n3. 告知包邮政策及偏远地区补邮规则\n4. 提供快递升级方案（顺丰加急）\n5. 促单收口，确认快递选择',
    question: '请写出处理"快递方式咨询"场景的话术规范步骤。'
  },
  '售前5.1': {
    standardAnswer: '1. 确认新地址：请客户提供完整的新收货地址\n2. 核实未发货：在系统中查询订单状态\n3. 执行修改：在订单管理系统中更新地址信息\n4. 确认结果：向客户复述修改后的完整地址\n5. 告知发货安排：说明预计发货和到货时间',
    question: '请写出处理"地址修改"场景的话术规范步骤。'
  },
  '售前5.2': {
    standardAnswer: '1. 确认新规格：请客户说明目标规格\n2. 核实库存：查询目标规格库存情况\n3. 执行修改：更新规格信息，处理差价\n4. 确认结果：复述修改后的规格及价格\n5. 告知发货安排：说明新规格发货时间',
    question: '请写出处理"规格修改"场景的话术规范步骤。'
  },
  '售前6.1': {
    standardAnswer: '1. 等待10分钟，给客户自行决策的空间\n2. 关怀式询问，了解客户是否有疑虑\n3. 解答疑虑：针对客户疑问耐心解答\n4. 制造紧迫感，激发购买动力\n5. 引导付款，可搭配限时福利',
    question: '请写出处理"拍下未付"场景的话术规范步骤。'
  },
  '售前6.2': {
    standardAnswer: '1. 识别犹豫：通过客户行为识别犹豫信号\n2. 主动询问原因：引导客户表达真实想法\n3. 针对性解答：根据客户顾虑给出精准解答\n4. 给限时优惠：降低决策门槛\n5. 挽留：强调产品价值和服务保障',
    question: '请写出处理"犹豫离开"场景的话术规范步骤。'
  },
  '售前7.1': {
    standardAnswer: '1. 核实库存：在系统中查询实时库存情况\n2. 有货促单：告知现货可发，引导下单\n3. 缺货给替代：主动推荐同类型替代产品\n4. 约定补货通知：补货后第一时间通知客户\n5. 跟进：到货后主动联系客户提醒下单',
    question: '请写出处理"库存查询与补货通知"场景的话术规范步骤。'
  },
  '售前7.2': {
    standardAnswer: '1. 确认活动类型：明确客户咨询的具体活动类型\n2. 解释规则：用简洁清晰的语言说明参与条件\n3. 计算优惠：帮客户计算实际到手价格\n4. 说明时效：告知活动起止时间\n5. 促单：突出性价比引导客户下单',
    question: '请写出处理"大促活动规则咨询"场景的话术规范步骤。'
  },
  '售前8.1': {
    standardAnswer: '1. 告知7天无理由退换货政策\n2. 说明退换条件（不影响二次销售等）\n3. 强调质量问题来回运费由商家承担\n4. 消除顾虑：针对客户具体顾虑逐一解答\n5. 促单：引导客户放心下单',
    question: '请写出处理"退换货政策咨询"场景的话术规范步骤。'
  },
  '售前8.2': {
    standardAnswer: '1. 告知质保期限：明确告知产品质保期限\n2. 说明保修范围：详细说明质保覆盖范围\n3. 强调终身维修：质保期满后仍提供有偿维修\n4. 出示认证：提及3C认证等安全认证\n5. 促单：引导客户放心下单',
    question: '请写出处理"质保期限咨询"场景的话术规范步骤。'
  },
  '售后1.1': {
    standardAnswer: '1. 安抚情绪：表达歉意和理解，让客户感到被重视\n2. 请提供视频：请客户拍摄功能失效的短视频\n3. 确认问题：分析故障原因，确认是产品问题还是操作问题\n4. 给补发/换货方案：确认产品问题后给出方案\n5. 跟进签收：跟进物流，确认问题解决',
    question: '请写出处理"功能失效"售后场景的话术规范步骤。'
  },
  '售后1.2': {
    standardAnswer: '1. 安抚情绪：表达歉意和理解，展现负责态度\n2. 请提供照片：请客户拍摄配件损坏部位清晰照片\n3. 确认损坏部位：确认配件名称、型号和损坏程度\n4. 给补发方案：立即安排补发对应配件\n5. 跟进签收：跟进物流，确认安装使用正常',
    question: '请写出处理"配件损坏/断裂"售后场景的话术规范步骤。'
  },
  '售后1.3': {
    standardAnswer: '1. 安抚情绪：表达歉意，让客户感到商家重视外观品质\n2. 请提供照片：请客户拍摄瑕疵部位的清晰照片\n3. 确认瑕疵程度：判断瑕疵类型和严重程度\n4. 给补偿/换货方案：轻微瑕疵补偿，明显瑕疵换货\n5. 跟进：无论补偿还是换货，均跟进处理结果确保满意',
    question: '请写出处理"外观瑕疵"售后场景的话术规范步骤。'
  },
  '售后1.4': {
    standardAnswer: '1. 主管介入：多重质量问题需升级至主管级别处理\n2. 全面收集问题：详细记录所有问题，逐一拍照或视频留证\n3. 给换新+补偿方案：整台换新并附加补偿\n4. 跟进处理：全程跟进换新流程，及时反馈进度\n5. 满意度回访：问题解决后回访，修复客户关系',
    question: '请写出处理"多重质量问题"售后场景的话术规范步骤。'
  },
  '售后2.1': {
    standardAnswer: '1. 确认破损程度：请客户描述或拍照确认破损情况\n2. 表达歉意：真诚道歉，不推卸责任\n3. 补发或换货：根据破损程度给出方案\n4. 升级包装：告知已反馈仓库升级包装防护\n5. 跟进签收：跟进物流，确认签收时产品完好',
    question: '请写出处理"首次破损"售后场景的话术规范步骤。'
  },
  '售后2.2': {
    standardAnswer: '1. 主管介入：补发后仍破损属严重售后问题\n2. 升级顺丰：将补发快递升级为顺丰等高品质快递\n3. 加固双层包装：增加双层防护确保运输安全\n4. 额外补偿：给予额外补偿弥补客户多次等待\n5. 跟进签收：全程跟踪物流，确认签收时完好无损',
    question: '请写出处理"补发仍破损"售后场景的话术规范步骤。'
  },
  '售后3.1': {
    standardAnswer: '1. 核实物流：查询快递单号物流轨迹\n2. 联系快递：主动联系快递公司排查\n3. 先行补发/退款：不等理赔结果先行处理\n4. 跟进理赔：后续跟进快递理赔流程\n5. 通知客户：补发或退款后第一时间通知',
    question: '请写出处理"快递丢件"售后场景的话术规范步骤。'
  },
  '售后3.2': {
    standardAnswer: '1. 确认漏发内容：请客户说明收到的商品与订单的差异\n2. 核实发货记录：在仓库系统中核实实际发货记录\n3. 补发正确商品：确认后立即补发正确商品\n4. 跟进签收：补发后跟进物流，确认收到正确商品\n5. 反馈仓库：将漏发/错发情况反馈给仓库改进',
    question: '请写出处理"包裹漏发/错发"售后场景的话术规范步骤。'
  },
  '售后4.1': {
    standardAnswer: '1. 请客户描述卡在哪个安装步骤\n2. 发送对应型号的安装教学视频\n3. 视频指导后仍无法安装，安排一对一视频通话\n4. 一对一指导3次仍未解决，直接安排换货\n5. 将安装困难问题反馈至品质部门',
    question: '请写出处理"安装不上"售后场景的话术规范步骤。'
  },
  '售后4.2': {
    standardAnswer: '1. 请客户描述具体卡在哪个拆卸位置\n2. 发送对应型号的拆卸教学视频，标注卡扣按压点\n3. 电话或视频指导拆卸技巧\n4. 指导后仍无法拆卸，安排换货并简化退货流程\n5. 将拆卸困难问题反馈至品质部门，优化卡扣设计',
    question: '请写出处理"拆卸困难"售后场景的话术规范步骤。'
  },
  '售后5.1': {
    standardAnswer: '1. 核实缺失的具体配件名称和数量，核对发货清单\n2. 确认产品型号，匹配对应配件规格\n3. 立即安排补发缺失配件，当天发出无需客户承担费用\n4. 告知预计到达时效，提供快递单号\n5. 跟进配件签收情况，确认正常使用',
    question: '请写出处理"少发配件"售后场景的话术规范步骤。'
  },
  '售后5.2': {
    standardAnswer: '1. 根据订单日期确认产品是否在质保期内\n2. 核实所需补发配件的具体型号和规格\n3. 质保期内免费补发配件，无需客户承担费用\n4. 告知预计到达时效，提供快递单号\n5. 跟进配件签收情况，确认正常使用',
    question: '请写出处理"质保期内补发"售后场景的话术规范步骤。'
  },
  '售后6.1': {
    standardAnswer: '1. 确认产品质量问题，请客户提供照片或视频佐证\n2. 质量问题由商家承担来回运费，客户无需支付\n3. 引导客户走退货流程，安排上门取件\n4. 跟进退款进度，确保退款当天到账\n5. 将质量问题反馈至品质部门，追踪改进',
    question: '请写出处理"质量问题退货"售后场景的话术规范步骤。'
  },
  '售后6.2': {
    standardAnswer: '1. 确认客户退货原因，了解是不喜欢还是不合适\n2. 说明七天无理由退换条件，不影响二次销售即可退\n3. 引导客户走退货流程，安排上门取件\n4. 跟进退款进度，确保退款及时到账并通知客户\n5. 记录退货原因反馈至相关部门，优化产品和描述',
    question: '请写出处理"七天无理由退货"售后场景的话术规范步骤。'
  },
  '售后7.1': {
    standardAnswer: '1. 核实购买价格与当前降价后的价格差额\n2. 确认购买时间是否在价保期内\n3. 符合价保条件立即退差价，当天处理到账\n4. 确认差价已退至客户账户，通知查收\n5. 安抚客户情绪，消除因降价产生的不满',
    question: '请写出处理"店铺降价差价"售后场景的话术规范步骤。'
  },
  '售后7.2': {
    standardAnswer: '1. 耐心向客户解释价保规则，说明适用范围和条件\n2. 区分店铺直接降价和平台优惠券两种情况\n3. 店铺降价在价保期内可退差价，平台券按规则处理\n4. 不符合价保条件的情况给予补偿安抚\n5. 跟进客户对处理结果的满意度，确保情绪平复',
    question: '请写出处理"价保规则争议"售后场景的话术规范步骤。'
  },
  '售后8.1': {
    standardAnswer: '1. 客服主管第一时间介入，亲自接手处理\n2. 承诺2小时内给出明确解决方案\n3. 提供超出客户预期的补偿方案\n4. 跟进客户对方案的满意度，确认彻底解决\n5. 防止客户向平台投诉，将矛盾在店铺内化解',
    question: '请写出处理"投诉平台威胁"售后场景的话术规范步骤。'
  },
  '售后8.2': {
    standardAnswer: '1. 第一时间询问宝宝安危，关心孩子伤情优先于一切\n2. 不推卸责任，诚恳致歉，不找借口不辩解\n3. 请客户先带宝宝就医检查，确保孩子安全第一\n4. 全额承担就医费用及产品退换费用，不设上限\n5. 上报品控部门排查同批次产品，防止类似事件再发',
    question: '请写出处理"孩子受伤"售后场景的话术规范步骤。'
  },
  '售后8.3': {
    standardAnswer: '1. 客服主管介入处理，展现对反复问题的重视\n2. 梳理客户所有历史问题，列出完整问题清单\n3. 一次性给出综合解决方案，避免逐个问题拖延\n4. 提供超额补偿，弥补客户多次沟通的损失\n5. 主管全程跟进到底，确保所有问题彻底解决',
    question: '请写出处理"反复问题累积"售后场景的话术规范步骤。'
  },
  '售后10.1': {
    standardAnswer: '1. 先问宝宝安危：表达真诚关切，确认伤情\n2. 不推卸责任："这是我们的问题，非常抱歉"\n3. 提供安全建议：建议佩戴护具、选择平稳地面\n4. 主动补偿：赠送护具套装或心意金\n5. 跟进回访：确认宝宝情况，确保客户满意',
    question: '请写出处理"轻微擦伤与磕碰"售后场景的话术规范步骤。'
  }
};

// ===== Helper: Parse 答题详情 string (essay format) =====
function parseAnswerDetails(detailStr) {
  if (!detailStr) return [];
  const questions = [];
  // 兼容两种格式：
  // 旧格式：第X题（场景名称）【得分X/X】答题：内容；要点：✓或✗要点1...；第...
  // 新格式：第X题（场景名称）【得分X/X】答题：内容；第...
  const regex = /第(\d+)题（(.+?)）【得分(\d+)\/(\d+)】答题：([\s\S]*?)(?=；第|$)/g;
  let match;
  while ((match = regex.exec(detailStr)) !== null) {
    const num = parseInt(match[1]);
    const scenario = match[2];
    const score = parseInt(match[3]);
    const maxScore = parseInt(match[4]);
    let answer = match[5].trim();
    
    // 去掉末尾的分号（表示下一题开头）
    answer = answer.replace(/；$/, '');
    // 去掉参考答案部分（答题详情中已包含参考答案，不应显示在考生回答里）
    const refIdx = answer.indexOf('；参考答案');
    if (refIdx !== -1) {
      answer = answer.substring(0, refIdx);
    }

    questions.push({
      num,
      scenario,
      score,
      maxScore,
      answer,
      type: 'essay'
    });
  }
  return questions;
}

// ===== A卷多选正确答案查询（答题详情中部分正确时不包含正确答案，从此表补全）=====
const MULTI_CORRECT_A = {
  11: 'A,B,D,E',
  12: 'A,B,C,E',
  13: 'A,B,C',
  14: 'A,B,C,E',
  15: 'A,B,C'
};

// ===== Helper: Parse 答题详情 string (choice format - A卷: 单选/多选/判断) =====
function parseChoiceDetails(detailStr) {
  if (!detailStr) return [];
  const questions = [];
  
  // Try A卷 format first: 第X题（题型）：回答XXX，状态，得X分
  // 第1题（单选）：回答A，正确，得4分
  // 第11题（多选）：回答A,B,D,E，全对，得6分
  // 第1题（判断）：回答错误，正确，得3分
  // 第1题（填空）：回答16:30，正确，得4分 / 回答3节，正确答案3节，得0分
  const regexA = /第(\d+)题（([单选多选判断填空]+)）：回答([^，]+)，(.+?)，得(\d+)分/g;
  let match;
  while ((match = regexA.exec(detailStr)) !== null) {
    const num = parseInt(match[1]);
    const qType = match[2]; // 单选, 多选, 判断, 填空
    const userAnswer = match[3];
    const status = match[4]; // 正确, 错误, 全对, 部分正确（少选）; 填空错误时为 "正确答案X"
    const score = parseInt(match[5]);
    
    const isCorrect = status === '正确' || status === '全对';
    const isPartial = status.includes('部分正确');
    const maxScore = status === '全对' || status === '正确' ? score : 
                     (qType === '多选' ? (status.includes('部分正确') ? 6 : 6) : 
                      qType === '单选' ? 4 : (qType === '填空' ? 4 : 3));
    
    // For multi-select, if partially correct, the maxScore is 6
    // If fully correct, score = maxScore = 6
    // If wrong, score = 0, maxScore = 6
    const actualMaxScore = qType === '多选' ? 6 : (qType === '填空' ? 4 : (qType === '单选' ? 4 : 3));
    
    // Extract correct answer for choice questions
    let correctAnswer = '';
    if (status.startsWith('正确答案')) {
      correctAnswer = status.replace('正确答案', '');
    } else if (isCorrect) {
      correctAnswer = userAnswer;
    } else if (isPartial) {
      // 部分正确时答题详情中不包含完整答案，从查询表补全
      correctAnswer = MULTI_CORRECT_A[num] || '（部分正确，未显示完整答案）';
    }
    
    questions.push({
      num,
      scenario: qType === '单选' ? `单选题` : (qType === '多选' ? `多选题` : (qType === '填空' ? `填空题` : `判断题`)),
      score: score,
      maxScore: actualMaxScore,
      answer: `回答: ${userAnswer}`,
      correctAnswer: correctAnswer,
      keyPoints: [{ matched: isCorrect || isPartial, description: isCorrect ? '回答正确' : (isPartial ? '部分正确（少选）' : '回答错误') }],
      type: 'choice',
      correct: isCorrect,
      status
    });
  }

  // 未作答题型：第X题（单选/多选/判断/填空）：未作答，正确答案X，得0分
  const regexU = /第(\d+)题（([单选多选判断填空]+)）：未作答，正确答案([^，]+)，得(\d+)分/g;
  while ((match = regexU.exec(detailStr)) !== null) {
    const num = parseInt(match[1]);
    const qType = match[2];
    const correctAnswer = match[3];
    const score = parseInt(match[4]);
    const actualMaxScore = qType === '多选' ? 6 : (qType === '填空' ? 4 : (qType === '单选' ? 4 : 3));
    const scenario = qType === '填空' ? '填空题' : (qType === '多选' ? '多选题' : (qType === '单选' ? '单选题' : '判断题'));
    questions.push({
      num,
      scenario,
      score: 0,
      maxScore: actualMaxScore,
      answer: `回答: 未作答`,
      correctAnswer,
      keyPoints: [{ matched: false, description: '未作答' }],
      type: 'choice',
      correct: false,
      status: '未作答'
    });
  }

  if (questions.length > 0) return questions;
  
  // Try B卷 format: 第X题正确(答案:X); 第X题错误(答案:X); 第X题未作答
  const regexB = /第(\d+)题(正确|错误|未作答)\(答案:([^)]+)\)/g;
  while ((match = regexB.exec(detailStr)) !== null) {
    const num = parseInt(match[1]);
    const status = match[2];
    const correctAnswer = match[3];
    const isCorrect = status === '正确';
    
    questions.push({
      num,
      scenario: `选择题`,
      score: isCorrect ? 5 : 0,
      maxScore: 5,
      answer: `正确答案: ${correctAnswer}`,
      correctAnswer: correctAnswer,
      keyPoints: [{ matched: isCorrect, description: isCorrect ? '回答正确' : `回答${status === '错误' ? '错误' : '未作答'}` }],
      type: 'choice',
      correct: isCorrect,
      status
    });
  }
  
  return questions;
}

// ===== Helper: 从答题详情中解析前端附加的题库信息块（题干/选项/答案），并按题号合并到解析结果 =====
function mergeQuestionBank(detailStr, questions, providedBank) {
  let bank = providedBank;
  if (!bank) {
    const m = detailStr.match(/<题库>([^<]+)<\/题库>/);
    if (!m) return questions;
    try {
      bank = JSON.parse(decodeURIComponent(m[1]));
    } catch (e) {
      return questions;
    }
  }
  if (!Array.isArray(bank)) return questions;
  // 题库块按题型分桶，保留题干原始顺序（单1..单N、多1..多N、判1..判N、填1..填N）
  const bankBuckets = { single: [], multi: [], judge: [], fill: [] };
  bank.forEach(function(b) {
    (bankBuckets[b.t] || (bankBuckets[b.t] = [])).push(b);
  });
  // 解析出的题目逐题型分桶（题目类型由解析时的题型名判定）
  const qBuckets = { single: [], multi: [], judge: [], fill: [] };
  questions.forEach(function(q) {
    const sc = q.scenario || '';
    if (sc.indexOf('单选题') === 0 || sc.indexOf('单选') === 0) qBuckets.single.push(q);
    else if (sc.indexOf('多选题') === 0 || sc.indexOf('多选') === 0) qBuckets.multi.push(q);
    else if (sc.indexOf('填空题') === 0 || sc.indexOf('填空') === 0) qBuckets.fill.push(q);
    else qBuckets.judge.push(q);
  });
  // 同题型内按出现顺序逐一配对，覆盖题干/选项/完整答案
  ['single', 'multi', 'judge', 'fill'].forEach(function(t) {
    const bb = bankBuckets[t];
    if (!bb) return;
    qBuckets[t].forEach(function(q, i) {
      const b = bb[i];
      if (!b) return;
      if (b.q) q.scenario = b.q;
      if (Array.isArray(b.o) && b.o.length) q.options = b.o;
      if (b.a) q.correctAnswer = b.a.trim();
    });
  });
  return questions;
}

// ===== Helper: Get scenario ID from question text =====
function getScenarioId(scenario) {
  // Extract like "售前1.1" or "售后1.1" from "售前1.1 尺寸/规格查询"
  const match = scenario.match(/(售前|售后\d*\.?\d*)/);
  if (match) {
    const full = match[1];
    // Try to get the full code like "售前1.1"
    const codeMatch = scenario.match(/(售前|售后)(\d+\.\d+)/);
    if (codeMatch) return codeMatch[1] + codeMatch[2];
  }
  return scenario;
}

// ===== Generate PDF =====
function generatePDF(record, questions, outputPath) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: 50,
      info: {
        Title: `${record.name} - 考试成绩单`,
        Author: '客服培训系统'
      }
    });

    const stream = fs.createWriteStream(outputPath);
    doc.pipe(stream);

    // Register fonts
    doc.registerFont('YaHei', FONT_PATH);
    doc.registerFont('YaHei-Bold', FONT_BOLD_PATH);

    const FONT = 'YaHei';
    const FONT_B = 'YaHei-Bold';
    const PAGE_WIDTH = 595.28;
    const PAGE_HEIGHT = 841.89;
    const MARGIN = 50;
    const CONTENT_WIDTH = PAGE_WIDTH - 2 * MARGIN;
    let y = MARGIN;

    // Colors
    const PRIMARY = '#2563eb';
    const SUCCESS = '#059669';
    const DANGER = '#dc2626';
    const WARNING = '#d97706';
    const MUTED = '#64748b';
    const BORDER = '#e2e8f0';
    const BG = '#f8fafc';

    // ===== Header =====
    // Background bar
    doc.rect(0, 0, PAGE_WIDTH, 120)
      .fill('#1e3a5f');

    doc.fillColor('#ffffff')
      .font(FONT_B, 22)
      .text('考试成绩单', MARGIN, 30, { width: CONTENT_WIDTH, align: 'center' });

    doc.fontSize(11)
      .font(FONT)
      .fillColor('#e2e8f0')
      .text(record.examName, MARGIN, 62, { width: CONTENT_WIDTH, align: 'center' });

    y = 130;

    // ===== Info Section =====
    const infoHeight = record.type === 'choice' ? 90 : 60;
    doc.rect(MARGIN, y, CONTENT_WIDTH, infoHeight)
      .fill(BG);

    doc.fillColor('#1e293b')
      .font(FONT_B, 12);
    
    const infoItems = [
      `姓名：${record.name}`,
      `总分：${record.totalScore}分`,
      `提交时间：${record.submitTime}`,
      `结果：${record.passed ? '及格' : '不及格'}`
    ];

    doc.font(FONT, 10);
    const col1X = MARGIN + 15;
    const col2X = MARGIN + CONTENT_WIDTH / 2 + 15;
    
    doc.fillColor('#1e293b');
    doc.font(FONT, 10).text(infoItems[0], col1X, y + 12);
    doc.font(FONT, 10).text(infoItems[1], col1X, y + 32);
    doc.font(FONT, 10).text(infoItems[2], col2X, y + 12);
    
    const passColor = record.passed ? SUCCESS : DANGER;
    doc.font(FONT_B, 10).fillColor(passColor).text(infoItems[3], col2X, y + 32);

    y += infoHeight + 5;

    // For choice-based exams, show score summary
    if (record.type === 'choice' && record.scoreBreakdown) {
      const sb = record.scoreBreakdown;
      doc.rect(MARGIN, y, CONTENT_WIDTH, 24).fill('#eef2ff');
      doc.fillColor('#1e293b').font(FONT_B, 10)
        .text('得分明细', MARGIN + 10, y + 4, { width: CONTENT_WIDTH - 20 });
      y += 28;

      // Score bars
      const barData = [
        { label: '单选题', score: sb.single, max: sb.singleMax, color: '#2563eb' },
        { label: '多选题', score: sb.multi, max: sb.multiMax, color: '#7c3aed' },
        { label: '判断题', score: sb.judge, max: sb.judgeMax, color: '#059669' },
        { label: '填空题', score: sb.fill, max: sb.fillMax, color: '#ea580c' }
      ];

      for (const b of barData) {
        if (b.max === 0) continue;
        const barWidth = CONTENT_WIDTH - 20;
        const fillWidth = (b.score / b.max) * barWidth;
        
        doc.fillColor('#f1f5f9').rect(MARGIN + 10, y, barWidth, 18).fill();
        doc.fillColor(b.color).rect(MARGIN + 10, y, fillWidth, 18).fill();
        doc.fillColor('#ffffff').font(FONT_B, 9)
          .text(`${b.label} ${b.score}/${b.max}`, MARGIN + 15, y + 3, { width: barWidth - 10 });
        y += 22;
      }
      y += 5;
    }

    // ===== Questions =====
    for (let qi = 0; qi < questions.length; qi++) {
      const q = questions[qi];
      
      // Check if we need new page
      if (y > PAGE_HEIGHT - 180) {
        doc.addPage();
        y = MARGIN;
      }

      // Question header
      const qBgColor = q.score >= q.maxScore ? '#ecfdf5' : (q.score >= q.maxScore * 0.6 ? '#fffbeb' : '#fef2f2');
      doc.rect(MARGIN, y, CONTENT_WIDTH, 28)
        .fill(qBgColor);

      // Question number badge
      doc.rect(MARGIN, y, 28, 28)
        .fill(PRIMARY);
      doc.fillColor('#ffffff')
        .font(FONT_B, 10)
        .text(`第${q.num}题`, MARGIN + 2, y + 6, { width: 24, align: 'center' });

      // Scenario and score
      const scoreColor = q.score >= q.maxScore ? SUCCESS : (q.score >= q.maxScore * 0.6 ? WARNING : DANGER);
      doc.fillColor('#1e293b')
        .font(FONT_B, 10)
        .text(q.scenario, MARGIN + 36, y + 6, { width: CONTENT_WIDTH - 130 });

      doc.fillColor(scoreColor)
        .font(FONT_B, 10)
        .text(`${q.score}/${q.maxScore}分`, MARGIN + CONTENT_WIDTH - 70, y + 6, { width: 60, align: 'right' });

      y += 36;

      // 题目（简答题从EXAM_DATA查询；选择题从题库信息块取题干）
      let questionText = '';
      if (q.type === 'choice') {
        questionText = q.scenario && !/^(单选题|多选题|判断题|选择题)$/.test(q.scenario) ? q.scenario : '';
      } else {
        const scenarioId = getScenarioId(q.scenario);
        const refData = EXAM_DATA[scenarioId];
        if (refData) questionText = refData.question;
      }
      if (questionText) {
        doc.fillColor('#1e293b')
          .font(FONT_B, 9)
          .text('题目：', MARGIN + 5, y);
        y += 14;
        doc.fillColor('#6b7280')
          .font(FONT, 8.5);
        const qLines = doc.heightOfString(questionText, { width: CONTENT_WIDTH - 20, lineGap: 2 });
        if (y + qLines > PAGE_HEIGHT - 80) { doc.addPage(); y = MARGIN; }
        doc.text(questionText, MARGIN + 5, y, { width: CONTENT_WIDTH - 20, lineGap: 2 });
        y += qLines + 10;
      }

      // 选择题选项
      if (q.type === 'choice' && Array.isArray(q.options) && q.options.length) {
        const optText = q.options.join('\n');
        doc.fillColor('#6b7280')
          .font(FONT, 8.5);
        const optLines = doc.heightOfString(optText, { width: CONTENT_WIDTH - 20, lineGap: 2 });
        if (y + optLines > PAGE_HEIGHT - 80) { doc.addPage(); y = MARGIN; }
        doc.text(optText, MARGIN + 5, y, { width: CONTENT_WIDTH - 20, lineGap: 2 });
        y += optLines + 8;
      }

      // 考生回答
      doc.fillColor('#1e293b')
        .font(FONT_B, 9)
        .text('考生回答：', MARGIN + 5, y);

      y += 16;
      doc.fillColor('#334155')
        .font(FONT, 9);
      
      const answerLines = doc.heightOfString(q.answer, { width: CONTENT_WIDTH - 20, lineGap: 2 });
      if (y + answerLines > PAGE_HEIGHT - 80) {
        doc.addPage();
        y = MARGIN;
      }
      doc.text(q.answer, MARGIN + 5, y, { width: CONTENT_WIDTH - 20, lineGap: 2 });
      y += answerLines + 10;

      // 参考答案（仅简答题，从EXAM_DATA查询）
      if (q.type !== 'choice') {
        const scenarioId = getScenarioId(q.scenario);
        const refData = EXAM_DATA[scenarioId];
        if (refData) {
          doc.fillColor('#1e293b')
            .font(FONT_B, 9)
            .text('参考答案：', MARGIN + 5, y);
          y += 14;
          doc.fillColor('#6b7280')
            .font(FONT, 8.5);
          const aLines = doc.heightOfString(refData.standardAnswer, { width: CONTENT_WIDTH - 20, lineGap: 2 });
          if (y + aLines > PAGE_HEIGHT - 80) { doc.addPage(); y = MARGIN; }
          doc.text(refData.standardAnswer, MARGIN + 5, y, { width: CONTENT_WIDTH - 20, lineGap: 2 });
          y += aLines + 10;
        }
      }

      // 正确答案（仅选择题）
      if (q.type === 'choice' && q.correctAnswer && q.correctAnswer.trim()) {
        doc.fillColor('#1e293b')
          .font(FONT_B, 9)
          .text('正确答案：', MARGIN + 5, y);

        y += 16;
        doc.fillColor('#6b7280')
          .font(FONT, 8.5);
        
        const corrLines = doc.heightOfString(q.correctAnswer, { width: CONTENT_WIDTH - 20, lineGap: 2 });
        if (y + corrLines > PAGE_HEIGHT - 80) {
          doc.addPage();
          y = MARGIN;
        }
        doc.text(q.correctAnswer, MARGIN + 5, y, { width: CONTENT_WIDTH - 20, lineGap: 2 });
        y += corrLines + 10;
      }

      // 分隔线
      y += 8;
      if (qi < questions.length - 1) {
        doc.moveTo(MARGIN, y)
          .lineTo(MARGIN + CONTENT_WIDTH, y)
          .strokeColor(BORDER)
          .lineWidth(0.5)
          .stroke();
        y += 8;
      }
    }

    // ===== Footer =====
    doc.fillColor('#94a3b8')
      .font(FONT, 8)
      .text('本成绩单由客服培训系统自动生成', MARGIN, PAGE_HEIGHT - 30, {
        width: CONTENT_WIDTH,
        align: 'center'
      });

    doc.end();
    stream.on('finish', resolve);
    stream.on('error', reject);
  });
}

// ===== Generate transcript for a single record =====
async function generateTranscriptForRecord(recordId, record, fieldIdList, fieldNames, 成绩单FieldId) {
  const 答题详情Index = fieldIdList.indexOf(FIELD_ID_答题详情);
  const 姓名Index = fieldIdList.indexOf(FIELD_ID_姓名);
  const 总分Index = fieldIdList.indexOf(FIELD_ID_总分);
  const 考试名称Index = fieldIdList.indexOf(FIELD_ID_考试名称);
  const 提交时间Index = fieldIdList.indexOf(FIELD_ID_提交时间);
  const 是否及格Index = fieldIdList.indexOf(FIELD_ID_是否及格);

  const detailStr = 答题详情Index >= 0 ? record[答题详情Index] : '';
  const name = 姓名Index >= 0 ? record[姓名Index] || '' : '';
  const totalScore = 总分Index >= 0 ? record[总分Index] || 0 : 0;
  const examName = 考试名称Index >= 0 ? record[考试名称Index] || '' : '';
  const submitTime = 提交时间Index >= 0 ? record[提交时间Index] || '' : '';
  const passedVal = 是否及格Index >= 0 ? record[是否及格Index] : null;
  const passed = passedVal ? (Array.isArray(passedVal) ? passedVal.includes('及格') || passedVal.includes('通过') : passedVal === '及格' || passedVal === '通过') : false;

  if (!detailStr || detailStr.trim() === '') {
    console.log(`跳过记录 ${recordId} (${name}) - 无答题详情`);
    return { skipped: true, reason: '无答题详情' };
  }

  let questions = parseAnswerDetails(detailStr);
  if (questions.length === 0) {
    questions = parseChoiceDetails(detailStr);
  }
  // 用题库信息块（题干/选项/正确答案/解析）补全；优先使用外部传入的题库文件
  questions = mergeQuestionBank(detailStr, questions, extraBank);
  if (questions.length === 0) {
    console.log(`跳过记录 ${recordId} (${name}) - 解析答题详情失败`);
    return { skipped: true, reason: '解析答题详情失败' };
  }

  const safeName = `${examName}_${name}`.replace(/[\\/:*?"<>|]/g, '_');
  const pdfFilename = `${safeName}_${recordId}.pdf`;
  const pdfPath = path.join(OUTPUT_DIR, pdfFilename);

  console.log(`生成成绩单: ${name} - ${examName} (${questions.length}道题)`);

  // Determine if this is a choice-based exam
  const isChoiceExam = questions.length > 0 && questions[0].type === 'choice';
  
  const recordData = {
    name,
    totalScore,
    examName,
    submitTime,
    passed,
    type: isChoiceExam ? 'choice' : 'essay'
  };

  // Calculate score breakdown for choice exams
  if (isChoiceExam) {
    const singleQs = questions.filter(q => q.scenario === '单选题');
    const multiQs = questions.filter(q => q.scenario === '多选题');
    const judgeQs = questions.filter(q => q.scenario === '判断题');
    const fillQs = questions.filter(q => q.scenario === '填空题');
    
    recordData.scoreBreakdown = {
      single: singleQs.reduce((s, q) => s + q.score, 0),
      singleMax: singleQs.reduce((s, q) => s + q.maxScore, 0),
      multi: multiQs.reduce((s, q) => s + q.score, 0),
      multiMax: multiQs.reduce((s, q) => s + q.maxScore, 0),
      judge: judgeQs.reduce((s, q) => s + q.score, 0),
      judgeMax: judgeQs.reduce((s, q) => s + q.maxScore, 0),
      fill: fillQs.reduce((s, q) => s + q.score, 0),
      fillMax: fillQs.reduce((s, q) => s + q.maxScore, 0)
    };
  }

  await generatePDF(recordData, questions, pdfPath);
  console.log(`  PDF已生成: ${pdfFilename}`);

  const relativePath = `./transcripts/${pdfFilename}`;
  const uploadResult = await new Promise((resolve, reject) => {
    execFile(LARK_CLI, [
      'base', '+record-upload-attachment',
      '--base-token', BASE_TOKEN,
      '--table-id', TABLE_ID,
      '--record-id', recordId,
      '--field-id', 成绩单FieldId,
      '--file', relativePath
    ], { cwd: __dirname }, (err, stdout, stderr) => {
      if (err) return reject(err);
      try {
        resolve(JSON.parse(stdout));
      } catch (e) {
        reject(new Error(`Failed to parse upload result: ${e.message}`));
      }
    });
  });

  if (uploadResult.ok) {
    console.log(`  ✓ 成绩单已上传到飞书记录 ${recordId}`);
    return { success: true, recordId };
  } else {
    throw new Error(uploadResult.error?.message || '上传失败');
  }
}

// ===== Main =====
let extraBank = null; // 由 relay-server 通过 --bank-file 传入的题库（题干/选项/答案）

async function main() {
  if (!fs.existsSync(OUTPUT_DIR)) {
    fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  }

  // Parse command line arguments
  const args = process.argv.slice(2);
  const targetRecordId = args.find(a => a.startsWith('--record-id='))?.split('=')[1];
  const bankFileArg = args.find(a => a.startsWith('--bank-file='))?.split('=')[1];
  if (bankFileArg) {
    try {
      const bank = JSON.parse(fs.readFileSync(bankFileArg, 'utf-8'));
      if (Array.isArray(bank)) {
        extraBank = bank;
        console.log(`已载入外部题库: ${bank.length} 道题`);
      }
    } catch (e) {
      console.error(`读取题库文件失败: ${e.message}`);
    }
    fs.unlinkSync(bankFileArg); // 用完清理临时文件
  }

  console.log('正在获取所有记录...');
  
  const result = await new Promise((resolve, reject) => {
    execFile(LARK_CLI, [
      'base', '+record-list',
      '--base-token', BASE_TOKEN,
      '--table-id', TABLE_ID,
      '--limit', '100',
      '--json'
    ], { cwd: __dirname }, (err, stdout, stderr) => {
      if (err) return reject(err);
      try {
        const data = JSON.parse(stdout);
        resolve(data);
      } catch (e) {
        reject(new Error(`Failed to parse output: ${e.message}`));
      }
    });
  });

  if (!result.ok || !result.data) {
    console.error('获取记录失败:', result.error?.message || '未知错误');
    process.exit(1);
  }

  const records = result.data.data || [];
  const fieldNames = result.data.fields || [];
  const fieldIdList = result.data.field_id_list || [];
  const recordIdList = result.data.record_id_list || [];

  const 成绩单FieldIndex = fieldNames.indexOf('成绩单');
  const 成绩单FieldId = 成绩单FieldIndex >= 0 ? fieldIdList[成绩单FieldIndex] : null;
  if (!成绩单FieldId) {
    console.error('未找到成绩单字段');
    process.exit(1);
  }

  if (targetRecordId) {
    // Single record mode: only process the specified record
    const recordIndex = recordIdList.indexOf(targetRecordId);
    if (recordIndex === -1) {
      console.error(`未找到记录: ${targetRecordId}`);
      process.exit(1);
    }
    console.log(`单记录模式: ${targetRecordId}`);
    try {
      await generateTranscriptForRecord(targetRecordId, records[recordIndex], fieldIdList, fieldNames, 成绩单FieldId);
      console.log('\n===== 处理完成 =====');
      console.log('成绩单已生成并上传');
    } catch (err) {
      console.error(`处理失败: ${err.message}`);
      process.exit(1);
    }
  } else {
    // Batch mode: process all records
    console.log(`共获取 ${records.length} 条记录`);
    
    let processed = 0;
    let skipped = 0;
    let failed = 0;

    for (let i = 0; i < records.length; i++) {
      const record = records[i];
      const recordId = recordIdList[i];
      
      try {
        const result = await generateTranscriptForRecord(recordId, record, fieldIdList, fieldNames, 成绩单FieldId);
        if (result.skipped) {
          skipped++;
        } else {
          processed++;
        }
      } catch (err) {
        console.error(`  ✗ 处理失败: ${err.message}`);
        failed++;
      }
    }

    console.log('\n===== 处理完成 =====');
    console.log(`总记录: ${records.length}`);
    console.log(`已生成成绩单: ${processed}`);
    console.log(`跳过(无答题详情): ${skipped}`);
    console.log(`失败: ${failed}`);
  }
}

main().catch(err => {
  console.error('脚本执行失败:', err);
  process.exit(1);
});