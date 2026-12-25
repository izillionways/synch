# 自动同步上游并发布 Docker Hub 镜像

Fork：<https://github.com/izillionways/synch>。镜像：`zillionways/synch`。构建文件：`.github/workflows/dockerhub.yml`。

- 每天北京时间 08:23（UTC 00:23）查询 `hjinco/synch` 的最新正式版 Release，跳过草稿和预发布版。
- 检测到新版本后，使用 Git 合并上游 `main` 到 fork，并通过仓库专用 SSH Deploy Key 推送，保留 fork 的自动化文件；冲突会使任务失败，不会强制覆盖。
- 每次检查都会同步最新正式版的 Git Tag，并核对它与上游标签的提交一致。标签冲突时停止，不强制覆盖；GitHub Release 页面及其插件附件不会复制到 fork。
- 镜像始终从该 Release 对应的准确完整源码提交构建。旧版本直接使用标签提交；从 `0.6.0` 起，标签仅包含插件源码快照，改用快照中 `release-source.json` 的 `commit` 字段定位完整源码。元数据无效时停止，不回退到 `main`；发布记录和镜像 revision 标签保存实际构建提交。
- 复用上游 `apps/api/Dockerfile`，构建 `linux/amd64` 和 `linux/arm64`，发布 `版本号` 和 `latest` 标签。
- 发布前启动 amd64 容器并检查 `/health`；发布后查询镜像清单，成功后才记录版本。失败时下次检查会重试。
- 没有新版本时不重复构建。每 30 天无提交时添加一次空提交，避免 GitHub 的 60 天无活动停用定时任务限制。

## 一次性设置

在 fork 的 **Settings → Secrets and variables → Actions** 中配置：

| 类型 | 名称 | 值 |
| --- | --- | --- |
| Variable | `DOCKERHUB_USERNAME` | `zillionways`（已配置） |
| Secret | `DOCKERHUB_TOKEN` | Docker Hub Personal Access Token，具备目标仓库的读写权限 |
| Secret | `UPSTREAM_SYNC_SSH_KEY` | 仅用于本仓库的 SSH Deploy Key 私钥；对应公钥须在本仓库 **Settings → Deploy keys** 中添加并勾选 **Allow write access** |
| Variable（可选） | `DOCKERHUB_IMAGE` | 完整镜像名，例如 `组织名/synch`；默认 `DOCKERHUB_USERNAME/synch` |

在 Docker Hub 中准备对应的镜像仓库。Token 只放在 GitHub Secret 中。

同步密钥须单独生成，不要复用个人 SSH 私钥。私钥只存入 `UPSTREAM_SYNC_SSH_KEY`，不要提交到仓库。撤销时删除仓库 Deploy Key 和对应 Secret；密钥本身没有自动到期时间。

在 **Actions → Sync upstream and publish Docker Hub** 中启用工作流，再点击 **Run workflow**：

- `publish = true`：构建并发布（默认）。
- `publish = false`：无 Docker Hub 凭据时验证构建和启动；会同步 fork，但不推送镜像、不记录已发布版本。
- `force = true`：强制重新构建当前最新正式版。

之后由 GitHub Actions 定时运行，不依赖本机或 Codex 保持开启。GitHub 调度可能延迟，不保证整点准时。可在 Actions 页面查看失败记录。

上游同步和标签推送使用仓库专用 Deploy Key，因为默认 `GITHUB_TOKEN` 无权更新 `.github/workflows/` 文件，遇到上游工作流变更会返回 HTTP 422。GitHub API 查询和发布记录仍使用默认 `GITHUB_TOKEN`，发布记录任务单独授予 `contents: write`。同步密钥仅交给同步任务，镜像构建任务不接收它。上游同步与构建在同一次工作流中完成，合并提交带有 `[skip ci]`，避免触发上游附带的 push 工作流。参考 [GitHub Deploy Key 文档](https://docs.github.com/en/authentication/connecting-to-github-with-ssh/managing-deploy-keys)。

## 使用发布的镜像

在服务器上准备 `.env`（参照上游 `apps/api/.env.example`），填写 `PUBLIC_URL`、两个独立随机生成的 `BETTER_AUTH_SECRET` / `SYNC_TOKEN_SECRET`，以及 `AUTH_ALLOWED_EMAILS`。

创建 `compose.yml`：

```yaml
services:
  synch-api:
    image: zillionways/synch:latest
    restart: unless-stopped
    ports:
      - "8787:8787"
    env_file: .env
    volumes:
      - synch-data:/data

volumes:
  synch-data:
```

启动或更新：

```bash
docker compose pull
docker compose up -d
```

数据保存在 `synch-data` 卷中。互联网访问请配置 HTTPS 反向代理。随后在 Obsidian 的 Synchrun 插件中选择 **Self-hosted server**，填入服务器的 `PUBLIC_URL`。

这里的自动化负责发布镜像；服务器更新使用上面的命令执行。上游完整部署说明：<https://synch.run/zh-cn/self-hosting-docker/>。

## Docker Hub Overview

公开仓库说明保存在 [`dockerhub-overview.md`](dockerhub-overview.md)。修改该文件并推送到 `main` 后，`Update Docker Hub overview` 工作流会自动更新 Docker Hub 的简短介绍和 Overview，并核对公开内容与文档一致；也可以在 Actions 中手动运行。

此工作流复用 `DOCKERHUB_USERNAME` 和 `DOCKERHUB_TOKEN`。镜像推送只需要读写权限，但修改 Overview 需要具备 **Read, Write, Delete** 权限的 Personal Access Token（[发布 Action 的权限要求](https://github.com/peter-evans/dockerhub-description#action-inputs)）。权限不足时 Docker Hub 返回 `403 Forbidden`；工作流本身只更新简介和说明，不执行删除操作。

如遇到此错误，在 Docker 账户设置的 **Personal access tokens → Generate new token** 中选择上述权限，再到 GitHub 仓库 **Settings → Secrets and variables → Actions** 更新 `DOCKERHUB_TOKEN`。之后手动运行 `Update Docker Hub overview` 即可。说明更新独立运行，无须重新构建镜像。

## 本地验证检测逻辑

```bash
node .github/scripts/dockerhub-release.mjs --test
```

覆盖首次发布、同版本跳过、新版本、标签指向变化、镜像仓库变更、强制重建和非法输入；同时验证旧版完整源码标签、新版插件快照的原始提交解析及非法元数据拒绝。
