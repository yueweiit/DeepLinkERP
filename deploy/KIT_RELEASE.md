# 幻甲组合单 · ERP 2026-12-30

正式站由 ERP 发布工具管理。集成仓库 1e3d7fe 和正式站使用的工厂路由、锁、币种检查与修订协议版本不同。此分支的 Python 代码用于对接和隔离测试，禁止把整个测试分支覆盖到正式站。

正式 Web 发布 6bceb9a9b27af70a 基于 9c7154ab526a6e9b。合并其他发布后，在 687c8cb418cf65bf 重新核对了下列六份文件。仅在核对基线 SHA-256 全部一致时，可在对应开发区从 bench 根目录以 git apply --unidiff-zero 应用 kit_web_1230.patch，另取本分支同级 crm_integration/crm_integration 下的 kit.py 和 delivery_draft.py。核对结果 SHA-256 后通过常规发布通道试切换。基线不同必须重新对比，生产站勿重复应用。正式站没有测试预览推送逻辑。

|文件|原 SHA-256|上线 SHA-256|
|---|---|---|
|api.py|40960b235940b981309d5adba99b38d9172721572fd3ada8154118ab9493b3e9|90604a7621b4459217aeb921d828255ab6d74cc6180e73342de7438d903f1d12|
|sales_order.py|f3a4bdba5f42bdf3aa7db8dc55b2ac1ed68faef06db54b4b1f2eb0f6dd07b9b8|b0696022be78843a2fd44002a741aa00d8bbaa0346db3ed8809073f35f7eb417|
|finance_release.py|cccdeacde53068e33f977946f4204dae9593d2308cebce8b738291240264ad76|e92acdc24dd37899d1d4920602d09922ad5fcaeede9d21833e8e8fc346d4f67f|
|order_revision.py|686dc5074a53c1bc90f43c758325e606f0257c23bb4189a1a043cf80a5f2f73c|b69e396d78ba890028157c3ef5aae624273eb33595536fc59db958e49730506d|
|delivery_draft.py|06a927a858beeca6194c767a4a2587c1b61ac350f0adafbf474392015c810fa4|e5246b68a7a405a46ab4732543e1aeaffc7cf41e8f07927ea1967bd591989628|
|kit.py|新增|3f5d6c48c3575779aa06bb6ece5f5b9cb6c094b164109f0e03b63c0adb2115b4|

站点配置 alterna_kit_enabled 为整数 1。kit.install_fields 仅新增缺失字段，已执行。销售单 custom_kit_receipt 和明细 custom_kit 为只读 Long Text，no_copy=1。custom_mes_route_scenario 沿用原字段。测试开关 alterna_kit_test 仅限隔离的 .localhost 站点。

组合只接受专用接口。先按 CRM 单号读状态，持有创建锁后重查。核对订单、明细、币种、交期和回执后提交。财务生产放行、改单、MES 下达与出库登记保持阻断。普通订单继续由原接口处理。MES 接收方尚未实施，客户试点需另行配置商品、核对工厂、物料、刀模和报价。

## 2026-12-30 多型号下单和客户原图

ERP 主站通过 web 版本从 `eb53e983e42d37de` 升到 `dcd2d245abedba31`。基于现用文件应用增量，未替换其他同事的销售单脚本。当前文件的 SHA-256 如下。

| 文件 | 指纹 |
| --- | --- |
| crm_integration/crm_integration/kit.py | 4b0fec8b50366c3958b974539ba7e2ef5eb7fbbba38dac9cef020e73863abfaa |
| crm_integration/public/js/sales_order.js | 61b8a7b33406a78b50a87345e74629b9a8fd7dd5abf0cd11438ccc37632e9300 |

沿用 KIT_V1 和销售单权限。提交后的销售单存在组合回执及打印背板才显示「客户原图」。同单按内容合并显示，列出各品目及背板位。点击预览或下载时检查用户读权限，按明细复核回执、CRM 关联和原图摘要，不向浏览器暴露凭证。MES、财务放行和扣库存逻辑未改。

隔离样例 A、B、M 分别涵盖 1+4、1+5、同一 1+5 下两个不同数量的型号。可用 `python tests/kit_artwork.py <夹具目录>` 和 `node tests/kit_artwork_ui.cjs` 复验。实际使用的 ERP 单据、认证和 HTTP 边界在测试中模拟。正式站核对了接口健康、资源指纹、表单脚本缓存及游客 403，当前没有已提交的真实组合单，未创建测试单。

## 2026-12-30 幻甲逐单询价、套装及散件

正式站 Web 版本从 `e3a3d4d574fdb7ea` 更新至 `771f97b9a393ecf0`。保留同事在销售单更新、币种、销售原单和工厂路由上的改动。沿用已开启的组合接收配置和销售单读权限。旧组合及普通单沿用原协议。

| 文件 | 上一版 SHA-256 | 本次 SHA-256 |
| --- | --- | --- |
| crm_integration/kit.py | 4b0fec8b50366c3958b974539ba7e2ef5eb7fbbba38dac9cef020e73863abfaa | 4cb96d571d8025c6a30f68456a9ab8e67571201f1923699be44feeb6ee0de5eb |
| crm_integration/api.py | 90604a7621b4459217aeb921d828255ab6d74cc6180e73342de7438d903f1d12 | 0649d6a63feac2535111b2db53fa219d59d4a07641dfd519fc3406a8a54047cd |
| public/js/sales_order.js | 61b8a7b33406a78b50a87345e74629b9a8fd7dd5abf0cd11438ccc37632e9300 | c25fdadd03d77d79320677f017ee0d81a79d4fb4349399c2245afad6c6198641 |

仓库分支保留原有集成基线，并移入本次相关的代码。正式环境由 ERP 发布工具校验现用版本。针对表中精确基线，使用本次的 `kit.py` 及 `kit_web_v2.patch` 中的 API 和销售单增量重建候选。补丁路径相对 bench 目录，使用 `git apply --unidiff-zero`。仅在输入、输出指纹分别与表中记录一致时适用。基线发生变化须重新合并，不能整目录覆盖。

KIT_V2 校验客户确认的报价版本、组件明细、行金额和回执。出库、生产放行仍关闭。独立测试站用 `tests/kit_quote.py` 核对 1+3、400 套加 500 片和普通对照订单，用 `tests/kit_artwork_browser.cjs` 校验已登录 ERP 的原图查看与下载。生产站不建立验收样单。
