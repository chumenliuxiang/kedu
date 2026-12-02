# 刻度在线更新发布流程

支持在线更新的版本可以在「设置 → 软件更新」中检查、下载并安装。刻度从 [GitHub Releases](https://github.com/chumenliuxiang/kedu/releases) 读取最新正式版，下载安装包后校验签名和版本。安装需要用户在软件内确认。

现有 **0.6.0** 用户需要先手动安装一次 **0.6.1** 或更新版本，之后的正式版即可通过软件内更新。新版直接覆盖原安装，历史数据保存在 `%USERPROFILE%\刻度数据`。

## 准备一个正式版

1. 将 `package.json`、`src-tauri/Cargo.toml`、`src-tauri/tauri.conf.json` 的版本号设为相同的正式版本，如 `0.6.2`。更新 Cargo.lock 后执行项目的构建和回归检查。
2. 在项目根目录运行以下命令。使用与 `tauri.conf.json` 中公钥配对的同一份发行私钥。如果私钥有密码，通过当前进程的 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` 环境变量提供。

   ```powershell
   pwsh -NoProfile -File tools/prepare_release.ps1 -SigningKeyPath "$env:LOCALAPPDATA\KeduReleaseSigning\kedu.key"
   ```

   有发布说明时可以追加 `-NotesFile <UTF-8 文本文件>`。已经完成签名打包时可以传 `-SkipBuild`，脚本会校验现有安装包和签名再生成发布文件。

3. 查看 `src-tauri/target/release/kedu-v<版本>/`。该目录包含 `Kedu_<版本>_x64-setup.exe`、`.exe.sig`、`.exe.sha256` 和 `latest.json`。安装包文件名和信息已写入更新清单，请一并使用这四个文件。
4. 在 GitHub 上为对应的代码创建 `v<版本>` 标签和 Release 草稿，附上四个文件后发布为最新正式版。预发布版和草稿不作为正式更新来源。脚本只负责准备文件，发布时机由你决定。
5. 发布后确认 [在线更新清单](https://github.com/chumenliuxiang/kedu/releases/latest/download/latest.json) 能下载，清单中的版本和安装包地址正确。在一台已装上一个支持更新版本的电脑上，从刻度内检查并安装，确认重启后版本和历史数据都正确。

发行私钥应只留在发布设备和你控制的安全备份中。保留同一份私钥关系到已有用户能否验证后续更新，丢失后他们需要手动安装信任新公钥的版本。公开仓库可以包含公钥、安装包签名和校验值。
