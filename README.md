# CHUNITHM Training Hook

给中二节奏hdd整了个**训练模式**注入模组：
演奏中按一次 **F8** 调出面板，即可暂停、变速练习，同时本曲会被标记为训练曲，
游玩记录与成绩不进入上传流程。

模组不修改任何游戏文件，只在游戏运行时注入，停止后即卸载。

## 版本与验证状态

| 项目 | 状态 |
| --- | --- |
| 发布版本 | v44.1a |
| 游戏 | CHUNITHM Mate |
| 系统 | Windows 10/11 |
| 显示 | 全屏模式下按 F8，面板可显示在游戏画面之上 |


## 功能

- **F8**：打开 / 关闭训练面板。
- 面板按钮：暂停 / 恢复、倍速 0.10x ~ 2.00x、一键恢复 1.00x。
- 进入演奏后第一次打开面板，本曲即被视为训练曲：
  - 该曲的游玩记录与乐曲成绩不进入上传流程；
  - 客户端本地成绩同样按“未游玩”处理，不覆盖历史最佳。
- 重开仍属于同一首曲目，训练标记保持有效，
  直到进入下一首。
- 每首结束倍速自动回到 1.00x。

## 说明

- 当前模式的倍速功能使用时，判定会根据倍率进行放缩，
  保留原曲判定保护特性，该搓的地方还能搓，不该搓的地方搓也绿；
  后期会追加保持判定的选项供玩家自行选择；
- 快进/倒退仍在开发，后续也会发布。

## 安装

从 Releases 下载 `CHUNITHM-TrainingHook-v44.1a-dll.zip`，把其中的内容放进游戏
主目录（与 `chusanApp.exe` 同级的 `bin`）：

```
bin\chunithm_traininghook.dll        <- zip 根目录里的同名文件
bin\CHUNITHM-TrainingHook\           <- zip 里的整个文件夹
                                        （exe / app / runtime / node_modules）
```

然后编辑 `bin\start.bat`，在两次 `inject_x86.exe` 之前加入：

```bat
set TRAINING_ARG=
if exist "chunithm_traininghook.dll" set TRAINING_ARG=-k chunithm_traininghook.dll
```

并给两处注入命令加上 `%TRAINING_ARG%`：

```bat
inject_x86.exe -d -k chusanhook.dll -k duolinguo.dll %TRAINING_ARG% chusanApp.exe
inject_x86.exe -d -k chusanhook.dll %TRAINING_ARG% chusanApp.exe
```

没有 `chunithm_traininghook.dll` 时，`start.bat` 的行为与原来完全一致。


## 卸载

1. 双击 `bin\CHUNITHM-TrainingHook\CHUNITHM-TrainingHook.exe`，确认后从游戏中卸载，
   游戏保持运行；
2. 删除 `bin\chunithm_traininghook.dll` 与 `bin\CHUNITHM-TrainingHook\`；
3. 从 `start.bat` 去掉 `TRAINING_ARG` 相关两行与两个 `%TRAINING_ARG%`。

游戏退出时宿主与面板会自行退出，不会残留进程。


## 从源码构建

需要 Windows、PowerShell 5.1，以及对当前游戏版本的 Frida 注入环境。

```powershell
# 1. 32 位工具链（llvm-mingw msvcrt i686，只需一次）
.\dll\download-toolchain.ps1

# 2. 编译加载器（可选 -Deploy 直接部署到游戏 bin 目录）
.\dll\build-dll.ps1 -Deploy -BinDir 'D:\path\to\game\bin'

# 3. 打包发布 zip（源目录 = 含 dll、安装说明、CHUNITHM-TrainingHook 的目录）
.\release\src\build-zip.ps1 -SourceDir .\dist\package -ZipPath .\dist\hook.zip
```

启动器的 C# 源码在 `release\src\launcher.cs`，发布包内的 exe 由它编译而来。

## 目录结构

```
app\     注入脚本、宿主、面板（随发布包分发）
scripts\ 开发期辅助脚本（手动挂载 / 注入）
dll\     DLL 加载器源码与构建脚本
release\ 启动器源码、打包与验证脚本
docs\    版本状态与已知问题
```

## 已知限制

- 只适配当前这一版游戏；游戏更新后需要重新定位偏移。
- 面板是独立的 PowerShell 进程，个别安全软件可能对其置顶行为报警。

## 许可证

本项目以 [MIT License](LICENSE) 开源。

## 免责声明

仅供个人练习与研究使用。注入游戏进程存在崩溃或被判定为异常行为的风险，
请自行评估；作者不对账号或数据损失负责。
