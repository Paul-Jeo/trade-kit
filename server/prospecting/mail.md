# 主动获客邮箱

服务进程的 `VELA_PROSPECT_MAIL_CONFIG` 指向仓库外、仅服务账号可读的 JSON 文件。以工作区和成员 ID 精确绑定一个发件公司与邮箱。每次请求重读，部署方在令牌过期前原子替换文件。未配置时仍可编辑草稿、登记手工联系。

```json
[
  {
    "workspaceId": "example",
    "memberId": "member-a",
    "companyId": "seller",
    "senderEmail": "sales@example.org",
    "mailChannel": "gmail",
    "accessToken": "<Gmail OAuth access token>"
  },
  {
    "workspaceId": "example",
    "memberId": "member-b",
    "companyId": "seller",
    "senderEmail": "export@example.org",
    "mailChannel": "gmail_mcp",
    "endpoint": "https://mail.example.org/mcp",
    "accessToken": "<MCP bearer token>",
    "tools": {"profile":"profile","send":"send","lookup":"lookup","events":"events"}
  }
]
```

Gmail 使用授权范围 `gmail.send` 与 `gmail.readonly`，先核对[邮箱身份](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users/getProfile)，再[发送](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/send)或[查询](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/list)。超时只根据原 Message-ID 核对已发送记录。回信仅匹配已触达地址，硬退信需永久失败证据。未退信数是送达估计值。

MCP 使用 [Streamable HTTP](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports) 的 JSON 响应模式，版本 2025-06-18。配置可信的 HTTPS 端点与四个工具名，按以下约定返回 structuredContent 或首项 JSON 文本。每个结果都要包含小写 senderEmail，须与绑定一致。

- profile 接收空对象，返回当前邮箱身份。
- send 接收 to、recipientName、subject、body、senderEmail、mailChannel 和 idempotencyKey。按该键去重，返回原键及 status。仅在明确未受理时返回 rejected，已发送返回 sent、providerMessageId、providerThreadId 和可选 ISO sentAt。
- lookup 接收 idempotencyKey，返回原键及上述回执或 status 为 missing。回执未知时禁止重发。
- events 接收 trackedThreads、trackedEmails、mailChannel 和可选 since，返回 events 数组。每项包含 providerMessageId、可选 providerThreadId、contactEmail、occurredAt（ISO 时间）和 eventKind（replied、bounced、out_of_office、unsubscribed 或 refused）。退订、拒联将触发永久禁联，只上报已确认的事件。
