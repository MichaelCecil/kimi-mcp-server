# Kimi MCP Server — AI 对 AI 代码咨询桥接服务

> [English Version](./README.md)

## 这是什么？

Kimi MCP Server 是一个 MCP（Model Context Protocol）桥接服务，让 Claude Code 可以在**Claude 主导的 challenge loop**中咨询 Kimi（另一个 AI 模型）。Claude 先形成自己的方案，Kimi 以质疑者身份挑战，Claude 逐条裁决（采纳/驳回），如果还有分歧进入第二轮。Kimi 是**具备联网能力的只读代码分析师**——它可以读文件和搜索网络，但不能执行命令或修改任何东西。

核心理念：这不是"问 Kimi 要建议"，而是"让 Kimi 挑战 Claude 的方案"。Claude 始终是最终裁决者，Kimi 的职责是找出缺陷、暴露风险、提出替代方案。

## 为什么要做这个？

单模型 AI 编程助手存在盲区。当 Claude 深入调试或设计架构时，容易产生思维定式——执着于某一种方案而忽略其他可能。这个项目通过以下方式解决这个问题：

1. **打破信息茧房** — 第二个模型独立阅读同一份代码，往往能发现第一个模型遗漏的问题
2. **结构化分歧** — 每次咨询都有明确的角色（质疑者、架构师、调试器、评判者）和结构化的输入/输出 Schema，强制进行严谨的分析
3. **只读安全** — Kimi 可以读取文件和访问网络，但不能执行命令、写文件或修改任何东西。敏感文件（.env、凭证、密钥）在系统提示层面被明确禁止
4. **基于证据的回复** — 每次咨询都会返回 Kimi 实际读取了哪些文件、执行了哪些网络搜索，你可以验证分析是否基于真实代码和最新信息而非幻觉

## 设计思路

```
┌──────────────────────────────────────────────┐
│  "不要只相信一个模型的意见——多听一个声音。"    │
└──────────────────────────────────────────────┘
```

核心设计原则：

- **结构化优于自由文本** — 每个角色都有定义好的上下文 Schema。不允许"看看这段代码"这种模糊请求——你必须明确你在问什么、已经尝试了什么、有什么约束。这迫使调用方（Claude）在咨询前组织好自己的思路。
- **只读是设计决策** — Kimi 代理配置了 `ReadFile`、`Glob`、`Grep`（代码）和 `SearchWeb`、`FetchURL`（网络）五个工具。没有写、没有执行。这在代理配置和系统提示两个层面同时强制执行。
- **透明的证据链** — 响应中包含 `evidence`（Kimi 读取的文件列表和工具调用轨迹）和 `parse_ok`（结构化输出是否解析成功）。如果 `parse_ok` 为 false，你就知道出了问题。
- **安全失败优于静默失败** — 可重试错误（退出码 75）被标记为可重试。解析失败会返回原始响应预览以便调用方仍能提取有价值信息。`incomplete_trace` 标志在工具调用/结果对缺失时发出警告。

## 架构

```
┌─────────────┐     MCP/stdio      ┌──────────────────┐    spawn     ┌──────────┐
│ Claude Code │ ◄──────────────►   │ kimi-mcp-server  │ ──────────►  │ Kimi CLI │
│  （客户端）  │                    │                  │   stdin/out  │ （代理）  │
└─────────────┘                    └──────────────────┘              └──────────┘
                                          │                               │
                                   ┌──────┴──────┐                 ┌─────┴──────┐
                                   │ 组件：      │                 │ 可以：     │
                                   │• server.ts  │                 │• 读取文件  │
                                   │• kimi-client│                 │• 搜索文件  │
                                   │• prompt-    │                 │• 搜索内容  │
                                   │  builder    │                 │• 网络搜索  │
                                   │• response-  │                 │• 抓取网页  │
                                   │  parser     │                 │            │
                                   └─────────────┘                 │ 不能：     │
                                                                   │• 写入      │
                                                                   │• 执行      │
                                                                   └────────────┘
```

**数据流：**

1. Claude Code 调用 `consult_kimi` MCP 工具，传入角色、消息和结构化上下文
2. `server.ts` 使用角色专属的 Zod Schema 验证输入
3. `prompt-builder.ts` 组装角色定制的提示词和格式化的上下文
4. `kimi-client.ts` 启动 Kimi CLI 子进程，通过 stdin 发送提示词，收集 stream-json 输出
5. `response-parser.ts` 解析 stream-json，提取工具调用轨迹（文件读取和网络搜索记录），验证最终 JSON 响应
6. 结构化的 `ConsultResult` 返回给 Claude Code

**模块职责：**

| 模块 | 职责 |
|---|---|
| `server.ts` | MCP 服务器生命周期、工具注册、输入验证、模式切换（自动/手动/禁用） |
| `kimi-client.ts` | 进程管理、stdin/stdout I/O、超时处理（180 秒）、错误分类（可重试 vs 致命） |
| `prompt-builder.ts` | 角色模板（质疑者/架构师/调试器/评判者）、上下文格式化、JSON 输出指令 |
| `response-parser.ts` | Stream-json 逐行解析、工具调用/结果配对、JSON 提取（支持围栏/裸文本）、Zod 验证 |

## Challenge-Loop 协议

每次咨询都遵循结构化的多轮协议：

1. **Claude 先形成立场** — 没有可辩护的方案就不调用 Kimi
2. **第 1 轮** — Claude 把立场发给 Kimi（默认角色：`skeptic`）。Kimi 找风险、缺陷和替代方案。
3. **Claude 逐条裁决** — 每个异议标记为"采纳"或"驳回"并给出理由。Kimi 的原始响应会完整展示给用户。
4. **第 2 轮**（必须，除非第 1 轮零驳回）— Claude 的裁决通过 `prior_exchange` 字段传回 Kimi。Kimi 挑战 Claude 的驳回理由。
5. **第 3 轮**（可选）— 仅当 Kimi 提出全新的高价值论点时。硬上限。
6. **Claude 做最终决定** — 未解决的分歧会记录在案，但由 Claude 裁决。

## 四种咨询角色

| 角色 | 使用场景 | 做什么 |
|---|---|---|
| **skeptic（质疑者）**（默认） | 挑战 Claude 已形成的方案 | 找出缺陷，暴露风险，识别隐藏假设 |
| **architect（架构师）** | Claude 尚未形成可辩护方案时 | 独立的设计输入（可扩展性、可维护性、权衡） |
| **debugger（调试器）** | 调试 2+ 次失败后 | 挑战 Claude 的根因假说，追踪代码路径 |
| **judge（评判者）** | 比较 2+ 个已形成的方案 | 根据标准客观评价每个方案 |

## 前置要求

- [Node.js](https://nodejs.org/) >= 18
- [Kimi CLI](https://github.com/anthropics/kimi-cli) 已安装并在 PATH 中（或通过 `KIMI_PATH` 配置）

## 安装

```bash
git clone git@github.com:MichaelCecil/kimi-mcp-server.git
cd kimi-mcp-server
npm install
npm run build
npm test   # 可选：验证 parser 测试通过
```

## 配置

### 环境变量

| 变量 | 默认值 | 说明 |
|---|---|---|
| `KIMI_BRIDGE_TOOL_ENABLED` | `0` | 设为 `1` 启用 `consult_kimi` 工具 |
| `KIMI_BRIDGE_AUTO_ENABLED` | `0` | 设为 `1` 允许 Claude 主动调用 Kimi（否则仅手动触发） |
| `KIMI_BRIDGE_DEBUG` | `0` | 设为 `1` 启用调试日志输出到 stderr |
| `KIMI_BRIDGE_LANG` | 未设置 | 强制 Kimi 输出语言（如 `Chinese`、`English`）。未设置时自动匹配咨询请求的语言。 |
| `KIMI_PATH` | `kimi` | Kimi CLI 二进制文件路径 |

### Claude Code MCP 配置

添加到你的 Claude Code MCP 配置文件（`~/.claude/settings.json` 或项目级配置）：

```json
{
  "mcpServers": {
    "kimi-bridge": {
      "command": "npx",
      "args": ["tsx", "/绝对路径/kimi-mcp-server/src/server.ts"],
      "env": {
        "KIMI_BRIDGE_TOOL_ENABLED": "1",
        "KIMI_BRIDGE_AUTO_ENABLED": "0"
      }
    }
  }
}
```

**两种运行模式：**

- **手动模式**（`AUTO_ENABLED=0`）：仅当你明确要求时 Claude 才调用 Kimi（如"问问 Kimi"、"让 Kimi 看看"）
- **自动模式**（`AUTO_ENABLED=1`）：Claude 在遇到复杂设计决策、调试瓶颈、多方案对比时会主动咨询 Kimi

## 使用示例

### 让 Kimi 评审架构设计

> "让 Kimi 以架构师的角色评审当前的 MCP 服务器设计"

Claude 会以 `architect` 角色调用 `consult_kimi`，提供当前设计、需求、替代方案和约束条件。

### 在风险操作前获取质疑意见

> "让 Kimi 挑战一下我们的数据库迁移方案"

Claude 会以 `skeptic` 角色调用，提供提议的方案、目标、约束和已知风险。

### 调试碰壁时换个视角

> "我已经试了 X、Y、Z 但 Bug 还在——让 Kimi 帮忙调试"

Claude 会以 `debugger` 角色调用，提供症状、复现步骤、日志、预期行为和已尝试的方案。

### 在多个实现方案中做选择

> "让 Kimi 评判方案 A 和方案 B 哪个更好"

Claude 会以 `judge` 角色调用，提供结构化的方案描述（含优缺点）和评估标准。

## 响应格式

每次咨询返回结构化的 `ConsultResult`：

```json
{
  "parse_ok": true,
  "response": "基于代码证据的详细分析...",
  "key_risks": ["风险 1", "风险 2"],
  "assumptions": ["分析依赖的假设"],
  "alternatives": ["尚未考虑的方案"],
  "evidence": [
    {
      "tool": "ReadFile",
      "tool_call_id": "call_abc",
      "args": { "path": "src/server.ts" },
      "summary": "文件内容前 800 字符..."
    }
  ],
  "confidence": "high: 分析覆盖了所有相关代码路径",
  "raw_response_preview": "原始输出前 500 字符...",
  "incomplete_trace": false
}
```

关键字段说明：
- `parse_ok` — Kimi 的输出是否成功解析为预期的 JSON Schema
- `evidence` — Kimi 实际读取了哪些文件、执行了哪些网络搜索（验证分析是否有据可依）
- `incomplete_trace` — 如果为 true，表示某些工具调用缺少结果（可能是超时或错误）

## 项目结构

```
kimi-mcp-server/
├── src/
│   ├── server.ts             # MCP 服务器、工具注册、输入验证
│   ├── kimi-client.ts        # Kimi CLI 进程管理、I/O、超时、错误处理
│   ├── prompt-builder.ts     # 角色模板和上下文格式化
│   └── response-parser.ts    # Stream-JSON 解析、工具轨迹提取
├── tests/
│   ├── response-parser.test.ts   # Parser 回归测试（花括号深度提取、stream-json）
│   └── prompt-builder.test.ts    # Prompt 模板渲染测试
├── config/
│   ├── readonly-consultant.yaml  # Kimi 代理配置（只读 + 联网工具）
│   ├── system-prompt.md          # Kimi 系统提示（安全规则）
│   └── empty-mcp.json            # 空 MCP 配置（隔离 Kimi 运行）
├── CLAUDE.md                     # 开发者上手与设计决策
├── package.json
├── tsconfig.json
├── README.md                     # 英文文档
└── README_CN.md                  # 中文文档
```

## 许可证

MIT
