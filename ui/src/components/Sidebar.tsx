import { For, Show, createSignal } from 'solid-js';
import { Icon } from './Icon';
import type { AppState } from '../state/app';

export function Sidebar(props: { app: AppState }) {
  const { state, t } = props.app;
  const [collapsed, setCollapsed] = createSignal<Record<string, boolean>>({});

  const isCollapsed = (workspace: string) => collapsed()[workspace] === true;
  const workspaceName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

  return (
    <aside class="sidebar" aria-label={t().workspace}>
      <div class="side-head">
        <div class="brand">
          <span class="brand-mark">
            <Icon name="leaf" />
          </span>
          <span>Banana</span>
          <span class="brand-dot" />
        </div>
        <span class="spacer" />
        <button
          class="icon-btn sm"
          type="button"
          title={t().closeSidebar}
          aria-label={t().closeSidebar}
          onClick={() => props.app.setState('sidebarOpen', false)}
        >
          <Icon name="sidebar" />
        </button>
      </div>

      <div class="side-body">
        <button class="side-btn primary" type="button" onClick={() => void props.app.newSession()}>
          <Icon name="plus" />
          {t().newChat}
          <span class="kbd-hint">Ctrl N</span>
        </button>
      </div>

      <div class="side-search">
        <Icon name="search" />
        <input
          type="search"
          placeholder={t().searchSessions}
          value={state.query}
          aria-label={t().searchSessions}
          onInput={(event) => props.app.setQuery(event.currentTarget.value)}
        />
        <Show when={state.query}>
          <button class="icon-btn sm" type="button" aria-label="清除" onClick={() => props.app.setQuery('')}>
            <Icon name="close" />
          </button>
        </Show>
      </div>

      <div class="session-list">
        <button class="side-label ws-switch" type="button" title={state.info?.workspace ?? ''} onClick={() => props.app.openWorkspace()}>
          <Icon name="folder" />
          <span class="ws-current">{workspaceName(state.info?.workspace ?? '')}</span>
          <Icon name="chevron" class="chev" />
        </button>
        <For each={props.app.groups()}>
          {(group) => (
            <div class="ws-group">
              <Show when={group.workspace !== state.info?.workspace}>
                <button
                  type="button"
                  class={`ws-head${isCollapsed(group.workspace) ? ' closed' : ''}`}
                  onClick={() => setCollapsed({ ...collapsed(), [group.workspace]: !isCollapsed(group.workspace) })}
                  title={group.workspace}
                >
                  <Icon name="chevron" />
                  <Icon name="folder" />
                  <span class="ws-name">{group.label}</span>
                  <span class="ws-count">{group.items.length}</span>
                </button>
              </Show>
              <div class={`ws-body${isCollapsed(group.workspace) ? ' collapsed' : ''}`}>
                <div class="ws-clip">
                  <For each={group.items}>
                    {(item) => (
                      <div class={`session-row${state.session?.id === item.id ? ' active' : ''}`}>
                        <button class="session-main" type="button" title={item.title} onClick={() => void props.app.pick(item.id)}>
                          {item.title || '新对话'}
                        </button>
                        <span class="session-actions">
                          <button type="button" aria-label={t().rename} title={t().rename} onClick={() => void props.app.renameSession(item)}>
                            <Icon name="edit" />
                          </button>
                          <button type="button" aria-label={t().delete} title={t().delete} onClick={() => void props.app.removeSession(item)}>
                            <Icon name="trash" />
                          </button>
                        </span>
                      </div>
                    )}
                  </For>
                </div>
              </div>
            </div>
          )}
        </For>
        <Show when={!state.sessions.length && !state.booting}>
          <div class="empty-dock">还没有会话</div>
        </Show>
      </div>

      <div class="side-foot">
        <button class="side-foot-btn" type="button" onClick={() => props.app.openPlugins()}>
          <Icon name="plugin" />
          {t().plugins}
        </button>
        <button class="side-foot-btn" type="button" onClick={() => props.app.openSettings()}>
          <Icon name="settings" />
          {t().settings}
        </button>
      </div>
    </aside>
  );
}
