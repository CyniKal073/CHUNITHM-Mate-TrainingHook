/*
 * chunithm_traininghook.dll - thin auto-loader for the CHUNITHM training hook.
 *
 * Injected by bin\start.bat next to chusanhook.dll.  The DLL itself does not
 * hook anything: it waits until the game window exists, then launches the
 * already validated v44 support bundle in <dll dir>\CHUNITHM-TrainingHook\
 * (CHUNITHM-TrainingHook.exe --silent).  That launcher owns the panel mutex,
 * the Frida host and the stop/status files, so the training logic stays in
 * one place and this DLL only decides *when* to start it and *when* to retry.
 *
 * Design notes:
 *   - No work in DllMain; a worker thread does everything.
 *   - The game may be injected minutes before it is ready for Frida, so the
 *     loader waits for a visible top-level window first, then retries a
 *     bounded number of times if the probe fails to report state=loaded.
 *   - All state is read back from the same files the launcher/host use, so
 *     manual runs of CHUNITHM-TrainingHook.exe keep working unchanged.
 *   - Log: %LOCALAPPDATA%\CHUNITHM-TrainingHook\dll_loader.log
 */

#define WIN32_LEAN_AND_MEAN
#define _WIN32_WINNT 0x0601

#include <windows.h>
#include <tlhelp32.h>
#include <wchar.h>
#include <string.h>

#define LOADER_ATTEMPTS        8
#define WINDOW_WAIT_MS         300000u   /* game boot / self-check */
#define LOAD_WAIT_MS           120000u   /* per attempt, state=loaded */
#define RETRY_PAUSE_MS         45000u
#define STOP_WAIT_MS           20000u

static wchar_t g_runtime_dir[MAX_PATH];
static wchar_t g_support_dir[MAX_PATH];

static void log_line(const wchar_t* text);

static void wide_copy(wchar_t* dst, size_t cch, const wchar_t* src)
{
    if (cch == 0) {
        return;
    }
    wcsncpy(dst, src, cch - 1);
    dst[cch - 1] = L'\0';
}

static void wide_append(wchar_t* dst, size_t cch, const wchar_t* src)
{
    size_t used = wcslen(dst);
    if (used >= cch - 1) {
        return;
    }
    wcsncpy(dst + used, src, cch - 1 - used);
    dst[cch - 1] = L'\0';
}

/* Directory that contains this DLL (the game's bin folder). */
static void get_dll_dir(HMODULE mod, wchar_t* out, size_t cch)
{
    wchar_t path[MAX_PATH];
    path[0] = L'\0';
    GetModuleFileNameW(mod, path, MAX_PATH);
    wchar_t* slash = wcsrchr(path, L'\\');
    if (slash != NULL) {
        *slash = L'\0';
    }
    wide_copy(out, cch, path);
}

static void join_path(wchar_t* out, size_t cch, const wchar_t* dir, const wchar_t* leaf)
{
    wide_copy(out, cch, dir);
    wide_append(out, cch, L"\\");
    wide_append(out, cch, leaf);
}

static DWORD read_small_file(const wchar_t* path, char* buf, DWORD cap)
{
    DWORD got = 0;
    HANDLE h = CreateFileW(path, GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE,
                           NULL, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
    if (h == INVALID_HANDLE_VALUE) {
        buf[0] = '\0';
        return 0;
    }
    if (!ReadFile(h, buf, cap - 1, &got, NULL)) {
        got = 0;
    }
    buf[got] = '\0';
    CloseHandle(h);
    return got;
}

static BOOL write_text_file(const wchar_t* path, const char* text)
{
    HANDLE h = CreateFileW(path, GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE,
                           NULL, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
    if (h == INVALID_HANDLE_VALUE) {
        return FALSE;
    }
    DWORD len = (DWORD)strlen(text);
    DWORD wrote = 0;
    BOOL ok = WriteFile(h, text, len, &wrote, NULL);
    CloseHandle(h);
    return ok;
}

static void runtime_file(wchar_t* out, size_t cch, const wchar_t* leaf)
{
    join_path(out, cch, g_runtime_dir, leaf);
}

static void log_line(const wchar_t* text)
{
    wchar_t path[MAX_PATH];
    wchar_t line[1200];
    char utf8[2400];
    SYSTEMTIME st;

    if (g_runtime_dir[0] == L'\0') {
        return;
    }
    runtime_file(path, MAX_PATH, L"dll_loader.log");
    /* UTC on purpose: the game process can shift its own clock (JST +1h),
     * which made in-process local timestamps disagree with every other log. */
    GetSystemTime(&st);
    wsprintfW(line, L"%04d-%02d-%02d %02d:%02d:%02dZ [dll] %s\r\n",
              st.wYear, st.wMonth, st.wDay, st.wHour, st.wMinute, st.wSecond, text);
    int n = WideCharToMultiByte(CP_UTF8, 0, line, -1, utf8, (int)sizeof(utf8), NULL, NULL);
    if (n <= 1) {
        return;
    }
    HANDLE h = CreateFileW(path, FILE_APPEND_DATA, FILE_SHARE_READ | FILE_SHARE_WRITE,
                           NULL, OPEN_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
    if (h == INVALID_HANDLE_VALUE) {
        return;
    }
    DWORD wrote = 0;
    WriteFile(h, utf8, (DWORD)(n - 1), &wrote, NULL);
    CloseHandle(h);
}

/* The launcher stores the node host pid here; the host removes it on exit. */
static DWORD read_host_pid(void)
{
    wchar_t path[MAX_PATH];
    char buf[64];
    runtime_file(path, MAX_PATH, L"probe_host.pid");
    if (read_small_file(path, buf, sizeof(buf)) == 0) {
        return 0;
    }
    DWORD pid = 0;
    for (const char* p = buf; *p >= '0' && *p <= '9'; ++p) {
        pid = pid * 10u + (DWORD)(*p - '0');
        if (pid > 0x7FFFFFFFu) {
            return 0;
        }
    }
    return pid;
}

static BOOL process_is_named(DWORD pid, const wchar_t* name)
{
    BOOL found = FALSE;
    HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
    if (snap == INVALID_HANDLE_VALUE) {
        return FALSE;
    }
    PROCESSENTRY32W pe;
    pe.dwSize = sizeof(pe);
    if (Process32FirstW(snap, &pe)) {
        do {
            if (pe.th32ProcessID == pid) {
                found = (_wcsicmp(pe.szExeFile, name) == 0);
                break;
            }
        } while (Process32NextW(snap, &pe));
    }
    CloseHandle(snap);
    return found;
}

/* Mirrors the launcher check: pid file points at a live node.exe. */
static DWORD live_host_pid(void)
{
    DWORD pid = read_host_pid();
    if (pid == 0) {
        return 0;
    }
    return process_is_named(pid, L"node.exe") ? pid : 0;
}

static BOOL status_is_loaded(void)
{
    wchar_t path[MAX_PATH];
    char buf[512];
    runtime_file(path, MAX_PATH, L"probe_host_status.txt");
    if (read_small_file(path, buf, sizeof(buf)) == 0) {
        return FALSE;
    }
    return strstr(buf, "state=loaded") != NULL;
}

static void log_status(const wchar_t* prefix)
{
    wchar_t path[MAX_PATH];
    wchar_t wide[600];
    char buf[512];
    runtime_file(path, MAX_PATH, L"probe_host_status.txt");
    if (read_small_file(path, buf, sizeof(buf)) == 0) {
        wide[0] = L'\0';
    } else {
        MultiByteToWideChar(CP_UTF8, 0, buf, -1, wide, 600);
    }
    for (wchar_t* p = wide; *p != L'\0'; ++p) {
        if (*p == L'\r' || *p == L'\n') {
            *p = L' ';
        }
    }
    wchar_t line[1200];
    wsprintfW(line, L"%s status=%s", prefix, wide);
    log_line(line);
}

static BOOL CALLBACK window_probe(HWND hwnd, LPARAM param)
{
    DWORD pid = 0;
    GetWindowThreadProcessId(hwnd, &pid);
    if (pid != GetCurrentProcessId() || !IsWindowVisible(hwnd)) {
        return TRUE;
    }
    wchar_t cls[64];
    cls[0] = L'\0';
    GetClassNameW(hwnd, cls, 64);
    if (_wcsicmp(cls, L"ConsoleWindowClass") == 0) {
        return TRUE;
    }
    RECT rc;
    if (!GetClientRect(hwnd, &rc)) {
        return TRUE;
    }
    if ((rc.right - rc.left) >= 320 && (rc.bottom - rc.top) >= 240) {
        *(BOOL*)param = TRUE;
        return FALSE;
    }
    return TRUE;
}

static BOOL game_window_ready(void)
{
    BOOL ready = FALSE;
    EnumWindows(window_probe, (LPARAM)&ready);
    return ready;
}

static BOOL launch_support_exe(void)
{
    wchar_t exe[MAX_PATH];
    wchar_t cmd[MAX_PATH + 64];
    STARTUPINFOW si;
    PROCESS_INFORMATION pi;
    DWORD attrs;

    join_path(exe, MAX_PATH, g_support_dir, L"CHUNITHM-TrainingHook.exe");
    attrs = GetFileAttributesW(exe);
    if (attrs == INVALID_FILE_ATTRIBUTES || (attrs & FILE_ATTRIBUTE_DIRECTORY)) {
        log_line(L"support exe missing; training hook not started");
        return FALSE;
    }

    wsprintfW(cmd, L"\"%s\" --silent", exe);
    ZeroMemory(&si, sizeof(si));
    ZeroMemory(&pi, sizeof(pi));
    si.cb = sizeof(si);
    si.dwFlags = STARTF_USESHOWWINDOW;
    si.wShowWindow = SW_HIDE;

    if (!CreateProcessW(exe, cmd, NULL, NULL, FALSE, CREATE_NO_WINDOW, NULL,
                        g_support_dir, &si, &pi)) {
        wchar_t line[600];
        wsprintfW(line, L"CreateProcess failed err=%lu", (unsigned long)GetLastError());
        log_line(line);
        return FALSE;
    }
    log_line(L"support launcher started");
    CloseHandle(pi.hThread);
    CloseHandle(pi.hProcess);
    return TRUE;
}

/* Sit in the boot window: self-check can take minutes before the game is
 * ready for an IL2CPP probe. */
static void wait_for_game_window(void)
{
    DWORD waited = 0;
    while (waited < WINDOW_WAIT_MS) {
        if (game_window_ready()) {
            log_line(L"game window visible");
            return;
        }
        Sleep(1000);
        waited += 1000;
    }
    log_line(L"no visible game window yet; trying anyway");
}

static BOOL wait_for_loaded(DWORD timeout_ms)
{
    DWORD waited = 0;
    while (waited < timeout_ms) {
        /* The status file survives a dead host, so require a live node pid. */
        if (status_is_loaded() && live_host_pid() != 0) {
            return TRUE;
        }
        Sleep(1000);
        waited += 1000;
    }
    return status_is_loaded() && live_host_pid() != 0;
}

static void request_stop(void)
{
    wchar_t stop[MAX_PATH];
    wchar_t panel_stop[MAX_PATH];
    runtime_file(stop, MAX_PATH, L"probe_host.stop");
    runtime_file(panel_stop, MAX_PATH, L"training_panel.stop");
    write_text_file(stop, "stop");
    write_text_file(panel_stop, "stop");
}

static DWORD WINAPI loader_thread(LPVOID param)
{
    wchar_t dll_dir[MAX_PATH];
    wchar_t local_appdata[MAX_PATH];
    wchar_t line[1200];
    wchar_t image[MAX_PATH];
    wchar_t force[8];
    HMODULE self = (HMODULE)param;

    local_appdata[0] = L'\0';
    GetEnvironmentVariableW(L"LOCALAPPDATA", local_appdata, MAX_PATH);
    if (local_appdata[0] == L'\0') {
        return 0;
    }
    join_path(g_runtime_dir, MAX_PATH, local_appdata, L"CHUNITHM-TrainingHook");
    CreateDirectoryW(g_runtime_dir, NULL);

    get_dll_dir(self, dll_dir, MAX_PATH);
    join_path(g_support_dir, MAX_PATH, dll_dir, L"CHUNITHM-TrainingHook");

    /* Only the game process should pull in the training bundle.  The env
     * override exists for smoke tests on a throwaway 32-bit process. */
    image[0] = L'\0';
    GetModuleFileNameW(NULL, image, MAX_PATH);
    force[0] = L'\0';
    GetEnvironmentVariableW(L"CHUNI_TRAININGHOOK_FORCE", force, 8);
    {
        wchar_t* base = wcsrchr(image, L'\\');
        base = (base != NULL) ? base + 1 : image;
        if (_wcsicmp(base, L"chusanApp.exe") != 0 && force[0] == L'\0') {
            wsprintfW(line, L"skip: host image is %s, not chusanApp.exe", base);
            log_line(line);
            return 0;
        }
    }

    log_line(L"loader thread start");
    Sleep(5000);
    wait_for_game_window();
    Sleep(10000);

    for (int attempt = 1; attempt <= LOADER_ATTEMPTS; ++attempt) {
        DWORD host = live_host_pid();

        if (host != 0 && status_is_loaded()) {
            wsprintfW(line, L"training hook already loaded host_pid=%lu", (unsigned long)host);
            log_line(line);
            return 0;
        }
        if (host != 0) {
            /* Stale/late host from an earlier attempt: let the launcher stop it. */
            log_line(L"host alive but not loaded; stopping before retry");
            request_stop();
            for (DWORD waited = 0; waited < STOP_WAIT_MS; waited += 500) {
                Sleep(500);
                if (live_host_pid() == 0) {
                    break;
                }
            }
            continue;
        }

        wsprintfW(line, L"start attempt %d/%d", attempt, LOADER_ATTEMPTS);
        log_line(line);
        if (!launch_support_exe()) {
            return 0;
        }
        if (wait_for_loaded(LOAD_WAIT_MS)) {
            log_line(L"training hook loaded");
            return 0;
        }
        log_status(L"attempt did not reach state=loaded");
        if (live_host_pid() == 0) {
            log_line(L"host exited; will retry");
        }
        Sleep(RETRY_PAUSE_MS);
    }

    log_line(L"giving up after retries; game left untouched");
    return 0;
}

BOOL WINAPI DllMain(HINSTANCE inst, DWORD reason, LPVOID reserved)
{
    (void)reserved;
    if (reason == DLL_PROCESS_ATTACH) {
        HANDLE mutex;
        HANDLE thread;

        DisableThreadLibraryCalls(inst);

        mutex = CreateMutexW(NULL, FALSE, L"Local\\ChuniTrainingHookLoader");
        if (mutex != NULL && GetLastError() == ERROR_ALREADY_EXISTS) {
            CloseHandle(mutex);
            return TRUE;
        }

        thread = CreateThread(NULL, 0, loader_thread, (LPVOID)inst, 0, NULL);
        if (thread != NULL) {
            CloseHandle(thread);
        }
    }
    return TRUE;
}
