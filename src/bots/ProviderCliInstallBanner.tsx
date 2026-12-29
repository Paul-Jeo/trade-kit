import {ArrowSquareOut, CheckCircle, DownloadSimple, SpinnerGap, WarningCircle} from '@phosphor-icons/react';
import type {BotProviderSummary} from '../bot-desktop-bridge';
import {PROVIDER_META, type BotCliInstallProgressEvent} from '../bot-models';
import {botDesktopClient} from '../shared/bot-desktop-client';

const NODE_DOWNLOAD_URL = 'https://nodejs.org/en/download';

export function ProviderCliInstallBanner({
  provider,
  desktopSupported,
  installState,
}: {
  provider: BotProviderSummary;
  desktopSupported: boolean;
  installState?: (BotCliInstallProgressEvent & {guideUrl?: string}) | null;
}) {
  if (provider.kind === 'api' || provider.cliInstalled) return null;
  const meta = PROVIDER_META[provider.id];
  const installKind = meta.cliInstallKind;
  if (!installKind) return null;

  const isInstalling = installState?.phase === 'installing' || installState?.phase === 'verifying';
  const isNpmMissing = installState?.phase === 'npm_missing';
  const isError = installState?.phase === 'error';
  const isDone = installState?.phase === 'done';
  const guideUrl = installState?.guideUrl || (isNpmMissing ? NODE_DOWNLOAD_URL : meta.cliGuideUrl);

  return (
    <div className="bot-cli-install-bar" role="status">
      <div className="bot-cli-install-copy">
        <div className="bot-cli-install-head">
          {isInstalling ? (
            <SpinnerGap size={14} className="bots-spin" aria-hidden="true"/>
          ) : isDone ? (
            <CheckCircle size={14} className="bot-icon-ok" aria-hidden="true"/>
          ) : isError || isNpmMissing ? (
            <WarningCircle size={14} className="bot-icon-danger" aria-hidden="true"/>
          ) : (
            <DownloadSimple size={14} aria-hidden="true"/>
          )}
          <strong className="bot-cli-install-title">
            {isInstalling
              ? installState.message
              : isNpmMissing
                ? '未检测到 Node.js / npm'
                : installKind === 'npm'
                  ? `尚未安装本机 ${provider.name} CLI`
                  : `${provider.name} CLI 需按官方指引安装`}
          </strong>
        </div>
        <span className="bot-cli-install-desc">
          {isInstalling && installState?.line
            ? installState.line
            : isNpmMissing || isError || isDone
              ? installState?.message
              : installKind === 'npm'
                ? '将自动隔离安装到 ~/.vela/tools，无需管理员权限，安装后自动刷新可用状态。'
                : '安装完成后点击右上角刷新按钮即可自动识别本机登录态。'}
        </span>
      </div>
      <div className="bot-cli-install-actions">
        {installKind === 'npm' && desktopSupported && (
          <button
            type="button"
            className="btn primary"
            disabled={isInstalling}
            onClick={() => void botDesktopClient.installProviderCli(provider.id)}
          >
            {isInstalling ? '安装中…' : isError || isNpmMissing ? '重试安装' : '一键安装 CLI'}
          </button>
        )}
        {guideUrl && (installKind === 'guide' || isNpmMissing) && (
          <button
            type="button"
            className="btn"
            onClick={() => void botDesktopClient.openExternalUrl(guideUrl)}
          >
            <ArrowSquareOut size={13} aria-hidden="true"/>
            <span>{isNpmMissing ? '下载 Node.js' : '查看官方安装指南'}</span>
          </button>
        )}
      </div>
    </div>
  );
}
