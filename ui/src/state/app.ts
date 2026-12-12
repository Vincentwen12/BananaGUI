import { createMemo, createSignal } from 'solid-js';
import { createStore, produce } from 'solid-js/store';
import {
  api,
  connect,
  type Info,
  type ModelCatalog,
  type Session,
  type SessionMessage,
  type SessionSummary,
  type Socket,
  type ToolCallInfo,
  type WsEvent,
} from '../lib/api';
import { buildTimeline, groupSessions, toolSummary } from '../lib/format';
import { dictionaries, type Lang } from '../lib/i18n';
import { hasSeenGuide } from '../lib/guide';
import { readLang, readNumber, readTheme, type ThemeMode } from '../lib/prefs';

export type { ThemeMode } from '../lib/prefs';
export type DockTab = 'terminal' | 'browser' | 'files' | 'tasks' | 'verify' | 'info' | 'control';

export interface UiImage {
  id: string;
  dataUrl: string;
  name?: string;
}

export interface UiFile {
  id: string;
  name: string;
  size: number;
  text: string;
}

export interface Toast {
  id: string;
  title: string;
  kind: 'default' | 'success' | 'error' | 'warn';
}

export interface ConfirmRequest {
  title: string;
  message?: string;
  confirmLabel?: string;
  danger?: boolean;
}

export interface PromptRequest {
  title: string;
  label?: string;
  value?: string;
  placeholder?: string;
}

type DesktopBridge = {
  isDesktop?: boolean;
  platform?: string;
  selectDirectory?: () => Promise<string | null>;
  windowControl?: (action: 'minimize' | 'maximize' | 'close') => void;
};

declare global {
  interface Window {
    bananaDesktop?: DesktopBridge;
    Terminal?: new (options: Record<string, unknown>) => {
      open: (element: HTMLElement) => void;
      write: (data: string) => void;
      onData: (handler: (data: string) => void) => void;
      onResize?: (handler: (size: { cols: number; rows: number }) => void) => void;
      attachCustomKeyEventHandler?: (handler: (event: KeyboardEvent) => boolean) => void;
      hasSelection?: () => boolean;
      getSelection?: () => string;
      dispose: () => void;
      loadAddon?: (addon: unknown) => void;
      focus?: () => void;
      resize?: (cols: number, rows: number) => void;
      cols?: number;
      rows?: number;
    };
    FitAddon?: new () => { fit: () => void };
  }
}

export function createAppState() {
  const [themeMode, setThemeModeSignal] = createSignal<ThemeMode>(readTheme());
  const [lang, setLangSignal] = createSignal<Lang>(readLang());
  const [fontSize, setFontSizeSignal] = createSignal(readNumber('banana-font-size', 15));
  const [focusTick, setFocusTick] = createSignal(0);
  const [scrollTick, setScrollTick] = createSignal(0);

  const t = createMemo(() => dictionaries[lang()]);

  const [state, setState] = createStore({
    info: null as Info | null,
    models: null as ModelCatalog | null,
    modelsLoading: false,
    sessions: [] as SessionSummary[],
    session: null as Session | null,
    messages: [] as SessionMessage[],
    files: [] as UiFile[],
    queue: [] as Array<{
      id: string;
      text: string;
      images: string[];
      attachments?: Array<{ name: string; mime?: string; size?: number; kind?: string }>;
      attachmentContext?: string;
      mode: 'plan' | 'build';
      reasoning: 'fast' | 'standard' | 'deep';
    }>,
    booting: true,
    running: false,
    online: false,
    status: '',
    query: '',
    threadScrolled: false,
    draft: '',
    images: [] as UiImage[],
    collapsed: {} as Record<string, boolean>,
    approval: null as { id: string; summary?: string; kind?: string } | null,
    toasts: [] as Toast[],
    settingsOpen: false,
    workspaceOpen: false,
    workspaceBusy: false,
    pluginsOpen: false,
    paletteOpen: false,
    paletteQuery: '',
    paletteIndex: 0,
    helpOpen: false,
    guideOpen: false,
    dockOpen:
      typeof window !== 'undefined' && window.innerWidth > 1320
        ? readNumber('banana-dock', 1) === 1
        : false,
    dockTab: 'terminal' as DockTab,
    dockWidth: (() => {
      const width = readNumber('banana-dock-width', 520);
      return width <= 380 ? 520 : Math.min(width, 1000);
    })(),
    sidebarOpen: true,
    trustOpen: false,
    confirm: null as ConfirmRequest | null,
    prompt: null as PromptRequest | null,
    fileItems: [] as Array<{ name: string; path: string; type: 'dir' | 'file'; size?: number }>,
    filePreview: null as { path: string; content: string; truncated: boolean; binary: boolean; bytes: number } | null,
    fileLoading: false,
    verifying: false,
    reviewing: false,
    review: '',
    contextTokens: 0,
    commandBusy: false,
  });

  let socket: Socket | null = null;
  let confirmResolver: ((value: boolean) => void) | null = null;
  let promptResolver: ((value: string | null) => void) | null = null;
  let trustDismissedFor = '';
  let streamText = '';
  let streamReasoning = '';
  let streamTurn = '';
  let streamTimer: number | undefined;

  function flushStream() {
    if (streamTimer) {
      window.clearTimeout(streamTimer);
      streamTimer = undefined;
    }
    if (!streamTurn || (!streamText && !streamReasoning)) return;
    const text = streamText;
    const reasoning = streamReasoning;
    const turn = streamTurn;
    streamText = '';
    streamReasoning = '';
    updateAssistant(turn, (message) => ({
      ...message,
      content: `${message.content ?? ''}${text}`,
      reasoning: reasoning ? `${message.reasoning ?? ''}${reasoning}` : message.reasoning,
    }));
  }

  function queueStream(turnId: string, kind: 'text' | 'reasoning', delta: string) {
    if (!delta) return;
    setState('running', true);
    if (streamTurn && streamTurn !== turnId) flushStream();
    streamTurn = turnId;
    if (kind === 'text') streamText += delta;
    else streamReasoning += delta;
    if (streamTimer) return;
    // 后台标签页不需要 25fps 重绘，放慢节流省 CPU。
    const delay = typeof document !== 'undefined' && document.hidden ? 400 : 40;
    streamTimer = window.setTimeout(flushStream, delay);
  }

  const visibleMessages = createMemo(() => buildTimeline(state.messages));
  const groups = createMemo(() =>
    groupSessions(state.sessions, state.info?.workspace ?? '', state.query),
  );
  const pendingPlan = createMemo(() => state.session?.plan ?? null);

  function applyAppearance(mode: ThemeMode = themeMode()) {
    const dark =
      mode === 'dark' ||
      (mode === 'system' && window.matchMedia?.('(prefers-color-scheme: dark)').matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    setThemeModeSignal(mode);
    document.documentElement.style.setProperty('--text-md', `${fontSize()}px`);
    document.documentElement.style.setProperty('--text-base', `${Math.max(12, fontSize() - 1)}px`);
  }

  function setThemeMode(mode: ThemeMode) {
    try {
      localStorage.setItem('banana-theme-mode', mode);
    } catch {
      /* ignore */
    }
    applyAppearance(mode);
  }

  function toggleTheme() {
    const current = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
    setThemeMode(current === 'dark' ? 'light' : 'dark');
  }

  function setLang(next: Lang) {
    setLangSignal(next);
    try {
      localStorage.setItem('banana-lang', next);
    } catch {
      /* ignore */
    }
  }

  function setFontSize(px: number) {
    setFontSizeSignal(px);
    try {
      localStorage.setItem('banana-font-size', String(px));
    } catch {
      /* ignore */
    }
    applyAppearance();
  }

  function toast(title: string, kind: Toast['kind'] = 'default') {
    const id = crypto.randomUUID();
    setState('toasts', (list) => [...list.slice(-3), { id, title, kind }]);
    window.setTimeout(() => {
      setState('toasts', (list) => list.filter((item) => item.id !== id));
    }, kind === 'error' ? 5200 : 3200);
  }

  function dismissToast(id: string) {
    setState('toasts', (list) => list.filter((item) => item.id !== id));
  }

  function askConfirm(request: ConfirmRequest): Promise<boolean> {
    confirmResolver?.(false);
    setState('confirm', request);
    return new Promise((resolve) => {
      confirmResolver = resolve;
    });
  }

  function answerConfirm(value: boolean) {
    confirmResolver?.(value);
    confirmResolver = null;
    setState('confirm', null);
  }

  function askPrompt(request: PromptRequest): Promise<string | null> {
    promptResolver?.(null);
    setState('prompt', request);
    return new Promise((resolve) => {
      promptResolver = resolve;
    });
  }

  function answerPrompt(value: string | null) {
    promptResolver?.(value);
    promptResolver = null;
    setState('prompt', null);
  }

  function applyBootstrap(data: {
    info: Info;
    sessions: SessionSummary[];
    session: Session;
  }) {
    setState({
      info: data.info,
      sessions: data.sessions,
      session: data.session,
      messages: data.session.messages ?? [],
      queue: (data.queue ?? []).map((item) => ({
        id: item.id,
        text: item.input,
        images: item.images ?? [],
        attachments: item.attachments,
        attachmentContext: item.attachmentContext,
        mode: item.mode === 'plan' ? 'plan' : 'build',
        reasoning:
          item.reasoning === 'fast' || item.reasoning === 'deep' ? item.reasoning : 'standard',
      })),
      booting: false,
      status: t().ready,
    });
    if (data.info.trust?.status === 'pending' && data.info.trust.workspace !== trustDismissedFor) {
      setState('trustOpen', true);
    } else if (!hasSeenGuide()) {
      setState('guideOpen', true);
    }
    if (data.info.providerError) setState('status', data.info.providerError);
  }

  async function refresh() {
    try {
      const data = await api.bootstrap();
      applyBootstrap(data);
      void loadModels();
    } catch (error) {
      setState({ booting: false, status: error instanceof Error ? error.message : String(error) });
      throw error;
    }
  }

  async function loadModels(force = false) {
    if (state.modelsLoading) return;
    const fetched = state.models ? Date.parse(state.models.fetchedAt) : 0;
    if (!force && Number.isFinite(fetched) && Date.now() - fetched < 10 * 60 * 1000) return;
    setState('modelsLoading', true);
    try {
      const data = await api.models(force);
      setState('models', data);
    } catch {
      // 模型列表失败不影响聊天，保留上次结果或内置兜底
    } finally {
      setState('modelsLoading', false);
    }
  }

  async function refreshSession() {
    const id = state.session?.id;
    if (!id) return;
    try {
      const data = await api.session(id);
      setState('session', data.session);
      if (!state.running) setState('messages', data.session.messages ?? []);
    } catch {
      /* keep view */
    }
  }

  function setDraft(value: string) {
    setState('draft', value);
  }

  function focusComposer() {
    setFocusTick((n) => n + 1);
  }

  function setQuery(value: string) {
    setState('query', value);
  }

  function toggleGroup(workspace: string) {
    setState('collapsed', workspace, !state.collapsed[workspace]);
  }

  async function pick(id: string) {
    if (state.running) return;
    try {
      const data = await api.activate(id);
      setState({ session: data.session, messages: data.session.messages ?? [], paletteOpen: false, images: [], files: [] });
      clearQueue();
      if (window.innerWidth <= 840) setState('sidebarOpen', false);
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    }
  }

  async function newSession(title = '新对话') {
    if (state.running) return;
    try {
      const data = await api.create({ title });
      setState('session', data.session);
      setState('messages', []);
      setState('images', []);
      setState('files', []);
      clearQueue();
      await refresh();
      setState({ pluginsOpen: false });
      if (window.innerWidth <= 840) setState('sidebarOpen', false);
      focusComposer();
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    }
  }

  async function renameSession(item: SessionSummary) {
    const title = await askPrompt({ title: '重命名会话', label: '标题', value: item.title });
    if (!title || title === item.title) return;
    try {
      await api.rename(item.id, title);
      await refresh();
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    }
  }

  async function removeSession(item: SessionSummary) {
    const ok = await askConfirm({
      title: `删除「${item.title || '新对话'}」？`,
      message: '删除后无法恢复。',
      confirmLabel: '删除',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.remove(item.id);
      await refresh();
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    }
  }

  async function clearSession() {
    const ok = await askConfirm({ title: '清空当前对话？', message: '消息、事实和计划都会被清空。', confirmLabel: '清空', danger: true });
    if (!ok) return;
    try {
      const data = await api.clear();
      setState({ session: data.session, messages: [] });
      toast('对话已清空', 'success');
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    }
  }

  async function importSession(file: File) {
    try {
      const text = await file.text();
      const data = JSON.parse(text) as unknown;
      await api.importSession(data);
      await refresh();
      toast('会话已导入', 'success');
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    }
  }

  function exportSession(format: 'md' | 'json') {
    const id = state.session?.id;
    if (id) window.open(api.exportUrl(id, format), '_blank');
  }

  function ensureAssistant(turnId: string) {
    setState(
      'messages',
      produce((list: SessionMessage[]) => {
        const last = list[list.length - 1];
        if (last?.role === 'assistant' && (last.turnId ?? '') === (turnId ?? '')) return;
        if (last?.role === 'assistant' && !last.content && !last.reasoning && !last.toolCalls?.length) {
          last.turnId = turnId || undefined;
          return;
        }
        list.push({ role: 'assistant', content: '', turnId: turnId || undefined });
      }),
    );
  }

  function updateAssistant(turnId: string, fn: (message: SessionMessage) => SessionMessage) {
    ensureAssistant(turnId);
    setState(
      'messages',
      produce((list: SessionMessage[]) => {
        const index = list.length - 1;
        if (index >= 0) list[index] = fn(list[index]!);
      }),
    );
    setScrollTick((n) => n + 1);
  }

  function addTool(turnId: string, call: ToolCallInfo) {
    ensureAssistant(turnId);
    setState(
      'messages',
      produce((list: SessionMessage[]) => {
        const index = list.length - 1;
        const message = list[index];
        if (!message) return;
        message.toolCalls = [...(message.toolCalls ?? []), call];
      }),
    );
    setScrollTick((n) => n + 1);
  }

  function patchTool(id: string, patch: Partial<ToolCallInfo>) {
    setState(
      'messages',
      produce((list: SessionMessage[]) => {
        for (let i = list.length - 1; i >= 0; i -= 1) {
          const calls = list[i]?.toolCalls;
          if (!calls?.length) continue;
          const index = calls.findIndex((call) => call.id === id);
          if (index === -1) continue;
          calls[index] = { ...calls[index]!, ...patch };
          return;
        }
      }),
    );
    setScrollTick((n) => n + 1);
  }

  function appendToolOutput(id: string, chunk: string) {
    setState(
      'messages',
      produce((list: SessionMessage[]) => {
        for (let i = list.length - 1; i >= 0; i -= 1) {
          const calls = list[i]?.toolCalls;
          if (!calls?.length) continue;
          const call = calls.find((item) => item.id === id);
          if (!call) continue;
          call.output = `${call.output ?? ''}${chunk}`.slice(-20_000);
          return;
        }
      }),
    );
    setScrollTick((n) => n + 1);
  }

  function handleEvent(event: WsEvent) {
    const turnId = String(event.turnId ?? '');
    switch (event.type) {
      case 'ready': {
        applyBootstrap(event as unknown as { info: Info; sessions: SessionSummary[]; session: Session });
        setState('online', true);
        break;
      }
      case 'text':
        queueStream(turnId, 'text', String(event.delta ?? ''));
        break;
      case 'reasoning': {
        const delta = String(event.delta ?? '');
        queueStream(turnId, 'reasoning', delta);
        break;
      }
      case 'turn_start': {
        const input = typeof event.input === 'string' ? event.input : '';
        const images = Array.isArray(event.images)
          ? (event.images as string[]).filter((item) => typeof item === 'string')
          : [];
        const attachments = Array.isArray(event.attachments)
          ? (event.attachments as Array<{ name?: string; kind?: string }>)
          : [];
        if (input || images.length || attachments.length) {
          const last = state.messages[state.messages.length - 1];
          if (!last || last.role !== 'user' || last.content !== input) {
            setState('messages', (list) => [
              ...list,
              {
                role: 'user',
                content: input,
                images: images.length ? images : undefined,
                attachments: attachments.length ? attachments : undefined,
              },
            ]);
          }
        }
        setState({ running: true, status: '正在处理' });
        ensureAssistant(turnId);
        break;
      }
      case 'step':
        setState({ running: true, status: `第 ${String(event.step ?? '')} 步` });
        break;
      case 'tool_start': {
        const id = String(event.id ?? event.toolCallId ?? '');
        setState({ running: true, status: `调用 ${String(event.name ?? '工具')}` });
        addTool(turnId, {
          id,
          name: String(event.name ?? 'tool'),
          input: event.input,
          summary: event.summary ? String(event.summary) : undefined,
          status: 'running',
          startedAt: Date.now(),
        });
        break;
      }
      case 'tool_output':
        appendToolOutput(String(event.id ?? ''), String(event.chunk ?? ''));
        break;
      case 'tool_end': {
        const id = String(event.id ?? '');
        setState('status', `${String(event.name ?? '工具')}${event.ok === false ? ' 失败' : ' 完成'}`);
        patchTool(id, {
          status: event.ok === false ? 'fail' : 'ok',
          output: event.content ? String(event.content) : undefined,
          durationMs: typeof event.durationMs === 'number' ? event.durationMs : undefined,
          truncated: event.truncated === true,
        });
        break;
      }
      case 'notice':
        setState('status', String(event.message ?? ''));
        if (event.level === 'warn' || event.level === 'error') {
          toast(String(event.message ?? ''), event.level === 'error' ? 'error' : 'warn');
        }
        break;
      case 'retry':
        setState('status', '重试中…');
        break;
      case 'approval_request':
        setState('approval', {
          id: String(event.id ?? ''),
          summary: String(event.summary ?? ''),
          kind: String(event.kind ?? ''),
        });
        break;
      case 'approval_resolved':
        setState('approval', null);
        break;
      case 'turn_end': {
        flushStream();
        setState('running', false);
        // 断线或漏事件时避免工具卡永远转圈、永远自动展开
        setState('messages', (list) =>
          list.map((message) =>
            message.toolCalls?.some((call) => call.status === 'running')
              ? {
                  ...message,
                  toolCalls: message.toolCalls.map((call) =>
                    call.status === 'running' ? { ...call, status: 'ok' as const } : call,
                  ),
                }
              : message,
          ),
        );
        if (event.error) {
          setState('status', String(event.error));
          updateAssistant(turnId, (message) => ({
            ...message,
            content: `${message.content ?? ''}${message.content ? '\n\n' : ''}> 出错：${String(event.error)}`,
          }));
          toast(String(event.error), 'error');
        } else {
          setState('status', t().ready);
        }
        if (typeof event.contextTokens === 'number') setState('contextTokens', event.contextTokens);
        window.setTimeout(() => void refreshSession(), 150);
        break;
      }
      case 'verify_start':
        setState({ verifying: true, status: '运行验收…' });
        toast(`运行验收：${(Array.isArray(event.commands) ? event.commands : []).join('；')}`, 'warn');
        break;
      case 'verify':
        setState('verifying', false);
        if (state.session) {
          setState('session', 'verification', {
            at: String(event.at ?? new Date().toISOString()),
            results: (Array.isArray(event.results) ? event.results : []) as Array<{ command: string; ok: boolean; ms: number }>,
          });
        }
        setState({ dockOpen: true, dockTab: 'verify' });
        toast('验收完成', 'success');
        break;
      case 'undo':
        toast(`已回滚：恢复 ${Number(event.restored ?? 0)} 个，删除 ${Number(event.deleted ?? 0)} 个`, 'success');
        break;
      case 'compact':
        toast(`已压缩上下文，移除 ${Number(event.removed ?? 0)} 条消息`, 'success');
        break;
      case 'review':
        setState({ review: String(event.text ?? ''), reviewing: false, dockOpen: true, dockTab: 'info' });
        break;
      case 'session':
        if (event.session && typeof event.session === 'object') {
          const session = event.session as Session;
          setState('session', session);
          if (!state.running) setState('messages', session.messages ?? []);
        }
        break;
      case 'sessions':
        if (Array.isArray(event.sessions)) setState('sessions', event.sessions as SessionSummary[]);
        break;
      case 'ui':
        if (event.action === 'open') {
          const tab = String(event.tab ?? '');
          if (tab === 'settings') setState('settingsOpen', true);
          else if (tab === 'plugins') setState('pluginsOpen', true);
          else if (tab === 'guide') setState('guideOpen', true);
          else if (['terminal', 'browser', 'files', 'tasks', 'verify', 'info'].includes(tab)) {
            setDock(tab as DockTab);
          }
        } else if (event.action === 'refresh') {
          void refresh();
        }
        break;
      case 'todos':
        if (Array.isArray(event.todos) && state.session) {
          setState('session', 'todos', event.todos as Session['todos']);
        }
        break;
      case 'queue':
        if (Array.isArray(event.queue)) {
          setState(
            'queue',
            (event.queue as Array<Record<string, unknown>>).map((item) => ({
              id: String(item['id'] ?? ''),
              text: String(item['input'] ?? ''),
              images: Array.isArray(item['images']) ? (item['images'] as string[]) : [],
              attachments: Array.isArray(item['attachments'])
                ? (item['attachments'] as Array<{ name?: string; kind?: string }>)
                : undefined,
              attachmentContext: typeof item['attachmentContext'] === 'string' ? item['attachmentContext'] : undefined,
              mode: item['mode'] === 'plan' ? ('plan' as const) : ('build' as const),
              reasoning:
                item['reasoning'] === 'fast' || item['reasoning'] === 'deep'
                  ? (item['reasoning'] as 'fast' | 'deep')
                  : ('standard' as const),
            })),
          );
        }
        break;
      case 'info':
        if (event.info && typeof event.info === 'object') {
          const info = event.info as Info;
          setState('info', info);
          if (info.trust?.status === 'pending' && info.trust.workspace !== trustDismissedFor) {
            setState('trustOpen', true);
          }
        }
        break;
      case 'error':
        flushStream();
        setState('approval', null);
        toast(String(event.message ?? '出错'), 'error');
        break;
      default:
        break;
    }
  }

  socket = connect({
    onEvent: handleEvent,
    onStatus(online) {
      setState('online', online);
      if (online) {
        setState('status', t().ready);
      } else {
        setState('status', t().connectionLost);
      }
    },
  });

  function attachmentPayload() {
    if (!state.files.length) return { attachments: undefined, context: undefined };
    const attachments = state.files.map((file) => ({ name: file.name, size: file.size, kind: 'text' as const }));
    const context = state.files
      .map((file) => `--- 文件：${file.name} ---\n${file.text}`)
      .join('\n\n');
    return { attachments, context };
  }

  function dispatchTurn(item: {
    text: string;
    images: string[];
    attachments?: Array<{ name: string; mime?: string; size?: number; kind?: string }>;
    attachmentContext?: string;
    mode: 'plan' | 'build';
    reasoning: 'fast' | 'standard' | 'deep';
  }) {
    const ok = socket?.send({
      type: 'turn',
      input: item.text,
      images: item.images.length ? item.images : undefined,
      attachments: item.attachments?.length ? item.attachments : undefined,
      attachmentContext: item.attachmentContext,
      mode: item.mode,
      reasoning: item.reasoning,
    });
    if (!ok) {
      toast(t().connectionLost, 'error');
      return false;
    }
    setState('messages', (list) => [
      ...list,
      {
        role: 'user',
        content: item.text,
        images: item.images.length ? item.images : undefined,
        attachments: item.attachments?.length ? item.attachments : undefined,
      },
    ]);
    const current = state.session;
    if (current) {
      setState('sessions', (list) => {
        if (list.some((entry) => entry.id === current.id)) return list;
        const flat = item.text.replace(/\s+/g, ' ').trim();
        return [
          {
            id: current.id,
            title: flat.length > 42 ? `${flat.slice(0, 42)}…` : flat,
            updatedAt: new Date().toISOString(),
            createdAt: current.createdAt ?? new Date().toISOString(),
            turns: 1,
            preview: flat.slice(0, 80),
            workspace: current.workspace,
          },
          ...list,
        ];
      });
    }
    setState({ draft: '', images: [], files: [], running: true, status: '正在处理' });
    setScrollTick((n) => n + 1);
    setFocusTick((n) => n + 1);
    return true;
  }

  function enqueueTurn() {
    const value = state.draft.trim();
    if (!value && !state.images.length && !state.files.length) return;
    const images = state.images.map((image) => image.dataUrl);
    const { attachments, context } = attachmentPayload();
    const mode = state.session?.mode ?? 'build';
    const reasoning = state.session?.reasoning ?? 'standard';
    const ok = socket?.send({
      type: 'enqueue',
      input: value,
      images: images.length ? images : undefined,
      attachments,
      attachmentContext: context,
      mode,
      reasoning,
    });
    if (!ok) {
      toast(t().connectionLost, 'error');
      return;
    }
    setState('queue', (queue) => [
      ...queue,
      {
        id: `q_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        text: value,
        images,
        attachments,
        attachmentContext: context,
        mode,
        reasoning,
      },
    ]);
    setState({ draft: '', images: [], files: [], status: `已加入队列` });
    setFocusTick((n) => n + 1);
  }

  function removeQueued(id: string) {
    socket?.send({ type: 'queue_remove', id });
    setState('queue', (queue) => queue.filter((item) => item.id !== id));
  }

  function clearQueue() {
    socket?.send({ type: 'queue_clear' });
    setState('queue', []);
  }

  async function send() {
    const value = state.draft.trim();
    if (!value && !state.images.length && !state.files.length) return;
    if (value.startsWith('/') && !state.running) {
      setState('draft', '');
      await executeCommand(value);
      return;
    }
    if (state.running) {
      enqueueTurn();
      return;
    }
    const images = state.images.map((image) => image.dataUrl);
    const { attachments, context } = attachmentPayload();
    dispatchTurn({
      text: value,
      images,
      attachments,
      attachmentContext: context,
      mode: state.session?.mode ?? 'build',
      reasoning: state.session?.reasoning ?? 'standard',
    });
  }

  function stop() {
    if (!state.running) return;
    socket?.send({ type: 'abort' });
    setState('status', '正在停止…');
    toast(state.queue.length ? '已停止，队列已清空' : '已停止', 'warn');
    clearQueue();
  }

  async function setMode(mode: 'plan' | 'build') {
    try {
      const data = await api.mode(mode);
      setState('session', data.session);
      setState('status', mode === 'plan' ? 'Plan 模式：先出方案' : 'Build 模式：直接执行');
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    }
  }

  function modelChoices() {
    const catalog = state.models?.providers ?? [];
    if (catalog.length) {
      return catalog.flatMap((provider) =>
        provider.models.map((model) => ({
          provider: provider.name,
          model: model.id,
          label: `${provider.label} · ${model.label}`,
        })),
      );
    }
    return (state.info?.providers ?? [])
      .filter((item) => item.hasKey)
      .map((item) => ({ provider: item.name, model: item.model, label: `${item.name} · ${item.model}` }));
  }

  async function setModel(provider: string, model: string) {
    if (state.commandBusy) return;
    if (provider === state.info?.currentProvider && model === state.info?.model) return;
    setState('commandBusy', true);
    try {
      const data = await api.settings({ current: provider, provider: { name: provider, model } });
      setState({ info: data.info, session: data.session, status: t().ready });
      const friendly = modelChoices().find((item) => item.provider === provider && item.model === model)?.label;
      toast(`模型：${friendly ?? model}`, 'success');
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setState('commandBusy', false);
    }
  }

  async function cycleModel(direction: 1 | -1) {
    const options = modelChoices();
    if (options.length < 2) {
      toast('没有其他可用模型', 'warn');
      return;
    }
    if (state.commandBusy) return;
    const current = options.findIndex(
      (item) => item.provider === state.info?.currentProvider && item.model === state.info?.model,
    );
    const next = options[(Math.max(0, current) + direction + options.length) % options.length]!;
    if (!next) return;
    await setModel(next.provider, next.model);
  }

  function setReasoning(level: 'fast' | 'standard' | 'deep') {
    if (state.session) setState('session', 'reasoning', level);
  }

  async function approvePlan() {
    try {
      const data = await api.approvePlan();
      setState('session', data.session);
      // 按钮写的是「批准并执行」，批准后直接开始跑计划，而不是只切模式。
      dispatchTurn({
        text: t().planApprovedRun,
        images: [],
        mode: 'build',
        reasoning: data.session.reasoning ?? 'standard',
      });
      toast('计划已批准，开始执行', 'success');
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    }
  }

  async function cancelPlan() {
    try {
      const data = await api.cancelPlan();
      setState('session', data.session);
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    }
  }

  function answerApproval(allow: boolean) {
    const request = state.approval;
    if (!request) return;
    socket?.send({ type: 'approval', id: request.id, allow });
    setState('approval', null);
  }

  async function loadFiles() {
    try {
      const data = await api.tree('');
      setState('fileItems', data.items ?? []);
    } catch (error) {
      setState('fileItems', []);
      toast(error instanceof Error ? error.message : String(error), 'error');
    }
  }

  async function openFile(path: string) {
    setState({ fileLoading: true, dockOpen: true, dockTab: 'files' });
    try {
      const data = await api.file(path);
      setState('filePreview', data);
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setState('fileLoading', false);
    }
  }

  async function switchWorkspace(path?: string) {
    if (!path) {
      openWorkspace();
      return;
    }
    if (state.workspaceBusy) return;
    setState('workspaceBusy', true);
    try {
      const data = await api.workspace(path, state.session?.id);
      setState({
        session: data.session,
        info: data.info,
        messages: data.session.messages ?? [],
        workspaceOpen: false,
        filePreview: null,
      });
      toast('工作区已切换', 'success');
      // 会话列表和模型目录放后台刷新，不阻塞切换
      void refresh();
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setState('workspaceBusy', false);
    }
  }

  /** 先试桌面桥接，再试服务端原生选择器；不行就让用户用内置目录浏览。 */
  async function switchWorkspaceNative() {
    if (state.workspaceBusy) return;
    setState('workspaceBusy', true);
    try {
      const desktop = await window.bananaDesktop?.selectDirectory?.();
      if (desktop) {
        setState('workspaceBusy', false);
        await switchWorkspace(desktop);
        return;
      }
      const picked = await api.pickWorkspace();
      if (!picked.supported) {
        toast(picked.error ? `系统选择器不可用：${picked.error}` : '系统选择器不可用，请用下面的目录浏览', 'warn');
        return;
      }
      if (picked.path) {
        setState('workspaceBusy', false);
        await switchWorkspace(picked.path);
      }
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setState('workspaceBusy', false);
    }
  }

  async function trustWorkspace() {
    try {
      const data = await api.trust();
      trustDismissedFor = data.info.trust?.workspace ?? '';
      setState({ info: data.info, session: data.session, trustOpen: false });
      if (!hasSeenGuide()) setState('guideOpen', true);
      toast('已信任当前工作区', 'success');
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    }
  }

  function dismissTrust() {
    trustDismissedFor = state.info?.trust?.workspace ?? '';
    setState('trustOpen', false);
    if (!hasSeenGuide()) setState('guideOpen', true);
  }

  async function saveSettings(patch: Record<string, unknown>, message = '设置已保存') {
    try {
      const data = await api.settings(patch);
      setState({ info: data.info, session: data.session });
      void loadModels(true);
      if (message) toast(message, 'success');
      return true;
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
      return false;
    }
  }

  async function testConnection(name?: string) {
    try {
      const result = await api.testConnection(name);
      toast(result.detail || (result.ok ? '连接正常' : '连接失败'), result.ok ? 'success' : 'error');
      return result;
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
      return { ok: false, detail: String(error) };
    }
  }

  async function toggleTool(name: string, enabled: boolean) {
    try {
      const data = await api.toggleTool(name, enabled);
      // 只更新工具列表，避免整个 info 变化触发设置面板重排
      setState('info', 'tools', data.info.tools);
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    }
  }

  async function addPlugin() {
    const path = await askPrompt({
      title: '添加插件',
      label: '插件文件绝对路径（.mjs / .js / .ts）',
      placeholder: 'C:\\path\\to\\plugin.mjs',
    });
    if (!path) return;
    try {
      const data = await api.addPlugin(path.trim());
      setState('info', data.info);
      toast('插件已添加', 'success');
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    }
  }

  async function runUndo() {
    try {
      await api.undo();
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    }
  }

  async function runVerify() {
    if (state.verifying) return;
    setState('verifying', true);
    try {
      await api.verify();
    } catch (error) {
      setState('verifying', false);
      toast(error instanceof Error ? error.message : String(error), 'error');
    }
  }

  async function runCompact() {
    try {
      const result = await api.compact();
      await refreshSession();
      toast(`已压缩，移除 ${result.removed} 条消息`, 'success');
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    }
  }

  async function runReview() {
    if (state.reviewing) return;
    setState('reviewing', true);
    try {
      await api.review();
    } catch (error) {
      setState('reviewing', false);
      toast(error instanceof Error ? error.message : String(error), 'error');
    }
  }

  async function switchPhase(phase: string) {
    try {
      const data = await api.phase(phase);
      setState('session', data.session);
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    }
  }

  async function addImages(files: FileList | File[]) {
    for (const file of Array.from(files)) {
      if (!/^image\/(png|jpeg|gif|webp)$/.test(file.type)) {
        toast('只支持 png / jpg / gif / webp 图片', 'error');
        continue;
      }
      if (file.size > 4 * 1024 * 1024) {
        toast('图片超过 4MB 上限', 'error');
        continue;
      }
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('读取图片失败'));
        reader.readAsDataURL(file);
      }).catch(() => '');
      if (!dataUrl) continue;
      setState('images', (list) => [...list, { id: crypto.randomUUID(), dataUrl, name: file.name }]);
    }
  }

  async function addFiles(files: FileList | File[]) {
    for (const file of Array.from(files)) {
      if (/^image\//.test(file.type)) {
        await addImages([file]);
        continue;
      }
      if (file.size > 300 * 1024) {
        toast(`文件 ${file.name} 超过 300KB`, 'error');
        continue;
      }
      const text = await file.text().catch(() => '');
      if (!text) {
        toast(`读不了 ${file.name}`, 'error');
        continue;
      }
      if (text.includes('\u0000')) {
        toast(`${file.name} 看起来是二进制文件，暂不支持`, 'error');
        continue;
      }
      setState('files', (list) => [
        ...list,
        { id: crypto.randomUUID(), name: file.name, size: file.size, text },
      ]);
    }
  }

  function removeFile(id: string) {
    setState('files', (list) => list.filter((item) => item.id !== id));
  }

  function removeImage(id: string) {
    setState('images', (list) => list.filter((item) => item.id !== id));
  }

  function openSettings() {
    setState({ settingsOpen: true, paletteOpen: false, guideOpen: false });
  }

  function openWorkspace() {
    setState({
      workspaceOpen: true,
      settingsOpen: false,
      pluginsOpen: false,
      paletteOpen: false,
      guideOpen: false,
    });
  }

  function openGuide() {
    setState({ guideOpen: true, settingsOpen: false, pluginsOpen: false, paletteOpen: false });
  }

  function openPlugins() {
    setState({ pluginsOpen: true, paletteOpen: false, settingsOpen: false });
  }

  function setDock(tab: DockTab) {
    setState({ dockTab: tab, dockOpen: true });
    try {
      localStorage.setItem('banana-dock', '1');
    } catch {
      /* ignore */
    }
  }

  function toggleDock() {
    setState('dockOpen', (open) => {
      const next = !open;
      try {
        localStorage.setItem('banana-dock', next ? '1' : '0');
      } catch {
        /* ignore */
      }
      return next;
    });
  }

  async function executeCommand(raw: string) {
    const value = raw.trim();
    if (!value.startsWith('/')) return;
    const [token = '', ...rest] = value.slice(1).split(/\s+/);
    const args = rest.join(' ').trim();
    const known = new Set((state.info?.commands ?? []).map((item) => item.name));
    if (known.size && !known.has(token)) {
      toast(`未知命令 /${token}`, 'warn');
      return;
    }
    switch (token) {
      case 'new':
        await newSession(args || '新对话');
        break;
      case 'list':
        setState('query', '');
        setState('sidebarOpen', true);
        break;
      case 'use': {
        const needle = args.toLowerCase();
        const target =
          state.sessions.find((item) => item.id.toLowerCase().startsWith(needle)) ??
          state.sessions.find((item) => item.title.toLowerCase().includes(needle)) ??
          state.sessions[Number(args) - 1];
        if (target) await pick(target.id);
        else toast(`没有匹配「${args}」的会话`, 'warn');
        break;
      }
      case 'rename':
        if (state.session) await renameSession(state.session as unknown as SessionSummary);
        break;
      case 'delete':
        if (state.session) await removeSession(state.session as unknown as SessionSummary);
        break;
      case 'clear':
        await clearSession();
        break;
      case 'session':
      case 'history':
        setDock('info');
        break;
      case 'provider':
      case 'model':
      case 'perm':
      case 'tools':
      case 'system':
      case 'prefer':
      case 'setup':
        openSettings();
        break;
      case 'cwd':
        await switchWorkspace(args || undefined);
        break;
      case 'verify':
        await runVerify();
        break;
      case 'undo':
        await runUndo();
        break;
      case 'compact':
        await runCompact();
        break;
      case 'review':
        await runReview();
        break;
      case 'phase':
        await switchPhase(args || 'next');
        break;
      case 'save':
        toast('对话已自动保存', 'success');
        break;
      case 'image':
        toast('请用输入框左侧的图片按钮或拖入图片', 'warn');
        break;
      case 'help':
        setState('helpOpen', true);
        break;
      default:
        openSettings();
        break;
    }
  }

  function dispose() {
    socket?.close();
  }

  return {
    state,
    setState,
    themeMode,
    lang,
    t,
    fontSize,
    focusTick,
    scrollTick,
    visibleMessages,
    groups,
    pendingPlan,
    setThemeMode,
    toggleTheme,
    setLang,
    setFontSize,
    toast,
    dismissToast,
    askConfirm,
    answerConfirm,
    askPrompt,
    answerPrompt,
    refresh,
    refreshSession,
    loadModels,
    modelChoices,
    setModel,
    pick,
    newSession,
    renameSession,
    removeSession,
    clearSession,
    importSession,
    exportSession,
    setDraft,
    setQuery,
    toggleGroup,
    focusComposer,
    send,
    stop,
    enqueueTurn,
    removeQueued,
    clearQueue,
    setMode,
    setReasoning,
    cycleModel,
    approvePlan,
    cancelPlan,
    answerApproval,
    loadFiles,
    openFile,
    switchWorkspace,
    switchWorkspaceNative,
    openWorkspace,
    trustWorkspace,
    dismissTrust,
    saveSettings,
    testConnection,
    toggleTool,
    addPlugin,
    runUndo,
    runVerify,
    runCompact,
    runReview,
    switchPhase,
    addImages,
    addFiles,
    removeImage,
    removeFile,
    openSettings,
    openGuide,
    openPlugins,
    setDock,
    toggleDock,
    executeCommand,
    dispose,
    toolSummary,
  };
}

export type AppState = ReturnType<typeof createAppState>;
