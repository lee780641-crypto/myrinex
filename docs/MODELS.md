# 模型怎么选

先按创作用途选模型，再考虑加速。下表参数是安装器的 profile，可组合、可去重。查看固定版本的实际下载入口请在 release 目录运行 `py -3.12 -B scripts/plan.py video image`。输出包括每个文件的 HTTPS 地址、字节数和 SHA-256，不触发下载。文件清单位于 [基础与图片](../models/manifests/h3.json)、[teLa](../models/manifests/tela.json) 和 [扩展](../models/manifests/p1.json)。

| 任务 | profile | 技术选择与限制 |
|---|---|---|
| 快速文生图 | zimage | Z-Image Turbo BF16、Qwen 3 4B 和 ae，约 20.69 GB。只支持文生图 |
| 生图与图片编辑 | image | H3 Image INT8、独立 VAE 和共享 NVFP4 文本编码器，约 37.83 GB。6 步，编辑可接收 1–16 张图 |
| 文生、图生、首尾帧 | video | FL2VA INT8、视频与音频 VAE、文本编码器、Turbo 8 步，约 42.03 GB。仅需 20 步基准可选 base |
| 参考角色、构图或声音 | ref | Ref2VA INT8 和 Turbo 4 步，复用两套 VAE 和文本编码器。可先只选这一组 |
| 快速文生视频 | pi | FL2VA 和 pi-H3 2/4 步 DWD。需要指定 piFlow 插件。4 步有连续性数据，保留基准用于比较 |
| 原生引擎与 AnyFlow | tela / any4 / anyref | 按顺序对应 Turbo 视频、AnyFlow 文生和多参考。teLa 独立使用 INT8 文本编码器。pi 与 teLa 组合需选择 pi 加 tela 或 any4 |
| 锁定后生成高清版本 | relay | RelayVSR X2，先核对锁定原片、时长和音轨。也可仅用 FFmpeg 做传统缩放 |
| 后端实验 | seedvr2 / w4a8 | SeedVR2 3B X2 采用分块，输入上限 864×480 总像素和 124 帧。W4A8 使用独立 LoRA 分支，保留 INT8 基线依赖 |
| 后端实验 | fusion4lite / fusion4 / fusion8lite / fusion8 / singularity | Fusion 同时只挂对应步数的一个适配器。Singularity V2 R2 另配 4 步 Turbo。依赖 ref |

后端实验组已经出过样片，当前快照的常规模型下拉未列出全部实验项。首次部署不默认选择这些组合。下载清单中的 tested_status 反映建表当时的候选状态。工作台就绪依赖实际字节数与校验记录，不能复制其他机器的 verified 文件。W4A8 的底模更小，但本版依赖基准分支，磁盘总量可能增加。量化也不能直接推断画质或耗时。

## 补充模型时的决策

1. 取得用户选择的来源、用途与许可。先在本机允许的目录内按大小和 SHA-256 识别可复用权重。确认后可把完全相同的文件复制到计划的 models 子目录，保留源文件。安装器重新核验并建立本机标记。
2. 对清单外模型查明架构、精度、VAE、文本编码器、采样器、支持引擎、帧数与图像尺寸约束。只添加文件名无法让工作流兼容。避免执行未经审阅的仓库代码。
3. 完成审阅后固定仓库和 revision、source_path、path、bytes、sha256、phase、license。为新路线实现 plan.PROFILES、backend.model_state、compute.validate、工作流构建器与测试。新引擎还需要资源互斥和错误恢复。新分组清单要同时接入读取方。
4. 将新增体积、使用风险、可见入口和测试方案纳入最终确认，未经同意不下载。未知架构留在候选列表。首次跑通后由使用者做人工审片，再决定是否作为默认项。

## 中低配置与跨平台社区路线（工作台清单外）

当主机显存低于 20 GB（如 6–16 GB 的 RTX 3050 / 4060 / 3060 12G / 5060 Ti 16G）或使用 AMD / Intel / macOS 时，除内置的 `zimage` 轻量生图外，还可按 [硬件分级推荐](HARDWARE.md) 评估以下社区成熟路线（均为独立工具或扩展，未整合进当前图形工作台，须在确认清单中向用户标明）：

- **低比特 GGUF 路线（`stable-diffusion.cpp` / `ComfyUI-GGUF`）**：使用 Unsloth 等社区提供的 `Q2_K` / `Q3_K_M` / `Q4_K_M` / `UD-Q4_K_XL` 动态量化权重，整套体积可压至约 25–45 GB，配合 CPU 卸载或 50 块 DiT BlockSwap，8–16 GB 显存均可跑通 H3-Image 与短时有声视频。
- **同架构社区微调分支（按需可选，如 `Sulphur-3`）**：基于全量 MiniMax H3 的社区微调权重（偏向电影感与角色表现），同样提供 `W4A8`（约 11 GB）与 GGUF（`Q3_K_M` 约 8.9 GB / `Q4_K_M` 约 11.6 GB）档位，8–12 GB 可配合 `--lowvram` 与内存卸载运行、16 GB 为甜点档；若启用其可选采样修正模块 `s3_corrector.safetensors`，需另配 `S3_ComfyUI` 节点（16 GB 卡建议使用支持动态卸载的节点，并搭配 6–8 步降步加速 LoRA）。仅在用户主动补充模型时按需选用，不作为默认首推。
- **低显存一键整合（`WanGP` / Pinokio）**：内置量化、Sol-Attention 与 Block Cache，适合 8–16 GB 显存且不想手搭节点的用户。
- **原生无损 Vulkan 路线（`h3image-ncnn-vulkan` / `h3-ncnn-vulkan`）**：纯 C++/ncnn 单文件零 Python/CUDA，支持 N 卡 / A 卡 / Intel / Mac；依靠磁盘权重换页可将显存预算压至 4–6 GB，但**物理内存需 ≥16 GB（推荐 32 GB）**、磁盘需 94–206 GB 高速 NVMe。生图版速度实用（6 步约 27–60 秒，并支持纯 CPU）；视频版低显存极慢，务必搭配 `pi-H3` 2–4 步 LoRA 并手动设置 `--vram-budget`。
- **Apple Silicon 统一内存路线（`MLX` / `stable-diffusion.cpp` Metal）**：面向 24–64 GB 统一内存 Mac 用户。
- **长视频潜空间无缝续写与省内存解码（`ComfyUI-H3-Motion-Context`）**：独立 GPL-3.0 ComfyUI 插件（零额外 pip 依赖，兼容 `v0.48.0`），通过 `masked` 潜空间接续与负向音频锚点把多段 ~5 秒短片无缝连成长视频（0 额外显存/耗时），并自带 `H3 Disk Decode` 磁盘直出解码与 `H3 Chain Upscale` 分块超分（支持 RIFE/FILM 48 fps）。注意：须按需独立装入 `custom_nodes`；INT8 模型超分 `token_budget` 上限为 `74,898`；不可与 `pi-H3` DWD 采样器或 `Spectrum` 插件混用；输出音轨为 32 kHz。
- **动作迁移与视频重拍（`Viggle Remake` Swap / Edit）**：基于 MiniMax H3 底座的双 LoRA 方案（`viggle_remake_swap_comfyui.safetensors` 负责换角并完整保留原动作、运镜与音轨；`viggle_remake_edit_comfyui.safetensors` 负责改景、重打光与增删物体），搭配轻量插件 `ComfyUI-Viggle-Remake` 并须以 `LoraLoaderBypassModelOnly` 加载防权重稀释；低步数重拍场景建议固定推荐采样器（如 `LCM`），输入参考视频建议先截前 5 秒验收。

## 许可与来源

按实际使用范围阅读上游原文，包括 [H3](https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/LICENSE)、[H3 Image](https://huggingface.co/MiniMaxAI/MiniMax-H3-Image/blob/main/LICENSE)、[teLa](https://github.com/sfumato-ai/tela/blob/v0.5.19/LICENSE)、[ComfyUI](https://github.com/Comfy-Org/ComfyUI/tree/v0.48.0)、[Z-Image](https://huggingface.co/Comfy-Org/Z-Image-Turbo)、[AnyFlow](https://huggingface.co/sfumato-ai/AnyFlow2-H3-safetensors)、[pi-H3](https://huggingface.co/Lakonik/pi-H3)、[RelayVSR](https://huggingface.co/Comfy-Org/RelayVSR)、[SeedVR2](https://huggingface.co/Comfy-Org/SeedVR2)、[Fusion](https://huggingface.co/lightx2v/Minimax-H3-Turbo-Fusion)、[Singularity](https://huggingface.co/WAS/Minimax-h3_Singularity_v2_pruned)、[W4A8](https://huggingface.co/sfumato-ai/MiniMax-H3-INT4)；社区低显存与跨平台引擎参考 [h3-ncnn-vulkan](https://github.com/nihui/h3-ncnn-vulkan)、[h3image-ncnn-vulkan](https://github.com/nihui/h3image-ncnn-vulkan)、[stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp)、[ComfyUI-GGUF](https://github.com/city96/ComfyUI-GGUF)、[Unsloth H3 GGUF](https://huggingface.co/unsloth/MiniMax-H3-GGUF)、[Sulphur-3](https://huggingface.co/SulphurAI/Sulphur-3) 、[ComfyUI-H3-Motion-Context (GPL-3.0)](https://github.com/NikoDemon80/ComfyUI-H3-Motion-Context)、[Viggle Remake](https://huggingface.co/Viggle/Viggle-Remake) 与 [WanGP](https://github.com/deepbeepmeep/Wan2GP)。请单独核对所在地、模型输出用途、商业和托管条件。这里不附权重或授予第三方许可。
