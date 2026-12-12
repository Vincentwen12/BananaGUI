import { For, Show, createEffect, createSignal } from 'solid-js';
import { Icon } from './Icon';
import { Modal } from './ui';
import { api, type DirListing } from '../lib/api';
import { shortPath } from '../lib/format';
import type { AppState } from '../state/app';

export function WorkspacePicker(props: { app: AppState }) {
  const { state } = props.app;
  const zh = () => props.app.lang() === 'zh';
  const [listing, setListing] = createSignal<DirListing | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [manual, setManual] = createSignal('');
  const [showHidden, setShowHidden] = createSignal(false);
  let openedFor = '';

  async function load(path?: string) {
    setLoading(true);
    try {
      setListing(await api.fsDirs(path));
    } catch (error) {
      props.app.toast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setLoading(false);
    }
  }

  createEffect(() => {
    if (!state.workspaceOpen) {
      openedFor = '';
      return;
    }
    const current = state.info?.workspace ?? '';
    if (openedFor === current) return;
    openedFor = current;
    void load(current);
  });

  const choose = (path: string) => {
    if (state.workspaceBusy) return;
    void props.app.switchWorkspace(path);
  };

  return (
    <Modal
      open={state.workspaceOpen}
      wide
      title={zh() ? '切换工作区' : 'Switch workspace'}
      onClose={() => props.app.setState('workspaceOpen', false)}
    >
      <div class="ws-picker">
        <div class="ws-picker-top">
          <button
            class="btn primary"
            type="button"
            disabled={state.workspaceBusy}
            onClick={() => void props.app.switchWorkspaceNative()}
          >
            <Icon name="folder" />
            {state.workspaceBusy ? (zh() ? '正在打开…' : 'Opening…') : zh() ? '打开文件夹…' : 'Open folder…'}
          </button>
          <span class="hint">Ctrl+O</span>
        </div>

        <Show when={state.info?.recentWorkspaces?.length}>
          <div class="ws-section">
            <div class="ws-section-title">{zh() ? '最近' : 'Recent'}</div>
            <For each={state.info?.recentWorkspaces ?? []}>
              {(path) => (
                <button
                  class="ws-row"
                  type="button"
                  title={path}
                  disabled={state.workspaceBusy}
                  onClick={() => choose(path)}
                >
                  <Icon name="folder" />
                  <span class="ws-row-name">{shortPath(path, 3)}</span>
                  <span class="ws-row-path">{path}</span>
                </button>
              )}
            </For>
          </div>
        </Show>

        <div class="ws-section">
          <div class="ws-section-title">
            {zh() ? '浏览' : 'Browse'}
            <span class="spacer" />
            <label class="ws-hidden">
              <input type="checkbox" checked={showHidden()} onChange={(event) => setShowHidden(event.currentTarget.checked)} />
              {zh() ? '显示隐藏' : 'Hidden'}
            </label>
            <button class="btn sm" type="button" disabled={loading()} onClick={() => void load(listing()?.path ?? undefined)}>
              {loading() ? '…' : zh() ? '刷新' : 'Refresh'}
            </button>
          </div>
          <div class="ws-crumb" title={listing()?.path ?? ''}>
            {listing()?.path ?? (zh() ? '此电脑' : 'This PC')}
          </div>
          <div class="ws-dirs">
            <Show when={listing()?.parent !== null && listing()?.path}>
              <button class="ws-row" type="button" onClick={() => void load(listing()?.parent ?? undefined)}>
                <Icon name="chevronLeft" />
                <span class="ws-row-name">..</span>
              </button>
            </Show>
            <For
              each={(listing()?.dirs ?? []).filter(
                (dir) => showHidden() || (!dir.name.startsWith('.') && dir.name !== 'node_modules'),
              )}
            >
              {(dir) => (
                <button class="ws-row" type="button" title={dir.path} onClick={() => void load(dir.path)}>
                  <Icon name="folder" />
                  <span class="ws-row-name">{dir.name}</span>
                </button>
              )}
            </For>
          </div>
          <div class="ws-picker-foot">
            <button
              class="btn sm primary"
              type="button"
              disabled={!listing()?.path || state.workspaceBusy}
              onClick={() => listing()?.path && choose(listing()!.path!)}
            >
              {zh() ? '选择此文件夹' : 'Use this folder'}
            </button>
          </div>
        </div>

        <details class="ws-manual">
          <summary>{zh() ? '手动输入路径' : 'Type a path'}</summary>
          <div class="ws-manual-row">
            <input
              class="input"
              aria-label={zh() ? '工作区路径' : 'Workspace path'}
              value={manual()}
              placeholder={zh() ? 'D:\\project' : 'D:\\project'}
              onInput={(event) => setManual(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && manual().trim()) choose(manual().trim());
              }}
            />
            <button class="btn sm" type="button" disabled={!manual().trim()} onClick={() => choose(manual().trim())}>
              {zh() ? '切换' : 'Switch'}
            </button>
          </div>
        </details>
      </div>
    </Modal>
  );
}
