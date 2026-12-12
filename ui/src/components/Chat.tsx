import { For, Index, Show, createEffect, createMemo, createSignal, onCleanup, onMount } from 'solid-js';
import type { JSX } from 'solid-js';
import { Icon } from './Icon';
import { Dots } from './ui';
import type { AppState } from '../state/app';
import type { SessionMessage, TodoItem } from '../lib/api';
import { renderMarkdown, plainSummary } from '../lib/markdown';
import { summaryOf, stripReasoningSignature } from '../lib/reasoning';
import { formatDuration } from '../lib/format';

function Reasoning(props: { text: string; live: boolean; zh: boolean }) {
  const [override, setOverride] = createSignal<boolean | null>(null);
  const open = () => override() ?? false;

  createEffect(() => {
    if (!props.live) setOverride(null);
  });

  const summary = createMemo(() => plainSummary(summaryOf(props.text, props.live), 100));

  return (
    <div class={`reason${open() ? ' open' : ''}`}>
      <button class="reason-head" type="button" onClick={() => setOverride(!open())}>
        <Icon name="chevronRight" />
        <span class="reason-title">
          {props.live ? (props.zh ? '思考过程' : 'Reasoning') : props.zh ? '已深度思考' : 'Thought'}
        </span>
        <Show when={props.live}>
          <Dots />
        </Show>
        <Show when={summary()}>
          <span class="reason-summary">{summary()}</span>
        </Show>
      </button>
      <div class="reason-body">
        <div class="reason-scroll">
          <div class="reason-inner md" innerHTML={renderMarkdown(stripReasoningSignature(props.text))} />
        </div>
      </div>
    </div>
  );
}

const TOOL_LABELS: Record<string, [string, string]> = {
  read_file: ['读取文件', 'Read file'],
  write_file: ['写入文件', 'Write file'],
  edit_file: ['修改文件', 'Edit file'],
  apply_patch: ['修改文件', 'Patch file'],
  delete_file: ['删除文件', 'Delete file'],
  list_dir: ['浏览目录', 'List folder'],
  list_files: ['浏览目录', 'List folder'],
  glob: ['查找文件', 'Find files'],
  grep: ['搜索内容', 'Search text'],
  search_files: ['搜索文件', 'Search files'],
  memory_read: ['读取记忆', 'Read memory'],
  memory_write: ['写入记忆', 'Write memory'],
  shell: ['运行命令', 'Run command'],
  web_search: ['联网搜索', 'Web search'],
  web_fetch: ['读取网页', 'Fetch page'],
  browser_navigate: ['打开网页', 'Open page'],
  browser_read: ['读取网页', 'Read page'],
  browser_click: ['点击页面', 'Click page'],
  browser_type: ['输入内容', 'Type on page'],
  browser_screenshot: ['网页截图', 'Screenshot page'],
  browser_show: ['显示浏览器', 'Show browser'],
  browser_hide: ['隐藏浏览器', 'Hide browser'],
  browser_download: ['下载文件', 'Download file'],
  browser_upload: ['上传文件', 'Upload file'],
  browser_eval: ['执行页面脚本', 'Run page script'],
  desktop_windows: ['查看窗口', 'List windows'],
  desktop_focus: ['切换窗口', 'Focus window'],
  desktop_ui: ['读取控件', 'Read controls'],
  desktop_scroll: ['滚动窗口', 'Scroll window'],
  desktop_clipboard: ['读写剪贴板', 'Clipboard'],
  desktop_click: ['点击界面', 'Click UI'],
  desktop_type: ['输入内容', 'Type text'],
  desktop_key: ['发送按键', 'Send keys'],
  desktop_screenshot: ['桌面截图', 'Screenshot desktop'],
  desktop_launch: ['启动应用', 'Launch app'],
  desktop_close: ['关闭窗口', 'Close window'],
  app_state: ['读取应用状态', 'App state'],
  app_open: ['切换面板', 'Open panel'],
  app_switch_model: ['切换模型', 'Switch model'],
  app_new_session: ['新建会话', 'New chat'],
  app_enqueue_message: ['加入队列', 'Queue message'],
  app_send_message: ['代发消息', 'Send message'],
  todo_write: ['更新任务', 'Update tasks'],
  todo_read: ['读取任务', 'Read tasks'],
  ui_audit: ['检查界面', 'Audit UI'],
  ui_check: ['渲染检查', 'Check rendered UI'],
};

function toolLabel(name: string, zh: boolean): string {
  const item = TOOL_LABELS[name];
  if (!item) return name;
  return zh ? item[0] : item[1];
}

function ToolOutput(props: { text?: string; running: boolean; waiting: string; empty: string }) {
  let el: HTMLPreElement | undefined;
  createEffect(() => {
    props.text;
    if (props.running && el) el.scrollTop = el.scrollHeight;
  });
  return <pre class="tool-output" ref={el}>{props.text ?? (props.running ? props.waiting : props.empty)}</pre>;
}

type ToolCall = NonNullable<SessionMessage['toolCalls']>[number];

const READ_TOOLS = new Set(['read_file', 'list_dir', 'glob', 'grep']);

/** 连续的只读工具合并成一组，避免一次探索刷出十几行。 */
function groupToolCalls(calls: ToolCall[]): ToolCall[][] {
  const groups: ToolCall[][] = [];
  for (const call of calls) {
    const last = groups[groups.length - 1];
    if (READ_TOOLS.has(call.name) && last && READ_TOOLS.has(last[0]!.name)) last.push(call);
    else groups.push([call]);
  }
  return groups;
}

function groupStatus(group: ToolCall[]): 'running' | 'fail' | 'ok' {
  if (group.some((call) => call.status === 'running')) return 'running';
  if (group.some((call) => call.status === 'fail')) return 'fail';
  return 'ok';
}

const manualOpen = new Map<string, boolean>();

/** 运行中的工具自动展开；用户手动点过以后就按用户的选择来，重渲染也不丢。 */
function ToolItem(props: { id: string; status: () => 'running' | 'fail' | 'ok'; summary: JSX.Element; children?: JSX.Element }) {
  let el: HTMLDetailsElement | undefined;
  createEffect(() => {
    if (!el) return;
    const auto = props.status() === 'running';
    el.open = manualOpen.get(props.id) ?? auto;
  });
  return (
    <details
      class="tool-item"
      ref={el}
      onClick={(event) => {
        const target = event.target as Element | null;
        if (!target?.closest('summary')) return;
        event.preventDefault();
        event.stopPropagation();
        if (!el) return;
        const next = !el.open;
        manualOpen.set(props.id, next);
        el.open = next;
      }}
    >
      <summary class="tool-row">{props.summary}</summary>
      {props.children}
    </details>
  );
}

function ToolList(props: { app: AppState; calls: ToolCall[] }) {
  const { t } = props.app;
  const zh = () => props.app.lang() === 'zh';
  const label = (name: string) => toolLabel(name, zh());
  const groups = createMemo(() => groupToolCalls(props.calls));
  const running = () => props.calls.some((call) => call.status === 'running');

  const [now, setNow] = createSignal(Date.now());
  createEffect(() => {
    if (!running()) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    onCleanup(() => window.clearInterval(timer));
  });

  const elapsed = (call: ToolCall): string => {
    if (call.status !== 'running') return formatDuration(call.durationMs);
    if (!call.startedAt) return '…';
    return formatDuration(now() - call.startedAt);
  };
  const groupElapsed = (group: ToolCall[]): string => {
    let ms = 0;
    for (const call of group) {
      if (call.status === 'running') ms += call.startedAt ? now() - call.startedAt : 0;
      else ms += call.durationMs ?? 0;
    }
    return formatDuration(ms);
  };

  return (
    <div class="tools">
      <For each={groups()}>
        {(group) => {
          const first = group[0]!;
          if (group.length > 1) {
            return (
              <ToolItem
                id={first.id}
                status={() => groupStatus(group)}
                summary={
                  <>
                    <span class={`tool-dot ${groupStatus(group)}`} />
                    <span class="tool-name">{zh() ? '已查看' : 'Explored'}</span>
                    <span class="tool-summary">{zh() ? `${group.length} 个文件` : `${group.length} files`}</span>
                    <span class="tool-time">{groupElapsed(group)}</span>
                    <Icon name="chevron" class="chev" />
                  </>
                }
              >
                <div class="tool-files">
                  <For each={group}>
                    {(call) => (
                      <div class="tool-file-wrap">
                        <div class="tool-file">
                          <span class={`tool-dot ${call.status ?? 'ok'}`} />
                          <span class="tool-file-detail" title={label(call.name)}>{call.summary ?? label(call.name)}</span>
                          <span class="tool-time">{elapsed(call)}</span>
                        </div>
                        <Show when={call.status === 'fail' && call.output}>
                          <pre class="tool-file-error">{call.output}</pre>
                        </Show>
                      </div>
                    )}
                  </For>
                </div>
              </ToolItem>
            );
          }
          return (
            <ToolItem
              id={first.id}
              status={() => groupStatus(group)}
              summary={
                <>
                  <span class={`tool-dot ${groupStatus(group)}`} />
                  <span class="tool-name" title={first.name}>{label(first.name)}</span>
                  <span class="tool-summary">{first.summary ?? ''}</span>
                  <span class="tool-time">{elapsed(first)}</span>
                  <Icon name="chevron" class="chev" />
                </>
              }
            >
              <ToolOutput
                text={first.output}
                running={first.status === 'running'}
                waiting={t().waitingOutput}
                empty={t().noOutput}
              />
            </ToolItem>
          );
        }}
      </For>
    </div>
  );
}

function Message(props: { app: AppState; message: SessionMessage; live: boolean; index: number }) {
  const { t } = props.app;
  const progress = () => {
    const todos = props.app.state.session?.todos ?? [];
    if (todos.length) {
      const done = todos.filter((item) => item.status === 'done').length;
      const current =
        todos.find((item) => item.status === 'in_progress') ?? todos.find((item) => item.status === 'pending');
      return { done, total: todos.length, text: current?.text ?? '' };
    }
    const items = props.app.state.session?.plan?.items ?? [];
    if (items.length) {
      const done = items.filter((item) => item.status === 'done').length;
      return { done, total: items.length, text: items.find((item) => item.status !== 'done')?.text ?? '' };
    }
    return null;
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(props.message.content ?? '');
      props.app.toast(t().copied, 'success');
    } catch {
      props.app.toast('复制失败', 'error');
    }
  };

  return (
    <Show
      when={props.message.role === 'user'}
      fallback={
        <article class="msg assistant">
          <Show when={props.live && progress()}>
            {(item) => (
              <div class="msg-progress">
                <b>{item().done}/{item().total}</b>
                <span title={item().text}>{item().text}</span>
              </div>
            )}
          </Show>
          <Show
            when={
              props.live &&
              !props.message.content &&
              !props.message.reasoning &&
              !props.message.toolCalls?.length
            }
          >
            <div class="thinking">
              {t().thinking}
              <Dots />
            </div>
          </Show>
          <Show when={props.message.reasoning}>
            <Reasoning text={props.message.reasoning!} live={props.live} zh={props.app.lang() === 'zh'} />
          </Show>
          <Show when={props.message.toolCalls?.length}>
            <ToolList app={props.app} calls={props.message.toolCalls!} />
          </Show>
          <div class="body">
            <Show when={props.message.content}>
              <div class="md" innerHTML={renderMarkdown(props.message.content)} />
            </Show>
          </div>
          <Show when={props.message.content}>
            <div class="msg-actions">
              <button class="icon-btn sm" type="button" title={t().copy} aria-label={t().copy} onClick={() => void copy()}>
                <Icon name="copy" />
              </button>
            </div>
          </Show>
        </article>
      }
    >
      <article class="msg user">
        <Show when={props.message.images?.length}>
          <div class="attachments">
            <For each={props.message.images}>
              {(src) => <img src={src} alt="" />}
            </For>
          </div>
        </Show>
        <Show when={props.message.attachments?.length}>
          <div class="msg-files">
            <For each={props.message.attachments}>
              {(file) => (
                <span class="msg-file">
                  <Icon name="file" />
                  {file.name}
                </span>
              )}
            </For>
          </div>
        </Show>
        <div class="bubble">{props.message.content}</div>
      </article>
    </Show>
  );
}

const STARTERS = [
  { key: 0, title: 'starter1', sub: 'starter1sub' },
  { key: 1, title: 'starter2', sub: 'starter2sub' },
  { key: 2, title: 'starter3', sub: 'starter3sub' },
  { key: 3, title: 'starter4', sub: 'starter4sub' },
] as const;

type PlanGroup = { phase?: string; entries: Array<{ item: TodoItem; index: number }> };

/** 计划条目按阶段聚合，保留条目原始顺序与原始序号；没有阶段时整份计划就是一组。 */
function groupByPhase(items: TodoItem[]): PlanGroup[] {
  const groups: PlanGroup[] = [];
  items.forEach((item, index) => {
    const key = item.phase ?? '';
    let group = groups.find((candidate) => (candidate.phase ?? '') === key);
    if (!group) {
      group = { phase: item.phase, entries: [] };
      groups.push(group);
    }
    group.entries.push({ item, index });
  });
  return groups;
}

export function ChatThread(props: { app: AppState }) {
  const { state, t } = props.app;
  let thread: HTMLDivElement | undefined;
  let inner: HTMLDivElement | undefined;
  let pinned = true;
  let frame = 0;
  const [showJump, setShowJump] = createSignal(false);

  const messages = () => props.app.visibleMessages();
  const plan = () => props.app.pendingPlan();
  const planGroups = createMemo(() => groupByPhase(plan()?.items ?? []));

  /** 计划卡片的整体状态文案：待批准 / 执行中 / 已完成 / 已批准。 */
  const planTag = createMemo(() => {
    const value = plan();
    if (!value) return '';
    if (value.status === 'pending') return t().planWaitingApproval;
    const todos = state.session?.todos ?? [];
    if (todos.length && todos.every((item) => item.status === 'done')) return t().planDone;
    if (todos.some((item) => item.status === 'done' || item.status === 'in_progress')) return t().planRunning;
    return t().planApproved;
  });

  const itemStateLabel = (status: string) =>
    status === 'done' ? t().planItemDone : status === 'in_progress' ? t().planItemRunning : t().planItemTodo;

  function nearBottom() {
    if (!thread) return true;
    return thread.scrollHeight - thread.scrollTop - thread.clientHeight < 48;
  }

  function toBottom(smooth = false) {
    pinned = true;
    setShowJump(false);
    if (!thread) return;
    if (smooth) {
      thread.scrollTo({ top: thread.scrollHeight, behavior: 'smooth' });
      return;
    }
    thread.scrollTop = thread.scrollHeight;
  }

  function scheduleFollow() {
    if (!pinned) return;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      if (pinned) toBottom();
    });
  }

  function release() {
    if (!pinned) return;
    pinned = false;
    setShowJump(true);
  }

  createEffect(() => {
    props.app.scrollTick();
    if (pinned) scheduleFollow();
  });

  createEffect(() => {
    state.session?.id;
    requestAnimationFrame(() => toBottom());
  });

  // 新一轮开始（含队列里的下一轮）时，即使上一轮结束后视图被撑开，也回到最新。
  createEffect(() => {
    if (state.running) requestAnimationFrame(() => toBottom());
  });

  onMount(() => {
    if (!inner) return;
    const observer = new ResizeObserver(() => {
      if (pinned) scheduleFollow();
    });
    observer.observe(inner);
    onCleanup(() => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    });
  });

  const starters = () =>
    STARTERS.map((item) => ({ title: t()[item.title], sub: t()[item.sub] }));

  return (
    <>
      <div
        class="thread"
        ref={thread}
        onWheel={(event) => {
          if (event.deltaY < 0) release();
        }}
        onPointerDown={(event) => {
          // 点开历史工具卡片时停止自动贴底，否则一展开就被拽回最新消息
          const target = event.target as Element | null;
          if (target?.closest('details, summary')) release();
        }}
        onTouchMove={() => {
          if (!nearBottom()) release();
        }}
        onKeyDown={(event) => {
          if (['PageUp', 'Home', 'ArrowUp'].includes(event.key)) release();
        }}
        onScroll={() => {
          if (nearBottom()) {
            pinned = true;
            setShowJump(false);
          } else {
            pinned = false;
            setShowJump(true);
          }
          props.app.setState('threadScrolled', (thread?.scrollTop ?? 0) > 4);
        }}
        aria-live="polite"
      >
        <Show
          when={messages().length}
          fallback={
            <Show
              when={!state.booting}
              fallback={
                <div class="thread-inner">
                  <div class="skeleton" style={{ width: '60%', height: '14px', margin: '24px auto 0' }} />
                  <div class="skeleton" style={{ width: '88%', height: '12px', margin: '14px auto 0' }} />
                  <div class="skeleton" style={{ width: '74%', height: '12px', margin: '8px auto 0' }} />
                </div>
              }
            >
              <div class="empty-state">
                <div class="empty-brand">
                  <Icon name="leaf" />
                  <span class="empty-title">{t().emptyTitle}</span>
                  <span class="empty-sub">{t().emptySub}</span>
                </div>
                <div class="starters">
                  <For each={starters()}>
                    {(item) => (
                      <button
                        class="starter"
                        type="button"
                        onClick={() => {
                          props.app.setDraft(item.title);
                          props.app.focusComposer();
                        }}
                      >
                        <strong>{item.title}</strong>
                        <span>{item.sub}</span>
                      </button>
                    )}
                  </For>
                </div>
              </div>
            </Show>
          }
        >
          <div class="thread-inner" ref={inner}>
            <Index each={messages()}>
              {(message, index) => (
                <Message
                  app={props.app}
                  message={message()}
                  index={index}
                  live={state.running && index === messages().length - 1 && message().role === 'assistant'}
                />
              )}
            </Index>
            <Show when={plan() && plan()!.status !== 'cancelled'}>
              <details class={`plan-card ${plan()!.status}`} open={plan()!.status === 'pending'}>
                <summary class="plan-head">
                  <Icon name="list" />
                  <h3>{t().plan}</h3>
                  <span class="spacer" />
                  <span class={`tag ${plan()!.status === 'approved' ? 'ok' : 'warn'}`}>{planTag()}</span>
                  <Icon name="chevron" class="chev" />
                </summary>
                <Show when={plan()!.summary}>
                  <div class="plan-summary md" innerHTML={renderMarkdown(plan()!.summary!)} />
                </Show>
                <Show when={planGroups().length}>
                  <div class="plan-body">
                    <For each={planGroups()}>
                      {(group) => (
                        <div class="plan-group">
                          <Show when={group.phase}>
                            <div class="plan-phase">{group.phase}</div>
                          </Show>
                          <ol class="plan-items">
                            <For each={group.entries}>
                              {(entry) => {
                                const status = () => {
                                  const value = plan();
                                  if (!value || value.status !== 'approved') return entry.item.status;
                                  const todos = state.session?.todos ?? [];
                                  const matched = todos.find((todo) => todo.text === entry.item.text);
                                  if (matched) return matched.status;
                                  // 条目和 todo 一一对应时才按下标兜底，避免错位显示别人的状态
                                  if (todos.length === (value.items?.length ?? 0)) return todos[entry.index]?.status ?? entry.item.status;
                                  return entry.item.status;
                                };
                                return (
                                  <li class={`plan-item ${status()}`}>
                                    <span class="plan-index">{String(entry.index + 1).padStart(2, '0')}</span>
                                    <span class="plan-text">{entry.item.text}</span>
                                    <span class="plan-state">{itemStateLabel(status())}</span>
                                  </li>
                                );
                              }}
                            </For>
                          </ol>
                        </div>
                      )}
                    </For>
                  </div>
                </Show>
                <Show when={plan()!.status === 'pending'}>
                  <div class="plan-actions">
                    <button class="btn sm" type="button" onClick={() => void props.app.cancelPlan()}>
                      {t().cancel}
                    </button>
                    <button class="btn sm primary" type="button" onClick={() => void props.app.approvePlan()}>
                      {t().approve}
                    </button>
                  </div>
                </Show>
              </details>
            </Show>
          </div>
        </Show>
      </div>

      <button
        class={`jump${showJump() ? ' show' : ''}`}
        type="button"
        title={t().jumpLatest}
        tabIndex={showJump() ? 0 : -1}
        onClick={() => toBottom(true)}
      >
        <Icon name="arrowDown" />
      </button>
    </>
  );
}

export function ApprovalBar(props: { app: AppState }) {
  const { state, t } = props.app;
  return (
    <Show when={state.approval}>
      {(request) => (
        <div class="approval" role="alert">
          <Icon name="shield" />
          <span class="grow" title={request().summary}>
            {t().approvalNeed}：{request().summary || request().id}
          </span>
          <button class="btn sm" type="button" onClick={() => props.app.answerApproval(false)}>
            {t().deny}
          </button>
          <button class="btn sm primary" type="button" onClick={() => props.app.answerApproval(true)}>
            {t().alwaysAllow}
          </button>
        </div>
      )}
    </Show>
  );
}
