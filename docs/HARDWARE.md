# 硬件分级推荐与低成本优化指南

不同电脑配置对应不同部署路线。AI 完成硬件体检后，按 **显存 + 物理内存 + NVMe 可用空间 + 显卡阵营** 四维交叉匹配本表；**绝不对中低显存或非 NVIDIA 显卡一刀切劝退**，而是明确区分「Myrinex 图形工作台内置方案」与「社区低显存 / 跨平台路线」，并如实告知内存、硬盘与耗时边界。

实测基线：Windows 11 · Ryzen 9 7950X · 128 GB 内存 · RTX 3090（24 GiB）· 驱动 621.47（CUDA 13.5 / PyTorch cu130 / teLa cu134）。其余档位结合 2026 年底社区公开基准与实测整理，均以本机实跑验收为准。

---

## 一、全硬件 7 档推荐表（L0–L6）

| 档位与典型配置 | Myrinex 图形工作台内置路线 | 社区低显存 / 跨平台实跑路线（独立工具 / 扩展） | 真实边界与防踩坑提示 |
| --- | --- | --- | --- |
| **L0 · 无独显 / 核显 / 极低显存（< 4 GB）或 Mac / Linux**<br>例：轻薄本、Intel 核显、Apple Silicon Mac | 先 0 下载免费预览界面（`preview`） | • **Mac（24–64 GB 统一内存）**：`stable-diffusion.cpp`（Metal + GGUF）、`h3image-ncnn-vulkan` 或社区 **MLX** 量化版<br>• **16 GB+ 内存 + 120 GB+ NVMe**：`h3image-ncnn-vulkan`（支持 `-g -1` 纯 CPU 或 Vulkan 核显生图）或 `stable-diffusion.cpp`（GGUF 省盘） | 内存 < 16 GB 或仅机械硬盘时体验极差，建议按小时租云卡或用官方在线版 |
| **L1 · 4–6 GB 入门独显 + 16–32 GB 内存**<br>例：RTX 3050 4G/6G、RTX 2060 6G、笔记本 6G 卡 | 先看界面预览（内置方案暂不支持 6 GB 以下直接出图） | • **省硬盘首选（约 25–40 GB）**：`stable-diffusion.cpp` + 低比特 GGUF（`Q2_K` / `Q3_K_M`）+ `--offload-to-cpu --max-vram`（建议 32 GB 内存）<br>• **无量化画质 / 任意 Vulkan 显卡**：`nihui/h3image-ncnn-vulkan`（生图优先，~94 GB 盘）或 `nihui/h3-ncnn-vulkan`（视频 ~128 GB 盘 + 换页空间） | **重要勘误**：网传 `h3-ncnn-vulkan`「4G 内存可跑」仅指 `--ram-budget 4096` 参数，**实测物理内存需 ≥16 GB（推荐 32 GB）**；4–6 GB 跑 50 步视频可耗时 1–2 小时，务必搭 2–4 步 `pi-H3`/Turbo LoRA；Windows 上切勿用默认 `--vram-budget 0` |
| **L2 · 8–10 GB 中低显存 + 16–32 GB 内存**<br>例：RTX 3060 Ti / 3070 / 4060 8G、RTX 3080 10G、AMD RX 6600–7600 | 先看界面预览（内置默认组合 8–10 GB 易爆显存） | • **图形化生图/修图首选**：`ComfyUI + ComfyUI-GGUF`（`Q2_K` / `Q3_K_M` / `UD-Q4_K_XL`，约 20–35 GB）跑 H3-Image（1024×1024 实用出图）<br>• **低显存一键省心视频**：`WanGP`（内置量化 + Sol-Attention + Block Cache）或 `ComfyUI-GGUF` / `stable-diffusion.cpp`（`Q3_K_M` 约 8.9 GB + `--lowvram` 与 CPU 卸载），跑 640×352 短时视频<br>• **AMD / 零 Python**：`h3image-ncnn-vulkan`（生图实用）或 `h3-ncnn-vulkan` + `pi-H3` | 跑视频务必控制在低画幅（640×352 ~ 832×480）、短时长（56–124 帧）并启用 2–4 步加速 LoRA |
| **L3 · 12 GB 中等显存 + 32 GB+ 内存**<br>例：RTX 3060 12G / 3080 12G / 4070 / 4070 Super / AMD 12G | **一键直达**：轻量生图入门（`zimage`，约 20.7 GB + 约 12 GB 环境），本地高速文生图 | • **解锁 H3 修图与短时有声视频**：`ComfyUI-GGUF`（`Q4_K_M` / `Q5_K_M`）或 `WanGP` + BlockSwap + `pi-H3`/Turbo LoRA<br>• **无损 Vulkan 备选**：`h3image-ncnn-vulkan`（RTX 3060 实测 1024×1024 约 10 秒/步，6 步约 1 分钟）；`h3-ncnn-vulkan` 50 步较慢（约 64 分钟），建议配合 2–4 步 LoRA | 内置 `zimage` 仅文生图；若要 H3 多图修图与 5 秒级 480P 有声视频，优先选 `ComfyUI-GGUF` / `WanGP` 省盘又快 |
| **L4 · 16 GB 甜点中高端显存 + 32–64 GB 内存**<br>例：RTX 5060 Ti 16G / 4060 Ti 16G / 4070 Ti Super / 4080 16G / AMD RX 9060 XT 16G | **一键直达**：轻量生图入门（`zimage`，RTX 50 系务必选 `cu130`） | • **高性价比主力路线（ComfyUI / WanGP）**：`W4A8`（约 11 GB）/ `Q4_K_M GGUF`（约 11.6 GB）/ `INT8-ConvRot` / `FP8`（含官方底模及同架构社区微调量化版）+ Sage/Sol-Attention + `pi-H3` / 6–8 步 Turbo LoRA + 内存 offload（推荐 64 GB 内存），可在 0.5–0.8 MP、5–12 秒内几分钟级产出有声短视频与高清修图<br>• **原生无损 Vulkan**：`h3image-ncnn-vulkan`（16G 级 RX 9060 XT 实测 `1024×1024` 仅 4.57 秒/步，6 步约 27 秒）；`h3-ncnn-vulkan` 搭 `pi-H3` 也可稳出 BF16 视频 | 16 GB 显存已不是「只能看图」的过渡卡，只要配合量化 + 32–64 GB 内存，完全可作为 H3 生图与短时有声视频的主力创作机 |
| **L5 · 20–24 GB 主流创作机 + 64–128 GB 内存**<br>例：RTX 3090 / 4090 / 4090D / 20G 专业卡 | **原生满配（已实机验证）**：<br>• 20–23G 单选：`image` / `video` / `ref`（37.8–42.0 GB）<br>• 24G 实用首选：`image + video`（约 64.2 GB）<br>• 24G 全功能：`studio`（约 107.8 GB），可叠加 `pi`、`relay` | 若内存仅 32 GB，可补虚拟内存或先走 `ComfyUI-GGUF` 过渡 | 24G 显存峰值贴近上限，建议关闭大型游戏与冗余浏览器硬件加速；20–23G 建议先从小画幅（864×480、73 帧）验收 |
| **L6 · 32 GB+ 旗舰工作站 + 128–512 GB 内存**<br>例：RTX 5090 32G + 线程撕裂者 + 512G、RTX 6000 Ada 48G | **满血旗舰组合**：`studio` + `pi` + `tela` / `any4`（极速视频）+ `relay`（2 倍超分），约 147.4 GB | 无需降级妥协；可直接放开 1344×768 高分视频、243–362 帧长镜头与 2K 修图，大内存常驻缓存几乎秒切 | RTX 50 系（Blackwell）必须选 `cu130` + 新版驱动；先跑通标准路线再逐项开启进阶加速；多卡默认用第一块卡串行 |

---

## 二、中低配与跨平台 5 条社区实跑引擎对照

当设备低于 Myrinex 内置图形工作台完整 H3 门槛（`< 20 GB` 显存或非 NVIDIA 显卡）时，AI 按用户的**硬盘余量、内存大小与是否需要图形界面**从以下 5 条成熟路线中精准推荐（均需向用户说明其属于社区独立路线，尚未整合进当前图形工作台界面）：

| 社区引擎路线 | 支持平台与显卡 | 真实门槛 | 硬盘占用 | 最适合谁 |
| --- | --- | --- | --- | --- |
| **`stable-diffusion.cpp`（`sd-cli` + GGUF）** | Win / Linux / macOS（CUDA / Vulkan / ROCm / Metal） | 4–8 GB 显存 + 32 GB 内存可跑通；12–16 GB 体验佳 | **25–45 GB（最省盘）** | 显存与硬盘都紧张、不想装 Python 的用户；支持 `--offload-to-cpu --max-vram` 动态卸载 |
| **`ComfyUI` + `ComfyUI-GGUF` / INT4 / BlockSwap** | Win / Linux（NVIDIA / AMD ROCm） | 8–12 GB 跑生图与短片；16 GB（如 5060 Ti）主力实用 | **20–50 GB** | 想要可视化节点界面、紧跟最新量化（`Q2_K`~`Q5_K_M`/INT4/FP8）与 `pi-H3`/Turbo 加速的用户 |
| **`WanGP`（deepbeepmeep / Pinokio）** | Win / Linux（专注低显存一键整合） | 8–16 GB 显存 + 32 GB 内存 | **20–50 GB** | 不想自己搭 ComfyUI 节点、希望开箱即用量化 + Sol-Attention + Block Cache 的中低显存用户 |
| **`nihui/h3image-ncnn-vulkan` & `h3-ncnn-vulkan`** | Win / Linux / macOS（**任意 Vulkan**：N 卡 / A 卡 / Intel / Apple） | 4–6 GB 显存 + **≥16 GB 物理内存（推荐 32 GB）** + 高速 NVMe；生图版支持 `-g -1` 纯 CPU | **极吃硬盘**：生图 ~94 GB；视频 ~128–206 GB + 换页缓存 | 非 N 卡（AMD/Intel/核显）、追求零 Python 且无量化画质损失的用户；**生图版速度极实用**，视频版低显存极慢（须配 `pi-H3` 2–4 步 LoRA + 手动 `--vram-budget`） |
| **Apple Silicon `MLX`** | macOS M 系列芯片（统一内存） | 24–64 GB 统一内存 | **20–50 GB** | 高统一内存 Mac 用户，原生利用苹果 GPU 与统一内存跑 INT4/INT8 量化版 |

**长视频降显存与防爆内存策略（适用于 L3–L6，12 GB–32 GB+ ComfyUI 用户）**：
- 若想产出 20 秒～数分钟有声长视频，无需单次硬扛 243–362 帧导致爆显存，可独立安装社区插件 `NikoDemon80/ComfyUI-H3-Motion-Context`（GPL-3.0，零额外 pip 依赖，兼容 ComfyUI `v0.48.0`），采用 **「每次稳跑 ~5 秒短片 → `masked` 潜空间无缝接续」**（0 额外显存/Token 开销），并可用 `H3 Disk Decode` 逐帧解码直写磁盘防止长片吃爆内存；12–16 GB 显卡配合 `v0.9.3` 动态显存分块超分（`H3 Chain Upscale`）已实测可行。

---

## 三、常见硬件瓶颈与低成本优化（仅在命中对应瓶颈时展示）

| 实际命中的瓶颈 | 低成本解决办法（按花费从少到多） |
| --- | --- |
| 桌面显存占用过高（24G 卡可用不足 20G） | 0 元：关闭游戏、视频剪辑软件及多余浏览器硬件加速标签，通常可释放 1–2.5 GB 显存 |
| 内存仅 16–32 GB（中低显存 offload 或 24G 卡吃紧） | 0 元先缓解：将 Windows 虚拟内存设在剩余空间充足的 NVMe 固态盘（32–48 GB）<br>300–500 元根治：升级到 64 GB 内存，是 16–24 GB 显卡解锁完整修图+有声视频性价比最高的一步 |
| 磁盘空间不足或只有机械硬盘 | 350–450 元：加装 1 TB NVMe 固态盘用于存放模型与换页缓存（装在机械硬盘上冷加载与换页可能耗费十几分钟以上） |
| 显存为 6–16 GB 想玩 H3 修图/视频 | 0 硬件投入：先按上表走 `ComfyUI-GGUF` / `WanGP` / `stable-diffusion.cpp` / `h3image-ncnn-vulkan` 社区路线（16 GB 卡如 5060 Ti 16G 已具较高实用性）<br>进阶换卡：若高频长视频创作追求极致速度，可二手置换 RTX 3090 24 GB（核对 64 GB 内存与 850W+ 电源）或按小时租云卡 |
| 驱动版本过旧（不支持 CUDA 12.6+ 或 Vulkan 报错） | 0 元：前往 NVIDIA / AMD / Intel 官网更新最新显卡驱动后重新体检 |

---

## 四、运行环境选择与排查参考

- **cu130（默认）**：适用于驱动支持 CUDA 13.0+ 的设备（含全部 RTX 50 系列与新驱动 30/40 系）；驱动支持 CUDA 13.4+ 时可启用 teLa 高速引擎（内存充裕时最多保留 10 分钟热缓存）。
- **cu126（旧驱动兼容）**：适用于 CUDA 12.6–12.9 的 30/40 系设备，安装器会自动对指定版本 ComfyUI 应用兼容补丁（`compat.py`）；**RTX 50 系切勿选 cu126**。
- **空间控制**：`plan.py` 按 12000 / 20000 / 24000 MiB 显存、内存与「下载量 + 30 GB 预留」初筛内置工作台方案；首次部署按需组合，无需一次下载全部实验包。
- **ncnn-vulkan 避坑**：Windows 上务必显式指定 `--vram-budget`（留出 15–25% 显存余量，避开 WDDM 自动分配 100% 崩溃问题）；将 `H3_WEIGHT_TMPDIR` 指向高速 NVMe 盘。
- **排查顺序**：驱动与可用显存 → Python/环境架构 → 8197 / 8188 / 8765 端口 → `logs/studio.log`、`logs/comfyui.log`、`logs/tela.log` → 核对文件完整哈希与缺失文件名（Z-Image 编码器/VAE 与 H3 不通用）→ 每次只改一个变量。
- **Motion-Context 长片续写避坑**：须作为独立 `custom_nodes` 插件按需安装（不合入 `studio43`）；INT8 模型使用 `H3 Chain Upscale` 时 `token_budget` 须 **≤ 74,898**；切勿与 `pi-H3` DWD 采样器或 `ComfyUI-Spectrum-MiniMax-H3` 混用；H3 音轨为 **32 kHz**，第 2 段起台词需避开开头 `0.92s`（22 帧），开 `geiru_drop` 时末尾提前 `0.71s`（17 帧）收口；`custom_nodes` 下不可留多份目录副本。
- **ComfyUI 推理加速与防爆显存技巧**：视频长序列可启用 `Model Sparse Attention`（如 `sol_attn_chunked` / `SLA`）配合 SageAttention / FlashAttention 提速约 2x–3x 并缓解峰值显存；Windows 上若显存触顶滑入共享内存导致掉速，可用 `--reserve-vram` 或 `Set Reserved VRAM` 节点按显卡总显存留出缓冲（如 16 GB 留 1–2 GB、24 GB 留 2–4 GB，**切勿照搬大卡的 15 GB 预留值**）；做动作迁移或视频参考时，建议先截取参考视频前 **5 秒** 验收，再逐步放宽时长与画幅。
