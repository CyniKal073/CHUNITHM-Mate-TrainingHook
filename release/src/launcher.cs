// CHUNITHM Training Hook - release launcher (v44.0)
//
// Double-click behaviour:
//   * game not running  -> explains what to start first
//   * hook not loaded   -> attaches the probe, starts the panel, reports
//   * hook loaded       -> offers to stop and unload it
//
// Everything lives next to this exe (runtime\node.exe, app\*, node_modules\*)
// except the writable state, which goes to %LOCALAPPDATA%\CHUNITHM-TrainingHook.

using System;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Threading;
using System.Windows.Forms;

static class Program
{
    private const string MutexName = @"Local\ChuniTrainingHookLauncherV44";
    private const string AppTitle = "CHUNITHM Training Hook";

    private static string exeDir;
    private static string appDir;
    private static string runtimeDir;
    private static string nodePath;
    private static string hostPath;
    private static string probePath;
    private static string panelPath;
    private static string stopPath;
    private static string panelStopPath;
    private static string statusPath;
    private static string hostPidPath;
    private static string launcherLogPath;
    private static bool silent;

    [STAThread]
    private static void Main(string[] args)
    {
        foreach (string arg in args)
        {
            if (string.Equals(arg, "--silent", StringComparison.OrdinalIgnoreCase))
            {
                silent = true;
            }
        }

        bool createdNew;
        using (Mutex guard = new Mutex(true, MutexName, out createdNew))
        {
            if (!createdNew)
            {
                return;
            }

            ResolvePaths();
            try
            {
                Run();
            }
            catch (Exception error)
            {
                Log("fatal " + error);
                Show(
                    "启动器发生错误：\n\n" + error.Message +
                        "\n\n日志：" + launcherLogPath,
                    MessageBoxIcon.Error);
            }
            finally
            {
                GC.KeepAlive(guard);
            }
        }
    }

    private static void ResolvePaths()
    {
        exeDir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
        appDir = Path.Combine(exeDir, "app");
        runtimeDir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "CHUNITHM-TrainingHook");
        nodePath = Path.Combine(exeDir, @"runtime\node.exe");
        hostPath = Path.Combine(appDir, "probe_host.mjs");
        probePath = Path.Combine(appDir, "training_probe_v1.js");
        panelPath = Path.Combine(appDir, "training-panel.ps1");
        stopPath = Path.Combine(runtimeDir, "probe_host.stop");
        panelStopPath = Path.Combine(runtimeDir, "training_panel.stop");
        statusPath = Path.Combine(runtimeDir, "probe_host_status.txt");
        hostPidPath = Path.Combine(runtimeDir, "probe_host.pid");
        launcherLogPath = Path.Combine(runtimeDir, "launcher.log");
    }

    private static void Run()
    {
        Directory.CreateDirectory(runtimeDir);

        if (!File.Exists(nodePath) || !File.Exists(hostPath) || !File.Exists(probePath))
        {
            Show(
                "发布包不完整：找不到 runtime\\node.exe 或 app 目录下的文件。\n\n" +
                    "请把整个 CHUNITHM-TrainingHook-v44.0 文件夹解压到同一位置后再运行。",
                MessageBoxIcon.Error);
            return;
        }

        int runningPid = GetRunningHostPid();
        if (runningPid > 0)
        {
            StopFlow(runningPid);
            return;
        }

        StartFlow();
    }

    private static void StartFlow()
    {
        Process[] games = Process.GetProcessesByName("chusanApp");
        if (games.Length == 0)
        {
            Show(
                "未检测到 chusanApp.exe。\n\n请先启动游戏并进入标题/选曲画面，" +
                    "再运行本程序。",
                MessageBoxIcon.Information);
            return;
        }

        int gamePid = games[0].Id;

        SafeDelete(stopPath);
        SafeDelete(panelStopPath);
        SafeDelete(hostPidPath);
        SafeDelete(statusPath);
        Log("start game_pid=" + gamePid);

        try
        {
            StartPanel();
            StartHost(gamePid);
        }
        catch (Exception error)
        {
            Log("start failed " + error);
            Show(
                "无法启动训练宿主：\n\n" + error.Message,
                MessageBoxIcon.Error);
            return;
        }

        string state = "";
        for (int i = 0; i < 150; i++)
        {
            Thread.Sleep(200);
            state = ReadStatus();
            if (state.IndexOf("state=loaded", StringComparison.Ordinal) >= 0 ||
                state.IndexOf("state=error", StringComparison.Ordinal) >= 0)
            {
                break;
            }
        }

        if (state.IndexOf("state=loaded", StringComparison.Ordinal) >= 0)
        {
            Log("loaded game_pid=" + gamePid);
            Show(
                "训练模式已加载（游戏 PID " + gamePid + "）。\n\n" +
                    "游戏中按 F8 打开/关闭训练面板。\n" +
                    "再次运行本程序即可停止并卸载。",
                MessageBoxIcon.Information);
            return;
        }

        Log("load unverified state=" + state.Trim());
        SafeDelete(stopPath);
        File.WriteAllText(stopPath, "stop");
        Show(
            "训练模式没有确认加载。\n\n状态：" + ShortState(state) + "\n" +
                "日志：" + runtimeDir + "\\probe_host.log\n\n" +
                "常见原因：游戏版本与探针不匹配，或以管理员身份运行的游戏需要以管理员身份运行本程序。",
            MessageBoxIcon.Warning);
    }

    private static void StopFlow(int hostPid)
    {
        if (!silent)
        {
            DialogResult answer = MessageBox.Show(
                "训练模式正在运行（宿主 PID " + hostPid + "）。\n\n是否停止并从游戏中卸载？",
                AppTitle,
                MessageBoxButtons.YesNo,
                MessageBoxIcon.Question);
            if (answer != DialogResult.Yes)
            {
                return;
            }
        }

        Log("stop requested host_pid=" + hostPid);
        File.WriteAllText(stopPath, "stop");
        File.WriteAllText(panelStopPath, "stop");

        bool exited = false;
        for (int i = 0; i < 40; i++)
        {
            Thread.Sleep(200);
            if (!ProcessExists(hostPid))
            {
                exited = true;
                break;
            }
        }
        Log("stop result exited=" + exited);

        Show(
            exited ? "已停止，游戏保持运行。" : "已请求停止，但宿主尚未退出；请稍后再试一次。",
            exited ? MessageBoxIcon.Information : MessageBoxIcon.Warning);
    }

    private static void StartPanel()
    {
        if (!File.Exists(panelPath))
        {
            Log("panel missing, continuing without it");
            return;
        }
        ProcessStartInfo info = new ProcessStartInfo();
        info.FileName = "powershell.exe";
        info.Arguments =
            "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File \"" +
            panelPath + "\" -Root \"" + runtimeDir + "\"";
        info.UseShellExecute = false;
        info.CreateNoWindow = true;
        info.WindowStyle = ProcessWindowStyle.Hidden;
        Process panel = Process.Start(info);
        Log("panel started pid=" + (panel == null ? 0 : panel.Id));
    }

    private static void StartHost(int gamePid)
    {
        string hostLog = Path.Combine(runtimeDir, "probe_host.log");
        RotateHostLog(hostLog);
        string commandPath = Path.Combine(runtimeDir, "run_host.cmd");
        string command =
            "@echo off\r\n" +
            "\"" + nodePath + "\" \"" + hostPath + "\"" +
            " --pid " + gamePid +
            " --script \"" + probePath + "\"" +
            " --stop \"" + stopPath + "\"" +
            " --runtime-dir \"" + runtimeDir + "\"" +
            " --status \"" + statusPath + "\"" +
            " --max-minutes 720" +
            " >> \"" + hostLog + "\" 2>&1\r\n";
        File.WriteAllText(commandPath, command, new ASCIIEncoding());

        ProcessStartInfo info = new ProcessStartInfo();
        info.FileName = Path.Combine(Environment.SystemDirectory, "cmd.exe");
        info.Arguments = "/c \"\"" + commandPath + "\"\"";
        info.WorkingDirectory = appDir;
        info.UseShellExecute = false;
        info.CreateNoWindow = true;
        info.WindowStyle = ProcessWindowStyle.Hidden;
        Process host = Process.Start(info);
        Log("host launched cmd_pid=" + (host == null ? 0 : host.Id));
    }

    private static void RotateHostLog(string hostLog)
    {
        try
        {
            if (!File.Exists(hostLog))
            {
                return;
            }
            FileInfo info = new FileInfo(hostLog);
            if (info.Length < 5 * 1024 * 1024)
            {
                return;
            }
            string rotated = Path.Combine(
                runtimeDir,
                "probe_host." + DateTime.Now.ToString("yyyyMMdd-HHmmss") + ".log");
            File.Move(hostLog, rotated);
        }
        catch
        {
            // Rotation is best effort; appending still works.
        }
    }

    private static void Show(string text, MessageBoxIcon icon)
    {
        Log("dialog " + icon + " " + text.Replace("\r", " ").Replace("\n", " "));
        if (!silent)
        {
            MessageBox.Show(text, AppTitle, MessageBoxButtons.OK, icon);
        }
    }

    private static int GetRunningHostPid()
    {
        try
        {
            if (!File.Exists(hostPidPath))
            {
                return 0;
            }
            string text = File.ReadAllText(hostPidPath).Trim();
            int pid;
            if (!int.TryParse(text, out pid) || pid <= 0)
            {
                return 0;
            }
            if (!ProcessExists(pid))
            {
                return 0;
            }
            Process process = Process.GetProcessById(pid);
            if (!string.Equals(process.ProcessName, "node", StringComparison.OrdinalIgnoreCase))
            {
                return 0;
            }
            return pid;
        }
        catch
        {
            return 0;
        }
    }

    private static bool ProcessExists(int pid)
    {
        try
        {
            Process process = Process.GetProcessById(pid);
            return !process.HasExited;
        }
        catch
        {
            return false;
        }
    }

    private static string ReadStatus()
    {
        try
        {
            return File.Exists(statusPath) ? File.ReadAllText(statusPath) : "";
        }
        catch
        {
            return "";
        }
    }

    private static string ShortState(string state)
    {
        string trimmed = state == null ? "" : state.Trim();
        return trimmed.Length == 0 ? "（无状态文件）" : trimmed;
    }

    private static void SafeDelete(string path)
    {
        try
        {
            if (File.Exists(path))
            {
                File.Delete(path);
            }
        }
        catch
        {
            // A leftover file is handled by the host on its next start.
        }
    }

    private static void Log(string message)
    {
        try
        {
            string line = DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " " + message + "\r\n";
            File.AppendAllText(launcherLogPath, line, new UTF8Encoding(false));
        }
        catch
        {
            // Logging must never block the launcher.
        }
    }
}
