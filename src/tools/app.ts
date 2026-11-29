import { fail, ok, type Tool, type ToolContext, type ToolResult } from './types.ts';

async function call(ctx: ToolContext, action: string, input: Record<string, unknown> = {}): Promise<ToolResult> {
  if (!ctx.appControl) return fail('应用控制只在 BananaGUI 中可用。');
  try {
    return ok(await ctx.appControl(action, input));
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
}

const appState: Tool = {
  name: 'app_state',
  description: '读取 BananaGUI 当前状态：会话、模型、队列、运行状态和工作区。',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  approval: 'app',
  run: (_input, ctx) => call(ctx, 'state'),
};

const appOpen: Tool = {
  name: 'app_open',
  description: '打开应用面板。tab 可选 terminal/browser/files/tasks/verify/info/settings/plugins/guide。',
  parameters: {
    type: 'object',
    properties: { tab: { type: 'string' } },
    required: ['tab'],
    additionalProperties: false,
  },
  approval: 'app',
  run: (input, ctx) => call(ctx, 'open', { tab: String(input.tab ?? '') }),
};

const appSwitchModel: Tool = {
  name: 'app_switch_model',
  description: '切换已配置的 provider / 模型。',
  parameters: {
    type: 'object',
    properties: { provider: { type: 'string' }, model: { type: 'string' } },
    required: ['provider', 'model'],
    additionalProperties: false,
  },
  approval: 'app',
  run: (input, ctx) =>
    call(ctx, 'switch_model', { provider: String(input.provider ?? ''), model: String(input.model ?? '') }),
};

const appNewSession: Tool = {
  name: 'app_new_session',
  description: '新建一个对话（当前没有回合运行时）。',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  approval: 'app',
  run: (_input, ctx) => call(ctx, 'new_session'),
};

const appEnqueueMessage: Tool = {
  name: 'app_enqueue_message',
  description: '把一条用户消息加入队列，当前回合结束后执行。需要确认。',
  parameters: {
    type: 'object',
    properties: { text: { type: 'string' } },
    required: ['text'],
    additionalProperties: false,
  },
  approval: 'control',
  run: (input, ctx) => call(ctx, 'enqueue_message', { text: String(input.text ?? '') }),
};

const appSendMessage: Tool = {
  name: 'app_send_message',
  description: '代用户发送消息。运行中会排队，空闲时立即执行。需要确认。',
  parameters: {
    type: 'object',
    properties: { text: { type: 'string' } },
    required: ['text'],
    additionalProperties: false,
  },
  approval: 'control',
  run: (input, ctx) => call(ctx, 'send_message', { text: String(input.text ?? '') }),
};

export const appTools: Tool[] = [
  appState,
  appOpen,
  appSwitchModel,
  appNewSession,
  appEnqueueMessage,
  appSendMessage,
];
