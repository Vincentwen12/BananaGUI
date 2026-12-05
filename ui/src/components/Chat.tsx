import { For, Index, Show, createEffect, createMemo, createSignal, onCleanup, onMount } from 'solid-js';
import { Icon } from './Icon';
import { Dots } from './ui';
import type { AppState } from '../state/app';
import type { SessionMessage } from '../lib/api';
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
};

function toolLabel(name: string, zh: boolean): string {
  const item = TOOL_LABELS[name];
  if (!item) return name;
  return zh ? item[0] : item[1];
}

function ToolList(props: { app: AppState; calls: NonNullable<SessionMessage['toolCalls']>; live: boolean }) {
  const { t } = props.app;
  const zh = () => props.app.lang() === 'zh';
  const label = (name: string) => toolLabel(name, zh());
  const failed = () => props.calls.filter((call) => call.status === 'fail').length;
  const activeIndex = () => {
    for (let i = props.calls.length - 1; i >= 0; i -= 1) {
      if (props.calls[i]?.status === 'running') return i;
    }
    return -1;
  };
  const active = () => (activeIndex() >= 0 ? props.calls[activeIndex()] : undefined);
  return (
    <details class="tools" open={Boolean(active()) || failed() > 0}>
      <summary class="tools-head">
        <span class={`tool-dot ${failed() ? 'fail' : props.live ? 'running' : 'ok'}`} />
        <Show
          when={active()}
          fallback={<span>{t().tools} · {props.calls.length}</span>}
        >
          <span class="tools-current">
            {zh() ? '正在' : 'Running '}{label(active()!.name)}
            <Show when={active()!.summary}>
              <span class="tools-current-detail"> · {active()!.summary}</span>
            </Show>
          </span>
        </Show>
        <span class="spacer" />
        <Show when={failed()}>
          <span class="tag danger">{failed()} {t().failed}</span>
        </Show>
        <Icon name="chevron" class="chev" />
      </summary>
      <div class="tool-list">
        <Index each={props.calls}>
          {(call, index) => (
            <details class="tool-item" open={call().status === 'fail' || index === activeIndex()}>
              <summary class="tool-row">
                <span class={`tool-dot ${call().status ?? 'ok'}`} />
                <span class="tool-name" title={call().name}>{label(call().name)}</span>
                <span class="tool-summary">{call().summary ?? ''}</span>
                <span class="tool-time">{call().status === 'running' ? '…' : formatDuration(call().durationMs)}</span>
              </summary>
              <Show
                when={call().output}
                fallback={<div class="tool-output">{call().status === 'running' ? t().waitingOutput : t().noOutput}</div>}
              >
                <pre class="tool-output">{call().output}</pre>
              </Show>
            </details>
          )}
        </Index>
      </div>
    </details>
  );
}

function Message(props: { app: AppState; message: SessionMessage; live: boolean; index: number }) {
  const { t } = props.app;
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
          <div class="who">
            <Icon name="leaf" />
            <span>Banana</span>
          </div>
          <Show when={props.message.reasoning}>
            <Reasoning text={props.message.reasoning!} live={props.live} zh={props.app.lang() === 'zh'} />
          </Show>
          <Show when={props.message.toolCalls?.length}>
            <ToolList app={props.app} calls={props.message.toolCalls!} live={props.live} />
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

export function ChatThread(props: { app: AppState }) {
  const { state, t } = props.app;
  let thread: HTMLDivElement | undefined;
  let inner: HTMLDivElement | undefined;
  let pinned = true;
  let frame = 0;
  const [showJump, setShowJump] = createSignal(false);

  const messages = () => props.app.visibleMessages();
  const plan = () => props.app.pendingPlan();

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

  const lastAssistant = createMemo(() => {
    const list = messages();
    for (let i = list.length - 1; i >= 0; i -= 1) {
      if (list[i]?.role === 'assistant') return list[i];
    }
    return undefined;
  });
  const zh = () => props.app.lang() === 'zh';
  const label = (name: string) => toolLabel(name, zh());
  const turnCalls = () => lastAssistant()?.toolCalls ?? [];
  const activeCall = () => {
    const calls = turnCalls();
    for (let i = calls.length - 1; i >= 0; i -= 1) {
      if (calls[i]?.status === 'running') return calls[i];
    }
    return undefined;
  };
  const lastChange = () => {
    const calls = turnCalls();
    for (let i = calls.length - 1; i >= 0; i -= 1) {
      const name = calls[i]?.name ?? '';
      if (/^(write_file|edit_file|apply_patch|shell|delete_file)$/.test(name)) return calls[i];
    }
    return undefined;
  };
  const progress = () => {
    const todos = state.session?.todos ?? [];
    if (todos.length) {
      const done = todos.filter((item) => item.status === 'done').length;
      const current = todos.find((item) => item.status === 'in_progress') ?? todos.find((item) => item.status === 'pending');
      return { done, total: todos.length, text: current?.text ?? '' };
    }
    const items = state.session?.plan?.items ?? [];
    if (items.length) {
      const done = items.filter((item) => item.status === 'done').length;
      return { done, total: items.length, text: items.find((item) => item.status !== 'done')?.text ?? '' };
    }
    return null;
  };
  const liveReason = () => {
    const text = lastAssistant()?.reasoning;
    return text ? plainSummary(summaryOf(text, true), 80) : '';
  };

  return (
    <>
      <Show when={state.running}>
        <div class="run-strip">
          <span class="run-dot" />
          <div class="run-copy">
            <div class="run-title">
              {activeCall()
                ? `${zh() ? '正在' : 'Running '}${label(activeCall()!.name)}`
                : t().thinking}
              <Show when={activeCall()?.summary}>
                <span class="run-detail"> · {activeCall()!.summary}</span>
              </Show>
            </div>
            <Show when={!activeCall() && liveReason()}>
              <div class="run-sub">{liveReason()}</div>
            </Show>
            <Show when={lastChange()}>
              <div class="run-sub">
                {t().recent}{zh() ? '：' : ': '}
                {label(lastChange()!.name)} · {lastChange()!.summary ?? ''}
              </div>
            </Show>
          </div>
          <Show when={progress()}>
            {(item) => (
              <div class="run-progress" title={item().text}>
                <span>{item().done}/{item().total}</span>
                <span class="run-progress-text">{item().text}</span>
              </div>
            )}
          </Show>
        </div>
      </Show>
      <div
        class="thread"
        ref={thread}
        onWheel={(event) => {
          if (event.deltaY < 0) release();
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
              <section class={`plan-card ${plan()!.status}`}>
                <header class="plan-head">
                  <Icon name="list" />
                  <h3>{t().plan}</h3>
                  <span class="spacer" />
                  <span class={`tag ${plan()!.status === 'approved' ? 'ok' : 'warn'}`}>
                    {plan()!.status === 'pending'
                      ? '等待批准'
                      : (() => {
                          const todos = state.session?.todos ?? [];
                          if (todos.length && todos.every((item) => item.status === 'done')) return '已完成';
                          if (todos.some((item) => item.status === 'done' || item.status === 'in_progress')) return '执行中';
                          return '已批准';
                        })()}
                  </span>
                </header>
                <Show when={plan()!.summary}>
                  <div class="plan-summary md" innerHTML={renderMarkdown(plan()!.summary!)} />
                </Show>
                <Show when={plan()!.items?.length}>
                  <ol class="plan-items">
                    <For each={plan()!.items}>
                      {(item, index) => {
                        const status = () => {
                          if (plan()!.status !== 'approved') return item.status;
                          const todos = state.session?.todos ?? [];
                          return (todos.find((todo) => todo.text === item.text) ?? todos[index()])?.status ?? item.status;
                        };
                        return (
                          <li class={`plan-item ${status()}`}>
                            <span class="plan-index">{String(index() + 1).padStart(2, '0')}</span>
                            <span class="plan-text">{item.text}</span>
                            <span class="plan-state">
                              {status() === 'done' ? '完成' : status() === 'in_progress' ? '进行中' : '待办'}
                            </span>
                          </li>
                        );
                      }}
                    </For>
                  </ol>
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
              </section>
            </Show>
          </div>
        </Show>
      </div>

      <button
        class={`jump${showJump() ? ' show' : ''}`}
        type="button"
        title="回到最新"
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
