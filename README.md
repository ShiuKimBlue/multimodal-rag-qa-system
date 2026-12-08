<div align="center">

<h1>Multimodal RAG QA System<br />多模态RAG智能问答系统</h1>

<em>A compact full-stack system connecting enterprise documents, visual QA, and diarized meeting audio with traceable page citations.</em><br />
<em>面向企业文档、视觉图像与会议语音的轻量多模态问答系统，让每次回答都有页码可查。</em>

![](./demo.png)

<em>Upload PDFs, images, and meeting audio. Every answer links straight back to its source page.</em><br />
<em>结合文档知识库、视觉图像与会议语音进行问答，回答自带页码角标与原文溯源。</em>

If this project saved you time writing boilerplate, leave a ⭐, then open the **[Live Demo](https://multimodal-rag-qa-system.pages.dev)**.  
如果这个项目帮你省了糊代码的时间，下滑前顺手点个 ⭐，再打开 **[在线体验](https://multimodal-rag-qa-system.pages.dev)** 实测一下叭。

</div>

---

## ✨ Features · 核心功能

- **Traceable Hybrid RAG · 带页码溯源的混合检索**  
  Persistent document chunking in SQLite with **jieba BM25 + Embedding** hybrid search. Answers automatically attach `[1]`, `[2]` badges wired to an interactive source drawer showing filename, snippet, and exact page number.  
  文档切分后持久化写入 SQLite，结合 **jieba 分词 BM25 + 向量相似度** 混合检索。回答中的关键论点自动带有可点击的 `[1]`、`[2]` 角标，点开右侧抽屉即可核对源文件名、正文片段与精确页码。

- **Dual-Mode PDF Parsing · 双模 PDF 解析**  
  Fast local extraction via **PyMuPDF** for standard digital PDFs; cloud parsing via **MinerU v4** for scanned documents, multi-column layouts, and complex tables.  
  日常电子版 PDF 走 **PyMuPDF** 秒级直读；遇到扫描件、双栏文献或跨页复杂表格，可一键切至 **MinerU v4** 云端高精度解析。

- **Vision & Meeting Minutes · 图像问答与智能语音会议纪要**  
  Supports mixed image and audio queries. Standard speech goes through **Qwen3-ASR** (Mandarin & Cantonese). Enable **Speaker Diarization** (`Fun-ASR`) to split speakers, rename roles inline, generate structured meeting minutes in one click, and cross-check spoken points against the knowledge base with `[n]` citations.  
  支持图片与语音混合提问。常规语音通过 **Qwen3-ASR** 识别普通话与粤语；勾选「分离说话人」后走百炼 **Fun-ASR** 按发言人分段，支持现场修改参会人姓名、一键生成结构化会议纪要，并自动对照知识库条款标注 `[n]` 引用出处。

- **Custom Models & Local Key Isolation · 模型自由切换与密钥隔离**  
  Built-in presets for **DeepSeek** and other **OpenAI-compatible** gateways. User API keys stay in browser `localStorage` and pass through request headers in memory only for security and privacy.  
  内置 **DeepSeek** 等 **OpenAI 兼容模式**，支持填入自定义模型与中转网关。API Key 仅保存在浏览器 `localStorage` 中，只在单次请求内存中使用，安全、隐私。

---

## ⚙️ Under the Hood · 实现原理

Built around one clean, persistent pipeline without heavy local ML dependencies (designed to run comfortably inside a 512 MB container):  
整体采用轻量且稳定的持久化单主链路，不引入 PyTorch、Whisper 或 FFmpeg 等重型本地依赖（512 MB 内存容器即可平稳运行）：

1. **Ingest once, search anytime · 一次入库，长期复用**  
   PDFs split into `750`-character chunks (`120` overlap) with `page_number` metadata in `backend/data/rag_store.db`. Configure `QDRANT_URL` + `QDRANT_API_KEY` to persist chunks in Qdrant Cloud across container restarts.  
   文档按 `750` 字符（重叠 `120`）保留页码写入 `backend/data/rag_store.db`；若部署在重启会清空磁盘的云容器，配置 `QDRANT_URL` 与 `QDRANT_API_KEY` 即可自动同步到 Qdrant Cloud。

2. **Graceful BM25 fallback · 缺失向量模型也能正常检索**  
   If no Embedding API key is provided, retrieval automatically runs BM25 + lexical coverage scoring so any valid chat model key works out of the box.  
   未配置 Embedding API Key 时自动回退为 BM25 + 词汇覆盖率评分，保证只填对话 Key 也能开箱检索。

3. **Real-time citation normalization · 流式输出实时重排角标**  
   `_CitationStreamNormalizer` processes SSE tokens sequentially (including bracket tokens split across chunks), renumbering cited references into contiguous `[1]`, `[2]`, `[3]...` on the fly while ignoring code blocks and Markdown links.  
   `agent_service.py` 内置 `_CitationStreamNormalizer` 状态机，在 SSE 流式返回阶段逐片扫描，把模型输出中乱序或跳号的编号按首次有效出现顺序实时整理为连续 `[1]`、`[2]`、`[3]`，并自动跳过代码块和普通链接。

4. **Independent multi-thread SSE · 多对话后台并发与重试**  
   Each conversation holds its own `AbortController` and knowledge base binding; switching chats never cancels ongoing generation, and bottom-left **Retry** replays the full multimodal message snapshot.  
   每个对话维护独立的 `AbortController` 与知识库绑定，切换或新建对话不中断原对话生成；助手回复左下角的「重试」可保留图文、音频与前置历史快照重新生成。

---

## 🗺️ Project Map · 项目地图

```text
.
├── backend/
│   ├── main.py                  # FastAPI endpoints & SSE streaming · 接口入口与流式服务
│   ├── requirements.txt         # Lean dependencies (Python 3.12) · 轻量后端依赖
│   ├── core/
│   │   ├── config.py            # Environment settings · 环境变量配置
│   │   ├── security.py          # Rate limiter & request-scoped keys · 限流与透传密钥解析
│   │   └── tracing.py           # Optional LangSmith tracing · 可选 LangSmith 追踪
│   └── services/
│       ├── agent_service.py     # LangChain create_agent & citation normalizer · 智能体与角标重排
│       ├── rag_store.py         # SQLite + BM25 + Embedding + optional Qdrant · 混合检索库
│       ├── pdf_parser.py        # PyMuPDF & MinerU v4 async parser · 双模 PDF 解析
│       ├── asr_service.py       # Qwen3-ASR & DashScope Fun-ASR diarization · 语音与说话人分离
│       └── demo_seed.py         # Built-in demo knowledge bases · 内置演示知识库种子
├── src/
│   ├── App.tsx                  # Main workspace, Hero demo toggle & chat threads · 主控台
│   ├── config/site.ts           # Model presets & demo KB groups · 模型预设与演示分组
│   ├── api/client.ts            # Fetch + AbortSignal SSE client · 前后端通信层
│   ├── utils/audio.ts           # Timestamps, speaker tags & minutes prompt · 会议纪要工具
│   └── components/              # Responsive UI components · 响应式前端组件
├── demo.png                     # UI preview screenshot · 主界面预览图
├── render.yaml                  # Render backend deployment config · Render 部署配置
├── .env.example                 # Backend environment template · 后端环境变量模板
└── .env.frontend.example        # Frontend environment template · 前端环境变量模板
```

- **Add custom demo scenarios**: Add document seeds in `backend/services/demo_seed.py` and matching prompt cards in `src/config/site.ts` (`DEMO_KB_GROUPS`).  
  **扩展演示场景**：在 `backend/services/demo_seed.py` 新增知识库种子，再在 `src/config/site.ts` 的 `DEMO_KB_GROUPS` 配置对应问题卡片即可。

---

## 🚀 Quick Start · 本地运行

### Prerequisites · 前置要求
- **Python 3.12+** (recommended via [`uv`](https://docs.astral.sh/uv/)) and **Node.js 18+**.  
  **Python 3.12+**（推荐使用 `uv`）与 **Node.js 18+**。

### 1. Backend · 后端 (`http://localhost:8000`)

```bash
cd backend
uv venv .venv --python 3.12
# Windows PowerShell: .\.venv\Scripts\Activate.ps1
# Linux / macOS:      source .venv/bin/activate
uv pip install -r requirements.txt
cp ../.env.example .env
uvicorn main:app --host 0.0.0.0 --port 8000 --reload
```

### 2. Frontend · 前端 (`http://localhost:5173`)

Open a second terminal at the repository root:  
在项目根目录打开第二个终端：

```bash
npm install
npm run dev
```

Open `http://localhost:5173`, configure your LLM API key in **Model & OCR/ASR** settings (or use server-side defaults in `backend/.env`), and click the central icon on the Hero page to try the built-in demo knowledge bases.  
打开 `http://localhost:5173`，在左侧栏「模型与 OCR/ASR」填入兼容 API Key（或在 `backend/.env` 配置默认 Key），点击主页中央图标即可展开预置演示库体验。

### 3. Tests & Production Build · 测试与构建验证

```bash
# Backend unit & API contract tests (Windows PowerShell)
backend\.venv\Scripts\python.exe -m pytest backend\tests -v

# Backend tests (Linux / macOS)
backend/.venv/bin/python -m pytest backend/tests -v

# Frontend typecheck & production build
npx tsc --noEmit && npm run build
```

---

## 🤖 For AI Agents · 给 AI Agent 的自动部署清单

> Handing this repository to an AI coding agent for automated deployment? Follow this exact checklist.  
> 把仓库交给 AI Agent 自动部署时，按以下确定性配置执行即可：

<details>
<summary><b>Click to expand Render + Cloudflare Pages deployment checklist / 展开 Render + Cloudflare Pages 部署配置清单</b></summary>

1. **Backend on Render (`render.yaml`)**:
   - Runtime: Python `3.12.13`, `rootDir`: `backend`
   - Build command: `pip install -r requirements.txt`
   - Start command: `uvicorn main:app --host 0.0.0.0 --port $PORT`
   - Health check path: `/` or `/api/health` (returns HTTP `200` with `status: "ok"`)
   - Environment variables:
     - `ALLOWED_ORIGINS`: exact frontend origin(s), comma-separated without trailing slash (e.g. `https://multimodal-rag-qa-system.pages.dev,http://localhost:5173`)
     - `ALLOWED_ORIGIN_REGEX`: optional regex for preview deployments (e.g. `^https://([a-z0-9-]+\.)?multimodal-rag-qa-system\.pages\.dev$`)
     - Optional default keys: `LLM_API_KEY`, `LLM_BASE_URL`, `DEFAULT_MODEL`, `EMBEDDING_API_KEY`, `ASR_API_KEY`, `MINERU_API_KEY`
     - Optional persistent cloud vector store: `QDRANT_URL`, `QDRANT_API_KEY`, `QDRANT_COLLECTION`
     - Optional rate guard & tracing: `DEMO_RATE_LIMIT_PER_MINUTE=12`, `DEMO_DAILY_REQUEST_CAP=200`, `LANGSMITH_TRACING=false`
2. **Frontend on Cloudflare Pages**:
   - Connect GitHub repo, Build Command: `npm run build`, Build Output Directory: `dist`, Root Directory: `.`, `NODE_VERSION`: `20` (SPA fallback works automatically without `404.html`)
   - Environment variables (Production & Preview):
     - `VITE_API_BASE_URL`: deployed Render backend HTTPS URL without trailing slash
     - `VITE_GITHUB_REPO_URL`: optional GitHub repository override
3. **Post-deploy sanity checks**:
   - Verify `GET <VITE_API_BASE_URL>/api/health` returns `{"status": "ok", ...}`.
   - Open the deployed frontend URL and verify the TopBar knowledge base selector loads the seeded knowledge bases.

</details>

---

## 🧰 Stack · 技术栈

- **Backend**: [FastAPI](https://fastapi.tiangolo.com/) · [LangChain](https://python.langchain.com/) · [LangGraph](https://langchain-ai.github.io/langgraph/) · [PyMuPDF](https://pymupdf.readthedocs.io/) · [rank-bm25](https://github.com/dorianbrown/rank_bm25) + [jieba](https://github.com/fxsjy/jieba) · [Qdrant Client](https://qdrant.tech/) · [httpx](https://www.python-httpx.org/)
- **Frontend**: [React](https://react.dev/) · [TypeScript](https://www.typescriptlang.org/) · [Vite](https://vitejs.dev/) · [Tailwind CSS](https://tailwindcss.com/) · [Radix UI](https://www.radix-ui.com/) · [Framer Motion](https://www.framer.com/motion/) · [react-markdown](https://github.com/remarkjs/react-markdown)

---

## 📜 License · 许可证

MIT License. See [LICENSE](LICENSE). Open source forever, just keep the attribution.  
MIT 许可证。详见 [LICENSE](LICENSE)。开源万岁，署名即可。

---

<div align="center">

<em>Ask freely. Trace every claim.</em><br />
<em>只管提问，其余的，顺着角标回原文对账。</em>

</div>
