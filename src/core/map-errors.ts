export function webMapError(code: unknown): string {
  switch (String(code)) {
    case '10001': case '10013': return '高德 Web 服务 Key 无效或已删除，请核对该项配置';
    case '10009': return '高德 Key 类型不匹配，地点查询需要 Web 服务类型 Key';
    case '10003': case '10004': case '10019': case '10020': case '10021': return '高德查询额度或频率达到上限，请稍后重试或检查账户配额';
    case '10005': case '10006': case '10007': return '高德访问限制未通过，请检查 Key 的 IP、域名或签名设置';
    case '10002': case '10012': return '当前高德 Key 未开通所需服务，请检查服务权限';
    case '10008': return '高德请求未通过安全验证，请检查 Key 的安全设置';
    default: return `高德查询未完成${/^\d+$/.test(String(code)) ? `（${code}）` : ''}，请稍后重试`;
  }
}
