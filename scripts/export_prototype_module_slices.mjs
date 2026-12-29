#!/usr/bin/env node
/**
 * 从原型基线派生「仅某模块」切片，供单独打开评审。
 *
 * 真源：docs/prototype/prototype_baseline.html（唯一判据，本脚本只读不改）
 * 产物：docs/prototype/slices/<module>_only.html（只读导出物，不是第二份原型）
 *
 * 派生动作只有两件，不改任何视图代码：
 *   1. 锁定视图：包一层全局 showView，目标模块之外的视图一律弹回该模块默认视图；
 *   2. 收起其它入口：主导航 / 用户菜单只留目标模块，非对话模块同时隐藏「新建对话」与最近对话区。
 *
 * 用法：
 *   node scripts/export_prototype_module_slices.mjs
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SRC = join(REPO, 'docs/prototype/prototype_baseline.html')
const OUT_DIR = join(REPO, 'docs/prototype/slices')
const MARK = 'prototype-module-slice'

const SLICES = [
  {
    file: 'chat_only.html',
    label: '对话',
    views: ['chat'],
    defaultView: 'chat',
    keepNav: [],
    keepPop: [],
    keepChatEntries: true,
  },
  {
    file: 'workspace_only.html',
    label: '我的工作',
    views: ['workspace'],
    defaultView: 'workspace',
    keepNav: ['workspace'],
    keepPop: [],
    keepChatEntries: false,
  },
  {
    file: 'agents_only.html',
    label: '我的智能体',
    views: ['agents', 'agent-detail'],
    defaultView: 'agents',
    keepNav: ['agents'],
    keepPop: [],
    keepChatEntries: false,
  },
  {
    file: 'resources_only.html',
    label: '资源库',
    views: ['resources'],
    defaultView: 'resources',
    keepNav: ['resources'],
    keepPop: [],
    keepChatEntries: false,
  },
  {
    file: 'notifications_only.html',
    label: '消息中心',
    views: ['notifications'],
    defaultView: 'notifications',
    keepNav: ['notifications'],
    keepPop: [],
    keepChatEntries: false,
  },
  {
    file: 'usage_only.html',
    label: '用量统计',
    views: ['quota'],
    defaultView: 'quota',
    keepNav: [],
    keepPop: ['quota'],
    keepChatEntries: false,
  },
  {
    file: 'settings_only.html',
    label: '系统设置',
    views: ['settings', 'audit'],
    defaultView: 'settings',
    keepNav: [],
    keepPop: ['settings'],
    keepChatEntries: false,
  },
]

function injectFor(slice) {
  const config = JSON.stringify({
    allowed: slice.views,
    fallback: slice.defaultView,
    keepNav: slice.keepNav,
    keepPop: slice.keepPop,
    keepChatEntries: slice.keepChatEntries,
  })
  return `
<!-- ===== 仅${slice.label}模块切片 · 预览锁定（由 scripts/export_prototype_module_slices.mjs 生成，非原型基准） ===== -->
<script>
(function () {
  'use strict';
  var CFG = ${config};
  var MARK = '${MARK}';

  function activeViewId() {
    var section = document.querySelector('section.view.active');
    return section && section.id ? section.id.replace(/^view-/, '') : '';
  }

  function hideChrome() {
    [].forEach.call(document.querySelectorAll('.nav-item[data-view]'), function (node) {
      var view = node.getAttribute('data-view');
      node.style.display = CFG.keepNav.indexOf(view) >= 0 ? '' : 'none';
    });
    [].forEach.call(document.querySelectorAll('.pop-item[data-view]'), function (node) {
      var view = node.getAttribute('data-view');
      node.style.display = CFG.keepPop.indexOf(view) >= 0 ? '' : 'none';
    });
    var nav = document.querySelector('nav[aria-label="主导航"]');
    if (nav) {
      var visible = [].filter.call(nav.querySelectorAll('.nav-item[data-view]'), function (node) {
        return node.style.display !== 'none';
      }).length;
      nav.style.display = visible ? '' : 'none';
    }
    if (!CFG.keepChatEntries) {
      [].forEach.call(
        document.querySelectorAll('.new-chat-wrap, .conv-search-wrap, .conv-list, .side-scroll .scroll-title'),
        function (node) {
          node.style.display = 'none';
        },
      );
    }
  }

  function enforce(force) {
    hideChrome();
    var current = activeViewId();
    if (!current) return;
    if ((force || CFG.allowed.indexOf(current) < 0) && typeof window.showView === 'function') {
      window.showView(CFG.fallback);
    }
  }

  if (typeof window.showView === 'function') {
    var original = window.showView;
    window.showView = function (viewId) {
      var next = CFG.allowed.indexOf(viewId) >= 0 ? viewId : CFG.fallback;
      return original.apply(this, arguments.length > 1 ? [next].concat([].slice.call(arguments, 1)) : [next]);
    };
    document.documentElement.setAttribute('data-slice', MARK);
    enforce(true);
    window.addEventListener('load', function () {
      enforce(true);
      setTimeout(function () {
        enforce(false);
      }, 300);
    });
    if (document.readyState !== 'complete') {
      document.addEventListener('DOMContentLoaded', function () {
        enforce(true);
      });
    }
    setInterval(function () {
      enforce(false);
    }, 400);
  }
})();
</script>
`
}

function build() {
  const source = readFileSync(SRC, 'utf8')
  if (source.includes(MARK)) {
    throw new Error('原型基线意外包含切片锁定脚本，请确认没有把派生产物写回原型')
  }
  const bodyEnd = source.lastIndexOf('</body>')
  if (bodyEnd < 0) throw new Error('原型基线缺少 </body>，无法定位注入点')
  const titleTag = '<title>AgentStudio · 个人版</title>'
  if (!source.includes(titleTag)) throw new Error('原型基线标题已变化，请同步本脚本的标题替换')

  mkdirSync(OUT_DIR, { recursive: true })
  const tail = source.slice(bodyEnd + '</body>'.length)
  const headBase = source.slice(0, bodyEnd)
  for (const slice of SLICES) {
    const head = headBase.replace(
      titleTag,
      `<title>AgentStudio · 个人版 · ${slice.label}模块切片（只读导出物，非基准）</title>`,
    )
    const doc = `${head}${injectFor(slice)}</body>${tail}`
    const target = join(OUT_DIR, slice.file)
    writeFileSync(target, doc, 'utf8')
    console.log(
      `已生成 docs/prototype/slices/${slice.file}（${(Buffer.byteLength(doc) / 1024 / 1024).toFixed(2)} MB）`,
    )
  }
}

build()
