import type { JsonSchema } from '../providers/types.ts';
import type { SearchConfig } from '../config/config.ts';

export type ApprovalKind = 'never' | 'write' | 'shell' | 'network' | 'browser' | 'app' | 'desktop' | 'clipboard' | 'control';
export type PermissionKey = 'shell' | 'write' | 'network' | 'browser' | 'app' | 'desktop' | 'clipboard' | 'control';
export type PermissionMode = 'ask' | 'allow' | 'deny';
export type PermissionMap = Partial<Record<PermissionKey, PermissionMode>>;

export type FactSource = 'user' | 'doc' | 'test' | 'infer' | 'guess';

export interface FactItem {
  content: string;
  source: FactSource;
  confidence: 'high' | 'medium' | 'low';
}

export interface UnknownItem {
  item: string;
  reason?: string;
  verify?: string;
}

export interface TodoItem {
  text: string;
  status: 'pending' | 'in_progress' | 'done';
  /** 计划阶段（例如「核心循环」），可选。 */
  phase?: string;
  /** 涉及文件，可选。 */
  files?: string[];
  /** 验证方式，可选。 */
  verify?: string;
  /** 置信度，可选；没有依据时不要瞎填 high。 */
  confidence?: 'high' | 'medium' | 'low';
  /** 依赖的阶段名，可选；用于提醒执行顺序。 */
  dependsOn?: string[];
}

export interface ToolContext {
  /** 工作区根目录，所有路径默认限制在此之内。 */
  workspace: string;
  signal: AbortSignal;
  /** 交互式确认；返回 false 表示用户拒绝。preview 是给用户看的 diff/内容预览。 */
  approve: (kind: ApprovalKind, summary: string, preview?: string) => Promise<boolean>;
  log: (message: string) => void;
  allowOutsideWorkspace: boolean;
  permissions: PermissionMap;
  /** 当前会话的任务清单；todo_* 工具直接读写这个数组。 */
  todos: TodoItem[];
  /** 已确认事实；memory_* 工具直接读写。 */
  facts?: FactItem[];
  /** 未验证项；memory_* 工具直接读写。 */
  unknowns?: UnknownItem[];
  /** 长时间运行的命令可以边跑边把输出交给界面显示。 */
  onOutput?: (chunk: string, stream: 'stdout' | 'stderr') => void;
  /** 写文件前记录改动前内容，供 /undo 回滚；before 为 null 表示新建。 */
  recordChange?: (path: string, before: string | null) => Promise<void>;
  /** 联网搜索配置（Key 已从配置/环境变量解析前的原始配置）。 */
  search?: SearchConfig;
  /** 当前 provider 的官方联网搜索参数（含 Key，仅在本轮内存里使用）。 */
  nativeSearch?: NativeSearchConfig;
  /** GUI 应用控制（由服务端注入）；CLI 下不存在。 */
  appControl?: (action: string, input: Record<string, unknown>) => Promise<string>;
}

export interface NativeSearchConfig {
  provider: string;
  protocol: 'openai' | 'anthropic';
  baseUrl: string;
  apiKey: string;
  model: string;
}

/** 只读工具：可以并发执行，并在同一轮里复用相同结果。 */
export const READ_ONLY_TOOL_NAMES = new Set(['read_file', 'list_dir', 'glob', 'grep']);

export interface ToolResult {
  ok: boolean;
  /** 回灌给模型的内容。 */
  content: string;
  /** 只给终端用户看的提示，可选。 */
  display?: string;
  /** 结构化附加信息，例如 UI 审计结果（用于回合质量门禁）。 */
  meta?: {
    uiViolations?: Array<{
      file: string;
      line: number;
      rule: string;
      severity: 'fail' | 'warn';
      message: string;
    }>;
    uiFiles?: string[];
    /** 已完成运行时检查的页面。 */
    uiCheckFiles?: string[];
    /** 浏览器不可用，运行时检查被跳过。 */
    uiCheckSkipped?: boolean;
  };
}

export interface Tool {
  name: string;
  description: string;
  parameters: JsonSchema;
  approval: ApprovalKind;
  run(input: Record<string, any>, ctx: ToolContext): Promise<ToolResult>;
  /** 需要确认时给用户看的预览（写文件/改文件用 diff）。 */
  preview?(input: Record<string, any>, ctx: ToolContext): Promise<string | undefined>;
}

export function ok(content: string, display?: string): ToolResult {
  return { ok: true, content, display };
}

export function fail(content: string, display?: string): ToolResult {
  return { ok: false, content, display };
}

export function toolError(error: unknown): ToolResult {
  const message = error instanceof Error ? error.message : String(error);
  return fail(`错误: ${message}`);
}