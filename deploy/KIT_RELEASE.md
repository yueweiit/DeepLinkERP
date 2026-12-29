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
