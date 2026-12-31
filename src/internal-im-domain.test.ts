import assert from 'node:assert/strict';
import test from 'node:test';
import {
  INTERNAL_IM_SECRET_MASK,
  buildRedactedDigestSummary,
  composeMarkdownWithTitle,
  isMaskedSecret,
  maskInternalImChannel,
  parseBindCommand,
  redactInternalImGroupText,
  validateInternalImChannelInput,
  validateInternalWebhookUrl,
} from './internal-im-domain.ts';

test('validateInternalWebhookUrl enforces per-provider HTTPS allowlist and blocks SSRF', () => {
  assert.equal(
    validateInternalWebhookUrl('wecom', 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abc-123').ok,
    true,
  );
  assert.equal(
    validateInternalWebhookUrl('wecom', 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send').ok,
    false,
  );
  assert.equal(
    validateInternalWebhookUrl('feishu', 'https://open.feishu.cn/open-apis/bot/v2/hook/hook-1234').ok,
    true,
  );
  assert.equal(
    validateInternalWebhookUrl('feishu', 'https://open.larksuite.com/open-apis/bot/v2/hook/hook-1234').ok,
    true,
  );
  assert.equal(
    validateInternalWebhookUrl('dingtalk', 'https://oapi.dingtalk.com/robot/send?access_token=tok-123').ok,
    true,
  );

  // SSRF & scheme rejections
  for (const bad of [
    'http://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abc',
    'file:///etc/passwd',
    'https://127.0.0.1/cgi-bin/webhook/send?key=abc',
    'https://10.0.0.1/cgi-bin/webhook/send?key=abc',
    'https://192.168.1.5/cgi-bin/webhook/send?key=abc',
    'https://169.254.169.254/latest/meta-data/',
    'https://evil.example/cgi-bin/webhook/send?key=abc',
    'http://127.0.0.1:8787/hook',
  ]) {
    assert.equal(validateInternalWebhookUrl('wecom', bad).ok, false, `must reject ${bad}`);
  }

  // Local loopback test flag only enables explicit http://127.0.0.1:<port>/...
  assert.equal(
    validateInternalWebhookUrl('wecom', 'http://127.0.0.1:8787/hook', {allowLocalTest: true}).ok,
    true,
  );
  assert.equal(
    validateInternalWebhookUrl('wecom', 'http://192.168.1.1:8787/hook', {allowLocalTest: true}).ok,
    false,
  );
});

test('validateInternalImChannelInput validates modes, targetChatId, secrets, and credential masking by role', () => {
  const openwsNonWecom = validateInternalImChannelInput({
    name: '飞书长连接',
    provider: 'feishu',
    mode: 'wecom_openws',
    enabled: true,
    triggers: ['morning_digest'],
    botId: 'bot-1',
    signingSecret: 'sec-1',
  });
  assert.equal(openwsNonWecom.ok, false);

  const openwsMissingSecret = validateInternalImChannelInput({
    name: '企微助手',
    provider: 'wecom',
    mode: 'wecom_openws',
    enabled: true,
    triggers: ['morning_digest'],
    botId: 'aib-001',
  });
  assert.equal(openwsMissingSecret.ok, false);

  const openwsWithTarget = validateInternalImChannelInput(
    {
      name: '企微助手',
      provider: 'wecom',
      mode: 'wecom_openws',
      enabled: true,
      triggers: ['shipment_qc', 'morning_digest'],
      botId: 'aib-001',
      targetChatId: 'wr_group_001',
      signingSecret: INTERNAL_IM_SECRET_MASK,
    },
    {hasExistingSecret: true},
  );
  assert.equal(openwsWithTarget.ok, true);
  if (openwsWithTarget.ok) {
    assert.deepEqual(openwsWithTarget.value.triggers, ['morning_digest', 'shipment_qc']);
    assert.equal(openwsWithTarget.value.targetChatId, 'wr_group_001');
  }

  const stored = {
    id: 'ch-1',
    name: '销售群',
    provider: 'feishu' as const,
    mode: 'webhook' as const,
    enabled: true,
    triggers: ['morning_digest' as const],
    webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/hook-1234',
    botId: 'aib-hidden',
    targetChatId: 'chat-hidden',
    signingSecret: 'top-secret',
    updatedAt: '2026-12-31T00:00:00.000Z',
  };

  // Non-admin (default): strips webhookUrl, botId, targetChatId, signingSecret
  const memberDto = maskInternalImChannel(stored);
  assert.equal(memberDto.hasSecret, true);
  assert.equal(memberDto.hasWebhookUrl, true);
  assert.equal(memberDto.webhookUrl, undefined);
  assert.equal(memberDto.botId, undefined);
  assert.equal(memberDto.targetChatId, undefined);
  assert.equal(memberDto.signingSecret, undefined);

  // Admin: sees webhookUrl/botId/targetChatId while signingSecret stays masked
  const adminDto = maskInternalImChannel(stored, undefined, {includeCredentials: true});
  assert.equal(adminDto.webhookUrl, stored.webhookUrl);
  assert.equal(adminDto.botId, stored.botId);
  assert.equal(adminDto.targetChatId, stored.targetChatId);
  assert.equal(adminDto.hasSecret, true);
  assert.equal(adminDto.signingSecret, INTERNAL_IM_SECRET_MASK);
  assert.equal(isMaskedSecret(adminDto.signingSecret), true);
});

test('parseBindCommand extracts 6-digit bind code with or without mention prefix', () => {
  assert.equal(parseBindCommand('绑定 123456'), '123456');
  assert.equal(parseBindCommand('@Vela助手 绑定：654321'), '654321');
  assert.equal(parseBindCommand('绑定 12345'), null);
  assert.equal(parseBindCommand('你好'), null);
});

test('redactInternalImGroupText strips costPrice, formulaText, margin, bank account, and forbidden asset refs', () => {
  const sensitive = [
    '报价核对：costPrice: 12.80，底价：¥11.50，formulaText: cost * 1.18 / 7.2',
    '毛利率: 24.5%，净利率 18%，收款账号: 6222021001123456789',
    '附件：内部出厂底价表_2026.xlsx（sendPolicy=forbidden）',
  ].join('\n');

  const redacted = redactInternalImGroupText(sensitive, {
    isPrivateAdminSession: false,
    forbiddenRefs: ['内部出厂底价表_2026.xlsx'],
  });
  assert.doesNotMatch(redacted, /12\.80/);
  assert.doesNotMatch(redacted, /11\.50/);
  assert.doesNotMatch(redacted, /cost \* 1\.18/);
  assert.doesNotMatch(redacted, /24\.5%/);
  assert.doesNotMatch(redacted, /18%/);
  assert.doesNotMatch(redacted, /6222021001123456789/);
  assert.doesNotMatch(redacted, /内部出厂底价表_2026\.xlsx/);
  assert.match(redacted, /\[已脱敏\]/);
  assert.match(redacted, /\[受限资料已隐藏\]/);

  // Private admin session preserves original text
  assert.equal(
    redactInternalImGroupText(sensitive, {
      isPrivateAdminSession: true,
      forbiddenRefs: ['内部出厂底价表_2026.xlsx'],
    }),
    sensitive,
  );
});

test('buildRedactedDigestSummary uses accurate itinerary label, omits forbidden items, and deduplicates headings', () => {
  const digest = buildRedactedDigestSummary(
    {
      pendingReplyCount: 3,
      overdueFollowupCount: 2,
      upcomingItineraryCount: 1,
      pendingApprovalCount: 4,
      items: [
        {
          title: 'Manila Solar 询盘',
          summary: '待回报价，成本价 10.5，毛利率 22%',
          sendPolicy: 'allow',
        },
        {
          title: '工厂底价核价表',
          summary: '仅供老板查看',
          sendPolicy: 'forbidden',
        },
      ],
    },
    {companyName: 'Vela 光伏', generatedAt: '2026-12-31T08:00:00Z', isPrivateAdminSession: false},
  );
  assert.match(digest.title, /Vela 光伏/);
  assert.match(digest.markdown, /待回客户会话：3 条/);
  assert.match(digest.markdown, /近期客户行程事项：1 项/);
  assert.doesNotMatch(digest.markdown, /出货与行程/);
  assert.doesNotMatch(digest.markdown, /10\.5/);
  assert.doesNotMatch(digest.markdown, /22%/);
  assert.doesNotMatch(digest.markdown, /工厂底价核价表/);

  const composed = composeMarkdownWithTitle(digest.title, digest.markdown);
  const headingMatches = composed.match(/### Vela 协同晨报/g) ?? [];
  assert.equal(headingMatches.length, 1, 'must not emit duplicate ### heading');
});
