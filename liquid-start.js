/**
 * liquid-start.js —— 迷你浏览器起始页「墨迹雕塑」控制器
 *
 * 视觉参考：MOTDES「Form that answers back」交互首页
 *   · 纸感底色上一条横向流动的墨迹，由丝缕与飞尘构成
 *   · 解剖结构（左→右）：
 *       ① 喷发区 —— 密集颗粒向左炸散，越远越稀
 *       ② 收紧颈 —— 丝缕并成紧密的平行束
 *       ③ 卷曲涡环 —— 丝缕上扬成浪尖并绕出一枚涡眼空腔
 *       ④ 炸散区 —— 丝缕末端分离成游离颗粒
 *   · 鼠标划过时丝缕被斥力撕开、碎成粒子，随后重新聚拢
 *   · 按住丝束中心可拖拽塑形：吸力汇聚 + 环流 + 惯性跟随；松手放出双相扩散涟漪
 *     —— 圈上交替出现暖色「加强点」（外推 + 亮线火花）与冷色「减弱点」（内收 + 微尘）
 *   · 编辑式版面：底部左为超大无衬线 + 衬线斜体两行错位标题，右为说明与行动点
 *
 * 几何模型：
 *   1) 一条三次贝塞尔（Catmull-Rom）中心骨架，走「喷发 → 收紧 → 上扬 → 绕涡眼 → 出射」
 *   2) 沿骨架求切线/法线，每根丝 = 骨架沿法线的偏移副本（偏移量按重尾分布）
 *   3) 骨架上标记涡眼椭圆，落在其中的粒子被径向排开 → 空腔自然形成
 *   4) 沿法向偏移量按局部曲率半径钳制 → 弯道内侧不翻折，自动堆出墨核
 *
 * 本轮新增的四项能力：
 *
 *   【扭曲】双层机制
 *     ① 缠绕（twist）：丝束不再只是「沿法线平移的平行丝」，而是绕自身轴做螺旋旋转。
 *        每根丝的旋转角 = twistTurns·2π·s·(1 + twistSpread·r) + 随机相位，
 *        其中 r 为该丝的归一化半径 → 外圈丝转得比内圈快（差动旋转），
 *        丝与丝在弧向上真实错身、交叠、穿插，形成编织感而非规则波浪。
 *        切向分量 twistDepth 控制「错身幅度」，法向分量随 cos 收缩。
 *     ② 流动畸变（warp）：对低频势场取旋度得到一个像素级位移场，
 *        整条墨迹像被水流推着走形 —— 形态持续变化，永不呆板。
 *        该场用独立低分辨率网格预计算（32×14），开销可忽略。
 *
 *   【叠加】三层叠加
 *     ① 同色分层（subLayers）：同一色调再拆成 N 条 Path2D 分层绘制，
 *        交叠处 alpha 真正叠加（单条 Path2D 内部的自交叠不会累积 alpha）。
 *     ② 色族分层：4 个色族各自独立 Path2D，交叠处颜色互相渗透。
 *     ③ 晕染层：低分辨率离屏画布承载宽线宽 + 低浓度的落墨，
 *        以 destination-out 缓慢消退形成持续洇痕，再柔化上采样合成到主画布。
 *
 *   【多元色】4 色族 × 3 浓度 = 12 阶，索引 = family * 3 + depth
 *     浅色主题：墨褐 / 靛青 / 赭朱 / 苔绿（纸上的颜料，越靠核心越浓越暗）
 *     深色主题：象牙 / 冷青 / 琥珀 / 淡紫（暗底上的彩光）
 *     色族沿弧向循环（hueFreq 控制圈数），每根丝自带相位偏移 filPhase，
 *     因此同一弧向位置上不同丝可以是不同色相 → 交叠处自然混色。
 *     边界附近按每粒子的稳定抖动 jit 混入相邻族，避免硬色带。
 *
 *   【晕染】见上方 ③；柔化由「低分辨率上采样（0.42×）+ 轻 CSS blur」共同提供。
 *
 * 排版安全带（首屏文字不得被墨迹贯穿）：
 *   首屏文字的实测位置 —— 顶栏导航 y≈130-155、页内小字 y≈540、
 *   右侧说明块 y≈590。据此把墨迹纵向收进「画布 62~430」（画布高的约 52%），
 *   横向则放宽到 0.63W。实现上把骨架横纵比从参考图实测的 1.05 改为 0.78，
 *   并让右端炸散区整体偏右上，避免颗粒向下侵入说明文字区。
 *
 * 性能设计：
 *   1) 旋度噪声（curl noise）流场先在低分辨率网格上预计算，粒子再做双线性
 *      插值采样——噪声开销从 O(粒子数) 降到 O(网格数)。
 *   2) 扭曲场用更粗的独立网格（32×14），只算旋度不做细节。
 *   3) 骨架按弧长等距重采样成查找表，定位 O(1)。
 *   4) 丝线按「色调 × 子层」分组累积成 Path2D —— 整帧 draw call 恒定。
 *   5) 拖尾用 destination-out 半透明擦除实现，得到丝绸般的连续飘带。
 *   6) 晕染层降频落墨（bleedInterval），淡化仍每帧做：稳态浓度 = 落墨率 / 淡化率，
 *      与逐帧一致，但描边开销降到 1/N。
 *   7) 晕染描边按色族归并（Path2D.addPath），12 次 → 4 次。
 *   8) dpr 随画布面积自适应回退：描边成本随像素面积线性上升，
 *      2x 屏 / 4K 上按面积降到 1.5 / 1.25，避免帧率断崖。
 */
(function () {
  'use strict';

  var TAU = Math.PI * 2;

  var CFG = {
    fieldCols: 78, // 流场列数
    fieldRows: 36, // 流场行数
    fieldFreq: 0.0024, // 噪声空间频率
    fieldSpeed: 0.3, // 噪声时间流速（相位 / 秒）
    curlGain: 0.62, // 旋度力强度（过大会把丝缕抖散成噪点）
    spring: 0.02, // 家位置弹簧
    springLoose: 0.009, // 飞尘的弹簧（更松，形态更自由）
    damping: 0.926, // 速度阻尼
    mouseRadius: 240, // 鼠标影响半径（CSS px）
    mouseGain: 6.8, // 鼠标斥力强度
    /* --- 中心抓取：按住彩色线条拖拽，松手放出涟漪 --- */
    grabRadius: 175, // 抓取半径（CSS px，按骨架命中，不按整块画布）
    grabGain: 1.0, // 向指针汇聚的吸力系数
    grabSwirl: 0.85, // 指针周围的环流系数
    grabDrag: 0.62, // 指针速度带动系数
    pulseLife: 620, // 松手涟漪时长 ms
    pulseRadius: 390, // 涟漪最终半径 px
    pulseGain: 1.0, // 涟漪冲量系数
    /* --- 双相涟漪：加强点向外迸发 / 减弱点向内收束 --- */
    pulseNodes: 8, // 圈上节点数：偶数为加强点，奇数为减弱点
    pulseSpin: 0.95, // 节点随涟漪推进旋转的弧度
    pulseNodeArc: 0.34, // 节点环弧宽（弧度）
    pulseBoostWidth: 56, // 加强点径向作用带 px
    pulseDampWidth: 64, // 减弱点径向作用带 px
    pulseBoostGain: 1.45, // 加强点外推系数
    pulseDampGain: 0.85, // 减弱点内收系数
    pulseSparkLife: 560, // 节点火花寿命 ms
    fade: 0.043, // 每帧擦除强度（越小拖尾越长，"丝绢流光"靠拖尾支撑）
    perSilk: 24, // 每根丝上的粒子数（越少丝越多）
    spineSamples: 1800, // 骨架密集采样数
    spineLUT: 560, // 骨架等弧长查找表长度
    /* 银河喷发：飞尘占比从 44% 提到 60%，丝条数下降约 1/4 */
    dustLeft: 0.34, // 左侧喷发粒子占比
    dustRight: 0.26, // 右侧炸散粒子占比
    offsetRatio: 0.082, // 丝束半厚 / spineH（边缘更修长）
    curveClamp: 1.15, // 偏移/曲率半径 的上限（>1 允许内侧交叠编织）
    waveFreq: 22.0, // 丝沿弧向的波动频率（降低 → 长波纹而非碎噪）
    waveRatio: 0.018, // 沿弧向波动幅度 / spineH
    edgeTaper: 0.11, // 丝束在两端的收窄比例（收窄更缓 → 边缘更长）
    /* --- 扭曲：缠绕（收敛交叉噪点，保留轻微编织） --- */
    twistTurns: 1.08,
    twistSpread: 0.46,
    twistDepth: 0.5,
    twistJitter: 0.22,
    /* --- 扭曲：整体流动畸变 --- */
    warpFreq: 3.1, // 扭曲场特征频率（波长 ≈ 1500 / warpFreq px）
    warpAmp: 22, // 整体流动畸变幅度（px）
    warpSpeed: 0.22, // 整体流动畸变的时间流速
    /* --- 多元色 --- */
    hueFreq: 1.05, // 色相沿弧向循环的圈数（1 = 整条墨迹走完一轮色环）
    familyMix: 0.3, // 边界处的混色概率（避免硬分界）
    familyDrift: 0.028, // 色环沿弧向的漂移速度（圈/秒）
    /* --- 叠加 --- */
    subLayers: 2, // 同色再分层 → 交叠处 alpha 真正叠加
    /* --- 晕染 --- */
    bleedEnabled: true, // 晕染层总开关（性能敏感时可关）
    bleedInterval: 3, // 落墨降频：每 N 帧落一次墨（淡化仍每帧做，稳态浓度不变）
    bleedWidth: 5.0, // 晕染层线宽倍数（柔化丝绢边缘）
    bleedInk: 0.017, // 晕染层每次落墨浓度
    bleedFade: 0.03, // 晕染层消退速度（越小晕越持久）
    bleedBlur: 1.45, // 晕染层 CSS 模糊半径 px（低分辨率上采样已提供主要柔化）
    bleedMix: 0.92, // 晕染层整体不透明度
    bleedScale: 0.42, // 晕染层离屏分辨率比例（放大即自然柔化）
    dustAlpha: 0.09, // 飞尘在晕染层的浓度（银河喷发需要更亮的尘雾底）
    maxDpr: 1.75, // 墨迹为柔和艺术效果，无需 2x 锐度；描边成本随像素面积线性上升
  };

  /* ---------------- 骨架控制点（局部坐标，0..1）----------------
   * x：0 = 画布左侧，1 = 画布右侧
   * y：0 = 雕塑顶部，1 = 雕塑底部（映射时以 0.5 为中线居中）
   * 涡眼位于 EYE 标记处，被第 ③ 段绕出。
   */
  var SPINE_CP = [
    // 0  喷发源头
    [0.0, 0.4],
    [0.15, 0.452],
    [0.31, 0.462],
    [0.455, 0.412],
    [0.57, 0.3],
    [0.648, 0.196],
    // 7  卷曲起点
    [0.689, 0.121],
    [0.727, 0.074],
    [0.774, 0.065],
    [0.817, 0.098],
    [0.845, 0.163],
    [0.848, 0.243],
    [0.828, 0.315],
    [0.789, 0.359],
    // 14  卷曲终点
    [0.741, 0.364],
    [0.812, 0.412],
    [0.898, 0.412],
    [1.0, 0.386], // 17 炸散末端
  ];

  /* 控制点 y 范围的几何中心（映射时以此居中） */
  var SPINE_YC = 0.2634;

  /* 涡眼（局部坐标）：中心 + 椭圆半径。落在其中的粒子被排开并留白 */
  var EYE = { x: 0.752, y: 0.372, rx: 0.075, ry: 0.058 };

  /* 丝缕在骨架上的覆盖区间：两端留给飞尘 */
  var SILK_U0 = 0.055;
  var SILK_U1 = 0.985;

  /* ---------------- 多元色板 ----------------
   * 4 个色族 × 3 档浓度（核心 / 中段 / 边缘），索引 = family * 3 + depth。
   *   family 0 冷铂（主色，占比最高）  1 冰青  2 琥珀  3 香槟
   * 浅色主题＝纸上的颜料（越靠核心越浓越暗）；深色主题＝暗底上的骨白与彩光。
   */
  var TONE_FAMILIES = 4;
  var TONE_DEPTHS = 3;
  var TONE_COUNT = TONE_FAMILIES * TONE_DEPTHS;
  /* 冷白金 + 琥珀：冷铂墨核 / 冰青 / 琥珀 / 香槟，去掉原先偏紫的跳脱感 */
  var TONES_LIGHT = [
    /* 冷铂 */ '#20211F',
    '#4A4A45',
    '#8B8A82',
    /* 冰青 */ '#17293F',
    '#2F557A',
    '#7B93AC',
    /* 琥珀 */ '#7C2E0E',
    '#B65320',
    '#DB9C5C',
    /* 香槟 */ '#6E5A3D',
    '#A88A5E',
    '#D8C4A2',
  ];
  var TONES_DARK = [
    /* 冷铂 */ '#F7F5EF',
    '#D8D4CB',
    '#9A978F',
    /* 冰青 */ '#D6ECF7',
    '#7FBBD8',
    '#4A829B',
    /* 琥珀 */ '#F8CE7C',
    '#DC9732',
    '#A46420',
    /* 香槟 */ '#F0E3D2',
    '#C9B49A',
    '#8C7C68',
  ];

  /* 双相涟漪色：加强＝琥珀/香槟迸发，减弱＝冰青/冷铂收束 */
  var PULSE_COLORS = {
    dark: { boost: ['#F8CE7C', '#F0E3D2'], damp: ['#7FBBD8', '#D8D4CB'] },
    light: { boost: ['#B65320', '#DB9C5C'], damp: ['#2F557A', '#7B93AC'] },
  };

  /* 浓度档 → 透明度 / 线宽（越靠核心越浓、越粗） */
  /* 丝绢流光：核心更细更亮，中/边缘档更淡更长；飞尘变多后单颗浓度相应下调 */
  var FIL_ALPHA = [0.54, 0.235, 0.095];
  var FIL_WIDTH = [0.82, 0.58, 0.38];
  var DUST_ALPHA = [0.36, 0.2, 0.09];

  /* Path2D.addPath 支持检测（晕染层族级归并依赖它） */
  var HAS_ADDPATH = typeof Path2D !== 'undefined' && typeof Path2D.prototype.addPath === 'function';

  /* ---------------- 噪声 ---------------- */
  function hash3(x, y, z) {
    var h = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(z, 1274126177);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
  }
  function smooth(t) {
    return t * t * (3 - 2 * t);
  }
  function vnoise3(x, y, z) {
    var xi = Math.floor(x),
      yi = Math.floor(y),
      zi = Math.floor(z);
    var xf = smooth(x - xi),
      yf = smooth(y - yi),
      zf = smooth(z - zi);
    var x0 = xi & 255,
      y0 = yi & 255,
      z0 = zi & 255;
    var x1 = (x0 + 1) & 255,
      y1 = (y0 + 1) & 255,
      z1 = (z0 + 1) & 255;
    var a = hash3(x0, y0, z0),
      b = hash3(x1, y0, z0);
    var c = hash3(x0, y1, z0),
      d = hash3(x1, y1, z0);
    var e = hash3(x0, y0, z1),
      f = hash3(x1, y0, z1);
    var g = hash3(x0, y1, z1),
      h = hash3(x1, y1, z1);
    var ab = a + (b - a) * xf,
      cd = c + (d - c) * xf;
    var ef = e + (f - e) * zf,
      gh = g + (h - g) * zf;
    var abcd = ab + (cd - ab) * yf,
      efgh = ef + (gh - ef) * yf;
    return abcd + (efgh - abcd) * zf;
  }
  /* 三倍频 fbm：用于主流场（细节丰富） */
  function fbm3(x, y, z) {
    return (
      vnoise3(x, y, z) * 0.6 +
      vnoise3(x * 2.07, y * 2.07, z * 1.63) * 0.27 +
      vnoise3(x * 4.13, y * 4.13, z * 2.71) * 0.13
    );
  }
  /* 二倍频 fbm：用于扭曲场（只需大形，省一半开销） */
  function fbm2(x, y, z) {
    return vnoise3(x, y, z) * 0.66 + vnoise3(x * 2.13, y * 2.13, z * 1.71) * 0.34;
  }

  /* ---------------- 工具 ---------------- */
  function clamp(v, a, b) {
    return v < a ? a : v > b ? b : v;
  }
  function gauss() {
    var u = 0,
      v = 0;
    while (u === 0) u = Math.random();
    while (v === 0) v = Math.random();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }
  /** Catmull-Rom 单分量插值 */
  function cr(p0, p1, p2, p3, t) {
    var t2 = t * t,
      t3 = t2 * t;
    return (
      0.5 *
      (2 * p1 +
        (-p0 + p2) * t +
        (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
        (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
    );
  }

  /* ---------------- 模块状态 ---------------- */
  var S = {
    canvas: null,
    ctx: null,
    host: null, // #startPage：切到网页标签后整条 rAF 循环必须停掉
    bleedEl: null,
    bleedCtx: null,
    bleedScale: 1,
    w: 0,
    h: 0,
    dpr: 1,
    parts: [],
    silks: [],
    cols: CFG.fieldCols,
    rows: CFG.fieldRows,
    field: null,
    wCols: 32,
    wRows: 14,
    warp: null, // 扭曲场（像素位移）
    /* 骨架 */
    lut: null, // Float32Array(spineLUT * 4) → x, y, tx, ty
    lutR: null, // Float32Array(spineLUT) → 局部曲率半径（px）
    spineLen: 0, // 总弧长
    spineW: 0, // 横向跨度 px
    spineH: 0, // 纵向尺度 px（法向偏移的基准）
    spineX0: 0,
    spineBaseY: 0,
    eye: { x: 0, y: 0, rx: 1, ry: 1 },
    dustR: 0, // 飞尘扩散半径 px
    mouse: { x: -9999, y: -9999, px: -9999, py: -9999, energy: 0, burst: 0, active: false },
    grab: {
      active: false,
      id: null,
      x: -9999,
      y: -9999,
      px: -9999,
      py: -9999,
      vx: 0,
      vy: 0,
      power: 0,
    },
    pulse: { x: -9999, y: -9999, t: 0, life: 0, power: 0, seed: 0 },
    sparks: [], // 双相涟漪的临时火花（不参与 silk/dust 常驻粒子场）
    raf: 0,
    last: 0,
    theme: 'dark',
    tones: TONES_DARK,
    teardown: null,
    observer: null,
    hint: null,
    moved: false,
  };

  /* ---------------- 流场 ---------------- */
  function buildField(t) {
    /* 主流场：旋度噪声（粒子受力的来源） */
    var cols = S.cols,
      rows = S.rows,
      f = S.field;
    var z = t * CFG.fieldSpeed;
    var freq = CFG.fieldFreq;
    var e = 0.6;
    for (var j = 0; j < rows; j++) {
      var wy = (j / (rows - 1)) * 900 - 450;
      for (var i = 0; i < cols; i++) {
        var wx = (i / (cols - 1)) * 1500 - 750;
        var n1 = fbm2(wx * freq, (wy + e) * freq, z);
        var n2 = fbm2(wx * freq, (wy - e) * freq, z);
        var n3 = fbm2((wx + e) * freq, wy * freq, z);
        var n4 = fbm2((wx - e) * freq, wy * freq, z);
        var k = (j * cols + i) * 2;
        f[k] = (n1 - n2) / (2 * e);
        f[k + 1] = -(n3 - n4) / (2 * e);
      }
    }
    /* 扭曲场：对低频势场取旋度 → 整条墨迹像被水流推着走形。
     * 用独立的粗网格（32×14）即可，形态本身就是大尺度的。 */
    var wc = S.wCols,
      wr = S.wRows,
      wf = S.warp;
    var wz = t * CFG.warpSpeed;
    var wfreq = Math.max(1e-6, CFG.warpFreq / 1500);
    var amp = CFG.warpAmp;
    for (var j2 = 0; j2 < wr; j2++) {
      var wy2 = (j2 / (wr - 1)) * 900 - 450;
      for (var i2 = 0; i2 < wc; i2++) {
        var wx2 = (i2 / (wc - 1)) * 1500 - 750;
        var p1 = fbm2(wx2 * wfreq, wy2 * wfreq, wz);
        var p2 = fbm2(wx2 * wfreq, (wy2 + e) * wfreq, wz);
        var p3 = fbm2((wx2 + e) * wfreq, wy2 * wfreq, wz);
        var k2 = (j2 * wc + i2) * 2;
        wf[k2] = ((p2 - p1) / (2 * e) / wfreq) * amp;
        wf[k2 + 1] = (-(p3 - p1) / (2 * e) / wfreq) * amp;
      }
    }
  }
  var fTmp = { x: 0, y: 0 };
  function sampleField(x, y, out) {
    var cols = S.cols,
      rows = S.rows;
    var fx = clamp((x / S.w) * (cols - 1), 0, cols - 1.001);
    var fy = clamp((y / S.h) * (rows - 1), 0, rows - 1.001);
    var i0 = fx | 0,
      j0 = fy | 0;
    var tx = fx - i0,
      ty = fy - j0;
    var f = S.field;
    var a = (j0 * cols + i0) * 2;
    var b = (j0 * cols + i0 + 1) * 2;
    var c = ((j0 + 1) * cols + i0) * 2;
    var d = ((j0 + 1) * cols + i0 + 1) * 2;
    var w00 = (1 - tx) * (1 - ty),
      w10 = tx * (1 - ty);
    var w01 = (1 - ty) * ty,
      w11 = tx * ty;
    out.x = f[a] * w00 + f[b] * w10 + f[c] * w01 + f[d] * w11;
    out.y = f[a + 1] * w00 + f[b + 1] * w10 + f[c + 1] * w01 + f[d + 1] * w11;
  }
  /** 采样扭曲场（像素位移量） */
  var wTmp = { x: 0, y: 0 };
  function sampleWarp(x, y, out) {
    var cols = S.wCols,
      rows = S.wRows;
    var fx = clamp((x / S.w) * (cols - 1), 0, cols - 1.001);
    var fy = clamp((y / S.h) * (rows - 1), 0, rows - 1.001);
    var i0 = fx | 0,
      j0 = fy | 0;
    var tx = fx - i0,
      ty = fy - j0;
    var f = S.warp;
    var a = (j0 * cols + i0) * 2;
    var b = (j0 * cols + i0 + 1) * 2;
    var c = ((j0 + 1) * cols + i0) * 2;
    var d = ((j0 + 1) * cols + i0 + 1) * 2;
    var w00 = (1 - tx) * (1 - ty),
      w10 = tx * (1 - ty);
    var w01 = (1 - ty) * ty,
      w11 = tx * ty;
    out.x = f[a] * w00 + f[b] * w10 + f[c] * w01 + f[d] * w11;
    out.y = f[a + 1] * w00 + f[b + 1] * w10 + f[c + 1] * w01 + f[d + 1] * w11;
  }

  /* ---------------- 骨架构建 ----------------
   * 1) Catmull-Rom 密集采样控制点
   * 2) 映射到屏幕坐标
   * 3) 按弧长等距重采样成查找表，同时算切线与曲率半径
   */
  function buildSpine() {
    var W = S.w,
      H = S.h;
    var aspect = W / Math.max(1, H);

    /* 横向：控制点 x=1.0 对应的像素数；纵向：控制点 y=1.0 对应的像素数。
     * 两者比值决定雕塑的纵横比（参考图约 1000:320 ≈ 3.1） */
    /* 比例来自对参考图的像素实测：墨迹宽 830 / 高 379（纵横比 0.46），
     * 中心位于纸面中心上方 15%。控制点 y 跨度 0.37，故 spineH = spineW * 1.0513。 */
    /* 排版安全带（首屏文字不被墨迹贯穿）：
     *   顶栏导航位于视口 y≈130-155，页内小字位于 y≈540，说明块位于 y≈590。
     *   因此墨迹纵向必须收进「画布 62 ~ 430」（约画布高的 52%）。
     *   这要求骨架的横纵比独立于参考图实测值 —— 故宽屏用 0.78，
     *   把有效纵向跨度从 491px 压到约 368px，横向反而略放宽。 */
    S.spineW = W * (aspect < 1.05 ? 0.8 : 0.63);
    S.spineH = S.spineW * (aspect < 1.05 ? 1.0513 : 0.78);
    S.spineX0 = W * (aspect < 1.05 ? 0.04 : 0.076);
    S.spineBaseY = H * (aspect < 1.05 ? 0.26 : 0.348);
    S.dustR = Math.min(W * (aspect < 1.05 ? 0.125 : 0.095), H * (aspect < 1.05 ? 0.155 : 0.115));
    S.offsetMax = S.spineH * CFG.offsetRatio;

    var CP = SPINE_CP;
    var n = CP.length;
    /* 两端各补一个虚拟点，保证 CP0 与 CP(n-1) 都被采样到 */
    var ext = new Array(n + 2);
    ext[0] = CP[0];
    for (var e = 0; e < n; e++) ext[e + 1] = CP[e];
    ext[n + 1] = CP[n - 1];
    var segs = n - 1;
    var per = Math.max(2, Math.floor(CFG.spineSamples / segs));
    var raw = [];
    for (var i = 0; i < segs; i++) {
      var p0 = ext[i],
        p1 = ext[i + 1],
        p2 = ext[i + 2],
        p3 = ext[i + 3];
      for (var j = 0; j < per; j++) {
        var t = j / per;
        raw.push(cr(p0[0], p1[0], p2[0], p3[0], t), cr(p0[1], p1[1], p2[1], p3[1], t));
      }
    }
    raw.push(CP[n - 1][0], CP[n - 1][1]);

    var cnt = raw.length / 2;
    var px = new Float64Array(cnt),
      py = new Float64Array(cnt);
    for (var k = 0; k < cnt; k++) {
      px[k] = S.spineX0 + raw[k * 2] * S.spineW;
      py[k] = S.spineBaseY + (raw[k * 2 + 1] - SPINE_YC) * S.spineH;
    }

    /* 累积弧长 */
    var cum = new Float64Array(cnt);
    for (var m = 1; m < cnt; m++) {
      var dx = px[m] - px[m - 1],
        dy = py[m] - py[m - 1];
      cum[m] = cum[m - 1] + Math.sqrt(dx * dx + dy * dy);
    }
    var total = cum[cnt - 1];
    S.spineLen = total;

    /* 等弧长重采样 */
    var L = CFG.spineLUT;
    var lut = new Float32Array(L * 4);
    var seg = 0;
    for (var q = 0; q < L; q++) {
      var target = (q / (L - 1)) * total;
      while (seg < cnt - 2 && cum[seg + 1] < target) seg++;
      var s0 = cum[seg],
        s1 = cum[seg + 1];
      var f = s1 > s0 ? (target - s0) / (s1 - s0) : 0;
      var qx = px[seg] + (px[seg + 1] - px[seg]) * f;
      var qy = py[seg] + (py[seg + 1] - py[seg]) * f;
      var o = q * 4;
      lut[o] = qx;
      lut[o + 1] = qy;
    }
    /* 切线（中心差分，端点单侧） */
    for (var q2 = 0; q2 < L; q2++) {
      var o2 = q2 * 4;
      var a2 = Math.max(0, q2 - 1) * 4,
        b2 = Math.min(L - 1, q2 + 1) * 4;
      var ttx = lut[b2] - lut[a2],
        tty = lut[b2 + 1] - lut[a2 + 1];
      var len = Math.hypot(ttx, tty) || 1;
      lut[o2 + 2] = ttx / len;
      lut[o2 + 3] = tty / len;
    }
    /* 曲率半径：|dT/ds| 的倒数 */
    var lutR = new Float32Array(L);
    var ds = total / Math.max(1, L - 1);
    for (var q3 = 0; q3 < L; q3++) {
      var a3 = Math.max(0, q3 - 1) * 4,
        b3 = Math.min(L - 1, q3 + 1) * 4;
      var dtx = lut[b3 + 2] - lut[a3 + 2],
        dty = lut[b3 + 3] - lut[a3 + 3];
      var k3 = Math.hypot(dtx, dty) / (2 * ds);
      lutR[q3] = k3 > 1e-6 ? Math.min(1e6, 1 / k3) : 1e6;
    }
    S.lut = lut;
    S.lutR = lutR;

    /* 记录每个控制点在弧长参数中的位置（便于标定 EYE / SILK 区间） */
    S.cpArc = [];
    for (var ci = 0; ci < n; ci++) {
      var targetX = S.spineX0 + CP[ci][0] * S.spineW;
      var targetY = S.spineBaseY + (CP[ci][1] - SPINE_YC) * S.spineH;
      var best = 0,
        bestD = Infinity;
      for (var q4 = 0; q4 < L; q4++) {
        var ex = lut[q4 * 4] - targetX,
          ey = lut[q4 * 4 + 1] - targetY;
        var dd = ex * ex + ey * ey;
        if (dd < bestD) {
          bestD = dd;
          best = q4;
        }
      }
      S.cpArc.push(best / (L - 1));
    }

    /* 涡眼：优先自动检测空腔；检测失败则回退到手工标定的局部坐标 */
    var cav = findEyeCavity(lut, L);
    if (cav) {
      S.eye.x = cav.x;
      S.eye.y = cav.y;
      S.eye.rx = cav.r * 1.05;
      S.eye.ry = cav.r * 0.92;
    } else {
      S.eye.x = S.spineX0 + EYE.x * S.spineW;
      S.eye.y = S.spineBaseY + (EYE.y - SPINE_YC) * S.spineH;
      S.eye.rx = EYE.rx * S.spineW;
      S.eye.ry = EYE.ry * S.spineH;
    }
  }

  /** 按归一化弧长取骨架点（O(1)） */
  var spTmp = { x: 0, y: 0, tx: 0, ty: 0, nx: 0, ny: 0, r: 1e6 };
  function spineAt(u) {
    var L = CFG.spineLUT;
    var f = clamp(u, 0, 1) * (L - 1);
    var i = f | 0;
    if (i > L - 2) i = L - 2;
    var t = f - i;
    var lut = S.lut;
    var o = i * 4,
      o2 = (i + 1) * 4;
    spTmp.x = lut[o] + (lut[o2] - lut[o]) * t;
    spTmp.y = lut[o + 1] + (lut[o2 + 1] - lut[o + 1]) * t;
    var tx = lut[o + 2] + (lut[o2 + 2] - lut[o + 2]) * t;
    var ty = lut[o + 3] + (lut[o2 + 3] - lut[o + 3]) * t;
    var l = Math.hypot(tx, ty) || 1;
    tx /= l;
    ty /= l;
    spTmp.tx = tx;
    spTmp.ty = ty;
    spTmp.nx = -ty;
    spTmp.ny = tx;
    spTmp.r = S.lutR[i];
    return spTmp;
  }

  /** 把点挤出涡眼椭圆 */
  function eyePush(x, y) {
    var e = S.eye;
    var dx = (x - e.x) / e.rx,
      dy = (y - e.y) / e.ry;
    var r = Math.sqrt(dx * dx + dy * dy);
    if (r < 1) {
      if (r < 1e-4) {
        dx = 1;
        dy = 0;
        r = 1;
      }
      var k = 1.02 / r;
      x = e.x + dx * e.rx * k;
      y = e.y + dy * e.ry * k;
    }
    return { x: x, y: y };
  }

  /** 指针是否落在丝束中心带附近：只认骨架周围，避免点空白也触发抓取 */
  function nearSpine(x, y, maxD) {
    var lut = S.lut;
    if (!lut) return false;
    var L = CFG.spineLUT;
    var best = maxD * maxD;
    for (var i = 0; i < L; i += 2) {
      var o = i * 4;
      var dx = lut[o] - x;
      var dy = lut[o + 1] - y;
      var d2 = dx * dx + dy * dy;
      if (d2 < best) best = d2;
    }
    return best < maxD * maxD;
  }

  /* ---------------- 厚度包络 ----------------
   * 参考图实测：中段「收紧颈」处墨迹仅 150px 高（丝束很紧、很密），
   * 涡环处才张开到 377px。故沿弧长给丝束一个粗细包络。
   * 关键点（弧长 u, 系数）：
   */
  var THICK_ENV = [
    [0.055, 0.55],
    [0.14, 0.44],
    [0.25, 0.46],
    [0.4, 0.8],
    [0.52, 1.0],
    [0.72, 1.0],
    [0.85, 0.8],
    [0.985, 0.62],
  ];
  function thickEnv(u) {
    if (u <= THICK_ENV[0][0]) return THICK_ENV[0][1];
    for (var i = 1; i < THICK_ENV.length; i++) {
      if (u <= THICK_ENV[i][0]) {
        var a = THICK_ENV[i - 1],
          b = THICK_ENV[i];
        var f = (u - a[0]) / Math.max(1e-6, b[0] - a[0]);
        return a[1] + (b[1] - a[1]) * f;
      }
    }
    return THICK_ENV[THICK_ENV.length - 1][1];
  }

  /* ---------------- 涡眼自动检测 ----------------
   * 涡眼的位置由骨架自身的几何决定：取骨架包围盒内、被骨架包围（水平射线奇数交点）、
   * 且离骨架最远的点 —— 那正是卷曲中心形成的空腔。
   * 这样无论怎样调整控制点，涡眼都会自动跟随，无需手工标定。
   */
  /* 角度覆盖判据：从候选点看，骨架是否在 360° 的绝大部分方向上都有分布。
   * 开放曲线上无法用射线奇偶判内外，故用此法识别「被卷曲包围的空腔」。 */
  function covered(lut, L, px, py, NB) {
    var hit = new Array(NB);
    for (var i = 0; i < NB; i++) hit[i] = false;
    for (var j = 0; j < L; j++) {
      var dx = lut[j * 4] - px,
        dy = lut[j * 4 + 1] - py;
      if (dx * dx + dy * dy < 64) continue; // 太近的点方向无意义
      var ang = Math.atan2(dy, dx);
      var bin = Math.floor(((ang + Math.PI) / (2 * Math.PI)) * NB);
      if (bin < 0) bin = 0;
      else if (bin >= NB) bin = NB - 1;
      hit[bin] = true;
    }
    var n = 0;
    for (var k = 0; k < NB; k++) if (hit[k]) n++;
    return n >= NB * 0.8; // 至少 288° 有骨架
  }
  function findEyeCavity(lut, L) {
    var x0 = 1e9,
      x1 = -1e9,
      y0 = 1e9,
      y1 = -1e9;
    for (var i = 0; i < L; i++) {
      var x = lut[i * 4],
        y = lut[i * 4 + 1];
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
    /* 到骨架的距离场 */
    var NX = 64,
      NY = 48;
    var dmap = new Float64Array(NX * NY);
    for (var gy = 0; gy < NY; gy++) {
      var py = y0 + ((gy + 0.5) / NY) * (y1 - y0);
      for (var gx = 0; gx < NX; gx++) {
        var px = x0 + ((gx + 0.5) / NX) * (x1 - x0);
        var dmin = 1e9;
        for (var j = 0; j < L; j++) {
          var dx = lut[j * 4] - px,
            dy = lut[j * 4 + 1] - py;
          var d2 = dx * dx + dy * dy;
          if (d2 < dmin) dmin = d2;
        }
        dmap[gy * NX + gx] = Math.sqrt(dmin);
      }
    }
    /* 距离场的内部局部极大 = 被卷曲包住的空腔中心 */
    var best = null,
      bestD = 0;
    for (var gy2 = 1; gy2 < NY - 1; gy2++) {
      for (var gx2 = 1; gx2 < NX - 1; gx2++) {
        var v = dmap[gy2 * NX + gx2];
        if (v < 22) continue;
        var isMax = true;
        for (var oy = -1; oy <= 1 && isMax; oy++) {
          for (var ox = -1; ox <= 1; ox++) {
            if (!ox && !oy) continue;
            if (dmap[(gy2 + oy) * NX + gx2 + ox] > v) {
              isMax = false;
              break;
            }
          }
        }
        if (!isMax) continue;
        var px2 = x0 + ((gx2 + 0.5) / NX) * (x1 - x0);
        var py2 = y0 + ((gy2 + 0.5) / NY) * (y1 - y0);
        if (!covered(lut, L, px2, py2, 16)) continue;
        if (v > bestD) {
          bestD = v;
          best = { x: px2, y: py2 };
        }
      }
    }
    return best ? { x: best.x, y: best.y, r: bestD * 0.7 } : null;
  }

  /* ---------------- 浓度与色族 ----------------
   * 浓度（depth 0..2）由「丝束的径向位置」决定：贴近骨架的墨核最浓，边缘最淡。
   * 色族（family 0..3）由「沿弧向的色相带位置」决定：整条墨迹走完一轮色环，
   * 每根丝自带一个相位偏移 → 同一弧向位置上不同丝可以是不同色相，
   * 交叠处自然混色。边界附近按每粒子的稳定抖动混入相邻族 → 颜料互相渗透。
   * 合成索引：tone = family * TONE_DEPTHS + depth（共 12 阶）。
   */
  function depthOf(av) {
    if (av < 0.3) return 0;
    if (av < 0.66) return 1;
    return 2;
  }
  /** 色带位置 → 色族号；边界附近按稳定抖动概率混入相邻族 */
  function familyOfBand(band, jitter) {
    var i = Math.floor(band);
    var frac = band - i;
    var fam = ((i % TONE_FAMILIES) + TONE_FAMILIES) % TONE_FAMILIES;
    /* 距边界越近，混色权重越高（frac=0 即色族交界） */
    var edge = frac < 0.5 ? frac : 1 - frac;
    var w = CFG.familyMix * (1 - edge * 2);
    if (w > 0 && jitter < w) {
      return frac < 0.5 ? (fam + 1) % TONE_FAMILIES : (fam + TONE_FAMILIES - 1) % TONE_FAMILIES;
    }
    return fam;
  }
  /** 粒子的最终色调索引（族 × 浓度） */
  function toneOf(p, drift) {
    var u = p.kind === 'silk' ? p.sBase : p.src;
    var band = u * CFG.hueFreq * TONE_FAMILIES + p.filPhase + drift + (p.toneShift || 0);
    var fam = familyOfBand(band, p.jit);
    /* 双相脉冲期间临时改写色族，让加强/减弱区域一眼可分；强度衰减后自动回归本色 */
    var tint = p.pulseTint || 0;
    if (tint > 0.08) fam = p.jit > 0.82 ? 3 : 2; // 加强：琥珀为主，少量香槟高光
    else if (tint < -0.08) fam = p.jit > 0.72 ? 0 : 1; // 减弱：冰青为主，少量冷铂
    return fam * TONE_DEPTHS + p.dep;
  }

  /* ---------------- 粒子生成 ----------------
   * 三类：
   *   silk    —— 挂在骨架上，沿法线偏移成束
   *   dustL   —— 左侧喷发云团
   *   dustR   —— 右侧炸散颗粒
   */
  function spawnParticles(count) {
    var nSilk = Math.round(count * (1 - CFG.dustLeft - CFG.dustRight));
    var per = CFG.perSilk;
    var nSilkCount = Math.max(20, Math.round(nSilk / per));
    var silks = new Array(nSilkCount);
    var parts = [];
    var i, j, k;

    /* ---- 丝缕 ---- */
    for (k = 0; k < nSilkCount; k++) {
      var sgn = Math.random() < 0.5 ? -1 : 1;
      var vc = sgn * Math.pow(Math.random(), 1.85) * S.offsetMax;
      var sk = {
        v: vc,
        phase: Math.random() * Math.PI * 2,
        wavePhase: Math.random() * Math.PI * 2,
        flowRate: 0.3 + Math.random() * 0.34,
        /* 缠绕基准相位：每丝随机偏移 */
        twistAng: (Math.random() - 0.5) * CFG.twistJitter * TAU,
        /* 归一化半径 → 差动旋转的转速差（外圈转得更快） */
        rNorm: Math.min(1, Math.abs(vc) / (S.offsetMax || 1)),
        /* 色带相位：让不同丝的色相边界错开 → 交叠处混色 */
        filPhase: Math.random(),
        /* 叠加子层：相邻丝分属不同子层 → 交叠处 alpha 真正叠加 */
        sub: k % Math.max(1, CFG.subLayers),
        parts: [],
      };
      for (j = 0; j < per; j++) {
        var frac = j / (per - 1);
        var u = SILK_U0 + frac * (SILK_U1 - SILK_U0);
        /* 端部炸开：靠近区间两端时抖动更大、颗粒更稀 */
        var edge = (u - SILK_U0) / (SILK_U1 - SILK_U0);
        var edgeBoost = edge < 0.12 || edge > 0.88 ? 2.6 : 1;
        /* 两端收窄：中段最厚（收紧颈 + 涡环），向外渐薄 */
        var taper = (1 - CFG.edgeTaper * Math.pow(Math.abs(edge - 0.5) * 2, 2.4)) * thickEnv(u);
        var p = {
          kind: 'silk',
          sBase: u,
          s: u,
          v: vc * taper,
          vc: vc * taper,
          phase: sk.phase,
          wavePhase: sk.wavePhase,
          flowRate: sk.flowRate,
          twistAng: sk.twistAng,
          rNorm: sk.rNorm,
          filPhase: sk.filPhase,
          wob: 0.3 + Math.random() * 0.85,
          wobAmp: (0.014 + Math.random() * 0.03) * edgeBoost,
          x: 0,
          y: 0,
          vx: 0,
          vy: 0,
          hx: 0,
          hy: 0,
          size: 0.8 + Math.random() * 1.7,
          gap: Math.random() < 0.1,
          hidden: false,
          /* 浓度档：径向越靠内越浓 */
          dep: depthOf(Math.abs(vc * taper) / (S.offsetMax || 1)),
          /* 稳定抖动：决定边界附近的混色归属 */
          jit: Math.random(),
          tone: 0,
        };
        /* 涡眼留白：落在涡眼内的粒子不渲染 → 清晰的空洞边界 */
        var hp = silkHome(p, 0);
        var dx = (hp.x - S.eye.x) / S.eye.rx,
          dy = (hp.y - S.eye.y) / S.eye.ry;
        var er = Math.sqrt(dx * dx + dy * dy);
        if (er < 1.0) {
          p.hidden = true;
        } else if (er < 1.45) {
          p.dep = 0; /* 墨核：紧贴涡眼的一圈最浓 */
        } else if (er < 1.85) {
          p.dep = Math.min(1, p.dep); /* 过渡带略浓 */
        }
        sk.parts.push(p);
        parts.push(p);
      }
      silks[k] = sk;
    }

    /* ---- 飞尘 ---- */
    var nDust = count - parts.length;
    var nL = Math.round(nDust * (CFG.dustLeft / (CFG.dustLeft + CFG.dustRight)));
    /* 簇心：喷发区不是均匀云，而是一簇簇离散喷发 */
    var clusters = [];
    for (var ci2 = 0; ci2 < 7; ci2++) clusters.push(0.005 + Math.random() * 0.075);
    for (i = 0; i < nL; i++) {
      /* 源点沿骨架左段取样，颗粒再向左扇形炸出 */
      var r = Math.pow(Math.random(), 1.7) * S.dustR;
      var th = Math.PI + (Math.random() - 0.5) * 1.95; // 以「向左」为中心 ±56°
      parts.push({
        kind: 'dustL',
        src:
          Math.random() < 0.78
            ? clusters[(Math.random() * clusters.length) | 0] + (Math.random() - 0.5) * 0.022
            : Math.random() * 0.11,
        r: r,
        th: th,
        phase: Math.random() * Math.PI * 2,
        flowRate: 0.25 + Math.random() * 0.4,
        x: 0,
        y: 0,
        vx: 0,
        vy: 0,
        hx: 0,
        hy: 0,
          size: 0.6 + Math.random() * 1.25, // 银河喷发：颗粒更细，靠数量而非大块噪点取胜
        hidden: false,
        filPhase: 0,
        jit: Math.random(),
        dep: depthOf(Math.min(1, r / (S.dustR || 1)) * 1.2),
        tone: 0,
      });
    }
    for (i = nL; i < nDust; i++) {
      var r2 = Math.pow(Math.random(), 1.8) * S.dustR * 0.98;
      var th2 = -0.26 + (Math.random() - 0.5) * 2.25; // 以「右上」为中心 ±64°（向右上方炸散，避开下方文字区）
      parts.push({
        kind: 'dustR',
        src: 0.8 + Math.random() * 0.19,
        r: r2,
        th: th2,
        phase: Math.random() * Math.PI * 2,
        flowRate: 0.25 + Math.random() * 0.4,
        x: 0,
        y: 0,
        vx: 0,
        vy: 0,
        hx: 0,
        hy: 0,
          size: 0.6 + Math.random() * 1.25, // 银河喷发：颗粒更细，靠数量而非大块噪点取胜
        hidden: false,
        filPhase: 0,
        jit: Math.random(),
        dep: depthOf(Math.min(1, r2 / (S.dustR || 1)) * 1.2),
        tone: 0,
      });
    }

    /* ---- 落位 ---- */
    for (i = 0; i < parts.length; i++) {
      var q = parts[i];
      var h = homeOf(q, 0);
      q.x = h.x + gauss() * 6;
      q.y = h.y + gauss() * 6;
      q.hx = h.x;
      q.hy = h.y;
    }
    S.parts = parts;
    S.silks = silks;
  }

  /* ---------------- 家位置 ---------------- */
  function silkHome(p, ts) {
    var sp = spineAt(p.s);
    var off = p.v;
    /* 弯道内侧不翻折：偏移量不超过局部曲率半径的比例 */
    var lim = sp.r * CFG.curveClamp;
    if (off > lim) off = lim;
    else if (off < -lim) off = -lim;

    /* 【扭曲①】缠绕：丝束绕自身轴螺旋旋转。
     * 旋转角随弧长推进，外圈丝转得更快（差动旋转）→ 丝与丝真实错身、交叠。
     * 法向分量按 cos 收缩（丝束变细），切向分量按 sin 甩出（丝与丝错位）。 */
    var ang = p.twistAng + CFG.twistTurns * TAU * p.s * (1 + CFG.twistSpread * p.rNorm);
    var ca = Math.cos(ang),
      sa = Math.sin(ang);
    var nOff = off * ca;
    var tOff = off * sa * CFG.twistDepth;

    /* 沿弧向的波动：每根丝相位不同 → 每根丝本身是波浪线而非直线 */
    var along = Math.sin(p.s * CFG.waveFreq + p.wavePhase) * S.spineH * CFG.waveRatio + tOff;
    var x = sp.x + sp.nx * nOff + sp.tx * along;
    var y = sp.y + sp.ny * nOff + sp.ty * along;

    /* 【扭曲②】整体流动畸变：整条墨迹被低频水流推动走形 */
    sampleWarp(x, y, wTmp);
    x += wTmp.x;
    y += wTmp.y;

    return eyePush(x, y);
  }
  function dustLeftHome(p, ts) {
    var sp = spineAt(p.src);
    var rr = p.r * (1 + Math.sin(ts * p.flowRate + p.phase) * 0.07);
    var tt = p.th + Math.sin(ts * p.flowRate * 0.7 + p.phase) * 0.08;
    var x = sp.x + Math.cos(tt) * rr,
      y = sp.y + Math.sin(tt) * rr * 0.86;
    sampleWarp(x, y, wTmp);
    return eyePush(x + wTmp.x, y + wTmp.y);
  }
  function dustRightHome(p, ts) {
    var sp = spineAt(p.src);
    var rr = p.r * (1 + Math.sin(ts * p.flowRate + p.phase) * 0.09);
    var tt = p.th + Math.sin(ts * p.flowRate * 0.7 + p.phase) * 0.1;
    var x = sp.x + Math.cos(tt) * rr,
      y = sp.y + Math.sin(tt) * rr * 0.78;
    sampleWarp(x, y, wTmp);
    return eyePush(x + wTmp.x, y + wTmp.y);
  }
  function homeOf(p, ts) {
    if (p.kind === 'silk') return silkHome(p, ts);
    if (p.kind === 'dustL') return dustLeftHome(p, ts);
    return dustRightHome(p, ts);
  }

  /* ---------------- 尺寸 ---------------- */
  function density(w, h) {
    // 银河喷发：总量提高约 8%，但丝条数下降、飞尘占比上升，开销仍以廉价的 rect 为主
    var n = Math.round((w * h) / 140);
    return clamp(n, 3600, 13200);
  }
  /** force=true 时忽略尺寸缓存（画布被重新创建后必须重设 width/height） */
  function resize(force) {
    if (!S.canvas || !S.ctx) return;
    var rect = S.canvas.getBoundingClientRect();
    var w = Math.max(1, Math.round(rect.width));
    var h = Math.max(1, Math.round(rect.height));
    var dpr = Math.min(window.devicePixelRatio || 1, CFG.maxDpr);
    /* 大画布自适应降采样：描边成本随像素面积线性上升，2x 屏需按面积回退，
       否则 4K/2x 屏上帧率会断崖下跌。 */
    var area = w * h;
    if (area > 1600000) dpr = Math.min(dpr, 1.5);
    if (area > 2400000) dpr = Math.min(dpr, 1.25);
    if (!force && w === S.w && h === S.h && dpr === S.dpr) return;
    var sizeChanged = w !== S.w || h !== S.h;
    S.w = w;
    S.h = h;
    S.dpr = dpr;
    S.canvas.width = Math.round(w * dpr);
    S.canvas.height = Math.round(h * dpr);
    S.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    /* 流场 + 扭曲场 */
    S.cols = CFG.fieldCols;
    S.rows = Math.max(18, Math.round(CFG.fieldRows * (h / Math.max(1, 900))));
    S.field = new Float32Array(S.cols * S.rows * 2);
    S.wCols = 32;
    S.wRows = Math.max(10, Math.round(14 * (h / Math.max(1, 900))));
    S.warp = new Float32Array(S.wCols * S.wRows * 2);
    buildField(0);

    /* 晕染层：低分辨率离屏画布（放大上采样 → 天然柔化） */
    if (S.bleedCtx) {
      S.bleedEl.width = Math.max(1, Math.round(w * CFG.bleedScale));
      S.bleedEl.height = Math.max(1, Math.round(h * CFG.bleedScale));
      S.bleedScale = S.bleedEl.width / w;
      S.bleedCtx.setTransform(S.bleedScale, 0, 0, S.bleedScale, 0, 0);
      S.bleedCtx.clearRect(0, 0, w, h);
    }

    buildSpine();
    if (sizeChanged || !S.parts.length) spawnParticles(density(w, h));
  }

  /* ---------------- 配色 ---------------- */
  function readTheme() {
    var t = document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
    if (t !== S.theme) {
      S.theme = t;
      S.tones = t === 'light' ? TONES_LIGHT : TONES_DARK;
      if (S.ctx) S.ctx.clearRect(0, 0, S.w, S.h);
      /* 晕染层里存着旧色调的墨，换主题必须清掉 */
      if (S.bleedCtx) S.bleedCtx.clearRect(0, 0, S.w, S.h);
    }
  }

  /* ---------------- 主循环 ---------------- */
  function frame(now) {
    S.raf = requestAnimationFrame(frame);
    var ctx = S.ctx;
    if (!ctx) return;
    if (document.hidden) {
      S.last = now;
      stop();
      return;
    }
    // 切到网页标签时 #startPage.hidden=true，但 document.hidden 仍是 false：
    // 不主动停，粒子物理与双 canvas 会继续每帧占满 UI 主线程。
    if (S.host && S.host.hidden) {
      S.last = now;
      stop();
      return;
    }

    var dt = S.last ? Math.min(50, now - S.last) : 16;
    S.last = now;
    var dtN = dt / 16.67;

    readTheme();

    var ts = now / 1000; // 秒
    buildField(ts);

    var parts = S.parts;
    var m = S.mouse;
    var R = CFG.mouseRadius;

    if (m.active) {
      var dx = m.x - m.px,
        dy = m.y - m.py;
      var sp = Math.sqrt(dx * dx + dy * dy);
      m.energy = m.energy * 0.78 + Math.min(1.8, sp / 11) * 0.22;
      m.burst = Math.min(1, sp / 22);
    } else {
      m.energy *= 0.92;
      m.burst *= 0.9;
    }
    m.px = m.x;
    m.py = m.y;

    /* 抓取状态：按住时记录指针速度，松手时启动一圈扩散冲量 */
    var g = S.grab;
    if (g.active) {
      g.vx = g.vx * 0.62 + (g.x - g.px) * 0.38;
      g.vy = g.vy * 0.62 + (g.y - g.py) * 0.38;
      var gsp = Math.sqrt(g.vx * g.vx + g.vy * g.vy);
      g.power = Math.min(1, gsp / 13);
      g.px = g.x;
      g.py = g.y;
    } else {
      g.vx *= 0.86;
      g.vy *= 0.86;
      g.power *= 0.9;
    }
    var pulse = S.pulse;
    if (pulse.life > 0) {
      pulse.t += dt;
      if (pulse.t >= pulse.life) pulse.life = 0;
    }

    /* 双相火花：加强点快速外扩并拖出亮线，减弱点减速内收并留下冷色微尘 */
    var sparks = S.sparks;
    for (var si = sparks.length - 1; si >= 0; si--) {
      var sp2 = sparks[si];
      sp2.t += dt;
      if (sp2.t >= sp2.life) {
        sparks.splice(si, 1);
        continue;
      }
      var sd = Math.pow(sp2.kind === 'boost' ? 0.968 : 0.94, dtN);
      sp2.vx *= sd;
      sp2.vy *= sd;
      if (sp2.kind === 'damp') {
        var sx = sp2.x - sp2.cx,
          sy = sp2.y - sp2.cy;
        var sr = Math.sqrt(sx * sx + sy * sy) || 1;
        sp2.vx -= (sx / sr) * 0.16 * dtN;
        sp2.vy -= (sy / sr) * 0.16 * dtN;
        sp2.vx += (-sy / sr) * 0.05 * dtN;
        sp2.vy += (sx / sr) * 0.05 * dtN;
      }
      sp2.x += sp2.vx * dtN;
      sp2.y += sp2.vy * dtN;
    }

    var curlGain = CFG.curlGain;
    var damping = Math.pow(CFG.damping, dtN);
    var mouseGain = CFG.mouseGain * m.energy;
    var burst = m.burst;
    var grabR2 = CFG.grabRadius * CFG.grabRadius;

    for (var i = 0; i < parts.length; i++) {
      var p = parts[i];

      /* 丝粒子沿法向缓慢游走 + 沿骨架轻微呼吸 */
      if (p.kind === 'silk') {
        p.v =
          p.vc +
          Math.sin(ts * p.wob + p.phase) * p.wobAmp +
          Math.sin(p.s * 9.3 + p.wavePhase) * S.offsetMax * 0.16;
        p.s = clamp(p.sBase + Math.sin(ts * p.flowRate + p.phase) * 0.01, 0.002, 0.998);
      }

      sampleField(p.x, p.y, fTmp);
      var ax = fTmp.x * curlGain;
      var ay = fTmp.y * curlGain;

      var h = homeOf(p, ts);
      var k = p.kind === 'silk' ? CFG.spring : CFG.springLoose;

      /* 鼠标撕扯：斥力 + 局部弹簧松弛（被打散的粒子不会立刻归位） */
      if (mouseGain > 0.002) {
        var ox = p.x - m.x,
          oy = p.y - m.y;
        var d2 = ox * ox + oy * oy;
        if (d2 < R * R && d2 > 0.01) {
          var d = Math.sqrt(d2);
          var fall = 1 - d / R;
          /* 涡眼附近的斥力更强 —— 空洞被"戳穿"时颗粒四散最明显 */
          var edx = (p.x - S.eye.x) / S.eye.rx,
            edy = (p.y - S.eye.y) / S.eye.ry;
          var near = Math.sqrt(edx * edx + edy * edy) < 2.2 ? 1.45 : 1;
          var f = fall * fall * mouseGain * near * (p.kind === 'silk' ? 1 : 1.9);
          ax += (ox / d) * f;
          ay += (oy / d) * f;
          k *= 1 - 0.86 * fall * (0.35 + burst);
        }
      }

      /* 中心抓取：吸向指针 + 环流 + 拖拽惯性；被抓住的丝段暂时放松 home 弹簧 */
      var glow = 0;
      if (g.active) {
        var gx = p.x - g.x,
          gy = p.y - g.y;
        var gd2 = gx * gx + gy * gy;
        if (gd2 < grabR2) {
          var gd = Math.sqrt(gd2) || 1;
          var gf = 1 - gd / CFG.grabRadius;
          gf = gf * gf * (3 - 2 * gf); // 平滑边缘，避免抓取边界硬切
          glow = gf;
          var pull = gf * CFG.grabGain * 9;
          ax -= (gx / gd) * pull;
          ay -= (gy / gd) * pull;
          var swirl = gf * CFG.grabSwirl * (0.55 + g.power) * 3.2;
          ax -= (gy / gd) * swirl;
          ay += (gx / gd) * swirl;
          ax += g.vx * gf * CFG.grabDrag * 0.55;
          ay += g.vy * gf * CFG.grabDrag * 0.55;
          k *= 1 - 0.7 * gf;
        }
      }
      var pTint = p.pulseTint ? p.pulseTint * 0.9 : 0;
      if (pulse.life > 0) {
        var pt = pulse.t / pulse.life;
        var pr = pt * CFG.pulseRadius;
        var qx = p.x - pulse.x,
          qy = p.y - pulse.y;
        var qd = Math.sqrt(qx * qx + qy * qy) || 1;
        /* 节点沿圈缓慢旋转；cos 的正负半周分别落在加强点与减弱点上 */
        var wave = Math.cos(CFG.pulseNodes * (Math.atan2(qy, qx) - pulse.seed - pt * CFG.pulseSpin));
        var lobe = wave * wave;
        var boostBand = Math.max(0, 1 - Math.abs(qd - pr) / CFG.pulseBoostWidth);
        var dampBand = Math.max(0, 1 - Math.abs(qd - pr) / CFG.pulseDampWidth);
        var boost = wave > 0 ? lobe * boostBand * pulse.power : 0;
        var damp = wave < 0 ? lobe * dampBand * pulse.power : 0;
        if (boost > 0.002 || damp > 0.002) {
          var ux = qx / qd,
            uy = qy / qd;
          var push = (boost * CFG.pulseBoostGain - damp * CFG.pulseDampGain) * CFG.pulseGain * 9;
          ax += ux * push;
          ay += uy * push;
          /* 减弱点附带轻微切向收束，让丝束像被"捻"回去 */
          ax += -uy * damp * CFG.pulseGain * 2.4;
          ay += ux * damp * CFG.pulseGain * 2.4;
          if (boost > 0) pTint = boost;
          else if (damp > 0) pTint = -damp;
          glow = Math.max(glow, boost, damp * 0.55);
        }
      }
      /* 局部色相偏移：被抓住的丝段颜色加速流转，松手后缓慢回落 */
      p.pulseTint = pTint;
      p.toneShift = Math.max(p.toneShift ? p.toneShift * 0.92 : 0, glow * 0.7);

      ax += (h.x - p.x) * k;
      ay += (h.y - p.y) * k;

      p.vx = (p.vx + ax) * damping;
      p.vy = (p.vy + ay) * damping;
      p.x += p.vx * dtN;
      p.y += p.vy * dtN;
      p.hx = h.x;
      p.hy = h.y;

      if (p.x < -160 || p.x > S.w + 160 || p.y < -160 || p.y > S.h + 160) {
        p.x = h.x;
        p.y = h.y;
        p.vx = 0;
        p.vy = 0;
      }
    }

    /* ---- 渲染 ---- */
    var tones = S.tones;
    var nSub = Math.max(1, CFG.subLayers | 0);
    var drift = ts * CFG.familyDrift;

    /* 主画布：拖尾擦除 */
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = 'rgba(0,0,0,' + CFG.fade + ')';
    ctx.fillRect(0, 0, S.w, S.h);
    ctx.globalCompositeOperation = 'source-over';

    /* 路径分桶：色调 × 子层 —— 同色分多层，交叠处 alpha 真正叠加 */
    var filPaths = new Array(TONE_COUNT * nSub);
    var dustPaths = new Array(TONE_COUNT);
    for (var b = 0; b < filPaths.length; b++) filPaths[b] = null;
    for (var b2 = 0; b2 < dustPaths.length; b2++) dustPaths[b2] = null;

    /* 丝：按 s 连成连续流线；离位过远的点处断开，表现「被撕碎」 */
    var silks = S.silks;
    var breakAt = 34 + burst * 30;
    for (var s = 0; s < silks.length; s++) {
      var sk = silks[s];
      var pts = sk.parts;
      var curTone = -1,
        path = null,
        pen = false;
      var hx = 0,
        hy = 0; // 上一个采样点（二次贝塞尔控制点）
      var ax2 = 0,
        ay2 = 0; // 上一个锚点（路径当前所在位置）
      for (var j = 0; j < pts.length; j++) {
        var q = pts[j];
        var ddx = q.x - q.hx,
          ddy = q.y - q.hy;
        if (q.hidden || ddx * ddx + ddy * ddy > breakAt * breakAt) {
          pen = false;
          continue;
        }
        var tone = toneOf(q, drift);
        if (tone !== curTone) {
          curTone = tone;
          path = filPaths[tone * nSub + sk.sub];
          if (!path) {
            path = filPaths[tone * nSub + sk.sub] = new Path2D();
          }
          if (pen) {
            /* 换色但不断线：从上一个锚点续接 → 色相在途中平滑过渡 */
            path.moveTo(ax2, ay2);
          } else {
            path.moveTo(q.x, q.y);
            pen = true;
            ax2 = q.x;
            ay2 = q.y;
            hx = q.x;
            hy = q.y;
            if (q.gap) pen = false;
            continue;
          }
        }
        if (!pen) {
          path.moveTo(q.x, q.y);
          pen = true;
          ax2 = q.x;
          ay2 = q.y;
          hx = q.x;
          hy = q.y;
        } else {
          /* 中点平滑：控制点取上一点，锚点取中点 —— 丝不再有折角 */
          path.quadraticCurveTo(hx, hy, (hx + q.x) * 0.5, (hy + q.y) * 0.5);
          ax2 = (hx + q.x) * 0.5;
          ay2 = (hy + q.y) * 0.5;
          hx = q.x;
          hy = q.y;
        }
        if (q.gap) pen = false; // 断点：下一段另起，形成颗粒感
      }
    }

    /* 飞尘 */
    for (var i2 = 0; i2 < parts.length; i2++) {
      var w = parts[i2];
      if (w.kind === 'silk' || w.hidden) continue;
      var tone2 = toneOf(w, drift);
      var dp = dustPaths[tone2];
      if (!dp) {
        dp = dustPaths[tone2] = new Path2D();
      }
      var dd = w.x - w.hx,
        de = w.y - w.hy;
      var shattered = dd * dd + de * de > breakAt * breakAt;
      var sz = w.size * (shattered ? 1.05 : 0.88);
      dp.rect(w.x - sz * 0.5, w.y - sz * 0.5, sz, sz);
    }

    /* ---- 晕染层：宽线宽 + 低浓度落墨，缓慢消退 → 纸面洇散质感 ----
     * 性能：12 个色调的丝径归并成 4 条「族级」Path2D，描边次数 12 → 4。
     * 晕染本就是模糊混合，族内三档浓度合并后肉眼几乎无差别。            */
    var bctx = S.bleedCtx;
    if (bctx && CFG.bleedEnabled) {
      /* 淡化每帧做（一次全屏 fillRect，成本极低）；
       * 落墨降频到每 bleedInterval 帧一次 —— 稳态浓度 = 落墨率 / 淡化率，与逐帧一致。 */
      bctx.globalCompositeOperation = 'destination-out';
      bctx.fillStyle = 'rgba(0,0,0,' + CFG.bleedFade + ')';
      bctx.fillRect(0, 0, S.w, S.h);
      bctx.globalCompositeOperation = 'source-over';
      bctx.lineCap = 'round';
      bctx.lineJoin = 'round';

      S.bleedTick = (S.bleedTick || 0) + 1;
      if (S.bleedTick % Math.max(1, CFG.bleedInterval | 0) === 0) {
        var bleedFam = new Array(TONE_FAMILIES);
        for (var bf = 0; bf < TONE_FAMILIES; bf++) bleedFam[bf] = null;
        if (HAS_ADDPATH) {
          for (var t = 0; t < filPaths.length; t++) {
            if (!filPaths[t]) continue;
            var toneIdx = (t / nSub) | 0;
            var famIdx = (toneIdx / TONE_DEPTHS) | 0;
            if (!bleedFam[famIdx]) bleedFam[famIdx] = new Path2D();
            bleedFam[famIdx].addPath(filPaths[t]);
          }
        }
        /* 族代表色取该族中档（深度 1），线宽取该族最粗档 */
        for (var bf2 = 0; bf2 < TONE_FAMILIES; bf2++) {
          if (!bleedFam[bf2]) continue;
          bctx.globalAlpha = CFG.bleedInk;
          bctx.strokeStyle = tones[bf2 * TONE_DEPTHS + 1];
          bctx.lineWidth = FIL_WIDTH[0] * CFG.bleedWidth;
          bctx.stroke(bleedFam[bf2]);
        }
        if (!HAS_ADDPATH) {
          /* 降级：逐色调描边（12 次） */
          for (var t9 = 0; t9 < filPaths.length; t9++) {
            if (!filPaths[t9]) continue;
            var toneIdx9 = (t9 / nSub) | 0;
            bctx.globalAlpha = CFG.bleedInk;
            bctx.strokeStyle = tones[toneIdx9];
            bctx.lineWidth = FIL_WIDTH[toneIdx9 % TONE_DEPTHS] * CFG.bleedWidth;
            bctx.stroke(filPaths[t9]);
          }
        }
        for (var t5 = 0; t5 < dustPaths.length; t5++) {
          if (!dustPaths[t5]) continue;
          bctx.globalAlpha = CFG.dustAlpha;
          bctx.fillStyle = tones[t5];
          bctx.fill(dustPaths[t5]);
        }
        bctx.globalAlpha = 1;
      }
    }

    /* ---- 主层：清晰的丝线与飞尘 ---- */
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (var t3 = 0; t3 < TONE_COUNT; t3++) {
      var dep3 = t3 % TONE_DEPTHS;
      for (var sl = 0; sl < nSub; sl++) {
        var pth = filPaths[t3 * nSub + sl];
        if (!pth) continue;
        ctx.globalAlpha = FIL_ALPHA[dep3];
        ctx.strokeStyle = tones[t3];
        ctx.lineWidth = FIL_WIDTH[dep3];
        ctx.stroke(pth);
      }
    }
    /* 暗色主题给象牙墨核叠一层极弱的加色高光：细如金属丝的"流光"，不增加 draw call 类别 */
    if (S.theme === 'dark') {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.075;
      ctx.strokeStyle = tones[0];
      ctx.lineWidth = FIL_WIDTH[0] * 0.5;
      for (var sh = 0; sh < nSub; sh++) {
        var corePath = filPaths[sh];
        if (corePath) ctx.stroke(corePath);
      }
      ctx.restore();
    }
    for (var t4 = 0; t4 < TONE_COUNT; t4++) {
      if (!dustPaths[t4]) continue;
      ctx.globalAlpha = DUST_ALPHA[t4 % TONE_DEPTHS];
      ctx.fillStyle = tones[t4];
      ctx.fill(dustPaths[t4]);
    }
    ctx.globalAlpha = 1;

    /* 交互反馈：抓取点的同心光晕 + 双相扩散环 + 两类节点火花 */
    if (g.active || pulse.life > 0 || sparks.length) {
      var pc = PULSE_COLORS[S.theme === 'dark' ? 'dark' : 'light'];
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      if (g.active) {
        ctx.globalAlpha = 0.12 + g.power * 0.16;
        ctx.strokeStyle = tones[4];
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(g.x, g.y, 12 + g.power * 12, 0, TAU);
        ctx.stroke();
        ctx.globalAlpha = 0.08 + g.power * 0.1;
        ctx.beginPath();
        ctx.arc(g.x, g.y, 26 + g.power * 18, 0, TAU);
        ctx.stroke();
      }
      if (pulse.life > 0) {
        var pn = Math.max(2, CFG.pulseNodes | 0);
        var pt2 = pulse.t / pulse.life;
        var rr = pt2 * CFG.pulseRadius;
        var ra = (1 - pt2) * 0.62 * pulse.power;
        var phase2 = pulse.seed + pt2 * CFG.pulseSpin;
        for (var ni = 0; ni < pn; ni++) {
          var isBoost = ni % 2 === 0;
          var na = phase2 + (ni / pn) * TAU;
          ctx.globalAlpha = ra * (isBoost ? 0.9 : 0.44);
          ctx.strokeStyle = pc[isBoost ? 'boost' : 'damp'][(ni >> 1) % 2];
          ctx.lineWidth = isBoost ? 1.8 : 1;
          ctx.beginPath();
          ctx.arc(pulse.x, pulse.y, rr, na - CFG.pulseNodeArc, na + CFG.pulseNodeArc);
          ctx.stroke();
          /* 节点刻度：加强点向外长针，减弱点向内短针 */
          var r0 = rr + (isBoost ? 2 : -9);
          var r1 = rr + (isBoost ? 11 : -1);
          ctx.globalAlpha = ra * (isBoost ? 0.8 : 0.38);
          ctx.beginPath();
          ctx.moveTo(pulse.x + Math.cos(na) * r0, pulse.y + Math.sin(na) * r0);
          ctx.lineTo(pulse.x + Math.cos(na) * r1, pulse.y + Math.sin(na) * r1);
          ctx.stroke();
        }
      }
      /* 火花绘制：加强＝暖色亮线，减弱＝冷色柔点 */
      for (var sj = 0; sj < sparks.length; sj++) {
        var sk2 = sparks[sj];
        var fade = 1 - sk2.t / sk2.life;
        var colorSet = pc[sk2.kind];
        var col = colorSet[sk2.tone];
        if (sk2.kind === 'boost') {
          ctx.globalAlpha = fade * 0.78;
          ctx.strokeStyle = col;
          ctx.lineWidth = sk2.size;
          ctx.beginPath();
          ctx.moveTo(sk2.x - sk2.vx * 1.7, sk2.y - sk2.vy * 1.7);
          ctx.lineTo(sk2.x, sk2.y);
          ctx.stroke();
        } else {
          ctx.globalAlpha = fade * 0.42;
          ctx.fillStyle = col;
          ctx.beginPath();
          ctx.arc(sk2.x, sk2.y, sk2.size, 0, TAU);
          ctx.fill();
        }
      }
      ctx.restore();
    }
  }

  /* ---------------- 交互 ---------------- */
  function onMove(e) {
    if (!S.canvas) return;
    var r = S.canvas.getBoundingClientRect();
    var nx = e.clientX - r.left;
    var ny = e.clientY - r.top;
    /* 抓取中：即使指针滑出画布也继续跟进，松手位置才准 */
    if (S.grab.active && (S.grab.id == null || e.pointerId === S.grab.id)) {
      S.grab.x = nx;
      S.grab.y = ny;
    }
    // 指针离开画布范围即停止施力
    if (nx < -40 || nx > r.width + 40 || ny < -40 || ny > r.height + 40) {
      S.mouse.active = false;
      S.mouse.energy = 0;
      S.mouse.burst = 0;
      return;
    }
    if (!S.mouse.active) {
      S.mouse.px = nx;
      S.mouse.py = ny;
    }
    S.mouse.x = nx;
    S.mouse.y = ny;
    S.mouse.active = true;
    if (!S.moved) {
      S.moved = true;
      if (S.hint) S.hint.classList.add('is-off');
    }
  }
  function onLeave() {
    S.mouse.active = false;
    S.mouse.energy = 0;
    S.mouse.burst = 0;
  }

  /** 松手瞬间按节点角度撒出两类火花：暖色外扩亮线 / 冷色内收微尘 */
  function spawnPulseSparks(pulse) {
    var pn = Math.max(2, CFG.pulseNodes | 0);
    var sparks = S.sparks;
    sparks.length = 0;
    var ringSpeed = (CFG.pulseRadius / CFG.pulseLife) * 16.67;
    for (var i = 0; i < pn; i++) {
      var isBoost = i % 2 === 0;
      var base = pulse.seed + (i / pn) * TAU;
      var n = isBoost ? 6 : 4;
      for (var j = 0; j < n; j++) {
        var a = base + (Math.random() - 0.5) * (isBoost ? 0.2 : 0.32);
        var speed = ringSpeed * (isBoost ? 1.05 + Math.random() * 0.45 : 0.62 + Math.random() * 0.22);
        var r0 = 6 + Math.random() * 10;
        sparks.push({
          kind: isBoost ? 'boost' : 'damp',
          x: pulse.x + Math.cos(a) * r0,
          y: pulse.y + Math.sin(a) * r0,
          vx: Math.cos(a) * speed,
          vy: Math.sin(a) * speed,
          cx: pulse.x,
          cy: pulse.y,
          t: 0,
          life: CFG.pulseSparkLife * (isBoost ? 0.85 + Math.random() * 0.3 : 1.08 + Math.random() * 0.22),
          size: isBoost ? 0.9 + Math.random() * 0.8 : 0.8 + Math.random() * 0.9,
          tone: (i >> 1) % 2,
        });
      }
    }
    if (sparks.length > 112) sparks.splice(0, sparks.length - 112);
  }

  /** 按住丝束中心：只有点在骨架附近才接管，按钮/链接上的点击不抢 */
  function onDown(e) {
    if (!S.canvas || S.grab.active) return;
    if (e.button != null && e.button !== 0) return;
    var t = e.target;
    if (t && typeof t.closest === 'function' && t.closest('button, a, input, textarea, select, [role="button"]')) {
      return;
    }
    var r = S.canvas.getBoundingClientRect();
    var nx = e.clientX - r.left;
    var ny = e.clientY - r.top;
    if (!nearSpine(nx, ny, CFG.grabRadius)) return;
    var g = S.grab;
    g.active = true;
    g.id = e.pointerId;
    g.x = g.px = nx;
    g.y = g.py = ny;
    g.vx = g.vy = 0;
    g.power = 0;
    S.pulse.life = 0;
    S.sparks.length = 0;
    S.moved = true;
    if (S.hint) S.hint.classList.add('is-off');
  }

  /** 松手：用当前拖拽速度决定涟漪强度 */
  function onUp(e) {
    var g = S.grab;
    if (!g.active) return;
    if (e && e.pointerId != null && g.id != null && e.pointerId !== g.id) return;
    var sp = Math.sqrt(g.vx * g.vx + g.vy * g.vy);
    g.active = false;
    g.id = null;
    S.pulse.x = g.x;
    S.pulse.y = g.y;
    S.pulse.t = 0;
    S.pulse.life = CFG.pulseLife;
    S.pulse.power = 0.55 + Math.min(1, sp / 16) * 0.45;
    S.pulse.seed = Math.random() * TAU;
    spawnPulseSparks(S.pulse);
  }

  function onBlur() {
    onUp(null);
    onLeave();
  }

  /* ---------------- 启动 / 销毁 ---------------- */
  function hiddenNow() {
    return document.hidden || !!(S.host && S.host.hidden);
  }
  function start() {
    if (S.raf) cancelAnimationFrame(S.raf);
    S.last = 0;
    S.raf = hiddenNow() ? 0 : requestAnimationFrame(frame);
  }
  function stop() {
    if (S.raf) cancelAnimationFrame(S.raf);
    S.raf = 0;
    // 切走时可能收不到 pointerup：显式释放抓取，避免回来还处于按下态
    S.grab.active = false;
    S.grab.id = null;
    S.pulse.life = 0;
    S.sparks.length = 0;
  }
  /** 起始页重新可见时恢复循环（不重建粒子场） */
  function resume() {
    if (S.raf || !S.ctx || hiddenNow()) return;
    S.last = 0;
    S.raf = requestAnimationFrame(frame);
  }
  function onVisibility() {
    if (!document.hidden) resume();
  }

  /** 建立晕染层画布：插在主画布之前，作为其下方的「洇痕底」 */
  function ensureBleedCanvas() {
    var host = S.canvas.parentNode;
    if (!host) return;
    var el = host.querySelector('.lb__bleed');
    if (!el) {
      el = document.createElement('canvas');
      el.className = 'lb__bleed';
      el.setAttribute('aria-hidden', 'true');
      host.insertBefore(el, S.canvas);
    }
    S.bleedEl = el;
    S.bleedCtx = el.getContext('2d', { alpha: true });
    if (S.bleedCtx) {
      el.style.filter = 'blur(' + CFG.bleedBlur + 'px)';
      el.style.opacity = String(CFG.bleedMix);
    }
  }

  function init() {
    // AI 模式起始页是一屏表单，看不到粒子雕塑：直接从源头不初始化，
    // 避免 DOMContentLoaded 自动启动后空转抢主线程。切到浏览模式再显式调用。
    var hostEl = document.getElementById('startPage');
    if (hostEl && hostEl.dataset.view === 'ai') return;

    if (S.teardown) {
      S.teardown();
      S.teardown = null;
    }

    S.host = document.getElementById('startPage');
    S.canvas = document.getElementById('lbCanvas');
    if (!S.canvas) return;
    S.ctx = S.canvas.getContext('2d', { alpha: true });
    if (!S.ctx) return;

    /* 晕染层画布与主画布叠放：两者都用 position:absolute 铺满舞台 */
    ensureBleedCanvas();
    S.canvas.style.position = 'absolute';
    S.canvas.style.inset = '0';
    S.canvas.style.width = '100%';
    S.canvas.style.height = '100%';
    if (S.bleedEl) {
      S.bleedEl.style.position = 'absolute';
      S.bleedEl.style.inset = '0';
      S.bleedEl.style.width = '100%';
      S.bleedEl.style.height = '100%';
      S.bleedEl.style.pointerEvents = 'none';
    }

    S.moved = false;
    readTheme();
    resize(true);

    var onResize = function () {
      resize(false);
    };
    window.addEventListener('resize', onResize);
    document.addEventListener('visibilitychange', onVisibility);

    // 监听整页，鼠标在文字上移动时也能拨动流场；按下只在丝束中心生效
    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerdown', onDown, { passive: true });
    window.addEventListener('pointerup', onUp, { passive: true });
    window.addEventListener('pointercancel', onUp, { passive: true });
    window.addEventListener('blur', onBlur);
    document.addEventListener('pointerleave', onLeave, { passive: true });

    if (window.MutationObserver) {
      S.observer = new MutationObserver(function () {
        readTheme();
      });
      S.observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-theme'],
      });
    }

    S.hint = document.getElementById('lbHint');

    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      buildField(0);
      var ctx = S.ctx;
      ctx.clearRect(0, 0, S.w, S.h);
      /* 静态降级：按色调分 12 组画方块点 */
      for (var l = 0; l < TONE_COUNT; l++) {
        ctx.fillStyle = S.tones[l];
        ctx.globalAlpha = 0.3;
        for (var i = 0; i < S.parts.length; i++) {
          var p = S.parts[i];
          if (toneOf(p, 0) !== l) continue;
          ctx.fillRect(p.hx - 1, p.hy - 1, p.size * 1.5, p.size * 1.5);
        }
      }
      ctx.globalAlpha = 1;
    } else {
      start();
    }

    S.teardown = function () {
      stop();
      window.removeEventListener('resize', onResize);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('pointerleave', onLeave);
      document.removeEventListener('visibilitychange', onVisibility);
      if (S.observer) {
        S.observer.disconnect();
        S.observer = null;
      }
      S.host = null;
      S.canvas = null;
      S.ctx = null;
      S.hint = null;
      S.bleedEl = null;
      S.bleedCtx = null;
    };
  }

  window.initLiquid = init;
  window.resumeLiquid = resume;
  window.__liquid = {
    particleCount: function () {
      return S.parts.length;
    },
    filamentCount: function () {
      var n = 0;
      for (var i = 0; i < S.parts.length; i++) if (S.parts[i].kind === 'silk') n++;
      return n;
    },
    silkCount: function () {
      return S.silks.length;
    },
    energy: function () {
      return S.mouse.energy;
    },
    burst: function () {
      return S.mouse.burst;
    },
    grabState: function () {
      return {
        active: S.grab.active,
        power: +S.grab.power.toFixed(3),
        pulse: S.pulse.life > 0,
        pulseNodes: CFG.pulseNodes | 0,
        sparks: S.sparks.length,
        boostSparks: S.sparks.filter(function (s) { return s.kind === 'boost'; }).length,
        dampSparks: S.sparks.filter(function (s) { return s.kind === 'damp'; }).length,
      };
    },
    theme: function () {
      return S.theme;
    },
    running: function () {
      return !!S.raf;
    },
    /** 立即停转（供切标签等显式调用，不必等下一帧命中 hidden 判断） */
    stop: stop,
    resume: resume,
    /** 调试：改参数并立即重建 */
    setParam: function (k, v) {
      if (k in CFG) {
        CFG[k] = v;
        S.parts = [];
        resize(true);
        return true;
      }
      return false;
    },
    cfg: function () {
      return CFG;
    },
    /** 调试：色相直方图（看多元色分布） */
    toneHistogram: function () {
      var h = new Array(TONE_COUNT);
      for (var i = 0; i < TONE_COUNT; i++) h[i] = 0;
      for (var j = 0; j < S.parts.length; j++) h[toneOf(S.parts[j], 0)]++;
      return h;
    },
    /** 调试：取骨架上一点的像素坐标（供交互验收） */
    spinePoint: function (u) {
      var p = spineAt(u);
      return { x: p.x, y: p.y };
    },
    /** 调试：控制点索引 → 弧长参数 */
    cpArc: function () {
      return (S.cpArc || []).slice();
    },
    /** 调试：当前骨架的弧长总长与包围盒 */
    spineInfo: function () {
      var L = CFG.spineLUT,
        lut = S.lut;
      var x0 = 1e9,
        x1 = -1e9,
        y0 = 1e9,
        y1 = -1e9;
      for (var i = 0; i < L; i++) {
        var x = lut[i * 4],
          y = lut[i * 4 + 1];
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
      return {
        len: Math.round(S.spineLen),
        box: [Math.round(x0), Math.round(y0), Math.round(x1), Math.round(y1)],
        w: Math.round(x1 - x0),
        h: Math.round(y1 - y0),
        ratio: +((y1 - y0) / Math.max(1, x1 - x0)).toFixed(3),
        eye: {
          x: Math.round(S.eye.x),
          y: Math.round(S.eye.y),
          rx: Math.round(S.eye.rx),
          ry: Math.round(S.eye.ry),
        },
      };
    },
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  }
})();
