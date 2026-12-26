import {useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore} from 'react';
import {useSearchParams} from 'react-router-dom';
import {
  ArrowLeft,
  ArrowsClockwise,
  CaretRight,
  Desktop,
  DownloadSimple,
  Globe,
  PlugsConnected,
  Plus,
  ShieldCheck,
  Terminal,
  Trash,
  WarningCircle,
} from '@phosphor-icons/react';
import {
  parseMcpServersPaste,
  type HostDiscoveredMcpServer,
  type McpServerConfig,
  type McpServerInput,
  type McpTransport,
} from '../bot-desktop-bridge';
import {
  VELA_CORE_PROPOSE_TOOLS,
  VELA_CORE_READ_TOOLS,
  VELA_CORE_SERVER_NAME,
  VELA_CORE_WRITE_TOOLS,
} from '../bot-tools';
import {botDesktopClient} from '../shared/bot-desktop-client';
import {SettingsBand, SettingsHeader} from '../shared/SettingsFrame';
import {Modal} from '../shared/ui';

function serverPreview(server: Pick<McpServerConfig | HostDiscoveredMcpServer | McpServerInput, 'transport' | 'command' | 'args' | 'url'>): string {
  if (server.transport === 'http') return server.url || '—';
  const parts = [server.command || '', ...(server.args || [])].filter(Boolean);
  return parts.join(' ') || '—';
}

function parseKeyValueLines(raw: string, separator: '=' | ':'): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const idx = trimmed.indexOf(separator);
    if (idx <= 0) continue;
    const key = trimmed.slice(0, idx).trim();
    const val = trimmed.slice(idx + 1).trim();
    if (key) out[key] = val;
  }
  return out;
}

export function McpServersSettings() {
  const [searchParams, setSearchParams] = useSearchParams();
  const isMcpSection = searchParams.get('section') === 'ai-mcp';
  const selectedId = searchParams.get('server');

  const desktopState = useSyncExternalStore(
    botDesktopClient.subscribe,
    botDesktopClient.getSnapshot,
  );
  const mcp = desktopState.mcpServers;
  const desktopAvailable = desktopState.bridgePresent && desktopState.mcpSupported;
  const mcpBusy = desktopState.busyAction === 'mcp';

  const backBtnRef = useRef<HTMLButtonElement | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [addTab, setAddTab] = useState<'paste' | 'manual'>('paste');
  const [pasteText, setPasteText] = useState('');
  const [selectedPasteIndices, setSelectedPasteIndices] = useState<Set<number>>(() => new Set());
  const [manualName, setManualName] = useState('');
  const [manualTransport, setManualTransport] = useState<McpTransport>('stdio');
  const [manualCommand, setManualCommand] = useState('');
  const [manualArgs, setManualArgs] = useState('');
  const [manualEnv, setManualEnv] = useState('');
  const [manualUrl, setManualUrl] = useState('');
  const [manualHeaders, setManualHeaders] = useState('');
  const [modalError, setModalError] = useState('');

  // Detail edit state
  const selected = useMemo(
    () => (selectedId ? mcp.servers.find(s => s.id === selectedId) ?? null : null),
    [mcp.servers, selectedId],
  );
  const [editName, setEditName] = useState('');
  const [editTransport, setEditTransport] = useState<McpTransport>('stdio');
  const [editCommand, setEditCommand] = useState('');
  const [editArgs, setEditArgs] = useState('');
  const [editEnv, setEditEnv] = useState('');
  const [editUrl, setEditUrl] = useState('');
  const [editHeaders, setEditHeaders] = useState('');
  const [editEnabled, setEditEnabled] = useState(true);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [detailError, setDetailError] = useState('');

  useEffect(() => {
    if (desktopState.bridgePresent) {
      void botDesktopClient.listMcpServers();
    }
  }, [desktopState.bridgePresent]);

  useEffect(() => {
    if (!selected) return;
    setEditName(selected.name);
    setEditTransport(selected.transport);
    setEditCommand(selected.command ?? '');
    setEditArgs((selected.args ?? []).join('\n'));
    setEditEnv('');
    setEditUrl(selected.url ?? '');
    setEditHeaders('');
    setEditEnabled(selected.enabled);
    setConfirmDelete(false);
    setDetailError('');
  }, [selected?.id, selected?.updatedAt]);

  const parsedPaste = useMemo(() => parseMcpServersPaste(pasteText), [pasteText]);
  useEffect(() => {
    setSelectedPasteIndices(new Set(parsedPaste.map((_, idx) => idx)));
  }, [pasteText, parsedPaste.length]);

  const goBack = useCallback(() => {
    setSearchParams({section: 'ai-mcp'});
  }, [setSearchParams]);

  useEffect(() => {
    if (!selected || !isMcpSection) return;
    backBtnRef.current?.focus({preventScroll: true});
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('[aria-modal="true"]')) {
        event.preventDefault();
        goBack();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selected, isMcpSection, goBack]);

  const openAddModal = () => {
    setAddTab('paste');
    setPasteText('');
    setManualName('');
    setManualTransport('stdio');
    setManualCommand('');
    setManualArgs('');
    setManualEnv('');
    setManualUrl('');
    setManualHeaders('');
    setModalError('');
    setAddOpen(true);
  };

  const handleSavePaste = async () => {
    const chosen = parsedPaste.filter((_, idx) => selectedPasteIndices.has(idx));
    if (chosen.length === 0) {
      setModalError('请粘贴有效的 MCP 地址、启动命令或 JSON 配置。');
      return;
    }
    setModalError('');
    for (const item of chosen) {
      const next = await botDesktopClient.saveMcpServer({...item, enabled: true});
      if (next.error) {
        setModalError(next.error);
        return;
      }
    }
    setAddOpen(false);
  };

  const handleSaveManual = async () => {
    const name = manualName.trim();
    if (!name) {
      setModalError('请填写服务器名称。');
      return;
    }
    const input: McpServerInput = manualTransport === 'http'
      ? {
          name,
          transport: 'http',
          url: manualUrl.trim(),
          headers: parseKeyValueLines(manualHeaders, ':'),
          enabled: true,
        }
      : {
          name,
          transport: 'stdio',
          command: manualCommand.trim(),
          args: manualArgs.split(/\r?\n/).map(s => s.trim()).filter(Boolean),
          env: parseKeyValueLines(manualEnv, '='),
          enabled: true,
        };
    if (input.transport === 'http' && !/^https?:\/\//i.test(input.url || '')) {
      setModalError('请填写 http:// 或 https:// 开头的服务器地址。');
      return;
    }
    if (input.transport === 'stdio' && !input.command) {
      setModalError('请填写启动命令。');
      return;
    }
    setModalError('');
    const next = await botDesktopClient.saveMcpServer(input);
    if (next.error) {
      setModalError(next.error);
      return;
    }
    setAddOpen(false);
  };

  const handleSaveDetail = async () => {
    if (!selected) return;
    const name = editName.trim();
    if (!name) {
      setDetailError('请填写服务器名称。');
      return;
    }
    const envObj = parseKeyValueLines(editEnv, '=');
    const headerObj = parseKeyValueLines(editHeaders, ':');
    const input: McpServerInput = editTransport === 'http'
      ? {
          id: selected.id,
          name,
          transport: 'http',
          url: editUrl.trim(),
          ...(Object.keys(headerObj).length > 0 ? {headers: headerObj} : {}),
          enabled: editEnabled,
          sourceAgent: selected.sourceAgent,
        }
      : {
          id: selected.id,
          name,
          transport: 'stdio',
          command: editCommand.trim(),
          args: editArgs.split(/\r?\n/).map(s => s.trim()).filter(Boolean),
          ...(Object.keys(envObj).length > 0 ? {env: envObj} : {}),
          enabled: editEnabled,
          sourceAgent: selected.sourceAgent,
        };
    if (input.transport === 'http' && !/^https?:\/\//i.test(input.url || '')) {
      setDetailError('请填写有效的 HTTP/HTTPS 地址。');
      return;
    }
    if (input.transport === 'stdio' && !input.command) {
      setDetailError('请填写启动命令。');
      return;
    }
    setDetailError('');
    const next = await botDesktopClient.saveMcpServer(input);
    if (next.error) {
      setDetailError(next.error);
      return;
    }
    goBack();
  };

  const handleDeleteDetail = async () => {
    if (!selected) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    await botDesktopClient.deleteMcpServer(selected.id);
    goBack();
  };

  if (selected && desktopAvailable) {
    return (
      <section className="panel bot-settings-panel bot-mcp-detail">
        <header className="bot-subpage-head">
          <button ref={backBtnRef} type="button" className="bot-back-btn" onClick={goBack}>
            <ArrowLeft size={14} aria-hidden="true"/>
            <span>返回 MCP 服务器</span>
          </button>

          <div className="bot-subpage-identity">
            <span className="bot-row-icon is-lg" aria-hidden="true">
              {selected.transport === 'http' ? <Globe size={18}/> : <Terminal size={18}/>}
            </span>
            <div className="bot-subpage-titles">
              <div className="bot-subpage-title-row">
                <h2>{selected.name}</h2>
                <span className={`st-status-pill ${editEnabled ? 'is-ok' : 'is-muted'}`}>
                  {editEnabled ? '已启用' : '已停用'}
                </span>
              </div>
              <code className="bot-mono bot-subpage-uri">{serverPreview(selected)}</code>
            </div>
          </div>
        </header>

        <SettingsBand title="服务器配置">
          <div className="bot-api-form">
            <div className="form-grid two">
              <label className="form-field">
                <span>名称</span>
                <input
                  type="text"
                  value={editName}
                  disabled={mcpBusy}
                  onChange={e => setEditName(e.target.value)}
                />
              </label>

              <label className="form-field">
                <span>连接方式</span>
                <div className="bot-segmented" role="radiogroup" aria-label="连接方式">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={editTransport === 'stdio'}
                    className={`bot-seg-btn${editTransport === 'stdio' ? ' is-active' : ''}`}
                    onClick={() => setEditTransport('stdio')}
                  >
                    命令 (stdio)
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={editTransport === 'http'}
                    className={`bot-seg-btn${editTransport === 'http' ? ' is-active' : ''}`}
                    onClick={() => setEditTransport('http')}
                  >
                    地址 (HTTP)
                  </button>
                </div>
              </label>
            </div>

            {editTransport === 'stdio' ? (
              <>
                <label className="form-field">
                  <span>启动命令</span>
                  <input
                    type="text"
                    spellCheck={false}
                    value={editCommand}
                    disabled={mcpBusy}
                    onChange={e => setEditCommand(e.target.value)}
                    placeholder="npx"
                  />
                </label>
                <label className="form-field">
                  <span>启动参数（每行一项）</span>
                  <textarea
                    rows={3}
                    spellCheck={false}
                    value={editArgs}
                    disabled={mcpBusy}
                    onChange={e => setEditArgs(e.target.value)}
                    placeholder="-y&#10;@modelcontextprotocol/server-filesystem"
                  />
                </label>
                <label className="form-field">
                  <span>环境变量（KEY=VALUE，每行一条；留空保留已存项）</span>
                  {selected.envKeys.length > 0 && (
                    <div className="bot-inline-meta">
                      {selected.envKeys.map(k => (
                        <span key={k} className="bot-meta-chip bot-mono">{k}</span>
                      ))}
                    </div>
                  )}
                  <textarea
                    rows={2}
                    spellCheck={false}
                    value={editEnv}
                    disabled={mcpBusy}
                    onChange={e => setEditEnv(e.target.value)}
                    placeholder="API_KEY=..."
                  />
                </label>
              </>
            ) : (
              <>
                <label className="form-field">
                  <span>服务器地址 (URL)</span>
                  <input
                    type="url"
                    spellCheck={false}
                    value={editUrl}
                    disabled={mcpBusy}
                    onChange={e => setEditUrl(e.target.value)}
                    placeholder="https://mcp.example.com/sse"
                  />
                </label>
                <label className="form-field">
                  <span>请求头（Header: Value，每行一条；留空保留已存项）</span>
                  {selected.headerKeys.length > 0 && (
                    <div className="bot-inline-meta">
                      {selected.headerKeys.map(k => (
                        <span key={k} className="bot-meta-chip bot-mono">{k}</span>
                      ))}
                    </div>
                  )}
                  <textarea
                    rows={2}
                    spellCheck={false}
                    value={editHeaders}
                    disabled={mcpBusy}
                    onChange={e => setEditHeaders(e.target.value)}
                    placeholder="Authorization: Bearer ..."
                  />
                </label>
              </>
            )}

            <label className="bot-check-row">
              <input
                type="checkbox"
                checked={editEnabled}
                onChange={e => setEditEnabled(e.target.checked)}
              />
              <span>启用该 MCP 服务器（可在各个 Bot 的设置中勾选授权）</span>
            </label>

            {detailError && (
              <p className="bot-inline-alert is-danger" role="alert">
                <WarningCircle size={15} aria-hidden="true"/>
                <span>{detailError}</span>
              </p>
            )}

            <div className="row-actions bot-detail-footer">
              <button
                type="button"
                className="btn primary"
                disabled={mcpBusy}
                onClick={() => void handleSaveDetail()}
              >
                保存修改
              </button>
              <button
                type="button"
                className={`btn quiet${confirmDelete ? ' is-danger-text' : ''}`}
                disabled={mcpBusy}
                onClick={() => void handleDeleteDetail()}
              >
                <Trash size={14} aria-hidden="true"/>
                <span>{confirmDelete ? '确认删除服务器' : '删除服务器'}</span>
              </button>
              {confirmDelete && (
                <button type="button" className="btn quiet" onClick={() => setConfirmDelete(false)}>
                  取消
                </button>
              )}
            </div>
          </div>
        </SettingsBand>
      </section>
    );
  }

  return (
    <section className="panel bot-settings-panel bot-mcp-list">
      <SettingsHeader
        title="MCP 服务器"
        help="接入外部 MCP 工具，或一键导入本机其他 AI 工具中已有的 MCP 配置。"
      />

      {!desktopState.bridgePresent ? (
        <SettingsBand title="运行环境">
          <div className="bot-inset-group">
            <div className="bot-inset-row">
              <div className="bot-row-lead">
                <span className="bot-row-icon" aria-hidden="true">
                  <Desktop size={16}/>
                </span>
                <div className="bot-row-copy">
                  <strong className="bot-row-title">仅电脑桌面端可用</strong>
                  <span className="bot-row-desc">
                    MCP 服务器运行在你的电脑本机，请在桌面客户端中添加或导入。
                  </span>
                </div>
              </div>
              <span className="st-status-pill is-muted">浏览器模式</span>
            </div>
          </div>
        </SettingsBand>
      ) : !desktopAvailable ? (
        <SettingsBand title="运行环境">
          <div className="bot-inset-group">
            <div className="bot-inset-row">
              <div className="bot-row-copy">
                <strong className="bot-row-title">桌面端版本较旧</strong>
                <span className="bot-row-desc">请更新电脑桌面端后使用 MCP 服务器管理。</span>
              </div>
              <span className="st-status-pill is-warn">需更新</span>
            </div>
          </div>
        </SettingsBand>
      ) : (
        <>
          <SettingsBand
            title="内置外贸中台（vela-core）"
            help="覆盖 10 个内部业务模块的统一中台通道，支持直接编辑写入与提案审批两种模式，可与本机外部 MCP、内置浏览器同时启用。"
          >
            <div className="bot-inset-group">
              <div className="bot-inset-row">
                <div className="bot-row-lead">
                  <span className="bot-row-icon" aria-hidden="true">
                    <ShieldCheck size={15}/>
                  </span>
                  <div className="bot-row-copy">
                    <div className="bot-row-title-line">
                      <strong className="bot-row-title bot-mono">{VELA_CORE_SERVER_NAME}</strong>
                      <span className="st-status-pill is-ok">内置就绪</span>
                      <span className="bot-meta-chip bot-tabular">
                        {VELA_CORE_READ_TOOLS.length} 项查询 · {VELA_CORE_WRITE_TOOLS.length} 项直接写入 · {VELA_CORE_PROPOSE_TOOLS.length} 项提案
                      </span>
                    </div>
                    <span className="bot-row-desc">
                      已默认面向所有 Bot 开放概览、CRM、订单、产品、术语、公司、模板、知识库、聊天与设置 10 个内部业务模块，可在 Bot 的「设置 → 工作区能力」或「设置 → 工具」查看访问状态。
                    </span>
                    <div className="bot-inline-meta">
                      <span className="bot-meta-chip">原生 MCP：Codex / Claude CLI / Antigravity / WorkBuddy CLI / Kimi CLI</span>
                      <span className="bot-meta-chip">API 工具循环：DeepSeek / GLM / Kimi API / Claude API</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </SettingsBand>

          <SettingsBand title="已接入的服务器">
            <div className="bot-band-toolbar">
              <span className="bot-row-desc">
                共 {mcp.servers.length} 个服务器，可在 Bot 设置中按需启用。
              </span>
              <div className="bot-inline-actions">
                <button
                  type="button"
                  className="btn quiet"
                  disabled={mcpBusy}
                  onClick={() => void botDesktopClient.scanHostMcpServers()}
                >
                  <ArrowsClockwise size={14} aria-hidden="true"/>
                  <span>刷新扫描</span>
                </button>
                <button
                  type="button"
                  className="btn primary"
                  disabled={mcpBusy}
                  onClick={openAddModal}
                >
                  <Plus size={14} aria-hidden="true"/>
                  <span>添加服务器</span>
                </button>
              </div>
            </div>

            {mcp.servers.length === 0 ? (
              <div className="bot-inset-group">
                <div className="bot-inset-row">
                  <div className="bot-row-copy">
                    <strong className="bot-row-title">还没有接入 MCP 服务器</strong>
                    <span className="bot-row-desc">
                      点击「添加服务器」粘贴配置，或直接从下方导入本机已有工具中的 MCP。
                    </span>
                  </div>
                </div>
              </div>
            ) : (
              <div className="bot-inset-group">
                {mcp.servers.map(server => (
                  <div key={server.id} className="bot-inset-row">
                    <button
                      type="button"
                      className="bot-mcp-row-trigger"
                      onClick={() => setSearchParams({section: 'ai-mcp', server: server.id})}
                    >
                      <span className="bot-row-icon" aria-hidden="true">
                        {server.transport === 'http' ? <Globe size={15}/> : <Terminal size={15}/>}
                      </span>
                      <div className="bot-row-copy">
                        <div className="bot-row-title-line">
                          <strong className="bot-row-title">{server.name}</strong>
                          <span className="bot-meta-chip">{server.transport === 'http' ? 'HTTP' : '命令'}</span>
                          {server.sourceAgent && (
                            <span className="bot-meta-chip">来自 {server.sourceAgent}</span>
                          )}
                        </div>
                        <span className="bot-row-desc bot-mono">{serverPreview(server)}</span>
                      </div>
                    </button>

                    <div className="bot-row-control">
                      <label className="bot-switch" title={server.enabled ? '已启用' : '已停用'}>
                        <input
                          type="checkbox"
                          checked={server.enabled}
                          aria-label={`启用 ${server.name}`}
                          onChange={e => void botDesktopClient.toggleMcpServer(server.id, e.target.checked)}
                        />
                        <span className="bot-switch-track" aria-hidden="true"/>
                      </label>
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label={`编辑 ${server.name}`}
                        onClick={() => setSearchParams({section: 'ai-mcp', server: server.id})}
                      >
                        <CaretRight size={14} aria-hidden="true"/>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </SettingsBand>

          <SettingsBand
            title="本机其他工具中已有的 MCP"
            help="自动扫描 Codex、Claude Code、Antigravity、WorkBuddy、Kimi、Cursor 等本机配置；导入仅复制到当前应用，不改动原文件。"
          >
            {mcp.discovered.length === 0 ? (
              <div className="bot-inset-group">
                <div className="bot-inset-row">
                  <div className="bot-row-copy">
                    <strong className="bot-row-title">暂未发现可导入的本机 MCP</strong>
                    <span className="bot-row-desc">
                      在本机 Codex、Claude Code、Antigravity、WorkBuddy 或 Kimi 配置 MCP 后，点击「刷新扫描」即可发现。
                    </span>
                  </div>
                </div>
              </div>
            ) : (
              <div className="bot-inset-group">
                {mcp.discovered.map(item => (
                  <div key={item.name} className="bot-inset-row">
                    <div className="bot-row-lead">
                      <span className="bot-row-icon" aria-hidden="true">
                        <PlugsConnected size={15}/>
                      </span>
                      <div className="bot-row-copy">
                        <div className="bot-row-title-line">
                          <strong className="bot-row-title">{item.name}</strong>
                          <span className="bot-meta-chip">{item.transport === 'http' ? 'HTTP' : '命令'}</span>
                          {item.agents.map(agent => (
                            <span key={agent} className="bot-meta-chip">{agent}</span>
                          ))}
                        </div>
                        <span className="bot-row-desc bot-mono">{serverPreview(item)}</span>
                      </div>
                    </div>

                    <div className="bot-row-control">
                      {item.alreadyImported ? (
                        <span className="st-status-pill is-ok">已导入</span>
                      ) : (
                        <button
                          type="button"
                          className="btn"
                          disabled={mcpBusy}
                          onClick={() => void botDesktopClient.importHostMcpServer(item.name)}
                        >
                          <DownloadSimple size={14} aria-hidden="true"/>
                          <span>导入</span>
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {mcp.error && (
              <p className="bot-inline-alert is-danger" role="alert">
                <WarningCircle size={15} aria-hidden="true"/>
                <span>{mcp.error}</span>
              </p>
            )}
          </SettingsBand>
        </>
      )}

      {addOpen && (
        <Modal title="添加 MCP 服务器" onClose={() => setAddOpen(false)} wide>
          <div className="bot-modal-tabs">
            <div className="bot-segmented" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={addTab === 'paste'}
                className={`bot-seg-btn${addTab === 'paste' ? ' is-active' : ''}`}
                onClick={() => {
                  setAddTab('paste');
                  setModalError('');
                }}
              >
                智能粘贴
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={addTab === 'manual'}
                className={`bot-seg-btn${addTab === 'manual' ? ' is-active' : ''}`}
                onClick={() => {
                  setAddTab('manual');
                  setModalError('');
                }}
              >
                手动填写
              </button>
            </div>
          </div>

          {addTab === 'paste' ? (
            <div className="bot-api-form">
              <label className="form-field">
                <span>粘贴配置、地址或命令</span>
                <textarea
                  rows={5}
                  spellCheck={false}
                  value={pasteText}
                  onChange={e => {
                    setPasteText(e.target.value);
                    setModalError('');
                  }}
                  placeholder={'支持粘贴：\n1. MCP 地址：https://mcp.example.com/sse\n2. 启动命令：npx -y @modelcontextprotocol/server-filesystem C:\\docs\n3. JSON 配置：{ "mcpServers": { ... } }\n4. 命令行：codex mcp add ... / claude mcp add ...'}
                />
              </label>

              {parsedPaste.length > 0 && (
                <div className="bot-paste-preview">
                  <span className="bot-row-desc">识别到 {parsedPaste.length} 个服务器：</span>
                  <div className="bot-inset-group">
                    {parsedPaste.map((item, idx) => (
                      <label key={`${item.name}-${idx}`} className="bot-inset-row bot-check-row-item">
                        <input
                          type="checkbox"
                          checked={selectedPasteIndices.has(idx)}
                          onChange={e => {
                            setSelectedPasteIndices(prev => {
                              const next = new Set(prev);
                              if (e.target.checked) next.add(idx);
                              else next.delete(idx);
                              return next;
                            });
                          }}
                        />
                        <div className="bot-row-copy">
                          <div className="bot-row-title-line">
                            <strong className="bot-row-title">{item.name}</strong>
                            <span className="bot-meta-chip">{item.transport === 'http' ? 'HTTP' : '命令'}</span>
                          </div>
                          <span className="bot-row-desc bot-mono">{serverPreview(item)}</span>
                        </div>
                      </label>
                    ))}
                  </div>
                </div>
              )}

              {modalError && (
                <p className="bot-inline-alert is-danger" role="alert">
                  <WarningCircle size={15} aria-hidden="true"/>
                  <span>{modalError}</span>
                </p>
              )}

              <div className="modal-actions">
                <button type="button" className="btn" onClick={() => setAddOpen(false)}>取消</button>
                <button
                  type="button"
                  className="btn primary"
                  disabled={mcpBusy || selectedPasteIndices.size === 0}
                  onClick={() => void handleSavePaste()}
                >
                  {selectedPasteIndices.size > 0 ? `添加所选 (${selectedPasteIndices.size})` : '添加服务器'}
                </button>
              </div>
            </div>
          ) : (
            <div className="bot-api-form">
              <div className="form-grid two">
                <label className="form-field">
                  <span>服务器名称</span>
                  <input
                    type="text"
                    value={manualName}
                    onChange={e => setManualName(e.target.value)}
                    placeholder="例如 gmail / context7"
                  />
                </label>

                <label className="form-field">
                  <span>连接方式</span>
                  <div className="bot-segmented" role="radiogroup" aria-label="连接方式">
                    <button
                      type="button"
                      role="radio"
                      aria-checked={manualTransport === 'stdio'}
                      className={`bot-seg-btn${manualTransport === 'stdio' ? ' is-active' : ''}`}
                      onClick={() => setManualTransport('stdio')}
                    >
                      命令 (stdio)
                    </button>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={manualTransport === 'http'}
                      className={`bot-seg-btn${manualTransport === 'http' ? ' is-active' : ''}`}
                      onClick={() => setManualTransport('http')}
                    >
                      地址 (HTTP)
                    </button>
                  </div>
                </label>
              </div>

              {manualTransport === 'stdio' ? (
                <>
                  <label className="form-field">
                    <span>启动命令</span>
                    <input
                      type="text"
                      spellCheck={false}
                      value={manualCommand}
                      onChange={e => setManualCommand(e.target.value)}
                      placeholder="npx"
                    />
                  </label>
                  <label className="form-field">
                    <span>启动参数（每行一项）</span>
                    <textarea
                      rows={3}
                      spellCheck={false}
                      value={manualArgs}
                      onChange={e => setManualArgs(e.target.value)}
                      placeholder="-y&#10;@upstash/context7-mcp"
                    />
                  </label>
                  <label className="form-field">
                    <span>环境变量（可选，每行 KEY=VALUE）</span>
                    <textarea
                      rows={2}
                      spellCheck={false}
                      value={manualEnv}
                      onChange={e => setManualEnv(e.target.value)}
                      placeholder="API_KEY=..."
                    />
                  </label>
                </>
              ) : (
                <>
                  <label className="form-field">
                    <span>服务器地址 (URL)</span>
                    <input
                      type="url"
                      spellCheck={false}
                      value={manualUrl}
                      onChange={e => setManualUrl(e.target.value)}
                      placeholder="https://mcp.example.com/sse"
                    />
                  </label>
                  <label className="form-field">
                    <span>请求头（可选，每行 Header: Value）</span>
                    <textarea
                      rows={2}
                      spellCheck={false}
                      value={manualHeaders}
                      onChange={e => setManualHeaders(e.target.value)}
                      placeholder="Authorization: Bearer ..."
                    />
                  </label>
                </>
              )}

              {modalError && (
                <p className="bot-inline-alert is-danger" role="alert">
                  <WarningCircle size={15} aria-hidden="true"/>
                  <span>{modalError}</span>
                </p>
              )}

              <div className="modal-actions">
                <button type="button" className="btn" onClick={() => setAddOpen(false)}>取消</button>
                <button
                  type="button"
                  className="btn primary"
                  disabled={mcpBusy}
                  onClick={() => void handleSaveManual()}
                >
                  添加服务器
                </button>
              </div>
            </div>
          )}
        </Modal>
      )}
    </section>
  );
}
