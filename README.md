# Kimi MCP Server — AI-to-AI Code Consultation Bridge

[English](#english) | [中文](#中文)

---

<a id="english"></a>

## English

### What is This?

Kimi MCP Server is an MCP (Model Context Protocol) bridge that lets Claude Code consult Kimi (another AI model) as a **read-only code analyst**. Think of it as giving Claude a "second opinion" — when facing complex design decisions, tricky bugs, or architectural trade-offs, Claude can ask Kimi to independently read and analyze the codebase, then bring those findings back to you.

### Why Build This?

Single-model AI coding assistants have blind spots. When Claude is deep in a debugging session or designing an architecture, it can develop tunnel vision — fixating on one approach while missing alternatives. This project addresses that by:

1. **Breaking echo chambers** — A second model reading the same code independently often catches what the first one missed
2. **Structured disagreement** — Instead of vague "review this" requests, each consultation has a specific role (skeptic, architect, debugger, judge) with structured input/output schemas, forcing rigorous analysis
3. **Read-only safety** — Kimi can only read files. It cannot execute commands, write files, or modify anything. Sensitive files (.env, credentials, keys) are explicitly blocked at the system prompt level
4. **Evidence-based responses** — Every consultation returns which files Kimi actually read, so you can verify the analysis is grounded in real code, not hallucination

### Design Philosophy

```
┌──────────────────────────────────────────────────────────┐
│  "Don't trust one model's opinion — get a second read."  │
└──────────────────────────────────────────────────────────┘
```

The core design principles:

- **Structured over freeform** — Each role has a defined context schema. No "just look at this code" — you must specify what you're asking, what you've tried, and what constraints exist. This forces the caller (Claude) to organize its thinking before consulting.
- **Read-only by design** — The Kimi agent is configured with only `ReadFile`, `Glob`, and `Grep` tools. No write, no exec, no network. This is enforced at both the agent config level and the system prompt level.
- **Transparent evidence chain** — The response includes `evidence` (list of files Kimi read with tool traces) and `parse_ok` (whether the structured output parsed correctly). If `parse_ok` is false, you know something went wrong.
- **Fail-safe over fail-silent** — Retryable errors (exit code 75) are surfaced as retryable. Parse failures return the raw response preview so the caller can still extract value. The `incomplete_trace` flag warns when tool call/result pairs are missing.

### Architecture

```
┌─────────────┐     MCP/stdio      ┌──────────────────┐    spawn     ┌──────────┐
│ Claude Code │ ◄──────────────►   │ kimi-mcp-server  │ ──────────►  │ Kimi CLI │
│  (client)   │                    │                  │   stdin/out  │ (agent)  │
└─────────────┘                    └──────────────────┘              └──────────┘
                                          │                               │
                                   ┌──────┴──────┐                 ┌─────┴──────┐
                                   │ Components: │                 │ Can only:  │
                                   │• server.ts  │                 │• ReadFile  │
                                   │• kimi-client│                 │• Glob      │
                                   │• prompt-    │                 │• Grep      │
                                   │  builder    │                 │            │
                                   │• response-  │                 │ Cannot:    │
                                   │  parser     │                 │• Write     │
                                   └─────────────┘                 │• Execute   │
                                                                   │• Network   │
                                                                   └────────────┘
```

**Data flow:**

1. Claude Code calls the `consult_kimi` MCP tool with a role, message, and structured context
2. `server.ts` validates the input against role-specific Zod schemas
3. `prompt-builder.ts` assembles a role-tailored prompt with formatted context
4. `kimi-client.ts` spawns the Kimi CLI process, sends the prompt via stdin, and collects stream-json output
5. `response-parser.ts` parses the stream-json, extracts tool traces (file reads), and validates the final JSON response
6. The structured `ConsultResult` is returned to Claude Code

**Module responsibilities:**

| Module | Responsibility |
|---|---|
| `server.ts` | MCP server lifecycle, tool registration, input validation, mode switching (auto/manual/disabled) |
| `kimi-client.ts` | Process spawning, stdin/stdout I/O, timeout handling (180s), error classification (retryable vs fatal) |
| `prompt-builder.ts` | Role templates (skeptic/architect/debugger/judge), context formatting, JSON output instructions |
| `response-parser.ts` | Stream-json line parsing, tool call/result pairing, JSON extraction from fenced/raw text, Zod validation |

### Four Consultation Roles

| Role | When to Use | What It Does |
|---|---|---|
| **skeptic** | Before committing to an approach | Actively challenges assumptions, finds flaws, identifies risks you haven't considered |
| **architect** | Design decisions, tech choices | Reviews for scalability, maintainability, separation of concerns, trade-off analysis |
| **debugger** | Bug investigation hitting a wall | Traces code paths, proposes root cause hypotheses, compares actual vs expected behavior |
| **judge** | Choosing between 2+ options | Objectively evaluates each option against criteria with explicit pros/cons/weights |

### Prerequisites

- [Node.js](https://nodejs.org/) >= 18
- [Kimi CLI](https://github.com/anthropics/kimi-cli) installed and available in PATH (or configure via `KIMI_PATH`)

### Installation

```bash
git clone git@github.com:MichaelCecil/kimi-mcp-server.git
cd kimi-mcp-server
npm install
npm run build
```

### Configuration

#### Environment Variables

| Variable | Default | Description |
|---|---|---|
| `KIMI_BRIDGE_TOOL_ENABLED` | `0` | Set to `1` to enable the `consult_kimi` tool |
| `KIMI_BRIDGE_AUTO_ENABLED` | `0` | Set to `1` to let Claude proactively call Kimi (otherwise manual only) |
| `KIMI_BRIDGE_DEBUG` | `0` | Set to `1` to enable debug logging to stderr |
| `KIMI_PATH` | `kimi` | Path to the Kimi CLI binary |

#### Claude Code MCP Setup

Add to your Claude Code MCP config (`~/.claude/settings.json` or project-level):

```json
{
  "mcpServers": {
    "kimi-bridge": {
      "command": "npx",
      "args": ["tsx", "/absolute/path/to/kimi-mcp-server/src/server.ts"],
      "env": {
        "KIMI_BRIDGE_TOOL_ENABLED": "1",
        "KIMI_BRIDGE_AUTO_ENABLED": "0"
      }
    }
  }
}
```

**Two operating modes:**

- **Manual mode** (`AUTO_ENABLED=0`): Claude only calls Kimi when you explicitly ask (e.g., "ask Kimi", "get a second opinion")
- **Auto mode** (`AUTO_ENABLED=1`): Claude proactively consults Kimi for complex design decisions, stuck debugging, and multi-option evaluations

### Usage Examples

#### Ask Kimi to review an architecture decision

> "Ask Kimi as an architect to review the current MCP server design"

Claude will call `consult_kimi` with role `architect`, providing the current design, requirements, alternatives, and constraints.

#### Get a skeptic's take before a risky change

> "Have Kimi challenge our approach to the database migration"

Claude will call with role `skeptic`, providing the proposed approach, goals, constraints, and known risks.

#### Debug a stubborn bug with a second pair of eyes

> "I've tried X, Y, Z and the bug persists — ask Kimi to debug it"

Claude will call with role `debugger`, providing symptoms, repro steps, logs, expected behavior, and tried approaches.

#### Compare two implementation options

> "Ask Kimi to judge between approach A and approach B"

Claude will call with role `judge`, providing structured options with pros/cons and evaluation criteria.

### Response Format

Every consultation returns a structured `ConsultResult`:

```json
{
  "parse_ok": true,
  "response": "Detailed analysis grounded in code evidence...",
  "key_risks": ["risk 1", "risk 2"],
  "assumptions": ["assumption the analysis depends on"],
  "alternatives": ["approach not yet considered"],
  "evidence": [
    {
      "tool": "ReadFile",
      "tool_call_id": "call_abc",
      "args": { "path": "src/server.ts" },
      "summary": "First 200 chars of file content..."
    }
  ],
  "confidence": "high: analysis covers all relevant code paths",
  "raw_response_preview": "First 500 chars of raw output...",
  "incomplete_trace": false
}
```

Key fields to check:
- `parse_ok` — whether Kimi's output parsed into the expected JSON schema
- `evidence` — which files Kimi actually read (verify analysis is grounded)
- `incomplete_trace` — if true, some tool calls were missing results (may indicate timeout or error)

### Project Structure

```
kimi-mcp-server/
├── src/
│   ├── server.ts             # MCP server, tool registration, input validation
│   ├── kimi-client.ts        # Kimi CLI spawning, I/O, timeout, error handling
│   ├── prompt-builder.ts     # Role templates and context formatting
│   └── response-parser.ts    # Stream-JSON parsing, tool trace extraction
├── config/
│   ├── readonly-consultant.yaml  # Kimi agent config (read-only tools only)
│   ├── system-prompt.md          # Kimi system prompt with security rules
│   └── empty-mcp.json            # Empty MCP config for isolated Kimi runs
├── package.json
├── tsconfig.json
└── README.md
```

### License

MIT

---

<a id="中文"></a>

## 中文

### 这是什么？

Kimi MCP Server 是一个 MCP（Model Context Protocol）桥接服务，让 Claude Code 可以咨询 Kimi（另一个 AI 模型）作为**只读代码分析师**。你可以把它理解为给 Claude 提供一个"第二意见"——当面对复杂的设计决策、棘手的 Bug 或架构权衡时，Claude 可以请 Kimi 独立阅读和分析代码库，然后把分析结果带回给你。

### 为什么要做这个？

单模型 AI 编程助手存在盲区。当 Claude 深入调试或设计架构时，容易产生思维定式——执着于某一种方案而忽略其他可能。这个项目通过以下方式解决这个问题：

1. **打破信息茧房** — 第二个模型独立阅读同一份代码，往往能发现第一个模型遗漏的问题
2. **结构化分歧** — 每次咨询都有明确的角色（质疑者、架构师、调试器、评判者）和结构化的输入/输出 Schema，强制进行严谨的分析
3. **只读安全** — Kimi 只能读取文件，不能执行命令、写文件或修改任何东西。敏感文件（.env、凭证、密钥）在系统提示层面被明确禁止
4. **基于证据的回复** — 每次咨询都会返回 Kimi 实际读取了哪些文件，你可以验证分析是否基于真实代码而非幻觉

### 设计思路

```
┌──────────────────────────────────────────────┐
│  "不要只相信一个模型的意见——多听一个声音。"    │
└──────────────────────────────────────────────┘
```

核心设计原则：

- **结构化优于自由文本** — 每个角色都有定义好的上下文 Schema。不允许"看看这段代码"这种模糊请求——你必须明确你在问什么、已经尝试了什么、有什么约束。这迫使调用方（Claude）在咨询前组织好自己的思路。
- **只读是设计决策** — Kimi 代理只配置了 `ReadFile`、`Glob`、`Grep` 三个工具。没有写、没有执行、没有网络。这在代理配置和系统提示两个层面同时强制执行。
- **透明的证据链** — 响应中包含 `evidence`（Kimi 读取的文件列表和工具调用轨迹）和 `parse_ok`（结构化输出是否解析成功）。如果 `parse_ok` 为 false，你就知道出了问题。
- **安全失败优于静默失败** — 可重试错误（退出码 75）被标记为可重试。解析失败会返回原始响应预览以便调用方仍能提取有价值信息。`incomplete_trace` 标志在工具调用/结果对缺失时发出警告。

### 架构

```
┌─────────────┐     MCP/stdio      ┌──────────────────┐    spawn     ┌──────────┐
│ Claude Code │ ◄──────────────►   │ kimi-mcp-server  │ ──────────►  │ Kimi CLI │
│  （客户端）  │                    │                  │   stdin/out  │ （代理）  │
└─────────────┘                    └──────────────────┘              └──────────┘
                                          │                               │
                                   ┌──────┴──────┐                 ┌─────┴──────┐
                                   │ 组件：      │                 │ 只能：     │
                                   │• server.ts  │                 │• 读取文件  │
                                   │• kimi-client│                 │• 搜索文件  │
                                   │• prompt-    │                 │• 搜索内容  │
                                   │  builder    │                 │            │
                                   │• response-  │                 │ 不能：     │
                                   │  parser     │                 │• 写入      │
                                   └─────────────┘                 │• 执行      │
                                                                   │• 联网      │
                                                                   └────────────┘
```

**数据流：**

1. Claude Code 调用 `consult_kimi` MCP 工具，传入角色、消息和结构化上下文
2. `server.ts` 使用角色专属的 Zod Schema 验证输入
3. `prompt-builder.ts` 组装角色定制的提示词和格式化的上下文
4. `kimi-client.ts` 启动 Kimi CLI 子进程，通过 stdin 发送提示词，收集 stream-json 输出
5. `response-parser.ts` 解析 stream-json，提取工具调用轨迹（文件读取记录），验证最终 JSON 响应
6. 结构化的 `ConsultResult` 返回给 Claude Code

**模块职责：**

| 模块 | 职责 |
|---|---|
| `server.ts` | MCP 服务器生命周期、工具注册、输入验证、模式切换（自动/手动/禁用） |
| `kimi-client.ts` | 进程管理、stdin/stdout I/O、超时处理（180 秒）、错误分类（可重试 vs 致命） |
| `prompt-builder.ts` | 角色模板（质疑者/架构师/调试器/评判者）、上下文格式化、JSON 输出指令 |
| `response-parser.ts` | Stream-json 逐行解析、工具调用/结果配对、JSON 提取（支持围栏/裸文本）、Zod 验证 |

### 四种咨询角色

| 角色 | 使用场景 | 做什么 |
|---|---|---|
| **skeptic（质疑者）** | 确定方案之前 | 主动挑战假设，找出缺陷，识别你没有考虑到的风险 |
| **architect（架构师）** | 设计决策、技术选型 | 从可扩展性、可维护性、关注点分离、权衡分析的角度评审 |
| **debugger（调试器）** | Bug 调查陷入僵局 | 追踪代码路径，提出根本原因假说，对比实际行为与预期行为 |
| **judge（评判者）** | 在 2 个以上方案中做选择 | 根据评估标准客观评价每个方案，列出优缺点和权重 |

### 前置要求

- [Node.js](https://nodejs.org/) >= 18
- [Kimi CLI](https://github.com/anthropics/kimi-cli) 已安装并在 PATH 中（或通过 `KIMI_PATH` 配置）

### 安装

```bash
git clone git@github.com:MichaelCecil/kimi-mcp-server.git
cd kimi-mcp-server
npm install
npm run build
```

### 配置

#### 环境变量

| 变量 | 默认值 | 说明 |
|---|---|---|
| `KIMI_BRIDGE_TOOL_ENABLED` | `0` | 设为 `1` 启用 `consult_kimi` 工具 |
| `KIMI_BRIDGE_AUTO_ENABLED` | `0` | 设为 `1` 允许 Claude 主动调用 Kimi（否则仅手动触发） |
| `KIMI_BRIDGE_DEBUG` | `0` | 设为 `1` 启用调试日志输出到 stderr |
| `KIMI_PATH` | `kimi` | Kimi CLI 二进制文件路径 |

#### Claude Code MCP 配置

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

### 使用示例

#### 让 Kimi 评审架构设计

> "让 Kimi 以架构师的角色评审当前的 MCP 服务器设计"

Claude 会以 `architect` 角色调用 `consult_kimi`，提供当前设计、需求、替代方案和约束条件。

#### 在风险操作前获取质疑意见

> "让 Kimi 挑战一下我们的数据库迁移方案"

Claude 会以 `skeptic` 角色调用，提供提议的方案、目标、约束和已知风险。

#### 调试碰壁时换个视角

> "我已经试了 X、Y、Z 但 Bug 还在——让 Kimi 帮忙调试"

Claude 会以 `debugger` 角色调用，提供症状、复现步骤、日志、预期行为和已尝试的方案。

#### 在多个实现方案中做选择

> "让 Kimi 评判方案 A 和方案 B 哪个更好"

Claude 会以 `judge` 角色调用，提供结构化的方案描述（含优缺点）和评估标准。

### 响应格式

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
      "summary": "文件内容前 200 字符..."
    }
  ],
  "confidence": "high: 分析覆盖了所有相关代码路径",
  "raw_response_preview": "原始输出前 500 字符...",
  "incomplete_trace": false
}
```

关键字段说明：
- `parse_ok` — Kimi 的输出是否成功解析为预期的 JSON Schema
- `evidence` — Kimi 实际读取了哪些文件（验证分析是否有据可依）
- `incomplete_trace` — 如果为 true，表示某些工具调用缺少结果（可能是超时或错误）

### 项目结构

```
kimi-mcp-server/
├── src/
│   ├── server.ts             # MCP 服务器、工具注册、输入验证
│   ├── kimi-client.ts        # Kimi CLI 进程管理、I/O、超时、错误处理
│   ├── prompt-builder.ts     # 角色模板和上下文格式化
│   └── response-parser.ts    # Stream-JSON 解析、工具轨迹提取
├── config/
│   ├── readonly-consultant.yaml  # Kimi 代理配置（仅只读工具）
│   ├── system-prompt.md          # Kimi 系统提示（安全规则）
│   └── empty-mcp.json            # 空 MCP 配置（隔离 Kimi 运行）
├── package.json
├── tsconfig.json
└── README.md
```

### 许可证

MIT
