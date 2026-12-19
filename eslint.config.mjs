import js from '@eslint/js';

/**
 * ESLint 配置（flat config，ESLint 9+ / 10）。
 *
 * 设计原则（本轮阶段一）：**只报错不阻断**。
 * 现有代码 6 万余行、引号风格混用（app.js 单引号 6122/双引号 2682，
 * main.mjs 反之），若一次性开严格风格规则会冒出数千条告警，
 * 结果只会让所有人无视 lint 输出。因此这里只启用
 * 「真错误 + 高风险模式」两类规则，风格类交给 Prettier 单独处理。
 *
 * 后续收紧路径见 README「CI 与 lint」一节。
 */
export default [
  {
    ignores: [
      'node_modules/**',
      'release/**',
      'out/**',
      'dist/**',
      // 装机版引擎产物（build-engine.mjs 生成）：24k+ 行的打包代码，
      // 对生成物做 lint 只会产生 no-undef 噪声（实测 84 条），
      // 真正的源文件在 src/ 与 demo/ 下，已被正常覆盖。
      'engine/**',
      // pdf.js 官方预编译 bundle（S4-0 vendor，4.10.38）：3MB 生成物，
      // 含大量 es/no-* 规则不支持的旧写法；源文件不在本仓，lint 无判别力。
      // 与 .prettierignore 对这两个文件的排除保持同一口径。
      'electron/scholar/vendor/pdf.mjs',
      'electron/scholar/vendor/pdf.worker.mjs',
      // 本机 Python 语音依赖 venv（faster-whisper 等），CI 干净 clone 上不存在。
      '.deps-venv/**',
      '.tmp/**',
      '.workbuddy/**',
      '.workbuddy-ai/**',
      'tmp/**',
      '_archive/**',
      '_vo_preview/**',
      'output/**',
      '.trae/**',
      '.trae-html-share-packages/**',
      '.tabbit-tmp/**',
      '.box-agent/**',
      '.box-agent-scratch/**',
      '.data-e2e/**',
      'demo/.data/**',
      'models/**',
      'downloads/**',
      '**/*.min.js',
      'demo/.data/**',

      // 本机临时/产物目录：与 .gitignore 保持同步。
      // 不同步的话，`npm run lint` 会把一次性探针与 Gradle/Android 产物算进来，
      // 报出数千条 no-undef（这些文件在 CI 的干净 clone 上根本不存在），
      // 结果本地 lint 永远红、真正需要关注的错误被噪声淹没。
      '_fmtprobe/**',
      '_fmtprobe.js',
      // 以 _ 开头的一次性探针（本项目历史上用过 _ast*.mjs 等做结构分析）。
      // 它们不进库、也不在干净 clone 上存在，不该影响 lint 判定。
      '_*.mjs',
      '_*.json',
      '_*.txt',
      'probe-*.mjs',
      'probe-*.cjs',
      '.tmp-ai-desktop*/**',
      '.cdp-*/**',
      'android-dist/**',
      'android-stage0/**/android/build/**',
      'android-stage0/**/android/app/build/**',
      'android-stage0/**/android/app/src/main/assets/**',
      'android-stage0/**/android/capacitor-cordova-android-plugins/build/**',
      'android-stage0/**/www/**',
      'android-bridge/*.global.js',
      'MiniBrowser-29Themes-0.1.180/**',
      'site/assets/js/omnibox-engine.js',

      // .ts 交给 tsc 管（tsconfig 已 include src/test/demo/eval）。
      // 原因：本项目 TypeScript 为 7.x，而 typescript-eslint 的 peer 要求
      // <6.1.0，强装会引入不一致的解析器。分工如下——
      //   ESLint → app.js / main.mjs / scripts 等 JS 系（tsc 不覆盖的 5.5 万行）
      //   tsc    → src / test / demo / eval 的 TS 系（2.9 万行）
      // 两者互补且不重叠，CI 两个都跑。
      '**/*.ts',
      '**/*.html',
    ],
  },

  // 1) 通用 JS 语法与真错误
  {
    ...js.configs.recommended,
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
    },
    rules: {
      ...js.configs.recommended.rules,

      // —— 高危模式：这两条抓的是真 bug，不是风格 ——
      'no-undef': 'error',
      'no-unused-vars': [
        'warn',
        {
          args: 'none',
          caughtErrors: 'none',
          ignoreRestSiblings: true,
        },
      ],

      // `==` 在比较 null/undefined 时是有意用法，只警告不强制
      eqeqeq: ['warn', 'smart'],

      // 禁止意外全局（拼错变量名会静默创建全局，是典型隐蔽 bug）
      'no-implicit-globals': 'error',

      // —— 以下四条属「更严谨写法」建议，不是缺陷 ——
      // 本项目既有代码在抛错时未统一挂 cause；改造面大且无功能收益，先不阻断
      'preserve-caught-error': 'off',
      // 正则里有大量有意转义（如 \[ \s 在字符类内），逐个核验成本高于收益
      'no-useless-escape': 'off',
      // 控制字符正则是「清理不可见字符」的必要手段（content-preload 里就这么用）
      'no-control-regex': 'off',
      // [, ""] 是「匹配失败取空串」的惯用写法，不是漏写元素
      'no-sparse-arrays': 'off',

      // 空 catch 块在「忽略已知失败」场景下是有意写法（本项目大量使用），不视为错误
      'no-empty': ['warn', { allowEmptyCatch: true }],

      // 既有代码里存在「先赋值再覆盖」的写法，属可读性问题而非缺陷，不阻断
      'no-useless-assignment': 'off',

      // 注释里刻意写出零宽空格/全角空格，用来说明"某控件名带不可见字符"这个实测事实
      // （如 explorer.mjs 里「复制\u200b\u200b」必须用 contains 匹配）。
      // 这是有价值的一手记录，不该被当排版错误删掉；允许出现在注释与字符串里。
      'no-irregular-whitespace': [
        'error',
        { skipComments: true, skipStrings: true, skipTemplates: true },
      ],

      // 保留：基础 recommended 里已有，这里显式声明意图
      'no-dupe-keys': 'error',
      'no-unreachable': 'error',
      'no-cond-assign': 'error',
      'no-constant-condition': ['error', { checkLoops: false }],
    },
  },

  // 1.5) 注入页面的 preload 脚本：跑在「网页上下文」，全局由被测页面提供。
  //     这类文件里的 window/document/自定义全局本就是页面的，逐个声明没意义，
  //     因此关闭 no-undef —— 但保留其余 recommended 规则（真错误仍会报）。
  {
    files: [
      'electron/**/content-preload.cjs',
      'scripts/fingerprint-collect.js',
      'scripts/probe-electron.cjs',
    ],
    languageOptions: {
      sourceType: 'script',
      globals: {
        window: 'readonly',
        document: 'readonly',
        console: 'readonly',
        navigator: 'readonly',
        location: 'readonly',
        chrome: 'readonly',
        require: 'readonly',
        module: 'readonly',
        exports: 'readonly',
        process: 'readonly',
        Buffer: 'readonly',
        self: 'readonly',
        globalThis: 'readonly',
      },
    },
    rules: {
      // 页面注入脚本必须容忍被测页面的任意全局；no-undef 在此无判别力
      'no-undef': 'off',
      'no-empty': 'off',
    },
  },

  // 2) 渲染层与主进程：跑在浏览器/Electron，不是 Node
  {
    files: ['app.js', 'liquid-start.js', 'scroll-story/**/*.js', 'overview.html'],
    languageOptions: {
      globals: {
        window: 'readonly',
        document: 'readonly',
        navigator: 'readonly',
        localStorage: 'readonly',
        sessionStorage: 'readonly',
        requestAnimationFrame: 'readonly',
        cancelAnimationFrame: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        setInterval: 'readonly',
        clearInterval: 'readonly',
        console: 'readonly',
        performance: 'readonly',
        fetch: 'readonly',
        URL: 'readonly',
        URLSearchParams: 'readonly',
        Blob: 'readonly',
        File: 'readonly',
        FileReader: 'readonly',
        Image: 'readonly',
        Audio: 'readonly',
        Event: 'readonly',
        CustomEvent: 'readonly',
        DOMParser: 'readonly',
        IntersectionObserver: 'readonly',
        ResizeObserver: 'readonly',
        MutationObserver: 'readonly',
        AbortController: 'readonly',
        HTMLElement: 'readonly',
        Node: 'readonly',
        NodeList: 'readonly',
        getComputedStyle: 'readonly',
        matchMedia: 'readonly',
        structuredClone: 'readonly',
        queueMicrotask: 'readonly',
        crypto: 'readonly',
        atob: 'readonly',
        btoa: 'readonly',
        TextEncoder: 'readonly',
        TextDecoder: 'readonly',
        location: 'readonly',
        history: 'readonly',
        screen: 'readonly',
        alert: 'readonly',
        confirm: 'readonly',
        prompt: 'readonly',
        CSS: 'readonly',
        Element: 'readonly',
        HTMLCanvasElement: 'readonly',
        HTMLInputElement: 'readonly',
        DataTransfer: 'readonly',
        ClipboardEvent: 'readonly',
        DragEvent: 'readonly',
        requestIdleCallback: 'readonly',
        Path2D: 'readonly',
        PerformanceObserver: 'readonly',
        ImageData: 'readonly',
        OffscreenCanvas: 'readonly',
        createImageBitmap: 'readonly',
        SpeechSynthesisUtterance: 'readonly',
        MediaRecorder: 'readonly',
      },
    },
  },

  // 2.5) demo / scroll-story：纯浏览器页面脚本（无 preload，全局来自 window）
  {
    files: ['demo/**/*.js', 'demo/**/*.mjs', 'scroll-story/**/*.js'],
    languageOptions: {
      globals: {
        window: 'readonly',
        document: 'readonly',
        navigator: 'readonly',
        location: 'readonly',
        history: 'readonly',
        screen: 'readonly',
        innerWidth: 'readonly',
        innerHeight: 'readonly',
        addEventListener: 'readonly',
        removeEventListener: 'readonly',
        requestAnimationFrame: 'readonly',
        cancelAnimationFrame: 'readonly',
        requestIdleCallback: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        setInterval: 'readonly',
        clearInterval: 'readonly',
        console: 'readonly',
        performance: 'readonly',
        MutationObserver: 'readonly',
        ResizeObserver: 'readonly',
        IntersectionObserver: 'readonly',
        WebSocket: 'readonly',
        fetch: 'readonly',
        URL: 'readonly',
        URLSearchParams: 'readonly',
        DOMParser: 'readonly',
        Blob: 'readonly',
        File: 'readonly',
        FileReader: 'readonly',
        Image: 'readonly',
        Audio: 'readonly',
        Event: 'readonly',
        CustomEvent: 'readonly',
        KeyboardEvent: 'readonly',
        Node: 'readonly',
        Element: 'readonly',
        HTMLElement: 'readonly',
        getComputedStyle: 'readonly',
        matchMedia: 'readonly',
        structuredClone: 'readonly',
        queueMicrotask: 'readonly',
      },
    },
  },

  // 2.6) electron/omni/engine.js：注入页面的浏览器侧引擎
  {
    files: ['electron/omni/**/*.js', 'electron/omni/**/*.mjs'],
    languageOptions: {
      globals: {
        window: 'readonly',
        document: 'readonly',
        console: 'readonly',
        URL: 'readonly',
        URLSearchParams: 'readonly',
        requestIdleCallback: 'readonly',
        requestAnimationFrame: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        setInterval: 'readonly',
        clearInterval: 'readonly',
        performance: 'readonly',
        navigator: 'readonly',
        fetch: 'readonly',
        MutationObserver: 'readonly',
        structuredClone: 'readonly',
      },
    },
  },

  // 2.7) 宣传站：传统浏览器脚本，独立于 Electron 渲染层。
  {
    files: ['site/**/*.js'],
    languageOptions: {
      sourceType: 'script',
      globals: {
        window: 'readonly',
        document: 'readonly',
        localStorage: 'readonly',
        navigator: 'readonly',
        location: 'readonly',
        history: 'readonly',
        screen: 'readonly',
        console: 'readonly',
        performance: 'readonly',
        fetch: 'readonly',
        URL: 'readonly',
        URLSearchParams: 'readonly',
        Blob: 'readonly',
        Worker: 'readonly',
        Event: 'readonly',
        CustomEvent: 'readonly',
        KeyboardEvent: 'readonly',
        File: 'readonly',
        FileReader: 'readonly',
        Image: 'readonly',
        IntersectionObserver: 'readonly',
        MutationObserver: 'readonly',
        requestAnimationFrame: 'readonly',
        cancelAnimationFrame: 'readonly',
        Path2D: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        queueMicrotask: 'readonly',
        structuredClone: 'readonly',
      },
    },
  },

  // 2.8) 按需主题脚本：传统浏览器脚本，运行时继承 app.js 的全局词法绑定。
  {
    files: ['app/skin-loader.cjs', 'app/skins/*.cjs'],
    languageOptions: {
      sourceType: 'script',
      globals: {
        window: 'readonly',
        document: 'readonly',
        globalThis: 'readonly',
        module: 'readonly',
        setInterval: 'readonly',
        clearInterval: 'readonly',
        state: 'readonly',
        hostOf: 'readonly',
        letterFor: 'readonly',
        escapeHtml: 'readonly',
        themeNavPills: 'readonly',
        normalizeInput: 'readonly',
        navigateActiveUrl: 'readonly',
        applySkin: 'readonly',
        applyStartView: 'readonly',
        openDrawer: 'readonly',
        SKINS: 'readonly',
        SEARCH_ENGINES: 'readonly',
      },
    },
  },
  // 3) 主进程与脚本：Node 环境
  {
    files: [
      '**/*.mjs',
      'electron/**/*.mjs',
      'electron/**/*.cjs',
      'scripts/**/*.mjs',
      'scripts/**/*.js',
      'demo/**/*.mjs',
      'demo/**/*.js',
    ],
    languageOptions: {
      sourceType: 'module',
      globals: {
        process: 'readonly',
        Buffer: 'readonly',
        console: 'readonly',
        __dirname: 'readonly',
        __filename: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        setInterval: 'readonly',
        clearInterval: 'readonly',
        setImmediate: 'readonly',
        clearImmediate: 'readonly',
        URL: 'readonly',
        URLSearchParams: 'readonly',
        TextEncoder: 'readonly',
        TextDecoder: 'readonly',
        fetch: 'readonly',
        performance: 'readonly',
        AbortController: 'readonly',
        AbortSignal: 'readonly',
        structuredClone: 'readonly',
        queueMicrotask: 'readonly',
        crypto: 'readonly',
        require: 'readonly',
        module: 'readonly',
        global: 'readonly',
        WebSocket: 'readonly',
        screen: 'readonly',
        Navigator: 'readonly',
        OfflineAudioContext: 'readonly',
        MutationObserver: 'readonly',
        DOMParser: 'readonly',
        location: 'readonly',
        history: 'readonly',
        requestIdleCallback: 'readonly',
        addEventListener: 'readonly',
      },
    },
    rules: {
      // 主进程里有大量「按需 require / 动态 import」，不强制
      'no-undef': 'error',
    },
  },

  // 1.85) android-stage0 的测试：Node ESM 测试文件（node:test / node:assert / URL）
  {
    files: ['android-stage0/**/tests/**/*.mjs'],
    languageOptions: {
      sourceType: 'module',
      globals: {
        process: 'readonly',
        console: 'readonly',
        URL: 'readonly',
        Buffer: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
      },
    },
    rules: {
      'no-undef': 'error',
    },
  },

  // 1.9) android-bridge：Node 脚本与测试（用 node:test / node:assert）
  // 之前未配置 globals，导致 161 条 no-undef（process/console/setTimeout 等），
  // 把真错误淹没。这里与 demo/ 共用同一套 Node 全局声明。
  {
    files: ['android-bridge/**/*.mjs', 'android-bridge/**/*.js'],
    languageOptions: {
      sourceType: 'module',
      globals: {
        process: 'readonly',
        Buffer: 'readonly',
        console: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        setInterval: 'readonly',
        clearInterval: 'readonly',
        setImmediate: 'readonly',
        clearImmediate: 'readonly',
        URL: 'readonly',
        URLSearchParams: 'readonly',
        TextEncoder: 'readonly',
        TextDecoder: 'readonly',
        fetch: 'readonly',
        performance: 'readonly',
        AbortController: 'readonly',
        AbortSignal: 'readonly',
        structuredClone: 'readonly',
        queueMicrotask: 'readonly',
        crypto: 'readonly',
        require: 'readonly',
        module: 'readonly',
        global: 'readonly',
        window: 'readonly',
        document: 'readonly',
        navigator: 'readonly',
        location: 'readonly',
        MutationObserver: 'readonly',
        DOMParser: 'readonly',
        addEventListener: 'readonly',
        removeEventListener: 'readonly',
        requestAnimationFrame: 'readonly',
        cancelAnimationFrame: 'readonly',
        requestIdleCallback: 'readonly',
        HTMLMediaElement: 'readonly',
        Element: 'readonly',
        Node: 'readonly',
        CustomEvent: 'readonly',
        Event: 'readonly',
        getComputedStyle: 'readonly',
        atob: 'readonly',
        btoa: 'readonly',
        Image: 'readonly',
        WebSocket: 'readonly',
        FileReader: 'readonly',
        Blob: 'readonly',
        EventTarget: 'readonly',
        XMLHttpRequest: 'readonly',
      },
    },
    rules: {
      'no-undef': 'error',
    },
  },

  // 4) .cjs preload：CommonJS
  {
    files: ['**/*.cjs'],
    languageOptions: { sourceType: 'commonjs' },
  },

  // 5) 测试与评测脚本：允许更松
  {
    files: ['test/**/*.ts', 'eval/**/*.ts', 'src/**/*.ts'],
    rules: {
      'no-unused-vars': 'off',
    },
  },
];
