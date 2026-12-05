/* S4 Android 只读镜像面板：只 fetch 本地静态快照，不调用任何 omnibox 写通道。 */
(function (global) {
  'use strict';
  if (global.__readonlyPanelInstalled) return;
  global.__readonlyPanelInstalled = true;

  var SNAPSHOT_FILE = 'readonly-snapshot.json';
  var doc = global.document;
  if (!doc) return;

  function make(tag, cls, text) {
    var n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = String(text);
    return n;
  }

  function time(ms) {
    if (!ms) return '—';
    try {
      return new Date(ms).toLocaleString('zh-CN', { hour12: false });
    } catch {
      return '—';
    }
  }

  function group(host, title, items, fill) {
    var box = make('div', 'ro-panel__group');
    box.appendChild(make('strong', '', title));
    if (!items.length) {
      box.appendChild(make('div', 'ro-panel__empty', '（无记录）'));
    } else {
      items.forEach(function (it) {
        var row = make('div', 'ro-panel__item');
        fill(row, it);
        box.appendChild(row);
      });
    }
    host.appendChild(box);
  }

  function render(host, snap) {
    host.textContent = '';
    host.appendChild(make('h3', '', '只读镜像 · 桌面状态快照'));
    host.appendChild(
      make(
        'div',
        'ro-panel__meta',
        '生成于 ' + time(snap.generatedAt) + ' · 来源 ' + snap.source,
      ),
    );

    group(host, '连接（不显示地址与密钥）', snap.connections, function (row, c) {
      row.appendChild(make('div', '', c.label || c.id));
      row.appendChild(make('small', '', c.provider + ' · ' + c.model + ' · 仅展示配置'));
    });
    group(host, '记忆（只读）', snap.memories, function (row, m) {
      row.appendChild(make('div', '', m.text));
      row.appendChild(make('small', '', m.kind + ' · ' + m.source + ' · ' + time(m.createdAt)));
    });
    group(host, '定时任务（只读）', snap.jobs, function (row, j) {
      row.appendChild(make('div', '', j.name || j.id));
      row.appendChild(
        make(
          'small',
          '',
          j.schedule + ' · ' + (j.enabled ? '已启用' : '已停用') + ' · ' + j.lastStatus +
            ' · 下次 ' + time(j.nextAt),
        ),
      );
    });
    group(host, '技能包开关（只读）', snap.skills, function (row, s) {
      row.appendChild(make('div', '', s.id));
      row.appendChild(make('small', '', s.enabled ? '已启用' : '未启用'));
    });
    host.appendChild(make('div', 'ro-panel__meta', '写操作请回到桌面端确认。'));

    var bar = make('div', 'ro-panel__bar');
    var refresh = make('button', '', '重新读取');
    refresh.type = 'button';
    refresh.addEventListener('click', function () {
      void load(host);
    });
    bar.appendChild(refresh);
    host.appendChild(bar);
  }

  function load(host) {
    host.textContent = '';
    host.appendChild(make('div', 'ro-panel__meta', '正在读取只读快照…'));
    return fetch(SNAPSHOT_FILE, { cache: 'no-store' })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (data) {
        var api = global.__readonlySnapshot;
        if (!api || typeof api.validateSnapshot !== 'function')
          throw new Error('快照校验模块未加载');
        var check = api.validateSnapshot(data);
        if (!check.ok) throw new Error(check.error || check.code);
        render(host, data);
        return true;
      })
      .catch(function (e) {
        host.textContent = '';
        host.appendChild(make('div', 'ro-panel__error', '只读镜像不可用：' + (e && e.message ? e.message : e)));
        return false;
      });
  }

  function install() {
    if (doc.getElementById('roPanelToggle')) return;
    var btn = make('button', 'ro-panel-toggle', '只读镜像');
    btn.id = 'roPanelToggle';
    btn.type = 'button';
    var host = make('div', 'ro-panel');
    host.id = 'roPanel';
    host.hidden = true;
    btn.addEventListener('click', function () {
      host.hidden = !host.hidden;
      if (!host.hidden) void load(host);
    });
    doc.body.appendChild(btn);
    doc.body.appendChild(host);
  }

  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', install);
  else install();

  global.__readonlyPanel = { install: install, load: load, SNAPSHOT_FILE: SNAPSHOT_FILE };
})(typeof window !== 'undefined' ? window : undefined);
