import {useCallback, useEffect, useRef} from 'react';
import {useSearchParams} from 'react-router-dom';
import {
  ArrowLeft,
  CaretRight,
  CheckCircle,
  Lock,
  PlugsConnected,
  Prohibit,
  Robot,
} from '@phosphor-icons/react';
import {BOT_BUILTIN_MCPS, type BotBuiltinMcpDescriptor} from '../bot-desktop-bridge';
import {formatMcpPayloadLimit, resolveBuiltinMcp} from '../shared/bot-desktop-client';
import {SettingsBand, SettingsHeader} from '../shared/SettingsFrame';

function serverStatusLabel(status: BotBuiltinMcpDescriptor['status']): string {
  return status === 'builtin_readonly' ? '内置只读' : '规划中';
}

function serverStatusClass(status: BotBuiltinMcpDescriptor['status']): string {
  return status === 'builtin_readonly' ? 'st-status-pill is-ok' : 'st-status-pill is-muted';
}

export function McpServersSettings() {
  const [searchParams, setSearchParams] = useSearchParams();
  const isMcpSection = searchParams.get('section') === 'ai-mcp';
  const selectedId = searchParams.get('server');
  const selected = resolveBuiltinMcp(selectedId);
  const lastOpenedIdRef = useRef<string | null>(null);
  const rowRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const backBtnRef = useRef<HTMLButtonElement | null>(null);

  const openServer = (id: BotBuiltinMcpDescriptor['id']) => {
    lastOpenedIdRef.current = id;
    setSearchParams({section: 'ai-mcp', server: id});
  };

  const goBack = useCallback(() => {
    const returnId = selected?.id ?? lastOpenedIdRef.current;
    setSearchParams({section: 'ai-mcp'});
    if (returnId) {
      requestAnimationFrame(() => {
        rowRefs.current[returnId]?.focus();
      });
    }
  }, [selected, setSearchParams]);

  useEffect(() => {
    if (!selected || !isMcpSection) return;
    lastOpenedIdRef.current = selected.id;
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

  if (selected) {
    const authorizedCount = selected.authorizedBots.filter(bot => bot.authorized).length;
    return (
      <section className="panel bot-settings-panel bot-mcp-detail">
        <header className="bot-subpage-head">
          <button
            ref={backBtnRef}
            type="button"
            className="bot-back-btn"
            onClick={goBack}
          >
            <ArrowLeft size={14} aria-hidden="true"/>
            <span>返回 MCP 服务器</span>
          </button>

          <div className="bot-subpage-identity">
            <span className="bot-row-icon is-lg" aria-hidden="true">
              <PlugsConnected size={18}/>
            </span>
            <div className="bot-subpage-titles">
              <div className="bot-subpage-title-row">
                <h2>{selected.name}</h2>
                <span className={serverStatusClass(selected.status)}>{serverStatusLabel(selected.status)}</span>
              </div>
              <code className="bot-mono bot-subpage-uri">{selected.uri}</code>
            </div>
          </div>

          <p className="bot-subpage-summary">{selected.summary}</p>
        </header>

        <SettingsBand title="连接与权限状态">
          <div className="bot-inset-group">
            <div className="bot-inset-row">
              <div className="bot-row-copy">
                <strong className="bot-row-title">运行方式</strong>
                <span className="bot-row-desc">
                  仅由系统内置安全通道受控提供，不支持外部命令扩展或直接改写客户与订单记录。
                </span>
              </div>
              <div className="bot-row-control">
                <span className={serverStatusClass(selected.status)}>{serverStatusLabel(selected.status)}</span>
              </div>
            </div>

            <div className="bot-inset-row">
              <div className="bot-row-copy">
                <strong className="bot-row-title">单包数据上限</strong>
                <span className="bot-row-desc">
                  单次传递给模型的只读摘要严格封顶，防止大批量原始记录外流。
                </span>
              </div>
              <div className="bot-row-control">
                <span className="bot-metric bot-tabular">{formatMcpPayloadLimit(selected.maxPayloadBytes)}</span>
              </div>
            </div>

            <div className="bot-inset-row">
              <div className="bot-row-copy">
                <strong className="bot-row-title">已授权助手数</strong>
                <span className="bot-row-desc">
                  仅白名单内并经本人启用的内置助手可调用此能力。
                </span>
              </div>
              <div className="bot-row-control">
                <span className="bot-metric bot-tabular">
                  {authorizedCount} / {selected.authorizedBots.length}
                </span>
              </div>
            </div>
          </div>
        </SettingsBand>

        <SettingsBand title="允许读取与禁止操作">
          <div className="bot-inset-group">
            <div className="bot-boundary-section">
              <h4 className="bot-boundary-label">允许读取范围</h4>
              <ul className="bot-rule-list">
                {selected.allowedReadScopes.map(scope => (
                  <li key={scope} className="bot-rule-item">
                    <CheckCircle size={15} className="bot-icon-ok" aria-hidden="true"/>
                    <span>{scope}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="bot-boundary-section">
              <h4 className="bot-boundary-label">严格禁止操作</h4>
              <ul className="bot-rule-list">
                {selected.forbiddenActions.map(action => (
                  <li key={action} className="bot-rule-item">
                    <Prohibit size={15} className="bot-icon-danger" aria-hidden="true"/>
                    <span>{action}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </SettingsBand>

        <SettingsBand title="允许使用的助手">
          <div className="bot-inset-group">
            {selected.authorizedBots.map(bot => (
              <div key={bot.id} className="bot-inset-row">
                <div className="bot-row-lead">
                  <span className="bot-row-icon" aria-hidden="true">
                    <Robot size={15}/>
                  </span>
                  <div className="bot-row-copy">
                    <strong className="bot-row-title">{bot.name}</strong>
                    <span className="bot-row-desc">
                      {bot.authorized ? '允许按只读范围申请数据摘要' : '无权访问此内置能力'}
                    </span>
                  </div>
                </div>
                <div className="bot-row-control">
                  <span className={`st-status-pill ${bot.authorized ? 'is-ok' : 'is-muted'}`}>
                    {bot.authorized ? '已授权' : '未授权'}
                  </span>
                </div>
              </div>
            ))}
          </div>
          <p className="st-note">
            内置助手授权白名单由系统安全边界统一锁定，暂不开放手动扩大访问范围。
          </p>
        </SettingsBand>
      </section>
    );
  }

  return (
    <section className="panel bot-settings-panel bot-mcp-list">
      <SettingsHeader
        title="MCP 服务器"
        help="查看智能体可访问的受控内置只读能力边界；外部自定义命令与本机自动扫描在一期已安全锁定。"
      />

      <SettingsBand title="Trade Kit 内置受控能力">
        <div className="bot-inset-group">
          {BOT_BUILTIN_MCPS.map(server => {
            const authorizedCount = server.authorizedBots.filter(b => b.authorized).length;
            return (
              <button
                key={server.id}
                ref={el => { rowRefs.current[server.id] = el; }}
                type="button"
                className="bot-inset-row bot-inset-row-btn"
                onClick={() => openServer(server.id)}
              >
                <div className="bot-row-lead">
                  <span className="bot-row-icon" aria-hidden="true">
                    <PlugsConnected size={16}/>
                  </span>
                  <div className="bot-row-copy">
                    <div className="bot-row-title-line">
                      <strong className="bot-row-title">{server.name}</strong>
                      <span className={serverStatusClass(server.status)}>
                        {serverStatusLabel(server.status)}
                      </span>
                    </div>
                    <span className="bot-row-desc">{server.summary}</span>
                  </div>
                </div>
                <div className="bot-row-chevron-wrap">
                  <span className="bot-row-count bot-tabular">已授权 {authorizedCount} 个助手</span>
                  <CaretRight size={14} className="bot-row-chevron" aria-hidden="true"/>
                </div>
              </button>
            );
          })}
        </div>
      </SettingsBand>

      <SettingsBand title="外部自定义服务器">
        <div className="bot-inset-group">
          <div className="bot-inset-row">
            <div className="bot-row-lead">
              <span className="bot-row-icon" aria-hidden="true">
                <Lock size={16}/>
              </span>
              <div className="bot-row-copy">
                <strong className="bot-row-title">外部自定义命令与本机扫描已安全锁定</strong>
                <span className="bot-row-desc">
                  为保障客户聊天与商业报价零外泄，当前阶段禁止接入任意外部本机命令，也不会自动扫描你电脑上其他工具的本地配置。
                </span>
              </div>
            </div>
            <div className="bot-row-control">
              <span className="st-status-pill is-muted">安全锁定</span>
            </div>
          </div>
        </div>
      </SettingsBand>
    </section>
  );
}
