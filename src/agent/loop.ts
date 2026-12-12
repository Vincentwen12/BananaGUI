import { existsSync, readFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import type { Permissions, SearchConfig } from '../config/config.ts';
import { isContextOverflowError } from '../providers/http.ts';
import type { MessageAttachment, Provider, ToolCall, UMessage, Usage } from '../providers/types.ts';
import type { NativeSearchConfig } from '../tools/types.ts';
import { READ_ONLY_TOOL_NAMES } from '../tools/types.ts';
import type { ReasoningLevel } from '../providers/reasoning.ts';
import { auditText } from '../util/ui-audit.ts';
import {
  type ApprovalKind,
  type FactItem,
  type TodoItem,
  type Tool,
  type ToolResult,
  type UnknownItem,
  permissionFor,
  runTool,
  toolMap,
  toolSchemas,
} from '../tools/index.ts';
import { formatMemory } from '../tools/memory.ts';
import { compactMessages, estimateChars, estimateTokens } from './context.ts';

export type StopReason = 'done' | 'max_steps' | 'aborted' | 'error' | 'budget' | 'quality_gate';

export interface Budget {
  /** 本轮累计 token 上限（输入 + 输出）。 */
  tokens?: number;
  /** 本轮墙钟时间上限（分钟）。 */
  minutes?: number;
}

export interface AgentDeps {
  provider: Provider;
  tools: Tool[];
  permissions: Permissions;
  system: string;
  maxSteps: number;
  maxContextChars: number;
  /** 工具的工作区根目录。 */
  toolsWorkspace: string;
  allowOutsideWorkspace: boolean;
  signal: AbortSignal;
  /** 当前会话的任务清单（todo_* 工具读写它，由调用方持久化）。 */
  todos?: TodoItem[];
  /** 已确认事实（memory_* 工具读写）。 */
  facts?: FactItem[];
  /** 未验证项（memory_* 工具读写）。 */
  unknowns?: UnknownItem[];
  /** 本轮思考强度。 */
  reasoning?: ReasoningLevel;
  /** 联网搜索配置；不传时工具退回环境变量和免费源。 */
  search?: SearchConfig;
  /** 当前 provider 的官方联网搜索能力（由调用方解析 Key 后传入）。 */
  nativeSearch?: NativeSearchConfig;
  /** GUI 应用控制回调（CLI 不提供）。 */
  appControl?: (action: string, input: Record<string, unknown>) => Promise<string>;
  /** 本轮预算；超出后在下一次模型调用前停下。 */
  budget?: Budget;
  /** UI 质量门禁：off 不检查，warn 提示，enforce 阻止交付。 */
  uiGuard?: 'off' | 'warn' | 'enforce';
  onBudget?: (info: { reason: 'tokens' | 'minutes'; used: number; limit: number }) => void;
  /** 每个工具步骤后落盘一次，用于中断恢复。 */
  onCheckpoint?: (messages: UMessage[]) => void | Promise<void>;
  onText?: (chunk: string) => void;
  onReasoning?: (chunk: string) => void;
  onToolStart?: (name: string, input: Record<string, unknown>, id?: string) => void;
  onToolEnd?: (name: string, result: ToolResult, id?: string) => void;
  onStep?: (step: number) => void;
  onCompact?: (info: { removed: number; before: number; after: number }) => void;
  onRetry?: (info: { attempt: number; reason: string; delayMs: number }) => void;
  onToolOutput?: (chunk: string, stream: 'stdout' | 'stderr', id?: string) => void;
  onNotice?: (message: string) => void;
  /** 写文件前记录备份，供 /undo 使用。 */
  recordChange?: (path: string, before: string | null) => Promise<void>;
  approve: (kind: ApprovalKind, summary: string, preview?: string) => Promise<boolean>;
}

export interface TurnResult {
  messages: UMessage[];
  steps: number;
  usage: Usage;
  stopReason: StopReason;
  error?: string;
  compacted: boolean;
}

function mergeUsage(total: Usage, next: Usage): Usage {
  return {
    inputTokens: (total.inputTokens ?? 0) + (next.inputTokens ?? 0) || undefined,
    outputTokens: (total.outputTokens ?? 0) + (next.outputTokens ?? 0) || undefined,
  };
}

const MAX_TOOL_MESSAGE_CHARS = 6000;

/**
 * 历史太短压不动、但上下文已经超限时，先把超长的工具输出截断。
 * 这是无损信息里最划算的一刀：大文件读取/命令输出通常才是占地方的元凶。
 */
export function truncateToolOutputs(messages: UMessage[], maxChars = MAX_TOOL_MESSAGE_CHARS): number {
  let trimmed = 0;
  for (const message of messages) {
    if (message.role !== 'tool') continue;
    if (message.content.length <= maxChars) continue;
    const head = Math.floor(maxChars * 0.75);
    const tail = maxChars - head;
    message.content = `${message.content.slice(0, head)}\n...[历史工具输出已截断，原长 ${message.content.length} 字符]...\n${message.content.slice(-tail)}`;
    trimmed += 1;
  }
  return trimmed;
}

/**
 * 跑完一整轮：请求 -> 工具调用 -> 回灌结果 -> 再请求，直到模型不再要工具。
 * messages 不会被原地修改，返回的是新数组，方便会话持久化。
 */
export async function runTurn(
  deps: AgentDeps,
  messages: UMessage[],
  input?: string,
  images?: string[],
  attachments?: MessageAttachment[],
  attachmentContext?: string,
): Promise<TurnResult> {
  const tools = toolMap(deps.tools);
  const schemas = toolSchemas(deps.tools);
  const convo: UMessage[] = messages.filter((message) => !message.turnError);
  if (input) {
    convo.push({
      role: 'user',
      content: input,
      ...(images?.length ? { images } : {}),
      ...(attachments?.length ? { attachments } : {}),
      ...(attachmentContext ? { attachmentContext } : {}),
    });
  }

  const usage: Usage = {};
  const todos: TodoItem[] = deps.todos ?? [];
  const facts: FactItem[] = deps.facts ?? [];
  const unknowns: UnknownItem[] = deps.unknowns ?? [];
  let steps = 0;
  let compacted = false;
  let overflowRecovered = false;
  const startedAt = Date.now();
  let budgetNotified = false;
  const uiIssues = new Map<string, NonNullable<ToolResult['meta']>['uiViolations']>();
  const uiPages = new Set<string>();
  const uiRuntimeChecked = new Set<string>();
  let uiFixAttempts = 0;
  let uiWarned = false;

  const UI_WRITE_TOOLS = new Set(['write_file', 'edit_file']);
  const UI_EXTENSIONS = new Set(['.html', '.htm', '.css', '.jsx', '.tsx', '.vue', '.svelte', '.js']);
  const strictTokens = (): boolean => existsSync(join(deps.toolsWorkspace, 'design-tokens.json'));

  /** 写完 UI 文件立刻重审，避免“审计一次、终身有效”。 */
  const auditWritten = (call: ToolCall): void => {
    if (!UI_WRITE_TOOLS.has(call.name)) return;
    const input = (call.input && typeof call.input === 'object' ? call.input : {}) as Record<string, unknown>;
    if (typeof input.path !== 'string') return;
    const file = resolve(deps.toolsWorkspace, input.path);
    if (!UI_EXTENSIONS.has(extname(file).toLowerCase()) || !existsSync(file)) return;
    uiIssues.delete(file);
    uiRuntimeChecked.delete(file);
    if (/\.html?$/i.test(file)) uiPages.add(file);
    try {
      const fails = auditText(file, readFileSync(file, 'utf8'), { strictTokens: strictTokens() }).filter(
        (item) => item.severity === 'fail',
      );
      if (fails.length) uiIssues.set(file, fails);
    } catch {
      /* 读不到就等 ui_audit 再报 */
    }
  };

  const overBudget = (): boolean => {
    const tokens = (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);
    const minutes = (Date.now() - startedAt) / 60_000;
    const tokenLimit = deps.budget?.tokens;
    const minuteLimit = deps.budget?.minutes;
    const hitTokens = typeof tokenLimit === 'number' && tokens >= tokenLimit;
    const hitMinutes = typeof minuteLimit === 'number' && minutes >= minuteLimit;
    if (!hitTokens && !hitMinutes) return false;
    if (!budgetNotified) {
      budgetNotified = true;
      deps.onBudget?.({
        reason: hitTokens ? 'tokens' : 'minutes',
        used: hitTokens ? tokens : minutes,
        limit: hitTokens ? tokenLimit! : minuteLimit!,
      });
    }
    return true;
  };

  const toolContext = {
    workspace: deps.toolsWorkspace,
    signal: deps.signal,
    approve: deps.approve,
    log: deps.onNotice ?? (() => {}),
    allowOutsideWorkspace: deps.allowOutsideWorkspace,
    permissions: deps.permissions,
    todos,
    facts,
    unknowns,
    recordChange: deps.recordChange,
    search: deps.search,
    nativeSearch: deps.nativeSearch,
    appControl: deps.appControl,
  };

  const tryCompact = async (aggressive: boolean): Promise<boolean> => {
    deps.onNotice?.(
      aggressive ? '上游报告上下文超限，正在压缩历史对话后重试…' : '上下文接近上限，正在压缩历史对话…',
    );
    const result = await compactMessages({
      provider: deps.provider,
      messages: convo,
      keepRecentChars: Math.max(
        200,
        Math.floor(deps.maxContextChars * (aggressive ? 0.25 : 0.6)),
      ),
      maxTailMessages: aggressive ? 2 : 8,
      signal: deps.signal,
    });
    if (!result) {
      const trimmed = truncateToolOutputs(convo);
      if (trimmed > 0) deps.onNotice?.(`历史太短，已截断 ${trimmed} 条超长工具输出。`);
      return trimmed > 0;
    }
    const before = estimateTokens(convo);
    convo.length = 0;
    convo.push(...result.messages);
    compacted = true;
    deps.onCompact?.({ removed: result.removed, before, after: estimateTokens(convo) });
    return true;
  };

  while (steps < deps.maxSteps) {
    if (deps.signal.aborted) return { messages: convo, steps, usage, stopReason: 'aborted', compacted };
    if (overBudget()) return { messages: convo, steps, usage, stopReason: 'budget', compacted };

    if (estimateChars(convo) > deps.maxContextChars) {
      const done = await tryCompact(false);
      if (!done) deps.onNotice?.('暂时压不动（历史太短），继续用当前上下文尝试。');
    }

    let result;
    try {
      deps.onStep?.(steps + 1);
      result = await deps.provider.generate({
        messages: convo,
        system: [deps.system, formatMemory(facts, unknowns)].filter(Boolean).join('\n\n'),
        tools: schemas,
        signal: deps.signal,
        onText: deps.onText,
        onReasoning: deps.onReasoning,
        onRetry: deps.onRetry,
        reasoning: deps.reasoning,
      });
    } catch (error) {
      if (deps.signal.aborted) return { messages: convo, steps, usage, stopReason: 'aborted', compacted };
      const message = error instanceof Error ? error.message : String(error);

      // 上下文超限：压缩后原地重试一次，不算作一步
      if (!overflowRecovered && isContextOverflowError(message)) {
        overflowRecovered = true;
        if (await tryCompact(true)) continue;
      }
      return { messages: convo, steps, usage, stopReason: 'error', error: message, compacted };
    }

    steps += 1;
    Object.assign(usage, mergeUsage(usage, result.usage));
    convo.push(result.message);

    const calls: ToolCall[] = result.message.toolCalls ?? [];
    if (calls.length === 0) {
      if (uiIssues.size && deps.uiGuard === 'warn' && !uiWarned) {
        uiWarned = true;
        deps.onNotice?.('UI 审计仍有违规，建议修复后再交付（当前是 warn 模式）。');
      }
      if (uiIssues.size && deps.uiGuard === 'enforce') {
        uiFixAttempts += 1;
        const issues = [...uiIssues.values()]
          .flat()
          .slice(0, 20)
          .map((item) => (item ? `${item.file}:${item.line} [${item.rule}] ${item.message}` : ''))
          .join('\n');
        if (uiFixAttempts > 3) {
          return {
            messages: convo,
            steps,
            usage,
            stopReason: 'quality_gate',
            error: `UI 审计未通过，已重写 ${uiFixAttempts - 1} 次：\n${issues}`,
            compacted,
          };
        }
        deps.onNotice?.(`UI 审计未通过，要求重写（第 ${uiFixAttempts} 次）。`);
        convo.push({
          role: 'user',
          content: `UI 审计未通过，不能交付。请修复以下问题，然后重新调用 ui_audit：\n${issues}`,
        });
        continue;
      }
      const unchecked = [...uiPages].filter((file) => !uiRuntimeChecked.has(file));
      if (unchecked.length && deps.uiGuard === 'enforce') {
        uiFixAttempts += 1;
        if (uiFixAttempts > 3) {
          return {
            messages: convo,
            steps,
            usage,
            stopReason: 'quality_gate',
            error: `页面没有通过运行时检查：\n${unchecked.join('\n')}`,
            compacted,
          };
        }
        deps.onNotice?.('页面还没跑运行时检查，要求先 ui_check。');
        convo.push({
          role: 'user',
          content:
            '这些页面还没有做真实渲染检查，不能交付：\n' +
            unchecked.map((file) => `- ${file}`).join('\n') +
            '\n请调用 ui_check（path 指向页面或目录），修掉溢出、对比度、控制台报错后再结束。',
        });
        continue;
      }
      return { messages: convo, steps, usage, stopReason: 'done', compacted };
    }

    // 只读工具可以并发跑，并在同一轮里复用完全相同的调用结果。
    // 写文件 / shell 仍然串行，避免顺序和副作用被打乱。
    const toolCache = new Map<string, ToolResult>();
    const recordResult = (call: ToolCall, toolResult: ToolResult): void => {
      deps.onToolEnd?.(call.name, toolResult, call.id);
      if (toolResult.meta?.uiFiles) {
        const fails = (toolResult.meta.uiViolations ?? []).filter((item) => item.severity === 'fail');
        const runtime = (rule: string): boolean =>
          /^(?:overflow-x|text-overflow|contrast|tap-target|console|network|screenshot)(?:@|$)/.test(rule);
        for (const file of toolResult.meta.uiFiles) {
          if (call.name === 'ui_audit') {
            if (fails.length) uiIssues.set(file, fails);
            else uiIssues.delete(file);
          } else if (call.name === 'ui_check') {
            const kept = (uiIssues.get(file) ?? []).filter((item) => item && !runtime(item.rule));
            const merged = [...kept, ...fails];
            if (merged.length) uiIssues.set(file, merged);
            else uiIssues.delete(file);
          } else if (fails.length) {
            uiIssues.set(file, [...(uiIssues.get(file) ?? []), ...fails]);
          }
        }
      }
      if (toolResult.meta?.uiCheckFiles) {
        for (const file of toolResult.meta.uiCheckFiles) uiRuntimeChecked.add(file);
      }
      if (toolResult.ok) auditWritten(call);
      convo.push({
        role: 'tool',
        toolCallId: call.id,
        name: call.name,
        content: toolResult.content,
        isError: !toolResult.ok,
      });
    };

    for (let index = 0; index < calls.length; ) {
      const call = calls[index]!;

      if (deps.signal.aborted) {
        // 为所有未执行的 tool_use 补上结果，避免下一轮协议校验失败
        for (const pending of calls.slice(index)) {
          convo.push({
            role: 'tool',
            toolCallId: pending.id,
            name: pending.name,
            content: '操作被用户中断。',
            isError: true,
          });
        }
        return { messages: convo, steps, usage, stopReason: 'aborted', compacted };
      }

      const input = (call.input && typeof call.input === 'object' ? call.input : {}) as Record<string, unknown>;
      const tool = tools.get(call.name);

      if (!tool) {
        const result: ToolResult = {
          ok: false,
          content: `未知工具 "${call.name}"。可用工具: ${[...tools.keys()].join(', ')}。请改用已有工具。`,
        };
        recordResult(call, result);
        index += 1;
        continue;
      }

      if (READ_ONLY_TOOL_NAMES.has(call.name)) {
        // 收集连续的只读调用一起执行；保持结果顺序与模型请求一致。
        const batch: Array<{ call: ToolCall; input: Record<string, unknown> }> = [];
        let cursor = index;
        while (
          cursor < calls.length &&
          READ_ONLY_TOOL_NAMES.has(calls[cursor]!.name) &&
          tools.has(calls[cursor]!.name)
        ) {
          const item = calls[cursor]!;
          batch.push({
            call: item,
            input: (item.input && typeof item.input === 'object' ? item.input : {}) as Record<string, unknown>,
          });
          cursor += 1;
        }
        for (const item of batch) deps.onToolStart?.(item.call.name, item.input, item.call.id);
        const results = await Promise.all(
          batch.map(async (item) => {
            const key = `${item.call.name}\u0000${JSON.stringify(item.input)}`;
            const cached = toolCache.get(key);
            if (cached) return cached;
            const itemTool = tools.get(item.call.name)!;
            const startedAt = Date.now();
            const callContext = {
              ...toolContext,
              onOutput: (chunk: string, stream: 'stdout' | 'stderr') =>
                deps.onToolOutput?.(chunk, stream, item.call.id),
            };
            const result = await runTool(
              itemTool,
              item.input,
              callContext,
              permissionFor(deps.permissions, itemTool),
            );
            item.call.durationMs = Date.now() - startedAt;
            toolCache.set(key, result);
            return result;
          }),
        );
        for (let offset = 0; offset < batch.length; offset += 1) {
          recordResult(batch[offset]!.call, results[offset]!);
        }
        await deps.onCheckpoint?.(convo);
        index = cursor;
        continue;
      }

      deps.onToolStart?.(call.name, input, call.id);
      const callContext = {
        ...toolContext,
        onOutput: (chunk: string, stream: 'stdout' | 'stderr') =>
          deps.onToolOutput?.(chunk, stream, call.id),
      };
      const startedAt = Date.now();
      const toolResult = await runTool(tool, input, callContext, permissionFor(deps.permissions, tool));
      call.durationMs = Date.now() - startedAt;
      recordResult(call, toolResult);
      await deps.onCheckpoint?.(convo);
      // 一旦发生写操作/命令，之前的只读缓存可能过期。
      toolCache.clear();
      index += 1;
    }
  }

  return { messages: convo, steps, usage, stopReason: 'max_steps', compacted };
}