import type { Provider, UMessage } from '../providers/types.ts';

const TITLE_INSTRUCTION = [
  '根据下面的对话片段，给这段对话起一个标题。',
  '要求：',
  '- 用与用户相同的语言；中文不超过 20 个字，英文不超过 12 个单词',
  '- 直接写用户要做的事，像一件任务的名称，不要「关于/讨论/对话/帮助」这类空话',
  '- 不要引号、书名号、句号、Markdown、表情符号',
  '- 只输出标题本身，不要解释',
].join('\n');

const SYSTEM = '你在给编程对话拟标题，输出必须是一行纯文本标题。';

function flatten(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/** 只在有正文时取用，避免把工具输出、占位符当成标题依据。 */
function pick(messages: UMessage[], role: UMessage['role']): UMessage[] {
  return messages.filter((message) => message.role === role && message.content.trim().length > 0);
}

function excerpt(messages: UMessage[]): string {
  const users = pick(messages, 'user');
  const assistants = pick(messages, 'assistant');
  const lines: string[] = [];
  const first = users[0];
  if (first) lines.push(`用户：${flatten(first.content, 600)}`);
  const lastUser = users[users.length - 1];
  if (lastUser && lastUser !== first) lines.push(`用户：${flatten(lastUser.content, 400)}`);
  const lastAssistant = assistants[assistants.length - 1];
  if (lastAssistant) lines.push(`助手：${flatten(lastAssistant.content, 600)}`);
  return lines.join('\n');
}

/** 清洗模型输出：去代码块、前缀、引号、结尾标点，超长截断。 */
export function cleanGeneratedTitle(raw: string): string | null {
  let text = raw.replace(/```[\s\S]*?```/g, ' ').replace(/\r/g, '');
  text = text
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line.length > 0) ?? '';
  text = text.replace(/^[-*#>\s]+/, '');
  text = text.replace(/^(标题|题目|title)\s*[:：]\s*/i, '');
  text = text.replace(/^[“”"'‘’「」『』《》【】]+/, '').replace(/[“”"'‘’「」『』《》【】]+$/, '');
  text = text.replace(/[。．.！!？?，,；;：:\s]+$/, '');
  text = text.replace(/\s+/g, ' ').trim();
  if (!text) return null;
  const cjk = /[\u4e00-\u9fff]/.test(text);
  const limit = cjk ? 24 : 48;
  return text.length > limit ? `${text.slice(0, limit).trim()}…` : text;
}

/**
 * 用当前 provider 生成一个对话标题。
 * 任何失败都返回 null，调用方保留原来的截断标题。
 */
export async function generateTitle(options: {
  provider: Provider;
  messages: UMessage[];
  signal?: AbortSignal;
  /** 生成标题不值得等太久，默认 8 秒后放弃。 */
  timeoutMs?: number;
}): Promise<string | null> {
  const { provider, messages, timeoutMs = 4000 } = options;
  const body = excerpt(messages);
  if (!body.trim()) return null;
  const signal = options.signal ?? AbortSignal.timeout(timeoutMs);
  try {
    const result = await provider.generate({
      messages: [{ role: 'user', content: `${TITLE_INSTRUCTION}\n\n<对话片段>\n${body}\n</对话片段>` }],
      system: SYSTEM,
      tools: [],
      signal,
    });
    return cleanGeneratedTitle(result.message.content);
  } catch {
    return null;
  }
}
