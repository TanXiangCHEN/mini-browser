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
      '.tmp/**',
      '.box-agent/**',
      '.box-agent-scratch/**',
      '.data-e2e/**',
      'demo/.data/**',
      'models/**',
      'downloads/**',
      '**/*.min.js',
      'demo/.data/**',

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

  // 3) 主进程与脚本：Node 环境
  {
    files: [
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
