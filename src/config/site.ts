import { ProviderPreset, UserProviderSettings } from '../types';

// GitHub 仓库地址（支持通过 Vercel 环境变量 VITE_GITHUB_REPO_URL 覆盖）
export const GITHUB_REPO_URL =
  import.meta.env.VITE_GITHUB_REPO_URL ||
  'https://github.com/ShiuKimBlue/multimodal-rag-qa-system';

export const APP_META = {
  title: '多模态RAG智能问答系统',
  subtitle: 'LangChain 1.5 · PyMuPDF / MinerU v4 · Qwen3-ASR',
  shortBadge: 'RAG',
  defaultKbId: 'elevator_demo',
} as const;

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    models: ['deepseek-flash'],
    description: 'DeepSeek 官方主力多模态与长上下文模型（支持视觉识图与工具调用）',
  },
  {
    id: 'longcat',
    label: '美团 LongCat',
    baseUrl: 'https://api.longcat.chat/openai',
    models: ['LongCat-2.5'],
    description: '美团 LongCat 原生多模态与长上下文旗舰模型（OpenAI 兼容接口）',
  },
  {
    id: 'openai',
    label: 'OpenAI 兼容模式',
    baseUrl: 'https://api.openai.com/v1',
    models: [],
    description: '支持任意 OpenAI 兼容网关与聚合中转站，地址与模型全自定义',
  },
];

export const DEFAULT_PROVIDER_SETTINGS: UserProviderSettings = {
  llmApiKey: '',
  llmBaseUrl: 'https://api.deepseek.com/v1',
  llmModel: 'deepseek-flash',
  embeddingApiKey: '',
  embeddingBaseUrl: 'https://api.openai.com/v1',
  embeddingModel: 'text-embedding-3-small',
  asrApiKey: '',
  asrBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  asrModel: 'qwen3-asr-flash',
  mineruApiKey: '',
  mineruBaseUrl: 'https://mineru.net',
  pdfParserMode: 'pymupdf',
};

export interface DemoPromptItem {
  title: string;
  tag: string;
  question: string;
}

export interface DemoKbGroup {
  kbId: string;
  kbName: string;
  badgeLabel: string;
  prompts: DemoPromptItem[];
}

export const DEMO_KB_GROUPS: DemoKbGroup[] = [
  {
    kbId: 'elevator_demo',
    kbName: '电梯加装业务演示库',
    badgeLabel: '政策与工程',
    prompts: [
      {
        title: '政策补贴对比',
        tag: '政策库',
        question: '2026年老旧小区既有多层住宅加装电梯的政府财政补贴标准、申报条件和审批牵头部门分别是什么？',
      },
      {
        title: '井道参数核实',
        tag: '技术规范',
        question: '我司 MR-1000 无机房加装专用梯对井道净尺寸、底坑深度和顶层高度的最低硬性要求是多少？',
      },
      {
        title: '现场方案与报价核算',
        tag: '客户方案',
        question: '结合翠微苑3栋2单元客户的现场勘测条件，对比政策补贴后的每户分摊估算费用以及工期安排。',
      },
    ],
  },
  {
    kbId: 'apparel_aigc_demo',
    kbName: '服装电商AIGC中台演示库',
    badgeLabel: '电商AIGC场景',
    prompts: [
      {
        title: '抖音脚本与违禁词',
        tag: '内容策划',
        question: '策划一条春夏凉感防晒衣的抖音带货短视频，请给出黄金前3秒脚本结构、核心卖点，并核对需规避的平台违禁词红线与合规替代话术。',
      },
      {
        title: 'ComfyUI算力与成本账',
        tag: 'AIGC中台',
        question: '对比天猫/拼多多商品主图使用本地 RTX 4090 私有化部署 ComfyUI 跑图与调用云端 API 的显存优化方案及单张推理成本，并说明两者的盈亏平衡策略。',
      },
      {
        title: '跨部门需求转PRD',
        tag: '工作流PRD',
        question: '运营、设计与策划对「竞品图自动采集并批量生成多风格主图」各提了口头需求，按我司工作流与 PRD 规范，如何拆解自动化边界、人工复核卡点及 ROI 评估指标？',
      },
    ],
  },
];
