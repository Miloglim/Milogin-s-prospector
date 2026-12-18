/** 默认阿里云邮箱服务器（官方新域名，旧 mxhichina.com 仍可用但不作默认）；用户仍可在账号表单中覆盖。 */
export const DEFAULT_MAIL_SERVERS = {
  smtpHost: "smtp.qiye.aliyun.com",
  smtpPort: 465,
  imapHost: "imap.qiye.aliyun.com",
  imapPort: 993,
} as const;
