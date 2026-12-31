# DSH Go 文件下载接口 v1

目标是让已登录的 TailAgent 主控用户下载当前手机会话的构建产物。沿用 ACP 桥接的 3082 端口和 Bearer 令牌。无需另开端口，无需在网页中配置令牌。

## 手机端接入

把同目录的 `artifacts.mjs` 放到手机上实际运行的 Node HTTP 桥旁。在现有令牌校验成功之后、通用 JSON 解析或 404 分支之前接入。每个进程创建一次 handler。示例中的 `buildStore` 和 `authenticate` 需要对接手机项目已有实现。

```js
import {createArtifactHandler} from './artifacts.mjs'

const download = createArtifactHandler({
  async lookup(sessionId, path) {
    // 从已完成的构建或用户明确导出记录中查询，按 sessionId 和绝对路径精确匹配。
    const item = await buildStore.findPublished(sessionId, path)
    if (!item || item.revoked) return null
    return {sessionId: item.sessionId, path: item.path, sha256: item.sha256}
  }
})

// 在现有 request 回调内
if (!authenticate(req)) return res.writeHead(401).end()
if (req.url === '/v1/artifacts/download') return download(req, res)
// 其余路径继续走已有 ACP 处理流程。
```

如果桥接进程在不同的文件系统命名空间运行，将 `root` 设置为手机工作区实际的绝对挂载目录。对外路径仍然以 `/root/workspace/` 开头。其他语言的桥接可直接按下列协议实现。

### 登记和撤销

- 在 `dsh_app_build` 成功、文件关闭后，保存 ACP 的原始 `sessionId`、产物绝对路径和构建时的 SHA-256。将记录放在模型不可写的存储中并持久化，允许引擎重启后读取。普通文件需要经过明确的导出动作。
- 旧版「喝水打卡」可从可信的历史打包结果回填 `/root/workspace/dsh-apps/water-checkin/dist/v1/app-v1.apk` 的原会话和摘要。没有可信记录时需要用户在手机端核对文件后明确授权，或者重新打包。
- 不可根据聊天文字、浏览器传入路径或临时读取文件计算出的摘要自动授予下载权限。会话删除、文件撤销或重新生成时同步更新登记。保持原有构建审批。
- 接口只读。拒绝路径穿越、隐藏目录、符号链接、硬链接、目录和设备文件。限制到工作区内已登记的普通文件，单个文件最大 128 MiB。构建记录只允许同一所有者使用，多账号部署须再按认证身份隔离。

## 主机到手机

```http
POST /v1/artifacts/download HTTP/1.1
Authorization: Bearer <已有桥接令牌>
Content-Type: application/json
Accept-Encoding: identity

{"sessionId":"<ACP 原会话 ID>","path":"/root/workspace/dsh-apps/water-checkin/dist/v1/app-v1.apk"}
```

成功返回 HTTP 200 和原始文件流，包含 `Content-Length`、`X-Artifact-SHA256`（64 位十六进制）、`Content-Type: application/octet-stream`、`Cache-Control: no-store`。禁止压缩、重定向和 Base64 包装。错误返回 JSON，不回显令牌、路径或内部异常。

| 状态 | 含义 |
| --- | --- |
| 400 / 415 | 请求格式无效 |
| 401 / 403 | 认证失败或路径不安全 |
| 404 | 产物未登记、已撤销、会话不匹配或文件不存在 |
| 409 | 实际文件与登记的 SHA-256 不符 |
| 413 / 429 | 超出大小或并发限制 |

## 浏览器和 Android

助手回复使用 `[下载 app-v1.apk](/root/workspace/dsh-apps/water-checkin/dist/v1/app-v1.apk)`。单文件回复建议附一条 SHA-256。主站从已加载的助手消息生成卡片。客户端只向直连主站提交会话和文件标识。

```http
POST /api/owner/platforms/dshphone/<会话标识> HTTP/1.1
X-Mobile-Request: 1
X-Owner-Generation: <当前主控代次>
Content-Type: application/json

{"action":"download","epoch":"<平台连接代次>","artifact":"<文件标识>"}
```

沿用主站同源身份验证。Relay 校验消息登记、摘要和长度，通过 `X-Artifact-Name` 传递百分号编码的文件名。APK 使用 `application/vnd.android.package-archive`。浏览器校验后保存，用户从下载列表打开安装包。支持文件功能的 Android 客户端可请求系统安装器，最终安装由用户确认。SHA-256 只能验证文件一致性，安装前仍应确认来源和签名。

## 验收

1. 在手机端完成登记并重启桥接。用旧会话打开「喝水打卡」，下载后比对构建记录里的 SHA-256。
2. 将请求中的会话换为其他会话，确认返回 404。未提供令牌必须返回 401。修改产物后确认返回 409。
3. 从 TailAgent 浏览器重试下载，在 Android 客户端分别测试保存、取消安装和确认安装。不要把令牌写进链接或日志。
