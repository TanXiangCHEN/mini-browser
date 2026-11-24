# Mini Browser Android 桥接通道清单（实测真相源）

> 生成方式：`npm run bridge:check -- --json`｜真相源：app.js 全部 `omnibox.*` 引用（含跨行调用）
> 实测：**121 个唯一通道 / 177 次引用**。实施方案写的 110/192 为旧口径，跨行调用被漏掉。

| 分组 | 通道数 | 建议阶段 |
|---|---:|---|
| 导航与窗口 | 19 | 阶段1 P0 |
| 事件回调订阅 | 20 | 阶段1 P0 |
| 媒体抓取与下载 | 7 | 阶段2 P1 |
| 设置读写与查询 | 5 | 阶段1 P0 |
| 隐私与安全 | 19 | 阶段1 P1 |
| 扩展业务(圆桌/Agent/翻译/密码库/信誉) | 46 | 阶段3 P2 |
| 其他 | 5 | 阶段1 P0 |

## 导航与窗口（19）

| 方法 | 引用数 | 首现行 |
|---|---:|---:|
| `activate` | 3 | 1643 |
| `back` | 1 | 2145 |
| `close` | 1 | 1175 |
| `diagnose` | 1 | 4940 |
| `ensure` | 1 | 1963 |
| `find` | 3 | 3026 |
| `forward` | 1 | 2146 |
| `isElectron` | 1 | 160 |
| `mute` | 1 | 1355 |
| `navigate` | 1 | 1965 |
| `newWindow` | 2 | 1140 |
| `printDialog` | 1 | 5683 |
| `printPdf` | 1 | 5652 |
| `reload` | 1 | 2176 |
| `screenshot` | 1 | 4973 |
| `setLayout` | 1 | 331 |
| `state` | 1 | 1721 |
| `toggleFullScreen` | 2 | 1524 |
| `windowId` | 1 | 17 |

## 事件回调订阅（20）

| 方法 | 引用数 | 首现行 |
|---|---:|---:|
| `onAgentState` | 1 | 7001 |
| `onAudio` | 2 | 388 |
| `onCrash` | 2 | 492 |
| `onDownload` | 1 | 533 |
| `onFail` | 1 | 426 |
| `onGrabberItem` | 1 | 627 |
| `onGrabberState` | 1 | 666 |
| `onGrabberToast` | 1 | 674 |
| `onHibernated` | 2 | 398 |
| `onLoading` | 1 | 409 |
| `onOpenTab` | 1 | 522 |
| `onPermissionCancel` | 2 | 693 |
| `onPermissionRequest` | 2 | 689 |
| `onPrivacyAlert` | 1 | 685 |
| `onPrivacyUpdate` | 1 | 679 |
| `onRoundtableState` | 1 | 8259 |
| `onShortcut` | 1 | 720 |
| `onTitle` | 1 | 359 |
| `onUrl` | 1 | 373 |
| `onVaultHint` | 2 | 697 |

## 媒体抓取与下载（7）

| 方法 | 引用数 | 首现行 |
|---|---:|---:|
| `downloadControl` | 7 | 3737 |
| `grabberChooseDir` | 1 | 3717 |
| `grabberGetConfig` | 2 | 704 |
| `grabberOpenDir` | 1 | 3731 |
| `grabberResetDir` | 1 | 3724 |
| `grabberSetEnabled` | 2 | 3694 |
| `grabberSetPicker` | 1 | 3705 |

## 设置读写与查询（5）

| 方法 | 引用数 | 首现行 |
|---|---:|---:|
| `getProxy` | 1 | 4739 |
| `getUpdateSource` | 1 | 5232 |
| `setChromeTheme` | 2 | 3089 |
| `setProxy` | 2 | 4760 |
| `setUpdateSource` | 1 | 5267 |

## 隐私与安全（19）

| 方法 | 引用数 | 首现行 |
|---|---:|---:|
| `adblockGet` | 2 | 4806 |
| `adblockHits` | 1 | 4856 |
| `adblockReset` | 1 | 4877 |
| `adblockRollback` | 1 | 4861 |
| `adblockSetCustom` | 1 | 4868 |
| `adblockSetEnabled` | 1 | 4838 |
| `adblockSetSite` | 1 | 4849 |
| `adblockSetSource` | 1 | 4883 |
| `adblockUpdate` | 1 | 4884 |
| `permissionClearAll` | 2 | 8464 |
| `permissionList` | 3 | 8418 |
| `permissionRespond` | 2 | 5361 |
| `permissionRevoke` | 1 | 8439 |
| `privacyClearData` | 1 | 4063 |
| `privacyGet` | 2 | 3875 |
| `privacyResetStats` | 1 | 4056 |
| `privacySetEnabled` | 1 | 4032 |
| `privacySetLevel` | 1 | 4039 |
| `privacySetOption` | 1 | 4047 |

## 扩展业务(圆桌/Agent/翻译/密码库/信誉)（46）

| 方法 | 引用数 | 首现行 |
|---|---:|---:|
| `agentClear` | 1 | 6926 |
| `agentCopyConnect` | 1 | 6916 |
| `agentHelp` | 1 | 6946 |
| `agentSetEnabled` | 2 | 6963 |
| `agentSetPaused` | 1 | 6992 |
| `agentState` | 2 | 6983 |
| `reputationCheck` | 1 | 5118 |
| `reputationGet` | 2 | 5003 |
| `reputationImport` | 1 | 5153 |
| `reputationRemoveAllow` | 1 | 5062 |
| `reputationRemoveCustom` | 1 | 5088 |
| `reputationReset` | 1 | 5166 |
| `reputationSetLevel` | 1 | 5099 |
| `roundtableAdd` | 1 | 7816 |
| `roundtableAnswer` | 1 | 8203 |
| `roundtableClear` | 1 | 8161 |
| `roundtableConfig` | 1 | 7145 |
| `roundtableCopyConnect` | 1 | 8188 |
| `roundtableGroupNew` | 1 | 7868 |
| `roundtableGroupRemove` | 1 | 8110 |
| `roundtableGroupRename` | 1 | 8082 |
| `roundtableGroupSwitch` | 1 | 7891 |
| `roundtableRemove` | 1 | 8224 |
| `roundtableSetEnabled` | 1 | 8179 |
| `roundtableStart` | 1 | 8140 |
| `roundtableState` | 10 | 7821 |
| `roundtableStop` | 1 | 8151 |
| `roundtableUserSay` | 1 | 8005 |
| `translateGet` | 2 | 5696 |
| `translatePage` | 2 | 5735 |
| `translateRestore` | 2 | 5758 |
| `translateSet` | 6 | 6075 |
| `translateTest` | 1 | 6176 |
| `vaultAdd` | 1 | 5916 |
| `vaultCurrent` | 2 | 5557 |
| `vaultDestroy` | 1 | 5946 |
| `vaultFill` | 1 | 5581 |
| `vaultGenerate` | 1 | 5932 |
| `vaultGet` | 5 | 5482 |
| `vaultList` | 1 | 5840 |
| `vaultLock` | 1 | 5873 |
| `vaultMatches` | 1 | 5558 |
| `vaultRemove` | 1 | 5860 |
| `vaultSetAutoLock` | 1 | 5880 |
| `vaultSetup` | 1 | 5509 |
| `vaultUnlock` | 1 | 5541 |

## 其他（5）

| 方法 | 引用数 | 首现行 |
|---|---:|---:|
| `applyUpdate` | 1 | 5255 |
| `appMeta` | 1 | 5223 |
| `checkUpdate` | 3 | 5238 |
| `perfEnabled` | 2 | 8314 |
| `perfFrame` | 1 | 8348 |

