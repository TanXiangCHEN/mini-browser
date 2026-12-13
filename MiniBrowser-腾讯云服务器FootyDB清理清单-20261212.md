# 腾讯云服务器 FootyDB 清理清单（档位 A 已执行）

> 性质：**盘点清单 + 执行记录**。2026-12-12 已按用户确认的**档位 A（只停服务，保留数据与代码）**执行；未删除任何文件。
> 日期：2026-12-12
> 来源：Lighthouse 只读查询（describe_instances / describe_firewall_rules / self_test / describe_instances_traffic_packages）+ TAT 只读命令（ls / systemctl / crontab / ss / du / grep 等）。
> 目标机：北京 `ap-beijing-7`，实例 `lhins-rbsi8o2q`（名 Hermes Agent-PcKj），公网 IP **49.233.78.159**，Ubuntu 24.04，2核2G/50G SSD（已用 25G，**到期 2026-12-22，距今 10 天**）。

---

## 0. 先说清楚三件事

1. **这台机不止 FootyDB**：同时跑着 kickoff.icu 的 HTTPS（443）、Hermes WebUI（80/18063）、SSH（22）。清理必须只动 FootyDB 那部分，**不能碰 caddy / kickoff.icu / Hermes / 系统 cron**。
2. **清理不可逆，但可按"软删除"回滚**：推荐先把要清的东西 rename 到归档目录（如 `/opt/_retired/footydb-20261212/`），确认一段时间无碍再真删。本文所有删除动作都排在这两步之后。
3. **这台机 12-22 到期（10 天后）**：若 FootyDB 将来还要用，清理后需重建——先把数据备份带走再清。

---

## 1. FootyDB 完整资产清单（只读盘点结果）

### 1.1 主程序与数据（`/opt/footydb`，共 8.1G）

| 路径 | 内容 | 大小 | 说明 |
|---|---|---|---|
| `/opt/footydb/backend` | FastAPI 后端源码 | — | 主程序 |
| `/opt/footydb/frontend` | 前端构建产物 | — | — |
| `/opt/footydb/db/footydb.db` | **设计库（真相源）** | **222M** | 核心数据，清理前必备份 |
| `/opt/footydb/db/footydb_log.db` | **日志库** | **29M** | 每日 06:00 刷新写入，仍在更新 |
| `/opt/footydb/data` | 数据文件（CSV 等） | — | 含 football-data 数据集 |
| `/opt/footydb/backups/daily` | 每日备份（约 60+ 个 .db/-wal/-shm） | — | 11-07 ~ 12-12，含 footydb 与 footydb_log 两套 |
| `/opt/footydb/git/footydb.git` | 裸 Git 仓库 | — | 代码历史 |
| `/opt/footydb/docs`, `deploy`, `scripts`, `.workbuddy`, `DEPLOY_MANIFEST.txt`, `pytest.ini`, `README.md` 等 | 文档/部署脚本/配置 | — | 附属文件 |

### 1.2 systemd 服务与定时器

| 单元 | 类型 | 当前状态 | 作用 |
|---|---|---|---|
| `footydb.service` | service | **active running** | FootyDB API (FastAPI)，监听 `127.0.0.1:8000` |
| `footydb-upload.service` | service | — | 上传相关 |
| `footydb-backup.service/.timer` | service+timer | inactive / 每日 03:30 触发 | 在线一致备份 |
| `footydb-drill.service/.timer` | service+timer | inactive / 每周 01:30 触发 | 恢复演练 |
| `footydb-health.service/.timer` | service+timer | inactive / 每日 04:01 触发 | 健康巡检 |
| `footydb-standings.service/.timer` | service+timer | inactive / 每日 06:00 触发 | 战绩积分榜导入 |
| `footydb-recalibrate.service/.timer` | service+timer | inactive / 每月 1 日 05:00 触发 | 月度重标定 |

> 单元文件位置：`/etc/systemd/system/` 下所有 `footy*` 文件（含 `footydb.service.d` 目录）。

### 1.3 nginx 反代

| 路径 | 内容 |
|---|---|
| `/etc/nginx/sites-enabled/footydb` | 8080 端口反代到 `127.0.0.1:8000`（FastAPI） |
| `/etc/nginx/nginx.conf` | 含 footy/8080 相关配置片段（需逐行核对，避免误删公共配置） |

> 8080 当前由 nginx 监听（`0.0.0.0:8080`）；防火墙规则 8080 描述为 "FootyDB"。

### 1.4 `/root` 下的 FootyDB 归档文件

| 路径 | 大小 |
|---|---|
| `/root/footydb-deploy.zip` | 94M |
| `/root/footydb-backup/`（含 `footydb-16tables-20261026.db`） | 58M |
| `/root/footydb-backup-20261105/` | 256K |
| `/root/footydb_log.db.bak-before-backtest-20261101-203558` | 29M |

### 1.5 明确**不能碰**的部分（同机其他服务）

| 项 | 归属 | 说明 |
|---|---|---|
| caddy 进程、`/etc/caddy/` 配置 | Hermes / kickoff.icu | 监听 80/443/18063；**不是 FootyDB**，不要停 |
| `kickoff.icu` HTTPS 证书与站点 | 独立服务 | 占用 443 |
| Hermes WebUI | 独立服务 | 占用 18063，`.hermes` 在 /root |
| 系统 cron `*stargate*`、`/etc/cron.d/{sgagenttask,yunjing,sysstat,e2scrub_all}` | 腾讯云/系统 | 与 FootyDB 无关 |
| 防火墙 443/80/18063/22 规则 | 云控制台 | 清 FootyDB 只需考虑是否关 8080 |

---

## 2. 备份方案（清理前必须先做）

1. **一致性备份两个库**（避免 WAL 未落盘）：
   - `sqlite3 /opt/footydb/db/footydb.db ".backup '/备份路径/footydb-20261212.db'"`
   - `sqlite3 /opt/footydb/db/footydb_log.db ".backup '/备份路径/footydb_log-20261212.db'"`
2. **整目录打包**：`tar czf /备份路径/footydb-full-20261212.tgz -C /opt footydb`（约 8.1G，压缩后视内容而定）。
3. **备份带走**：因本机 12-22 到期，备份不能只留在这台机。选项：① 下载到本地 `D:\hhhhhhhhh\footydb-backup-20261212\`；② 上传对象存储；③ 至少确认一份在非本机位置存在。
4. **校验**：备份完成后核对文件大小与 sha256，再进入清理。

---

## 3. 清理方案（分档，待你逐项确认）

### 档位 A —— 只停服务，保留数据与代码（最保守、可完全恢复）
- `systemctl stop footydb.service` + `systemctl disable footydb.service`
- disable 全部 5 个 footydb timer
- 保留 `/opt/footydb`、数据库、nginx 配置（或注释掉）、/root 归档
- **结果**：FootyDB 不再运行、不再刷新，但数据和代码都在，随时可恢复。

### 档位 B —— 停用 + 软删除（推荐，可回滚）
- 先做档位 A 的全部动作
- 把 `/opt/footydb` rename 为 `/opt/_retired/footydb-20261212/`
- nginx：把 `/etc/nginx/sites-enabled/footydb` 移到归档目录，`nginx -t && systemctl reload nginx`
- 把 `/root/footydb*`（4 项归档）移到同一归档目录
- 保留至少 7 天，确认无碍再真正删除归档目录
- **结果**：FootyDB 从运行态彻底退下，但所有东西可一键还原。

### 档位 C —— 彻底删除（不可逆，仅在你确认不要 FootyDB 时）
- 档位 B 全部动作 + 删除 systemd unit 文件 + `systemctl daemon-reload`
- 删除归档目录（含 `/opt/footydb`、/root 归档、nginx 配置）
- 关闭防火墙 8080（如不需要）
- **结果**：本机 FootyDB 完全消失，只能靠备份重建。

---

## 3.5 执行记录（2026-12-12，档位 A 已完成）

**执行的操作**（仅停服务 + 禁用开机自启，可逆）：

| 单元 | 变更前 | 变更后 |
|---|---|---|
| `footydb.service` | active / enabled | **inactive / disabled** |
| `footydb-upload.service` | inactive / disabled | inactive / disabled（无变化） |
| `footydb-backup.timer` | active / enabled | **inactive / disabled** |
| `footydb-drill.timer` | active / enabled | **inactive / disabled** |
| `footydb-health.timer` | active / enabled | **inactive / disabled** |
| `footydb-standings.timer` | active / enabled | **inactive / disabled** |
| `footydb-recalibrate.timer` | active / enabled | **inactive / disabled** |

**验证结果**：
- 无残留 `footydb`/`uvicorn` 进程；`127.0.0.1:8000` 已不再监听。
- 数据完好：`footydb.db` 222M、`footydb_log.db` 29M、`/opt/footydb` 目录、`backups`、`git/footydb.git` 全部原样保留。
- 其他服务未受影响：`nginx` / `caddy` / `ssh` 均 active。
- nginx 的 `sites-enabled/footydb` 配置**按要求保留**（未删未注释）；8080 端口 nginx 仍在监听，但后端已停——**访问 8080 将返回 502**，这是档位 A 的预期现象。若不想看到 502，可后续单独关闭 8080 防火墙规则或注释该 nginx 配置（需另行确认）。

**如何恢复**（随时可逆）：
```
systemctl enable --now footydb.service
systemctl enable --now footydb-backup.timer footydb-drill.timer footydb-health.timer footydb-standings.timer footydb-recalibrate.timer
```

---

## 4. 待你确认（逐项）

1. **清理档位**：A（只停服务）/ **B（软删除，推荐）** / C（彻底删除）？
2. **备份去向**：下载到本地 / 对象存储 / 仅本机保留（不推荐，机子要到期）？
3. **8080 端口**：清 FootyDB 后是否关闭防火墙 8080 规则？
4. **确认不碰**：caddy / kickoff.icu / Hermes / 系统 cron 是否一并保留（默认是，不动）？
5. **潜在矛盾点**：你选的是"B 走毕设包按量机"，即这台腾讯云机不参与云后端、继续它本来的用途；但又要清理它上面的 FootyDB。**若 FootyDB 将来还要继续跑，建议只做档位 A（停服务保数据），或直接不清**——请确认你是否真的要下线 FootyDB。

---

## 5. 诚实声明

- 本文所有内容来自**只读**查询，未对服务器做任何写操作。
- 数据库大小（222M/29M）、目录大小（8.1G）为查询时快照，实时写入可能变化。
- `/etc/nginx/nginx.conf` 中 footy 相关片段需在执行前逐行核对，本文未展开全文。
- 备份与清理动作**均未执行**，等你逐项确认后才会动手。
